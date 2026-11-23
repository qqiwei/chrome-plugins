/**
 * 后台集成测试：用假的 chrome API 跑“静默页签取数”流水线。
 *
 * 覆盖两条链路：
 *   1. DeepSeek：开页签读 localStorage.userToken → 关页签 → 后台直连接口；
 *   2. 火山方舟：开页签等页面自己上报配额 → 关页签 → 入库。
 *
 * 同时守住几个架构约束：页签一律非激活、只关自己开的那一个、两个供应商共用
 * 一个闹钟与一个失败冷却、关掉自动刷新后不再开页签。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createChromeStub } from "./chrome-stub.mjs";

// 模拟“浏览器已经开了一会儿”，避免启动宽限期把闹钟全部挡掉。
const stub = createChromeStub({ sessionBoot: Date.now() - 10 * 60 * 1000 });

await import("../background.js");

const {
  store,
  listeners,
  alarms,
  tabs,
  createdTabs,
  removedTabs,
  fireAlarm,
  sendFromTab,
  until,
} = stub;

/** 盯着新建的页签，冒充内容脚本把它那一页该收到的数据回传过去。 */
function autoAnswerArk(payloadFor = () => null) {
  const answered = new Set();
  const timer = setInterval(() => {
    for (const tab of createdTabs) {
      if (answered.has(tab.id)) continue;
      const payload = payloadFor(tab);
      if (!payload) continue;
      answered.add(tab.id);
      setTimeout(() => sendFromTab(tab.id, { type: "ai-offpeak:data", source: "ark", payload }), 30);
    }
  }, 20);
  return () => clearInterval(timer);
}

test("两个供应商共用一条流水线：非激活页签取数，读完即关", async () => {
  // 阶段一：只开 DeepSeek
  await chrome.storage.local.set({
    ui: {
      enabled: { deepseek: true, arkCoding: false, arkAgent: false },
      arkPlan: "coding",
      autoRefresh: true,
    },
  });

  fireAlarm("auto-refresh");
  assert.ok(
    await until(() => store.local.deepseekUsage?.status === "ok"),
    "DeepSeek 应该读到用量"
  );
  const dsUsage = store.local.deepseekUsage;
  assert.equal(dsUsage.days.length, 7);
  assert.equal(dsUsage.total, 1.5);
  assert.equal(dsUsage.account.totalCost, 42.5);
  assert.ok(store.session.dsToken?.token, "登录态应缓存到 session");
  assert.ok(
    createdTabs.some((tab) => tab.url === "https://platform.deepseek.com/usage"),
    "DeepSeek 应开过用量页取登录态"
  );
  assert.ok(await until(() => removedTabs.length >= 1), "取完登录态应关掉页签");
  assert.equal(tabs.size, 0, "不留下后台页签");
  assert.ok(
    createdTabs.every((tab) => tab.active === false),
    "所有取数页签都必须非激活"
  );

  // 阶段二：只开方舟 Agent Plan
  await chrome.storage.local.set({
    ui: {
      enabled: { deepseek: false, arkCoding: false, arkAgent: true },
      arkPlan: "agent",
      autoRefresh: true,
    },
  });
  const before = createdTabs.length;
  const stop = autoAnswerArk((tab) =>
    tab.url.includes("agent-plan")
      ? {
          type: "agent",
          agent: {
            PlanType: "Small",
            AFPFiveHour: { Quota: 2000, Used: 200, ResetTime: Date.now() + 3600000 },
          },
        }
      : null
  );

  fireAlarm("auto-refresh");
  assert.ok(
    await until(() => store.local.arkUsage?.agent?.fiveHour?.used === 200),
    "方舟应从页面旁听到配额"
  );
  stop();

  assert.equal(store.local.arkUsage.status, "ok");
  assert.equal(store.local.arkUsage.agent.fiveHour.remaining, 1800);
  const arkTabs = createdTabs.slice(before);
  assert.equal(arkTabs.length, 1, "一个套餐只开一个页签");
  assert.ok(arkTabs[0].url.includes("agent-plan"));
  assert.ok(await until(() => tabs.size === 0), "方舟页签读完也应关闭");
});

test("自动刷新：一个闹钟、一个间隔，关掉后不再排期", async () => {
  const alarm = alarms.get("auto-refresh");
  assert.ok(alarm, "应创建自动刷新闹钟");
  assert.equal(alarm.periodInMinutes, 30, "默认 30 分钟");
  assert.equal(alarm.delayInMinutes, 30, "第一次也等满一个周期，不抢跑");

  // 间隔选“关闭”
  await chrome.storage.local.set({
    ui: { enabled: { deepseek: true }, autoRefresh: true, autoRefreshMinutes: 0 },
  });
  listeners.storage.forEach((fn) => fn({ ui: { newValue: {} } }, "local"));
  assert.ok(await until(() => !alarms.has("auto-refresh")), "设为关闭后应清掉闹钟");

  // 顶栏开关关掉，间隔仍然保留 30 分钟
  await chrome.storage.local.set({
    ui: { enabled: { deepseek: true }, autoRefresh: false, autoRefreshMinutes: 30 },
  });
  listeners.storage.forEach((fn) => fn({ ui: { newValue: {} } }, "local"));
  assert.ok(!alarms.has("auto-refresh"), "开关关闭时不应有闹钟");

  // 关掉自动刷新后，打开弹窗也不主动开页签
  const before = createdTabs.length;
  await sendFromTab(undefined, { type: "ai-offpeak:refresh-now", provider: "deepseek" });
  assert.equal(createdTabs.length, before, "暂停状态下弹窗不应触发取数");

  // 打开开关后应重新排期
  await chrome.storage.local.set({
    ui: { enabled: { deepseek: true }, autoRefresh: true, autoRefreshMinutes: 15 },
  });
  listeners.storage.forEach((fn) => fn({ ui: { newValue: {} } }, "local"));
  assert.ok(await until(() => alarms.get("auto-refresh")?.periodInMinutes === 15));
});

test("失败会冷却：弹窗立刻重试不会连续开页签", async () => {
  stub.setFetchMode("authfail");
  await chrome.storage.local.set({
    ui: {
      enabled: { deepseek: true, arkCoding: false, arkAgent: false },
      autoRefresh: true,
      autoRefreshMinutes: 30,
    },
  });
  await chrome.storage.session.remove("dsToken");

  fireAlarm("auto-refresh");
  assert.ok(
    await until(() => store.local.autoState?.deepseek?.lastStatus === "login-expired"),
    "登录失效应记录状态"
  );

  const before = createdTabs.length;
  await sendFromTab(undefined, { type: "ai-offpeak:refresh-now", provider: "deepseek" });
  assert.equal(createdTabs.length, before, "冷却期内不应再开页签");
  assert.equal(store.local.deepseekUsage.status, "login-expired", "数字保留，状态标记失效");

  stub.setFetchMode("ok");
});
