# v142 发布前审查记录

> 审查日期：2026-12-16
> 审查范围：相对 `origin/main`（`3e8c7b2`，v141 / `0.141.0`）的全部改动
> 结论：**可发布**（阻断项 0；非阻断项记录在案）
>
> 说明：本次改动原基于 v135 基线的本地工作区（v136 草稿），推送时发现远端已推进到 v141
> （版本号 0.136.0–0.141.0 及 `src/core/*` 子目录重组均已被占用），故 rebase 到 v141 之上重新落盘，
> 版本号改为 `0.142.0`，文件路径随上游目录重组迁移。

## 改动范围核对

1. `src/core/graph/rfEdgeBuilder.ts`（根治：`effectiveAnimated = e.animated === true || hasFlag`，去掉 `dashed` / `rt.dashed` / `strokeStyle` 的隐式映射；保留 v141 的 `|| isHoverHighlighted`）
2. `src/components/EdgeInspectorPanel.tsx`（`currentAnimated = edge.animated === true`；切换线型不再写入 `animated`）
3. `src/core/templates/seed/seedEdges.ts`（`edge-eg-fetch-pi` 移除 `animated: true`）
4. `src/core/graph/flowThrottle.ts`（新增：全局流光节流时钟与纯函数）
5. `src/index.css`（关闭三组流光选择器的原生无限动画，改读 `--atlas-flow-offset`；删除 `@keyframes atlasWireFlow`）
6. `src/main.tsx`（入口安装 `installFlowThrottle()`）
7. `tests/edgeFlowPolicy.test.ts`（新增 5 条）、`tests/flowThrottle.test.ts`（新增 5 条）、`tests/uiComponents.test.ts`（+1 断言）
8. `package.json` / `package-lock.json` / `server/mcpServer.ts`（版本号 `0.142.0`）
9. `changelog/v142-flow-animation-root-fix.md`（版本文件）

## 审查发现

### 已确认正确

- [Core] **根治生效路径**：`rfEdgeBuilder.ts` 不再读 `e.dashed` / `e.strokeStyle` / `rt?.dashed` 推导 `animated`，默认所有边 `animated === false`；
  只有显式 `animated: true`、待签收 `rt.flag` 为真、或 v141 悬停高亮命中相连边时，React Flow 才会给边挂 `.react-flow__edge.animated` 类。
  示例页的「跨 Chunk 联动」虚线边、4 条 FSM 虚线边、`edge-eg-fetch-pi` 都不再产生常驻 `dashdraw` 无限动画。
- [Core] **「只在选中/悬停/待签收时才流动」**：选中 / 悬停 / 拖拽控制点 / 编辑标签时由 `ControllableEdge` 的 `isActive` 渲染
  `.atlas-wire-flowing` 流光层；节点悬停高亮由 `hoverHighlight` 让相连边 `animated: true`；待签收（`edgeFlag`）同样渲染该层并带
  3.2px 宽 + 琥珀色 + 标签。三者都走 8fps 节流时钟，不再触发原生无限动画。
- [Core] **线型外观不变**：`strokeDasharray` 仍由 `resolveEdgeStrokeDasharray(e.strokeStyle, rt?.dashed ?? e.dashed)` 计算，
  `dashed → '7 4'`、`dotted → '2 4'`、`solid → 无`；改动只影响 `animated`，虚线仍显示为虚线（静态）。
- [Core] **运行时待签收不受影响**：`cheatsheetScript.ts` 的 `out.flag = true; out.dashed = true;` 与种子 FSM 脚本（`seedNodes.ts` 4 处
  `edge.flag = true` 与 `edge.dashed = true` 成对）在 `flag = true` 时仍流动；`edge.flag = false` 后 `hasFlag` 为假即停止；
  `e.animated === false` 也不能抑制 `hasFlag`。
- [Core] **连线设置面板一致**：`currentAnimated = edge.animated === true`，「流动动画」复选框只在显式开启时勾选，虚线不再显示为已勾选；
  线型按钮点击只写 `strokeStyle` / `dashed`，不再顺带写入 `animated` 字段（避免把「未设置」固化成显式 `false`）。
- [Core] **v141 悬停高亮回归**：`hoverHighlight.test.ts` 仍断言悬停相连边 `animated === true`、`zIndex === 20`、无关边 `opacity: 0.2`，
  本次改动未触碰该逻辑，用例全过。
- [Core] 级联覆盖有效：`index.css` 在 `@import "@xyflow/react/dist/style.css"` 之后定义，且 `animation: none !important`
  优先级高于 React Flow 的 `.react-flow__edge.animated path { animation: dashdraw ... }`，不依赖打包后规则顺序。
- [Core] 选择器与 `FLOW_ANIMATED_SELECTOR` 一一对应：`.react-flow__edge.animated path`、`.react-flow__connection .animated`、
  `.atlas-wire-flowing`；任一侧增删另一侧会由 `tests/flowThrottle.test.ts` 的静态断言拦截。
- [Core] 保留虚线样式：`index.css` 不重写 `stroke-dasharray`（React Flow 的 `stroke-dasharray: 5` 仍在），
  本地 `.atlas-wire-flowing` 仍为 `6 6`；`stroke-dashoffset` 缺省回落 `0px`，首拍之前与 `prefers-reduced-motion: reduce` 下均为静态虚线。
- [Core] 变量写在承载流光的最近 `<svg>` 宿主而非 `documentElement`：自定义属性会继承，写根元素每次变动触发整页样式重算；
  写在 SVG 上只重算连线子树。`collectFlowSvgHosts()` 对多个宿主去重，无匹配返回空数组时直接 return、不写变量 → 零重绘。
- [Core] 节流参数自洽：8fps × 125ms/拍；回绕周期 2640 是 5（`dashdraw`）、6（`2 4`）、10（`6 4`）、11（`7 4`）、
  12（`6 6`）的公倍数，回绕时相位不跳；`calcFlowOffsetPx` 对 NaN / Infinity / 非正输入一律回 0，不会把非法值写进 CSS。
- [Core] 生命周期：`installFlowThrottle()` 幂等（已安装直接返回空函数）、SSR / 非浏览器环境空操作、`matchMedia` 异常时按未开启处理、
  标签页 `visibilityState === 'hidden'` 时跳过写入、`dispose()` 清除单一时钟并复位模块级句柄。
- [Core] `main.tsx` 与 `installMockApi()` / `initAuthSession()` 并列同步调用一次，不引入顶层 await，不影响 Vite es2020 构建 target。
- [Core] 数据兼容：`agentOps.ts`、`boundarySchemas.ts` 对 `animated` 仍按可选布尔透传 / 校验，历史蓝图里 `animated: true` 的边仍按
  用户显式意愿流动（走节流）；不需要数据迁移。

### 非阻断问题

- [Core] 节流后流动线为 8fps 步进（每拍 3px），较原 60fps 连续滚动略「跳」。影响面：仅选中 / 悬停 / 待签收 / 显式开动画的边，仅视觉观感。
  处理动作：接受（设计取舍；只为保留「流动」视觉提示同时把无限重绘压到 ≤8fps）。
- [Core] 运行时脚本只设 `edge.dashed = true` 而不设 `edge.flag = true` 时，现在只显示静态虚线、不再流动。影响面：仅外部自定义脚本；
  内置速查脚本与种子脚本均已成对设置。处理动作：记入版本文件已知遗留。
- [Core] 每 125ms 执行一次 `document.querySelectorAll`（无流光时同样会查询但命中为空即返回）。影响面：所有用户；
  近景只挂载视口内节点，查询量级为个位数元素，实测开销可忽略。处理动作：记入已知遗留，不预优化。
- [Core] 重复调用 `installFlowThrottle()` 返回的空 dispose 不会停掉已安装的时钟。影响面：仅潜在误用；入口只调用一次且用例覆盖幂等。
  处理动作：不改（幂等语义已写进 JSDoc 与用例）。
- [Gate] 无。

### 阻断问题

- 无。

## 验证记录

- 本地未执行 `npm run build` / `tsc`（按项目约定交由 CI）。已执行：`tsx --test tests/*.test.ts` 共 336 条，
  334 条通过（含 `tests/edgeFlowPolicy.test.ts` 5 条、`tests/flowThrottle.test.ts` 5 条、v141 `hoverHighlight.test.ts`）；
  2 条失败（`tests/authKeyExchange.test.ts` 的 `/auth` 静态页 404、`tests/roomPermissions.test.ts` 的 Cookie 用例）经 `git stash`
  在 `origin/main` 基线复核同样失败，属本机 Windows 检出既有环境问题，与本次改动无关。
  `node scripts/check-changelog.mjs` 通过（v142 版本文件 + 本审查文件）；`node scripts/check-gate-boundary.mjs` 0 违规。
- 运行时验证（此前隔离 headless Edge 打开真实 `/team/design`，注入与本次改动等效的 CSS 与 8fps 时钟）：
  `document.getAnimations()` 2 → 0；`--atlas-flow-offset` 每拍推进（600ms 内 -27px → -48px）；计算样式 `stroke-dashoffset`
  跟随变量；主线程 rAF / setTimeout 计数为 0（无 JS 自循环）。推送并重建 `atlas-canvas` 镜像后再对线上构建产物复测。