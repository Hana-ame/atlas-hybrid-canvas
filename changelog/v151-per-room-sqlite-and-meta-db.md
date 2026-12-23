# v151 — 按房间分库 SQLite3 WAL（Per-Room SQLite + 全局 meta.db）与成员存储收敛

## Core
- **按房间分库 SQLite3 后端（`server/storage/sqliteBackend.ts`）**：
  - 新增 `SQLITE_META_SCHEMA_DDL`（`DATA_DIR/unified-store/meta.db`：`room_index`、`room_members`、`meta`）与 `SQLITE_ROOM_SCHEMA_DDL`（`DATA_DIR/unified-store/rooms/<roomFileKey>.sqlite`：`room_state`、`room_history`），全库开启 `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`；
  - 实现 `createPerRoomSqliteStore()`：每个房间独立 SQLite 文件、写锁物理隔离；维护有界 LRU 连接池（默认 64 个打开的房间库），超出上限自动 `close()` 释放空闲句柄；`listHistory()` 无 `nodeId` 时仅查元信息列，不读取 `blueprint_json` 大字段；
  - 复用 `storageUtils.ts` 消除重复 diff 逻辑，并抽离 `server/storage/storageTypes.ts` 保持 0 类型环。
- **自动驱动接入与平滑降级（`server/storage/unifiedStore.ts`）**：
  - 解除 `forceWalOnly ?? true` 硬编码限制：在 Node 22.5+（含 Docker `node:22-alpine`）自动启用内置零依赖 `node:sqlite` 按房间分库引擎，其次自动探测 `better-sqlite3`；在 Node 18/20 无 SQLite 环境或显式配置 `ATLAS_STORAGE_DRIVER=wal-jsonl` 时无缝降级至按房间 WAL-JSONL + 懒加载 LRU 引擎。
- **成员权限存储统一收口（`server/gate/roomPermissions.ts`、`server/gate/index.ts`、`server/server.ts`）**：
  - 通过无耦合依赖注入接口 `RoomMemberPersistenceSink` 将 `roomPermissions` 的增删改吊销直接写入 `unifiedStore`（即 `meta.db` / `meta-snapshot.json`），启动时自动 `hydrateFromStore()`，消除 `room-members.json` 与 `unifiedStore.members` 双源分裂。
- **架构文档同步（`docs/REFACTORING_PLAN.md`）**：
  - 更新 Phase 2 落地状态与 Per-Room SQLite3 架构说明。

## Gate
- **Per-Room SQLite3 与成员统一持久化单测（`tests/unifiedStore.test.ts`）**：
  - 新增 `v151` 专项测试：覆盖 `SQLITE_META_SCHEMA_DDL` / `SQLITE_ROOM_SCHEMA_DDL`、按房间分 `.sqlite` 文件与 `meta.db` 隔离、有界 LRU 连接池自动 `close()` 空闲房间库并无损重开、`listHistory()` 零蓝图列读取，以及 `createRoomPermissionRegistry({ memberStore })` 统一持久化与跨实例水合恢复。
- **全量门禁校验**：
  - 通过 `check-changelog`、`check-gate-boundary`、`check-architecture-locks`、`tsc --noEmit`、`npm test`、服务端/MCP 打包与前端 Vite 构建。
