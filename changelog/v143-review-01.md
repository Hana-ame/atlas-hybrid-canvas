# v143 代码审查 — 01

> 审查日期：2026-12-18
> 审查范围：相对 `origin/main`（`cbb647a`）的全部改动（内置反向代理、`PiAgentBlock` `no_auth` 支持、移除自定义 JS 防御层）
> 结论：**可发布**（反代隔离、非 JS 安全边界与全部测试/构建/架构门禁通过）

## 改动范围核对
- 新增：`server/upstreamProxy.ts`、`tests/upstreamProxy.test.ts`、`changelog/v143.md`、`changelog/v143-review-01.md`
- 删除：`public/sandbox-runner.html`、`public/sandbox-runner.js`、`server/security/contentSecurityPolicy.ts`、`src/core/runtime/scriptAudit.ts`、`src/components/ScriptTrustModal.tsx`、`tests/contentSecurityPolicy.test.ts`、`tests/scriptTrust.test.ts`、`scripts/security-mutations.mjs`
- 修改：`server/server.ts`、`src/core/runtime/{runtimeConfig,scriptExecutors,agentOps,agentOpsSupport}.ts`、`src/core/scriptSandbox.ts`、`src/canvas/blocks/integrations/{PiAgentBlock,piAgentHelpers}.ts*`、`src/core/net/piMuxStream.ts`、`src/components/{CanvasModalsOverlay,NodeInspectorPanel}.tsx`、`src/hooks/...`、`package.json`、`package-lock.json` 及受影响的 12 个测试文件

## 审查发现
### 已确认正确
- `[Core]` `server/upstreamProxy.ts` 零内部依赖，挂载顺序位于 `express.json()` 与 SPA 回退之前，SSE 响应禁用缓冲（`x-accel-buffering: no`），上游错误返回 502 JSON。
- `[Core]` `PiAgentBlock` 在 `/pi/health` 返回 `no_auth: true` 时跳过必填 key 提示，未发送空 `X-Pi-Admin-Key`。
- `[Core]` `runUserCode` 已移除 `window`/`document`/`self`/`fetch`/`localStorage` 参数遮蔽，`lib.evalJs` 已移除词法黑名单与 4KB 限制，受信任自定义 JS 可完整访问浏览器/Worker API。
- `[Gate]` `isSafeVarKey`（原型污染键过滤）、`isSafeImageUrl`/插件同源 `entryUrl` 校验、WS Zone ACL、成员吊销防回退、`server/security/proxySecurity.ts` SSRF 防护与 `server/routes/storageRoutes.ts` 魔数头校验均完整保留。
- `[Gate]` `runtimeConfig.ts` 与 `scriptExecutors.ts` 保留 `[AUDIT-NOTE / INTENTIONAL DESIGN]` 注释，满足跨仓 Gate 契约。

### 非阻断问题
- `[Core]` `useCanvasUiState.ts`、`useCanvasEdgeConnections.ts`、`useWorkspaceBindings.ts`、`CanvasWorkspaceContext.tsx` 仍留有空的 `trustModalState` / `untrustedScriptKeys` 占位状态（影响面：仅代码整洁度，无运行时阻塞；处理动作：记入已知遗留）。
- `[Core]` `remoteBlueprint.ts`、`roomClient.ts` 与 `EsmPluginBlock.tsx` 的旧注释仍提及 `ScriptTrustModal` / `contentSecurityPolicy.ts`（影响面：仅文档注释；处理动作：记入已知遗留）。
- `[Gate]` 本仓上游已将默认模式改为信任全部自定义 JS，若未来需要面向不可信第三方脚本的多租户托管，需重新评估隔离方案（影响面：全量自托管用户；处理动作：记入已知遗留，符合当前用户明确指令）。

### 阻断问题
- 无

## 验证记录
- `npm run typecheck`: PASS (`tsc --noEmit`, 0 error)
- `npm run build`: PASS (`1814 modules`, `dist/assets/index-qpFu8D-9.js` `407.09 kB` / gzip `128.82 kB`)
- `npm run build:server` & `npm run build:mcp`: PASS (`344.9kb` & `80.6kb`)
- `npm test`: PASS (`317/317`, `0 fail`, `24.7s`)
- `npm run changelog:check`: PASS (`v143-upstream-proxy-and-trust-custom-js.md`, `v143-review-01.md`)
- `node /home/luminovoez/atlas-workshop/scripts/ci-architecture-orthogonality.mjs --profile atlas-hybrid-canvas --root /home/luminovoez/atlas-hybrid-canvas`: PASS (`152 modules, cycles=0, errors=0`)
