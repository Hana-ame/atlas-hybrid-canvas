# v130 — App.tsx UI 状态抽离、全 Hook 窄切片收敛与全量实测验收

> 发布日期：2026-12-07

## 重构（Refactored）

- **新增 `src/hooks/useCanvasUiState.ts`**：将 `src/App.tsx` 中 10 组 UI 面板/弹窗/保存口令/脚本信任锁/日志状态（含 `appendNodeLogs`、`handleClearScriptLogs` 与 `statusLog` 自动清除副作用）抽离为独立状态 Hook，清理 `App.tsx` 残留的未使用类型导入。
- **全 Hook 窄切片收敛（`src/hooks/canvasCtx.ts`）**：将 `CanvasNodeOpsCtx` 与 `CanvasEdgeConnectionsCtx` 从整包继承 `CanvasHookCtx` 收敛为精确的 `Pick<...>` 窄切片，实现全前端 Hook 最小依赖面。
- **版本对齐**：`package.json` 与 `package-lock.json` 版本号更新为 `0.130.0`。

## 修复（Fixed）

- **`src/core/crdt.ts`**：将 `beats()` 入参类型放宽为 `{ rev?: unknown; cid?: unknown } | null | undefined`，与 `server/roomServer.ts` 的 `VersionedRecord` 完全兼容并通过 `tsc --noEmit`。
- **`src/App.tsx`**：`edgeConnectionsCtx` 显式补齐 `...canvasCtx` 展开，满足收窄后的 `CanvasEdgeConnectionsCtx` 编译期契约。

## 验证（Verified）

- `npm run typecheck`（`tsc --noEmit`）：0 errors PASS；
- `npm run build`（Vite 1,783 模块）、`npm run build:server`、`npm run build:mcp`：全部 PASS；
- `npm test`：**273/273 PASS**（0 fail）；
- `scripts/check-gate-boundary.mjs` & `ci-architecture-orthogonality.mjs --profile atlas-hybrid-canvas`：0 环 / 0 违规 PASS。
