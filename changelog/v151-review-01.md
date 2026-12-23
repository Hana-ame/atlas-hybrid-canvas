# v151-review-01 — 按房间分库 SQLite3 与成员存储收敛评审

## 评审范围
- `server/storage/storageTypes.ts`
- `server/storage/sqliteBackend.ts`
- `server/storage/unifiedStore.ts`
- `server/gate/roomPermissions.ts`
- `server/gate/index.ts`
- `server/server.ts`
- `tests/unifiedStore.test.ts`
- `docs/REFACTORING_PLAN.md`

## 核查记录
- `[Core]` **Per-Room SQLite3 + `meta.db` 隔离与连接池边界**：确认不同房间映射至独立 `<roomFileKey>.sqlite`，写锁与 WAL 物理隔离；`openRoomDbs` 有界 LRU 池在超出上限时调用 `db.close()` 防止文件描述符泄漏；`listHistory()` 默认不扫描 `blueprint_json` 大字段；Node 18 无原生驱动时自动平滑降级到按房间 WAL-JSONL。无阻塞缺陷。
- `[Core]` **成员权限单一真相源**：确认 `roomPermissions.ts` 通过纯结构接口 `RoomMemberPersistenceSink` 接入 `unifiedStore`，未引入 `gate -> storage` 跨层依赖或循环依赖；`upsertMember`/`revokeMember`/`deleteMember` 实时同步至 `meta.db` 并在启动时水合。无阻塞缺陷。
- `[Gate]` **单测与架构锁**：确认 `v151` 单测完整验证 SQLite 分库路径隔离、LRU 自动关闭句柄、零蓝图历史查询及成员持久化水合；全仓保持 0 循环依赖、0 高耦合 Hub、0 Gate 越界。无阻塞缺陷。

结论：通过，无阻断项，可发布 v151（`0.151.0`）。
