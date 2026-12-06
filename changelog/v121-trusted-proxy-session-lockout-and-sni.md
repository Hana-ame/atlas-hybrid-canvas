# Changelog — atlas-hybrid-canvas v121 (2026-12-05)

## 1. 摘要
对齐 HTTP 入口与 WebSocket 层的可信代理边界（严格执行 `ATLAS_TRUSTED_PROXIES`），为 `/api/auth/session` 补齐口令失败渐进式锁定，并修复 HTTPS 出站代理对 IP 字面量误传 TLS SNI 的问题。

## 2. 变更清单
- **`server/server.ts`**：
  - 引入 `node:net` 与 `./trustedProxy`（`isTrustedProxyPeer`、`normalizeIp`、`parseTrustedProxies`），移除全局无条件信任任意对端的 `app.set('trust proxy', 1)`。
  - 重写 `getRealClientIp`，仅在 `ATLAS_TRUST_PROXY=true` 且对端 socket IP 命中环回或 `ATLAS_TRUSTED_PROXIES` 时采信 `X-Forwarded-For` 最右一跳，并将 `isTrustedProxyRequest` 透传给 `registerAuthRoutes`。
  - `pinnedOutboundRequest` 仅在 `isHttps && net.isIP(lookupHost) === 0` 时设置 `servername`，避免对公网 IP 字面量传递非法 TLS SNI。
- **`server/routes/authRoutes.ts`**：
  - 使用 `isTrustedProxyRequest` 门控 `Remote-User` / `X-Forwarded-User` 及 `X-Forwarded-Proto` 对 `Secure` Cookie 的判定。
  - 新增 `createSessionAuthFailureGuard`（3 次免费尝试后按 60s / 300s / 900s 渐进锁定，30 分钟重置，10,000 条目上限），保护 `POST /api/auth/session` 的 `ATLAS_ACCESS_PASSWORD` 校验。
- **`package.json`**：版本号升级至 `0.121.0`。

## 3. 验证建议
- 宿主机运行 `npx tsc --noEmit && npm test`。

## 4. 落地时补充的回归锁（2026-12-06）
- `tests/sessionAuthGuard.test.ts`（AUDIT-LOCK-5 / 5b / 6 / 6b）：第 4 次错误口令必须
  429 + `Retry-After: 60`，且锁定期间正确口令也不得签发；非可信对端的 `Remote-User`
  与伪造的 `X-Forwarded-Proto` 都不得生效。
- 变异检验：把 `authRoutes.ts` / `server.ts` 退回 v0.120.0 的裸 `trustProxy` 布尔门控，
  4 条用例里 3 条立刻红（第 4 条是"正确口令正常签发"的对照）。
