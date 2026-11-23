/**
 * 把平台返回的原始数据整理成界面用的结构。纯函数，方便测试。
 */

import { toMillis, zoneParts } from "./clock.js";

/**
 * 图表展示模型：只看 days 判断空状态，不看 status。
 * 登录失效 / 读取失败时继续展示上次缓存的柱状图和日均。
 */
export function deepseekChartModel(data) {
  const days = Array.isArray(data?.days) ? data.days : [];
  const average = days.length
    ? days.reduce((sum, day) => sum + (Number(day.cost) || 0), 0) / days.length
    : 0;
  return {
    days,
    average,
    symbol: data?.currency === "USD" ? "$" : "¥",
    empty: days.length === 0,
  };
}

const DAY_MS = 86400000;

/**
 * 按月窗口内的日均消耗，推算月配额还有多久耗尽。
 * 返回 null 表示窗口数据不足（不足 1 天），不做预测。
 */
export function forecastMonthlyQuota(item, progress, now = Date.now()) {
  if (!item || !progress) return null;
  const start = Number(progress.start);
  const end = Number(progress.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const elapsedDays = (Number(now) - start) / DAY_MS;
  if (elapsedDays < 1) return null;

  const quota = Number(item.quota) || 0;
  const used = Math.max(0, Number(item.used) || 0);
  const usedPercent = Number(
    item.usedPercent ?? (quota > 0 ? (used / quota) * 100 : 0)
  );
  const dailyPercent = usedPercent / elapsedDays;
  const dailyAmount = quota > 0 ? used / elapsedDays : 0;
  const remainingDays = dailyPercent > 0 ? Math.max(0, 100 - usedPercent) / dailyPercent : Infinity;
  const daysToReset = Math.max(0, (end - Number(now)) / DAY_MS);

  return {
    used,
    quota,
    usedPercent,
    elapsedDays,
    dailyPercent,
    dailyAmount,
    remainingDays,
    daysToReset,
    earlyDays: daysToReset - remainingDays,
  };
}

const WINDOW_KEYS = {
  session: "fiveHour",
  "5h": "fiveHour",
  fivehour: "fiveHour",
  five_hour: "fiveHour",
  rolling_5h: "fiveHour",
  weekly: "weekly",
  week: "weekly",
  "7d": "weekly",
  monthly: "monthly",
  month: "monthly",
};

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function roundCost(value) {
  return Number(Math.max(0, value).toFixed(4));
}

/* ------------------------------------------------------------------ */
/* DeepSeek 近 7 天消费                                                */
/* ------------------------------------------------------------------ */

/** 北京时间时区偏移，单位秒。 */
export const BEIJING_TZ = 8 * 3600;

/**
 * 用量接口要的时间窗：含今天在内共 7 个北京时间自然日。
 * `end` 是明天 00:00，`start` 是 7 天前 00:00，都是秒级时间戳。
 */
export function deepseekCostWindow(now = Date.now(), tz = BEIJING_TZ) {
  const p = zoneParts(new Date(now));
  const todayStart = Date.UTC(p.year, p.month - 1, p.day) / 1000 - tz;
  const end = todayStart + 86400;
  return { start: end - 7 * 86400, end, tz };
}

/**
 * @param {object} raw 平台返回的 cost JSON，或已清洗的 { currency, buckets }
 * @param {object} meta { start, end, tz, now }，start/end 为秒，tz 为秒偏移
 */
export function parseDeepseekCost(raw, meta = {}) {
  if (!raw || typeof raw !== "object") return null;

  const tz = num(meta.tz, 480 * 60);
  let start = num(meta.start, 0);
  let end = num(meta.end, 0);
  if (!start || !end) {
    const p = zoneParts(new Date(meta.now || Date.now()));
    const todayStart = Date.UTC(p.year, p.month - 1, p.day) / 1000 - tz;
    end = todayStart + 86400;
    start = end - 7 * 86400;
  }

  let currency = "CNY";
  let buckets = [];

  if (Array.isArray(raw.buckets)) {
    currency = raw.currency || "CNY";
    buckets = raw.buckets;
  } else {
    const biz = raw?.data?.biz_data ?? raw?.biz_data;
    const entries = Array.isArray(biz) ? biz : Array.isArray(biz?.data) ? biz.data : [];
    const entry = entries.find((item) => item?.currency === "CNY") || entries[0];
    if (!entry) return null;
    currency = entry.currency || "CNY";
    for (const series of entry.series || []) {
      for (const bucket of series.buckets || []) buckets.push(bucket);
    }
  }

  const byDate = new Map();
  for (const bucket of buckets) {
    const time = num(bucket?.time, 0);
    if (!time) continue;
    const ms = time < 1e12 ? time * 1000 : time;
    const dateKey = new Date(ms + tz * 1000).toISOString().slice(0, 10);
    byDate.set(dateKey, (byDate.get(dateKey) || 0) + num(bucket.cost, 0));
  }

  const days = [];
  for (let i = 0; i < 7; i++) {
    const daySec = start + i * 86400;
    const dateKey = new Date((daySec + tz) * 1000).toISOString().slice(0, 10);
    days.push({ date: dateKey, cost: roundCost(byDate.get(dateKey) || 0) });
  }

  return {
    status: "ok",
    currency,
    days,
    total: roundCost(days.reduce((sum, day) => sum + day.cost, 0)),
    updatedAt: Date.now(),
    range: { start, end, tz },
  };
}

/* ------------------------------------------------------------------ */
/* DeepSeek 余额与累计消费                                             */
/* ------------------------------------------------------------------ */

function sumAmounts(rows, field) {
  const out = new Map();
  if (!Array.isArray(rows)) return out;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const currency = typeof row.currency === "string" ? row.currency : "";
    const value = Number(row[field]);
    if (!currency || !Number.isFinite(value)) continue;
    out.set(currency, (out.get(currency) || 0) + value);
  }
  return out;
}

/**
 * 解析平台 `users/get_user_summary`：
 * - normal_wallets 是充值余额，bonus_wallets 是赠送余额
 * - total_costs 是账户历史累计消费
 * 只保留金额，不保留任何用户信息。
 */
export function parseDeepseekAccount(raw) {
  if (!raw || typeof raw !== "object") return null;

  const top = raw.data?.biz_data ? raw.data : raw;
  const biz = top?.biz_data ?? top;
  if (!biz || typeof biz !== "object") return null;

  const topped = sumAmounts(biz.normal_wallets, "balance");
  const granted = sumAmounts(biz.bonus_wallets, "balance");
  const costs = sumAmounts(biz.total_costs, "amount");
  const currencies = new Set([...topped.keys(), ...granted.keys(), ...costs.keys()]);
  if (!currencies.size) return null;

  const currency = currencies.has("CNY") ? "CNY" : [...currencies][0];
  const toppedUp = topped.get(currency) || 0;
  const grantedBalance = granted.get(currency) || 0;
  const totalCost = costs.has(currency) ? roundCost(costs.get(currency)) : null;
  const hasBalance = topped.has(currency) || granted.has(currency);

  return {
    currency,
    toppedUp: hasBalance ? roundCost(toppedUp) : null,
    granted: hasBalance ? roundCost(grantedBalance) : null,
    total: hasBalance ? roundCost(toppedUp + grantedBalance) : null,
    totalCost,
  };
}

/* ------------------------------------------------------------------ */
/* 火山方舟套餐用量                                                    */
/* ------------------------------------------------------------------ */

export function parseCodingQuota(items) {
  if (!Array.isArray(items)) return null;
  const out = {};
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const level = String(item.Level ?? item.level ?? "").toLowerCase();
    const key = WINDOW_KEYS[level];
    if (!key) continue;
    const usedPercent = Math.max(0, Math.min(100, num(item.Percent ?? item.percent, 0)));
    out[key] = {
      usedPercent,
      remainingPercent: Math.max(0, 100 - usedPercent),
      resetAt: toMillis(item.ResetTimestamp ?? item.resetTimestamp ?? item.ResetTime),
    };
  }
  return Object.keys(out).length ? out : null;
}

export function parseAgentQuota(result) {
  if (!result || typeof result !== "object") return null;
  const pairs = [
    ["fiveHour", "AFPFiveHour"],
    ["weekly", "AFPWeekly"],
    ["monthly", "AFPMonthly"],
  ];
  const out = {};
  for (const [key, field] of pairs) {
    const win = result[field];
    if (!win || typeof win !== "object") continue;
    const quota = num(win.Quota ?? win.quota, 0);
    const used = Math.max(0, num(win.Used ?? win.used, 0));
    if (quota <= 0) continue;
    const remaining = Math.max(0, quota - used);
    out[key] = {
      quota,
      used,
      remaining,
      usedPercent: Math.max(0, Math.min(100, (used / quota) * 100)),
      remainingPercent: Math.max(0, Math.min(100, (remaining / quota) * 100)),
      resetAt: toMillis(win.ResetTime ?? win.resetTime),
    };
  }
  if (!Object.keys(out).length) return null;
  return { planType: result.PlanType ?? result.planType ?? null, ...out };
}

/**
 * 在任意 JSON 里寻找 Coding / Agent 用量结构。
 * 返回 { coding, agent }，找不到返回 null。
 */
export function parseArkPayload(raw) {
  if (!raw || typeof raw !== "object") return null;

  let coding = null;
  let agent = null;
  const seen = new Set();

  function walk(node, depth) {
    if (!node || typeof node !== "object" || depth > 8) return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    // 某些控制台接口会把结果包在 Result / data 里
    if (Array.isArray(node.QuotaUsage)) {
      coding = parseCodingQuota(node.QuotaUsage) || coding;
    }
    if (node.AFPFiveHour || node.AFPWeekly || node.AFPMonthly) {
      agent = parseAgentQuota(node) || agent;
    }
    if (Array.isArray(node.quotaUsage)) {
      coding = parseCodingQuota(node.quotaUsage) || coding;
    }

    for (const key of ["Result", "result", "Data", "data", "payload", "body"]) {
      if (node[key]) walk(node[key], depth + 1);
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === "object") walk(value, depth + 1);
    }
  }

  // 内容脚本可能先做了轻量筛选
  if (raw.type === "coding" && Array.isArray(raw.quotaUsage)) {
    coding = parseCodingQuota(raw.quotaUsage);
  } else if (raw.type === "agent" && raw.agent) {
    agent = parseAgentQuota(raw.agent);
  } else {
    walk(raw, 0);
  }

  if (!coding && !agent) return null;
  return { coding, agent, updatedAt: Date.now() };
}

/** 内容脚本用：判断一段 JSON 是否可能包含方舟用量。 */
export function looksLikeArkUsage(node, depth = 0) {
  if (!node || typeof node !== "object" || depth > 8) return false;
  if (Array.isArray(node)) return node.some((item) => looksLikeArkUsage(item, depth + 1));
  if (Array.isArray(node.QuotaUsage) || Array.isArray(node.quotaUsage)) return true;
  if (node.AFPFiveHour || node.AFPWeekly || node.AFPMonthly) return true;
  return Object.values(node).some((value) =>
    value && typeof value === "object" ? looksLikeArkUsage(value, depth + 1) : false
  );
}
