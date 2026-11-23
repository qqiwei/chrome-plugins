import {
  PRICES,
  endOfBeijingDay,
  formatMoney,
  formatMonthDayTime,
  formatPrice,
  kindAt,
  monthWindowFraction,
  nowPercent,
  weekFromToday,
  zoneParts,
} from "./clock.js";
import { deepseekChartModel, forecastMonthlyQuota } from "./data.js";
import { DEV_USAGE, estimateImplementationCost } from "./cost.js";

/* ------------------------------------------------------------------ */
/* 常量与状态                                                          */
/* ------------------------------------------------------------------ */

const URLS = {
  dsUsage: "https://platform.deepseek.com/usage",
  arkCoding:
    "https://console.volcengine.com/ark/region:cn-beijing/subscription/coding-plan",
  arkAgent:
    "https://console.volcengine.com/ark/region:cn-beijing/subscription/agent-plan",
  codingQuota:
    "https://ark.volcengine.com/region:cn-beijing/docs/coding-plan-personal-faq#plan-quota-limit",
};

const ARK_PLANS = {
  coding: { name: "Coding Plan" },
  agent: { name: "Agent Plan" },
};

const WINDOWS = [
  { key: "fiveHour", label: "5 小时" },
  { key: "monthly", label: "每月" },
];

const DEFAULT_UI = {
  tab: "provider",
  provider: "ark",
  arkPlan: "coding",
  // 后台自动刷新：总开关 + 间隔（分钟）。
  autoRefresh: true,
  autoRefreshMinutes: 30,
  // 出厂默认显示三个套餐；关闭后对应的供应商/套餐页签会隐藏。
  enabled: {
    arkCoding: true,
    arkAgent: true,
    deepseek: true,
  },
};

const AUTO_MINUTES = [0, 15, 30, 60];

const hasChrome = typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
const UI_KEY = "ai-offpeak-ui";

let ui = structuredClone(DEFAULT_UI);
let deepseekUsage = null;
let arkUsage = null;

/* ------------------------------------------------------------------ */
/* 演示数据（只在浏览器预览页面里使用）                                */
/* ------------------------------------------------------------------ */

function demoData() {
  const now = Date.now();
  const today = new Date();
  const costs = [1.2, 0.45, 3.8, 0, 2.1, 1.75, 4.2];
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    days.push({ date: zoneParts(d).dateKey, cost: costs[6 - i] });
  }
  const total = Number(days.reduce((sum, day) => sum + day.cost, 0).toFixed(2));

  return {
    deepseekUsage: {
      status: "ok",
      currency: "CNY",
      days,
      total,
      account: {
        currency: "CNY",
        toppedUp: 25,
        granted: 5,
        total: 30,
        totalCost: 129.65,
      },
      updatedAt: now - 3 * 60000,
    },
    arkUsage: {
      coding: {
        fiveHour: { usedPercent: 8.4, remainingPercent: 91.6, resetAt: now + 4 * 3600000 },
        weekly: { usedPercent: 31.2, remainingPercent: 68.8, resetAt: now + 2 * 86400000 },
        monthly: { usedPercent: 12.6, remainingPercent: 87.4, resetAt: now + 18 * 86400000 },
      },
      agent: {
        planType: "Small",
        fiveHour: {
          quota: 2000,
          used: 150,
          remaining: 1850,
          usedPercent: 7.5,
          remainingPercent: 92.5,
          resetAt: now + 4 * 3600000,
        },
        weekly: {
          quota: 7000,
          used: 2100,
          remaining: 4900,
          usedPercent: 30,
          remainingPercent: 70,
          resetAt: now + 2 * 86400000,
        },
        monthly: {
          quota: 20000,
          used: 4200,
          remaining: 15800,
          usedPercent: 21,
          remainingPercent: 79,
          resetAt: now + 18 * 86400000,
        },
      },
      updatedAt: now - 5 * 60000,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 存储                                                               */
/* ------------------------------------------------------------------ */

function normalizeUI(input) {
  const next = { ...DEFAULT_UI, ...(input || {}) };
  // 兼容 2.3 及更早版本：旧的顶级“方舟 / DeepSeek”现在是供应商子页签。
  if (next.tab === "ark" || next.tab === "deepseek") {
    next.provider = next.tab;
    next.tab = "provider";
  }
  next.tab = ["provider", "price", "cost"].includes(next.tab) ? next.tab : "provider";
  next.provider = next.provider === "deepseek" ? "deepseek" : "ark";
  next.arkPlan = next.arkPlan === "agent" ? "agent" : "coding";

  const autoMinutes = Number(next.autoRefreshMinutes);
  next.autoRefreshMinutes = AUTO_MINUTES.includes(autoMinutes) ? autoMinutes : 30;
  next.autoRefresh = next.autoRefresh !== false && next.autoRefreshMinutes > 0;

  const enabled = next.enabled && typeof next.enabled === "object" ? next.enabled : {};
  next.enabled = {
    arkCoding: enabled.arkCoding !== false,
    arkAgent: enabled.arkAgent !== false,
    deepseek: enabled.deepseek !== false,
  };

  // 当前供应商标/套餐被隐藏时，自动落到仍然可见的那一个。
  const arkVisible = next.enabled.arkCoding || next.enabled.arkAgent;
  if (next.provider === "ark" && !arkVisible && next.enabled.deepseek) next.provider = "deepseek";
  if (next.provider === "deepseek" && !next.enabled.deepseek && arkVisible) next.provider = "ark";
  if (next.arkPlan === "coding" && !next.enabled.arkCoding) next.arkPlan = "agent";
  if (next.arkPlan === "agent" && !next.enabled.arkAgent) next.arkPlan = "coding";
  return next;
}

function visibleProviders() {
  const out = [];
  if (ui.enabled.arkCoding || ui.enabled.arkAgent) out.push("ark");
  if (ui.enabled.deepseek) out.push("deepseek");
  return out;
}

function visibleArkPlans() {
  const out = [];
  if (ui.enabled.arkCoding) out.push("coding");
  if (ui.enabled.arkAgent) out.push("agent");
  return out;
}

async function loadAll() {
  if (hasChrome) {
    const stored = await chrome.storage.local.get({
      ui: DEFAULT_UI,
      deepseekUsage: null,
      arkUsage: null,
    });
    ui = normalizeUI(stored.ui);
    deepseekUsage = stored.deepseekUsage;
    arkUsage = stored.arkUsage;
  } else {
    try {
      ui = normalizeUI(JSON.parse(localStorage.getItem(UI_KEY) || "null"));
    } catch {
      ui = structuredClone(DEFAULT_UI);
    }
    const demo = demoData();
    deepseekUsage = demo.deepseekUsage;
    arkUsage = demo.arkUsage;
  }
}

async function saveUI() {
  if (hasChrome) {
    await chrome.storage.local.set({ ui });
  } else {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify(ui));
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* DOM                                                                */
/* ------------------------------------------------------------------ */

const $ = (id) => document.getElementById(id);
const els = {
  brandMark: $("brand-mark"),
  sub: $("sub"),
  tabs: Array.from(document.querySelectorAll(".tab")),
  viewProvider: $("view-provider"),
  viewPrice: $("view-price"),
  viewCost: $("view-cost"),
  providerButtons: Array.from(document.querySelectorAll(".provider-btn")),
  providerSwitch: $("provider-switch"),
  providerArk: $("provider-ark"),
  providerDeepseek: $("provider-deepseek"),
  providerEmpty: $("provider-empty"),
  planButtons: Array.from(document.querySelectorAll(".plan-btn")),
  planSwitch: $("plan-switch"),
  menuBtn: $("usage-menu-btn"),
  menu: $("usage-menu"),
  menuChecks: Array.from(document.querySelectorAll("#usage-menu [data-plan-key]")),
  menuAuto: Array.from(document.querySelectorAll("#usage-menu [data-auto-minutes]")),
  autoSwitch: $("auto-switch"),
  autoSwitchLabel: $("auto-switch-label"),
  arkUsageTitle: $("ark-usage-title"),
  arkUpdated: $("ark-updated"),
  arkUsage: $("ark-usage"),
  arkHint: $("ark-hint"),
  dsTotal: $("ds-total"),
  dsUpdated: $("ds-updated"),
  dsAuto: $("ds-auto"),
  arkAuto: $("ark-auto"),
  dsBalance: $("ds-balance"),
  dsBalanceSub: $("ds-balance-sub"),
  dsSpent: $("ds-spent"),
  dsAvg: $("ds-avg"),
  dsDays: $("ds-days"),
  dsChart: $("ds-chart"),
  dsChartLegend: $("ds-chart-legend"),
  dsHint: $("ds-hint"),
  week: $("week"),
  state: $("state"),
  stateText: $("state-text"),
  priceSub: $("price-sub"),
  priceHead: $("price-head"),
  prices: $("prices"),
  costTotal: $("cost-total"),
  costPeak: $("cost-peak"),
  costLines: $("cost-lines"),
  costHit: $("cost-hit"),
  costInput: $("cost-input"),
  costOutput: $("cost-output"),
  costRows: $("cost-rows"),
  costHint: $("cost-hint"),
};

/* ------------------------------------------------------------------ */
/* 格式化                                                             */
/* ------------------------------------------------------------------ */

function pctText(value) {
  return `${Number(value || 0).toFixed(1).replace(/\.0$/, "")}%`;
}

function intText(value) {
  return Number(value || 0).toLocaleString("zh-CN");
}

function afpText(value) {
  const n = Number(value || 0);
  if (n >= 1000) return intText(Math.round(n));
  return Number(n.toFixed(1)).toLocaleString("zh-CN");
}

/** 实际使用和“平均到今日”的对比说明。 */
function paceText(actual, expected, asPercent) {
  const diff = actual - expected;
  const threshold = asPercent ? 1 : Math.max(1, expected * 0.01);
  if (Math.abs(diff) <= threshold) return "与平均持平";
  const word = diff > 0 ? "高于" : "低于";
  return asPercent
    ? `${word}平均 ${pctText(Math.abs(diff))}`
    : `${word}平均 ${afpText(Math.abs(diff))} AFP`;
}

function updatedText(ts) {
  return ts ? `更新于 ${formatMonthDayTime(ts)}` : "未读取";
}

/** 距重置还有多久，例如“3 天 4 小时后重置”。 */
function formatRemaining(ts) {
  const diff = Number(ts) - Date.now();
  if (!Number.isFinite(diff)) return "";
  if (diff <= 0) return "即将重置";
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "不到 1 分钟后重置";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const parts = [];
  if (days) parts.push(`${days} 天`);
  if (hours) parts.push(`${hours} 小时`);
  if (mins) parts.push(`${mins} 分钟`);
  return `${parts.join(" ")}后重置`;
}

function minuteText(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** 余额按 7 天日均还能用多少天。 */
function daysLeftText(balance, average) {
  if (!Number.isFinite(balance) || !(average > 0)) return "—";
  if (balance <= 0) return "0 天";
  const days = balance / average;
  if (days < 10) return `${days.toFixed(1)} 天`;
  return `${Math.floor(days)} 天`;
}

/** 把 tokens 折成“万 / 亿”，避免六七位数挤在一起。 */
function tokenText(value) {
  const n = Number(value) || 0;
  if (n >= 100000000) return `${(n / 100000000).toFixed(2)} 亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)} 万`;
  return intText(Math.round(n));
}

/* ------------------------------------------------------------------ */
/* 渲染                                                               */
/* ------------------------------------------------------------------ */

function renderAll() {
  const now = new Date();
  const peak = kindAt(now) === "peak";
  els.brandMark.src = peak ? "icons/peak48.png" : "icons/off48.png";

  for (const tab of els.tabs) {
    const on = tab.dataset.tab === ui.tab;
    tab.classList.toggle("is-on", on);
    tab.setAttribute("aria-selected", String(on));
  }
  els.viewProvider.hidden = ui.tab !== "provider";
  els.viewPrice.hidden = ui.tab !== "price";
  els.viewCost.hidden = ui.tab !== "cost";

  const providers = visibleProviders();
  const plans = visibleArkPlans();
  const provider = providers.includes(ui.provider) ? ui.provider : providers[0] || null;

  els.sub.textContent =
    ui.tab === "provider"
      ? provider === "ark"
        ? "供应商 · 火山方舟 · DeepSeek V4.1 Flash 经济版"
        : provider === "deepseek"
          ? "供应商 · DeepSeek API key · V4.1 Flash"
          : "供应商 · 未选择套餐"
      : ui.tab === "price"
        ? "DeepSeek V4.1 Flash 峰谷价格"
        : "实现成本 · DeepSeek V4.1 Flash 官方价";

  for (const button of els.providerButtons) {
    const key = button.dataset.provider;
    const visible = providers.includes(key);
    button.hidden = !visible;
    const on = visible && key === provider;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-selected", String(on));
  }
  // 页签按当前可见数量均分可用宽度。
  els.providerSwitch.style.gridTemplateColumns = `repeat(${Math.max(1, providers.length)}, 1fr)`;
  els.providerSwitch.hidden = providers.length === 0;
  els.providerEmpty.hidden = providers.length > 0;
  els.providerArk.hidden = provider !== "ark";
  els.providerDeepseek.hidden = provider !== "deepseek";

  for (const button of els.planButtons) {
    const key = button.dataset.plan;
    const visible = plans.includes(key);
    button.hidden = !visible;
    const on = visible && key === ui.arkPlan;
    button.classList.toggle("is-on", on);
    button.setAttribute("aria-selected", String(on));
  }
  els.planSwitch.style.gridTemplateColumns = `repeat(${Math.max(1, plans.length)}, 1fr)`;

  for (const input of els.menuChecks) {
    input.checked = Boolean(ui.enabled[input.dataset.planKey]);
  }

  const autoOn = autoEnabled();
  for (const input of els.menuAuto) {
    const value = Number(input.dataset.autoMinutes);
    input.checked = autoOn ? value === ui.autoRefreshMinutes : value === 0;
  }
  const cadence = autoOn ? `自动 ${ui.autoRefreshMinutes} 分钟` : "自动刷新已关闭";
  els.dsAuto.textContent = cadence;
  els.arkAuto.textContent = cadence;
  els.autoSwitch.setAttribute("aria-checked", String(autoOn));
  els.autoSwitchLabel.textContent = autoOn ? `自动 ${ui.autoRefreshMinutes} 分` : "手动";

  renderArkUsage();
  renderChart();
  renderCost();
  renderWeek(now);
  renderPrices(now);
}

/** 月配额按日均消耗的预测文案。 */
function arkForecastText(f) {
  if (!f) return "按日均 —";
  if (f.usedPercent >= 100) return "本月已耗尽";
  if (!Number.isFinite(f.remainingDays)) return "按日均不会耗尽";

  const days =
    f.remainingDays < 1
      ? "不到 1 天"
      : `${Math.max(0, Math.floor(f.remainingDays))} 天`;
  if (f.earlyDays > 0.5) {
    return `还能用 ${days} · 提前约 ${Math.max(1, Math.round(f.earlyDays))} 天耗尽`;
  }
  return `还能用 ${days} · 不会提前耗尽`;
}

function arkForecastTitle(f, plan) {
  if (!f) return "月窗口不足 1 天，暂不按日均推算";
  if (f.usedPercent >= 100) return "本月配额已用完";
  const daily =
    plan === "agent" && f.quota > 0
      ? `${afpText(f.dailyAmount)} AFP/天`
      : `${pctText(f.dailyPercent)}/天`;
  if (!Number.isFinite(f.remainingDays)) {
    return `按日均 ${daily} 计算，本月配额不会耗尽`;
  }
  const tail = f.earlyDays > 0
    ? `，比重置提前 ${f.earlyDays.toFixed(1)} 天`
    : "，重置前不会用完";
  return `按日均 ${daily}，预计 ${f.remainingDays.toFixed(1)} 天后耗尽；距重置 ${f.daysToReset.toFixed(1)} 天${tail}`;
}

function renderArkUsage() {
  const plan = ui.arkPlan;
  const data = arkUsage?.[plan] || null;
  els.arkHint.classList.remove("warn");
  els.arkUsageTitle.innerHTML =
    `<a href="${URLS[plan === "coding" ? "arkCoding" : "arkAgent"]}" target="_blank" rel="noopener">` +
    `${ARK_PLANS[plan].name} 套餐用量</a>`;
  els.arkUpdated.textContent = updatedText(arkUsage?.updatedAt);

  els.arkUsage.innerHTML = "";
  for (const win of WINDOWS) {
    const item = data?.[win.key] || null;
    const row = document.createElement("div");
    row.className = "usage-row";

    const top = document.createElement("div");
    top.className = "usage-top";
    const label = document.createElement("span");
    label.className = "usage-label";
    label.textContent = win.label;
    const value = document.createElement("span");
    value.className = "usage-value";
    top.append(label, value);

    const bar = document.createElement("div");
    bar.className = "usage-bar";
    const fill = document.createElement("span");
    fill.className = "usage-fill";
    bar.appendChild(fill);

    const sub = document.createElement("div");
    sub.className = "usage-sub";
    const used = document.createElement("span");
    const reset = document.createElement("span");
    sub.append(used, reset);

    const isMonthly = win.key === "monthly";
    let metaParts = [];

    if (item) {
      const usedPct = Number(
        item.usedPercent ?? 100 - Number(item.remainingPercent ?? 100)
      );
      const usedShare = Math.max(0, Math.min(100, usedPct));
      const usedLabel =
        plan === "agent" && item.quota
          ? `已用 ${intText(item.used)} / ${intText(item.quota)} AFP（${pctText(usedPct)}）`
          : `已用 ${pctText(usedPct)}`;
      fill.style.width = `${usedShare}%`;
      fill.title = usedLabel;
      if (usedShare >= 80) {
        fill.classList.add("low");
        if (!isMonthly) value.classList.add("low");
      } else if (usedShare >= 50) {
        fill.classList.add("mid");
        if (!isMonthly) value.classList.add("mid");
      }
      if (plan === "agent" && item.quota) {
        if (!isMonthly) {
          // Agent Plan 的 5 小时行重点显示百分比，AFP 绝对值放到下方小字。
          value.textContent = `已用 ${pctText(usedPct)}`;
          used.textContent = `配额 ${intText(item.quota)} · 已用 ${intText(item.used)} AFP`;
        } else {
          value.textContent = `已用 ${intText(item.used)} AFP`;
          used.textContent = `配额 ${intText(item.quota)} · ${pctText(usedPct)}`;
        }
      } else {
        value.textContent = `已用 ${pctText(usedPct)}`;
      }

      // 月配额：叠加“按平均进度到今日结束应达到的用量”，短的画在上面。
      let monthlyForecast = null;
      if (isMonthly && item.resetAt) {
        const progress = monthWindowFraction(item.resetAt, new Date(endOfBeijingDay()));
        if (progress) {
          const expectedPercent = Math.max(0, Math.min(100, progress.fraction * 100));
          const expectedAmount = item.quota ? Number(item.quota) * progress.fraction : 0;
          const forecast = document.createElement("span");
          forecast.className = "usage-forecast";
          forecast.style.width = `${expectedPercent}%`;
          forecast.title = `按平均进度到今日应达到 ${pctText(expectedPercent)}`;
          bar.insertBefore(forecast, fill);

          const actualOnTop = usedPct <= expectedPercent;
          fill.style.zIndex = actualOnTop ? "2" : "1";
          forecast.style.zIndex = actualOnTop ? "1" : "2";
          // 实际用量超过平均线时，平均线改为棕红，提醒“跑超前了”。
          forecast.classList.toggle("over", !actualOnTop);
          forecast.title = `按平均进度到今日应达到 ${pctText(expectedPercent)}${
            actualOnTop ? "" : "（实际已超过）"
          }`;

          if (plan === "agent" && item.quota) {
            metaParts.push(
              `平均到今日结束 ${afpText(expectedAmount)} AFP · ${paceText(
                Number(item.used),
                expectedAmount,
                false
              )}`
            );
          } else {
            metaParts.push(
              `平均到今日结束 ${pctText(expectedPercent)} · ${paceText(
                usedPct,
                expectedPercent,
                true
              )}`
            );
          }

          monthlyForecast = forecastMonthlyQuota(item, progress, Date.now());
          value.textContent = arkForecastText(monthlyForecast);
          value.title = arkForecastTitle(monthlyForecast, plan);
          if (monthlyForecast) {
            if (monthlyForecast.earlyDays > 0.5) value.classList.add("low");
            else if (monthlyForecast.earlyDays > -2) value.classList.add("mid");
            const dailyLabel =
              plan === "agent" && item.quota
                ? `${afpText(monthlyForecast.dailyAmount)} AFP/天`
                : `${pctText(monthlyForecast.dailyPercent)}/天`;
            metaParts.push(`日均 ${dailyLabel}`);
            fill.title = `${usedLabel} · 日均 ${dailyLabel}`;
          }
        } else {
          value.textContent = arkForecastText(null);
          value.title = arkForecastTitle(null, plan);
        }
      } else if (isMonthly) {
        value.textContent = "窗口未开始";
      }

      if (item.resetAt) {
        reset.textContent = `重置 ${formatMonthDayTime(item.resetAt)}`;
        const rest = formatRemaining(item.resetAt);
        if (isMonthly) {
          // 月配额的“已用量”放在进度条下方的小字里，右上角让位给耗尽预测。
          used.textContent = rest ? `${usedLabel} · ${rest}` : usedLabel;
        } else if (plan === "agent") {
          if (rest) metaParts.push(rest);
        } else {
          used.textContent = rest || "";
        }
      } else {
        reset.textContent = "窗口未开始";
      }
    } else {
      row.classList.add("usage-empty");
      value.textContent = "—";
      fill.style.width = "0%";
      used.textContent = "未读取";
      reset.textContent = "";
    }

    row.append(top, bar, sub);
    if (metaParts.length) {
      const meta = document.createElement("div");
      meta.className = "usage-meta";
      meta.textContent = metaParts.join(" · ");
      row.appendChild(meta);
    }
    els.arkUsage.appendChild(row);
  }

  if (!data) {
    const prefix = autoEnabled() ? "扩展会在后台自动打开一次" : "自动刷新已关闭，打开一次";
    els.arkHint.innerHTML =
      plan === "agent"
        ? `还没有读取到 Agent Plan 用量：${prefix} <a href="${URLS.arkAgent}" target="_blank" rel="noopener">Agent Plan 订阅页</a> 取数；若一直为空，请确认账号已开通该套餐。`
        : `还没有读取到 Coding Plan 用量：${prefix} <a href="${URLS.arkCoding}" target="_blank" rel="noopener">Coding Plan 订阅页</a> 取数。` +
          `<a href="${URLS.codingQuota}" target="_blank" rel="noopener">Coding Plan</a> 官方只提供百分比。`;
  } else if (plan === "coding") {
    els.arkHint.innerHTML =
      "月配额条：实色为本月已用，浅色为按平均进度到今日结束应达到的用量；右上角按窗口内日均消耗推算是否会提前耗尽。" +
      `<a href="${URLS.codingQuota}" target="_blank" rel="noopener">Coding Plan</a>` +
      " 只提供百分比，没有绝对次数。";
  } else {
    els.arkHint.textContent =
      "月配额条：实色为本月已用，浅色为按平均进度到今日结束应达到的用量（按重置日往前推一个月计算）；右上角按窗口内日均消耗推算是否会提前耗尽。";
  }
}

function renderDeepseekStats(data, symbol, average) {
  const account = data?.account || null;
  const hasBalance =
    account && account.total != null && Number.isFinite(Number(account.total));
  const hasCost = account && account.totalCost != null && Number.isFinite(Number(account.totalCost));

  els.dsBalance.textContent = hasBalance ? formatMoney(account.total, symbol) : "—";
  if (hasBalance && Number(account.granted) > 0) {
    els.dsBalanceSub.textContent = `充值 ${formatMoney(account.toppedUp, symbol)} · 赠送 ${formatMoney(
      account.granted,
      symbol
    )}`;
  } else {
    els.dsBalanceSub.textContent = hasBalance ? "无赠送余额" : "";
  }

  els.dsSpent.textContent = hasCost ? formatMoney(account.totalCost, symbol) : "—";
  els.dsAvg.textContent = average > 0 ? `${formatMoney(average, symbol)}/天` : "—";
  els.dsDays.textContent =
    hasBalance && average > 0 ? daysLeftText(Number(account.total), average) : "—";
  els.dsChartLegend.hidden = !(average > 0);
}

const DS_USAGE_LINK = `<a href="${URLS.dsUsage}" target="_blank" rel="noopener">用量页</a>`;

/** 与方舟一致：登录失效用红色提示；有缓存数据时说明展示的是上次结果。 */
function renderDsHint(status, empty = false) {
  const cached = !empty && Boolean(status) && status !== "ok";
  const minutes = ui.autoRefreshMinutes;
  const auto = autoEnabled();
  els.dsHint.classList.toggle("warn", status === "no-login" || status === "login-expired");
  if (status === "no-login") {
    els.dsHint.innerHTML = cached
      ? `DeepSeek 未登录，以下为上次成功读取的数据；打开 ${DS_USAGE_LINK} 登录后会自动更新。`
      : `还没读到 DeepSeek 登录态：打开 ${DS_USAGE_LINK} 登录一次，扩展会自动记住，之后在后台读取。`;
  } else if (status === "login-expired") {
    els.dsHint.innerHTML = cached
      ? `DeepSeek 登录状态已失效，以下为上次成功读取的数据；请打开 ${DS_USAGE_LINK} 重新登录。`
      : `DeepSeek 登录状态已失效，请打开 ${DS_USAGE_LINK} 重新登录。`;
  } else if (status && status !== "ok") {
    els.dsHint.innerHTML = cached
      ? `读取失败，以下为上次成功读取的数据；请打开 ${DS_USAGE_LINK} 重试。`
      : `读取失败，请打开 ${DS_USAGE_LINK} 重试。`;
  } else if (empty) {
    els.dsHint.innerHTML = auto
      ? `还没有读取到 DeepSeek 数据：扩展会尝试自己打开一次用量页取登录态，失败时请打开 ${DS_USAGE_LINK} 登录一次。`
      : `还没有读取到 DeepSeek 数据：自动刷新已关闭，打开 ${DS_USAGE_LINK} 登录一次后就会读取。`;
  } else {
    els.dsHint.textContent = auto
      ? `数据来自 DeepSeek 用量页与账户概览；只读取金额和余额，不读取 API Key。登录态只留在本浏览器的扩展会话存储里，后台每 ${minutes} 分钟自动读一次。`
      : "数据来自 DeepSeek 用量页与账户概览；只读取金额和余额，不读取 API Key。自动刷新已关闭，只在你打开用量页时读取。";
  }
}

function renderChart() {
  const data = deepseekUsage;
  els.dsChart.innerHTML = "";

  const { days, average, symbol } = deepseekChartModel(data);

  renderDeepseekStats(data, symbol, average);

  if (!data || !days.length) {
    const empty = document.createElement("div");
    empty.className = "chart-empty";
    empty.textContent = "暂无数据";
    els.dsChart.appendChild(empty);
    els.dsTotal.textContent = "—";
    els.dsUpdated.textContent = "未读取";

    renderDsHint(data?.status, true);
    return;
  }

  const max =
    Math.max(0.0001, average, ...days.map((day) => Number(day.cost) || 0)) * 1.08;
  const todayKey = zoneParts(new Date()).dateKey;

  for (const day of days) {
    const cost = Number(day.cost) || 0;
    const isToday = day.date === todayKey;
    const column = document.createElement("div");
    column.className = `bar-col${isToday ? " today" : ""}`;
    column.title = `${day.date} ${formatMoney(cost, symbol)}`;

    const value = document.createElement("span");
    value.className = "bar-value";
    value.textContent = cost > 0 ? formatMoney(cost, symbol) : "0";
    const wrap = document.createElement("div");
    wrap.className = "bar-wrap";
    const bar = document.createElement("span");
    bar.className = "bar";
    bar.style.height = `${cost > 0 ? Math.max(2, (cost / max) * 62) : 0}px`;
    wrap.appendChild(bar);

    if (average > 0) {
      const line = document.createElement("span");
      line.className = "bar-avg";
      line.style.bottom = `${(average / max) * 100}%`;
      line.title = `近 7 天日均 ${formatMoney(average, symbol)}`;
      line.setAttribute("aria-hidden", "true");
      wrap.appendChild(line);
    }

    const date = document.createElement("span");
    date.className = "bar-date";
    date.textContent = isToday
      ? "今天"
      : `${Number(day.date.slice(5, 7))}/${Number(day.date.slice(8, 10))}`;

    column.append(value, wrap, date);
    els.dsChart.appendChild(column);
  }

  els.dsTotal.textContent = `7 天合计 ${formatMoney(data.total, symbol)}`;
  els.dsUpdated.textContent = updatedText(data.updatedAt);
  renderDsHint(data.status);
}

/** 实现成本：按源码规模与开发过程的读写倍数，套用当前峰谷价。 */
function renderCost() {
  const cost = estimateImplementationCost();
  const { stats, off, peak } = cost;
  const opencode = DEV_USAGE.opencode;

  els.costTotal.textContent = formatMoney(off.total);
  els.costPeak.textContent = `全程高峰约 ${formatMoney(peak.total)}`;
  els.costLines.textContent = `${intText(stats.lines)} 行`;
  els.costInput.textContent = tokenText(cost.missTokens);
  els.costHit.textContent = tokenText(cost.hitTokens);
  els.costOutput.textContent = tokenText(cost.outputTokens);

  const rows = [
    [
      "输入 · 未命中缓存",
      `${tokenText(cost.missTokens)} tokens × ¥${formatPrice(PRICES.deepseek.off.miss)}/M`,
      off.miss,
    ],
    [
      "输入 · 命中缓存",
      `${tokenText(cost.hitTokens)} tokens × ¥${formatPrice(PRICES.deepseek.off.hit)}/M`,
      off.hit,
    ],
    [
      "输出",
      `${tokenText(cost.outputTokens)} tokens × ¥${formatPrice(PRICES.deepseek.off.out)}/M`,
      off.out,
    ],
  ];

  els.costRows.innerHTML = "";
  for (const [label, detail, amount] of rows) {
    const row = document.createElement("div");
    row.className = "cost-row";
    const name = document.createElement("span");
    name.className = "cost-row-label";
    name.textContent = label;
    const tokens = document.createElement("span");
    tokens.className = "cost-row-tokens";
    tokens.textContent = detail;
    const price = document.createElement("span");
    price.className = "cost-row-price";
    price.textContent = formatMoney(amount);
    row.append(name, tokens, price);
    els.costRows.appendChild(row);
  }

  els.costHint.textContent =
    `开发过程按 ${opencode.sessions} 个 OpenCode 会话实测（${tokenText(
      opencode.input
    )} 未命中输入 / ${tokenText(opencode.cacheRead)} 缓存读 / ${tokenText(
      opencode.output
    )} 输出），其他 AI 工具按同量级估算，含 CLI 版本尝试后放弃的消耗。` +
    `最终源码 ${intText(stats.lines)} 行（约 ${tokenText(cost.codeTokens)} tokens）。` +
    "这里统一按 DeepSeek 官方单价折算，实际费用以各家账单为准。";
}

function renderWeek(now) {
  const peak = kindAt(now) === "peak";
  const parts = zoneParts(now);
  const percent = nowPercent(now);
  els.week.innerHTML = "";

  for (const day of weekFromToday(now)) {
    const row = document.createElement("div");
    row.className = `week-row${day.isToday ? " today" : ""}`;

    const label = document.createElement("span");
    label.className = "week-label";
    label.textContent = `${day.isToday ? "今天" : day.label} ${day.month}/${day.day}`;

    const track = document.createElement("div");
    track.className = "week-track";

    for (const segment of day.segments) {
      const seg = document.createElement("span");
      seg.className = `seg ${segment.kind}`;
      const width = ((segment.end - segment.start) / 1440) * 100;
      seg.style.width = `${width.toFixed(4)}%`;
      seg.title = `${day.month}/${day.day} ${
        segment.kind === "peak" ? "高峰" : "空闲"
      } ${minuteText(segment.start)}–${minuteText(segment.end)}`;
      track.appendChild(seg);
    }

    if (day.isToday) {
      const marker = document.createElement("span");
      marker.className = "week-now";
      marker.style.left = `${percent.toFixed(4)}%`;
      marker.title = `现在 ${minuteText(parts.minuteOfDay)}`;
      track.appendChild(marker);
    }

    row.append(label, track);
    els.week.appendChild(row);
  }

  els.state.classList.toggle("is-peak", peak);
  els.stateText.textContent = peak ? "当前高峰（原价）" : "当前空闲（五折）";
  els.priceSub.textContent = `北京时间 · 现在 ${minuteText(parts.minuteOfDay)}`;
}

function renderPrices(now) {
  const active = kindAt(now) === "peak" ? "peak" : "off";

  els.prices.innerHTML = [
    ["空闲", "off"],
    ["高峰", "peak"],
  ]
    .map(([label, kind]) => {
      const set = PRICES.deepseek[kind];
      const current = kind === active ? " is-current" : "";
      return (
        `<div class="price-row ${kind}${current}">` +
        `<span class="period">${label}</span>` +
        `<span>${formatPrice(set.out)}</span>` +
        `<span>${formatPrice(set.miss)}</span>` +
        `<span>${formatPrice(set.hit)}</span>` +
        "</div>"
      );
    })
    .join("");
}

/* ------------------------------------------------------------------ */
/* 刷新                                                               */
/* ------------------------------------------------------------------ */

/**
 * DeepSeek：只提醒已经打开的用量页刷新；没有页面就展示上次缓存。
 */
async function refreshDeepseekNow() {
  if (!hasChrome || !chrome.runtime?.sendMessage) return null;
  try {
    return await chrome.runtime.sendMessage({
      type: "ai-offpeak:refresh-now",
      provider: "deepseek",
    });
  } catch {
    return null;
  }
}

const ARK_SUBSCRIPTION_LINKS =
  `<a href="${URLS.arkCoding}" target="_blank" rel="noopener">Coding Plan</a>` +
  ` 或 <a href="${URLS.arkAgent}" target="_blank" rel="noopener">Agent Plan</a>`;

function setArkHint(html) {
  els.arkHint.classList.add("warn");
  els.arkHint.innerHTML = html;
}

/** 数据超过一个刷新周期（至少 5 分钟）没更新时，才提示，避免每次打开弹窗都闪一下。 */
function arkStale() {
  const ts = Number(arkUsage?.updatedAt || 0);
  const period = Math.max(5 * 60_000, (Number(ui.autoRefreshMinutes) || 30) * 60_000 * 1.5);
  return !ts || Date.now() - ts > period;
}

function showArkIssue(result) {
  if (!result || result.ok) return;
  if (!Number(arkUsage?.updatedAt) || !arkStale()) return;
  const status = arkUsage?.status;
  if (!autoEnabled()) {
    setArkHint(
      `自动刷新已关闭：打开 ${ARK_SUBSCRIPTION_LINKS} 时仍会读取。当前显示的是上次读取的数据。`
    );
    return;
  }
  setArkHint(
    status === "no-login"
      ? `没读到方舟登录态：打开 ${ARK_SUBSCRIPTION_LINKS} 登录一次，之后会在后台自动读取。`
      : `暂时没读到方舟用量：扩展会在下一个周期再试一次；也可以打开 ${ARK_SUBSCRIPTION_LINKS} 手动补一次。当前显示的是上次读取的数据。`
  );
}

/**
 * 方舟：后台会自己开一个非激活的订阅页取数（读完即关），这里只触发一次。
 */
async function refreshArkNow() {
  if (!hasChrome || !chrome.runtime?.sendMessage) return null;
  try {
    const result = await chrome.runtime.sendMessage({
      type: "ai-offpeak:refresh-now",
      provider: "ark",
    });
    showArkIssue(result);
    return result;
  } catch {
    return null;
  }
}

/** 顶栏开关 + 间隔，两者任一关闭都算不自动刷新。 */
function autoEnabled() {
  return ui.autoRefresh !== false && Number(ui.autoRefreshMinutes) >= 5;
}

function refreshActiveProvider() {
  // 关掉自动刷新后，弹窗也不主动去开页签：只展示上次读到的数据。
  if (!autoEnabled()) return;
  if (!visibleProviders().length) return;
  if (ui.provider === "ark") refreshArkNow();
  else refreshDeepseekNow();
}

/* ------------------------------------------------------------------ */
/* 事件                                                               */
/* ------------------------------------------------------------------ */

for (const tab of els.tabs) {
  tab.addEventListener("click", async () => {
    if (tab.dataset.tab !== ui.tab) {
      ui.tab = tab.dataset.tab;
      await saveUI();
      renderAll();
    }
    // 切到供应商页面就自动刷新一次，不依赖手动按钮。
    if (ui.tab === "provider") refreshActiveProvider(true);
  });
}

for (const button of els.providerButtons) {
  button.addEventListener("click", async () => {
    if (button.dataset.provider === ui.provider) return;
    ui.provider = button.dataset.provider;
    await saveUI();
    renderAll();
    refreshActiveProvider(true);
  });
}

for (const button of els.planButtons) {
  button.addEventListener("click", async () => {
    if (button.dataset.plan === ui.arkPlan) return;
    ui.arkPlan = button.dataset.plan;
    await saveUI();
    renderAll();
    refreshArkNow();
  });
}

function setMenuOpen(open) {
  els.menu.hidden = !open;
  els.menuBtn.setAttribute("aria-expanded", String(open));
}

els.menuBtn.addEventListener("click", (event) => {
  event.stopPropagation();
  setMenuOpen(els.menu.hidden);
});

els.menu.addEventListener("click", (event) => event.stopPropagation());
document.addEventListener("click", () => setMenuOpen(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setMenuOpen(false);
});

for (const input of els.menuChecks) {
  input.addEventListener("change", async () => {
    ui.enabled[input.dataset.planKey] = input.checked;
    ui = normalizeUI(ui);
    await saveUI();
    renderAll();
    refreshActiveProvider();
  });
}

for (const input of els.menuAuto) {
  input.addEventListener("change", async () => {
    const value = Number(input.dataset.autoMinutes);
    if (value > 0) {
      ui.autoRefreshMinutes = value;
      ui.autoRefresh = true;
    } else {
      ui.autoRefresh = false;
    }
    ui = normalizeUI(ui);
    await saveUI();
    renderAll();
    // 改完马上读一次，让用户立刻看到新节奏下的数据。
    if (ui.autoRefresh) refreshActiveProvider();
    setMenuOpen(false);
  });
}

// 顶栏开关：关掉后不再定时、也不再开页签，只展示缓存。
els.autoSwitch.addEventListener("click", async () => {
  const turningOn = !autoEnabled();
  ui.autoRefresh = turningOn;
  if (turningOn && Number(ui.autoRefreshMinutes) < 5) ui.autoRefreshMinutes = 30;
  ui = normalizeUI(ui);
  await saveUI();
  renderAll();
  if (turningOn) refreshActiveProvider();
});

if (hasChrome) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if ("ui" in changes) ui = normalizeUI(changes.ui.newValue);
    if ("deepseekUsage" in changes) deepseekUsage = changes.deepseekUsage.newValue;
    if ("arkUsage" in changes) arkUsage = changes.arkUsage.newValue;
    renderAll();
  });
}

/* ------------------------------------------------------------------ */
/* 启动                                                               */
/* ------------------------------------------------------------------ */

async function init() {
  await loadAll();
  renderAll();
  // 打开弹窗时只提醒已经打开的供应商页面刷新；没有页面就展示上次的缓存。
  refreshActiveProvider(true);
  // 每分钟只更新“现在”指针、当前时段和距重置时间，不再联网。
  setInterval(() => {
    renderAll();
  }, 60000);
}

init();
