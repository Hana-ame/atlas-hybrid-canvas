# v130 — App.tsx UI 状态抽离与全 Hook 窄切片收敛

> 发布日期：2026-12-07

## 重构（Refactored）

- **新增 `src/hooks/useCanvasUiState.ts`**：将 `App.tsx` 中 10 组 UI 面板/弹窗/保存口令/脚本信任锁/日志状态（含 `appendNodeLogs`、`handleClearScriptLogs` 及 `statusLog` 自动清除副作用）抽离为独立状态 Hook，降低 `App.tsx` 组合根的单文件认知负荷。
- **全 Hook 窄切片收敛（`src/hooks/canvasCtx.ts`）**：将 `CanvasNodeOpsCtx` 与 `CanvasEdgeConnectionsCtx` 从整包继承 `CanvasHookCtx` 收敛为精确的 `Pick<...>` 窄切片，与此前已收敛的 `CanvasDragDropCtx`、`CanvasScriptExecutionCtx` 一并实现前端 Hook 最小依赖面。
- **版本对齐**：`package.json` 与 `package-lock.json` 版本号更新为 `0.130.0`。
