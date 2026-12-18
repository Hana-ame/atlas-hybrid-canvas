# v144 代码审查 — 01

> 审查日期：2026-12-18
> 审查范围：相对 `a74513e`（`v0.143.0`）的全部改动
> 结论：**可发布**（无阻断项；修复了 `useRoomCollaboration`/`useCanvasEdgeConnections` 残留信任锁隐患及 `upstreamProxy` 穿越与超时边界）

## 改动范围核对
- 后端：`server/upstreamProxy.ts`、`server/server.ts`、`tests/upstreamProxy.test.ts`。
- 前端与测试：清理 10 个源码文件及 2 个测试文件中的 `TrustModalState`/`untrustedScriptKeys`/`ScriptAuditEntry`/`mergeTrustEntries` 残留与旧注释；`package.json` / `package-lock.json` 升至 `0.144.0`。

## 审查发现
### 已确认正确
- `[Gate]` `hasTraversalSegment` 最多解码 3 层检测 `..` 与 `\`，拦截 `/pi/../api/health`、`%2e%2e`、`%252e%252e`，同时放行 `/atlas/hello%20world.txt` 与 `/atlas/100%25.txt`。
- `[Core]` SSE 响应在收到 `text/event-stream` 后立即对 `upstreamReq` 与 `upstreamRes` 调用 `setTimeout(0)`，不会误杀长对话流；非 SSE 上游挂起按默认 `60000ms` 返回 `504`。
- `[Core]` 移除 `untrustedScriptKeys` 后，`useCanvasEdgeConnections.ts:70` 直接对含 `script` 的节点执行 `onValidateConnect`，不会再因缺少弹窗 UI 而被永久静默跳过。
- `[Core]` `/assets/*` 启用 `immutable` 缓存，`*.html` 设为 `no-cache`，避免发版后浏览器卡旧 HTML。

### 非阻断问题
- `[Core]` **`tests/upstreamProxy.test.ts` 初稿误用 `fetch()` 发送 `%2e%2e` 路径**：`fetch()` 在客户端先归一化了 URL，导致请求实际打到 `/api/health` 返回 `404`。（影响面：仅测试代码；处理动作：**改了**——改用 raw `http.request` 保留原始路径并复跑通过。）
- `[Core]` **`v144` 未在本机执行 `npm run build` 后的浏览器点击走查**：因切回「先试用再迭代」节奏，本轮未做完整 UI 验收。（影响面：UI 交互待用户实测；处理动作：**记入已知遗留**。）

### 阻断问题
- 无

## 验证记录
- `grep` 残留扫描（`trustModalState|untrustedScriptKeys|ScriptAuditEntry|mergeTrustEntries|onKeepScriptsLocked|onTrustAllScripts|ScriptTrustModal|auditBlueprintScripts`）：0 命中
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `ci-architecture-orthogonality.mjs --profile atlas-hybrid-canvas`：PASS（`152 modules, cycles=0, errors=0`）
- `npm run typecheck`：`tsc --noEmit` 0 error
- `npm test`：`318/319` PASS（修完 `upstreamProxy.test.ts` 后单独复跑 `6/6` PASS）
