# v145 审查记录 03 — 阶段 2 去壳收口与 8 项解耦硬约束终验

> 审查日期：2026-12-21
> 审查范围：阶段 2 去壳迁移、单目录合并、遗留按钮分支收口、旧回调清零与开放类型收尾

## 审查对象与改动摘要
- **新增 / 迁移**：
  - `src/canvas/blocks/blockContext.tsx`：替代原 `src/canvas/blocks/registry/shared.tsx`，删除死常量 `IMMERSIVE_BLOCK_TYPES` 与 3 个遗留可选回调，放开 `BlockRenderer<T extends AnyContentBlock = AnyContentBlock>`，`resolveNodeActions(ctx)` 自动兜底读取 `getActiveCanvasNodeActions()`。
  - `src/plugins/controls/{basicControls,interactiveControls,mediaControls,integrationControls}.tsx`：将全部 15 个内置控件实现迁入 Cordis 插件域，删除整个 `src/canvas/blocks/registry/` 目录。
- **修改**：
  - `src/core/runtime/canvasNodeActions.ts`：新增无环活跃动作栈 `pushActiveCanvasNodeActions` / `getActiveCanvasNodeActions`。
  - `src/core/types.ts`：`ContentFlowItem` 放开为 `AnyContentBlock | AnyContentBlock[]`，`button` 块补充可选 `icon?: 'play' | 'globe'`。
  - `src/plugins/cordisBootstrap.ts`：`bindCordisNodeActions` 同步写入活跃动作栈，切出时 LIFO 弹出。
  - `src/plugins/cordisControls.ts` & `src/plugins/builtinPlugins.ts`：共用 `src/plugins/controls/*` 真身，统一 `pdf` 命名（消除历史 `pdf_viewer` 割裂），并为 `builtin:pdf-viewer` 透传 `immersive: true`。
  - `src/canvas/contentBlockRegistry.tsx` & `src/canvas/contentBlockStore.ts`：移除 `IMMERSIVE_BLOCK_TYPES` 导出，全面采用 `AnyContentBlock`。
  - `src/canvas/WidgetNode.tsx`：删除重复 `VARIANT_CLASSES` 与 3 个遗留可选回调，将传统 `entity.buttons[]` 收口走 Cordis `button` 控件渲染。
  - `tests/{uiComponents,cordisPluginInstall,cordisControls}.test.ts`：迁移到 `NOOP_CANVAS_NODE_ACTIONS`，对齐 `pdf` 命名，消除 `as never`，新增 `resolveNodeActions` 兜底断言。

## 审查结论
结论：通过（阶段 2 全部 5 项缺口已清零，8 项解耦硬约束与 `v139`–`v144` changelog 基线完全一致）。

- `[Core]` **去壳与单目录收口完成**：`src/canvas/blocks/registry/` 已删除，15 个控件实现全部归属 `src/plugins/controls/*`，`builtinPlugins.ts` 与 `cordisControls.ts` 共用同一套控件真身与 `pdf` 命名。
- `[Core]` **渲染零旁路与动作通道彻底收口**：`WidgetNode.tsx` 遗留 `entity.buttons[]` 已收口走 Cordis `button` 控件；3 个过渡可选回调与重复 `VARIANT_CLASSES` 已彻底删除；`resolveNodeActions` 自动兜底 `getActiveCanvasNodeActions()` 且无 `plugins ↔ canvas` 循环依赖。
- `[Core]` **类型开放性闭环**：`BlockRenderer` 与 `ContentFlowItem` / `agentOps` `blocks` 均已放开到 `AnyContentBlock`，`cordisControls.test.ts` 中自定义块不再需要 `as never`。
- `[Gate]` **安全边界与零 React 约束保持**：`dist-server/server.mjs` 与 `dist-server/mcp-server.mjs` 维持 100% 零 React 污染；`v139`（无 `elyfn_runner`、Zone ACL）、`v140`（`dataLocked`）、`v143`（全信任自定义 JS + URL 校验）、`v144`（清零退役占位）全部遵守。

## 验证
- `npm run typecheck`：`tsc --noEmit` 0 error
- 核心测试（`cordisControls` / `cordisPluginInstall` / `agentOps` / `uiComponents` / `mcpServer`）：31/31 PASS
- `npm run build:server`（374.6kb）& `npm run build:mcp`（113.3kb）：PASS
- `VITE_BACKEND_WS_URL=/ws npm run build`：PASS（1823 modules，0 warning，7 个重型业务块保持独立懒加载 chunk）
