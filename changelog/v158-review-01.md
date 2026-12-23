# v158 代码与架构评审记录

- [Core] 检查 `src/core/graph/reactiveGraph.ts` 与 `src/core/runtime/ghostDiff.ts`：均为纯 TypeScript 核模块，零 React/DOM/Node 依赖，边界清晰，环路检测与 `task` 节点脏标记逻辑无副作用。
- [Core] 检查 `src/core/graph/zonePermissions.ts`：显式 `parentZoneId` 优先级高于几何坐标判定，且 `server/roomServer.ts` 既有的 `evaluateZoneAccess` 调用自动受益；同时保留旧蓝图几何兜底，无破坏性迁移风险。
- [Core] 检查 `server/routes/agentRoutes.ts`：新增 `/api/commands` 与 `/api/rooms/:room/commands` 复用统一房间串行锁与 `expectedRevision` 409 冲突检测，避免引入多套状态写入通路。
- [Core] 检查 `src/components/CanvasProjectionViews.tsx`、`src/components/CanvasGhostDiffOverlay.tsx` 与 `src/App.tsx`：视图与幽灵状态统一托管于 `canvasStore` 单一真相源，`App.tsx` 维持 499 行（< 550 行上限），未引入新 Hub 或双向依赖。
- [Gate] 需通过 `check-changelog`、`check-gate-boundary`、`check-architecture-locks`、`typecheck`、前后端及 MCP 构建与全量单元测试（含新增 `tests/phase1ReactiveAndGhostDiff.test.ts`）。

结论：通过，允许发布 0.158.0。
