export const normalize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

export const randomInt = (min, max) => (
  Math.floor(Math.random() * (max - min + 1)) + min
);

export function randomSecondsFromMinuteRange(range, random = Math.random) {
  const minSeconds = Math.round(Number(range?.min) * 60);
  const maxSeconds = Math.round(Number(range?.max) * 60);
  const sample = Math.min(Math.max(Number(random()), 0), 0.999999999999);
  return Math.floor(sample * (maxSeconds - minSeconds + 1)) + minSeconds;
}

export function isItalyChinaPortalUrl(value) {
  try {
    const url = new URL(value);
    return url.hostname.toLowerCase() === "visa.vfsglobal.com"
      && /^\/chn\/(?:zh|en)\/ita(?:\/|$)/i.test(url.pathname);
  } catch {
    return false;
  }
}

export function classifyAvailability(alertText, bodyText) {
  const cleanAlert = normalize(alertText);
  const text = normalize(`${cleanAlert} ${bodyText}`);
  const lower = text.toLowerCase();

  const blocked = [
    "access denied",
    "too many requests",
    "temporarily blocked",
    "request blocked",
    "forbidden",
    "403201",
    "error 403",
    "错误 403",
    "访问被拒绝",
    "无法将您连接到我们的预约系统",
  ].some((needle) => lower.includes(needle));

  if (blocked) {
    return {
      status: "blocked",
      message: cleanAlert || "VFS 疑似限制访问或要求稍后重试。",
    };
  }

  const negative = [
    "no appointment slots are currently available",
    "no slots available",
    "no appointment available",
    "暂无可用预约",
    "目前没有可用",
    "无可预约时间",
    "目前没有可预约时段",
  ].some((needle) => lower.includes(needle));

  const alertHasDate = /\b(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]20\d{2})\b/.test(cleanAlert);
  const positive = [
    "earliest available slot",
    "appointment available",
    "available date",
    "可预约日期",
    "最早可预约",
    "有可用预约",
  ].some((needle) => lower.includes(needle));

  if (!negative && (alertHasDate || positive)) {
    return {
      status: "available",
      message: cleanAlert || "页面显示可能存在可预约日期。",
    };
  }

  if (negative) {
    return { status: "none", message: cleanAlert || "暂无号源" };
  }

  return {
    status: "unknown",
    message: cleanAlert || "页面结果无法自动判断，请查看监测浏览器。",
  };
}

export function validateCycleMinutes(input) {
  const mode = input?.mode === "fixed" ? "fixed" : "random";
  const min = Number(input?.min);
  const requestedMax = mode === "fixed" ? min : Number(input?.max);

  if (!Number.isInteger(min) || !Number.isInteger(requestedMax)) {
    throw new Error("轮询间隔必须是整数分钟。");
  }
  if (min < 1 || requestedMax < 1) {
    throw new Error("轮询间隔不能低于 1 分钟。");
  }
  if (min > 720 || requestedMax > 720) {
    throw new Error("轮询间隔不能超过 720 分钟。");
  }
  if (requestedMax < min) {
    throw new Error("最大间隔不能小于最小间隔。");
  }

  return { min, max: requestedMax };
}

export function escapeCsv(value) {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (quoted) {
      if (char === '"' && next === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field.replace(/\r$/, ""));
      if (row.some((item) => item !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }

  if (field || row.length) {
    row.push(field.replace(/\r$/, ""));
    if (row.some((item) => item !== "")) rows.push(row);
  }

  return rows;
}

export function logsFromCsv(text, limit = 50) {
  const rows = parseCsv(text);
  if (rows.length <= 1) return [];

  return rows
    .slice(1)
    .filter((row) => row.length >= 4)
    .slice(-limit)
    .reverse()
    .map(([timestamp, center, status, ...message]) => ({
      timestamp,
      center,
      status,
      message: message.join(","),
    }));
}
