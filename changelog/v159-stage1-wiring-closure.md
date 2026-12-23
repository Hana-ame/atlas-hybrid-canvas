# v159（0.159.0）第一阶段主链路接线闭环补齐

## Core

- **反应式计算图主链路接线与卡片过期徽章（`src/hooks/script/useWidgetScriptExecution.ts`、`src/canvas/WidgetNode.tsx`）**：
  - 将 `planReactivePropagation`、`markTaskNodesStale` 与 `isNodeOutputPinned` 接入 `executeUnifiedWidgetScript` 下游传播主循环：上游变动时，`task` 节点自动标 `stale = true` 并阻断自动重跑，`pinnedOutputs` / `dataLocked` 节点阻断穿透覆盖，遇环安全中止；手动触发 `task` 节点执行时自动清除 `stale`。
  - 在 `WidgetNode` 标题栏新增 `任务` 与 `已过期` 徽章，直观展示任务模式与上游变动状态。
- **Agent / 命令入口与检查器全面开放 `parentZoneId` / `computeMode` / `pinnedOutputs`（`src/core/boundarySchemas.ts`、`src/core/runtime/agentOps.ts`、`src/components/NodeInspectorPanel.tsx`）**：
  - 在 `CreateWidgetOp`、`UpdateWidgetOp` 与 `parseAgentOperation` 中放行并清洗 `computeMode`、`parentZoneId` 与 `pinnedOutputs`（过滤原型污染键），支持 `update_widget` 传空串解除父分区绑定，并同步更新 `getAgentToolSchema()`。
  - 在 `NodeInspectorPanel` 基础属性区新增「计算模式」下拉框与「归属父分区 ID」输入框。
- **多视图投影筛选条与选中态双向同步（`src/components/CanvasProjectionViews.tsx`、`src/App.tsx`）**：
  - 为审批看板与参数大纲表格新增联合筛选条（关键词、计算模式/已过期状态、归属父分区），并与 `canvasStore.selectedNodeId` 建立画布 ↔ 看板/表格双向高亮同步。
- **画布半透明幽灵叠加层（`src/core/runtime/ghostDiffOverlayBuilder.ts`、`src/App.tsx`）**：
  - 新增纯核无 React 依赖的 `buildGhostOverlayNodes` 与 `buildGhostOverlayEdges`，将 `ghostDiff` 中的新增/修改/删除节点与新增连线以半透明虚线非交互叠加层直接渲染到 ReactFlow 画布上。

## Gate

- 在 `tests/phase1ReactiveAndGhostDiff.test.ts` 新增 `agentOps` 新字段读写/原型污染清洗测试与幽灵叠加层构建测试。
- 保持 `src/App.tsx`（509 行 ≤ 550 行）、`server/gate/index.ts`（≤ 250 行）、零循环依赖、零 Hub 与零 `*_json` 列全部架构红线通过。
