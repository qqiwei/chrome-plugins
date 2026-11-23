// 只在 platform.deepseek.com/usage 用量页的主世界运行。
// 读取页面自己的登录态 userToken，调用用量接口，把“日期 + 金额”发给扩展。
// 用量页关掉后扩展不会再自行请求，只保留上次读到的数字。
(() => {
  if (window.__aiOffpeakDeepseekV4) return;
  window.__aiOffpeakDeepseekV4 = true;

  const TZ = 8 * 3600; // 北京时间，秒
  const THROTTLE_MS = 5 * 60 * 1000;
  const COST_URL = "https://platform.deepseek.com/api/v0/usage/by_api_key/cost";
  const SUMMARY_URL = "https://platform.deepseek.com/api/v0/users/get_user_summary";

  function post(payload, meta) {
    window.postMessage(
      { __aiOffpeak: true, source: "deepseek", payload, meta },
      "*"
    );
  }

  function readToken() {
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

  function beijingDayStartSec(ms) {
    const d = new Date(ms + TZ * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000 - TZ;
  }

  const PLATFORM_HEADERS = {
    Accept: "application/json",
    "x-client-platform": "web",
    "x-app-version": "1.0.0",
  };

  async function fetchJson(url, token) {
    const res = await fetch(url, {
      headers: { ...PLATFORM_HEADERS, Authorization: `Bearer ${token}` },
      credentials: "include",
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, json: await res.json() };
  }

  /** 有些接口用 HTTP 200 + 错误码表示登录失效，需要从返回体里识别。 */
  function isAuthError(json) {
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

  /** 只保留钱包余额和累计消费，丢弃其他账户字段。 */
  function slimAccount(json) {
    const top = json?.data?.biz_data ? json.data : json;
    const biz = top?.biz_data ?? top;
    if (!biz || typeof biz !== "object") return null;
    const wallets = (rows) =>
      (Array.isArray(rows) ? rows : [])
        .map((row) => ({ currency: row?.currency, balance: row?.balance }))
        .filter((row) => row.currency && row.balance != null);
    const costs = (Array.isArray(biz.total_costs) ? biz.total_costs : [])
      .map((row) => ({ currency: row?.currency, amount: row?.amount }))
      .filter((row) => row.currency && row.amount != null);
    return {
      normal_wallets: wallets(biz.normal_wallets),
      bonus_wallets: wallets(biz.bonus_wallets),
      total_costs: costs,
    };
  }

  /* -------------------- 页面卡片兜底 -------------------- */

  function firstAmount(text) {
    const clean = String(text || "").replace(/[,，\s¥￥$]/g, "");
    const match = clean.match(/-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const value = Number(match[0]);
    return Number.isFinite(value) ? value : null;
  }

  /**
   * 用量页会把“充值余额”和“累计消费”放在 data-usage-layout-card 卡片里。
   * 接口字段变化时直接用页面已显示的数字兜底。
   */
  function readUsageCards() {
    const nodes = Array.from(
      document.querySelectorAll("[data-usage-layout-card], [data-usage-layout]")
    );
    let balance = null;
    let cost = null;
    let currency = "CNY";

    for (const node of nodes) {
      const text = String(node.innerText || node.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (!text || text.length > 180) continue;
      if (/\$|USD/i.test(text)) currency = "USD";
      if (balance === null && /充值余额|账户余额|当前余额|余额/.test(text)) {
        balance = firstAmount(text);
      }
      if (cost === null && /累计消费|累计费用|总消费|消费总额|累计消费金额/.test(text)) {
        cost = firstAmount(text);
      }
      if (balance !== null && cost !== null) break;
    }

    if (balance === null && cost === null) return null;
    return { currency, balance, cost };
  }

  function slimDomAccount() {
    const found = readUsageCards();
    if (!found) return null;
    const wallets =
      found.balance == null
        ? []
        : [{ currency: found.currency, balance: String(found.balance) }];
    const costs =
      found.cost == null
        ? []
        : [{ currency: found.currency, amount: String(found.cost) }];
    if (!wallets.length && !costs.length) return null;
    return { normal_wallets: wallets, bonus_wallets: [], total_costs: costs };
  }

  let lastDomAccount = "";
  let apiAccountComplete = false;

  function syncDomAccount() {
    if (apiAccountComplete) return;
    const account = slimDomAccount();
    if (!account) return;
    const key = JSON.stringify(account);
    if (key === lastDomAccount) return;
    lastDomAccount = key;
    post({ accountOnly: true, account });
  }

  async function load(force = false) {
    const token = readToken();
    if (!token) {
      post({ error: "no-login" });
      return;
    }

    const end = beijingDayStartSec(Date.now()) + 86400; // 明天 00:00
    const start = end - 7 * 86400;

    try {
      if (!force) {
        const last = Number(sessionStorage.getItem("ai-offpeak:ds-fetch") || 0);
        if (Date.now() - last < THROTTLE_MS) return;
      }
    } catch {
      // 某些页面会禁用 sessionStorage，忽略节流即可
    }

    const costUrl = `${COST_URL}?start=${start}&end=${end}&tz=${TZ}`;
    const summaryUrl = SUMMARY_URL;

    try {
      const [costResult, summaryResult] = await Promise.allSettled([
        fetchJson(costUrl, token),
        fetchJson(summaryUrl, token),
      ]);

      const account =
        summaryResult.status === "fulfilled" && summaryResult.value.ok
          ? slimAccount(summaryResult.value.json)
          : null;
      apiAccountComplete = Boolean(
        account &&
          (account.normal_wallets.length || account.bonus_wallets.length) &&
          account.total_costs.length
      );

      if (costResult.status !== "fulfilled" || !costResult.value.ok) {
        const status =
          costResult.status === "fulfilled" ? Number(costResult.value.status) : 0;
        post({
          error:
            status === 401 || status === 403
              ? "login-expired"
              : status
                ? `http-${status}`
                : "network",
          account,
        });
        return;
      }

      const json = costResult.value.json;
      if (isAuthError(json)) {
        post({ error: "login-expired", account });
        return;
      }
      const biz = json?.data?.biz_data ?? json?.biz_data;
      const entries = Array.isArray(biz) ? biz : Array.isArray(biz?.data) ? biz.data : [];
      if (!entries.length && json?.code !== 0) {
        post({ error: "bad-response", account });
        return;
      }

      const entry = entries.find((item) => item?.currency === "CNY") || entries[0] || {
        currency: "CNY",
        series: [],
      };
      const buckets = [];
      for (const series of entry.series || []) {
        for (const bucket of series.buckets || []) {
          const time = Number(bucket?.time);
          if (!Number.isFinite(time)) continue;
          buckets.push({ time, cost: Number(bucket?.cost || 0) });
        }
      }

      try {
        sessionStorage.setItem("ai-offpeak:ds-fetch", String(Date.now()));
      } catch {}
      post(
        { currency: entry.currency || "CNY", buckets, account },
        { start, end, tz: TZ, now: Date.now() }
      );
    } catch {
      post({ error: "network" });
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.__aiOffpeakCmd === "refresh") load(Boolean(event.data.force));
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      load();
      syncDomAccount();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => load(), { once: true });
  } else {
    load();
  }
  setTimeout(() => load(), 2500);
  setTimeout(syncDomAccount, 1500);
  // 只读取页面已经渲染出来的余额卡片，不发请求。
  setInterval(() => {
    if (!document.hidden) syncDomAccount();
  }, 3000);
})();
