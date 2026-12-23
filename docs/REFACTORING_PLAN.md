# Atlas Hybrid Canvas 架构债务诊断与分阶段重构方案

> 基准版本：`v148` → `v152`（本文档记录实测代码债务、已落地重构及后续演进路线）

---

## 一、核心病灶清单（按严重度排序）

| 优先级 | 病灶 | 涉及文件与规模 | 核心问题 | 状态 |
|---|---|---|---|---|
| **P0** | **所有房间全量塞进单个大文件** | `server/storage/unifiedStore.ts` | 所有房间的蓝图 + 50 份历史全堆在 `atlas-snapshot.json` / `atlas-wal.jsonl`，改一个房间导致整库写放大与锁竞争 | **已重构（v149）** |
| **P0** | **启动全量加载全库进内存（OOM 隐患）** | `server/storage/unifiedStore.ts` | `ensureReady()` 启动把所有房间的蓝图与 50 份完整历史全灌进 RAM 且永不卸载；上层 `roomServer` 的 30 分钟空闲驱逐形同虚设 | **已重构（v150）** |
| **P1** | **存储层重复实现 + 巨石房间服务混杂** | `fileStore.ts`（429 行）、`unifiedStore.ts`、`roomServer.ts`（958 行） | `atomicWriteJson` / `summarizeNodeDiff` / `extractNodeFromBlueprint` 复制粘贴两份；`roomServer.ts` 把纯 CRDT 状态机与 WS 帧传输、心跳、防抖落盘揉成一团 | **已重构（v150）** |
| **P1** | **成员权限存储分裂 + 死代码后端** | `server/gate/roomPermissions.ts`、`server/storage/sqliteBackend.ts` | 已改造为 **Per-Room SQLite3（`rooms/<key>.sqlite`）+ 全局 `meta.db`** 自动接线（Node 22+ 走内置 `node:sqlite`，低版本自动降级 WAL-JSONL），并将 `roomPermissions` 统一收编进 `unifiedStore` | **已重构（v151）** |
| **P1** | **WAL 整房快照写放大与降级残留** | `server/storage/unifiedStore.ts`、`server/storage/sqliteBackend.ts` | 彻底删除 `wal.jsonl` / `snapshot.json` 与 `wal-jsonl` 降级路径；单房间 SQLite 拆分为 `room_meta` + `nodes` + `annotations` + `edges` + `room_history_items` 关系表（零 `blueprint_json`），协同增量经 `applyEntityOps` 按行落库 | **已重构（v152）** |
| **P2** | **前端双源状态分裂 + `App.tsx` 上帝胶水层** | `src/App.tsx`（1109 行）、`src/store/canvasStore.ts` | `App.tsx` 仍持有 20+ `useState` 与 50+ `useWorkspaceBindings` 透传参数；第 907 行靠 `useEffect` 把 React state 单向镜像抄进 `canvasStore`，形成「滞后一帧的影子副本」 | **待落地（Phase 3）** |
| **P2** | **模板与种子卡片内联脚本巨兽** | `seedNodes.ts`（1465 行）、`builtinTemplates.ts`（1415 行） | 近 2900 行 TS 中充斥多行字符串拼接的卡片 JS 脚本，无类型检查、难维护，且全部静态打进首屏主包（`index-*.js` 474KB） | **待落地（Phase 4）** |
| **P3** | **鉴权入口巨石文件** | `server/gate/index.ts`（811 行）、`server/gate/authRoutes.ts`（670 行） | 限流器、口令锁、Cookie/Token 解析、房间 ACL 与中间件工厂混在单文件内 | **待落地（Phase 4）** |

---

## 二、已落地重构（Phase 1：v149 → v150）

### 1. 按房间物理分文件与独立写队列（`v149`）
- **磁盘布局**：
  ```text
  DATA_DIR/unified-store/
  ├── meta-snapshot.json            # 全局成员与迁移标记
  ├── meta-wal.jsonl                # 全局元数据 WAL
  └── rooms/
      ├── atlas-main/
      │   ├── snapshot.json         # schemaVersion: 2（仅含该房间的 room + history）
      │   └── wal.jsonl             # 仅含该房间的操作日志
      └── team__alpha__<8hex>/
          ├── snapshot.json
          └── wal.jsonl
  ```
- **写并发隔离**：全局单写链拆分为 `roomWriteChains: Map<RoomPath, Promise<void>>` + `metaWriteChain`。不同房间并发写入与 WAL 压缩完全隔离，互不阻塞、互不重写。
- **双轨无缝迁移**：首次启动自动将旧单文件 `atlas-snapshot.json` / `atlas-wal.jsonl` 拆分落盘并重命名为 `.migrated`；继续兼容早期 `DATA_DIR/rooms/*.json` 的幂等迁移。

### 2. 按需懒加载 + 有界 LRU 内存驱逐（`v150`）
- **轻量启动索引**：`ensureReady()` 启动仅扫描 `rooms/` 目录提取逻辑 `roomPath` 写入 `knownRooms: Set<RoomPath>`，**不把任何房间的蓝图或 50 份历史常驻内存**（重启后 `loadedRoomCount() === 0`）。
- **有界 LRU 缓存**：`loadedRooms: Map<RoomPath, LoadedRoomCache>` 默认上限 `maxLoadedRooms = 64`。超出上限时自动驱逐最久未访问且无在途写入的房间；下次访问时自动从该房间磁盘文件无损重载。
- **并发冷读合并**：`roomLoadPromises` 对同一房间的并发冷启动读去重，避免重复读盘与状态覆盖。

### 3. 共享存储原语抽离与 `RoomState` 拆离（`v150`）
- 新增 `server/storage/storageUtils.ts`：统一托管 `atomicWriteJson`、`fileExists`、`extractNodeFromBlueprint`、`summarizeNodeDiff`，消除 `fileStore.ts` 与 `unifiedStore.ts` 间的重复实现。
- 新增 `server/roomState.ts`：将 130+ 行纯 CRDT 状态机（`RoomState`、LWW 合并、墓碑裁剪与容量上限）从 `server/roomServer.ts` 拆离，使 `roomServer.ts` 专注 WS 传输、心跳广播与防抖落盘。

---

## 三、后续分阶段重构路线图

### Phase 2：后端存储收敛与关系型 Per-Room SQLite3（已全部落地 `v151` → `v152`）
1. **统一成员权限存储源**：
   - 将 `server/gate/roomPermissions.ts` 的持久化后端改为注入 `AtlasUnifiedStore`（复用 `listMembers` / `putMember` / `deleteMember`），废除独立手写 `room-members.json`，实现单一真相源。
2. **明确处置 `sqliteBackend.ts`（437 行死代码）**：
   - 二选一决策：
     - **方案 A（推荐，轻量零依赖）**：保留按房间分文件 WAL+Snapshot 为唯一官方引擎，删除未接线的 `sqliteBackend.ts` 与无效 `detectStorageDriver()` 探测逻辑，净减 ~460 行死代码；
     - **方案 B（SQLite 路线）**：在 Node 22.5+ 环境下按房间创建独立 SQLite 库或真正接线 `createSqliteUnifiedStore` 并补充端到端驱动测试。
3. **增量 Op-Log WAL（消除大房间写放大）**：
   - 在 `roomServer.ts` 的增量 `upsert_node` / `delete_node` / `upsert_edge` 路径直接追加轻量增量 op 到房间 `wal.jsonl`，仅在 `publish` / 达到阈值压缩时写完整 `snapshot.json`，将单次落盘体积从 `O(整房节点数)` 降至 `O(单节点增量)`。

### Phase 3：前端状态单一真相源与 `App.tsx` 瘦身（建议 `v152`）
1. **消灭双源分裂**：
   - 将 `roomName`、`roomStatus`、`inspectingNodeId`、`inspectingEdgeId`、`templateDrawerOpen`、`historyDrawerOpen`、`multiSelectMode` 等 UI/会话状态从 `App.tsx` 的 `useState` 直接迁入 `src/store/canvasStore.ts`；
   - 删除 `App.tsx` 第 907–915 行的 `useEffect(() => canvasStore.setState(...))` 单向镜像补丁。
2. **拆除 `useWorkspaceBindings` 巨型透传层**：
   - 子面板（`CanvasTopBar`、`NodeInspectorPanel`、`VersionHistoryDrawer`、`CanvasModalsOverlay`）直接通过 `useCanvasStore(selector)` 订阅所需切片，消除 50+ 参数打包透传和无关重渲染；
   - 目标将 `src/App.tsx` 从 `1109` 行降至 `< 550` 行。

### Phase 4：模板外置懒加载与鉴权模块拆分（建议 `v153`）
1. **模板与脚本按需分包**：
   - 将 `seedNodes.ts`（1465 行）与 `builtinTemplates.ts`（1415 行）拆分为 `templates/catalog.ts`（轻量元数据，首屏加载）+ `templates/bundles/*.ts`（重型模板与内联脚本，通过 `import()` 按需加载），预计首屏主包可缩减 30%+。
2. **拆分 `server/gate/index.ts`（811 行）**：
   - 按职责拆分为 `gate/rateLimiter.ts`、`gate/authMiddleware.ts`、`gate/wsAuthorizer.ts`，保持 `gate/index.ts` 仅做轻量聚合导出。

---

## 四、重构安全守则（每阶段必须满足）
1. **API 与数据零破坏**：所有 HTTP/WS 协议帧、旧版磁盘文件格式必须支持自动幂等迁移。
2. **门禁全绿**：每次重构均需递增 `package.json` 版本号、补齐 `changelog/vNN-*.md`（`## Core` + `## Gate`）与 `changelog/vNN-review-01.md`，并通过 `check-changelog`、`check-gate-boundary`、`check-architecture-locks`（0 循环依赖、0 高耦合 Hub）、`typecheck`、`npm test` 与前后端构建。
