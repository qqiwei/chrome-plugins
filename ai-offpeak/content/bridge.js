// 内容脚本桥：把页面主世界里的数据转发给扩展后台，并提供刷新指令。
// 这里不读取、不保存任何 cookie 或 token。
(() => {
  const SOURCE = "ai-offpeak";

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.__aiOffpeak !== true) return;
    try {
      const pending = chrome.runtime.sendMessage({
        type: "ai-offpeak:data",
        source: data.source,
        payload: data.payload,
        meta: data.meta,
      });
      if (pending?.catch) pending.catch(() => {});
    } catch {
      // 扩展上下文失效（重载/卸载）时忽略
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "ai-offpeak:ping") {
      sendResponse({ ok: true });
      return;
    }
    if (message?.type === "ai-offpeak:refresh" || message?.type === "ai-offpeak:refresh-force") {
      window.postMessage(
        {
          __aiOffpeakCmd: "refresh",
          force: message.type === "ai-offpeak:refresh-force",
        },
        "*"
      );
    }
  });
  // 通知页面主世界：桥接脚本（重新）就绪，可以把最近一次数据再发一遍。
  // 扩展重载后旧的主世界脚本仍然活着，这一句能避免必须刷新页面。
  window.postMessage({ __aiOffpeakCmd: "hello" }, "*");
})();
