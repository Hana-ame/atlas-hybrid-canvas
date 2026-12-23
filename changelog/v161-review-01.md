# v161 代码与架构评审记录

- [Core] 核验 `src/core/graph/subcanvasProjection.ts`、`src/hooks/canvas/useCanvasRfNodesSync.ts`、`src/core/graph/rfEdgeBuilder.ts` 与 `src/canvas/AnnotationNode.tsx`：单层子画布折叠按显式 `parentZoneId` 隐藏直属子节点与内部连线，跨层连线无损重定向至 `ann-node:<zoneId>` 并保留原始端点信息，展开零损恢复。
- [Core] 核验 `src/core/sync/offlineDraftReconciler.ts`、`src/hooks/room/useRoomCollaboration.ts` 与 `src/components/OfflineConflictModal.tsx`：断线重连精准识别 `deleted_on_server`、`permission_revoked`、`concurrent_edit` 三类冲突，支持用户人工确认采纳远端、覆盖提交或经 `/api/rooms/:room/clone` 另存副本房间。
- [Gate] 核验权限与架构锁：`apply_overwrite` 强制复核远端最新分区 Zone ACL `canWrite`，绝不绕过已收回权限；`App.tsx` 行数、Gate 边界与架构依赖图全部保持 0 违规、0 环、0 Hub、`dist-server` 0 React 依赖。

结论：通过，第三阶段（v161）两项务实降维能力（单层子画布折叠、离线草稿重连人工确认）及全量静态门禁与回归测试均已闭环。
