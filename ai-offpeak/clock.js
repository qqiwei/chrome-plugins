/**
 * 共享时间与价格逻辑。不依赖 DOM、不联网。
 *
 * 峰谷规则（DeepSeek V4.1 Flash，同时适用于方舟上的同款模型）：
 *   北京时间周一至周五（不含中国法定节假日）09:00–12:00、14:00–18:00 为高峰；
 *   其余时间，包括工作日午休、夜间、周末、法定节假日全天，为空闲时段。
 *   空闲价为高峰价的一半。
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const BEIJING_OFFSET_MIN = 480;

/** 价格单位：元 / 百万 tokens。 */
export const PRICES = {
  deepseek: {
    key: "deepseek",
    label: "DeepSeek V4.1 Flash",
    sublabel: "DeepSeek 官方 API",
    off: { hit: 0.02, miss: 1, out: 4 },
    peak: { hit: 0.04, miss: 2, out: 8 },
  },
  ark: {
    key: "ark",
    label: "DeepSeek V4.1 Flash 经济版",
    sublabel: "火山方舟 · 默认",
    off: { hit: 0.016, miss: 0.8, out: 3.2 },
    peak: { hit: 0.032, miss: 1.6, out: 6.4 },
  },
};

/** 中国法定节假日（北京时间日期，含首尾）。每年 11 月补充下一年。 */
export const CN_HOLIDAYS = [
  ["2026-09-25", "2026-09-27"], // 中秋
  ["2026-10-01", "2026-10-07"], // 国庆
];

/** 高峰区间（北京时间的分钟数，左闭右开）。 */
export const PEAK_WINDOWS_BEIJING = [
  [9 * 60, 12 * 60],
  [14 * 60, 18 * 60],
];

export function zoneParts(date, offsetMinutes = BEIJING_OFFSET_MIN) {
  const shifted = new Date(date.getTime() + offsetMinutes * MINUTE_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(), // 0 = 周日
    minuteOfDay: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
    secondOfDay:
      shifted.getUTCHours() * 3600 + shifted.getUTCMinutes() * 60 + shifted.getUTCSeconds(),
    dateKey: shifted.toISOString().slice(0, 10),
  };
}

export function isHolidayKey(dateKey) {
  return CN_HOLIDAYS.some(([from, to]) => dateKey >= from && dateKey <= to);
}

/** 当前是高峰还是空闲。 */
export function kindAt(date) {
  const p = zoneParts(date);
  if (p.weekday === 0 || p.weekday === 6) return "off";
  if (isHolidayKey(p.dateKey)) return "off";
  for (const [from, to] of PEAK_WINDOWS_BEIJING) {
    if (p.minuteOfDay >= from && p.minuteOfDay < to) return "peak";
  }
  return "off";
}

/** 下一次价格切换（用于工具栏图标准时翻转）。 */
export function nextSwitch(now) {
  const p = zoneParts(now);
  const base = Date.UTC(p.year, p.month - 1, p.day);
  let best = null;
  for (let day = 0; day <= 3; day++) {
    for (const [from, to] of PEAK_WINDOWS_BEIJING) {
      for (const minute of [from, to]) {
        const instant = base + day * DAY_MS + (minute - BEIJING_OFFSET_MIN) * MINUTE_MS;
        if (instant <= now.getTime()) continue;
        const before = kindAt(new Date(instant - 1000));
        const after = kindAt(new Date(instant));
        if (before === after) continue;
        if (!best || instant < best) best = instant;
      }
    }
    if (best) break;
  }
  return best ? new Date(best) : new Date(now.getTime() + HOUR_MS);
}

/**
 * 北京时间当天 00:00–24:00 的分段，返回分钟边界。
 */
export function segmentsForDay(now = new Date()) {
  const p = zoneParts(now);
  const dayStart = Date.UTC(p.year, p.month - 1, p.day) - BEIJING_OFFSET_MIN * MINUTE_MS;
  const bounds = [0, 1440];
  for (const [from, to] of PEAK_WINDOWS_BEIJING) bounds.push(from, to);
  bounds.sort((a, b) => a - b);

  const segments = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const start = bounds[i];
    const end = bounds[i + 1];
    if (end <= start) continue;
    const sample = new Date(dayStart + (start + 0.5) * MINUTE_MS);
    const kind = kindAt(sample);
    const last = segments[segments.length - 1];
    if (last && last.kind === kind) last.end = end;
    else segments.push({ start, end, kind });
  }
  return segments;
}

/** 当前时刻在 24 小时条上的百分比。 */
export function nowPercent(now = new Date()) {
  return (zoneParts(now).secondOfDay / 86400) * 100;
}

/** 北京时间当天 23:59:59.999 的时间戳。 */
export function endOfBeijingDay(now = new Date()) {
  const p = zoneParts(now);
  const start = Date.UTC(p.year, p.month - 1, p.day) - BEIJING_OFFSET_MIN * MINUTE_MS;
  return start + DAY_MS - 1;
}

export const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/**
 * 从今天（北京时间）起连续 7 天的峰谷分段，用于价格页的时间线。
 */
export function weekFromToday(now = new Date()) {
  const p = zoneParts(now);
  const todayStart = Date.UTC(p.year, p.month - 1, p.day) - BEIJING_OFFSET_MIN * MINUTE_MS;
  const days = [];
  for (let i = 0; i < 7; i++) {
    const noon = new Date(todayStart + i * DAY_MS + 12 * HOUR_MS);
    const parts = zoneParts(noon);
    days.push({
      dateKey: parts.dateKey,
      month: parts.month,
      day: parts.day,
      weekday: parts.weekday,
      label: WEEKDAY_LABELS[parts.weekday],
      isToday: i === 0,
      segments: segmentsForDay(noon),
    });
  }
  return days;
}

/**
 * 月度配额的窗口进度：把重置时间往前推一个自然月作为窗口起点，
 * 返回已经过的时间比例（0–1），用于计算“平均到今日”的应使用量。
 */
export function monthWindowFraction(resetAt, now = new Date()) {
  const end = Number(resetAt);
  if (!Number.isFinite(end) || end <= 0) return null;
  const p = zoneParts(new Date(end));
  let prevYear = p.year;
  let prevMonth = p.month - 1;
  if (prevMonth === 0) {
    prevMonth = 12;
    prevYear -= 1;
  }
  const daysInPrev = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
  const day = Math.min(p.day, daysInPrev);
  const start =
    Date.UTC(prevYear, prevMonth - 1, day) + (p.minuteOfDay - BEIJING_OFFSET_MIN) * MINUTE_MS;
  const span = end - start;
  if (span <= 0) return null;
  const elapsed = Math.max(0, Math.min(span, now.getTime() - start));
  return { fraction: elapsed / span, start, end };
}

export function formatPrice(value) {
  return String(Number(value.toFixed(4)));
}

export function formatMoney(value, symbol = "¥") {
  const n = Number(value || 0);
  if (n === 0) return `${symbol}0.00`;
  if (n < 0.01) return `${symbol}${n.toFixed(4)}`;
  return `${symbol}${n.toFixed(2)}`;
}

export function formatClockHM(date) {
  const p = zoneParts(date);
  return `${String(Math.floor(p.minuteOfDay / 60)).padStart(2, "0")}:${String(
    p.minuteOfDay % 60
  ).padStart(2, "0")}`;
}

/** 例如 10/23 00:00。 */
export function formatMonthDayTime(ts) {
  if (!ts) return "—";
  const p = zoneParts(new Date(ts));
  return `${p.month}/${p.day} ${String(Math.floor(p.minuteOfDay / 60)).padStart(2, "0")}:${String(
    p.minuteOfDay % 60
  ).padStart(2, "0")}`;
}

/** 把 epoch 秒/毫秒统一成毫秒；无效值返回 null。 */
export function toMillis(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n < 1e12 ? n * 1000 : n;
}
