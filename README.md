# Atlas Hybrid Canvas — 混合无限画布蓝图与 Agent 工作台（v115）

**Atlas Hybrid Canvas** 是一套面向**大空间蓝图、策划大地图、知识地图与可编程 AI Agent 工作台**的混合渲染无限画布框架，也是 [**atlas-workshop**](https://github.com/Hana-ame/atlas-workshop) 套件的前端与协作核心。它融合了三层能力：

* **近景交互（`@xyflow/react`）**：原生 React DOM 控件、多入/出端口、边框自由缩放（`NodeResizer`）、中文输入法原生支持、左侧拖放模板库与 `Ctrl+K` 快捷搜索。
* **无限空间与混合 LOD 调度**：`512×512` 正负无限坐标哈希分区（`ChunkManager`）、LRU 离屏瓦片缓存（`ChunkTileCache`）、三档迟滞 LOD 切换（近景 ≥72% / 中景 32%–72% / 全景 <32% 清空 DOM 切纯瓦片 + 屏幕像素补偿大字标题）。
* **实时协同、安全执行与 Agent 集成**：内置 Express + WebSocket 房间服务（`server/roomServer.ts`）与确定性 `(rev, cid)` CRDT 模块（`src/core/crdt.ts`）、一次性 Blob Web Worker 脚本沙箱、内置 **stdio MCP Server**、S3 对象存储对接（`s3proxy`）以及与 `pi-runner` / `elyfn` / `git-gateway` 的原生卡片联动。

## 架构分层

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ 上层 React Flow DOM 交互层（zoom > 38% 仅挂载当前可见 Chunk 活跃节点）     │
│  · WidgetNode（整卡拖动、双击编辑、多端口、流式 vars.contents、多媒体控件）│
│  · PiAgentBlock / ElyfnRunner / GitGatewayBoard / PdfReader / ApiPoller  │
│  · ControllableEdge（控制点样条避让、画布内联标签编辑、4px 拖拽阈值）      │
│  · AnnotationNode（编辑态文本框与等比插图，关闭后自动烘焙回底层瓦片）      │
├─────────────────────────────────────────────────────────────────────────┤
│ 底层同步 Canvas 2D 瓦片层（ChunkUnderlayCanvas，Zustand 零重渲染同步）    │
│  · 512×512 无限网格、背景文本框/插图、全景视图（zoom < 32%，0 DOM 挂载）  │
├─────────────────────────────────────────────────────────────────────────┤
│ 双层状态与持久化层（src/core/layeredStore.ts + idbStorage.ts）            │
│  · BaseBlueprint（后端权威底座，发布需校验 X-Blueprint-Save-Key）          │
│  · LocalOverlay（个人运行态 vars、本地补丁，全量存浏览器 IndexedDB）       │
├─────────────────────────────────────────────────────────────────────────┤
│ 后端服务与安全边界（server/server.ts + roomServer.ts + mcpServer.ts）     │
│  · 多房间 WS CRDT、Agent Ops 批量原子写、版本历史与回档、stdio MCP        │
│  · HMAC 会话鉴权、CSP、防 SSRF 代理（默认关闭）、PDF 拆页、S3 对象存储     │
└─────────────────────────────────────────────────────────────────────────┘
```

## 完整路由与访问权限总览

下表按 **匿名 Client**、**带 Auth**（`atlas_session` / `X-Agent-Api-Key` / `X-Proxy-Access-Key` / `STORAGE_FETCH_KEY`）、**Admin**（`X-Blueprint-Save-Key`）三档权限标出全部 HTTP / WS 端点：

> 说明：当未配置 `AUTH_SESSION_SECRET` 时，`requireClientAuth` 类接口允许匿名访问；配置 `AUTH_SESSION_SECRET` 后需先通过同源/白名单 `POST /api/auth/session` 获取会话 Cookie/Token。

| 方法 / 协议 | 路径 | 访问权限 | 鉴权凭据 / 条件 | 说明 |
| --- | --- | --- | --- | --- |
| `GET` | `/`、`/assets/*`、`/room/*`、`/r/*`、SPA 回退 | **匿名 Client** | 无 | 前端页面、静态资源与房间入口 |
| `WS` | `/ws`、`/ws/<roomPath>` | **匿名 Client / 带 Auth** | 配置 `AUTH_SESSION_SECRET` 后需会话令牌 | 实时 CRDT 协同与 WS RPC 通道 |
| `GET` | `/api/health` | **匿名 Client** | 无 | 服务存活与 `authMode` 状态探针 |
| `GET` | `/api/agent/schema` | **匿名 Client** | 无 | 自描述 Agent 工具 Schema 与模板目录 |
| `GET` | `/api/storage/status` | **匿名 Client** | 无 | S3 对象存储启用状态探针 |
| `GET` | `/api/storage/files/*` | **带 Auth**（未设 secret 时匿名） | `atlas_session` + 路径白名单校验 | 读取已上传的对象存储文件 |
| `POST` | `/api/auth/session` | **带 Auth（同源校验）** | 同源或 CORS 白名单 `Origin` | 签发 1 小时 HMAC 会话 Token 与 `HttpOnly` Cookie |
| `GET` | `/api/room/stats`、`/api/rooms` | **带 Auth**（未设 secret 时匿名） | `atlas_session` | 在线 WS 房间统计与持久化房间列表 |
| `GET` | `/api/blueprint`、`/api/rooms/<roomPath>/blueprint` | **带 Auth**（未设 secret 时匿名） | `atlas_session` | 读取权威底座蓝图与 `serverRevision` |
| `GET` | `/api/history`、`/api/rooms/<roomPath>/history` | **带 Auth**（未设 secret 时匿名） | `atlas_session` | 查询版本历史（支持 `?nodeId=` 单组件过滤） |
| `GET` | `/api/agent/state`、`/api/rooms/<roomPath>/agent/state` | **带 Auth / Admin** | `X-Agent-Api-Key` 或 `X-Blueprint-Save-Key` | 刷盘 WS 编辑并返回紧凑房间状态（`?full=1` 返回全量） |
| `POST` | `/api/ops`、`/api/rooms/<roomPath>/ops` | **带 Auth / Admin** | `X-Agent-Api-Key` 或 `X-Blueprint-Save-Key` | 原子批量操作（上限 50 条，`expectedRevision` 乐观锁、`dryRun`） |
| `POST` | `/api/rollback`、`/api/rooms/<roomPath>/rollback` | **带 Auth / Admin** | `atlas_session` / `X-Agent-Api-Key` / `X-Blueprint-Save-Key` | 回档至指定 `version` 并向 WS 成员广播 |
| `GET` | `/api/proxy/status` | **带 Auth**（未设 secret 时匿名） | `atlas_session` | 查看第三方出站代理开关与白名单 |
| `POST` | `/api/proxy` | **带 Auth / Admin** | `X-Proxy-Access-Key` / `X-Blueprint-Save-Key` / `atlas_session`（需 `ENABLE_THIRD_PARTY_PROXY=true`） | 防 SSRF 出站 HTTP 代理（默认关闭返回 `403`） |
| `GET` | `/api/proxy/binary` | **带 Auth** | 限流 + 防 SSRF（需 `ENABLE_THIRD_PARTY_PROXY=true`） | 远程二进制代理（上限 50 MB，默认关闭返回 `403`） |
| `POST` | `/api/storage/upload` | **带 Auth**（未设 secret 时匿名） | `atlas_session`（若开启） | 上传文件到 `s3proxy` 对象存储 |
| `POST` | `/api/storage/fetch-url` | **带 Auth** | `STORAGE_FETCH_KEY`（需 `ENABLE_THIRD_PARTY_PROXY=true`） | 从远程 URL 拉取并转存到 S3（默认关闭返回 `403`） |
| `POST` | `/api/pdf/upload`、`/api/pdf/unpack`、`/api/pdf/unpack-upload` | **带 Auth**（未设 secret 时匿名） | `atlas_session`（`unpack` 另受 SSRF 校验） | 上传或拉取 PDF（上限 50 MB）并拆页为 PNG |
| `GET` | `/api/pdf/:id`、`/api/pdf/:id/meta`、`/api/pdf/:id/page/:page` | **带 Auth**（未设 secret 时匿名） | `atlas_session` | 读取原始 PDF、页数元数据或按 `?dpi=` 渲染 PNG |
| `POST` | `/api/blueprint/publish`、`/api/rooms/<roomPath>/blueprint/publish` | **Admin** | `X-Blueprint-Save-Key`（+ 会话） | 发布房间权威底座蓝图并广播同步 |

## 核心特性

1. **无限空间与混合 LOD 渲染**：`512×512` 分区瓦片在正负方向无限延伸；低倍率缩放自动卸载 DOM 切换至离屏 Canvas 瓦片，兼顾海量节点流畅度与近景富交互体验。
2. **25+ 内置拖放模板与自定义模板库**：覆盖 **Pi Agent 会话卡**、**elyfn 函数调用卡**、**git-gateway 仓库看板**、**API 轮询卡**、**PDF 拆页阅读器**、图片/视频/滑块/2D 平面/图片按钮控件、知识概念卡、里程碑、对比决策卡、策划与运维卡片以及背景文本框/大标题/等比插图；任意控件支持一键「存为模板」保存到本地 IndexedDB。
3. **多卡片共享单条多路复用 SSE（`PiAgentBlock` + `piMuxStream`）**：画布上同时挂载多个活跃 Pi Agent 卡片时，按 `(baseUrl, adminKey)` 共享唯一一条 `GET /pi/admin/events/stream` 长连接，突破浏览器 HTTP/1.1 并发限制；卡片顶栏直达独立会话页与代码编辑器/Diff（`/pi/editor/:room/:nodeId`），并实时提示文件修改。
4. **声明式流式 UI 与隔离脚本沙箱**：在一次性 Blob Web Worker（5 秒强杀 + 危险全局拦截）中通过 `vars.contents` 渲染文本、按钮、输入框与水平布局，支持 `widgets.create/connect/remove/get/vars`、`emit`、`broadcast` 与背景注释动态修改。
5. **可控连线与画布内联标签编辑**：支持最多 12 个控制点（Centripetal Catmull-Rom，α = 0.5），近景 SVG 与全景 Canvas 共用同一几何实现；双击连线或标签原地编辑，兼容中文输入法。
6. **权威底座、Agent Ops 与内置 MCP**：支持多房间隔离、单节点历史过滤与管理员回档；提供 `/api/agent/schema` 自省、`/api/ops` 原子批量写（含 `expectedRevision` 乐观锁与 `dryRun`）以及独立构建的 **stdio MCP Server**（`dist-server/mcp-server.mjs`）。
7. **PDF 拆页、S3 存储与防 SSRF 代理**：内置 `pdftoppm` PDF 逐页光栅化；支持对接 `s3proxy` 提供 `/api/storage/*` 对象上传与访问；第三方出站代理（`/api/proxy`、`/api/proxy/binary`、`/api/storage/fetch-url`）默认关闭（`ENABLE_THIRD_PARTY_PROXY=false`），开启后执行 DNS 固定与私网/元数据 IP 拦截。

## 快速开始

```bash
npm install
cp .env.example .env
npm run dev
```

常用命令：

```bash
npm run typecheck      # TypeScript 严格类型检查（tsc --noEmit）
npm test               # 运行 node:test 单元测试与服务端集成测试
npm run test:mutation  # 运行安全与配置不变量变异校验
npm run build          # 构建生产前端产物到 dist/（纯静态部署自动启用 IndexedDB Mock API）
npm run build:server   # 构建 Express/WS 后端到 dist-server/server.mjs
npm run build:mcp      # 构建 stdio MCP Server 到 dist-server/mcp-server.mjs
```

## Atlas Workshop 生态

本仓库可独立运行，也可通过 [**atlas-workshop**](https://github.com/Hana-ame/atlas-workshop) 一键编排，与 [**elyfn**](https://github.com/Hana-ame/elyfn)、[**pi-runner**](https://github.com/Hana-ame/pi-runner)、[**git-gateway**](https://github.com/Hana-ame/git-gateway) 和 [**s3proxy**](https://github.com/Hana-ame/s3proxy) 组成单端口统一工作台。
