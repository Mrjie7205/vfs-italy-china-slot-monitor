const LOCAL_ORIGIN = "http://127.0.0.1:8787";
const CONTROL_ALARM = "vfs-control-sync";
const CHECK_ALARM = "vfs-next-check";
const EXTENSION_VERSION = "0.1.6";
const CONTROL_INTERVAL_MINUTES = 1;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isoNow = () => new Date().toISOString();

async function localRequest(path, options = {}) {
  const response = await fetch(`${LOCAL_ORIGIN}${path}`, {
    ...options,
    cache: "no-store",
    headers: {
      "X-VFS-Companion": "local-chrome",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `本地服务返回 ${response.status}`);
  return payload;
}

async function readRuntime() {
  const stored = await chrome.storage.local.get({
    lastRunNonce: -1,
    nextCentreIndex: 0,
    nextCheckAt: null,
    checking: false,
    checkingSince: null,
    currentCentre: null,
    lastMessage: "Chrome 值守扩展正在初始化",
  });
  if (stored.checking && Date.now() - new Date(stored.checkingSince || 0).getTime() > 10 * 60_000) {
    stored.checking = false;
    stored.checkingSince = null;
    await chrome.storage.local.set(stored);
  }
  return stored;
}

async function sendHeartbeat(status, patch = {}) {
  const runtime = await readRuntime();
  return localRequest("/api/companion/heartbeat", {
    method: "POST",
    body: JSON.stringify({
      extensionVersion: EXTENSION_VERSION,
      status,
      nextCentreIndex: runtime.nextCentreIndex,
      nextCheckAt: runtime.nextCheckAt,
      message: runtime.lastMessage,
      ...patch,
    }),
  });
}

function randomDelaySeconds(cycle) {
  const minSeconds = Math.round(Number(cycle?.min || 12) * 60);
  const maxSeconds = Math.round(Number(cycle?.max || cycle?.min || 12) * 60);
  return Math.floor(Math.random() * (maxSeconds - minSeconds + 1)) + minSeconds;
}

function durationLabel(totalSeconds) {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const remain = seconds % 60;
  if (minutes && remain) return `${minutes}分${String(remain).padStart(2, "0")}秒`;
  if (minutes) return `${minutes}分钟`;
  return `${remain}秒`;
}

async function scheduleAt(timestamp, message) {
  const when = Math.max(Date.now() + 1000, new Date(timestamp).getTime());
  const nextCheckAt = new Date(when).toISOString();
  await chrome.storage.local.set({ nextCheckAt, lastMessage: message });
  await chrome.alarms.create(CHECK_ALARM, { when });
  return nextCheckAt;
}

async function scheduleAfterSeconds(seconds, message) {
  return scheduleAt(new Date(Date.now() + seconds * 1000).toISOString(), message);
}

async function clearCheckSchedule(message = "监测已暂停") {
  await chrome.alarms.clear(CHECK_ALARM);
  await chrome.storage.local.set({ nextCheckAt: null, lastMessage: message });
}

async function findBookingTab() {
  const tabs = await chrome.tabs.query({
    url: [
      "https://visa.vfsglobal.com/chn/zh/ita/*",
      "https://visa.vfsglobal.com/chn/en/ita/*",
    ],
  });
  return tabs.find((tab) => /\/ita\/application-detail(?:[/?#]|$)/i.test(tab.url || "")) || null;
}

async function sendCheckMessage(tabId, payload) {
  try {
    return await chrome.tabs.sendMessage(tabId, payload);
  } catch (error) {
    if (!String(error?.message || error).includes("Receiving end does not exist")) throw error;
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    await sleep(250);
    return chrome.tabs.sendMessage(tabId, payload);
  }
}

async function reportObservation(control, centre, result, nextCentreIndex, nextCheckAt) {
  return localRequest("/api/observation", {
    method: "POST",
    body: JSON.stringify({
      centre: centre.name,
      status: result.status,
      message: result.message,
      source: "chrome_companion",
      url: result.url,
      nextCentreIndex,
      nextCheckAt,
      extensionVersion: EXTENSION_VERSION,
    }),
  });
}

async function runCheck(trigger = "scheduled") {
  const runtime = await readRuntime();
  if (runtime.checking) return;

  let control;
  try {
    control = await localRequest("/api/companion/control");
  } catch {
    await clearCheckSchedule("本地值守台未连接，未访问 VFS");
    return;
  }

  if (!control.enabled) {
    await clearCheckSchedule("监测已暂停");
    await sendHeartbeat("paused").catch(() => {});
    return;
  }

  const targetIndex = Math.abs(Number(runtime.nextCentreIndex || 0)) % control.centres.length;
  const centre = control.centres[targetIndex];
  await chrome.storage.local.set({
    checking: true,
    checkingSince: isoNow(),
    currentCentre: centre.name,
    lastMessage: `正在检查${centre.name}`,
  });
  await sendHeartbeat("checking", { currentCentre: centre.name, trigger }).catch(() => {});

  try {
    const tab = await findBookingTab();
    if (!tab?.id) {
      const nextCheckAt = await scheduleAfterSeconds(
        control.loginRecheckSeconds,
        `等待你重新登录；约 ${durationLabel(control.loginRecheckSeconds)}后只检查页面是否恢复`,
      );
      await chrome.storage.local.set({ checking: false, checkingSince: null, currentCentre: null });
      await sendHeartbeat("waiting_login", { nextCheckAt, currentCentre: null });
      return;
    }

    const result = await sendCheckMessage(tab.id, {
      type: "VFS_CHECK_CENTRE",
      centre,
      categoryKeywords: control.categoryKeywords,
      subcategoryKeywords: control.subcategoryKeywords,
    });

    if (!result || result.status === "busy") {
      const seconds = randomDelaySeconds(control.transientRetryMinutes);
      const nextCheckAt = await scheduleAfterSeconds(
        seconds,
        `检测到你正在操作预约页，约 ${durationLabel(seconds)}后再检查${centre.name}`,
      );
      await chrome.storage.local.set({ checking: false, checkingSince: null, currentCentre: null });
      await sendHeartbeat("running", { nextCheckAt, currentCentre: null });
      return;
    }

    const checkFinished = ["available", "none"].includes(result.status);
    const nextCentreIndex = checkFinished ? (targetIndex + 1) % control.centres.length : targetIndex;
    let nextCheckAt = null;

    if (result.status === "available") {
      await clearCheckSchedule(`${centre.name}可能有号，已自动暂停`);
    } else if (result.status === "blocked") {
      await clearCheckSchedule("检测到验证码或访问限制，已停止自动操作");
    } else if (result.status === "waiting_login") {
      nextCheckAt = await scheduleAfterSeconds(
        control.loginRecheckSeconds,
        `等待你重新登录；约 ${durationLabel(control.loginRecheckSeconds)}后只检查页面是否恢复`,
      );
    } else if (["unknown", "error"].includes(result.status)) {
      const seconds = randomDelaySeconds(control.transientRetryMinutes);
      nextCheckAt = await scheduleAfterSeconds(
        seconds,
        `${centre.name}检查未完成，约 ${durationLabel(seconds)}后重试同一中心`,
      );
    } else {
      const seconds = randomDelaySeconds(control.cycleMinutes);
      nextCheckAt = await scheduleAfterSeconds(
        seconds,
        `约 ${durationLabel(seconds)}后检查${control.centres[nextCentreIndex].name}`,
      );
    }

    await chrome.storage.local.set({
      checking: false,
      checkingSince: null,
      currentCentre: null,
      nextCentreIndex,
    });
    await reportObservation(control, centre, result, nextCentreIndex, nextCheckAt);
    const heartbeatStatus = result.status === "available"
      ? "paused"
      : ["blocked", "waiting_login", "error"].includes(result.status)
        ? result.status
        : "running";
    await sendHeartbeat(heartbeatStatus, {
      nextCheckAt,
      currentCentre: null,
    }).catch(() => {});
  } catch (error) {
    const message = String(error?.message || error).slice(0, 500);
    const seconds = randomDelaySeconds(control.transientRetryMinutes);
    const nextCheckAt = await scheduleAfterSeconds(
      seconds,
      `${centre.name}检查异常，约 ${durationLabel(seconds)}后重试同一中心`,
    );
    await chrome.storage.local.set({
      checking: false,
      checkingSince: null,
      currentCentre: null,
      lastMessage: message,
    });
    await reportObservation(control, centre, {
      status: "error",
      message,
      url: "https://visa.vfsglobal.com/chn/zh/ita/application-detail",
    }, targetIndex, nextCheckAt).catch(() => {});
    await sendHeartbeat("error", { nextCheckAt, currentCentre: null, message }).catch(() => {});
  }
}

async function syncControl() {
  let control;
  try {
    control = await localRequest("/api/companion/control");
  } catch {
    await clearCheckSchedule("本地值守台未连接，未访问 VFS");
    return;
  }

  const runtime = await readRuntime();
  if (Number.isInteger(control.nextCentreIndex)
    && runtime.nextCentreIndex !== control.nextCentreIndex) {
    runtime.nextCentreIndex = Math.abs(control.nextCentreIndex) % control.centres.length;
    await chrome.storage.local.set({ nextCentreIndex: runtime.nextCentreIndex });
  }
  if (!control.enabled) {
    await clearCheckSchedule("监测已暂停");
    await sendHeartbeat("paused").catch(() => {});
    return;
  }

  if (runtime.checking) {
    await sendHeartbeat("checking", { currentCentre: runtime.currentCentre }).catch(() => {});
    return;
  }

  if (runtime.lastRunNonce !== control.runNonce) {
    await chrome.storage.local.set({ lastRunNonce: control.runNonce });
    await scheduleAt(new Date(Date.now() + 1500).toISOString(), "即将进行受控检查");
    await sendHeartbeat("running").catch(() => {});
    return;
  }

  const alarm = await chrome.alarms.get(CHECK_ALARM);
  if (!alarm) {
    const fallback = runtime.nextCheckAt && new Date(runtime.nextCheckAt).getTime() > Date.now()
      ? runtime.nextCheckAt
      : new Date(Date.now() + randomDelaySeconds(control.cycleMinutes) * 1000).toISOString();
    await scheduleAt(fallback, runtime.lastMessage || "已恢复低频监测");
  }
  await sendHeartbeat("running").catch(() => {});
}

async function boot() {
  await chrome.alarms.create(CONTROL_ALARM, { periodInMinutes: CONTROL_INTERVAL_MINUTES });
  await syncControl();
}

chrome.runtime.onInstalled.addListener(() => void boot());
chrome.runtime.onStartup.addListener(() => void boot());
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === CONTROL_ALARM) void syncControl();
  if (alarm.name === CHECK_ALARM) void runCheck("scheduled");
});

void boot();
