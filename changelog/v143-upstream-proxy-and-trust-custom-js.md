# v143 — 内置零依赖反向代理（移除 Nginx 依赖）并完全信任自定义 JS

> 发布日期：2026-12-18

## Core（功能 / 运行时 / 路由 / 并发 / 缓存 / 文档）
- 新增零内部依赖反向代理中间件 `server/upstreamProxy.ts`，挂载在 `server/server.ts` 的 `express.json()` 与 Vite/SPA 回退之前，由 Canvas (`:8787`) 统一转发 `/pi`、`/pi/*`、`/fn`、`/fn/*`、`/<owner>`、`/<owner>/*` 与 `/<bucket>`、`/<bucket>/*`；环境变量为 `ATLAS_PI_UPSTREAM`、`ATLAS_FN_UPSTREAM`、`ATLAS_GITGW_UPSTREAM`、`ATLAS_GIT_OWNER`、`ATLAS_S3_PROXY_ENABLED`、`ATLAS_S3_ENDPOINT`、`ATLAS_S3_BUCKET`。
- 代理保留原始 `Host` 头、剥离 hop-by-hop 头、SSE 响应注入 `x-accel-buffering: no` 并实时刷新，上游不可达返回 502 JSON，并拒绝保留路径前缀及 `owner === bucket` 冲突配置。
- `PiAgentBlock.tsx` / `piAgentHelpers.ts` / `piMuxStream.ts` 读取 `/pi/health` 返回的 `no_auth` 字段，在 `no_auth: true` 时跳过必填 `PI_ADMIN_KEY` 校验且不发送空的 `X-Pi-Admin-Key` 请求头。
- 默认画布 JS 执行模式改为 `'unrestricted'`（主线程直跑），保留可选 `'worker'`（原生 Web Worker）通道；保留完整控件运行时协议（`vars`/`on`/`onChange`/`onSubmit`/`onValidateConnect`/`emit`/`broadcast`/`emitDownstream`/`widgets`/`edges`/`canvas`）、语法预检 `validateScriptSyntax`、拓扑与单端口约束（`validateDagConnection`、`validateSingleEdgePerPort`、`computeTopologicalOrder`）。
- 移除 `package.json` 中已删除脚本对应的 `test:mutation` 命令；同步更新 `package.json` / `package-lock.json` 版本号为 `0.143.0`。

## Gate（鉴权 / 限流 / CSP / 沙箱 / 输入校验 / 安全边界）
- 按明确需求「信任所有自定义 JS，删除防御自定义 JS 代码的部分」移除全部自定义 JS 防御层：删除 `public/sandbox-runner.html`、`public/sandbox-runner.js`、`server/security/contentSecurityPolicy.ts`、`src/core/runtime/scriptAudit.ts`、`src/components/ScriptTrustModal.tsx`、`tests/contentSecurityPolicy.test.ts`、`tests/scriptTrust.test.ts`、`scripts/security-mutations.mjs`。
- `src/core/scriptSandbox.ts` 移除 `BLOCKED_TOKENS` / `validateScriptSafety` / `generateSandboxNonce` / `SANDBOX_RUNNER_SRC` / iframe 沙箱路径 / `_blockedApis` 原型链置空循环 / `lib.evalJs` 的词法黑名单与 4KB 上限，并移除 `runUserCode` 与 `validateScriptSyntax` 对 `window`/`document`/`self`/`fetch`/`localStorage` 的参数遮蔽。
- `src/core/runtime/scriptExecutors.ts` 移除 `removeApiStripLoop`；`src/core/runtime/agentOps.ts` 移除 4 处 `validateScriptSafety` 校验（保留图片/视频/PDF/插件同源 URL 校验与原型污染键过滤 `isSafeVarKey`）；`src/components/NodeInspectorPanel.tsx` 与 `CanvasModalsOverlay.tsx` 移除静态安全告警与 `ScriptTrustModal` 弹窗。
- 未改动 HTTP 鉴权（`server/gate/`）、SSRF 防护（`server/security/proxySecurity.ts`）、上传魔数与静态上传隔离（`server/routes/storageRoutes.ts`）、分区 ACL 与 URL 校验。

## 已知遗留 / 未生效项
- `src/hooks/canvas/useCanvasUiState.ts`、`useCanvasEdgeConnections.ts`、`useWorkspaceBindings.ts`、`CanvasWorkspaceContext.tsx` 等处保留已失活的空 `trustModalState` / `untrustedScriptKeys` 类型占位字段，避免本批改动扩大无关渲染上下文 diff。
- `src/core/sync/remoteBlueprint.ts` 与 `src/core/sync/roomClient.ts` 的历史注释仍提及旧的 `ScriptTrustModal` / `ATLAS_CSP_CONNECT_SRC`。
- 已在 `tests/agentOps.test.ts`、`tests/canvasJsMode.test.ts` 等 11 个测试文件中将断言迁移为新语义（放行受信任自定义 JS、保留 URL/ACL/SSRF/原型污染防线）。

## 验证
- `npm run typecheck` (`tsc --noEmit`): 0 error
- `npm run build` (Vite 1814 modules, `dist/assets/index-qpFu8D-9.js` `407.09 kB` / gzip `128.82 kB`)
- `npm run build:server` (`dist-server/server.mjs` `344.9kb`) / `npm run build:mcp` (`dist-server/mcp-server.mjs` `80.6kb`)
- `npm test`: `317/317` PASS（0 fail）
- `npm run changelog:check`: PASS（`v143-upstream-proxy-and-trust-custom-js.md` + `v143-review-01.md`）
- `ci-architecture-orthogonality.mjs --profile atlas-hybrid-canvas`: `PASS (152 modules, cycles=0, errors=0)`
