# v158（0.158.0）第一阶段架构演进：统一反应式计算图、显式父容器 ACL、命令总线幽灵预览与多视图投影

## Core

- **统一反应式计算图（`src/core/graph/reactiveGraph.ts` + `src/core/types.ts`）**：
  - 在 `BlueprintNode` 上新增 `computeMode: 'reactive' | 'task'`、`stale?: boolean` 与 `pinnedOutputs?: Record<string, unknown>`，统一“即时数据流”与“显式任务流”的执行边界。
  - 实现纯核无 React 依赖的 `planReactivePropagation`、`resolveNodeComputeMode`、`isNodeOutputPinned`、`resolvePinnedOutputValue` 与 `markTaskNodesStale`：上游变动时，`reactive` 节点纳入拓扑重算队列，`task` 节点仅标记 `stale = true` 并停止自动向下穿透；开启 `dataLocked` 或配置 `pinnedOutputs` 的节点充当端口输出快照阻断穿透；进入传播前执行三色 DFS 环路检测，遇环安全中断。
- **显式父容器归属与容器级 ACL（`src/core/graph/zonePermissions.ts`）**：
  - 在 `BlueprintNode` 上新增 `parentZoneId?: string` 显式父容器字段（由 Per-Room SQLite3 `node_extra_attrs` 自动无损持久化，零 `*_json` 列）。
  - 升级 `findAclZonesForNode` 优先识别显式 `parentZoneId`，即使节点或分区坐标被拖动偏移，ACL 策略仍强制生效，从结构上根治“拖动分区绕过 ACL”的漏洞，同时保留对老蓝图几何包含判定的向后兼容；补充 `getZoneChildNodeIds` 与 `canMutateZoneAnnotation`。
- **服务端定序命令入口与智能体幽灵预览（`src/core/runtime/ghostDiff.ts` + `server/routes/agentRoutes.ts` + `src/components/CanvasGhostDiffOverlay.tsx`）**：
  - 新增纯核结构化差异引擎 `computeBlueprintGhostDiff`，在 `dryRun: true` 时返回 `ghostDiff`（包含新增/修改/删除节点、字段级变更清单、增删连线及待落盘 `pendingOps`）。
  - 挂载 `POST /api/commands` 与 `POST /api/rooms/:room/commands` 统一服务端定序命令入口，复用房间串行队列、`flushRoomSnapshot` 与 `expectedRevision` 乐观并发锁（冲突返回 HTTP 409）。
  - 在 `canvasStore` 中新增 `ghostDiff` 状态并新增 `CanvasGhostDiffOverlay` 悬浮审批组件，支持一键「接受落盘」或「拒绝清除」。
- **多视图投影层（`src/components/CanvasProjectionViews.tsx` + `src/store/canvasStore.ts` + `src/App.tsx`）**：
  - 在 `canvasStore` 新增 `workspaceView: 'canvas' | 'kanban' | 'table'` 单一真相源状态。
  - 新增 `CanvasProjectionViews`，零数据拷贝投影同一份 `effectiveNodes` 为「工作流审批看板」与「节点参数大纲表格」，支持在表格内一键切换即时/任务模式、端口输出冻结锁以及跳转定位画布检查器。

## Gate

- 新增 `tests/phase1ReactiveAndGhostDiff.test.ts`，覆盖反应式/任务传播边界、端口快照阻断、环路检测、显式 `parentZoneId` 防绕过 ACL、`computeBlueprintGhostDiff`、`canvasStore` 多视图/幽灵状态流转及 `/api/rooms/:room/commands` 干跑/落盘/409 冲突全链路。
- 保持 `src/App.tsx` 行数（499 行 ≤ 550 行上限）、`server/gate/index.ts` 行数上限、零循环依赖、零 Hub 节点与零 `*_json` 列架构锁全部通过。
