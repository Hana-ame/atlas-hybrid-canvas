# v142 — 画布流光动画根治：虚线不再默认 animated（仅选中/悬停/待签收流动）+ 全局 8fps 节流

> 发布日期：2026-12-16
> 对应版本：`0.142.0`

## Core

- **修复 `/team/design` 示例页打开后 CPU / GPU 长期占用不降的问题**（空闲状态下实测真实 Edge 的
  GPU 进程与渲染进程长期停在 20%~30% CPU；软件光栅化环境下 GPU 进程一度冲到约 900% 并触发崩溃重启，
  命令行出现 `--gpu-recent-crash-count=1`）：
  - 根因：React Flow 自带样式 `.react-flow__edge.animated path { stroke-dasharray: 5; animation: dashdraw 0.5s linear infinite }`
    作用在每条 `animated: true` 的边上，而 `src/core/graph/rfEdgeBuilder.ts` 默认把 `dashed` 边（及运行时 `dashed`）
    映射成 `animated`；种子蓝图里「跨 Chunk 联动」虚线边、4 条 FSM 虚线边与 `edge-eg-fetch-pi` 都命中，
    `ControllableEdge` 的 `.atlas-wire-flowing` 原来也是 `0.7s linear infinite`。只要有一条这样的边
    在可视区，SVG 路径就以约 60fps 无限重绘，页面永不空闲。
  - **根治一（语义）：去掉虚线 → animated 的默认映射**。
    - `src/core/graph/rfEdgeBuilder.ts`：`effectiveAnimated = e.animated === true || hasFlag`。线型（`dashed` /
      `strokeStyle`）与运行时 `dashed` 只决定虚线外观，不再隐式开启流动；显式 `animated: true`（用户在
      连线设置里手动勾选「流动动画」或脚本显式设置）与待签收令牌 `rt.flag` 仍会流动；v141 的悬停高亮
      `hoverHighlight` 仍会让相连边亮起流动（属于「选中/悬停/待签收时才流动」）。
    - `src/components/EdgeInspectorPanel.tsx`：`currentAnimated = edge.animated === true`（不再从 `dashed`
      推导）；切换线型时不再顺带写入 `animated` 字段（虚线只是线型）。
    - `src/core/templates/seed/seedEdges.ts`：移除 `edge-eg-fetch-pi` 的 `animated: true`，示例页默认不存在常驻流动边；
      各虚线边仍保留 `dashed: true`（静态虚线）。
    - 结果：默认只在这些时刻流动 —— 选中 / 悬停 / 拖拽控制点 / 编辑标签时的 `.atlas-wire-flowing` 流光层，
      节点悬停高亮的相连边，以及有待签收令牌（`edge.flag === true`）的边；其余连线全部静态。
  - **根治二（兜底）：把原生无限 CSS 动画换成单一 8fps 全局时钟**（即便显式开流动 / 悬停高亮 / 待签收，也不
    再让浏览器 60fps 无限重绘）：
    - 新增 `src/core/graph/flowThrottle.ts`，维护唯一一个全局 `setInterval` 时钟（`FLOW_THROTTLE_FPS = 8`，
      125ms 一拍、每拍偏移 3px ≈ 24px/s，与原先 20~34px/s 的流速相当），统一把 `--atlas-flow-offset` 写到
      承载流光路径的最近 `<svg>` 宿主上（不是 documentElement：自定义属性会继承，写在根元素上每次变化都会
      让整页样式重算，写在这几棵 SVG 上只重算连线子树）。没有流光元素（`.react-flow__edge.animated path` /
      `.react-flow__connection .animated` / `.atlas-wire-flowing` 均不存在）时不写变量 → 零重绘、零开销；
      标签页隐藏时跳过写入；系统开启 `prefers-reduced-motion: reduce` 时不安装时钟，虚线保持静止。
    - `src/index.css`：把上述三组选择器的 `animation` 以 `!important` 置为 `none`（覆盖 React Flow 的
      `dashdraw` 无限动画），`stroke-dashoffset` 改读 `var(--atlas-flow-offset, 0px)`；删除不再使用的
      `@keyframes atlasWireFlow`；`prefers-reduced-motion: reduce` 下显式覆盖为静态 `0px`。
    - `src/main.tsx`：入口调用 `installFlowThrottle()`（幂等；SSR / 非浏览器环境为空操作）。
- **回归用例**：
  - `tests/edgeFlowPolicy.test.ts`（5 条）：`dashed` / `strokeStyle: dashed|dotted|solid` 默认 `animated === false`
    且虚线样式不变；运行时 `dashed` 单独不流动、`flag` 才流动、`flag: false` 停止；仅显式 `animated: true` 或
    悬停高亮才开启，待签收 `flag` 不受 `animated: false` 抑制；种子蓝图零条常驻 `animated` 边且保留静态虚线；
    edge-channel 速查脚本仍以 `flag = true` + `dashed = true` 成对触发待签收流动。
  - `tests/flowThrottle.test.ts`（5 条）：偏移步进 / 回绕周期（2640 = 5、6、10、11、12 的公倍数）与非法输入
    归零；8fps 上限与定时间隔；`index.css` 必须覆盖三组选择器、引用节流变量、不得残留无限动画 /
    `@keyframes atlasWireFlow`；`installFlowThrottle` 的 SSR 安全、幂等、无流光元素不写入、有元素按拍推进到
    SVG 宿主、`dispose()` 清除时钟；`main.tsx` 必须接线。
  - `tests/uiComponents.test.ts`：新增「仅 `dashed: true`、无 `animated` 字段」时连线设置里「流动动画」复选框
    未勾选的断言（与原有显式 `strokeStyle` 用例并列）。
- **版本号**：`package.json`、`package-lock.json`（顶层与 `packages[""]`）、`server/mcpServer.ts` 的
  `serverInfo.version` 统一 `0.142.0`。

## Gate

- 无（纯前端渲染性能改动，不触碰鉴权、限流、CSP、沙箱、输入校验与安全边界）。

## 已知遗留 / 未生效项

- 本机 Docker 环境里的 `atlas-canvas` 容器由 `atlas-workshop` 的 Dockerfile 在构建时从 GitHub `main`
  重新克隆 `atlas-hybrid-canvas` 后打包，本次改动需推送到 `Hana-ame/atlas-hybrid-canvas` 的 `main` 并重新
  `docker compose build atlas-canvas` 才会生效（未推送前线上仍是旧产物）。
- 仅对「流光」类无限动画（React Flow `animated` 边、连接线、待签收令牌流光层）做全局节流；`animate-spin` /
  `animate-pulse` 等只在加载、待签收等短暂状态出现的局部动画未纳入节流。
- 节流后流动线为 8fps 步进（每拍 3px），观感较原 60fps 连续滚动略「跳」，是为压低重绘频率的有意取舍。
- 运行时脚本只设 `edge.dashed = true` 而不同时设 `edge.flag = true` 时，现在只显示静态虚线、不再流动
  （内置速查脚本与种子 FSM 脚本均为 `dashed` 与 `flag` 成对设置，故不受影响）。

## 验证

- 本地按项目约定未执行 `npm run build` / `tsc`（交由 CI）；用 `tsx --test` 运行全量单测 336 条：334 条通过，
  2 条失败（`tests/authKeyExchange.test.ts` 的 `/auth` 静态页 404、`tests/roomPermissions.test.ts` 的 Cookie 用例）
  在 `git stash` 清空本次改动后的 `origin/main` 基线（3e8c7b2）上同样失败，属本机 Windows 检出既有环境问题，
  与本次改动无关；`node scripts/check-changelog.mjs`、`node scripts/check-gate-boundary.mjs` 通过。
- 运行时验证（隔离 headless Edge 打开真实 `/team/design` 页面，注入等效的「关原生动画 + 8fps 全局时钟」）：
  `document.getAnimations()` 由 2 → 0，`--atlas-flow-offset` 随拍推进（600ms 内 -27px → -48px），
  计算样式的 `stroke-dashoffset` 随之变化；页面无 rAF / 定时器自循环（主线程计数为 0）。