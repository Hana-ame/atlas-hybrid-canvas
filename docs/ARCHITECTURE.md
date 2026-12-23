# Atlas Hybrid Canvas 系统架构说明

本文档说明 **Atlas Hybrid Canvas**（`v0.144.0`）的整体拓扑、前端混合渲染与交互分层、多房间路由与后端持久化方案，以及关键防频闪与稳定性决策。

## 一、四进程零 Nginx 单入口架构

`:8787` 既托管构建后的前端静态资源与 SPA 回退，也承载实时协同 / Agent / 存储 API，并通过 [`server/upstreamProxy.ts`](../server/upstreamProxy.ts) 直接把子路径反代到其余三个本地服务，**无需 Nginx**：

```mermaid
flowchart LR
  Browser["浏览器 / MCP 客户端"] -->|HTTP / WS :8787| Canvas["Atlas Hybrid Canvas (:8787)<br/>server/server.ts"]
  Canvas -->|"静态 dist/ + SPA 回退"| UI["React Flow v12 +<br/>ChunkUnderlayCanvas (512px 瓦片)"]
  Canvas -->|"WS /ws/&lt;room&gt; + REST /api/*"| Core["RoomServer (CRDT) +<br/>agentOps + authGate"]
  Core --> Store["unifiedStore.ts<br/>wal-jsonl (默认) / SQLite (可选)"]
  Canvas -->|"upstreamProxy: /pi, /fn"| Pi["pi-runner (:4000)<br/>Agent 会话 & SSE"]
  Canvas -->|"upstreamProxy: /&lt;owner&gt;"| Git["git-gateway (:8000)<br/>仓库 PR / TODO"]
  Canvas -->|"upstreamProxy: /&lt;bucket&gt;"| S3["s3proxy (:9000)<br/>SigV4 对象存储"]
```

- 代理挂载在 `express.json()` 与静态回退之前，保留上游响应头（如 SSE `x-accel-buffering: no`、SigV4 所需 `Host` 头），拦截路径遍历（`..` / `%2e%2e` / `\`）返回 `400`，默认上游超时 `60s` 返回 `504`（SSE 流除外）。
- 若未设置 `ATLAS_FN_UPSTREAM`，`/fn` 默认回落到 `ATLAS_PI_UPSTREAM`。

## 二、前端混合渲染与层级架构

### 1. 按 LOD 动静分离的混合双层渲染
- **近景精编（`micro`，`zoom >= 0.72`）与中景浏览（`meso`，`0.32 <= zoom < 0.72`）**：上层 React Flow 仅挂载 3-Ring 视口裁剪内的 DOM 节点；底层 `ChunkUnderlayCanvas` 绘制 `512×512` 网格和锁定态注释层（点击穿透）。
- **全景瓦片（`macro`，`zoom < 0.32`）**：上层 DOM 节点切为空数组（0 节点挂载），底层 `ChunkUnderlayCanvas` 烘焙节点色块到 `ChunkTileCache`，并在矢量层补绘节点连线箭头、高对比节点标题与自适应胶囊注释横幅（夜间模式下深底亮字、低亮度节点边框自动提亮）。
- **迟滞区间（Hysteresis）**：缩小时 `< 0.32` 切入 `macro`，放大时 `> 0.38` 才切回 `meso`/`micro`，防止边界抖动闪切。

### 2. 图层 `z-index` 严格分层（根治卡片被压线与选中频闪）
在 [`src/index.css`](../src/index.css) 与 [`src/canvas/ControllableEdge.tsx`](../src/canvas/ControllableEdge.tsx) 中固定三层：

| 层级 | 元素 | 目的 |
| --- | --- | --- |
| `z-index: 1` | `.react-flow__edges` | 连线 SVG 本体永远在卡片下方，不压卡片 |
| `z-index: 5` | `.react-flow__nodes` | 卡片 DOM 层（`WidgetNode` / `AnnotationNode`） |
| `z-index: 6`（内含 `25` / `30` / `100`） | `.react-flow__edgelabel-renderer` | 普通标签胶囊（`25`）、控制点与 `+` 插入手柄（`30`）、内联标签输入框（`100`）；即使连线穿过卡片背后，hover/选中时手柄仍清晰可见且可拖动 |

同时移除 `elevateEdgesOnSelect`，避免选中连线时把 SVG 层反复拉前导致失焦频闪循环。

### 3. 其他关键前端模块
- **统一底部纯图标悬浮栏**：[`CanvasFloatingToolbar.tsx`](../src/components/CanvasFloatingToolbar.tsx)（经 [`CanvasTopBar.tsx`](../src/components/CanvasTopBar.tsx) 宿主挂载）收口模板库、新建、框选、撤销/重做、定位、缩放/适配、小地图、注释层、主题、诊断、历史、协同与保存；状态提示置于顶部 `top-4`，避免遮挡底栏。
- **框选与组合大模板**：[`groupTemplates.ts`](../src/core/templates/groupTemplates.ts) 支持左键拖框多选、整体拖动（单条历史提交）、整体复制、整体删除及保存为大模板（`localStorage: atlas-custom-group-templates-v1`）。
- **固定尺寸小地图**：[`AtlasMiniMapNode.tsx`](../src/components/AtlasMiniMapNode.tsx) 在 `220×140` 固定小地图内按实际像素宽高居中渲染短标签，带 `<clipPath>` 裁切与对比度字色适配。
- **前后端执行边界（v160 正式决议）**：前端仅保留画布渲染、组件交互控制与状态显示；**所有通用 JS 与 `pi-agent` 控制统一在后端运行，其中通用 JS 直接复用 `pi-runner` 原生 `/fn` 能力（`PUT /fn/:folder/:file.js` + `POST /fn/:folder/:fn`）执行并返回结果**，禁止另造 `/run-script` 等特化接口；仅在无后端的 GitHub Pages（`gh-pages`）静态演示模式下保留一次浏览器 Web Worker 的 JS 执行回退（仅限于此）。
- **零重渲染 Canvas 同步**：`ChunkUnderlayCanvas` 通过 `useStoreApi().subscribe()` 同步监听 `transform`；`App.tsx` 仅订阅量化后的 `viewportBucketKey`；每帧瓦片烘焙限制 `6` 块 / `6ms`。
- **拖动防“消失重现”**：受控 `rfNodes` + `applyNodeChanges` 保留 React Flow v12 内部 `measured`；拖拽中不写入 `overlay` 或清空瓦片；松手（`dragging === false`）时按批次提交。

## 三、双层状态模型、多房间路由与后端存储

### 1. 前端双层状态合并
```text
EffectiveNode       = merge(BaseBlueprint.nodes[id], LocalOverlay.nodePatches[id])
EffectiveVars       = { ...BaseNode.defaultVars, ...LocalOverlay.runtimeVars[id] }
EffectiveAnnotation = merge(BaseBlueprint.annotations[id], LocalOverlay.annotationOverrides[id])
```

- **BaseBlueprint（权威底座）**：构建时若设置 `VITE_BACKEND_WS_URL=/ws`（同源后端模式），通过 `/api/rooms/<roomPath>/blueprint` 读取、通过 `/api/rooms/<roomPath>/blueprint/publish` 发布并经 WS 广播。未配置 `VITE_BACKEND_WS_URL` 时降级为纯静态演示模式（`mockApi` 拦截到浏览器 IndexedDB）。
- **LocalOverlay（个人叠加层）**：字段级稀疏补丁，按房间名隔离保存在浏览器 IndexedDB（`atlas-hybrid-canvas-db`），支持单节点或全局重置回后端基线。

### 2. 多房间（Room）路由规则（[`src/core/sync/roomPath.ts`](../src/core/sync/roomPath.ts)）
- **默认房间**：`DEFAULT_ROOM_PATH = 'atlas-main'`（访问 `/` 或 `/index.html` 时默认进入 `atlas-main`）。
- **浏览器访问形态**：`/room/<roomPath>`、`/r/<roomPath>`、`/<roomPath>` 或 `/?room=<roomPath>`（子路径部署优先用 `?room=`）。
- **WebSocket 通道**：`/ws/<roomPath>?cid=...`（兼容 `/ws?room=<roomPath>&cid=...`）。
- **REST API**：`/api/rooms`（列出活跃与已持久化房间）、`/api/rooms/<roomPath>/blueprint`、`/api/rooms/<roomPath>/blueprint/publish`、`/api/rooms/<roomPath>/ops`、`/api/rooms/<roomPath>/agent/state`、`/api/rooms/<roomPath>/rollback`。

### 3. 后端统一存储（[`server/storage/unifiedStore.ts`](../server/storage/unifiedStore.ts)）
将房间蓝图（`rooms`）、历史版本（`history`，默认保留 50 条）与成员权限（`members`）统一收口到 `<DATA_DIR>/unified-store/`：
- **默认驱动（`wal-jsonl`）**：`createAtlasUnifiedStore` 默认 `forceWalOnly ?? true`，使用串行追加写日志 `atlas-wal.jsonl` + 原子压缩快照 `atlas-snapshot.json`（容忍崩溃尾部半截行）。
- **可选 SQLite 驱动**：传入 `forceWalOnly: false` 时自动探测 `node:sqlite`（`sqlite-node`）或 `better-sqlite3`（`sqlite-native`，WAL 模式）。

## 四、目录职责速览

| 目录 / 文件 | 职责 |
| --- | --- |
| `src/App.tsx` | 顶层工作台装配、ReactFlow 容器、框选与组合大模板操作 |
| `src/canvas/` | `WidgetNode`、`ControllableEdge`、`ChunkUnderlayCanvas`、内容积木渲染器 |
| `src/components/` | `CanvasFloatingToolbar`（底栏）、`AtlasMiniMapNode`、抽屉与对话框、双层 Context |
| `src/core/graph/` | 分块索引 `chunkManager`、贝塞尔路径与反向绕行 `edgePath`、视口裁剪、端口规则 |
| `src/core/sync/` | 房间路径 `roomPath`、分层状态 `layeredStore`、CRDT / WS 客户端、IndexedDB |
| `src/core/templates/` | 内置模板、种子蓝图、自定义与组合大模板持久化 |
| `server/server.ts` | Express + WS 单进程入口、静态托管与反代挂载 |
| `server/upstreamProxy.ts` | `/pi`、`/fn`、`/<owner>`、`/<bucket>` 零依赖反向代理 |
| `server/roomServer.ts` | 多房间 CRDT 状态机与 WebSocket 广播 |
| `server/routes/` | `roomRoutes`、`agentRoutes`、`storageRoutes`、`mailboxRoutes` |
| `server/gate/` | 会话 Cookie、房间/Zone 权限、代理信任与请求 ID |
| `server/storage/` | `unifiedStore`、`sqliteBackend`、`s3StorageClient`、`mailboxStore` |
| `server/mcpServer.ts` | stdio MCP Server |

更多细节见 [`docs/BACKEND_AND_SECURITY.md`](BACKEND_AND_SECURITY.md)、[`docs/SCRIPT_API_GUIDE.md`](SCRIPT_API_GUIDE.md) 与 [`README.md`](../README.md)。
