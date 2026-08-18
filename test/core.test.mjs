import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyAvailability,
  escapeCsv,
  isItalyChinaPortalUrl,
  logsFromCsv,
  randomSecondsFromMinuteRange,
  validateCycleMinutes,
} from "../lib/core.mjs";

test("classifies explicit no-slot text", () => {
  assert.deepEqual(
    classifyAvailability("No appointment slots are currently available", ""),
    { status: "none", message: "No appointment slots are currently available" },
  );
});

test("classifies a dated alert as possibly available", () => {
  assert.equal(
    classifyAvailability("Earliest available slot: 2026-08-28", "").status,
    "available",
  );
});

test("blocked text takes precedence", () => {
  assert.equal(
    classifyAvailability("", "Access denied - error 403").status,
    "blocked",
  );
});

test("recognizes the live Chinese no-slot and access-blocked messages", () => {
  assert.equal(
    classifyAvailability("很抱歉，目前没有可预约时段。请稍后再试。", "").status,
    "none",
  );
  assert.equal(
    classifyAvailability("", '{"code":"403201","description":""}').status,
    "blocked",
  );
});

test("requires the full Italy China portal route", () => {
  assert.equal(isItalyChinaPortalUrl("https://visa.vfsglobal.com"), false);
  assert.equal(isItalyChinaPortalUrl("https://visa.vfsglobal.com/chn/en/ita/login"), true);
  assert.equal(isItalyChinaPortalUrl("https://example.com/chn/en/ita/login"), false);
});

test("validates fixed and random frequency", () => {
  assert.deepEqual(validateCycleMinutes({ mode: "fixed", min: 15 }), { min: 15, max: 15 });
  assert.deepEqual(validateCycleMinutes({ mode: "fixed", min: 1 }), { min: 1, max: 1 });
  assert.deepEqual(validateCycleMinutes({ mode: "random", min: 12, max: 18 }), { min: 12, max: 18 });
  assert.throws(
    () => validateCycleMinutes({ mode: "random", min: 0, max: 10 }),
    /不能低于 1 分钟/,
  );
  assert.throws(
    () => validateCycleMinutes({ mode: "random", min: 18, max: 12 }),
    /最大间隔不能小于最小间隔/,
  );
});

test("samples random minute ranges with second precision", () => {
  assert.equal(randomSecondsFromMinuteRange({ min: 1, max: 2 }, () => 0), 60);
  assert.equal(randomSecondsFromMinuteRange({ min: 1, max: 2 }, () => 0.5), 90);
  assert.equal(randomSecondsFromMinuteRange({ min: 1, max: 2 }, () => 0.999999), 120);
  assert.equal(randomSecondsFromMinuteRange({ min: 1, max: 1 }, () => 0.75), 60);
});

test("parses the latest CSV records and preserves commas", () => {
  const source = [
    "timestamp,center,status,message",
    '"2026-08-18T00:00:00.000Z","广州","none","暂无号源"',
    '"2026-08-18T00:10:00.000Z","深圳","unknown","页面, 无法判断"',
    "",
  ].join("\n");
  const logs = logsFromCsv(source, 50);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].center, "深圳");
  assert.equal(logs[0].message, "页面, 无法判断");
});

test("neutralizes formula-like CSV cells", () => {
  assert.equal(escapeCsv("=cmd()"), '"\'=cmd()"');
});
