# v145 代码审查 — 01

> 审查日期：2026-12-21
> 审查范围：相对 `d2774c9`（`v0.144.0`）的全部改动（重点审查「扶正 Cordis、全量 15 种控件插件化」）
> 结论：**可发布**（无阻断项；二轮复查共揪出并修复 4 项非阻断漏网点，0 静态旁路、0 构建告警、全量单测与门禁检查全绿）

## 改动范围核对
- **新增文件（4 个）**：
  - `src/canvas/contentBlockStore.ts`（115 行）：纯动态 LIFO 栈式控件注册表 + `immersive` 元数据 + React 订阅通知。
  - `src/plugins/cordisControls.ts`（318 行）：全部 15 种画布控件的单插件、4 个分组插件、`controls:all` 及 `defineCordisControlPlugin` 工厂。
  - `src/plugins/cordisBootstrap.ts`（109 行）：全局 `canvasHost` 安装 `cordisCanvasPlugin`、挂载全量控件、注册房间目录。
  - `tests/cordisControls.test.ts`（148 行）：验证 15 种控件零静态旁路、动态 `immersive`、房间分层覆盖与切房 LIFO 自动还原。
- **核心修改文件**：
  - `src/canvas/contentBlockRegistry.tsx`：移除静态 `CONTENT_BLOCK_REGISTRY` 旁路，改为纯 Cordis 出口。
  - `src/main.tsx`：应用入口显式调用 `ensureCordisRuntimeBootstrapped()`。
  - `src/canvas/WidgetNode.tsx`：接入 `useSyncExternalStore` 订阅控件变更，并用 `isImmersiveContentBlock` 取代硬编码 `IMMERSIVE_BLOCK_TYPES`。
  - `src/core/types.ts`：新增 `ContentCustomBlock` 与 `AnyContentBlock`。
  - `src/plugins/cordisPlugin.ts`：`registerContentBlock` 契约透传 `options?: { immersive?: boolean }`。
  - `src/plugins/builtinPlugins.ts`：修复异步加载器 `BlockRenderer` 签名并消除动静态混引告警。
  - 版本与配套：`package.json`、`package-lock.json`、`server/mcpServer.ts`、`tests/mcpServer.test.ts` 同步升至 `0.145.0`；前序按钮尺寸与 MCP/WS 调整已合入同一版本基线。

## 审查发现
### 已确认正确
- `[Core]` **零静态旁路已由单测锁死**：`tests/cordisControls.test.ts` 调用 `resetCordisRuntimeForTests()` 卸载 Cordis 后，`listRegisteredContentBlocks()` 精确归零（`[]`），`isImmersiveContentBlock('pdf')` 变为 `false`；重新引导后全部 15 种控件与沉浸式标记完整恢复。
- `[Core]` **房间级覆盖与 LIFO 恢复无泄漏**：栈式注册表保证房间插件覆盖 `button` 等内置控件后，切房触发 `ctx.effect` 仅弹出房间栈顶并自动还原根级 Cordis 默认渲染器，不会像旧版 `Map.delete` 那样把内置控件删空。
- `[Core]` **重型业务块懒加载分包未被破坏**：`cordisControls.ts` 仅引入轻量封装层，`PiAgentBlock`、`PdfViewerBlock`、`GitGatewayBlock`、`ApiPollerBlock`、`MailboxBlock`、`EsmPluginBlock`、`VideoNodeBlock` 仍各自独立拆分出异步 chunk。
- `[Gate]` **安全边界与访客隔离保持完整**：`agentOps.ts` 对自定义 Cordis 块放行且不削弱内置块 URL 校验；只读访客模式下 `canRunPlugins: false` 仍阻止房间级脚本/插件挂载；`scripts/check-gate-boundary.mjs` 0 违规。

### 非阻断问题（二轮复查发现与处理）
- `[Core]` **`WidgetNode.tsx` 遗漏静态 `IMMERSIVE_BLOCK_TYPES` 硬编码**：初版仅迁走了渲染器，未迁移全铺沉浸式判定，导致自定义 Cordis 控件无法声明全铺模式。（影响面：自定义沉浸式控件布局；处理动作：**改了**——扩展 `contentBlockStore.ts` / `cordisPlugin.ts` / `cordisControls.ts` 支持 `immersive` 元数据，并在 `WidgetNode.tsx` 改用 `isImmersiveContentBlock`。）
- `[Core]` **自定义 Cordis 块类型在 `renderContentBlock` 中需强转 `as never`**：`ContentLeafBlock` 为封闭联合。（影响面：TS 开发者体验；处理动作：**改了**——新增 `ContentCustomBlock` / `AnyContentBlock` 并放宽 `defineCordisControlPlugin` 泛型约束。）
- `[Core]` **`builtinPlugins.ts` 动态 `import()` 触发 Vite 动静态混引告警**：因 `cordisControls.ts` 已静态引用 `mediaBlocks.tsx` / `integrationBlocks.tsx`。（影响面：构建日志噪声；处理动作：**改了**——改回直接引用渲染器映射，生产构建恢复 0 警告。）
- `[Core]` **传统 `entity.buttons[]` 仍保留在 `WidgetNode.tsx`**：无 `vars.contents` 的旧卡片底部按钮未走 Cordis `button` 控件。（影响面：仅传统无 `contents` 卡片，不影响现有功能与测试；处理动作：**记入已知遗留**，待后续决定是否统一收口。）
- `[Core]` **`canvasStore.activePluginNames` 仅含房间插件**：切房按既有测试契约归零，不含根级 15 个控件插件。（影响面：无行为回归；处理动作：**记入已知遗留**，根级清单由 `listMountedCordisControlPlugins()` 提供。）

### 阻断问题
- 无

## 验证记录
- `npm run changelog:check`：PASS（`0.145.0` → `v145`）
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `npm run typecheck`：`tsc --noEmit` 0 error
- `VITE_BACKEND_WS_URL=/ws npm run build`：PASS（1820 modules，0 warning）
- `npm run build:server && npm run build:mcp`：PASS
- `npx tsx --test tests/cordisControls.test.ts tests/cordisPluginInstall.test.ts tests/uiComponents.test.ts tests/mcpServer.test.ts`：PASS
- `npm test`：全量回归通过（322/322）
