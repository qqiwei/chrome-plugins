import test from "node:test";
import assert from "node:assert/strict";

import {
  deepseekChartModel,
  deepseekCostWindow,
  forecastMonthlyQuota,
  parseArkPayload,
  parseDeepseekAccount,
  parseDeepseekCost,
} from "../data.js";

const beijingStart = (year, month, day) => Date.UTC(year, month - 1, day) / 1000 - 8 * 3600;

test("月配额：按窗口内日均消耗推算提前耗尽天数", () => {
  const start = 0;
  const end = 30 * 86400000;
  // 已过 10 天、用掉 50%：日均 5%，剩余 50% 还能用 10 天，距重置 20 天。
  const f = forecastMonthlyQuota(
    { used: 50, quota: 100, usedPercent: 50 },
    { start, end },
    10 * 86400000
  );
  assert.equal(f.dailyPercent, 5);
  assert.equal(f.remainingDays, 10);
  assert.equal(f.earlyDays, 10);
  assert.equal(f.dailyAmount, 5);

  // 消耗很慢：不会提前耗尽。
  const slow = forecastMonthlyQuota(
    { used: 10, quota: 100, usedPercent: 10 },
    { start, end },
    10 * 86400000
  );
  assert.ok(slow.earlyDays < 0);

  // 不足 1 天不预测。
  assert.equal(
    forecastMonthlyQuota({ used: 5, quota: 100, usedPercent: 5 }, { start, end }, 3600000),
    null
  );
});

test("DeepSeek：登录失效时仍返回缓存的图表数据", () => {
  const data = {
    status: "no-login",
    currency: "CNY",
    days: [
      { date: "2026-11-20", cost: 1 },
      { date: "2026-11-21", cost: 2 },
      { date: "2026-11-22", cost: 3 },
    ],
  };
  const model = deepseekChartModel(data);
  assert.equal(model.empty, false);
  assert.equal(model.days.length, 3);
  assert.equal(model.average, 2);
  assert.equal(model.symbol, "¥");
  assert.equal(deepseekChartModel({ status: "no-login" }).empty, true);
});

test("DeepSeek：按日汇总 7 天费用", () => {
  const start = beijingStart(2026, 11, 15);
  const end = beijingStart(2026, 11, 22);
  const tz = 8 * 3600;

  const raw = {
    code: 0,
    data: {
      biz_code: 0,
      biz_data: [
        {
          currency: "CNY",
          series: [
            {
              api_key: { tracking_id: "***", name: "***" },
              model: "deepseek-flash",
              buckets: [
                { time: beijingStart(2026, 11, 15), cost: "1.20" },
                { time: beijingStart(2026, 11, 16), cost: "0.80" },
                { time: beijingStart(2026, 11, 18), cost: "2.50" },
                { time: beijingStart(2026, 11, 21), cost: "0.10" },
              ],
            },
            {
              api_key: { tracking_id: "***" },
              model: "deepseek-v4-pro",
              buckets: [{ time: beijingStart(2026, 11, 18), cost: "0.50" }],
            },
          ],
        },
      ],
    },
  };

  const parsed = parseDeepseekCost(raw, { start, end, tz });
  assert.equal(parsed.status, "ok");
  assert.equal(parsed.currency, "CNY");
  assert.equal(parsed.days.length, 7);
  assert.deepEqual(
    parsed.days.map((day) => day.date),
    [
      "2026-11-15",
      "2026-11-16",
      "2026-11-17",
      "2026-11-18",
      "2026-11-19",
      "2026-11-20",
      "2026-11-21",
    ]
  );
  assert.deepEqual(
    parsed.days.map((day) => day.cost),
    [1.2, 0.8, 0, 3, 0, 0, 0.1]
  );
  assert.equal(parsed.total, 5.1);
});

test("DeepSeek：清洗后的 buckets 也能解析", () => {
  const start = beijingStart(2026, 11, 15);
  const end = start + 7 * 86400;
  const parsed = parseDeepseekCost(
    {
      currency: "CNY",
      buckets: [{ time: beijingStart(2026, 11, 21), cost: 3.21 }],
    },
    { start, end, tz: 28800 }
  );
  assert.equal(parsed.days[6].cost, 3.21);
  assert.equal(parsed.total, 3.21);
});

test("DeepSeek：无效数据返回 null", () => {
  assert.equal(parseDeepseekCost(null), null);
  assert.equal(parseDeepseekCost({ code: 1 }), null);
});

test("DeepSeek：解析充值余额、赠送余额和累计消费", () => {
  const raw = {
    code: 0,
    data: {
      biz_code: 0,
      biz_data: {
        normal_wallets: [{ currency: "CNY", balance: "25.00" }],
        bonus_wallets: [{ currency: "CNY", balance: "5.00" }],
        total_costs: [{ currency: "CNY", amount: "129.65" }],
      },
    },
  };
  const account = parseDeepseekAccount(raw);
  assert.deepEqual(account, {
    currency: "CNY",
    toppedUp: 25,
    granted: 5,
    total: 30,
    totalCost: 129.65,
  });

  // 已清洗的轻量结构
  assert.equal(
    parseDeepseekAccount({
      normal_wallets: [{ currency: "CNY", balance: "1" }],
      total_costs: [],
    }).total,
    1
  );
  // 多个同币种钱包相加
  const summed = parseDeepseekAccount({
    normal_wallets: [
      { currency: "CNY", balance: "1.5" },
      { currency: "CNY", balance: "2.5" },
    ],
  });
  assert.equal(summed.total, 4);
  assert.equal(summed.totalCost, null);

  const onlyCost = parseDeepseekAccount({
    total_costs: [{ currency: "CNY", amount: "9.5" }],
  });
  assert.equal(onlyCost.total, null);
  assert.equal(onlyCost.totalCost, 9.5);

  assert.equal(parseDeepseekAccount(null), null);
  assert.equal(parseDeepseekAccount({ foo: "bar" }), null);
});

test("方舟 Coding：百分比窗口", () => {
  const raw = {
    ResponseMetadata: { RequestId: "***" },
    Result: {
      Status: "Running",
      QuotaUsage: [
        { Level: "session", Percent: 4.103, ResetTimestamp: 1781690434 },
        { Level: "weekly", Percent: 0.547, ResetTimestamp: 1782057600 },
        { Level: "monthly", Percent: 0.2735, ResetTimestamp: 1784303999 },
      ],
    },
  };
  const parsed = parseArkPayload(raw);
  assert.ok(parsed.coding);
  assert.equal(parsed.coding.fiveHour.usedPercent, 4.103);
  assert.ok(Math.abs(parsed.coding.fiveHour.remainingPercent - 95.897) < 1e-9);
  assert.equal(parsed.coding.fiveHour.resetAt, 1781690434 * 1000);
  assert.equal(parsed.coding.weekly.usedPercent, 0.547);
  assert.equal(parsed.coding.monthly.usedPercent, 0.2735);
  assert.equal(parsed.agent, null);
});

test("方舟 Coding：ResetTimestamp=-1 视为无重置", () => {
  const parsed = parseArkPayload({
    type: "coding",
    quotaUsage: [{ Level: "session", Percent: 0, ResetTimestamp: -1 }],
  });
  assert.equal(parsed.coding.fiveHour.resetAt, null);
});

test("方舟 Agent：AFP 绝对值与百分比", () => {
  const raw = {
    Result: {
      PlanType: "Large",
      AFPFiveHour: { Quota: 50, Used: 12.5, ResetTime: 1778806800000 },
      AFPWeekly: { Quota: 500, Used: 150, ResetTime: 1779062400000 },
      AFPMonthly: { Quota: 2000, Used: 850.5, ResetTime: 1780531200000 },
      AFPDaily: { Quota: 100, Used: 22.5, ResetTime: 1778803200000 },
    },
  };
  const parsed = parseArkPayload(raw);
  assert.ok(parsed.agent);
  assert.equal(parsed.agent.planType, "Large");
  assert.equal(parsed.agent.fiveHour.remaining, 37.5);
  assert.equal(parsed.agent.fiveHour.remainingPercent, 75);
  assert.equal(parsed.agent.weekly.remaining, 350);
  assert.equal(parsed.agent.monthly.remaining, 1149.5);
  assert.equal(parsed.agent.fiveHour.resetAt, 1778806800000);
  assert.equal(parsed.agent.daily, undefined);
});

test("方舟：内容脚本的轻量结构也能解析", () => {
  const coding = parseArkPayload({
    type: "coding",
    quotaUsage: [{ Level: "weekly", Percent: 50, ResetTimestamp: 1782057600 }],
  });
  assert.equal(coding.coding.weekly.remainingPercent, 50);

  const agent = parseArkPayload({
    type: "agent",
    agent: {
      PlanType: "Small",
      AFPFiveHour: { Quota: 2000, Used: 200, ResetTime: 1778806800000 },
    },
  });
  assert.equal(agent.agent.fiveHour.remaining, 1800);
});

test("方舟：无关 JSON 返回 null", () => {
  assert.equal(parseArkPayload({ foo: "bar", list: [1, 2, 3] }), null);
  assert.equal(parseArkPayload(null), null);
});

test("DeepSeek 用量窗口：含今天在内共 7 个北京时间自然日", () => {
  // 2026-11-27 22:49 北京时间
  const now = Date.UTC(2026, 10, 27, 14, 49) ;
  const { start, end, tz } = deepseekCostWindow(now);
  assert.equal(tz, 8 * 3600);
  assert.equal(end - start, 7 * 86400);
  // end 是明天 00:00（北京时间）
  assert.equal(end, Date.UTC(2026, 10, 28) / 1000 - 8 * 3600);
  // 北京时间 00:00 前后落在同一窗口
  const beforeMidnight = deepseekCostWindow(Date.UTC(2026, 10, 27, 15, 59));
  const afterMidnight = deepseekCostWindow(Date.UTC(2026, 10, 27, 16, 1));
  assert.notEqual(beforeMidnight.start, afterMidnight.start);
  assert.equal(afterMidnight.start, beforeMidnight.start + 86400);
});
