# v127 — 限流器容量上限、嵌套节点体积守卫、CSP 跨机媒体扩展与 IP 归一化

> 发布日期：2026-12-07

## 修复（Fixed）

- **`server/server.ts` · `checkProxyRateLimit`**：补齐 `MAX_RATE_ENTRIES = 10_000` 硬上限与 FIFO 驱逐，并将全表清理节流到 5 分钟或触及上限时触发，消除 `size > 200` 后的每请求 $O(N^2)$ CPU 退化与内存无界增长。
- **`server/roomServer.ts` · `isVersionedRecord`**：对整条记录的 JSON 序列化字节长度执行 `MAX_STRING_FIELD`（512 KB）上限，堵住 `rec.data` 嵌套大载荷绕过单字段体积检查的缺口。
- **`server/routes/agentRoutes.ts` · `handleRollbackRequest`**：回档入口补齐 `checkProxyRateLimit` 限流。
- **`server/routes/authRoutes.ts`**：同源登录不再因自身域名出现在 `ATLAS_CORS_ALLOWED_ORIGINS` 中而被降级为 `SameSite=None`。
- **`server/trustedProxy.ts`**：`normalizeIp` 支持大小写不敏感 `::ffff:` 折叠与 IPv6 小写归一；`ipv4ToUint32` 拒绝前导零，与 `pi-runner` / `git-gateway` 对齐。
- **`server/mcpServer.ts`**：同步 `serverInfo.version` 至 `0.127.0`。

## 新增（Added）

- **`server/contentSecurityPolicy.ts`**：支持 `ATLAS_CSP_IMG_SRC` / `ATLAS_CSP_MEDIA_SRC` 环境变量以适配去代理后的跨机 raw URL 媒体加载，同时拒绝 CSP 配置中的 `;` 与换行符。
