# v156 — Phase 4：模板/种子蓝图按需分包懒加载与 `server/gate/index.ts` 模块拆分

## Core

1. **首屏模板与种子蓝图按需分包（`src/core/templates/templateCatalog.ts`）**：
   - 新增极轻量入口 `src/core/templates/templateCatalog.ts`（仅导出 `createEmptyBlueprint()`、`BLANK_WIDGET_TEMPLATE` 及异步动态导入器 `loadBuiltinTemplatesAsync()`、`loadSeedBlueprintAsync()`、`loadSpawnStressChunksAsync()`）；
   - `App.tsx`、`useRoomLifecycle.ts`、`useWorkspaceBindings.ts`、`useCanvasBackendSave.ts`、`useCanvasNodeOps.ts` 全部解除对 `seedBlueprint.ts` 与 `builtinTemplates.ts` 的静态依赖，将近 2900 行重型模板与内联脚本拆出首屏主包，交由 Vite 自动生成独立按需异步 chunk；
   - `seedBlueprint.ts`、`builtinTemplates.ts`、`widgetTemplates.ts` 保持原导出完全兼容，确保服务端 `agentOps` / MCP 与存量单测零破坏。
2. **更新架构重构文档**：`docs/REFACTORING_PLAN.md` 记录 Phase 1–Phase 4 全阶段落地完成。

## Gate

1. **拆解 `server/gate/index.ts`（814 行 → 188 行）**：
   - 抽离 `server/gate/gateTypes.ts`（零运行时依赖叶节点类型契约）；
   - 抽离 `server/gate/rateLimiter.ts`（有界滑动窗口 IP 限流器 `createIpRateLimiter`）；
   - 抽离 `server/gate/wsAuthorizer.ts`（WS 升级 Origin/Cookie/子协议令牌与房间 ACL 鉴权器）；
   - 抽离 `server/gate/authMiddleware.ts`（HTTP 身份解析、房间读写 ACL 与代理/存储/回档中间件工厂）；
   - `server/gate/index.ts` 收敛为轻量装配入口，对外导出签名 100% 向后兼容。
2. **CI 静态红线升级**：`scripts/check-architecture-locks.mjs` 新增 Rule 9，机械锁定 `App.tsx` 禁静态导入重型模板/种子蓝图，以及 `server/gate/index.ts <= 250` 行。
