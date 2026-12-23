# v147 — 画布卡片状态条 UI、真实内置执行器与滑动并发槽位池

> 发布日期：2026-12-22
> 对应版本：`0.147.0`

## Core（功能 / 运行时 / 路由 / 并发 / 缓存 / 文档）
- **画布卡片状态条 UI（`src/canvas/CardWorkflowBar.tsx` + `src/canvas/WidgetNode.tsx`）**：
  - 挂载轻量 `CardWorkflowBar` 到 `WidgetNode`：普通静态卡片默认隐藏，执行型卡片（`api_poller` / `pi_agent` / `mailbox`）或启用/进入工作流状态的卡片自动显示 8 态徽章（含 `RETRYING` 倒计时与错误摘要）及一键 **运行（Trigger）/ 批准（Approve）/ 取消（Cancel）** 控制按钮。
  - 按 `v139` Zone ACL 的 `canRun` 自动禁用无执行权限的按钮并提示分区运行锁原因；多级房间路径经 `buildCardWorkflowEndpoint` 逐段安全编码。
- **静态离线模式画布实时刷新（`src/core/workflow/browserCardRunner.ts` + `src/App.tsx`）**：
  - `browserCardRunner.ts` 新增 `subscribeMockRoomBlueprint`，每次写回 IndexedDB 房间蓝图后即时推送更新；`App.tsx` 订阅当前房间推送并合并到 React 蓝图状态，彻底消除静态演示模式需手动刷新的体验断层。
- **滑动槽位并发池（`server/workflow/cardHeadlessRunner.ts`）**：
  - 将原按批 `Promise.allSettled(batch)` 升级为每房间独立 `roomInFlight` 并发槽位池：只要 `inFlight.size < maxConcurrency` 即刻拉起新就绪卡片，任意卡片完成后立即触发下一轮扫描，彻底消除长耗时卡片对同房间无关快卡的队头阻塞。
- **服务端内置执行器（`server/workflow/builtinExecutors.ts` + `server/server.ts`）**：
  - 启动时向 `controlContractRegistry` 注册 `api_poller`、`mailbox` 与 `pi_agent` 三大零 React 服务端执行器，使连线卡片 DAG 可直接执行真实 HTTP 轮询、收件箱投递与 `pi-runner` 任务派发。
- **历史注释清理与版本同步**：
  - 清理 `src/canvas/blocks/integrations/EsmPluginBlock.tsx` 头部残留的 `elyfn_runner` 过时注释；同步版本号至 `0.147.0`（`package.json`、`package-lock.json`、`server/mcpServer.ts`、`tests/mcpServer.test.ts`）。

## Gate（鉴权 / 限流 / CSP / 沙箱 / 输入校验 / 安全边界）
- `server/workflow/builtinExecutors.ts`：`api_poller` 强制走 `validateProxyTargetUrl` + `pinnedOutboundRequest`（完整 SSRF / DNS rebinding / 白名单 / 禁止 3xx 重定向 / 响应体上限防护），`pi_agent` 严格桥接 `pi-runner` 绝不引入已退役的 `elyfn`。
- `scripts/check-architecture-locks.mjs`：修正 `WidgetNode.tsx` 真实路径校验（`src/canvas/WidgetNode.tsx`），新增锁定 `CardWorkflowBar.tsx` 与 `builtinExecutors.ts` 存在性及服务端零 React 隔离。

## 已知遗留 / 未生效项
- `[Core]` `pi_agent` 在未配置 `ATLAS_PI_UPSTREAM` 环境变量时以降级结构化载荷回显；接入真实宿主机 `pi-runner` 时需配置 `ATLAS_PI_UPSTREAM`。

## 验证
- `npm run arch:check`：PASS（0 violations, 0 runtime cycles）
- `npm run changelog:check`：PASS（版本 `0.147.0` → `v147`）
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `npm run typecheck`：PASS（0 error）
- `npm run build:server` & `npm run build:mcp` & `VITE_BACKEND_WS_URL=/ws npm run build`：全部 PASS
- 全量单元测试（`npm test` 全部 335 项，含 `v147` 滑动并发/内置执行器/静态订阅/UI 辅助函数测试）：PASS（335/335）
