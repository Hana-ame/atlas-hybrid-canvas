# v161（0.161.0）第三阶段务实落地：单层子画布折叠与离线草稿重连人工确认

> 发布日期：2026-12-23
> 对应版本：`0.161.0`

## Core（功能 / 运行时 / 路由 / 并发 / 缓存 / 文档）

1. **单层子画布折叠与跨层连线投影（最多 1 层，基于 `parentZoneId`）**：
   - `src/core/types.ts`、`src/core/boundarySchemas.ts` & `src/core/runtime/agentOps.ts`：`CanvasAnnotation` 新增 `collapsed?: boolean` 字段，支持 `create_annotation` / `update_annotation` 与画布 UI 折叠/展开子画布。
   - 新增纯 TS 零 React 模块 `src/core/graph/subcanvasProjection.ts`：实现 `validateSingleLevelNesting`（强制单层归属上限）、`computeZoneChildStats`（统计子卡片数 / `stale` 数 / `RUNNING` 数）与 `projectCollapsedSubcanvases`（隐藏折叠区直属子卡与区内连线，将跨区边界连线无损重定向挂接到 `ann-node:<zoneId>`，展开后自动还原）。
   - `src/hooks/canvas/useCanvasRfNodesSync.ts`、`src/core/graph/rfEdgeBuilder.ts`、`src/canvas/AnnotationNode.tsx` & `src/App.tsx`：折叠分区在非注释编辑态下仍常驻显示摘要卡与左右连接手柄，支持一键点击「折叠/展开」。
2. **离线草稿 + 重连冲突人工确认（务实降维替代全自动离线合并）**：
   - 新增纯 TS 零 React 模块 `src/core/sync/offlineDraftReconciler.ts`：实现 `detectOfflineReconnectConflicts`（识别远端已删 `deleted_on_server`、分区写权限收回 `permission_revoked`、远端并发修改 `concurrent_edit`）与 `resolveOfflineReconcilePlan`（支持「采纳远端」「覆盖提交（强制跳过无写权限项）」「另存为副本房间」三选一）。
   - `src/store/canvasStore.ts`、`src/hooks/room/useRoomCollaboration.ts`、`src/components/OfflineConflictModal.tsx` & `src/components/CanvasModalsOverlay.tsx`：断线重连收到远端快照时自动检测冲突并弹出人工确认弹窗，复用 `POST /api/rooms/:room/clone` 实现离线草稿零丢失另存为副本房间。

## Gate（鉴权 / 限流 / CSP / 沙箱 / 输入校验 / 安全边界）

- `resolveOfflineReconcilePlan(..., 'apply_overwrite')` 强制执行 `evaluateZoneAccess` 分区 `canWrite` 校验，任何权限已被远端收回的离线修改卡片一律跳过（写入 `skippedRevokedIds`），杜绝重连时绕过 Zone ACL 越权覆盖。
- 单层子画布折叠严格保持 `dist-server` 零 React 依赖，不引入无限层嵌套复杂度；`check-gate-boundary.mjs` 与 `check-architecture-locks.mjs` 全部保持 0 违规、0 环、0 Hub。

## 验证

- `node scripts/check-changelog.mjs`：PASS（`0.161.0` → `v161`）
- `node scripts/check-gate-boundary.mjs`：PASS（`0 violations`）
- `node scripts/check-architecture-locks.mjs`：PASS（`0 violations, 0 runtime cycles, 0 total cycles, 0 hubs`）
- `npm run typecheck`、`VITE_BACKEND_WS_URL=/ws npm run build`、`npm run build:server`、`npm run build:mcp`：全部 PASS
- `npm test`：全量单测与新增 `tests/phase3SubcanvasAndOfflineReconcile.test.ts`（4 项）全绿通过
