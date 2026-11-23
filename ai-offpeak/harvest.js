/**
 * 在“后台页签”里取数的通用工具。
 *
 * 两个供应商都要靠页面自己的登录态，而扩展没有它们的 cookie / localStorage。
 * 所以统一成同一套流程：
 *
 *   复用已经打开的匹配页签 → 没有就开一个**非激活**页签 → 在页面里取数 →
 *   关掉自己开的那一个。
 *
 * 这里只做页签生命周期与轮询，不含任何供应商业务逻辑；调用方通过 `run(tabId)`
 * 决定怎么把数据取出来。运行时不会激活、跳转或重载用户已有的页签。
 */

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 轮询里表示“别等了”，让 `waitForTab` 立刻结束并返回 null。 */
export const GIVE_UP = Symbol("giveUp");

/**
 * 轮询直到 `check(tabId)` 返回真值；返回该值，超时返回 null。
 * 页签被关掉时立刻返回 null。
 */
export async function waitForTab(tabId, check, { attempts = 60, interval = 250 } = {}) {
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(interval);
    let alive = true;
    try {
      await chrome.tabs.get(tabId);
    } catch {
      alive = false;
    }
    if (!alive) return null;
    const value = await check(tabId);
    if (value === GIVE_UP) return null;
    if (value) return value;
  }
  return null;
}

/** 等到页签的地址落在指定前缀下（页面完成 commit）。 */
export async function waitForTabUrl(tabId, prefix, options) {
  return waitForTab(tabId, async (id) => {
    let url = "";
    try {
      url = String((await chrome.tabs.get(id))?.url || "");
    } catch {
      return false;
    }
    return url.startsWith(prefix) ? url : null;
  }, options);
}

/** 已经打开的匹配页签；被丢弃（discarded）的不算。 */
export async function findReusableTab(pattern) {
  try {
    const tabs = await chrome.tabs.query({ url: pattern });
    return tabs.find((tab) => typeof tab.id === "number" && !tab.discarded) || null;
  } catch {
    return null;
  }
}

/** 开一个非激活页签，返回 tabId。 */
export async function openSilentTab(url) {
  try {
    const tab = await chrome.tabs.create({ url, active: false });
    return typeof tab?.id === "number" ? tab.id : null;
  } catch {
    return null;
  }
}

export async function closeTab(tabId) {
  if (typeof tabId !== "number") return;
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // 用户可能已经自己关掉了
  }
}

/** 在页面主世界跑一个自包含函数，读不到时返回 null。 */
export async function injectMainWorld(tabId, func) {
  try {
    const [injected] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: "MAIN",
      func,
    });
    return injected?.result ?? null;
  } catch {
    return null;
  }
}

/**
 * 在页签里取一次数：
 * - `pattern` 命中且未丢弃的页签会被复用（不新开、不关）；
 * - 否则用 `url` 开一个非激活页签，结束后关掉。
 */
export async function runInTab({ pattern, url, run }) {
  const reused = pattern ? await findReusableTab(pattern) : null;
  const tabId = reused ? reused.id : await openSilentTab(url);
  if (typeof tabId !== "number") return null;
  try {
    return await run(tabId);
  } finally {
    if (!reused) await closeTab(tabId);
  }
}
