# v127 发布前审查

## 范围

- `server/server.ts`、`server/contentSecurityPolicy.ts`、`server/roomServer.ts`、`server/routes/agentRoutes.ts`、`server/routes/authRoutes.ts`、`server/trustedProxy.ts`、`server/mcpServer.ts`
- `package.json` / `package-lock.json`（`0.126.0` → `0.127.0`）

## 逐项检查

1. **限流器 DoS 防护**：`proxyRateHits` 具备 `10_000` 硬上限与 FIFO 淘汰，不再在活跃 IP > 200 时每请求全表扫描。
2. **WS 嵌套载荷上限**：`isVersionedRecord` 校验整条记录序列化字节数 <= 512 KB，覆盖 `rec.data` 嵌套内容。
3. **跨机 CSP 与注入防护**：`ATLAS_CSP_IMG_SRC` / `ATLAS_CSP_MEDIA_SRC` 默认空、零行为回归；所有 CSP 环境变量均拒绝 `;` 和换行。
4. **三仓 IP 对齐**：`::FFFF:a.b.c.d` 折叠、IPv6 小写与禁前导零均与 `pi-runner` v1.5.7 / `git-gateway` v3.4.7 一致。

## 结论：可发布

无阻断项。离线环境不含 `node_modules`，`npm run typecheck && npm test` 交由 CI 复验；`node scripts/check-changelog.mjs` 已通过。
