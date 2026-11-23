import test from "node:test";
import assert from "node:assert/strict";

import {
  PRICES,
  endOfBeijingDay,
  formatMoney,
  formatPrice,
  kindAt,
  nextSwitch,
  nowPercent,
  monthWindowFraction,
  weekFromToday,
  segmentsForDay,
} from "../clock.js";

const at = (iso) => new Date(iso);

test("峰谷：北京时间工作日 09:00–12:00 / 14:00–18:00", () => {
  assert.equal(kindAt(at("2026-11-23T00:59:59Z")), "off"); // 周一 08:59:59
  assert.equal(kindAt(at("2026-11-23T01:00:00Z")), "peak"); // 周一 09:00
  assert.equal(kindAt(at("2026-11-23T03:59:59Z")), "peak");
  assert.equal(kindAt(at("2026-11-23T04:00:00Z")), "off"); // 12:00
  assert.equal(kindAt(at("2026-11-23T05:59:59Z")), "off");
  assert.equal(kindAt(at("2026-11-23T06:00:00Z")), "peak"); // 14:00
  assert.equal(kindAt(at("2026-11-23T09:59:59Z")), "peak");
  assert.equal(kindAt(at("2026-11-23T10:00:00Z")), "off"); // 18:00
});

test("峰谷：周末与法定节假日全天空闲", () => {
  assert.equal(kindAt(at("2026-11-22T02:00:00Z")), "off"); // 周日 10:00
  assert.equal(kindAt(at("2026-11-21T02:00:00Z")), "off"); // 周六 10:00
  assert.equal(kindAt(at("2026-10-01T02:00:00Z")), "off"); // 国庆 周四 10:00
  assert.equal(kindAt(at("2026-09-25T02:00:00Z")), "off"); // 中秋 周五 10:00
});

test("下次切换：周五傍晚跳到周一早上", () => {
  const fridayEvening = at("2026-11-27T09:00:00Z"); // 周五 17:00
  assert.equal(nextSwitch(fridayEvening).toISOString(), "2026-11-27T10:00:00.000Z");

  const after = at("2026-11-27T10:00:00Z");
  assert.equal(nextSwitch(after).toISOString(), "2026-11-30T01:00:00.000Z");
});

test("24 小时分段：工作日五段，边界正确", () => {
  const segments = segmentsForDay(at("2026-11-23T02:00:00Z"));
  assert.deepEqual(
    segments.map((segment) => [segment.start, segment.end, segment.kind]),
    [
      [0, 540, "off"],
      [540, 720, "peak"],
      [720, 840, "off"],
      [840, 1080, "peak"],
      [1080, 1440, "off"],
    ]
  );
});

test("24 小时分段：周末合并为一段空闲", () => {
  const segments = segmentsForDay(at("2026-11-22T02:00:00Z"));
  assert.deepEqual(segments, [{ start: 0, end: 1440, kind: "off" }]);
});

test("现在指针在 0–100 之间", () => {
  const percent = nowPercent(at("2026-11-23T04:00:00Z")); // 北京 12:00
  assert.ok(percent > 49.9 && percent < 50.1);
});

test("北京时间当天结束", () => {
  assert.equal(
    endOfBeijingDay(at("2026-11-22T04:00:00Z")),
    at("2026-11-22T15:59:59.999Z").getTime()
  );
});

test("月窗口进度：按重置时间往前推一个自然月", () => {
  // 12/1 00:00 重置 → 窗口从 11/1 00:00 开始，共 30 天
  const resetAt = at("2026-11-30T16:00:00Z").getTime();
  const progress = monthWindowFraction(resetAt, at("2026-11-22T04:00:00Z")); // 11/22 12:00
  assert.equal(progress.start, at("2026-10-31T16:00:00Z").getTime());
  assert.equal(progress.end, resetAt);
  assert.ok(Math.abs(progress.fraction - 21.5 / 30) < 1e-9);

  // 窗口开始前为 0，结束后为 1
  assert.equal(monthWindowFraction(resetAt, at("2026-10-30T00:00:00Z")).fraction, 0);
  assert.equal(monthWindowFraction(resetAt, at("2026-12-05T00:00:00Z")).fraction, 1);
  assert.equal(monthWindowFraction(null), null);
});

test("一周时间线：从今天起 7 天，周末全天空闲", () => {
  const days = weekFromToday(at("2026-11-22T04:00:00Z")); // 周日 12:00
  assert.equal(days.length, 7);
  assert.equal(days[0].dateKey, "2026-11-22");
  assert.equal(days[0].label, "周日");
  assert.equal(days[0].isToday, true);
  assert.equal(days[6].dateKey, "2026-11-28");
  assert.equal(days[6].label, "周六");
  assert.equal(days[0].segments.length, 1);
  assert.equal(days[0].segments[0].kind, "off");
  // 11/23 周一应该有 5 段
  assert.equal(days[1].segments.length, 5);
  assert.equal(days[1].segments[1].kind, "peak");
});

test("价格与金额格式", () => {
  assert.equal(formatPrice(0.016), "0.016");
  assert.equal(formatPrice(3.2), "3.2");
  assert.equal(formatMoney(0), "¥0.00");
  assert.equal(formatMoney(0.004), "¥0.0040");
  assert.equal(formatMoney(12.345), "¥12.35");
});

test("价格表：方舟经济版低于 DeepSeek 官方", () => {
  assert.deepEqual(PRICES.ark.off, { hit: 0.016, miss: 0.8, out: 3.2 });
  assert.deepEqual(PRICES.ark.peak, { hit: 0.032, miss: 1.6, out: 6.4 });
  assert.deepEqual(PRICES.deepseek.off, { hit: 0.02, miss: 1, out: 4 });
  assert.deepEqual(PRICES.deepseek.peak, { hit: 0.04, miss: 2, out: 8 });
});
