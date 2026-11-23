import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

const RUNTIME_FILES = [
  "popup.js",
  "background.js",
  "harvest.js",
  "content/ark.js",
  "content/deepseek.js",
  "content/bridge.js",
];

test("运行时不会切换、跳转或重载用户正在看的标签页", () => {
  const forbidden = [
    /location\.reload\s*\(/,
    /location\.assign\s*\(/,
    /location\.href\s*=/,
    /window\.location\s*=/,
  ];
  for (const file of RUNTIME_FILES) {
    const source = read(file);
    for (const pattern of forbidden) {
      assert.doesNotMatch(source, pattern, `${file} 不应包含 ${pattern}`);
    }
  }
  for (const file of ["background.js", "harvest.js"]) {
    const source = read(file);
    assert.doesNotMatch(source, /chrome\.tabs\.update\s*\(/, `${file} 不应跳转页签`);
    assert.doesNotMatch(source, /chrome\.tabs\.reload\s*\(/, `${file} 不应重载页签`);
    assert.doesNotMatch(source, /active:\s*true/, `${file} 不应激活新页签`);
  }
  // 取数用的页签必须是“非激活 + 读完即关”。
  assert.match(read("harvest.js"), /chrome\.tabs\.create\(\{\s*url,\s*active: false\s*\}\)/);
  assert.match(read("harvest.js"), /if \(!reused\) await closeTab\(tabId\)/);
  for (const file of ["popup.js", "content/ark.js", "content/deepseek.js", "content/bridge.js"]) {
    assert.doesNotMatch(read(file), /chrome\.tabs\.update\s*\(/, `${file} 不应跳转标签页`);
  }
});

test("两个供应商共用同一条“静默页签取数”流水线", () => {
  const background = read("background.js");
  assert.match(background, /from "\.\/harvest\.js"/, "后台应复用 harvest.js");
  assert.match(background, /const PROVIDERS = \{/, "供应商应注册成统一表");
  assert.match(background, /enabled: \(ui\) => Boolean\(ui\.enabled\.deepseek\)/);
  assert.match(background, /enabled: \(ui\) => Boolean\(ui\.enabled\.arkCoding \|\| ui\.enabled\.arkAgent\)/);
  assert.match(background, /async function runProvider/, "刷新入口应统一");
  // 方舟也走页签采集，并把页面旁听到的配额回传喂给采集任务。
  assert.match(background, /async function collectArk/);
  assert.match(background, /deliverArkPayload/);
  // 一个闹钟、一个间隔设置管两个供应商。
  assert.match(background, /const AUTO_ALARM = "auto-refresh"/);
  assert.match(background, /periodInMinutes: minutes/);
  assert.match(background, /for \(const id of PROVIDER_IDS\)/);
});

test("DeepSeek：后台直接读用量，登录态只留在会话存储", () => {
  const background = read("background.js");
  assert.match(background, /\bfetch\s*\(/, "后台应能自己请求用量接口");
  assert.match(background, /chrome\.storage\.session\.set\(/, "登录态应写入 session 存储");
  assert.doesNotMatch(
    background,
    /chrome\.storage\.local\.set\(\{[^}]*DS_TOKEN_KEY/,
    "登录态不应写进 local 存储"
  );
  assert.match(background, /async function refreshOpenTabs/, "刷新失败时仍可提醒已打开的页面");
  assert.match(background, /if \(typeof tab\.id !== "number" \|\| tab\.discarded\) return/);
  assert.match(background, /async function pullDeepseek/, "后台应直接请求用量接口");
  assert.match(background, /GIVE_UP/, "没登录时不应等满超时");
});

test("只有订阅页 / 用量页才运行内容脚本", () => {
  const manifest = JSON.parse(read("manifest.json"));
  const arkScripts = manifest.content_scripts.filter((item) =>
    item.matches?.some((match) => match.includes("console.volcengine.com/ark"))
  );
  assert.ok(arkScripts.length >= 2);
  assert.ok(
    arkScripts.every((item) =>
      item.matches.every((match) => match.endsWith("/ark/*/subscription/*"))
    ),
    "方舟内容脚本只应匹配订阅页"
  );
  // 订阅页里的额度请求可能来自内嵌 iframe
  assert.ok(arkScripts.every((item) => item.all_frames === true));

  const dsScripts = manifest.content_scripts.filter((item) =>
    item.matches?.some((match) => match.includes("platform.deepseek.com"))
  );
  assert.ok(dsScripts.length >= 2);
  assert.ok(
    dsScripts.every((item) =>
      item.matches.every((match) => match === "https://platform.deepseek.com/usage*")
    ),
    "DeepSeek 内容脚本只应匹配用量页"
  );
});

test("扩展重载后，会在已打开的目标页面补注入内容脚本", () => {
  const source = read("background.js");
  assert.match(source, /chrome\.scripting\.executeScript/, "background.js 应补注入内容脚本");
  assert.match(source, /ai-offpeak:ping/, "background.js 应探测内容脚本是否存活");
  assert.match(source, /function sourceFor/, "补注入前应先确认页面匹配");
});

test("内容脚本重复注入不会重复启动", () => {
  assert.match(read("content/ark.js"), /__aiOffpeakArkLoaded/);
  assert.match(read("content/deepseek.js"), /__aiOffpeakDeepseekV4/);
});

test("弹窗刷新只提醒已打开页面，不再保存请求模板", () => {
  const html = read("popup.html");
  assert.doesNotMatch(html, /id="ark-refresh"/);
  assert.doesNotMatch(html, /class="refresh-btn"/);
  assert.match(read("popup.js"), /ai-offpeak:refresh-now/);
  assert.match(read("background.js"), /ai-offpeak:refresh-force/);
  assert.match(read("background.js"), /async function refreshArk/);
  assert.match(read("background.js"), /async function refreshDeepseek/);

  assert.doesNotMatch(
    read("background.js"),
    /handleArkTemplate|handleDeepseekTemplate|fetchArkDirect|fetchDeepseekDirect/,
    "后台不应再重放请求模板"
  );
  for (const file of ["content/ark.js", "content/deepseek.js", "content/bridge.js"]) {
    assert.doesNotMatch(read(file), /template/i, `${file} 不应再传请求模板`);
  }
});

test("升级时会清掉旧版钉住的页签和请求模板", () => {
  const background = read("background.js");
  assert.match(background, /async function cleanupLegacy/);
  assert.match(background, /chrome\.tabs\.remove\(id\)/);
  assert.match(background, /"arkRequests"/);
  assert.match(background, /"deepseekRequest"/);
  assert.match(background, /chrome\.storage\.local\.remove/);
  // 浏览器重启后页签 ID 会变，需要按地址兜底关一次旧版固定页签。
  assert.match(background, /chrome\.tabs\.query\(\{ pinned: true \}\)/);
  assert.match(background, /legacyPinnedSwept/);
  assert.match(background, /scheduleLegacyCleanup/);
});

test("三个套餐可勾选，页签按可见数量均分宽度", () => {
  const html = read("popup.html");
  const popup = read("popup.js");
  assert.match(html, /id="usage-menu-btn"/);
  assert.match(html, /data-plan-key="arkCoding"/);
  assert.match(html, /data-plan-key="arkAgent"/);
  assert.match(html, /data-plan-key="deepseek"/);
  assert.match(popup, /arkCoding: true/);
  assert.match(popup, /arkAgent: true/);
  assert.match(popup, /deepseek: true/);
  assert.match(popup, /visibleProviders/);
  assert.match(popup, /gridTemplateColumns/);
});

test("页面主世界脚本带版本号，扩展更新后能替换旧脚本", () => {
  assert.match(read("content/ark.js"), /const VERSION = 5/);
});

test("DeepSeek 登录失效时保留缓存数据", () => {
  const background = read("background.js");
  assert.match(background, /\.\.\.\(previous \|\| \{\}\)/, "错误回包应合并上次数据");
  const popup = read("popup.js");
  assert.match(popup, /deepseekChartModel/, "空状态只看 days，不看 status");
  assert.doesNotMatch(popup, /data\.status !== "ok"/);
});

test("DeepSeek 概览不使用表格", () => {
  const html = read("popup.html");
  const css = read("popup.css");
  assert.match(html, /class="ds-summary"/);
  assert.doesNotMatch(html, /class="ds-stats"/);
  assert.doesNotMatch(css, /\.ds-stats/);
});

test("顶栏开关能暂停自动刷新，且开机时不抢跑", () => {
  const html = read("popup.html");
  assert.match(html, /id="auto-switch"/);
  assert.match(html, /role="switch"/);

  const popup = read("popup.js");
  assert.match(popup, /function autoEnabled\(\)/);
  assert.match(popup, /if \(!autoEnabled\(\)\) return;/, "关闭后弹窗不应主动取数");
  assert.match(popup, /autoRefresh: true/);

  const background = read("background.js");
  assert.match(background, /STARTUP_GRACE_MS/, "应识别开机补触发的闹钟");
  assert.match(background, /status: "paused"/, "暂停时不排期也不开页签");
  assert.match(background, /delayInMinutes: minutes,/, "第一次也等满一个周期");
});
