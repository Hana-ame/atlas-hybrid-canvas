# v129 — 后端路由依赖注入、CRDT 单一真相源、前端黑板拆分与纯图传播下沉

> 发布日期：2026-12-07

## 重构（Refactored）

- **后端路由依赖注入与死导入清理**：
  - `server/gate/authRoutes.ts`：删除拆分遗留的 11 行未使用导入，`parseEnvBool` 改引 `../envUtils`；
  - `server/routes/roomRoutes.ts`：清理死导入，`fileStore` 改纯 `import type`，通过 `RoomRoutesDeps.listPersistedRooms` 注入；
  - `server/routes/agentRoutes.ts`：`fileStore` 与 `agentOps` 全部转为 `import type`，通过 `AgentRoutesDeps.agentOps` 注入；
  - `server/server.ts`：在路由装配点透传 `listPersistedRooms` 与 `agentOps`。
- **原语下沉与 CRDT 单一真相源**：
  - 新增 `server/envUtils.ts` 独立承载 `parseEnvBool`（`server/storageRoutes.ts` 保留 re-export）；
  - 将 `TEMPLATE_DRAG_MIME` 下沉至 `src/core/types.ts`（`src/components/TemplateDrawer.tsx` 保留 re-export），修正 `src/hooks/useCanvasDragDrop.ts` 与 `src/hooks/canvasCtx.ts`（`ScriptConsoleEntry`）的两处逆向分层；
  - 移除 `server/roomServer.ts` 中重复实现的本地 `beats()`，改为直接复用 `src/core/crdt.ts` 导出的单一 LWW 裁决函数。
- **前端状态黑板拆分与纯图传播下沉**：
  - 将 `src/hooks/canvasCtx.ts` 拆分为 4 个窄域子接口（`CanvasGraphStateCtx`、`CanvasViewportCtx`、`CanvasCollabUiCtx`、`CanvasScriptRuntimeCtx`）并保留向后兼容组合接口 `CanvasHookCtx`；`useCanvasDragDrop` 与 `useWidgetScriptExecution` 收敛为窄切片 `CanvasDragDropCtx` 与 `CanvasScriptExecutionCtx`；
  - 新增零 React 依赖纯函数模块 `src/core/widgetScriptGraph.ts`（`buildPeerWidgetSnapshots`、`buildEdgeRuntimeSnapshots`、`planLiveVarPropagation`），剥离 `useWidgetScriptExecution.ts` 中的快照构建与变量级联传播计算。
- **版本对齐**：`package.json` 与 `package-lock.json` 版本号更新为 `0.129.0`。

## 验证（Verified）

- `scripts/check-gate-boundary.mjs` 0 违规；`ci-architecture-orthogonality.mjs --profile atlas-hybrid-canvas` 0 环 0 违规 PASS。
