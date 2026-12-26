# Atlas Hybrid Canvas (`v0.161.0`)

混合渲染无限画布与 AI Agent 协作工作台，是 [**atlas-workshop**](https://github.com/Hana-ame/atlas-workshop) 套件的前端、实时协同与**唯一 HTTP 入口**。

## 产品主线（两个核心场景）

1. **Agent 协作看板**：多人/多 Agent 共享同一张画布，卡片是自包含的交互控件；统一脚本通过后端 `/fn` 执行，支持实时协同、分区权限与原子 `agentOps` 写入。
2. **交互控件画布**：每张卡片由唯一的声明式组件清单 `defaultVars.contents` 定义（内容、按钮、输入、拖动条、2D Pad、图片按钮、媒体、集成块等），脚本只处理变量与事件。

Mailbox 等集成卡与后续实验能力放在模板抽屉的「显示实验功能」开关之后（`?experimental=1`、`localStorage['atlas:experimental']=1` 或 `VITE_ATLAS_EXPERIMENTAL=true`）。详见 [`docs/PRODUCT_SCOPE.md`](docs/PRODUCT_SCOPE.md)。

## 统一组件模型与脚本入口（v0.161 收口）

- **唯一组件声明**：`defaultVars.contents` 是界面唯一真相；渲染、检查器、自动运行匹配都走 `src/core/nodeContents.ts` 的 `resolveNodeContents()`。旧的 `body` / `node.buttons` 只在读取时一次性归一化为内容组件与统一脚本，不再保留独立渲染/执行分支。
- **内容组件绑定**：文字组件支持 `bind` 直接绑定变量与 `{{变量/路径}}` 模板插值；组件 `name` 对应 `defaultVars[name]` 参数对象，脚本改参数对象即可驱动文字/颜色/禁用态/按钮文案，不再写 `vars.contents`。
- **唯一统一脚本**：`node.script` 在检查器「高级 → 统一脚本」中编辑。按钮点击默认交给 `on('按钮编号', ...)`；需要直连后端函数时按钮配置 `fnPath`（如 `/fn/...`），由后端 `/fn` 执行。按钮内联 `code` 不再作为独立执行入口。
- **静态页回退**：有后端时统一脚本一律走后端 `/fn`；GitHub Pages 等纯静态部署默认回退到隔离 Web Worker（不接触主线程 DOM/全局）。
- **旧数据兼容**：`atlas-main` 等旧房间无需重写；用户首次编辑组件时会自然写回 `defaultVars.contents`。

## 安全默认值

- 静态回退默认 `worker`；**只有部署方显式设置** `VITE_ATLAS_CANVAS_JS_MODE=unrestricted` 或 `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true` 才允许自定义 JS 在主线程无限制直跑。不要把匿名写用户直接暴露到开启该开关的公网实例。
- 保留的非 JS 防线：`server/gate/` HTTP/WS 鉴权、Zone ACL、成员吊销防回退、`server/security/proxySecurity.ts` SSRF 拦截、`isSafeVarKey` 原型污染键过滤、媒体/插件 URL 安全校验、上传 HTML/SVG 隔离 CSP。
- 公网部署建议在 `:8787` 外层挂 Caddy / Cloudflare 处理 TLS、速率限制与包体上限。详见 [`docs/BACKEND_AND_SECURITY.md`](docs/BACKEND_AND_SECURITY.md)。

## 单入口反代路由（`server/upstreamProxy.ts`）

| 环境变量 | 转发路径 | 说明 |
| --- | --- | --- |
| `ATLAS_PI_UPSTREAM` | `/pi`、`/pi/*`（及未设 `ATLAS_FN_UPSTREAM` 时的 `/fn`、`/fn/*`） | 转发至 `pi-runner`；SSE 响应自动设置 `x-accel-buffering: no` |
| `ATLAS_FN_UPSTREAM` | `/fn`、`/fn/*` | 可选独立函数引擎上游 |
| `ATLAS_GITGW_UPSTREAM` + `ATLAS_GIT_OWNER` | `/<owner>`、`/<owner>/*` | 转发至 `git-gateway`（默认 `owner=Hana-ame`） |
| `ATLAS_S3_PROXY_ENABLED=true` + `ATLAS_S3_ENDPOINT` + `ATLAS_S3_BUCKET` | `/<bucket>`、`/<bucket>/*` | 转发至 `s3proxy`（保留原始 `Host` 头以兼容 SigV4，默认 `bucket=atlas`） |

> 代理保留上游响应头（例如 `pi-runner` 控制台的 nonce CSP），上游不可达返回 `502 JSON`，并拒绝保留前缀（`api`/`ws`/`assets`/`room`/`r`/`auth`/`auth.html`/`pi`/`fn`）及 `owner === bucket` 冲突配置。

## 本进程 HTTP / WS 接口

| 方法 / 协议 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/`、`/assets/*`、`/room/*`、`/r/*`、SPA 回退 | 匿名 | 前端页面与房间入口 |
| `GET` | `/auth` | 匿名 | Key → `HttpOnly` Cookie 兑换页（独立 nonce CSP） |
| `WS` | `/ws`、`/ws/<roomPath>` | 配置 `ATLAS_SESSION_SECRET` 后需会话 | CRDT 实时协同与 WS RPC（支持分区 Zone ACL） |
| `GET` | `/api/health` | 匿名 | 存活与 `no_auth` / `authMode` 探针 |
| `GET` | `/api/agent/schema` | 匿名 | Agent 工具 Schema 与模板目录 |
| `GET` | `/api/storage/status`、`/api/storage/files/*` | 状态匿名 / 读取按会话 | S3 存储状态与对象下载（`uploads/web/*` 仍带隔离 CSP） |
| `POST` | `/api/auth/session` | 同源 / CORS 白名单 | 签发 1 小时 HMAC 会话 Cookie |
| `GET` | `/api/rooms`、`/api/room/stats`、`/api/rooms/<room>/blueprint`、`/api/history` | 按会话（受 `ATLAS_PUBLIC_READONLY` 影响） | 房间列表、权威蓝图与历史记录 |
| `GET` / `POST` | `/api/rooms/<room>/agent/state`、`/api/rooms/<room>/ops`、`/api/rooms/<room>/rollback` | `X-Agent-Api-Key` / `X-Blueprint-Save-Key` | 状态快照、原子批量写（≤50 条，乐观锁 + `dryRun`）与回档 |
| `POST` | `/api/storage/upload`、`/api/storage/fetch-url` | 按会话 / `ATLAS_STORAGE_FETCH_KEY` | 上传到 `s3proxy` / 外链转存（校验魔数头） |
| `*` | `/api/proxy`、`/api/proxy/binary`、`/api/proxy/status` | 默认关闭（`ATLAS_ENABLE_PROXY=false`） | 防 SSRF 出站代理 |
| `*` | `/api/pdf/*` | 已退役 | 返回 `410 Gone`（PDF 拆页在浏览器端完成） |
| `POST` | `/api/rooms/<room>/blueprint/publish` | `X-Blueprint-Save-Key`（+ 会话） | 发布房间权威蓝图并广播 |

## 快速开始与常用命令

```bash
npm install
npm run dev            # 开发服务（默认监听 0.0.0.0:8787）

npm run typecheck      # tsc --noEmit
npm run build          # 前端构建 -> dist/（连后端部署必须带 VITE_BACKEND_WS_URL=/ws）
npm run build:server   # 后端构建 -> dist-server/server.mjs
npm run build:mcp      # stdio MCP Server -> dist-server/mcp-server.mjs
npm test               # 先执行 build:server/build:mcp，再跑 tests/*.test.ts
npm run changelog:check
```

带后端构建示例：

```bash
VITE_BACKEND_WS_URL=/ws VITE_FORCE_BACKEND_PROXY=false VITE_ENABLE_WEBRTC_P2P=false npm run build
```

## 生态协同与文档

- [`docs/PRODUCT_SCOPE.md`](docs/PRODUCT_SCOPE.md)：两个主打场景与实验功能边界
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)：目录结构、组件模型与数据流
- [`docs/SCRIPT_API_GUIDE.md`](docs/SCRIPT_API_GUIDE.md)：统一脚本 API 与 `/fn`
- [`docs/BACKEND_AND_SECURITY.md`](docs/BACKEND_AND_SECURITY.md)：后端接口与安全默认值
- 历史变更见 [`changelog/`](changelog/)，协作规范见 [`AGENTS.md`](AGENTS.md)