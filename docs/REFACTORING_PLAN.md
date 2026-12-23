# Atlas Hybrid Canvas 架构债务诊断与分阶段重构方案

> 基准版本：`v148` → `v156`（本文档记录实测代码债务、已落地重构及后续演进路线）

---

## 一、核心病灶清单（按严重度排序）

| 优先级 | 病灶 | 涉及文件与规模 | 核心问题 | 状态 |
|---|---|---|---|---|
| **P0** | **所有房间全量塞进单个大文件** | `server/storage/unifiedStore.ts` | 所有房间的蓝图 + 50 份历史全堆在 `atlas-snapshot.json` / `atlas-wal.jsonl`，改一个房间导致整库写放大与锁竞争 | **已重构（v149）** |
| **P0** | **启动全量加载全库进内存（OOM 隐患）** | `server/storage/unifiedStore.ts` | `ensureReady()` 启动把所有房间的蓝图与 50 份完整历史全灌进 RAM 且永不卸载；上层 `roomServer` 的 30 分钟空闲驱逐形同虚设 | **已重构（v150）** |
| **P1** | **存储层重复实现 + 巨石房间服务混杂** | `fileStore.ts`（429 行）、`unifiedStore.ts`、`roomServer.ts`（958 行） | `atomicWriteJson` / `summarizeNodeDiff` / `extractNodeFromBlueprint` 复制粘贴两份；`roomServer.ts` 把纯 CRDT 状态机与 WS 帧传输、心跳、防抖落盘揉成一团 | **已重构（v150）** |
| **P1** | **成员权限存储分裂 + 死代码后端** | `server/gate/roomPermissions.ts`、`server/storage/sqliteBackend.ts` | 改造为 **Per-Room SQLite3（`rooms/<key>.sqlite`）+ 全局 `meta.db`**，并将 `roomPermissions` 统一收编进 `unifiedStore` | **已重构（v151）** |
| **P1** | **WAL 整房快照与 JSON 列残留** | `server/storage/sqliteBackend.ts`、`sqliteRelationalCodec.ts` | 彻底删除 `wal.jsonl` / `snapshot.json` 与 `wal-jsonl` 降级路径，并将整库升级为 **100% 纯 Per-Component 关系型 SQLite3（零 `*_json` 列）**，加严 CI 静态红线 | **已重构（v152–v154）** |
| **P2** | **前端双源状态分裂 + `App.tsx` 上帝胶水层** | `src/App.tsx`（1110 → < 500 行）、`src/store/canvasStore.ts` | 全量房间会话与工作台 UI 开关态迁入 `canvasStore` 单一真相源，删除 `useEffect` 影子拷贝，拆除 `useWorkspaceBindings` 20+ setter 透传，并抽离 `useCanvasViewport` / `useRoomLifecycle` / `useCanvasGroupOps` | **已重构（v155）** |
| **P2** | **模板与种子卡片内联脚本巨兽** | `seedNodes.ts`（1465 行）、`builtinTemplates.ts`（1415 行） | 近 2900 行 TS 中充斥多行字符串拼接的卡片 JS 脚本，无类型检查、难维护，且全部静态打进首屏主包（`index-*.js` 474KB） | **已重构（v156）** |
| **P3** | **鉴权入口巨石文件** | `server/gate/index.ts`（811 行）、`server/gate/authRoutes.ts`（670 行） | 限流器、口令锁、Cookie/Token 解析、房间 ACL 与中间件工厂混在单文件内 | **已重构（v156）** |

---

## 二、已落地重构记录

### Phase 1（`v149` → `v150`）：按房间分文件、懒加载 LRU 与 `RoomState` 拆离
- 抽离 `server/storage/storageUtils.ts` 与 `server/roomState.ts`。
- 房间按需懒加载 + 有界 LRU 内存驱逐（`maxLoadedRooms = 64`）。

### Phase 2（`v151` → `v154`）：100% 纯 Per-Component 关系型 Per-Room SQLite3 + CI 红线
- 统一成员权限存储源至 `meta.db`（`room_members` + `room_member_rooms`）。
- 彻底删除 `wal-jsonl` 降级路径与 `wal.jsonl` / `snapshot.json`。
- 全库拆分 15+ 张 Per-Component 关系表（`nodes` / `node_ports` / `node_buttons` / `node_blocks` / `node_block_props` / `node_vars` / `node_workflow` / `annotations` / `annotation_acl` / `edges` / `edge_control_points` / `entity_field_revs` / `room_history_fields` 等），零 `*_json` 列。
- CI 静态红线（`scripts/check-architecture-locks.mjs` Rule 7 + `.github/workflows/ci.yml`）机械锁定。

### Phase 3（`v155`）：前端状态单一真相源与 `App.tsx` 瘦身
1. **消灭双源分裂**：
   - 将 `roomName`、`roomStatus`、`selectedNodeId`（`inspectingNodeId`）、`selectedEdgeId`（`inspectingEdgeId`）、`templateDrawerOpen`、`historyDrawerOpen`、`multiSelectMode`、`annotationEditMode`、`showMinimap`、`showDiagnostics`、`showChunkGrid`、`searchOpen`、`roomModalOpen`、`saveModalOpen`、`quickAddPos`、`widgetHistoryNodeId`、`busyButtonKey`、`statusLog` 统一迁入 `src/store/canvasStore.ts` 单一真相源，并提供引用恒定的 `canvasStoreActions`。
   - 彻底删除 `App.tsx` 中 `useEffect(() => canvasStore.setState(...))` 单向影子拷贝补丁。
2. **拆除 `useWorkspaceBindings` 巨型透传层与 `App.tsx` 拆离**：
   - `CanvasTopBar`、`CanvasSideDrawers`、`CanvasModalsOverlay` 直接通过 `useCanvasStore(selector)` 细粒度订阅所需切片，消除 20+ setter 透传与无关重渲染。
   - 抽离 `useCanvasViewport.ts`、`useRoomLifecycle.ts`、`useCanvasGroupOps.ts`，将 `src/App.tsx` 从 `1110` 行压缩至 `< 500` 行，并加入静态门禁红线锁定。

---

## 三、下一阶段路线图

### Phase 4（`v156`）：模板外置懒加载与鉴权模块拆分（已落地）
1. **模板与脚本按需分包**：
   - 将 `seedNodes.ts`（1465 行）与 `builtinTemplates.ts`（1415 行）拆分为 `templates/catalog.ts`（轻量元数据，首屏加载）+ `templates/bundles/*.ts`（重型模板与内联脚本，通过 `import()` 按需加载），缩减首屏主包体积。
2. **拆分 `server/gate/index.ts`（811 行）**：
   - 按职责拆分为 `gate/rateLimiter.ts`、`gate/authMiddleware.ts`、`gate/wsAuthorizer.ts`，保持 `gate/index.ts` 仅做轻量聚合导出。

---

## 四、重构安全守则（每阶段必须满足）
1. **API 与数据零破坏**：所有 HTTP/WS 协议帧、旧版磁盘文件格式必须支持自动幂等迁移。
2. **门禁全绿**：每次重构均需递增 `package.json` 版本号、补齐 `changelog/vNN-*.md`（`## Core` + `## Gate`）与 `changelog/vNN-review-01.md`，并通过 `check-changelog`、`check-gate-boundary`、`check-architecture-locks`（0 循环依赖、0 高耦合 Hub）、`typecheck`、`npm test` 与前后端构建。
