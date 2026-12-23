# v152 — 纯关系型 Per-Room SQLite3（彻底移除 WAL-JSONL 降级与整房 JSON）

## Core

- **彻底移除 WAL-JSONL 降级与整房 JSON 文件落盘**：
  - 删除 `server/storage/unifiedStore.ts` 中全部 `wal-jsonl`、`wal.jsonl`、`meta-wal.jsonl`、`snapshot.json`、`meta-snapshot.json`、`atlas-wal.jsonl`、`atlas-snapshot.json`、`forceWalOnly` 与 `getRoomStoragePaths` 逻辑；`UnifiedStorageDriverKind` 收敛为 `'sqlite-node' | 'sqlite-native'`，无可用 SQLite3 运行时时启动直接报错失败，不再静默降级。
  - 删除 `server/storage/sqliteBackend.ts` 旧单库 `SQLITE_SCHEMA_DDL` 与 `createSqliteBackedStore` 死代码。
  - 删除 `server/server.ts` 中的 `ATLAS_STORAGE_ENGINE=file` 分支及对 `fileStore.ts` 的运行时引用，并将 `RoomBlueprintStore`、`RoomBlueprintStoreRegistry` 与 `roomPathToFileKey` 统一收口到 `server/storage/storageTypes.ts` 与 `server/storage/storageUtils.ts`。
  - `package.json` 升级至 `0.152.0` 并声明 `"engines": { "node": ">=22.5.0" }`。
- **单房间 SQLite3 彻底关系型拆表（零整房 `blueprint_json`）**：
  - 重构 `SQLITE_ROOM_SCHEMA_DDL`：拆分为 `room_meta`、`nodes`、`annotations`、`edges`、`room_history`、`room_history_items`（带 `(kind, item_id, version)` 索引），彻底消除任何整房 `blueprint_json` 大字段。
  - `putRoom()` 事务内按行 diff（仅 `INSERT OR REPLACE` 发生变更的实体行、`DELETE` 被删行）。
  - 新增 `applyEntityOps(roomPath, ops)`，在 `server/roomServer.ts` 中将协同增量帧（`upsert_node` / `upsert_ann` / `upsert_edge` / `delete_*` / `applySystemNodePatch`）聚合为单实体行级操作直接落库，绝不序列化或重写未变更节点。
  - `listHistory({ nodeId })` 走 `idx_room_history_items_lookup` 索引仅读取目标单节点行。
- **测试体系升级**：
  - 重写 `tests/unifiedStore.test.ts`，在真实 SQLite3 上验证无 `wal.jsonl` / `snapshot.json` / `blueprint_json`、单实体行级增量写入、索引历史查询与回滚、旧数据迁移、LRU 连接关闭与无驱动快速失败。
  - 新增 `tests/helpers/pySqliteDriver.mjs` 供 Node < 22.5 沙箱测试环境调用系统真实 SQLite3，生产代码零依赖。

## Gate

- `server/server.ts` 启动期显式 `await unifiedRegistry.ready()` 后立即 `await gate.roomPermissions.hydrateFromStore()`，保证鉴权成员表在首个请求到达前完成从 `meta.db` 的同步水合，且无 `room-members.json` 回退落盘。
- `server/routes/roomRoutes.ts` 与 `server/routes/agentRoutes.ts` 改为引用 `storageTypes.ts` 契约类型，保持 Gate / Core 边界零违例与全仓 0 循环依赖。
