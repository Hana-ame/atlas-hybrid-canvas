# v148 代码审查 — 01

> 审查日期：2026-12-22
> 审查范围：相对 v147 的全部改动（覆盖上轮复审遗留项与本轮出入度/正交审查发现）
> 结论：**可发布**（0 阻断项，所有上轮复审阻塞项与本轮正交隐患已闭环修复并通过全量门禁与单测）

## 改动范围核对

- `[Gate]` `server/gate/index.ts`：新增 `requireRoomWriteAuth`，补齐 `requireSessionOrAgentKey` 限流与 `requireRoomReadAuth` 的 Agent Key 放行。
- `[Gate]` `server/routes/cardWorkflowRoutes.ts`、`server/server.ts`：4 条工作流路由统一接入房间级读写门禁。
- `[Gate]` / `[Core]` `server/net/pinnedOutbound.ts`、`server/workflow/builtinExecutors.ts`：`executePiAgent` 协议白名单、3xx 拦截与 `allowPrivateNetwork`（仍封锁云元数据/链路本地地址）。
- `[Core]` `src/core/runtime/scriptSandboxTypes.ts`、`src/core/scriptSandbox.ts`、`src/core/runtime/scriptExecutors.ts`：拆出纯类型文件，消除全仓唯一类型环。
- `[Core]` `src/core/net/rpcClient.ts`：改引 `src/core/boundarySchemas.ts`，消除 `core -> server` 跨端引用。
- `[Core]` `src/components/CanvasMultiSelectBar.tsx`、`src/App.tsx`：抽离多选栏并清理 46 处死导入，`App.tsx` 1200 → 1109 行，出度 58 → 51。
- `[Core]` `scripts/check-architecture-locks.mjs`、`tests/v148GateAndOrthogonality.test.ts`：正交出入度门禁与 Gate 安全回归锁定。

## 审查发现

### 已确认正确

- `[Gate]` `cardWorkflowRoutes` 在 `ATLAS_PUBLIC_READ_ONLY=true` 下允许匿名只读查询、严格以 `403` 阻断访客 `trigger/approve/cancel`，且对多级房间路径按房间 ACL 隔离；`X-Agent-Api-Key` 与限流 `429 + Retry-After` 均经真实 HTTP 回路验证。
- `[Gate]` `pinnedOutboundRequest` 默认行为未放宽（`127.0.0.1` 仍被 `dns_blocked`）；仅运维环境变量 `ATLAS_PI_UPSTREAM` 传入 `allowPrivateNetwork: true`，且云元数据 `169.254.169.254` 仍被硬拦截；`executePiAgent` 拒绝非 `http/https` 协议及 `3xx` 重定向。
- `[Core]` 全仓 163 个模块达成 **0 运行时环、0 类型环、0 高耦合枢纽、0 跨端引用、0 运行时逆向分层**，`src/App.tsx` 降至 1109 行。

### 非阻断问题（逐条标注 `[Gate]` 或 `[Core]`）

- `[Core]` `.github/workflows/deploy-pages.yml` 尚未接入 `check-architecture-locks.mjs` 与 `node --check dist-server/*.mjs`（影响面：仅 Pages 发布工作流，主 CI `ci.yml` 已全覆盖；处理动作：**没改，记入已知遗留**——按 `AGENTS.md` 属受保护仓库维护版文件）。

### 阻断问题（逐条标注 `[Gate]` 或 `[Core]`）

- 无。

## 验证记录

- `node scripts/check-changelog.mjs`：通过（`0.148.0` → `v148`）。
- `node scripts/check-gate-boundary.mjs`：通过（`0 violations`）。
- `node scripts/check-architecture-locks.mjs`：通过（`163 modules, 0 violations, 0 runtime cycles, 0 total cycles, 0 hubs`）。
- `npm run typecheck`：通过（`tsc --noEmit` 0 error）。
- `npm test`：337 / 337 PASS（0 fail, 0 skipped）。
- `npm run build:server`（`dist-server/server.mjs`）& `npm run build:mcp`（`dist-server/mcp-server.mjs`）& `node --check`：通过。
- `VITE_BACKEND_WS_URL=/ws npm run build`：通过。
