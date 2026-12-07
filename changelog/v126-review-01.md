# v126 发布前审查

## 范围

- `server/roomServer.ts`：WS `upgrade` 握手改用 `trustedProxy.resolveClientIp()`，移除手写 XFF 拆分与未用导入
- `tests/roomServer.test.ts`：新增 WS 握手客户端 IP 解析回归用例
- `changelog/v126-ws-resolve-client-ip-and-proxy-deprecation-decision.md`：记录 WS 修复与「Proxy 完全废弃（应用内 `/api/proxy` + 统一聚合反代层，改用各服务 raw URL 独立/跨机部署）」架构决议
- `package.json` / `package-lock.json`（`0.125.0` → `0.126.0`）

## 逐项检查

1. **HTTP 与 WS 客户端 IP 解析同源**：`roomServer.ts` 复用 `resolveClientIp`，与 `server/server.ts` 行为一致。
2. **垃圾值防护**：`CF-Connecting-IP` 与 XFF 均经 `parseIpLiteral` 校验，非法值退回 socket IP。
3. **决议双仓对齐**：本仓 `v126` 与 `atlas-workshop` `v1.8.5` 同步记录 Proxy 完全废弃决议，明确后续清理边界与共用限流器保留约束。

## 未覆盖 / 风险

- 本次仅落盘废弃决议，不在此提交中做破坏性删路由，保持 v126 最小且向后兼容；实际代码清理在下一提交跨仓协同完成。
- 离线环境不含 `node_modules`，`tsc --noEmit` 与 `npm test` 由目标环境/CI 复验。

## 结论：可发布

无阻断项。修复收口了 WS 握手 IP 解析缺口，并将 Proxy 完全废弃决议完整落盘。
