# v149 — 按房间物理分文件持久化与旧单文件自动拆分迁移

## Core
- **按房间分文件落盘（`server/storage/unifiedStore.ts`）**：
  - 废除原先把所有房间蓝图与历史全部塞进单个 `unified-store/atlas-snapshot.json` 与 `atlas-wal.jsonl` 的单文件模型；
  - 改为每个房间独占独立目录：`DATA_DIR/unified-store/rooms/<roomFileKey>/snapshot.json`（`schemaVersion: 2`，含该房间的 `room` 与 `history`）与 `wal.jsonl`；
  - 复用 `roomPathToFileKey(norm)` 映射嵌套房间路径（如 `team/alpha` -> `team__alpha__<8hex>`，`team_alpha` -> `team_alpha`），杜绝路径穿越与文件名碰撞；
  - 新增 `getRoomStoragePaths(dataDir, roomPath)` 辅助导出函数。
- **按房间独立串行队列与独立压缩**：
  - 将全局单写链拆分为按房间隔离的 `roomWriteChains`（`Map<RoomPath, Promise<void>>`）+ 全局 `metaWriteChain`，不同房间的写入与 WAL 压缩完全隔离、互不阻塞、互不重写；
  - 全局成员权限与迁移标记独立存放在 `unified-store/meta-snapshot.json` 与 `meta-wal.jsonl`。
- **双轨无缝向后兼容迁移**：
  - 首次启动自动探测并拆分旧单文件 `atlas-snapshot.json` + `atlas-wal.jsonl`（容忍尾部半截崩溃行）到对应房间的独立文件，并将旧单文件重命名为 `.migrated` 备份；
  - 保留 `migrateLegacyJson()` 对更早期 `DATA_DIR/rooms/*.json` + `*.history.json` + `room-members.json` 的幂等迁移。

## Gate
- **存储隔离与回归验证（`tests/unifiedStore.test.ts`）**：
  - 更新尾部崩溃 WAL 恢复测试至按房间 `wal.jsonl` 路径；
  - 新增 `v149` 专项单测：验证多房间物理分文件、斜杠与下划线路径防碰撞、单房高频写入触发独立压缩时不触碰其他房间文件（`mtimeMs` 不变），以及旧单文件自动拆分迁移与 `.migrated` 归档。
- **架构与边界门禁**：
  - 复用既有 `server/storage/fileStore.ts` 导出的 `roomPathToFileKey`，无新增跨层耦合或循环依赖；
  - 通过 `check-changelog`、`check-gate-boundary`、`check-architecture-locks`、`tsc --noEmit`、`npm test`、服务端/MCP 打包校验与前端 Vite 构建。
