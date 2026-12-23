# v153 — 纯关系型 Per-Room SQLite3 CI 静态红线与独立验证门禁

## Core

- **静态架构锁强化（`scripts/check-architecture-locks.mjs`）**：
  - 新增第 7 条存储红线（在 `npm ci` 前秒级执行）：剥离注释后扫描 `server/storage/storageTypes.ts`、`server/storage/unifiedStore.ts`、`server/storage/sqliteBackend.ts`，严禁重新引入 `wal-jsonl`、`wal.jsonl`、`snapshot.json`、`forceWalOnly` 与整房 `blueprint_json`。
  - 锁定 `sqliteBackend.ts` 必须声明关系型拆表（`room_meta`、`nodes`、`annotations`、`edges`、`room_history_items`）。
  - 锁定 `server/server.ts` 严禁回退引用 `./storage/fileStore` 或 `STORAGE_ENGINE === 'file'`。
- **CI 独立可见步骤（`.github/workflows/ci.yml`）**：
  - 新增 `Pure relational Per-Room SQLite3 storage locks` 步骤，在 Node 22 原生 `node:sqlite` 环境下单独执行 `npx tsx --test tests/unifiedStore.test.ts`，在 Actions 时间线上显式锁定关系型 Per-Room SQLite3 契约。
- `package.json` 升级至 `0.153.0`。

## Gate

- 确认新增静态红线与 CI 步骤不破坏现有 Gate/Feature 边界隔离（`check-gate-boundary.mjs` 0 violations）及全仓 0 循环依赖、0 高耦合 Hub 约束。
