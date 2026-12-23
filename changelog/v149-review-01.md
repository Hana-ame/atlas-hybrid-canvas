# v149-review-01 — 按房间分文件存储代码评审与门禁核验

## 评审范围
- `server/storage/unifiedStore.ts`
- `tests/unifiedStore.test.ts`
- `package.json`

## 核查记录
- `[Core]` **按房间物理分文件与写队列隔离**：确认每个房间独立落盘至 `unified-store/rooms/<roomFileKey>/snapshot.json` 与 `wal.jsonl`，并通过 `roomWriteChains` 按 `RoomPath` 串行化写入。同房并发写入保持 `revision` 单调递增，不同房间写入与自动压缩完全互不阻塞、互不重写；全局成员与迁移标记独立落盘至 `meta-snapshot.json` / `meta-wal.jsonl`。无阻塞缺陷。
- `[Core]` **路径防碰撞与旧数据自动拆分迁移**：确认所有路径入口均经 `normalizeRoomPath()` + `roomPathToFileKey()` 归一化编码（`team/alpha` 与 `team_alpha` 无碰撞）；启动时自动将旧单文件 `atlas-snapshot.json` + `atlas-wal.jsonl` 拆分至按房间文件并重命名为 `.migrated`，`migratedMonolithAt` 保证幂等。无阻塞缺陷。
- `[Gate]` **单测覆盖与架构边界**：确认 `tests/unifiedStore.test.ts` 覆盖按房间尾部崩溃 WAL 容错、路径防碰撞、单房独立压缩不触碰邻房文件（`mtimeMs` 校验）及旧单文件自动拆分迁移；依赖方向仅复用 `server/storage/fileStore.ts` 导出的 `roomPathToFileKey`，无循环依赖或跨层泄漏。无阻塞缺陷。

结论：通过，无阻断项，可发布 v149（`0.149.0`）。
