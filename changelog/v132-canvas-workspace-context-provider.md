# v132 — 双层 CanvasWorkspaceProvider（Actions + 低频 UI Context）消除组件层 Props 透传

> 发布日期：2026-12-08

## 重构（Refactored）

- **新增 `src/components/CanvasWorkspaceContext.tsx`**：按更新频率拆分为 `CanvasActionsContext`（稳定动作回调，低重渲染）与 `CanvasUiContext`（顶栏/抽屉/弹窗等低频 UI 态），高频画布数据（`rfNodes`、`rfEdges`、`threeRingBounds`）留在 `<ReactFlow>` 局部层不进 Context。
- **零 Props 消费组件**：`CanvasTopBar`、`CanvasSideDrawers`、`CanvasModalsOverlay` 改为直接调用 `useCanvasUi()` / `useCanvasActions()`，彻底消除 `App.tsx` 中约 180 行跨层 props 透传。
- **版本对齐**：`package.json` 与 `package-lock.json` 版本号更新为 `0.132.0`。
- 新增 `tests/canvasWorkspaceContext.test.ts`（Provider 边界异常、零 props 壳层 SSR 渲染、叶子原语零内部依赖与高频画布态隔离断言），并在 `.github/workflows/ci.yml` 增加独立门禁步骤 `Context provider & shell architecture locks`。
- 复核收口：`workspaceUi` 补齐 `useMemo`；将 `effectiveNodes`/`effectiveAnnotations` 移出 `CanvasUiContextValue`，改为 `CanvasActionsContext.getSearchTargets()`（ref 按需读取，仅 `searchOpen` 时触发）；移除 `workspaceActions` 的 `rollbackError`/`trustModalState.entries` 抖动依赖；将 `ConnectedFloatingToolbar` 迁入 `CanvasTopBar`，`src/App.tsx` 压至 **1,141 行**（距 1,200 软上限留出 59 行安全余量）。

### 边界 Schema 解析与语义 Branded Types（pstack-claude 深化加固）
- **集中式零依赖边界解析器 (`src/core/boundarySchemas.ts`)**：作为单一事实源（出度仅 1，已登记为架构正交门禁叶子原语），统一承接四大外部数据边界校验并收窄返回类型，消除边界 `JSON.parse(...) as T` 与零散强转：
  1. WebSocket 帧与二进制 RPC 元数据（`server/roomServer.ts`）：`parseWireMessage` / `parseBinaryRpcMeta` / `isVersionedRecord`；
  2. 磁盘持久化与历史快照水合（`server/fileStore.ts`）：`parsePersistedBlueprintFile` / `parsePersistedHistoryList`；
  3. Agent Ops HTTP/MCP 操作批处理（`src/core/agentOps.ts`）：`parseAgentOperation`（同源导出 9 类 `AgentOperation` 接口并过滤 `defaultVars` 原型污染键）；
  4. 远端/外部蓝图 JSON 载荷（`src/core/remoteBlueprint.ts`）：`parseRemoteBlueprintEnvelope`。
- **语义 Branded Types (`src/core/types.ts` & `src/core/roomPath.ts`)**：新增零运行时开销品牌类型 `RoomPath`、`NodeId`、`EdgeId`、`ClientId` 及边界构造器 `normalizeRoomPath(): RoomPath`、`parseNodeId`、`parseEdgeId`、`parseClientId`；`roomPathToFileKey(roomPath: RoomPath)` 与 `server/roomServer.ts` 房间/成员表强制要求经清洗的品牌类型，编译期即拦截未清洗路径与非法 ID。
- **新增单元测试 (`tests/boundarySchemas.test.ts`)**：新增 6 组覆盖四大边界解析器、原型污染键剔除与 Branded ID 守卫的行为单测（全量 280/280 通过）。
