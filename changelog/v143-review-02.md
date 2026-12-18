# v143 代码审查 — 02

> 审查日期：2026-12-18
> 审查范围：已推送提交 `f56f8b2`（相对 `cbb647a` 的全部改动）与 `changelog/v143-upstream-proxy-and-trust-custom-js.md` / `changelog/v143-review-01.md` 的一致性核对
> 结论：**可发布（带已知遗留项）**（核心功能、内置反代与非 JS 安全边界及 317/317 单测与正交门禁均通过；本次复审补充了 `v143-review-01.md` 的文件名笔误以及移除 Nginx/CSP 后产生的新边缘约束）

## 改动范围核对
- 实际提交 `f56f8b2`：`44 files changed, 639 insertions(+), 1995 deletions(-)`。
- 新增 4 文件：`changelog/v143-review-01.md`、`changelog/v143-upstream-proxy-and-trust-custom-js.md`、`server/upstreamProxy.ts`、`tests/upstreamProxy.test.ts`。
- 删除 8 文件：`public/sandbox-runner.html`、`public/sandbox-runner.js`、`scripts/security-mutations.mjs`、`server/security/contentSecurityPolicy.ts`、`src/components/ScriptTrustModal.tsx`、`src/core/runtime/scriptAudit.ts`、`tests/contentSecurityPolicy.test.ts`、`tests/scriptTrust.test.ts`。
- 修改 32 文件：`server/server.ts`、`src/App.tsx`、`src/canvas/blocks/integrations/{PiAgentBlock.tsx,piAgentHelpers.ts}`、`src/components/{CanvasModalsOverlay,NodeInspectorPanel}.tsx`、`src/core/net/piMuxStream.ts`、`src/core/runtime/{agentOps,agentOpsSupport,runtimeConfig,scriptExecutors}.ts`、`src/core/scriptSandbox.ts`、`src/hooks/...`、`package.json`、`package-lock.json` 及 13 个测试文件（注：`v143-review-01.md` 第 10 行写「12 个测试文件」，实际修改 13 个：`agentOps`、`canvasJsMode`、`cordisPluginInstall`、`mailboxTemplate`、`piMuxStream`、`remoteBlueprint`、`scriptSandbox`、`securityAuditFixes`、`uiComponents`、`v4Locks`、`v98SecurityIndependent`、`zonePermissions`，外加新增 `upstreamProxy`；另删 2 个：`contentSecurityPolicy`、`scriptTrust`）。

## 审查发现
### 已确认正确
- `[Core]` `server/server.ts:67-68,643`：`ATLAS_HOST` 默认回退 `'0.0.0.0'`、`ATLAS_PORT` 默认 `8787`，容器内直出端口可被宿主机端口映射访问，无需额外显式传 `ATLAS_HOST=0.0.0.0`。
- `[Core]` `server/server.ts:147-153`：`createUpstreamProxyMiddleware` 挂载在 `express.json()`（第 226 行）与 `express.static(distDir)`（第 605 行）之前，保证原始请求体、multipart 上传、SSE 与上游响应头不被改写。
- `[Core]` `server/upstreamProxy.ts:28-38,71-73,103-105`：已拦截保留前缀（`api`/`ws`/`assets`/`room`/`r`/`auth`/`auth.html`/`pi`/`fn`）及 `ATLAS_S3_BUCKET === ATLAS_GIT_OWNER` 冲突配置。
- `[Core]` `src/core/scriptSandbox.ts:352`：已将 `lib.evalJs` 内受模板字符串转义破坏的 `/\breturn\b/` 修复为无反斜杠正则 `/(?:^|[^a-zA-Z0-9_$])return(?:[^a-zA-Z0-9_$]|$)/`，同时修复了真实运行时与原始文本抽取单测。
- `[Core]` `src/canvas/blocks/integrations/PiAgentBlock.tsx:174,255-282,367-390` 与 `src/core/net/piMuxStream.ts:236`：`/pi/health` 返回 `no_auth: true` 时跳过必填 `PI_ADMIN_KEY` 校验，且不会发出空的 `X-Pi-Admin-Key` 请求头。
- `[Gate]` `server/routes/storageRoutes.ts:19` 的 `UPLOADS_WEB_CSP`（隔离上传的 HTML/SVG）、`server/security/proxySecurity.ts` SSRF 过滤、`server/gate/` HTTP 鉴权、`isSafeVarKey`（原型污染键过滤）与 `agentOps.ts` 媒体/插件 URL 校验均未被误删。
- `[Gate]` `src/core/runtime/runtimeConfig.ts:42` 与 `src/core/runtime/scriptExecutors.ts:131` 均保留 `[AUDIT-NOTE / INTENTIONAL DESIGN]` 注释，满足跨仓 Gate 契约。

### 非阻断问题
- `[Core]` **`changelog/v143-review-01.md` 第 8、10 行记录有误**：第 8 行把版本文件写成 `changelog/v143.md`（实际为 `changelog/v143-upstream-proxy-and-trust-custom-js.md`）；第 10 行写「12 个测试文件」（实际修改 12 个既有测试文件 + 新增 1 个 + 删除 2 个，表述易混淆）。（影响面：仅审查文档准确性；处理动作：**记入已知遗留**——历史审查文件只读不改，由本份 `v143-review-02.md` 更正。）
- `[Core]` **`server/upstreamProxy.ts:150-154` 未归一化 `..` / `%2e%2e` 路径段**：`matchUpstreamRoute(pathname, routes)` 直接基于 `req.originalUrl` 前缀匹配，类似 `GET /pi/../api/health` 会被命中并原样转发到 `pi-runner`。（影响面：仅影响异常/恶意构造路径请求；处理动作：**没改**，记入后续改进。）
- `[Core]` **`server/upstreamProxy.ts:180-202` 未设置上游请求超时**：非 SSE 普通请求若上游挂起，代理连接会无限期占用 socket。（影响面：上游慢响应或僵死时的自托管实例；处理动作：**没改**，记入后续改进。）
- `[Core]` **`server/upstreamProxy.ts:163-172` 无条件按直连 socket 覆写 `x-forwarded-proto` / `x-forwarded-for`**：优点是可防客户端伪造 IP/协议（`[Gate]` 利好），但在 Atlas 前端再挂 HTTPS 反向代理（如 Caddy/Cloudflare）时，后端收到的协议会被压成 `http`、真实客户端 IP 也会退化为外层代理 IP。（影响面：前置 TLS 反代部署；处理动作：**没改**，记入已知遗留。）
- `[Gate]` **移除 Nginx 与全局 CSP 后缺少统一边缘防护与静态响应头**：原由 Nginx 负责的 `/assets/*` `Cache-Control: immutable`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: SAMEORIGIN`、`Referrer-Policy`、`/patches` 突发限流及 `client_max_body_size` 在 `server/server.ts` / `server/upstreamProxy.ts` 均未补齐（注：`git-gateway` 的 `/admin` 仍有自身渐进 IP 锁定，但 `/patches` 代理层限流与代理层上传体上限已不再存在）。（影响面：公网自托管部署；处理动作：**记入已知遗留**，如需公网暴露应在前端挂 Caddy/Cloudflare 等边缘层。）
- `[Core]` **`src/core/runtime/agentOpsSupport.ts:3`、`remoteBlueprint.ts`、`roomClient.ts`、`EsmPluginBlock.tsx` 仍残留旧安全描述注释**；`useCanvasUiState.ts`、`useCanvasEdgeConnections.ts`、`useWorkspaceBindings.ts`、`CanvasWorkspaceContext.tsx` 仍保留空的 `trustModalState` / `untrustedScriptKeys` 字段。（影响面：仅代码可读性，无运行时影响；处理动作：**记入已知遗留**。）
- `[Core]` **未在本机执行浏览器 Playwright E2E 验证**：`v143` 仅完成了 Node 单测、构建、正交门禁及 `curl` 实机接口探测，未在真实浏览器中渲染 `PiAgentBlock`（`no_auth: true`）与执行自定义 JS。（影响面：UI 交互回归风险；处理动作：**记入已知遗留**。）

### 阻断问题
- 无

## 验证记录
- `npm run typecheck`：`tsc --noEmit` 0 error
- `npm run build`：Vite `1814 modules`（`dist/assets/index-qpFu8D-9.js` `407.09 kB` / gzip `128.82 kB`）
- `npm run build:server` / `npm run build:mcp`：`dist-server/server.mjs` `344.9kb`、`dist-server/mcp-server.mjs` `80.6kb`
- `npm test`：`317/317` PASS，`0 fail`，`duration_ms 24714`
- `npm run changelog:check`：PASS（`v143-upstream-proxy-and-trust-custom-js.md`、`v143-review-01.md`、`v143-review-02.md`）
- `node /home/luminovoez/atlas-workshop/scripts/ci-architecture-orthogonality.mjs --profile atlas-hybrid-canvas --root /home/luminovoez/atlas-hybrid-canvas`：`PASS (152 modules, cycles=0, errors=0)`
- 本地 4 进程实机探测（`http://127.0.0.1:8787`，`task-649`，`nginx` 进程 `0`，Docker 运行容器 `0`）：`/` `200`（无 Canvas CSP 头）、`/api/health` `200`（`no_auth: true`）、`/api/storage/status` `200`、`POST /api/rooms/zero-nginx-v143/ops` `dryRun: true` 放行含 `fetch`/`window`/`setTimeout` 的脚本、`WS /ws/zero-nginx-v143?cid=z1` `101`、`/pi/health` `200`（`no_auth: true`、无 `X-Frame-Options`）、`/pi/ui/zero-nginx-v143/n1` `200`（保留 `pi-runner` nonce CSP）、SSE `: connected`、`/fn/zn/add.js` PUT `201`→POST `{"sum":42}`→DELETE `200`、`/Hana-ame/health` `200`、`/Hana-ame/admin/prompt` `200`、`/atlas/zn-v143.txt` PUT `200`→GET `zero-nginx-v143`→DELETE `204`。
