# v159 代码与架构评审记录

- [Core] 检查 `src/hooks/script/useWidgetScriptExecution.ts`：下游传播完整接入 `planReactivePropagation` 与 `markTaskNodesStale`，`task` 节点只标脏不自动触发高成本执行，手动运行自动清脏，无循环依赖。
- [Core] 检查 `src/core/boundarySchemas.ts` 与 `src/core/runtime/agentOps.ts`：`pinnedOutputs` 经 `sanitizePlainRecord` 清洗原型污染键，`parentZoneId` 限制长度并支持空串解绑，Schema 同步完备。
- [Core] 检查 `src/core/runtime/ghostDiffOverlayBuilder.ts` 与 `src/App.tsx`：纯核映射器零 React 依赖，幽灵节点禁用交互（`pointerEvents: 'none'`、`selectable: false`），`App.tsx` 维持 509 行（≤ 550 行红线）。
- [Core] 检查 `src/components/CanvasProjectionViews.tsx`：筛选条与 `selectedNodeId` 双向高亮同步纯读单一真相源，无数据副本。
- [Gate] 需通过 `check-changelog`、`check-gate-boundary`、`check-architecture-locks`、`typecheck`、前后端及 MCP 构建与全量单元测试。

结论：通过，允许发布 0.159.0。
