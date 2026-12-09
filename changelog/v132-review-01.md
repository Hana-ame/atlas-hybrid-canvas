# v132 发布前审查记录

> 审查日期：2026-12-08
> 对应版本：`0.132.0`（`changelog/v132-canvas-workspace-context-provider.md`）

## 审查范围

1. `src/components/CanvasWorkspaceContext.tsx`
2. `src/components/CanvasTopBar.tsx`、`src/components/CanvasSideDrawers.tsx`、`src/components/CanvasModalsOverlay.tsx`
3. `src/App.tsx`

## 核查项

- **单向分层零破防**：仅 `src/components/*` 消费 Context，`src/core/*` 与 `src/hooks/*` 零感知，正交门禁 0 环 / 0 违规 / 0 告警。
- **编译与全量单测全绿**：`npm run typecheck` 0 报错、`npm run build`（Vite）与 `npm test` 全部通过。

## 结论：可发布

## 补充测试与 CI 复核
- 新增 `tests/canvasWorkspaceContext.test.ts`（Provider 越界异常、`<ReactFlowProvider>` + `<CanvasWorkspaceProvider>` 零 props 壳层 SSR 渲染、叶子原语零内部依赖、高频画布态隔离与 `src/App.tsx <= 1200` 行锁）。
- `.github/workflows/ci.yml` 增加独立门禁步骤 `Context provider & shell architecture locks`。
- 实测全量通过：`tsc --noEmit` 0 errors、Vite 1,791 modules、`npm test` 276/276 PASS、`security-mutations.mjs` 6/6 CSP 变异体 killed、五仓正交门禁 126 modules 0 errors。

### 追加复核（边界 Schema 解析 + 语义 Branded Types）
- `npm run typecheck` (`tsc --noEmit`)：0 errors（编译期即暴露并修正了 `EdgePathType` 枚举对齐与 `roomPathToFileKey` 原始字符串入参）。
- `npm test`：280/280 全量通过（含新增 `tests/boundarySchemas.test.ts` 6/6 与更新后的 `tests/serverIntegration.test.ts` `/api/pdf/*` 404 断言）。
- `ci-architecture-orthogonality.mjs`：`atlas-hybrid-canvas` 126 模块 `cycles=0, errors=0` PASS。
