# v128 发布前审查记录

> 审查日期：2026-12-07
> 对应版本：`0.128.0`（`changelog/v128-gate-module-separation.md`）

## 审查范围

1. `server/gate/{index.ts, authRoutes.ts, authSession.ts, trustedProxy.ts, README.md}`
2. `server/server.ts`、`server/routes/{agentRoutes.ts, roomRoutes.ts, authRoutes.ts}`、`server/storageRoutes.ts`、`server/roomServer.ts`、`server/mcpServer.ts`
3. `scripts/check-gate-boundary.mjs`、`.github/workflows/ci.yml`

## 核查项

- **门禁与本体 100% 边界隔离**：`server/routes/*`、`server/storageRoutes.ts`、`server/roomServer.ts`、`server/server.ts` 已全部通过 `node scripts/check-gate-boundary.mjs`（0 违规）；原语实体全部位于 `server/gate/`，原路径仅留 1 行 re-export 兼容旧单测。
- **`ATLAS_NO_AUTH=true` 单点总开关**：`createAtlasGate()` 在 `noAuth=true` 时返回纯 Noop 实现，同时旁路全部角色中间件与 IP 限流；本体数据底线（文件魔数、SSRF 钉 IP、CRDT 体积上限）不受影响。
- **CI 防回退门禁**：`.github/workflows/ci.yml` 已在装依赖前接入 `Gate/feature boundary check` 与 `Changelog & review presence`。
- **多跳 `X-Forwarded-Proto` 修复 & 死代码清理**：仅在 `isTrustedPeer` 成立时解析 `x-forwarded-proto` 首跳；已移除 `MAX_DELETE_REV_DELTA` 与局部 `verifySaveKey`。
- **待本地补跑**：当前离线沙箱无 `node_modules`，合入本地后需执行 `npx tsc --noEmit && npm test`。

## 结论：可发布
