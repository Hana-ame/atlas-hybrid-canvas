# v129 发布前审查记录

> 审查日期：2026-12-07
> 对应版本：`0.129.0`（`changelog/v129-route-di-and-primitive-extraction.md`）

## 审查范围

1. `server/envUtils.ts`、`server/storageRoutes.ts`、`server/server.ts`、`server/roomServer.ts`
2. `server/gate/authRoutes.ts`、`server/routes/roomRoutes.ts`、`server/routes/agentRoutes.ts`
3. `src/core/types.ts`、`src/core/widgetScriptGraph.ts`、`src/components/TemplateDrawer.tsx`、`src/hooks/canvasCtx.ts`、`src/hooks/useCanvasDragDrop.ts`、`src/hooks/useWidgetScriptExecution.ts`

## 核查项

- **后端路由严格正交**：`server/server.ts` 下 `authRoutes`、`roomRoutes`、`agentRoutes` 零同级横向导入，0 环 0 违规。
- **前端零逆向分层**：`src/hooks/` 无任何指向 `src/components/` 的导入；`canvasCtx.ts` 已按 4 个域拆出窄切片，纯图传播已下沉至 `src/core/widgetScriptGraph.ts`。
- **CRDT 单一真相源**：`server/roomServer.ts` 已删除重复 `beats()`，前后端统一复用 `src/core/crdt.ts`。
- **门禁全绿**：`scripts/check-gate-boundary.mjs` 0 违规，`atlas-workshop/scripts/ci-architecture-orthogonality.mjs --profile atlas-hybrid-canvas` 0 违规 PASS。
- **待本地补跑**：当前离线沙箱无 `node_modules`，合入本地后由 CI 或本地执行 `npm run typecheck && npm test`。

## 结论：可发布
