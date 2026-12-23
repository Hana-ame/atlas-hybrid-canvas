# v154 — 彻底 Per-Component 关系型 SQLite3（全库零 `*_json` 列）

## Core

- **彻底删除全库所有 `*_json` 列（`data_json`、`extra_json`、`blueprint_json`、`rooms_json`）**：
  - 新增纯关系型编解码模块 `server/storage/sqliteRelationalCodec.ts`，将每个房间 `.sqlite` 拆解为规范化的 **Per-Component 关系表**：
    - 节点与组件：`nodes`（标量列 `x/y/width/height/title/body/category/color/script/locked/data_locked/dangling_plug/single_edge_per_port/rev/cid`）、`node_ports`、`node_buttons`、`node_blocks`、`node_block_props`、`node_vars`、`node_workflow`、`node_extra_attrs`。
    - 注释与分区权限：`annotations`（全标量列）、`annotation_acl`、`annotation_extra_attrs`。
    - 连线与控制点：`edges`（全标量列）、`edge_control_points`、`edge_extra_attrs`。
    - CRDT 与房间元数据：`entity_field_revs`、`room_meta`、`room_meta_attrs`、`room_cordis_plugins`、`room_cordis_plugin_config`。
    - 历史版本：`room_history` + `room_history_fields`（逐实体逐字段行，带 `(entity_kind, entity_id, version)` 索引）。
  - 全局 `meta.db` 的 `room_members` 移除 `rooms_json`，拆分出 `room_member_rooms` 子表。
- **CI 静态红线升级（`scripts/check-architecture-locks.mjs`）**：
  - 静态扫描新增禁止 `data_json`、`extra_json`、`rooms_json`，并强制要求全部 15 张 Per-Component 关系表声明存在。
- `package.json` 升级至 `0.154.0`。

## Gate

- `meta.db` 成员权限表拆为 `room_members` + `room_member_rooms` 后，`roomPermissions` 的持久化与水合链路完全无损且不破坏 Gate/Feature 边界隔离（`check-gate-boundary.mjs` 0 violations）。
