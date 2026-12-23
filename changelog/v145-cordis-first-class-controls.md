# v145 — 扶正 Cordis 全量控件插件架构、阶段 1-2 彻底解耦去壳、MCP 能力补齐与工作台交互打磨

> 发布日期：2026-12-21

## Core（功能 / 运行时 / 路由 / 并发 / 缓存 / 文档）
- **Cordis 扶正为画布全部控件的唯一运行时**：
  - 新增 `src/canvas/contentBlockStore.ts`：纯动态、按层栈式（LIFO）管理且支持 `useSyncExternalStore` 订阅的画布控件注册表，支持同名控件房间级覆盖与切房无损恢复，并在栈帧元数据中记录 `immersive` 全铺布局属性。
  - 新增 `src/plugins/cordisControls.ts` 与 `src/plugins/controls/{basicControls,interactiveControls,mediaControls,integrationControls}.tsx`：将全部 15 种内置画布控件——基础（`text` / `button` / `input` / `textarea`）、交互（`slider` / `pad2d` / `image_button`）、媒体（`pdf` / `image` / `video`，均声明 `immersive: true`）、集成（`api_poller` / `pi_agent` / `git_gateway` / `plugin` / `mailbox`）——完整迁入 Cordis 插件域并移除旧 `src/canvas/blocks/registry/` 目录与死常量 `IMMERSIVE_BLOCK_TYPES`。
  - 新增 `src/plugins/cordisBootstrap.ts` 并在 `src/main.tsx` 显式调用 `ensureCordisRuntimeBootstrapped()`：启动时在全局 `canvasHost` 上安装 `cordisCanvasPlugin`、挂载全部 15 种内置控件并注册全量单控件/分组插件及统一的 `builtin:*` 别名目录（`builtinPlugins.ts` 对齐 `pdf` 命名并透传 `immersive: true`）。
  - 重构 `src/canvas/contentBlockRegistry.tsx`：移除绕过 Cordis 的静态旁路，100% 由 Cordis 动态注册表分发渲染。
  - 更新 `src/canvas/WidgetNode.tsx`：通过 `useSyncExternalStore` 订阅控件注册表变更，静态 `IMMERSIVE_BLOCK_TYPES` 替换为动态 `isImmersiveContentBlock`，传统 `entity.buttons[]` 收口走 Cordis `button` 控件，删除重复 `VARIANT_CLASSES` 与全部过渡旧回调。
- **阶段 1-2 彻底解耦（契约注册表 + 统一 NodeActions 服务 + 开放类型）**：
  - 新增 `src/core/runtime/controlContractRegistry.ts`（零 React 依赖，浏览器与 Node 端共用）：统一收口 15 种内置控件的默认安全校验器与 Schema 元数据，支持 `defineCordisControlPlugin({ validate })` 经 `ctx.effect` 按 LIFO 注册/卸载自定义控件校验器；`src/core/runtime/agentOps.ts` 移除 60 行硬编码 `switch (b.type)`，改为委托 `validateControlBlocks` 并动态拼装 `blocks` Schema 描述。
  - 新增 `src/core/runtime/canvasNodeActions.ts` 并在 `src/plugins/cordisBootstrap.ts` 注册 `canvas.nodeActions`（含无环活跃栈 `pushActiveCanvasNodeActions` / `getActiveCanvasNodeActions` 供 `src/canvas/blocks/blockContext.tsx` 自动兜底）：用 4 个统一动作（`setVarsLive` / `commitVars` / `triggerClick` / `submitInput`）取代跨 5 层文件的全部 9 个特化回调透传。
  - 更新 `src/core/types.ts` 与 `src/canvas/blocks/blockContext.tsx`：`ContentFlowItem` 与 `BlockRenderer` 全面放开至 `AnyContentBlock`，消除自定义控件及 `agentOps` 中的 `as never`。
- **单人工作台与 MCP 同步打磨**：
  - 完善 WS 自动重连与切房同步，分离底部工具栏「房间目录（`/room/rooms`）」与「协同状态/弹窗」入口。
  - `server/mcpServer.ts`：补齐 `atlas_list_rooms`、`atlas_get_history` 与 `initialize.instructions`，版本同步至 `0.145.0`。
  - 放大高频交互按钮尺寸：`PiAgentBlock.tsx`、`ApiPollerBlock.tsx`、`GitGatewayBlock.tsx`。

## Gate（鉴权 / 限流 / CSP / 沙箱 / 输入校验 / 安全边界）
- `src/plugins/cordisBootstrap.ts`：在注入 `canvas.registerContentBlock` 边界处校验 `typeof renderer === 'function'`，拒绝非函数渲染器注册。
- `src/App.tsx`：房间级 Cordis 插件激活（`syncActiveRoomCordisAsync`）继续受 `canRunPlugins: activeCaps.canRunScripts` 只读访客门控，根级只读/展示控件不受影响。
- `src/core/runtime/controlContractRegistry.ts` & `src/core/runtime/agentOps.ts`：内置媒体/集成块 URL 校验下沉至契约注册表，自定义 Cordis 控件可声明专属校验器并在房间卸载时自动回收；`dist-server/server.mjs` 与 `dist-server/mcp-server.mjs` 保持 100% 零 React 污染。

## 已知遗留 / 未生效项
- `[Core]` `canvasStore.activePluginNames` 按 `tests/canvasStore.test.ts` 契约仅反映房间级激活插件（切房归零），根级 15 个内置控件插件需通过 `listMountedCordisControlPlugins()` 查询。
- `[Core]` 沙箱容器内 Chromium 策略禁止访问 `127.0.0.1`/`localhost`，本轮未做容器内无头浏览器截图走查，UI 样式与按钮尺寸已通过单元测试与生产构建核验，需在本地真实浏览器实机点验。

## 验证
- `npm run changelog:check`：PASS（版本 `0.145.0` → `v145`）
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `npm run typecheck`：`tsc --noEmit` 0 error
- `npm run build:server`（374.6kb）& `npm run build:mcp`（113.3kb）：PASS（零 React 依赖）
- `VITE_BACKEND_WS_URL=/ws npm run build`：PASS（1823 modules，0 warning，7 个重型业务块保持独立懒加载 chunk）
- 核心单元测试（`cordisControls` / `cordisPluginInstall` / `agentOps` / `uiComponents` / `mcpServer`）：31/31 PASS
