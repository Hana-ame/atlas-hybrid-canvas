# v148 — Card 工作流房间级 Gate ACL、pi_agent 出站加固与正交出入度 CI 锁

> 发布日期：2026-12-22

## Core（功能 / 运行时 / 路由 / 并发 / 缓存 / 文档）

- **打破全仓唯一类型环（0 运行时环 + 0 类型环）**：新增零运行时依赖纯类型模块 `src/core/runtime/scriptSandboxTypes.ts`，承接 `SandboxExecutionResult` 等沙箱执行协议类型；`src/core/scriptSandbox.ts`（805 行 → 723 行）与 `src/core/runtime/scriptExecutors.ts` 改为单向引用该类型文件并由 `scriptSandbox.ts` 透传导出，保持全部既有调用方兼容。
- **消除 `core -> server` 跨端类型倒挂**：`src/core/net/rpcClient.ts` 改从 `src/core/boundarySchemas.ts` 导入 `RpcRequestFrame` / `RpcResponseFrame`，不再反向引用 `server/roomServer.ts`。
- **`src/App.tsx` 减重与削减扇出**：抽离底部多选浮层到 `src/components/CanvasMultiSelectBar.tsx` 并清理 46 处未使用导入；`src/App.tsx` 从 1200 行降至 **1109 行**（较 `<= 1200` 门禁留出 91 行余量），出度从 `58 (rt=55)` 降至 `51 (rt=48)`。
- **内网部署 `ATLAS_PI_UPSTREAM` 兼容**：`server/net/pinnedOutbound.ts` 新增可选 `allowPrivateNetwork?: boolean`（默认 `false`），仅在 `executePiAgent` 调用运维配置的 `ATLAS_PI_UPSTREAM` 时启用，允许回环 / RFC1918 内网服务（如 Docker 内部 `pi-runner`），同时仍严格拦截云元数据与链路本地地址（`169.254.0.0/16`、`0.0.0.0/8`、`fe80::`、`fd00:ec2::`）。
- **正交出入度门禁固化进 CI**：`scripts/check-architecture-locks.mjs` 升级为覆盖 163 个模块的全量正交锁，机械强制 **0 运行时环 + 0 类型环**、**0 高耦合枢纽（`in >= 5 && out >= 8`）**、**0 `src/core/** -> server/**` 跨端引用**与 **0 运行时逆向分层**。

## Gate（鉴权 / 限流 / CSP / 沙箱 / 输入校验 / 安全边界）

- **Card 工作流控制面补齐房间级 ACL 与只读访客拦截**：
  - `server/gate/index.ts` 新增 `requireRoomWriteAuth`（强制 IP 级限流、校验 `x-agent-api-key`、`admin` 放行、`member_cookie` 按 `evaluateRoomPermission(..., 'write')` 隔离跨房操作、`ATLAS_PUBLIC_READ_ONLY=true` 下访客一律 `403`）；`requireRoomReadAuth` 同步放行合法 `x-agent-api-key`。
  - `server/routes/cardWorkflowRoutes.ts` 与 `server/server.ts` 将 `GET /api/rooms/:room/cards/workflow` 接入 `gate.requireRoomReadAuth`，将 `POST .../trigger`、`POST .../approve`、`POST .../cancel` 接入 `gate.requireRoomWriteAuth`。
- **补齐 `requireSessionOrAgentKey` 限流**：`server/gate/index.ts` 在 `requireSessionOrAgentKey` 入口增加 `checkRateLimit`，超限时返回 `429` + `Retry-After`，消除无节流高频调用面。
- **`executePiAgent` 协议与重定向加固**：`server/workflow/builtinExecutors.ts` 强制校校验 `targetUrl.protocol` 仅允许 `http:` / `https:`，并在收到 `3xx` 状态码时直接拒绝，阻断重定向绕过。

## 已知遗留 / 未生效项

- `.github/workflows/deploy-pages.yml` 按 `AGENTS.md` 属于受保护的仓库维护版文件，本次未修改；其构建步骤暂未同步纳入 `check-architecture-locks.mjs` 与 `node --check dist-server/*.mjs`（主 CI `.github/workflows/ci.yml` 已全量纳入）。

## 验证

- `node scripts/check-changelog.mjs`：通过（`0.148.0` → `v148`）。
- `node scripts/check-gate-boundary.mjs`：通过（`0 violations`）。
- `node scripts/check-architecture-locks.mjs`：通过（`163 modules, 0 violations, 0 runtime cycles, 0 total cycles, 0 hubs`）。
- `npm run typecheck`：`tsc --noEmit` 零报错。
- `npm test`：337 / 337 全量通过（含 `tests/v148GateAndOrthogonality.test.ts` 新增用例）。
- `npm run build:server && npm run build:mcp && node --check dist-server/server.mjs && node --check dist-server/mcp-server.mjs`：通过。
- `VITE_BACKEND_WS_URL=/ws npm run build`：通过。
