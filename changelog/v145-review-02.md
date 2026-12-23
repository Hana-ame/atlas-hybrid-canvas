# v145 代码审查 — 02（阶段 1 核心解耦自审）

> 审查日期：2026-12-21
> 审查范围：阶段 1 核心解耦（`controlContractRegistry.ts`、`canvasNodeActions.ts`、`agentOps.ts`、`useWidgetLiveInteractions.ts`、`useWidgetScriptExecution.ts`、`App.tsx`、`useCanvasRfNodesSync.ts`、`WidgetNode.tsx`、`shared.tsx` 及 4 个控件渲染组）
> 结论：**可发布**（无阻断项；成功消除 43 处控件专用回调透传与 `agentOps.ts` 硬编码校验/Schema，服务端产物保持 0 React 依赖）

## 改动范围核对
- **新增纯 TS 契约层（零 React / 零 DOM，前后端同构）**：
  - `src/core/runtime/controlContractRegistry.ts`：统一管理控件 `validate` 与 Schema 元数据（栈式 LIFO 注册/注销），内置 15 种控件的默认纯 TS 校验契约。
  - `src/core/runtime/canvasNodeActions.ts`：将 9 个控件专用回调收口为 4 个通用原语（`setVarsLive` / `commitVars` / `triggerClick` / `submitInput`）。
- **核心解耦改动**：
  - `src/core/runtime/agentOps.ts`：删除 60 行硬编码 `validateLeafBlockSafety` `switch (b.type)`，改为委托 `validateControlBlocks(blocks)`；Schema 块类型描述改为由 `listRegisteredControlContractTypes()` 动态生成。
  - `src/plugins/cordisControls.ts` & `src/plugins/cordisBootstrap.ts`：`defineCordisControlPlugin` 支持声明 `validate` 并随 `ctx.effect` 自动注册/注销到 `controlContractRegistry`；根容器新增 `canvas.nodeActions` 服务与 `bindCordisNodeActions` / `getCordisNodeActions`。
  - `useWidgetLiveInteractions.ts` → `useWidgetScriptExecution.ts` → `App.tsx` → `useCanvasRfNodesSync.ts` → `WidgetNode.tsx` → `blocks/registry/*`：彻底删除 `onSliderChange` / `onSliderCommit` / `onPad2DChange` / `onPad2DCommit` / `onImageButtonTrigger` / `onBatchUpdateVars` / `handleSliderChange` / `handlePad2DChange` / `handleImageButtonTrigger` / `handleBatchUpdateRuntimeVars` 全部 5 层透传，统一走 `nodeActions`。

## 自审发现
### 已确认正确
- `[Core]` **5 层回调透传清零**：全仓 `grep` 扫描 10 个旧控件专用回调名，源码中 0 处代码残留（仅保留 `canvasNodeActions.ts` 注释说明）。
- `[Core]` **服务端零 React 污染**：`controlContractRegistry.ts` 纯 TS 实现，检查 `dist-server/server.mjs`（371KB）与 `dist-server/mcp-server.mjs`（106KB）确认 0 `react` / `react-dom` 引用。
- `[Core]` **自定义 Cordis 控件端到端闭环**：`tests/cordisControls.test.ts` 已实测房间级自定义控件声明 `validate` 后，自动进入 `getAgentToolSchema()` 并在 `applyAgentOperations()` 拦截非法参数，切房后 LIFO 自动从校验器与 Schema 中移除。
- `[Gate]` **安全校验无退化**：内置 8 类带 URL/路径校验的控件（`image` / `video` / `pdf` / `api_poller` / `image_button` / `git_gateway` / `pi_agent` / `plugin`）完整迁移至 `controlContractRegistry.ts`，既有安全单测全过；`scripts/check-gate-boundary.mjs` 0 违规。

### 非阻断遗留（留给阶段 2 处理）
- `[Core]` **`src/canvas/blocks/registry/*` 仍作为渲染实现层存在**：本阶段只做了接口解耦（回调与校验/Schema 归位），15 个控件尚未拆分为独立自包含的 `src/plugins/controls/*` 文件，且 `builtinPlugins.ts` 仍有 4 项历史目录项与 `cordisControls.ts` 并存。（处理计划：**阶段 2 收口**。）
- `[Core]` **`WidgetNode.tsx` 传统 `entity.buttons[]` 分支未并入 Cordis `button`**：保留以兼容旧无 `contents` 卡片与 `uiComponents.test.ts`。（处理计划：**阶段 2 评估收口**。）
- `[Core]` **`ContentBlockRenderContext` 保留了 3 个可选旧回调（`onRunScriptClick?` / `onScriptInputChange?` / `onScriptInputSubmit?`）**：仅用于兼容 `tests/uiComponents.test.ts` 等孤立单测，画布运行时已 100% 走 `actions`。（处理计划：**阶段 2 同步更新单测后移除**。）

### 阻断问题
- 无

## 验证记录
- `npm run changelog:check`：PASS（`0.145.0` → `v145`，含 `v145-review-01.md` & `v145-review-02.md`）
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `npm run typecheck`：`tsc --noEmit` 0 error
- `npm run build:server && npm run build:mcp`：PASS（0 React 引用）
- `VITE_BACKEND_WS_URL=/ws npm run build`：PASS（1820+ modules，0 warning）
- `npm test`：全量回归通过
