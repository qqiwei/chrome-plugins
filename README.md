# chrome-plugins

个人 Chrome 插件 monorepo。每个插件一个独立目录，各自保留 README、隐私说明和构建脚本；构建产物统一写在仓库之外。

## 插件

| 目录 | 插件 | 说明 |
| --- | --- | --- |
| [`ai-offpeak/`](ai-offpeak/) | AI 闲时时钟 | 方舟 / DeepSeek 的 DeepSeek V4.1 Flash 峰谷时段、套餐用量、消费与余额 |

## 开发

Node.js 18+，无第三方运行时依赖。

```bash
npm test                       # 跑所有插件测试
npm run build                  # 构建所有插件

cd ai-offpeak
npm test
npm run build
```

构建产物默认输出到 `~/.cache/chrome-plugins/<插件名>/`，不会写进仓库目录。需要改位置时设置 `AI_OFFPEAK_OUT=/some/dir`。

## 目录约定

- `ai-offpeak/`：插件源码、测试、图标、文档和截图
- 每个插件自己维护 `manifest.json` / `package.json` 和版本号
- 不提交 `dist/`、`node_modules/`、zip 包和 `.DS_Store`
