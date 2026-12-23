# v146 审查记录 01 — Card-Native 状态机改造与 Changelog Last-One-Wins 核验

> 审查日期：2026-12-21
> 审查范围：`v0.145.0` → `v0.146.0`（Card-Native 顶层 CRDT 状态机、Node 无头并发调度、Zone ACL、契约执行器接入）

## 审查对象与改动摘要
- **新增**：
  - `src/core/workflow/cardStateMachine.ts`：顶层 `card.workflow` CRDT 纯函数状态机（环路保护、指数退避、v140 `dataLocked` 语义）。
  - `src/core/workflow/browserCardRunner.ts`：静态离线 Mock 执行器（复用同构状态机与契约执行器，支持多级房间路径）。
  - `server/workflow/cardHeadlessRunner.ts`：Node 无头 CRDT 协作者（契约执行器分发、有界并发 4、退避定时器、Zone ACL `canRun` 校验、启动恢复）。
  - `server/routes/cardWorkflowRoutes.ts`：多级房间路径薄路由层（鉴权与身份解析由 `server/server.ts` 注入）。
  - `src/components/BackendModeBanner.tsx`：后端不可达降级提示横幅。
  - `tests/cardStateMachine.test.ts`：基于 `node:test` 的 5 组状态机与 Headless Peer 端到端用例。
- **修改**：
  - `src/core/runtime/controlContractRegistry.ts` & `src/plugins/cordisControls.ts`：扩展纯 TS `execute?: ControlBlockExecutor` 契约与 `getControlExecutor`。
  - `src/core/types.ts`：`BlueprintNode` 增加可选顶层 `workflow` 字段。
  - `server/roomServer.ts` & `server/server.ts`：新增 `getRoomSnapshot`、`applySystemNodePatch`、`onRoomMutation`、路由挂载与 `recoverOnStartup`。
  - `src/core/net/mockApi.ts` & `src/App.tsx`：接入 `/api/health` 探测、`handleMockCardWorkflowRequest` 与 `BackendModeBanner`。
  - `package.json`、`package-lock.json`、`server/mcpServer.ts`、`tests/mcpServer.test.ts`：版本号同步至 `0.146.0`。

## 审查结论
结论：通过（原 patch 识别出的 5 项工程硬伤与 3 项 changelog 基线冲突全部修复并通过自动化测试与门禁）。

- `[Core]` **CRDT 正交合并已验证**：`tests/cardStateMachine.test.ts` 实测并发修改 `defaultVars`（滑块/提示词）+ `title` 与 Node Runner 写入顶层 `workflow` 走 `mergeRecordFieldsLWW` 零互相覆盖。
- `[Core]` **环路、并发与退避闭环**：闭环与 `bidirectional: true` 双向边均被 `validateCardGraph` 拦截；`slowA`（50ms）与 `fastB`（5ms）并发执行实测 `fastB` 先完成；`RETRYING` 未到 `nextRetryAt` 前不被空转拉起。
- `[Core]` **遵守 `v139` / `v140` / `v143` / `v144` 基线**：零 `elyfn` 残留，默认执行器接入零 React 的 `controlContractRegistry`；`dataLocked` 仅拦上游被动传播、放行显式手动触发；测试框架对齐 `node:test`；路由支持多级房间路径。
- `[Gate]` **分区权限与边界零退化**：`cardHeadlessRunner` 实测非 admin 在 `run: false` 分区返回 `forbidden: true`（HTTP 403）、admin 放行；`scripts/check-gate-boundary.mjs` 0 违规；`dist-server/{server,mcp-server}.mjs` 0 React 污染。

## 验证
- `npm run changelog:check`：PASS（`0.146.0` → `v146`）
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `npm run typecheck`：`tsc --noEmit` 0 error
- `npm run build:server` & `npm run build:mcp`：PASS
- `VITE_BACKEND_WS_URL=/ws npm run build`：PASS（0 warning）
- 核心单元测试（`cardStateMachine` / `cordisControls` / `cordisPluginInstall` / `agentOps` / `uiComponents` / `mcpServer`）：PASS
