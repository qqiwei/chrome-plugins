/**
 * 浏览器刚启动时，Chrome 会把“离线期间错过的闹钟”补触发一次。
 * 这里确认那一次不会开页签（避免一开机就闪一个后台标签），
 * 但用户主动打开弹窗触发的那次仍然正常。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createChromeStub, sleep } from "./chrome-stub.mjs";

// 不预置 sessionBoot：模拟“浏览器刚刚启动、扩展第一次醒来”。
const stub = createChromeStub();

await import("../background.js");

const { store, createdTabs, fireAlarm, sendFromTab, until, removedTabs } = stub;

test("开机时补触发的闹钟不会开页签", async () => {
  await chrome.storage.local.set({
    ui: {
      enabled: { deepseek: true, arkCoding: false, arkAgent: false },
      autoRefresh: true,
      autoRefreshMinutes: 30,
    },
  });

  fireAlarm("auto-refresh");
  await sleep(300);

  assert.equal(createdTabs.length, 0, "启动宽限期内不应开页签");
  assert.equal(store.local.deepseekUsage, undefined, "也不应发请求");
  assert.ok(store.session.sessionBoot, "应记录本次会话的启动时间");
});

test("宽限期内用户主动打开弹窗仍然可以取数", async () => {
  await sendFromTab(undefined, { type: "ai-offpeak:refresh-now", provider: "deepseek" });

  assert.ok(
    await until(() => store.local.deepseekUsage?.status === "ok"),
    "弹窗触发不受启动宽限期影响"
  );
  assert.ok(createdTabs.length >= 1, "这次应开过一次用量页");
  assert.ok(await until(() => removedTabs.length >= 1), "读完应关掉");
});
