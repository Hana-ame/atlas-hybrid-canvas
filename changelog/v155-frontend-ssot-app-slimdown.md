# v155 — Phase 3：前端单一真相源（canvasStore SSOT）与 App.tsx 瘦身

## Core

1. **消灭前端双源分裂（`src/store/canvasStore.ts`）**：
   - 将房间会话状态（`roomName`、`roomStatus`、`selectedNodeId`、`selectedEdgeId`）与工作台 UI 开关态（`templateDrawerOpen`、`historyDrawerOpen`、`multiSelectMode`、`annotationEditMode`、`showMinimap`、`showDiagnostics`、`showChunkGrid`、`searchOpen`、`roomModalOpen`、`saveModalOpen`、`quickAddPos`、`widgetHistoryNodeId`、`busyButtonKey`、`statusLog`）统一收编为 `canvasStore` 单一真相源；
   - 新增 `createCanvasFieldSetter` 与引用恒定的 `canvasStoreActions`，彻底删除 `src/App.tsx` 中滞后一帧的 `useEffect(() => canvasStore.setState(...))` 影子同步补丁；
   - `useCanvasToolbarState.ts` 与 `useCanvasUiState.ts` 改为直接读写 `canvasStore`，零重复 `useState`。
2. **拆除 `useWorkspaceBindings` 巨型透传层与子面板细粒度订阅**：
   - `CanvasTopBar.tsx`、`CanvasSideDrawers.tsx`、`CanvasModalsOverlay.tsx` 直接经 `useCanvasStore(selector)` 订阅所需切片（同时修复 `QuickAddMenu` 曾被嵌套在 `searchOpen` 分支内的问题）；
   - `CanvasWorkspaceContext.tsx` 剔除全部已迁入 `canvasStore` 的 UI/会话字段，`useWorkspaceBindings.ts` 移除 20+ 个冗余 setter 透传参数，直接调用 `canvasStoreActions`。
3. **`App.tsx` 瘦身（1110 行 → < 500 行）**：
   - 抽离 `src/hooks/canvas/useCanvasViewport.ts`（视口分块量化、三环裁剪、LOD 迟滞与瓦片缓存）；
   - 抽离 `src/hooks/room/useRoomLifecycle.ts`（URL 房间同步、按房间隔离叠加层加载、蓝图拉取、Cordis 同步与版本回档）；
   - 抽离 `src/hooks/canvas/useCanvasGroupOps.ts`（框选模式右键长按退出、批量复制/删除与组合大模板管理）。

## Gate

- 鉴权边界无破坏性变更：`useRoomLifecycle.ts` 继续通过 `waitForAuthSessionReady()`、`refreshClientAuthCapabilities(roomName)` 与 `proxyHeaders` 对接服务端 Gate 鉴权接口；
- `scripts/check-architecture-locks.mjs` 新增 Rule 8，机械锁定 `src/App.tsx <= 550` 行且禁止回退 `useEffect` 影子拷贝。
