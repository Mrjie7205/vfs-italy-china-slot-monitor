(() => {
  const CONTENT_VERSION = "0.1.6";
  if (globalThis.__VFS_LOCAL_COMPANION__ === CONTENT_VERSION) return;
  globalThis.__VFS_LOCAL_COMPANION__ = CONTENT_VERSION;

  let lastUserInteractionAt = 0;
  let checkInProgress = false;
  const noteUserInteraction = () => { lastUserInteractionAt = Date.now(); };
  for (const eventName of ["pointerdown", "keydown", "input", "touchstart"]) {
    document.addEventListener(eventName, noteUserInteraction, { capture: true, passive: true });
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const normalize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
  const visible = (node) => Boolean(node && node.getClientRects().length && getComputedStyle(node).visibility !== "hidden");
  const CONTROL_READY_TIMEOUT_MS = 30_000;
  const CATEGORY_SETTLE_MS = 15_000;

  function classify(alertText, bodyText) {
    const cleanAlert = normalize(alertText);
    const text = normalize(`${cleanAlert} ${bodyText}`);
    const lower = text.toLowerCase();

    if ([
      "403201", "access denied", "too many requests", "temporarily blocked",
      "request blocked", "forbidden", "无法将您连接到我们的预约系统",
      "verify you are human", "验证您是真人", "captcha", "验证码",
    ].some((needle) => lower.includes(needle))) {
      return { status: "blocked", message: cleanAlert || "VFS 疑似限制访问或要求安全验证。" };
    }

    if ([
      "no appointment slots are currently available", "no slots available",
      "no appointment available", "暂无可用预约", "目前没有可用",
      "无可预约时间", "目前没有可预约时段",
    ].some((needle) => lower.includes(needle))) {
      return { status: "none", message: cleanAlert || "暂无号源" };
    }

    const alertHasDate = /\b(?:20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]20\d{2})\b/.test(cleanAlert);
    const positive = [
      "earliest available slot", "appointment available", "available date",
      "可预约日期", "最早可预约", "有可用预约",
    ].some((needle) => lower.includes(needle));
    if (alertHasDate || positive) {
      return { status: "available", message: cleanAlert || "页面显示可能存在可预约日期。" };
    }
    return { status: "unknown", message: cleanAlert || "页面结果无法自动判断，监测已延长暂停。" };
  }

  async function waitForField(fieldIndex, label, timeoutMs = CONTROL_READY_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const field = Array.from(document.querySelectorAll("mat-form-field"))[fieldIndex];
      const trigger = field?.querySelector("mat-select, [role='combobox']") || field;
      const disabled = trigger?.matches?.("[disabled], [aria-disabled='true']")
        || field?.classList?.contains("mat-form-field-disabled")
        || field?.classList?.contains("mat-mdc-form-field-disabled");
      if (field && trigger && visible(field) && !disabled) return { field, trigger };
      await sleep(200);
    }
    throw new Error(`“${label}”控件在 30 秒内没有变为可用状态。未继续操作。`);
  }

  function optionMatches(value, wanted, exact = false) {
    const haystack = normalize(value).toLowerCase();
    return wanted.some((item) => {
      const needle = normalize(item).toLowerCase();
      return needle && (exact ? haystack === needle : haystack.includes(needle));
    });
  }

  function fieldHasWantedValue(fieldIndex, wanted) {
    const field = Array.from(document.querySelectorAll("mat-form-field"))[fieldIndex];
    return Boolean(field && optionMatches(field.innerText, wanted, false));
  }

  async function waitForMatchingOption(wanted, exact, label, timeoutMs = CONTROL_READY_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const options = Array.from(document.querySelectorAll("mat-option, [role='option']")).filter(visible);
      const match = options.find((option) => optionMatches(option.innerText, wanted, exact));
      if (match) return match;
      await sleep(200);
    }
    throw new Error(`“${label}”选项在 30 秒内没有加载完成。未继续操作。`);
  }

  async function waitForFieldValue(fieldIndex, wanted, label, timeoutMs = CONTROL_READY_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const field = Array.from(document.querySelectorAll("mat-form-field"))[fieldIndex];
      const current = normalize(field?.innerText);
      if (field && optionMatches(current, wanted, false)) return current;
      await sleep(200);
    }
    throw new Error(`“${label}”在 30 秒内没有由 VFS 加载完成。未继续操作。`);
  }

  async function chooseField(fieldIndex, wanted, label, exact = false) {
    const { field, trigger } = await waitForField(fieldIndex, label);
    const current = normalize(field.innerText);
    if (optionMatches(current, wanted, false)) return current;

    trigger.click();
    const match = await waitForMatchingOption(wanted, exact, label);
    match.click();
    await sleep(1500);
    return normalize(match.innerText);
  }

  async function waitForResult() {
    const deadline = Date.now() + 12_000;
    let last = null;
    while (Date.now() < deadline) {
      const alerts = Array.from(document.querySelectorAll("[role='alert'], .alert, div.alert"))
        .filter(visible)
        .map((node) => normalize(node.innerText))
        .filter(Boolean);
      const bodyText = normalize(document.body?.innerText);
      last = classify(alerts.join(" | "), bodyText);
      if (last.status !== "unknown") return last;
      await sleep(500);
    }
    return last || { status: "unknown", message: "页面结果无法自动判断。" };
  }

  async function checkCentre(message) {
    if (checkInProgress) return { status: "busy", message: "已有检查正在进行。" };
    if (document.hasFocus() && Date.now() - lastUserInteractionAt < 120_000) {
      return { status: "busy", message: "检测到用户刚刚操作预约页。" };
    }
    checkInProgress = true;

    try {
      const url = location.href;
      if (!/^https:\/\/visa\.vfsglobal\.com\/chn\/(?:zh|en)\/ita\/application-detail(?:[/?#]|$)/i.test(url)) {
        return { status: "waiting_login", message: "Chrome 当前不在已登录的预约详情页。", url };
      }

      const bodyBefore = normalize(document.body?.innerText);
      const lowerBodyBefore = bodyBefore.toLowerCase();
      if ([
        "maximum time on the booking journey",
        "terminating the session",
        "session has expired",
        "会话已过期",
        "登录状态已过期",
      ].some((needle) => lowerBodyBefore.includes(needle))) {
        return {
          status: "waiting_login",
          message: "VFS 预约登录状态已结束，请手动重新登录并完成邮件验证码。",
          url,
        };
      }
      const blockedBefore = classify("", bodyBefore);
      if (blockedBefore.status === "blocked") return { ...blockedBefore, url };

      const fields = Array.from(document.querySelectorAll("mat-form-field"));
      if (fields.length < 3) {
        return { status: "unknown", message: "预约页结构与校准时不同，未执行点击。", url };
      }

      const centreName = message.centre.name;
      await chooseField(
        0,
        [`${centreName}意大利签证申请中心`, centreName, ...(message.centre.keywords || [])],
        `${centreName}签证申请中心`,
      );
      const categoryKeywords = message.categoryKeywords || ["SchengenVisa"];
      const subcategoryKeywords = message.subcategoryKeywords
        || ["C visa / Schengen visa (excluding Business Visa Type)"];
      await waitForFieldValue(
        1,
        categoryKeywords,
        "预约类型",
      );
      if (!fieldHasWantedValue(2, subcategoryKeywords)) {
        await sleep(CATEGORY_SETTLE_MS);
        if (document.hasFocus() && Date.now() - lastUserInteractionAt < 120_000) {
          return { status: "busy", message: "等待加载期间检测到用户操作预约页。", url };
        }
      }
      await chooseField(
        2,
        subcategoryKeywords,
        "C 类申根签证类型",
        false,
      );

      const result = await waitForResult();
      return { ...result, url: location.href };
    } catch (error) {
      return {
        status: "error",
        message: String(error?.message || error).slice(0, 500),
        url: location.href,
      };
    } finally {
      checkInProgress = false;
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "VFS_CHECK_CENTRE") return false;
    void checkCentre(message).then(sendResponse);
    return true;
  });
})();
