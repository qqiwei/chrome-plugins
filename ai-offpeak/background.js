/**
 * 后台 service worker：工具栏图标的峰谷状态 + 两个供应商的“静默页签取数”。
 *
 * 两个供应商共用同一条流水线（见 harvest.js）：找到/打开一个**非激活**页签，
 * 在页面上下文里取到数据，然后关掉自己开的页签。区别只在“怎么取”：
 *
 *   - DeepSeek：页面 localStorage 里有 userToken，读出来后在后台直接请求用量
 *     接口（两个固定 GET），页签只活一两秒。
 *   - 火山方舟：额度请求由控制台 SPA 自己发出，扩展没有它的 cookie/签名头。
 *     所以开着那个页签等页面自己把配额响应发出来，内容脚本旁听后回传。
 *
 * 两者共用同一个自动刷新间隔（关闭 / 15 / 30 / 60 分钟）、同一套失败冷却和
 * 同一个状态表。后台从不激活、跳转或重载用户正在看的页签。
 */
import { kindAt, nextSwitch } from "./clock.js";
import {
  deepseekCostWindow,
  parseArkPayload,
  parseDeepseekAccount,
  parseDeepseekCost,
} from "./data.js";
import { GIVE_UP, injectMainWorld, runInTab, waitForTab } from "./harvest.js";

/* ------------------------------------------------------------------ */
/* 常量                                                                */
/* ------------------------------------------------------------------ */

const ICON_OFF = {
  16: "icons/off16.png",
  32: "icons/off32.png",
  48: "icons/off48.png",
  128: "icons/off128.png",
};
const ICON_PEAK = {
  16: "icons/peak16.png",
  32: "icons/peak32.png",
  48: "icons/peak48.png",
  128: "icons/peak128.png",
};

/** 会跑内容脚本的两个地址；后台补注入与页签复用时都只认它们。 */
const DS_URL_PATTERN = "https://platform.deepseek.com/usage*";
const ARK_URL_PATTERN = "https://console.volcengine.com/ark/*/subscription/*";

const DS_ORIGIN = "https://platform.deepseek.com";
const DS_USAGE_URL = `${DS_ORIGIN}/usage`;
const DS_COST_PATH = "/api/v0/usage/by_api_key/cost";
const DS_SUMMARY_PATH = "/api/v0/users/get_user_summary";
const DS_HEADERS = {
  Accept: "application/json",
  "x-client-platform": "web",
  "x-app-version": "1.0.0",
};

const ARK_ORIGIN = "https://console.volcengine.com";
const ARK_CODING_URL = `${ARK_ORIGIN}/ark/region:cn-beijing/subscription/coding-plan`;
const ARK_AGENT_URL = `${ARK_ORIGIN}/ark/region:cn-beijing/subscription/agent-plan`;

/** 登录态只放在 session 存储：不落盘、不跨浏览器会话。 */
const DS_TOKEN_KEY = "dsToken";

/** 自动刷新：一个闹钟管两个供应商。 */
const AUTO_ALARM = "auto-refresh";
const AUTO_STATE_KEY = "autoState";
const AUTO_DEFAULT_MINUTES = 30;
const AUTO_OPTIONS = [0, 15, 30, 60];
/** 弹窗重复触发失败时，短时间内不要再开页签。 */
const FAILURE_COOLDOWN_MS = 3 * 60 * 1000;
/** 弹窗打开得再频繁，一分钟内也只取一次数，避免反复闪后台页签。 */
const POPUP_MIN_INTERVAL_MS = 60 * 1000;
/** 浏览器刚启动时，Chrome 会补触发离线期间错过的闹钟；这段时间内不要开页签。 */
const STARTUP_GRACE_MS = 90 * 1000;
const BOOT_KEY = "sessionBoot";
/** 等方舟页面自己发配额请求的上限。 */
const ARK_HARVEST_TIMEOUT_MS = 12_000;

const LEGACY_TAB_KEY = "arkPinnedTabId";

/* ------------------------------------------------------------------ */
/* 图标与时段                                                          */
/* ------------------------------------------------------------------ */

async function updateIcon() {
  const now = new Date();
  const peak = kindAt(now) === "peak";
  await chrome.action.setIcon({ path: peak ? ICON_PEAK : ICON_OFF });
  await chrome.action.setBadgeText({ text: "" });
  await chrome.action.setTitle({
    title: `AI 闲时时钟 · ${peak ? "高峰（原价）" : "空闲（五折）"}`,
  });
  const next = nextSwitch(now);
  chrome.alarms.create("switch", { when: next.getTime() + 1000 });
  const delay = 61000 - now.getMilliseconds() - now.getSeconds() * 1000;
  chrome.alarms.create("tick", { when: Date.now() + delay });
}

/** 把页面地址归到对应供应商；不匹配就返回 null，后台不会再碰这个页签。 */
function sourceFor(url) {
  const value = String(url || "");
  if (/^https:\/\/console\.volcengine\.com\/ark\/[^/]+\/subscription\//.test(value)) {
    return "ark";
  }
  if (/^https:\/\/platform\.deepseek\.com\/usage(?:[/?#]|$)/.test(value)) {
    return "deepseek";
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 内容脚本补注入（扩展重载后）                                        */
/* ------------------------------------------------------------------ */

/**
 * 扩展重载或更新后，已打开页面里的内容脚本会失效，这里按需补注入。
 * 只处理用户已经打开的匹配页面，不会新开、切换或重载标签页。
 */
async function ensureContentScripts(tab) {
  if (!chrome.scripting || typeof tab?.id !== "number") return false;
  const kind = sourceFor(tab.url);
  if (!kind) return false;
  let alive = false;
  try {
    await chrome.tabs.sendMessage(tab.id, { type: "ai-offpeak:ping" });
    alive = true;
  } catch {
    // 内容脚本不在了，补一份
  }
  try {
    if (!alive) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: kind === "ark" },
        files: ["content/bridge.js"],
      });
    }
    // 主世界脚本内部有版本 guard：已是最新会直接返回，旧版本则会被这次注入替换。
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: kind === "ark" },
      files: [kind === "ark" ? "content/ark.js" : "content/deepseek.js"],
      world: "MAIN",
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * 只通知用户已经打开的目标页面刷新，绝不新建或跳转页签。
 * 返回实际通知到的页面数量。
 */
async function refreshOpenTabs(url) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url });
  } catch {
    return 0;
  }
  let notified = 0;
  await Promise.all(
    tabs.map(async (tab) => {
      // 被 Chrome 丢弃的页签不主动重载；等用户切过去时页面自然会重新加载。
      if (typeof tab.id !== "number" || tab.discarded) return;
      if (!(await ensureContentScripts(tab))) return;
      chrome.tabs
        .sendMessage(tab.id, { type: "ai-offpeak:refresh-force" })
        .catch(() => {});
      notified += 1;
    })
  );
  return notified;
}

/* ------------------------------------------------------------------ */
/* 数据入库                                                            */
/* ------------------------------------------------------------------ */

async function handleDeepseek(payload, meta) {
  const account = parseDeepseekAccount(payload?.account);
  const { deepseekUsage: previous } = await chrome.storage.local.get({ deepseekUsage: null });

  // 页面卡片兜底：只补余额/累计消费，不覆盖 7 天柱状图。
  if (payload?.accountOnly) {
    if (!account) return;
    const merged = previous?.account
      ? {
          ...previous.account,
          currency: account.currency || previous.account.currency,
          ...(account.total != null ? { total: account.total } : {}),
          ...(account.totalCost != null ? { totalCost: account.totalCost } : {}),
        }
      : account;
    await chrome.storage.local.set({
      deepseekUsage: {
        ...(previous || {}),
        account: merged,
        updatedAt: Date.now(),
      },
    });
    return;
  }

  if (!payload || payload.error) {
    await chrome.storage.local.set({
      deepseekUsage: {
        ...(previous || {}),
        status: payload?.error || "error",
        account: account || previous?.account || null,
      },
    });
    return;
  }

  const parsed = parseDeepseekCost(payload, meta || {});
  if (parsed) await saveDeepseekParsed(parsed, account);
}

async function saveDeepseekParsed(parsed, account) {
  if (!parsed) return;
  const { deepseekUsage: previous } = await chrome.storage.local.get({ deepseekUsage: null });
  await chrome.storage.local.set({
    deepseekUsage: {
      ...parsed,
      account: account || previous?.account || null,
    },
  });
}

async function saveArkParsed(parsed) {
  if (!parsed) return;
  const { arkUsage } = await chrome.storage.local.get({ arkUsage: {} });
  const next = { ...arkUsage, updatedAt: Date.now() };
  if (parsed.coding) next.coding = parsed.coding;
  if (parsed.agent) next.agent = parsed.agent;
  await chrome.storage.local.set({ arkUsage: next });
}

async function handleArk(payload) {
  await saveArkParsed(parseArkPayload(payload));
}

/** 只改状态，数字保留（失败时弹窗继续显示上次结果）。 */
async function markArkStatus(status) {
  const { arkUsage } = await chrome.storage.local.get({ arkUsage: {} });
  const next = { ...arkUsage, status };
  if (status === "ok") next.updatedAt = Date.now();
  await chrome.storage.local.set({ arkUsage: next });
}

/* ------------------------------------------------------------------ */
/* DeepSeek：登录态 + 后台直读                                         */
/* ------------------------------------------------------------------ */

/**
 * 在页面主世界里读登录态。作为 `func` 注入，必须是自包含函数。
 * 读取方式与 content/deepseek.js 保持一致。
 */
function readPageToken() {
  try {
    const raw = localStorage.getItem("userToken");
    if (!raw) return null;
    try {
      return JSON.parse(raw)?.value || null;
    } catch {
      return raw;
    }
  } catch {
    return null;
  }
}

async function readCachedToken() {
  try {
    const stored = await chrome.storage.session.get(DS_TOKEN_KEY);
    const token = stored?.[DS_TOKEN_KEY]?.token;
    return typeof token === "string" && token ? token : null;
  } catch {
    return null;
  }
}

async function writeCachedToken(token) {
  try {
    await chrome.storage.session.set({ [DS_TOKEN_KEY]: { token, savedAt: Date.now() } });
  } catch {
    // session 存储不可用时退化成每次现取，不影响正确性
  }
}

async function clearCachedToken() {
  try {
    await chrome.storage.session.remove(DS_TOKEN_KEY);
  } catch {}
}

/** 在页签里等 localStorage.userToken；没登录时快速放弃。 */
async function waitForPageToken(tabId) {
  let emptyReads = 0;
  return waitForTab(tabId, async (id) => {
    let url = "";
    try {
      url = String((await chrome.tabs.get(id))?.url || "");
    } catch {
      return GIVE_UP;
    }
    if (!url.startsWith(DS_ORIGIN)) return false;
    const token = await injectMainWorld(id, readPageToken);
    if (typeof token === "string" && token) return token;
    // 能读但拿不到值：确实没登录，不必等满超时。
    emptyReads += 1;
    return emptyReads >= 3 ? GIVE_UP : false;
  });
}

/** 打开/复用用量页读一次登录态。 */
async function collectDeepseekToken() {
  return runInTab({
    pattern: DS_URL_PATTERN,
    url: DS_USAGE_URL,
    run: (tabId) => waitForPageToken(tabId),
  });
}

async function dsJson(pathname, token) {
  try {
    const res = await fetch(`${DS_ORIGIN}${pathname}`, {
      headers: { ...DS_HEADERS, Authorization: `Bearer ${token}` },
      credentials: "include",
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, json: await res.json() };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** 有些接口用 HTTP 200 + 错误码表示登录失效，需要从返回体里识别。 */
function dsAuthError(json) {
  const text = [
    json?.code,
    json?.msg,
    json?.message,
    json?.error?.code,
    json?.error?.type,
    json?.error?.message,
  ]
    .filter(Boolean)
    .join(" ");
  return /login|token|auth|unauthor|expired|credential|登录|鉴权|认证|过期/i.test(text);
}

/**
 * 后台直接读一次用量，不需要页签在前台。
 * 返回 { ok: true, parsed, account } 或 { ok: false, status, auth, account }。
 */
async function pullDeepseek(token) {
  const now = Date.now();
  const { start, end, tz } = deepseekCostWindow(now);
  const [cost, summary] = await Promise.all([
    dsJson(`${DS_COST_PATH}?start=${start}&end=${end}&tz=${tz}`, token),
    dsJson(DS_SUMMARY_PATH, token),
  ]);
  const account = summary.ok ? parseDeepseekAccount(summary.json) : null;

  if (!cost.ok) {
    const expired = cost.status === 401 || cost.status === 403;
    return {
      ok: false,
      status: expired ? "login-expired" : cost.status ? `http-${cost.status}` : "network",
      auth: expired,
      account,
    };
  }
  if (dsAuthError(cost.json)) {
    return { ok: false, status: "login-expired", auth: true, account };
  }
  const parsed = parseDeepseekCost(cost.json, { start, end, tz, now });
  if (!parsed) return { ok: false, status: "bad-response", account };
  return { ok: true, parsed, account };
}

/** 先试缓存登录态；失效再采集一次新的；都没有就报未登录。 */
async function obtainDeepseekResult() {
  const cached = await readCachedToken();
  let expired = null;
  if (cached) {
    const result = await pullDeepseek(cached);
    if (result.ok || !result.auth) return result;
    await clearCachedToken();
    expired = result;
  }
  const token = await collectDeepseekToken();
  if (typeof token === "string" && token) {
    await writeCachedToken(token);
    return pullDeepseek(token);
  }
  // 采集不到时：刚才若是“登录失效”，仍然报失效，提示重新登录。
  if (expired) return expired;
  return { ok: false, status: "no-login" };
}

async function runDeepseek() {
  const result = await obtainDeepseekResult();
  if (result.ok) await saveDeepseekParsed(result.parsed, result.account);
  else await handleDeepseek({ error: result.status, account: result.account });
  return { ok: result.ok, status: result.ok ? "ok" : result.status, via: "direct" };
}

/* ------------------------------------------------------------------ */
/* 火山方舟：打开订阅页，等页面自己发配额请求                          */
/* ------------------------------------------------------------------ */

/** 正在等方舟页面上报的采集任务。 */
const arkWaiters = new Set();

function deliverArkPayload(tabId, payload) {
  if (typeof tabId !== "number") return;
  for (const waiter of [...arkWaiters]) {
    if (waiter.tabId === tabId) waiter.push(payload);
  }
}

/**
 * 等指定页签回传配额数据：
 * - 页面自己请求成功后，内容脚本会旁听并回传；
 * - 1.5s / 5s 各催一次，让已经抓到过请求的页面重放一遍；
 * - 第一份到达后再等 0.8s，同一个页面常常会把两个套餐的额度连着发回来；
 * - 页面被跳到登录页时提前放弃，不白等 12 秒。
 *
 * 返回收到的 payload 数组（可能为空）。
 */
function waitForArkPayloads(tabId) {
  return new Promise((resolve) => {
    const waiter = { tabId, payloads: [] };
    const timers = [];
    let settled = false;
    let watch = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      arkWaiters.delete(waiter);
      for (const timer of timers) clearTimeout(timer);
      if (watch) clearInterval(watch);
      resolve(waiter.payloads);
    };

    waiter.push = (payload) => {
      if (settled) return;
      waiter.payloads.push(payload);
      if (waiter.payloads.length >= 2) finish();
      else timers.push(setTimeout(finish, 800));
    };

    arkWaiters.add(waiter);
    timers.push(setTimeout(finish, ARK_HARVEST_TIMEOUT_MS));

    for (const delay of [1500, 5000]) {
      timers.push(
        setTimeout(() => {
          chrome.tabs
            .sendMessage(tabId, { type: "ai-offpeak:refresh-force" })
            .catch(() => {});
        }, delay)
      );
    }

    // 控制台登录过期会跳走，这时没必要等满超时。
    watch = setInterval(async () => {
      try {
        const url = String((await chrome.tabs.get(tabId))?.url || "");
        if (url && !url.startsWith(ARK_ORIGIN)) finish();
      } catch {
        finish();
      }
    }, 700);
  });
}

/** 打开（或复用）某个套餐的订阅页，收集这一页里出现的配额数据。 */
async function collectArkOnce(type) {
  const payloads = await runInTab({
    pattern: ARK_URL_PATTERN,
    url: type === "agent" ? ARK_AGENT_URL : ARK_CODING_URL,
    run: (tabId) => waitForArkPayloads(tabId),
  });
  return Array.isArray(payloads) ? payloads : [];
}

/**
 * 依次采集：先当前套餐，缺另一个再补一次。
 * 控制台常常一个页面就把两个套餐的额度都请求回来，所以多数情况下只开一个页签。
 */
async function collectArk(ui) {
  const wanted = [];
  if (ui.enabled.arkCoding) wanted.push("coding");
  if (ui.enabled.arkAgent) wanted.push("agent");
  const current = ui.arkPlan === "agent" ? "agent" : "coding";
  const ordered = [current, current === "coding" ? "agent" : "coding"].filter((type) =>
    wanted.includes(type)
  );

  const byType = new Map();
  for (const type of ordered) {
    if (byType.has(type)) continue;
    for (const payload of await collectArkOnce(type)) {
      if (payload?.type && !byType.has(payload.type)) byType.set(payload.type, payload);
    }
  }
  return [...byType.values()];
}

async function runArk(ui) {
  const payloads = await collectArk(ui);
  if (!payloads.length) {
    await markArkStatus("no-data");
    return { ok: false, status: "no-data" };
  }
  for (const payload of payloads) await handleArk(payload);
  await markArkStatus("ok");
  return {
    ok: true,
    status: "ok",
    via: "harvest",
    types: payloads.map((payload) => payload?.type).filter(Boolean),
  };
}

/* ------------------------------------------------------------------ */
/* 供应商注册表与统一调度                                              */
/* ------------------------------------------------------------------ */

const PROVIDERS = {
  deepseek: {
    label: "DeepSeek",
    pattern: DS_URL_PATTERN,
    enabled: (ui) => Boolean(ui.enabled.deepseek),
    run: runDeepseek,
  },
  ark: {
    label: "火山方舟",
    pattern: ARK_URL_PATTERN,
    enabled: (ui) => Boolean(ui.enabled.arkCoding || ui.enabled.arkAgent),
    run: runArk,
  },
};

const PROVIDER_IDS = Object.keys(PROVIDERS);

async function readUI() {
  const { ui } = await chrome.storage.local.get({ ui: null });
  const minutes = AUTO_OPTIONS.includes(Number(ui?.autoRefreshMinutes))
    ? Number(ui.autoRefreshMinutes)
    : AUTO_DEFAULT_MINUTES;
  return {
    enabled: {
      arkCoding: ui?.enabled?.arkCoding !== false,
      arkAgent: ui?.enabled?.arkAgent !== false,
      deepseek: ui?.enabled?.deepseek !== false,
    },
    arkPlan: ui?.arkPlan === "agent" ? "agent" : "coding",
    autoRefreshMinutes: minutes,
    // 顶栏开关关掉、或间隔选了“关闭”，都算不自动刷新。
    autoOn: ui?.autoRefresh !== false && minutes >= 5,
  };
}

/**
 * 本次浏览器会话的启动时间（存在 session 存储里，浏览器一关就没了）。
 * 用来识别“刚开机时 Chrome 补触发的那次闹钟”。
 */
let bootAt = null;

async function sessionBootAt() {
  if (bootAt != null) return bootAt;
  try {
    const stored = await chrome.storage.session.get(BOOT_KEY);
    if (stored?.[BOOT_KEY]) {
      bootAt = Number(stored[BOOT_KEY]) || 0;
      return bootAt;
    }
    bootAt = Date.now();
    await chrome.storage.session.set({ [BOOT_KEY]: bootAt });
    return bootAt;
  } catch {
    bootAt = Date.now();
    return bootAt;
  }
}

async function readAutoState() {
  const stored = await chrome.storage.local.get(AUTO_STATE_KEY);
  return stored?.[AUTO_STATE_KEY] || {};
}

async function readProviderState(id) {
  return (await readAutoState())[id] || {};
}

async function writeProviderState(id, patch) {
  const state = await readAutoState();
  await chrome.storage.local.set({
    [AUTO_STATE_KEY]: { ...state, [id]: { ...(state[id] || {}), ...patch } },
  });
}

const inflight = new Map();

/**
 * 统一的“刷新一个供应商”：检查开关 → 失败冷却 → 单飞 → 执行 → 记账。
 * 两个供应商、闹钟和弹窗都走这里。
 */
async function runProvider(id, reason = "popup") {
  const provider = PROVIDERS[id];
  if (!provider) return { ok: false, status: "unknown" };

  const ui = await readUI();
  if (!provider.enabled(ui)) {
    return { ok: false, status: "disabled", skipped: true };
  }

  if (!ui.autoOn && (reason === "alarm" || reason === "popup")) {
    return { ok: false, status: "paused", skipped: true };
  }

  const state = await readProviderState(id);
  const age = Date.now() - Number(state.lastRunAt || 0);
  if (reason === "popup" && state.lastRunAt && age < POPUP_MIN_INTERVAL_MS) {
    return { ok: state.lastStatus === "ok", status: state.lastStatus || "idle", skipped: true };
  }
  const failed = state.lastStatus && state.lastStatus !== "ok";
  if (
    failed &&
    reason !== "alarm" &&
    Date.now() - Number(state.lastRunAt || 0) < FAILURE_COOLDOWN_MS
  ) {
    return { ok: false, status: state.lastStatus, skipped: true };
  }

  if (inflight.has(id)) return inflight.get(id);

  const task = (async () => {
    let result;
    try {
      result = await provider.run(ui);
    } catch (error) {
      console.error("[ai-offpeak]", id, error);
      result = { ok: false, status: "network" };
    }
    await writeProviderState(id, {
      lastRunAt: Date.now(),
      lastStatus: result?.ok ? "ok" : result?.status || "error",
      lastReason: reason,
    });
    return result || { ok: false, status: "error" };
  })().finally(() => {
    inflight.delete(id);
  });

  inflight.set(id, task);
  return task;
}

/** 刷新失败时再试一次“叫醒已经打开的页面”，页面自己的登录态通常还能用。 */
async function refreshProvider(id, reason = "popup") {
  const result = await runProvider(id, reason);
  // 暂停或该供应商被隐藏时，连“叫醒已打开页面”也不做——彻底不主动刷新。
  if (result.ok || result.status === "paused" || result.status === "disabled") return result;
  const tabs = await refreshOpenTabs(PROVIDERS[id].pattern);
  return { ...result, via: tabs > 0 ? "tabs" : "harvest", tabs };
}

async function refreshDeepseek(reason = "popup") {
  return refreshProvider("deepseek", reason);
}

async function refreshArk(reason = "popup") {
  return refreshProvider("ark", reason);
}

/* ------------------------------------------------------------------ */
/* 自动刷新闹钟                                                        */
/* ------------------------------------------------------------------ */

async function scheduleAutoAlarm() {
  const ui = await readUI();
  const minutes = ui.autoOn ? ui.autoRefreshMinutes : 0;
  let current = null;
  try {
    current = await chrome.alarms.get(AUTO_ALARM);
  } catch {}

  if (minutes < 5) {
    if (current) {
      try {
        await chrome.alarms.clear(AUTO_ALARM);
      } catch {}
    }
    return 0;
  }
  // service worker 每次唤醒都会跑到这里，周期没变就别重建——否则每次唤醒都会
  // 把下一次触发重置成 2 分钟后。
  if (current && current.periodInMinutes === minutes) return minutes;

  try {
    await chrome.alarms.clear(AUTO_ALARM);
  } catch {}
  chrome.alarms.create(AUTO_ALARM, {
    // 第一次也等满一个周期：装好 / 打开开关后不会立刻闪一个后台页签。
    delayInMinutes: minutes,
    periodInMinutes: minutes,
  });
  return minutes;
}

/* ------------------------------------------------------------------ */
/* 消息                                                                */
/* ------------------------------------------------------------------ */

let queue = Promise.resolve();

function handleMessage(message, sender) {
  if (!message || message.type !== "ai-offpeak:data") return;
  if (message.source === "deepseek") {
    if (message.payload) {
      queue = queue
        .then(() => handleDeepseek(message.payload, message.meta))
        .catch((error) => console.error("[ai-offpeak]", error));
    }
  } else if (message.source === "ark") {
    if (message.payload) {
      // 先喂给正在等数据的采集任务（不落盘也能立刻结束等待）。
      deliverArkPayload(sender?.tab?.id, message.payload);
      queue = queue
        .then(async () => {
          await handleArk(message.payload);
          await markArkStatus("ok");
        })
        .catch((error) => console.error("[ai-offpeak]", error));
    }
  }
}

/**
 * 旧版本（1.1 及更早）会自动打开一个钉住的订阅页，并把请求模板存在本机用于
 * 后台重放。升级到这里时把残余数据和那个页签一起清掉。
 *
 * 页签 ID 只在一次浏览器会话里有效，重启后 Chrome 恢复固定页签时会换新 ID，
 * 所以除了按 ID 关闭，还要做一次按地址的兜底清理。兜底只执行一次，避免以后
 * 误关用户自己固定下来的方舟页签。
 */
async function cleanupLegacy() {
  const stored = await chrome.storage.local.get({ [LEGACY_TAB_KEY]: null });
  const id = stored[LEGACY_TAB_KEY];
  if (typeof id === "number") {
    try {
      const tab = await chrome.tabs.get(id);
      if (tab?.pinned && sourceFor(tab.url) === "ark") await chrome.tabs.remove(id);
    } catch {
      // 页签已经不在了
    }
  }
  await chrome.storage.local.remove([LEGACY_TAB_KEY, "arkRequests", "deepseekRequest"]);

  const { legacyPinnedSwept } = await chrome.storage.local.get({ legacyPinnedSwept: false });
  if (legacyPinnedSwept) return;

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ pinned: true });
  } catch {
    return;
  }
  const stale = tabs.filter((tab) => typeof tab.id === "number" && sourceFor(tab.url) === "ark");
  await Promise.all(stale.map((tab) => chrome.tabs.remove(tab.id).catch(() => {})));
  await chrome.storage.local.set({ legacyPinnedSwept: true });
}

let legacyCleanupStarted = false;

/**
 * 浏览器启动/扩展更新时各跑一次。Chrome 恢复固定页签比扩展加载稍晚，
 * 所以在几秒后再补一次，确保旧版留下的页签能被关掉。
 */
function scheduleLegacyCleanup() {
  if (legacyCleanupStarted) return;
  legacyCleanupStarted = true;
  cleanupLegacy().catch((error) => console.error("[ai-offpeak]", error));
  setTimeout(() => {
    cleanupLegacy().catch((error) => console.error("[ai-offpeak]", error));
  }, 4000);
}

function refresh() {
  updateIcon().catch((error) => console.error("[ai-offpeak]", error));
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== "ai-offpeak:refresh-now") return;
  const task =
    message.provider === "ark" ? refreshArk("popup") : refreshDeepseek("popup");
  task
    .then((result) => sendResponse(result))
    .catch((error) => sendResponse({ ok: false, reason: String(error?.message || error) }));
  return true;
});

chrome.runtime.onMessage.addListener(handleMessage);
chrome.runtime.onInstalled.addListener(() => {
  scheduleLegacyCleanup();
  scheduleAutoAlarm().catch(() => {});
  refresh();
});
chrome.runtime.onStartup.addListener(() => {
  scheduleAutoAlarm().catch(() => {});
  refresh();
});
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === AUTO_ALARM) {
    // 浏览器刚开就补触发的“错过的闹钟”：先跳过，等下一个周期或你打开弹窗。
    const startedAt = await sessionBootAt();
    if (Date.now() - startedAt < STARTUP_GRACE_MS) return;
    for (const id of PROVIDER_IDS) {
      runProvider(id, "alarm").catch((error) => console.error("[ai-offpeak]", error));
    }
    return;
  }
  // tick / switch 只做图标与时段更新，不联网。
  if (alarm.name === "tick" || alarm.name === "switch") refresh();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !("ui" in changes)) return;
  scheduleAutoAlarm().catch(() => {});
});
refresh();
scheduleLegacyCleanup();
sessionBootAt().catch(() => {});
scheduleAutoAlarm().catch(() => {});
