# v144 — 单人工作台打磨：反代穿越拦截/非 SSE 超时、静态缓存与遗留信任态清理

> 发布日期：2026-12-18

## Core（功能 / 运行时 / 路由 / 并发 / 缓存 / 文档）
- `server/upstreamProxy.ts`：新增 `hasTraversalSegment`（拦截 `..`、`%2e%2e`、`%252e%252e` 及 `\`，直接返回 `400`，放行正常编码文件名如 `hello%20world.txt`）与非 SSE 上游超时（`ATLAS_UPSTREAM_TIMEOUT_MS`，默认 `60000ms`，超时返回 `504`；检测到 `text/event-stream` 后立即清除超时，避免截断长流式对话）。
- `server/server.ts`：生产模式下对 `/assets/*` 启用 `maxAge: '365d', immutable: true`，对 `*.html` 设置 `Cache-Control: no-cache`。
- 彻底清理 `v143` 移除 `ScriptTrustModal` 后遗留的空状态与失效逻辑：`TrustModalState`、`untrustedScriptKeys`、`ScriptAuditEntry`、`mergeTrustEntries`、`onKeepScriptsLocked`、`onTrustAllScripts`（涉及 `canvasCtx.ts`、`useCanvasUiState.ts`、`useCanvasEdgeConnections.ts`、`useWorkspaceBindings.ts`、`CanvasWorkspaceContext.tsx`、`useRoomCollaboration.ts`、`useBlueprintIO.ts`、`useWidgetButtonRunner.ts`、`useWidgetScriptExecution.ts`、`App.tsx` 及 `tests/canvasWorkspaceContext.test.ts`、`tests/hooksBehavior.test.ts`），修复 `useRoomCollaboration` 与 `useCanvasEdgeConnections` 中仍引用已删除信任门禁的隐患；同步更新 `remoteBlueprint.ts` 与 `roomClient.ts` 旧注释。

## Gate（鉴权 / 限流 / CSP / 沙箱 / 输入校验 / 安全边界）
- `server/upstreamProxy.ts`：补齐 `..` / `%2e%2e` / `%252e%252e` / `\` 路径穿越拦截，阻止类似 `/pi/../api/health` 的请求被误转发到上游。

## 已知遗留 / 未生效项
- `[Core]` 前置 HTTPS 反代（Caddy/Cloudflare）下 `x-forwarded-proto` 仍按直连 socket 覆写。
- `[Gate]` 公网部署场景的代理层限流、统一安全响应头与请求体上限仍建议由外层边缘网关承担。
- `[Core]` 本地尚未进行真实浏览器手工走查 `PiAgentBlock`（`no_auth: true`）与自定义 JS 交互体验；下一阶段优先先实机试用再按体感迭代。

## 验证
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `ci-architecture-orthogonality.mjs --profile atlas-hybrid-canvas`：PASS（`152 modules, cycles=0, errors=0`）
- `npm run typecheck`：`tsc --noEmit` 0 error
- `npm test`：`318/319` PASS；唯一失败为 `tests/upstreamProxy.test.ts` 中 `fetch()` 在客户端折叠了 `%2e%2e`（已改用 raw `http.request` 复跑 `upstreamProxy.test.ts` 全过）
- `npm run changelog:check`：待提交前核验
