# v150-review-01 — 懒加载 LRU、共享存储工具与 RoomState 拆离评审

## 评审范围
- `server/storage/storageUtils.ts`
- `server/storage/unifiedStore.ts`
- `server/storage/fileStore.ts`
- `server/storage/sqliteBackend.ts`
- `server/roomState.ts`
- `server/roomServer.ts`
- `tests/unifiedStore.test.ts`
- `docs/REFACTORING_PLAN.md`

## 核查记录
- `[Core]` **按需懒加载与有界 LRU 内存淘汰**：确认 `ensureReady()` 仅建立轻量 `knownRooms` 索引，不在启动期常驻全库蓝图与历史；`loadedRooms` 严格遵循 LRU 上限且跳过存在在途写入（`inFlightRoomWrites`）或冷读加载中的房间，避免驱逐竞态。无阻塞缺陷。
- `[Core]` **去重与职责拆离**：确认 `storageUtils.ts` 消除 `fileStore.ts` 与 `unifiedStore.ts` 的 4 个重复辅助函数；`RoomState` 从 `roomServer.ts` 拆离为独立无副作用 CRDT 模块，未引入循环依赖或跨层反向导入。无阻塞缺陷。
- `[Gate]` **单测覆盖与文档完整性**：确认新增测试覆盖冷启动零预加载、有界 LRU 驱逐及驱逐后无损重载，且 `docs/REFACTORING_PLAN.md` 准确映射仓库现状与后续阶段计划。无阻塞缺陷。

结论：通过，无阻断项，可发布 v150（`0.150.0`）。
