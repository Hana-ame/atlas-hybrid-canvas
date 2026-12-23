# v146 — Card-Native 顶层 CRDT 状态机与 Node 无头协作者（Headless Peer）

> 发布日期：2026-12-21
> 对应版本：`0.146.0`

## Core（功能 / 运行时 / 路由 / 并发 / 缓存 / 文档）
- **Card-Native 顶层 CRDT 状态机（`src/core/workflow/cardStateMachine.ts`）**：
  - 将工作流状态落在卡片独立的顶层 CRDT 字段 `card.workflow`（`fieldRevs.workflow`），绝不写入 `defaultVars`，与用户并发编辑标题、滑块、提示词等 `defaultVars` 字段走正交字段级 LWW 合并，杜绝互相覆盖。
  - 完整支持 `IDLE` / `PENDING` / `RUNNING` / `WAITING_HUMAN` / `RETRYING` / `SUCCEEDED` / `FAILED` / `CANCELLED` 八态流转、人工审批门禁（`approveCard`）、取消保护（`cancelCard`）与崩溃恢复（`recoverInterruptedCards`）。
  - **环路保护**：`triggerReadyDownstreamCards` 强制先经 `validateCardGraph` 剔除闭环与双向边（`bidirectional: true`）节点，杜绝 `A → B → A` 无限循环。
  - **指数退避重试**：`RETRYING` 携带 `nextRetryAt` 与 `retryBackoffMs`（指数增长至 30s 上限），并提供 `getNextRetryDelayMs` 供调度器定时唤醒。
  - **严格遵守 `v140` `dataLocked`（Pin）语义**：数据锁阻止上游被动自动传播，但放行用户显式触发（`manual: true`）。
- **契约驱动的 Node 无头协作者（`server/workflow/cardHeadlessRunner.ts`）**：
  - 扩展 `src/core/runtime/controlContractRegistry.ts` 支持可选纯 TS `execute?: ControlBlockExecutor`（`getControlExecutor`），`defineCordisControlPlugin` 同步支持声明 `execute` 并在 `ctx.effect` 自动生命周期管理；Node 端 `contractBackedCardExecutor` 直接按块类型分发执行器，零 React 依赖且不引入已移除的 `elyfn`。
  - 房间内就绪卡片按有界并发（默认 `maxConcurrency = 4`）分批并发执行，避免单张长耗时任务阻塞无关卡片；通过 `retryTimers` 定时唤醒退避重试并在 `close()` 时清理。
  - `server/roomServer.ts` 新增 `getRoomSnapshot`、`applySystemNodePatch` 与 `onRoomMutation` 钩子；`server/server.ts` 接入 `cardHeadlessRunner` 并在启动时执行 `recoverOnStartup` 恢复中断的 `RUNNING` 卡片。
- **多级房间路径 HTTP 控制面与静态离线降级**：
  - 新增 `server/routes/cardWorkflowRoutes.ts`：采用与 `roomRoutes.ts` 一致的正则路由 `^/api/rooms/(.+)/cards/...`，原生支持多级房间路径（如 `team/workflow-test`）。
  - 新增 `src/core/workflow/browserCardRunner.ts`、`src/components/BackendModeBanner.tsx`，并在 `src/core/net/mockApi.ts` 与 `src/App.tsx` 接入 `/api/health` 探测与静态演示降级横幅。
- **CI 架构双层锁定**：新增零依赖静态快检 `scripts/check-architecture-locks.mjs`（`npm run arch:check`，在 `.github/workflows/ci.yml` 装依赖前秒级拦截）与端到端活体行为锁 `tests/newArchitectureLocks.test.ts`（真实 Express + RoomServer + WebSocket 端到端验证多级房间、Zone ACL、400/403/409、WS 防旁路与 Publish 唤醒）。
- **版本同步**：`package.json`、`package-lock.json`、`server/mcpServer.ts`、`tests/mcpServer.test.ts` 同步升至 `0.146.0`。

## Gate（鉴权 / 限流 / CSP / 沙箱 / 输入校验 / 安全边界）
- `server/routes/cardWorkflowRoutes.ts`：严格遵守 Core/Gate 边界，所有鉴权中间件（`requireClientAuth` / `requireSessionOrAgentKey`）与身份解析（`resolveRequestIdentity`）均由 `server/server.ts` 注入。
- `server/workflow/cardHeadlessRunner.ts`：严格遵守 `v139` Zone ACL，`triggerCardInRoom` / `approveCardInRoom` / `cancelCardInRoom` 强制执行 `evaluateZoneAccess` 的 `canRun` 校验，非 admin 在 `run: false` 分区触发时返回 `403 Forbidden`。
- `dist-server/server.mjs` 与 `dist-server/mcp-server.mjs` 保持 100% 零 React 污染。

## 已知遗留 / 未生效项
- `[Core]` 画布卡片节点 UI（状态徽章、一键 Trigger / Approve / Cancel 按钮）尚未挂载到 `WidgetNode.tsx`，当前可通过 HTTP 控制面或 CRDT 写入驱动，留待下一轮结合真实交互体感补齐。
- `[Core]` 浏览器离线 Mock 执行器（`browserCardRunner.ts`）直接读写 IndexedDB 蓝图，静态演示模式下需手动刷新或待后续接入内存态事件总线通知画布即时刷新。

## 验证
- `npm run changelog:check`：PASS（版本 `0.146.0` → `v146`）
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `npm run typecheck`：`tsc --noEmit` 0 error
- `npm run build:server` & `npm run build:mcp`：PASS（零 React 依赖）
- `VITE_BACKEND_WS_URL=/ws npm run build`：PASS（0 warning）
- 全量单元测试（`npm test` 全部 334 项，含 `tests/cardStateMachine.test.ts` 与 CI 锁定套件 `tests/newArchitectureLocks.test.ts`）：PASS（334/334）
