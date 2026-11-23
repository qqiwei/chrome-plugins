// 只在 console.volcengine.com/ark/*/subscription/* 的订阅页主世界运行。
// 监听页面自己发出的额度请求，只把 5 小时 / 周 / 月三个窗口的用量数字发给扩展。
// 刷新时在页面内重放同一条额度请求（请求头和 cookie 都留在页面内存），不保存账号信息。
(() => {
  // 版本号：扩展更新后即使控制台页面没刷新，新注入的脚本也能接管。
  // 改动本文件时务必递增，否则已打开的页签会继续跑旧逻辑。
  const VERSION = 5;
  const loaded = window.__aiOffpeakArkLoaded;
  if (loaded && loaded.version === VERSION) return;
  window.__aiOffpeakArkLoaded = { version: VERSION };

  const SOFT_MIN_INTERVAL_MS = 60_000;

  let lastSent = "";
  let lastPayload = null;
  let lastSoftAt = 0;
  /** type -> 最近一次返回额度数据的请求，只在页面内存里保留，用于页面内重放。 */
  const requests = new Map();

  function post(found, force = false) {
    lastPayload = found;
    const key = JSON.stringify(found);
    if (!force && key === lastSent) return;
    lastSent = key;
    window.postMessage({ __aiOffpeak: true, source: "ark", payload: found }, "*");
  }

  function remember(type, request) {
    if (!request?.url) return;
    // 只在当前页面内存里记下这条请求，供本页刷新时重放；
    // 不保存到扩展存储，页面关掉就没了。
    requests.set(type, {
      url: new URL(request.url, location.href).href,
      method: request.method || "GET",
      body: request.body ?? null,
      headers: request.headers || {},
    });
  }

  function slimCoding(items) {
    return items
      .map((item) => ({
        Level: item?.Level ?? item?.level,
        Percent: item?.Percent ?? item?.percent,
        ResetTimestamp: item?.ResetTimestamp ?? item?.resetTimestamp ?? item?.ResetTime,
      }))
      .filter((item) => item.Level && Number.isFinite(Number(item.Percent)));
  }

  function slimAgent(node) {
    const out = { PlanType: node.PlanType ?? node.planType ?? null };
    for (const field of ["AFPFiveHour", "AFPWeekly", "AFPMonthly"]) {
      const win = node[field];
      if (win && typeof win === "object") {
        out[field] = {
          Quota: win.Quota ?? win.quota,
          Used: win.Used ?? win.used,
          ResetTime: win.ResetTime ?? win.resetTime,
        };
      }
    }
    return out;
  }

  function extract(node, depth = 0, seen = new Set()) {
    if (!node || typeof node !== "object" || depth > 8) return null;
    if (seen.has(node)) return null;
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        const found = extract(item, depth + 1, seen);
        if (found) return found;
      }
      return null;
    }

    const coding = node.QuotaUsage ?? node.quotaUsage;
    if (Array.isArray(coding)) {
      const quotaUsage = slimCoding(coding);
      if (quotaUsage.length) return { type: "coding", quotaUsage };
    }

    if (
      node.AFPFiveHour ||
      node.AFPWeekly ||
      node.AFPMonthly ||
      node.afpFiveHour ||
      node.afpWeekly ||
      node.afpMonthly
    ) {
      const agent = slimAgent({
        AFPFiveHour: node.AFPFiveHour ?? node.afpFiveHour,
        AFPWeekly: node.AFPWeekly ?? node.afpWeekly,
        AFPMonthly: node.AFPMonthly ?? node.afpMonthly,
        PlanType: node.PlanType ?? node.planType,
      });
      if (agent.AFPFiveHour || agent.AFPWeekly || agent.AFPMonthly) {
        return { type: "agent", agent };
      }
    }

    for (const key of ["Result", "result", "Data", "data", "payload", "body"]) {
      if (node[key]) {
        const found = extract(node[key], depth + 1, seen);
        if (found) return found;
      }
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === "object") {
        const found = extract(value, depth + 1, seen);
        if (found) return found;
      }
    }
    return null;
  }

  function inspectText(text, request) {
    if (!text || text.length > 3 * 1024 * 1024) return null;
    try {
      const found = extract(JSON.parse(text));
      if (!found) return null;
      remember(found.type, request);
      post(found);
      return found;
    } catch {
      return null;
    }
  }

  function inspectResponse(url, response, request) {
    if (!url || !response) return Promise.resolve(null);
    const type = response.headers?.get?.("content-type") || "";
    if (!type.includes("json")) return Promise.resolve(null);
    const length = Number(response.headers?.get?.("content-length") || 0);
    if (length > 3 * 1024 * 1024) return Promise.resolve(null);
    return response
      .clone()
      .text()
      .then((text) => inspectText(text, request))
      .catch(() => null);
  }

  /* ------------------------------ 请求记录 ------------------------------ */

  const SKIP_HEADERS = new Set(["cookie", "host", "content-length", "origin", "referer"]);

  function pickHeaders(source) {
    const out = {};
    if (!source) return out;
    try {
      const headers = new Headers(source);
      headers.forEach((value, key) => {
        if (!SKIP_HEADERS.has(key.toLowerCase())) out[key] = value;
      });
    } catch {
      // 忽略无法读取的请求头
    }
    return out;
  }

  function serializeBody(body) {
    if (typeof body === "string") return body;
    if (body && typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
      return body.toString();
    }
    return null;
  }

  function describeFetch(args) {
    const input = args[0];
    const init = args.length > 1 && args[1] ? args[1] : null;
    const url =
      typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : String(input?.url || "");
    const method = String(
      init?.method || (input instanceof Request ? input.method : "GET") || "GET"
    ).toUpperCase();
    const headers = pickHeaders(init?.headers || (input instanceof Request ? input.headers : null));
    return { url, method, body: serializeBody(init?.body), headers };
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = function (...args) {
      const promise = originalFetch.apply(this, args);
      try {
        const request = describeFetch(args);
        promise.then((response) => inspectResponse(request.url, response, request)).catch(() => {});
      } catch {
        // 忽略监听失败
      }
      return promise;
    };
  }

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const originalSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    try {
      (this.__aiOffpeakHeaders ||= {})[name] = value;
    } catch {}
    return originalSetHeader.call(this, name, value);
  };

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__aiOffpeakUrl = url;
    this.__aiOffpeakMethod = String(method || "GET").toUpperCase();
    this.__aiOffpeakHeaders = {};
    return originalOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function (body, ...rest) {
    const request = {
      url: this.__aiOffpeakUrl,
      method: this.__aiOffpeakMethod || "GET",
      body: serializeBody(body),
      headers: this.__aiOffpeakHeaders || {},
    };
    this.addEventListener("load", function () {
      try {
        const type = this.getResponseHeader("content-type") || "";
        if (!type.includes("json")) return;
        if (this.responseType === "json") {
          const found = extract(this.response);
          if (found) {
            remember(found.type, request);
            post(found);
          }
        } else {
          inspectText(this.responseText, request);
        }
      } catch {
        // 忽略监听失败
      }
    });
    return originalSend.call(this, body, ...rest);
  };

  /* ------------------------------ 刷新 ------------------------------ */

  async function replay(request) {
    if (!request?.url) return false;
    const target = new URL(request.url, location.href).href;
    if (!target.startsWith("https://console.volcengine.com/")) return false;
    const headers = { ...(request.headers || {}) };
    const init = {
      method: request.method || "GET",
      credentials: "include",
      cache: "no-store",
      headers,
    };
    if (request.body != null) {
      init.body = request.body;
      if (!headers["content-type"] && !headers["Content-Type"]) {
        init.headers["content-type"] = "application/json";
      }
    }
    const response = await originalFetch.call(window, target, init);
    const found = await inspectResponse(target, response, request);
    return Boolean(found);
  }

  async function refresh(force) {
    const now = Date.now();
    if (!force && now - lastSoftAt < SOFT_MIN_INTERVAL_MS) return;
    lastSoftAt = now;

    for (const request of requests.values()) {
      try {
        await replay(request);
      } catch {
        // 重放失败时继续尝试其余请求
      }
    }
    // 手动刷新时即使数据没变也回传一次，让弹窗的“更新时间”动起来。
    if (force && lastPayload) post(lastPayload, true);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (event.data?.__aiOffpeakCmd === "hello" && lastPayload) {
      post(lastPayload, true);
      return;
    }
    if (event.data?.__aiOffpeakCmd === "refresh") {
      refresh(Boolean(event.data.force));
    }
  });

  // 只有用户切回这个页签时才顺手刷新一次，不再定时在后台重放请求。
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh(false);
  });
})();
