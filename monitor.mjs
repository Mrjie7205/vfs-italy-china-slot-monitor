import http from "node:http";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createReadStream, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import {
  escapeCsv,
  logsFromCsv,
  normalize,
  validateCycleMinutes,
} from "./lib/core.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(ROOT, "config.json");
const LOG_DIR = path.join(ROOT, "logs");
const CSV_PATH = path.join(LOG_DIR, "observations.csv");
const PUBLIC_PATH = path.join(ROOT, "public", "index.html");
const RUNTIME_DIR = process.env.VFS_RUNTIME_DIR
  ? path.resolve(process.env.VFS_RUNTIME_DIR)
  : path.join(ROOT, "runtime");
const STATE_PATH = path.join(RUNTIME_DIR, "state.json");
const PID_PATH = path.join(RUNTIME_DIR, "service.pid");
const COMPANION_CONTROL_PATH = path.join(RUNTIME_DIR, "companion-control.json");
const HOST = "127.0.0.1";
const PORT = Number(process.env.VFS_PORT || 8787);

const isoNow = () => new Date().toISOString();

let config;
let state;
let companionControl;
let server;
let shuttingDown = false;
let stateWriteQueue = Promise.resolve();
let configWriteQueue = Promise.resolve();

async function loadJson(file, fallback = {}) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(await readFile(file, "utf8"));
}

async function atomicWriteJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, file);
}

function queueStateWrite() {
  const snapshot = JSON.parse(JSON.stringify(state));
  stateWriteQueue = stateWriteQueue
    .catch(() => {})
    .then(() => atomicWriteJson(STATE_PATH, snapshot));
  return stateWriteQueue;
}

async function patchState(patch) {
  Object.assign(state, patch);
  await queueStateWrite();
}

async function patchCentre(name, patch) {
  state.centres[name] = { ...state.centres[name], ...patch };
  await queueStateWrite();
}

async function saveCompanionControl() {
  await atomicWriteJson(COMPANION_CONTROL_PATH, companionControl);
}

async function patchCompanionControl(patch) {
  companionControl = { ...companionControl, ...patch };
  await saveCompanionControl();
}

async function saveConfig(nextConfig) {
  configWriteQueue = configWriteQueue
    .catch(() => {})
    .then(() => atomicWriteJson(CONFIG_PATH, nextConfig));
  await configWriteQueue;
  config = nextConfig;
}

function buildInitialState(previous) {
  const centres = {};
  for (const centre of config.centres) {
    const previousCentre = previous.centres?.[centre.name] || {};
    const obsoleteClosedPageError = previousCentre.status === "error"
      && String(previousCentre.message || "").includes("Target page, context or browser has been closed");
    centres[centre.name] = {
      lastCheckedAt: null,
      status: "never",
      message: "尚未检查",
      lastAvailableAt: null,
      ...(obsoleteClosedPageError ? {} : previousCentre),
    };
  }

  const paused = !companionControl.enabled;
  return {
    version: 1,
    serviceStatus: paused ? "paused" : "starting",
    paused,
    pauseReason: paused ? (previous.pauseReason || "已手动暂停") : null,
    isChecking: false,
    startedAt: isoNow(),
    lastRoundStartedAt: previous.lastRoundStartedAt || null,
    lastRoundCompletedAt: previous.lastRoundCompletedAt || null,
    nextCentreIndex: Number.isInteger(previous.nextCentreIndex)
      ? previous.nextCentreIndex % config.centres.length
      : 0,
    nextRoundAt: null,
    currentCentre: null,
    lastMessage: paused ? (previous.pauseReason || "已手动暂停") : "服务正在启动",
    centres,
  };
}

async function logObservation(center, status, message) {
  await mkdir(LOG_DIR, { recursive: true });
  if (!existsSync(CSV_PATH)) {
    await appendFile(CSV_PATH, "timestamp,center,status,message\n", "utf8");
  }
  const row = [isoNow(), center, status, normalize(message)].map(escapeCsv).join(",");
  await appendFile(CSV_PATH, `${row}\n`, "utf8");
}

async function recentLogs(limit = 50) {
  if (!existsSync(CSV_PATH)) return [];
  const text = await readFile(CSV_PATH, "utf8");
  return logsFromCsv(text, limit);
}

function notify(title, message) {
  const cleanTitle = normalize(title);
  const cleanMessage = normalize(message);
  process.stdout.write("\u0007");
  console.log(`\n[提醒] ${cleanTitle}\n${cleanMessage}\n`);

  if (process.platform === "win32") {
    const safeTitle = cleanTitle.replaceAll("'", "''");
    const safeMessage = cleanMessage.replaceAll("'", "''");
    spawn("powershell", [
      "-NoProfile",
      "-Command",
      `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('${safeMessage}','${safeTitle}')`,
    ], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  }
}

function statusPayload() {
  const heartbeatAge = companionControl.lastHeartbeatAt
    ? Date.now() - new Date(companionControl.lastHeartbeatAt).getTime()
    : Number.POSITIVE_INFINITY;
  return {
    ...state,
    monitoringMode: "chrome_companion",
    chromeCompanionConnected: heartbeatAge < 150_000,
    chromeCompanionVersion: companionControl.extensionVersion || null,
    now: isoNow(),
    portalUrl: config.portalUrl,
    cycleMinutes: { ...config.cycleMinutes },
    nextCentreName: config.centres[state.nextCentreIndex || 0]?.name || null,
    centres: config.centres.map((centre) => ({
      name: centre.name,
      ...state.centres[centre.name],
      url: config.portalUrl,
    })),
  };
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function sendText(response, statusCode, body) {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

async function readJsonBody(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 16_384) throw new Error("请求内容过大。");
  }
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("请求不是有效的 JSON。");
  }
}

function assertLocalWrite(request) {
  const remote = request.socket.remoteAddress;
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) {
    throw new Error("只允许本机操作。");
  }

  const allowedHosts = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
  if (!allowedHosts.has(request.headers.host)) {
    throw new Error("请求地址无效。");
  }

  const origin = request.headers.origin;
  const companionRequest = request.headers["x-vfs-companion"] === "local-chrome";
  const allowedOrigins = new Set([
    `http://${HOST}:${PORT}`,
    `http://localhost:${PORT}`,
  ]);
  if (origin && !allowedOrigins.has(origin) && !(companionRequest && origin.startsWith("chrome-extension://"))) {
    throw new Error("请求来源无效。");
  }

  if (!companionRequest && request.headers["x-vfs-control"] !== "local-ui") {
    throw new Error("缺少本地控制标记。");
  }
  if (request.method !== "GET"
    && !String(request.headers["content-type"] || "").startsWith("application/json")) {
    throw new Error("写操作只接受 JSON。");
  }
}

function assertCompanionRequest(request) {
  assertLocalWrite(request);
  if (request.headers["x-vfs-companion"] !== "local-chrome") {
    throw new Error("缺少 Chrome 值守标记。");
  }
}

async function serveIndex(response) {
  const html = await readFile(PUBLIC_PATH, "utf8");
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
  response.end(html);
}

async function routeRequest(request, response) {
  const url = new URL(request.url, `http://${HOST}:${PORT}`);
  const origin = String(request.headers.origin || "");
  if (origin.startsWith("chrome-extension://")) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }

  if (request.method === "OPTIONS" && origin.startsWith("chrome-extension://")) {
    response.writeHead(204, {
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-VFS-Companion",
      "Access-Control-Max-Age": "600",
    });
    response.end();
    return;
  }

  if (request.method === "GET" && ["/", "/index.html"].includes(url.pathname)) {
    await serveIndex(response);
    return;
  }
  if (request.method === "GET" && url.pathname === "/favicon.ico") {
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/status") {
    sendJson(response, 200, statusPayload());
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/config") {
    sendJson(response, 200, {
      cycleMinutes: config.cycleMinutes,
      minimumAllowedMinutes: 1,
      maximumAllowedMinutes: 720,
    });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/companion/control") {
    try {
      assertCompanionRequest(request);
      sendJson(response, 200, {
        ok: true,
        enabled: companionControl.enabled,
        runNonce: companionControl.runNonce,
        configVersion: companionControl.configVersion,
        cycleMinutes: config.cycleMinutes,
        centres: config.centres,
        nextCentreIndex: state.nextCentreIndex,
        categoryKeywords: config.categoryKeywords,
        subcategoryKeywords: config.subcategoryKeywords,
        transientRetryMinutes: config.transientRetryMinutes,
        loginRecheckSeconds: config.loginRecheckSeconds,
        serverTime: isoNow(),
      });
    } catch (error) {
      sendJson(response, 403, { ok: false, error: normalize(error?.message || error) });
    }
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/logs") {
    const requested = Number.parseInt(url.searchParams.get("limit") || "50", 10);
    const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 200) : 50;
    sendJson(response, 200, { logs: await recentLogs(limit) });
    return;
  }
  if (request.method === "GET" && url.pathname === "/logs/observations.csv") {
    if (!existsSync(CSV_PATH)) {
      sendText(response, 200, "timestamp,center,status,message\n");
      return;
    }
    response.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=observations.csv",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    createReadStream(CSV_PATH).pipe(response);
    return;
  }

  if (request.method === "POST") {
    try {
      assertLocalWrite(request);
      const body = await readJsonBody(request);

      if (url.pathname === "/api/config") {
        const cycleMinutes = validateCycleMinutes(body);
        await saveConfig({ ...config, cycleMinutes });
        await patchCompanionControl({ configVersion: companionControl.configVersion + 1 });
        sendJson(response, 200, { ok: true, cycleMinutes });
        return;
      }
      if (url.pathname === "/api/companion/heartbeat") {
        assertCompanionRequest(request);
        const allowedStatuses = new Set([
          "starting", "running", "checking", "paused", "waiting_login", "blocked", "error",
        ]);
        if (!allowedStatuses.has(body.status)) throw new Error("Chrome 值守状态无效。");
        const nextCentreIndex = Number.isInteger(body.nextCentreIndex)
          ? Math.abs(body.nextCentreIndex) % config.centres.length
          : state.nextCentreIndex;
        const paused = !companionControl.enabled || body.status === "paused";
        const serviceStatus = paused ? "paused" : body.status;
        const message = normalize(body.message || "Chrome 值守连接正常").slice(0, 500);
        const previousServiceStatus = state.serviceStatus;
        await patchCompanionControl({
          lastHeartbeatAt: isoNow(),
          extensionVersion: normalize(body.extensionVersion).slice(0, 40) || null,
        });
        await patchState({
          paused,
          pauseReason: paused ? (state.pauseReason || "已手动暂停") : null,
          serviceStatus,
          isChecking: serviceStatus === "checking",
          currentCentre: serviceStatus === "checking" ? normalize(body.currentCentre).slice(0, 20) || null : null,
          nextCentreIndex,
          nextRoundAt: paused ? null : (body.nextCheckAt || null),
          lastMessage: message,
        });
        if (body.status === "waiting_login" && previousServiceStatus !== "waiting_login") {
          notify(
            "VFS 登录状态已结束",
            "请在正常 Chrome 中重新登录并手动完成邮件验证码；恢复预约详情页后监测会自动继续。",
          );
        }
        sendJson(response, 200, { ok: true, serverTime: isoNow() });
        return;
      }
      if (url.pathname === "/api/observation") {
        const centre = config.centres.find((item) => item.name === body.centre);
        const allowedStatuses = new Set(["available", "none", "unknown", "blocked", "error", "waiting_login"]);
        const message = normalize(body.message);
        if (!centre) throw new Error("签证中心无效。");
        if (!allowedStatuses.has(body.status)) throw new Error("观察结果无效。");
        if (!message || message.length > 500) throw new Error("观察说明必须为 1—500 个字符。");

        const observedAt = isoNow();
        await logObservation(centre.name, body.status, message);
        await patchCentre(centre.name, {
          lastCheckedAt: observedAt,
          status: body.status,
          message,
          lastAvailableAt: body.status === "available"
            ? observedAt
            : state.centres[centre.name].lastAvailableAt,
        });
        const nextCentreIndex = Number.isInteger(body.nextCentreIndex)
          ? Math.abs(body.nextCentreIndex) % config.centres.length
          : state.nextCentreIndex;
        if (["available", "blocked"].includes(body.status)) {
          await patchCompanionControl({ enabled: false });
        }
        const paused = !companionControl.enabled;
        await patchState({
          paused,
          pauseReason: body.status === "available"
            ? `${centre.name}发现可能的号源，请手动确认`
            : body.status === "blocked"
              ? "检测到验证码或访问限制，等待人工确认"
              : state.pauseReason,
          serviceStatus: paused
            ? "paused"
            : ["waiting_login", "error"].includes(body.status)
              ? body.status
              : "running",
          isChecking: false,
          currentCentre: null,
          nextCentreIndex,
          nextRoundAt: paused ? null : (body.nextCheckAt || null),
          lastRoundCompletedAt: observedAt,
          lastMessage: body.status === "available"
            ? `${centre.name}可能有号，监测已自动暂停`
            : body.status === "blocked"
              ? `检测到验证码或访问限制，已停止自动操作：${message}`
              : `已从登录中的 Chrome 检查${centre.name}：${message}`,
        });
        if (body.status === "available") {
          notify(`意大利签证：${centre.name}发现号源`, message);
        } else if (body.status === "blocked") {
          notify(
            "VFS 需要人工确认",
            "检测到验证码或访问限制，自动操作已停止。请手动处理后再点击继续。",
          );
        }
        sendJson(response, 200, { ok: true, observedAt });
        return;
      }
      if (url.pathname === "/api/run-now") {
        if (!companionControl.enabled || state.paused) {
          sendJson(response, 409, { ok: false, error: "监测已暂停，请先点击继续。" });
          return;
        }
        await patchCompanionControl({ runNonce: companionControl.runNonce + 1 });
        await patchState({
          serviceStatus: "running",
          nextRoundAt: new Date(Date.now() + 90_000).toISOString(),
          lastMessage: "已通知 Chrome 检查下一个中心",
        });
        sendJson(response, 202, { ok: true });
        return;
      }
      if (url.pathname === "/api/pause") {
        await patchCompanionControl({ enabled: false });
        state.paused = true;
        state.pauseReason = "已手动暂停";
        await patchState({
          serviceStatus: "paused",
          nextRoundAt: null,
          lastMessage: "已手动暂停；若正在检查，会在本轮结束后停止",
        });
        sendJson(response, 200, { ok: true });
        return;
      }
      if (url.pathname === "/api/resume") {
        await patchCompanionControl({
          enabled: true,
          runNonce: companionControl.runNonce + 1,
        });
        state.paused = false;
        state.pauseReason = null;
        await patchState({
          serviceStatus: "running",
          nextRoundAt: new Date(Date.now() + 90_000).toISOString(),
          lastMessage: "监测已继续，等待 Chrome 接收指令",
        });
        sendJson(response, 200, { ok: true });
        return;
      }
      if (url.pathname === "/api/open-vfs") {
        sendJson(response, 200, { ok: true, message: "请使用当前已经登录的 Chrome 预约页。" });
        return;
      }

      sendJson(response, 404, { ok: false, error: "接口不存在。" });
    } catch (error) {
      sendJson(response, 400, { ok: false, error: normalize(error?.message || error) });
    }
    return;
  }

  sendJson(response, 404, { ok: false, error: "页面不存在。" });
}

async function startServer() {
  server = http.createServer((request, response) => {
    void routeRequest(request, response).catch((error) => {
      console.error("请求处理失败：", normalize(error?.message || error));
      if (!response.headersSent) {
        sendJson(response, 500, { ok: false, error: "本地服务发生错误。" });
      } else {
        response.end();
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, HOST, resolve);
  });
  console.log(`VFS 本地控制台已启动：http://${HOST}:${PORT}`);
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`收到 ${signal}，正在停止服务。`);

  if (state) {
    state.isChecking = false;
    state.currentCentre = null;
    state.nextRoundAt = null;
    state.serviceStatus = "stopped";
    state.lastMessage = "服务已停止";
    await queueStateWrite().catch(() => {});
  }
  if (server) await new Promise((resolve) => server.close(resolve));

  const savedPid = Number.parseInt(await readFile(PID_PATH, "utf8").catch(() => ""), 10);
  if (savedPid === process.pid) await unlink(PID_PATH).catch(() => {});
  process.exit(0);
}

async function main() {
  if (!Number.isInteger(PORT) || PORT < 1024 || PORT > 65535) {
    throw new Error("本地服务端口无效。");
  }

  config = await loadJson(CONFIG_PATH);
  companionControl = await loadJson(COMPANION_CONTROL_PATH, {
    version: 1,
    enabled: false,
    runNonce: 0,
    configVersion: 1,
    lastHeartbeatAt: null,
    extensionVersion: null,
  });
  validateCycleMinutes({
    mode: config.cycleMinutes.min === config.cycleMinutes.max ? "fixed" : "random",
    ...config.cycleMinutes,
  });
  await mkdir(LOG_DIR, { recursive: true });
  await mkdir(RUNTIME_DIR, { recursive: true });

  const previousState = await loadJson(STATE_PATH, {});
  state = buildInitialState(previousState);
  await queueStateWrite();
  await writeFile(PID_PATH, `${process.pid}\n`, "utf8");
  await startServer();

  if (state.paused) {
    await patchState({
      serviceStatus: "paused",
      lastMessage: state.pauseReason || "已手动暂停",
    });
  } else {
    await patchState({
      serviceStatus: companionControl.enabled ? "waiting_login" : "paused",
      nextRoundAt: null,
      lastMessage: companionControl.enabled
        ? "等待 Chrome 值守扩展连接"
        : "Chrome 低频监测已暂停",
    });
  }
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

main().catch((error) => {
  console.error("启动失败：", normalize(error?.message || error));
  process.exit(1);
});
