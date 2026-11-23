/**
 * 测试用的假 chrome：内存版 storage / alarms / tabs / scripting + 消息总线。
 *
 * 只实现 background.js 实际用到的 API，并记录所有页签操作，方便断言
 * “只开非激活页签、读完即关、不碰用户页签”这类架构约束。
 */

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createChromeStub({ sessionBoot = null, fetchMode = "ok" } = {}) {
  const store = { local: {}, session: {} };
  const listeners = { alarm: [], message: [], storage: [] };
  const alarms = new Map();
  const tabs = new Map();
  const createdTabs = [];
  const removedTabs = [];
  let nextTabId = 500;
  let mode = fetchMode;

  if (typeof sessionBoot === "number") store.session.sessionBoot = sessionBoot;

  const area = (name) => ({
    async get(keys) {
      if (keys == null) return clone(store[name]);
      if (typeof keys === "string") return { [keys]: clone(store[name][keys]) };
      if (Array.isArray(keys)) {
        const out = {};
        for (const key of keys) out[key] = clone(store[name][key]);
        return out;
      }
      const out = {};
      for (const [key, fallback] of Object.entries(keys)) {
        out[key] = store[name][key] === undefined ? clone(fallback) : clone(store[name][key]);
      }
      return out;
    },
    async set(obj) {
      for (const [key, value] of Object.entries(obj)) store[name][key] = clone(value);
    },
    async remove(keys) {
      for (const key of [].concat(keys)) delete store[name][key];
    },
  });

  function matchUrl(url, pattern) {
    const escaped = pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${escaped}$`).test(String(url || ""));
  }

  globalThis.fetch = async (url) => {
    const target = String(url);
    if (mode === "authfail") {
      return {
        ok: false,
        status: 401,
        async json() {
          return { code: 401, msg: "token expired" };
        },
      };
    }
    if (target.includes("by_api_key/cost")) {
      const now = Math.floor(Date.now() / 1000);
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            code: 0,
            data: {
              biz_data: [
                { currency: "CNY", series: [{ buckets: [{ time: now - 3600, cost: 1.5 }] }] },
              ],
            },
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          data: {
            biz_data: {
              normal_wallets: [{ currency: "CNY", balance: "20" }],
              bonus_wallets: [{ currency: "CNY", balance: "5" }],
              total_costs: [{ currency: "CNY", amount: "42.5" }],
            },
          },
        };
      },
    };
  };

  globalThis.chrome = {
    action: {
      async setIcon() {},
      async setBadgeText() {},
      async setTitle() {},
    },
    storage: {
      local: area("local"),
      session: area("session"),
      onChanged: { addListener: (fn) => listeners.storage.push(fn) },
    },
    alarms: {
      create(name, info) {
        alarms.set(name, info);
      },
      async get(name) {
        return alarms.get(name) || null;
      },
      async clear(name) {
        return alarms.delete(name);
      },
      onAlarm: { addListener: (fn) => listeners.alarm.push(fn) },
    },
    tabs: {
      async query({ url, pinned } = {}) {
        const all = [...tabs.values()];
        if (pinned) return all.filter((tab) => tab.pinned);
        if (url) return all.filter((tab) => matchUrl(tab.url, url));
        return all;
      },
      async create({ url, active }) {
        if (active !== false) throw new Error("取数页签必须是非激活的");
        const tab = { id: ++nextTabId, url, active: false, pinned: false, discarded: false };
        tabs.set(tab.id, tab);
        createdTabs.push({ ...tab });
        return { ...tab };
      },
      async get(id) {
        const tab = tabs.get(id);
        if (!tab) throw new Error("tab gone");
        return { ...tab };
      },
      async remove(id) {
        tabs.delete(id);
        removedTabs.push(id);
      },
      async sendMessage() {
        throw new Error("no receiver");
      },
    },
    scripting: {
      async executeScript({ func, files }) {
        if (files) throw new Error("no inject");
        return [{ result: func ? "tok-test" : null }];
      },
    },
    runtime: {
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
    },
  };

  function fireAlarm(name) {
    for (const fn of listeners.alarm) fn({ name });
  }

  function sendFromTab(tabId, message) {
    const sender = typeof tabId === "number" ? { tab: { id: tabId } } : undefined;
    return Promise.all(
      listeners.message.map(
        (fn) =>
          new Promise((resolve) => {
            const keepAlive = fn(message, sender, resolve);
            if (!keepAlive) resolve(undefined);
          })
      )
    );
  }

  async function until(check, timeout = 5000, step = 25) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await check()) return true;
      await sleep(step);
    }
    return false;
  }

  return {
    store,
    listeners,
    alarms,
    tabs,
    createdTabs,
    removedTabs,
    fireAlarm,
    sendFromTab,
    until,
    matchUrl,
    setFetchMode(next) {
      mode = next;
    },
  };
}
