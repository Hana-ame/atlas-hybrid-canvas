# v133 发布前审查记录

> 审查日期：2026-12-09
> 对应版本：`0.133.0`（`changelog/v133-floating-toolbar-render-restore.md`）

## 审查范围

1. `src/components/CanvasTopBar.tsx`（新增 `<ConnectedFloatingToolbar>` 渲染 + Fragment 包裹）
2. `src/components/CanvasChrome.tsx`、`src/components/CanvasFloatingToolbar.tsx`（未改，作为契约核对基准）
3. `src/components/CanvasWorkspaceContext.tsx`（未改，核对 12 个 props 签名）
4. `tests/canvasWorkspaceContext.test.ts`（新增 3 条回归断言）
5. `package.json` / `package-lock.json`（版本对齐 `0.133.0`）

## 核查项

- **回归根因确认**：`git show 9adef7f:src/App.tsx` 第 1232 行存在 `<ConnectedFloatingToolbar ... />`；
  v132 的组件拆分把它迁进 `CanvasTopBar` 时只搬 props 未搬 JSX，`import` 悬空。
  与 `changelog/v132-canvas-workspace-context-provider.md` 中「将 `ConnectedFloatingToolbar`
  迁入 `CanvasTopBar`」的描述比对，属迁移漏做，非有意下线。
- **DOM 层级正确性**：工具条定位依赖最近的 positioned 祖先。改为 Fragment 后与顶栏并列，
  最近的定位祖先是 `src/App.tsx` 的 `relative h-full w-full overflow-hidden`，与 v130 一致；
  若嵌进顶栏容器（`absolute top-3 left-3 right-3`），`bottom-4` 会被解析为顶栏底边，位置错误。
- **props 完备性**：`CanvasWorkspaceContext` 已提供 `lod`、`showMinimap`、`annotationEditMode`、
  `showDiagnostics`、`isDark` 与 7 个 `on*` 回调，`zoom` 由 `ConnectedFloatingToolbar` 内部
  `useStore` 注入，无需新增状态或回调，`src/App.tsx` 零改动。
- **未触碰范围**：`server/` 无改动；`/api/pdf/*` 退役状态、CRDT 房间协议、蓝图 `schemaVersion`
  与远端格式均不变。
- **编译与全量单测全绿**：`tsc --noEmit` 0 报错；`npm test` 282/282 PASS
  （含新增 3 条断言后的 `tests/canvasWorkspaceContext.test.ts` 4/4）。

## 结论：可发布

## 补充测试与 CI 复核

- `npm run typecheck`（`tsc --noEmit`）：0 errors。
- `npm test`：282/282 全量通过（`tests/canvasWorkspaceContext.test.ts` 4/4，
  新增断言覆盖主题按钮、工程诊断入口、适配视图按钮三处 DOM 存在性）。
- `scripts/security-mutations.mjs`：6 个 CSP 变异体全部 killed（`survived: 0`）。
- 跨仓联动：本轮同步修复 `atlas-workshop` 的 `tests/ui/canvas.spec.ts` 依赖——
  该 spec 通过 `button[title*="主题"]` 与 `button[title*="工程诊断"]` 定位，并靠后者
  展开「工程诊断与工具」浮层去点「导出 JSON」/「导入 JSON」。本修复恢复这三条
  Playwright 用例的前置条件，workshop 侧 spec 无需改动选择器。
- 残余风险：本次未补「工具条视觉位置」的截图基线断言，只锁 DOM 存在性与语义 title。
  若后续再动布局类名，需靠 Playwright 的可操作性断言（`toBeVisible` + `click`）兜底。
