# v133 — 修复 v132 重构遗漏：浮动工具条未被渲染导致 7 个按钮整体消失

> 发布日期：2026-12-09
> 对应版本：`0.133.0`

## 修复（Fixed）

- **`CanvasTopBar` 补回 `<ConnectedFloatingToolbar>` 渲染语句**。

  v0.132.0 把顶栏从 `src/App.tsx` 抽进 `src/components/CanvasTopBar.tsx` 时，
  只搬了 12 个 props 的**解构**，没有搬**渲染 JSX**——`ConnectedFloatingToolbar`
  被 `import` 进来却从未挂载。结果是画布上整条底部浮动胶囊工具条凭空消失：

  | 按钮 | title / 语义 | v0.132.0 状态 |
  |---|---|---|
  | 缩小 / 放大 | `缩小` / `放大` | DOM 中不存在 |
  | 适配视图 | `适配视图 (F / 0)` | DOM 中不存在 |
  | 小地图 | `切换小地图` | DOM 中不存在 |
  | 注释层 | `注释层：可拖动编辑（点击锁定）` | DOM 中不存在 |
  | 主题 | `切换深/浅色主题` | DOM 中不存在 |
  | 工程诊断 | `工程诊断 (${lod})` | DOM 中不存在 |

  连带影响：`导出 JSON` / `导入 JSON` 挂在「工程诊断」浮层内，入口按钮消失后
  这两个功能在 UI 上**完全不可达**（功能代码本身完好，只是进不去）。

  回归证据：`git show 9adef7f:src/App.tsx` 第 1232 行仍是
  `<ConnectedFloatingToolbar lod={...} ... />`；而 v132 的
  `changelog/v132-canvas-workspace-context-provider.md` 自己写着
  「将 `ConnectedFloatingToolbar` 迁入 `CanvasTopBar`」——迁移只做了一半。

- **`src/App.tsx` 无需改动**：`workspaceUi` / `workspaceActions` 早在 v132 就已
  提供 `lod`、`showMinimap`、`annotationEditMode`、`showDiagnostics`、`isDark`
  与 `onZoomIn` / `onZoomOut` / `onFitView` / `onToggleMinimap` /
  `onToggleAnnotationMode` / `onToggleDiagnostics` / `onToggleTheme`，全部签名对齐，
  补一行渲染即闭环。

- **`CanvasTopBar` 返回值改为 Fragment**：工具条自身是
  `absolute bottom-4 left-1/2 -translate-x-1/2`，必须相对 `App.tsx` 里那层
  `relative h-full w-full` 定位；塞进顶栏的 `absolute top-3 left-3 right-3`
  容器会把它压到顶栏底边，所以以兄弟节点形式与顶栏并列，保持 v130 的 DOM 位置。

## 测试（Tests）

- **`tests/canvasWorkspaceContext.test.ts` 新增 3 条回归断言**：零 props 壳层 SSR
  渲染出的 HTML 必须包含 `title="切换深/浅色主题"`、`工程诊断 (`、
  `title="适配视图 (F / 0)"`。原先这条测试只断言 `demo-room` 与 `ready`，对
  「壳层到底渲染了什么」完全不设防，所以 v132 掉了整条工具条也能全绿通过。

## 工程（Chore）

- **`package-lock.json` 版本漂移修正**：lock 顶层 `version` 自 v127 起一直停在
  `0.127.0`（v132 changelog 声称已同步，实际未落盘），本次随 `npm version
  0.133.0 --no-git-tag-version` 一并回到 `0.133.0`，`package.json` 与 lock 两处
  `"version"` 重新一致。

## 影响面

- 纯前端渲染层，无 API/协议/持久化变更，`server/` 零改动。
- 五仓接口契约、`/api/pdf/*` 退役状态、占位/远程蓝图格式均不变。
