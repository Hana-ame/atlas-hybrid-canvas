# Atlas Hybrid Canvas (`v0.143.0`)

混合渲染无限画布与 AI Agent 协作工作台，是 [**atlas-workshop**](https://github.com/Hana-ame/atlas-workshop) 套件的前端、实时协同与**唯一 HTTP 入口**。

- **无限画布与混合 LOD**：`512×512` 哈希分区离屏瓦片（Canvas 2D）+ `@xyflow/react` 近景 DOM 控件 + 3-Ring 视口裁剪。
- **内置零依赖反向代理**（[`server/upstreamProxy.ts`](server/upstreamProxy.ts)）：挂载在 `express.json()` 与静态/SPA 回退之前，由 `:8787` 直接转发 `/pi`、`/fn`、`/<owner>`、`/<bucket>`，**无需 Nginx**。
- **自定义 JS 全信任执行**：默认 `unrestricted` 模式直接在主线程运行自定义 JS（保留可选 `worker` 原生 Web Worker 模式），不再启用零源 iframe 沙箱、词法黑名单、CSP 兜底或 `ScriptTrustModal`；保留语法预检、DAG/单端口约束与原型污染键过滤（`isSafeVarKey`）。
- **实时协同与 Agent 集成**：Express + WebSocket CRDT 房间服务、原子 `agentOps` API、内置 **stdio MCP Server**、S3 对象存储对接（`s3proxy`）以及支持 `/pi/health` `no_auth: true` 的 `PiAgentBlock`。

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

## 安全边界说明

- **信任自定义 JS**：默认 `'unrestricted'` 主线程执行（可选 `'worker'` 原生 Web Worker）；`NODE` / 浏览器端均不拦截自定义脚本内容。若需面向不可信多租户托管，请勿直接暴露给匿名写用户。
- **保留的非 JS 防线**：`server/gate/` HTTP/WS 鉴权、Zone ACL、成员吊销防回退、`server/security/proxySecurity.ts` SSRF 拦截、`isSafeVarKey` 原型污染键过滤、媒体/插件 URL 安全校验、`storageRoutes.ts` 魔数头与 `UPLOADS_WEB_CSP`（隔离静态上传 HTML/SVG）。
- **无代理层兜底**：若公网部署，建议在 `:8787` 外层挂 Caddy / Cloudflare 处理 TLS、速率限制与包体上限。

## 快速开始与常用命令

```bash
npm install
npm run dev            # 开发服务（默认监听 0.0.0.0:8787）

npm run typecheck      # tsc --noEmit
npm run build          # 前端构建 -> dist/
npm run build:server   # 后端构建 -> dist-server/server.mjs
npm run build:mcp      # stdio MCP Server -> dist-server/mcp-server.mjs
npm test               # 先执行 build:server/build:mcp，再跑 tests/*.test.ts
npm run changelog:check
```

## 生态协同

与 [**atlas-workshop**](https://github.com/Hana-ame/atlas-workshop)、[**pi-runner**](https://github.com/Hana-ame/pi-runner)、[**git-gateway**](https://github.com/Hana-ame/git-gateway) 与 [**s3proxy**](https://github.com/Hana-ame/s3proxy) 组成四进程 / Core 3 容器零 Nginx 工作台（默认统一入口 `http://127.0.0.1:8787`）。历史变更见 [`changelog/`](changelog/)，系统架构见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，协作规范见 [`AGENTS.md`](AGENTS.md)。
