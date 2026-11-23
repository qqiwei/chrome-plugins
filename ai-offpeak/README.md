# AI 闲时时钟（ai-offpeak）

个人 / 小范围分发的 Chrome 扩展（Manifest V3）：把 **火山方舟** 和 **DeepSeek** 的 DeepSeek V4.1 Flash 放在同一个弹窗里，看峰谷时段、套餐用量、近 7 天消费与账户余额。

> 本插件位于 `chrome-plugins` monorepo 的 `ai-offpeak/` 目录；仓库级说明见上一级 README。

- **供应商**：二级页签为 **火山方舟**（内含 Coding Plan / Agent Plan）和 **DeepSeek API key**
- **峰谷价格**：未来 7 天峰谷时间线 + 当前时刻竖线；价格表只保留一份
- **实现成本**：把 OpenCode 实测消耗（含尝试 CLI 版本后放弃）与其他 AI 工具的同量级估算一起折算成 DeepSeek V4.1 Flash token 费
- **不做秒级倒计时**：只在打开弹窗和每分钟刷新时给出“距重置 x 天 x 小时 x 分钟”
- **两个供应商都在后台自动读**：每 15 / 30 / 60 分钟取一次（默认 30 分钟），取数时临时开一个非激活页签、读完即关
- **顶栏一个开关**：一键暂停自动刷新；关掉后扩展不再主动开页签、不再定时请求，只在你打开用量页 / 订阅页时读取
- **不保存** cookie / AK / SK：DeepSeek 的登录态不进磁盘、不上传，汇总后存在本机

> 非官方工具；仅供个人或小范围使用，不面向 Chrome 应用商店发布。

<p align="center">
  <img src="docs/screenshot-ark.png" width="300" alt="供应商 · 火山方舟套餐用量">
  <img src="docs/screenshot-agent.png" width="300" alt="Agent Plan 的 AFP 用量与平均进度对比">
  <img src="docs/screenshot-price.png" width="300" alt="未来 7 天峰谷时间线与价格">
  <img src="docs/screenshot-deepseek.png" width="300" alt="DeepSeek API key 近 7 天消费">
  <img src="docs/screenshot-cost.png" width="300" alt="实现成本按开发过程 tokens 折算">
</p>

## 功能

### 供应商（默认第一个标签）

- 二级页签：**火山方舟** / **DeepSeek API key**
- 火山方舟内再选 **Coding Plan** 或 **Agent Plan**
- 不展示订阅档位：Coding Lite / Agent Small 等都可以直接用，用量按账号整体显示
- 只显示 **5 小时 / 每月** 两条用量进度条（已收起周限额），展示**已用量**而不是剩余量
  - Coding Plan：官方只提供已用百分比；每月已用百分比放在进度条下方的小字里，右侧给出“x 天后重置”
  - Agent Plan：5 小时行右上角**突出显示已用百分比**，配额与 AFP 绝对值放在下方小字；每月小字显示“已用 x / y AFP（zz%）”，右侧给出重置时间
  - 每月进度条叠加显示**按平均进度到今日结束应达到的用量**：实色是实际已用，浅色是平均线；短的那个画在上面，长的垫在下面，一眼看出超前还是落后
  - 每月右上角显示**按窗口内日均消耗推算的耗尽时间**：先给出“还能用 x 天”，再说明会不会在重置前用完、提前几天；实际已用量移到进度条下方的小字里
  - 平均线在“实际用量超过它”时变成**棕红色**，否则保持靛蓝；进度条填充色阈值：已用 < 50% 绿色，50%–80% 棕红，≥ 80% 红色
  - 重置时间同时给出绝对日期和相对时间，例如“3/14 09:00 · 12 天 4 小时 30 分钟后重置”
- **自动读取**：扩展会按设定间隔（默认 30 分钟）自己开一个**非激活**的订阅页（`.../subscription/coding-plan` 或 `.../subscription/agent-plan`），等页面发出额度请求、内容脚本回传数字后**立刻关掉它**；不会切换、钉住或重载你已经打开的页签
- **从 1.1 升级**：会自动关闭旧版留下的固定方舟订阅页，并清掉旧版保存的请求模板；之后 Chrome 启动时不会再自动出现该页面
- 数据来自订阅页加载时自己发出的额度请求；扩展只截取数字，请求 URL / 方法 / body / 请求头（不含 cookie）只留在当前页面内存里供本页刷新使用，不写进扩展存储
- **Coding / Agent 共用同一个页面的数据**：切到哪个套餐就看哪个套餐的数字，不需要为两个套餐各开一个页
- 刷新时机：后台按间隔自动取数（和 DeepSeek 共用一个间隔开关）；打开弹窗时会立刻取一次（距上次读取不足 1 分钟则跳过）。已经打开的订阅页会被直接复用，不会再多开一个
- 没登录时在该订阅页完成登录即可，扩展不会主动跳转或打开页面
- 三个套餐（方舟 Coding / Agent、DeepSeek API key）都可以在供应商页签右侧的**三道杠菜单**里勾选显示或隐藏，出厂默认全部显示；供应商页签和方舟套餐页签会按当前可见数量均分宽度
- 页面里捕获的请求信息只存在当前页面的内存里，关闭页面即消失；不写进扩展存储、仓库或安装包，也不会发往任何第三方

### DeepSeek API key（供应商下的第二个页签）

- 近 7 天每日消费柱状图，按北京时间日切分
- 同时展示**充值余额**（含赠送余额拆分）、**累计消费**、**7 天日均消费**
- 在柱状图上画一条**7 天日均横线**，方便看每天高于还是低于平均
- 按 7 天日均估算**余额还能使用几天**
- **没有手动刷新按钮**：默认**后台每 30 分钟自动读一次**（顶栏开关可一键暂停；三道杠菜单里可选 15 / 30 / 60 分钟或关闭），打开弹窗时也会顺带读一次（距上次读取不足 1 分钟则跳过）；自己没有登录过时会临时开一个后台页签取登录态，读完立刻关掉
- 登录态（`userToken`）只存在 `chrome.storage.session` 里：浏览器一关就没了，不写磁盘、不上传；登录失效时后台会自动重新取一次
- 登录失效时会在图表下方红色提示，并给出重新登录入口
- 需要先在浏览器里登录 DeepSeek 开放平台

### 峰谷价格（第二个标签）

- 从今天起连续 7 天的峰谷时间线，每行一天；今天那行高亮
- 当前日期时间用**竖线**标在对应那一天的准确位置，每分钟跟着走
- 高峰：北京时间周一至周五（不含中国法定节假日）09:00–12:00、14:00–18:00；其余时间五折
- 价格表只保留**一份**：DeepSeek 官方价的输出 / 未命中 / 命中，空闲与高峰两行，当前时段高亮

### 入口

官方入口直接挂在对应标题上，不再单独占一个页签：

- 方舟「Coding Plan / Agent Plan 套餐用量」→ 对应的方舟订阅控制台
- DeepSeek「近 7 天消费」→ DeepSeek 用量页
- 「峰谷价格」→ DeepSeek 官方定价文档；底部说明里的「方舟经济版」→ 方舟模型价格页
- Coding Plan 月配额条说明里的「Coding Plan」→ 方舟 Coding 限额 FAQ

### 实现成本（第三个标签）

- 不再只按最终源码行数估算，而是按**开发过程实际 token 量**折算（快照：2026-11-22）
- OpenCode 两个会话实测：未命中输入约 64.5 万、缓存读约 1.31 亿、输出约 22.3 万，包含尝试 CLI 版本后又放弃的消耗
- 其他 AI 工具没有可读账单，按与 OpenCode 同一量级估算
- 合计后按 DeepSeek V4.1 Flash 官方价折算：空闲约 **¥8.31**，全程高峰约 **¥16.63**
- 最终源码约 4,417 行，只作为规模参考，不再直接决定总价

## 数据来源与口径

### 方舟

- 控制台页面：
  - <https://console.volcengine.com/ark/region:cn-beijing/subscription/coding-plan>
  - <https://console.volcengine.com/ark/region:cn-beijing/subscription/agent-plan>
- 扩展的内容脚本只运行在订阅页（`console.volcengine.com/ark/*/subscription/*`，含内嵌 iframe）主世界，监听页面自己发出的 JSON 响应，只提取：
  - Coding：`QuotaUsage[]` 的 `session / monthly` 百分比（`weekly` 仍会解析，但界面不再展示）
  - Agent：`AFPFiveHour / AFPMonthly` 的 `Quota / Used`
- 后台取数：先找已经打开的订阅页复用；没有就开一个非激活页签，等页面自己发出额度请求，内容脚本旁听后回传，读完立即关闭。被丢弃（discarded）的页签不会被重载。
- 一个订阅页常常同时把 Coding / Agent 的额度都请求回来，所以多数时候只开一个页签；缺哪个套餐才补开对应的那一页。
- 不读取、不保存 cookie / AK / SK；额度请求的 URL、方法、body 和请求头（可能含临时鉴权信息，不含 cookie）只存在于当前页面内存，用于本页刷新，写不进 `chrome.storage.local`，也不上传。
- 如果订阅页还没加载额度、或接口结构变化，界面会显示“未读取”，并提示去打开对应订阅页，不会误报“登录状态已失效”。
- 月配额条的平均进度：把月度重置时间往前推一个自然月作为窗口起点，按“到今日结束的时间 / 整个窗口”算应达到的比例；它只是匀速参考线，不是平台保证的进度。
- 月配额的耗尽预测：用同一窗口内“已用 / 已过天数”得到日均消耗，再算剩余用量还能撑几天，与距重置天数比较；不足 1 天的窗口不做预测。只是按当前均速外推，不是平台保证。
- Coding Plan 的限额口径参考：<https://ark.volcengine.com/region:cn-beijing/docs/coding-plan-personal-faq#plan-quota-limit>。

### DeepSeek

- 页面：<https://platform.deepseek.com/usage>
- 内容脚本读取页面自己的 `localStorage.userToken`，调用平台接口：
  - `GET /api/v0/usage/by_api_key/cost?start=&end=&tz=`：近 7 天每日消费
  - `GET /api/v0/users/get_user_summary`：充值钱包、赠送钱包与 `total_costs` 累计消费
- 登录态从页面 `localStorage.userToken` 取出后缓存在 `chrome.storage.session`（仅内存，浏览器关闭即清空），之后由后台直接调用上面两个接口；扩展只把“日期 + 金额 + 钱包余额 + 累计消费”写进 `chrome.storage.local`。
- 没有可用登录态时，后台会先找已经打开的用量页签读一次；没有就临时开一个**非激活**页签，读完立即关闭。未登录时 10 分钟内不会重复尝试。
- 余额与累计消费优先读账户接口；如果接口字段变化，会直接读取用量页 `data-usage-layout-card` 卡片里已经显示的数字兜底。
- 这些是开放平台的私有 Web API，不是公开文档接口，可能随平台改版而变化；如果读取失败，扩展会提示打开用量页重试。
- 后台按设定间隔（默认 30 分钟）用缓存的登录态请求用量接口；用户自己打开用量页时，页面内容脚本仍会照常读取并在切回可见时再读一次。
- 后台从不激活、切换、跳转或重载你正在看的页签；临时页签只用于取一次登录态，读完就关。
- 登录失效或读取失败时保留上次成功读取的图表、日均和余额，下方红字注明“以下为上次成功读取的数据”，更新于仍显示上次成功时间。

### 价格

| DeepSeek 官方 V4.1 Flash | 元 / 百万 tokens（命中 / 未命中 / 输出） |
| --- | --- |
| 空闲 | 0.02 / 1 / 4 |
| 高峰 | 0.04 / 2 / 8 |

- 页面只保留这一份价格表，展示 **DeepSeek 官方价**；方舟经济版约为官方价的 0.8 倍，峰谷比例一致（空闲 0.016 / 0.8 / 3.2，高峰 0.032 / 1.6 / 6.4）。
- 价格表标题链接到 DeepSeek 官方定价文档，底部说明里的“方舟经济版”链接到方舟模型价格页。
- 方舟价格页明确“实际费用以请求完成时间对应的计费时段为准”；DeepSeek 文档没有写计费时点。时间线只表示当前时刻的时段，长任务跨边界时以实际账单为准。
- 方舟价格页只对 `deepseek-v4.1-flash` / 经济版区分峰谷，其他方舟模型没有峰谷价。
- 方舟页面没有写“法定节假日”例外，这里为了保持一套规则，统一按 DeepSeek 的“周末/法定节假日全天空闲”处理；如果方舟账单在节假日按高峰计费，以账单为准，可修改 `clock.js` 的 `CN_HOLIDAYS`。

### 维护

- **节假日**：`clock.js` 的 `CN_HOLIDAYS` 每年 11 月补充下一年。
- **价格**：`clock.js` 的 `PRICES`。
- **DeepSeek 用量接口/方舟字段**：`content/deepseek.js`、`content/ark.js`、`data.js`。

## 安装

1. 克隆 `chrome-plugins` monorepo。
2. 打开 `chrome://extensions`，开启 **开发者模式**。
3. 点 **加载已解压的扩展程序**，选择本插件目录 `chrome-plugins/ai-offpeak`（或构建后的 `~/.cache/chrome-plugins/ai-offpeak/chrome/`）。
4. 把 **AI 闲时时钟** 固定到工具栏。
5. 先在浏览器里登录：
   - `platform.deepseek.com`（DeepSeek 用量）
   - `console.volcengine.com/ark`（方舟套餐）
6. 两个供应商的用量都会在后台自动读取（默认每 30 分钟，菜单里可改）：扩展会临时开一个非激活页签取数，读完即关；打开弹窗时也会读一次（一分钟内重复打开会跳过）。你不需要自己一直开着用量页 / 订阅页。顶栏右侧的开关可以一键暂停自动刷新；**浏览器刚启动后的 90 秒内不会自动取数**（Chrome 会补触发离线期间错过的闹钟，这里直接跳过，避免一开机就闪一个后台页签）。扩展重载或更新后，会向已经打开的匹配页面补注入内容脚本。

小范围分发：

```bash
npm run build
# ~/.cache/chrome-plugins/ai-offpeak/ai-offpeak-chrome-unpacked.zip 解压后得到文件夹，对方同样用“加载已解压”安装
```

对方也需要自己登录对应平台；扩展不包含任何账号信息。

## 隐私

- 没有自建服务器、没有统计、没有广告、没有远程配置。
- 只申请两个站点的 host 权限（`platform.deepseek.com`、`console.volcengine.com`），以及 `scripting`、`alarms` 权限；`scripting` 用于读取 DeepSeek 登录态、并向已经打开的匹配页面补注入内容脚本。
- **不读取、不保存 cookie / AK / SK**。DeepSeek 的 `userToken` 只写进 `chrome.storage.session`（内存态，浏览器关闭即清空），不写磁盘、不上传；方舟那边扩展只是打开一个临时页签让控制台自己发请求、旁听响应后关闭，请求头与 cookie 始终留在页面里，不进扩展存储。
- 扩展本地只保存：界面偏好（顶级标签、供应商、Coding/Agent、自动刷新开关与间隔）、DeepSeek 近 7 天金额、方舟用量数字、两个供应商各自最近一次的刷新时间与状态。
- 卸载扩展会清除这些本地数据。

完整说明见 [PRIVACY.md](PRIVACY.md)。

## 开发

无第三方依赖，Node.js 18+。

```bash
npm test          # 时间与数据解析测试
npm run icons     # 重新生成 icons/*.png
npm run build     # 打包到 ~/.cache/chrome-plugins/ai-offpeak/，不写进仓库目录
```

构建产物默认放在 `~/.cache/chrome-plugins/ai-offpeak/`（`chrome/` 可直接加载，另有两个 zip），避免在仓库里堆积构建文件；需要换位置时用 `AI_OFFPEAK_OUT=/some/dir npm run build`。

目录：

```
.
├── manifest.json
├── background.js          # 工具栏图标、峰谷闹钟、两个供应商的刷新调度
├── harvest.js             # 通用“非激活页签取数、读完即关”工具
├── clock.js               # 峰谷/分段/价格
├── data.js                # DeepSeek 费用、方舟用量解析
├── popup.html/css/js      # 弹窗
├── content/
│   ├── bridge.js          # 隔离世界桥
│   ├── deepseek.js        # platform.deepseek.com 主世界
│   └── ark.js             # console.volcengine.com/ark 主世界
├── icons/
├── test/
└── docs/
```

开发预览：直接打开 `popup.html`（用任意静态服务器）会使用演示数据，方便看布局；扩展环境下才读取真实数据。

## 限制

- 这是一个个人工具，不打算上架 Chrome 应用商店；它读取的是平台页面的私有接口，平台改版后可能需要调整解析。
- 两个供应商都在后台按间隔自动读取（默认 30 分钟，可用顶栏开关暂停）；代价是每个周期会短暂出现一个后台页签（DeepSeek 通常 1~2 秒，方舟最多十几秒），读完立即关闭。浏览器刚启动的 90 秒内不与 Chrome 补触发的闹钟抢跑。
- 方舟依赖控制台页面自己发出的额度请求，所以必须让那个页面真正加载起来；控制台改版或接口结构调整时可能需要更新旁听逻辑。
- 自动刷新依赖 `chrome.storage.session` 里的登录态：浏览器重启、或平台重新登录后会重新采集，期间弹窗可能先显示上次缓存。
- 不保存任何请求模板；构建出的安装包不包含任何凭证，分发时无需额外处理。DeepSeek 登录态只在本机内存态的扩展会话存储里。
- DeepSeek 用量依赖平台 `userToken`；登录过期后用用量页重新登录即可。
- Coding Plan 官方只公布百分比，不公布绝对次数；Agent Plan 才是 AFP 绝对值。
- 峰谷价格页只表示北京时间当前时刻对应的时段，不替平台判断跨边界请求的实际计费时刻。

## 致谢与 License

灵感来自 [deepakness/deepseek-price-clock](https://github.com/deepakness/deepseek-price-clock)（MIT）。本项目为独立重写，采用 [MIT](LICENSE)。

DeepSeek、火山方舟、豆包等名称与商标归各自权利人所有；本项目为非官方工具。
