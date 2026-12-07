# v128 — 权限门禁模块与本体完全解耦（`server/gate/`）、CI 边界守卫与多跳 HTTPS 判定修复

> 发布日期：2026-12-07

## 重构（Refactored）

- **新增独立门禁目录 `server/gate/`（`index.ts`、`authRoutes.ts`、`authSession.ts`、`trustedProxy.ts`、`README.md`）**：
  - 将启动密钥校验、可信代理白名单审计、真实 IP 解析、滑动窗口限流器、会话签发与口令渐进锁定、WS 升级鉴权（`authorizeWsUpgrade` / `createDefaultWsUpgradeAuthorizer`）、以及全部角色中间件（`requireClientAuth`、`requireProxyAdminAuth`、`requireAgentAuth`、`requireRollbackAuth`、`requireSessionOrAgentKey`、`requireStorageUploadAuth`、`requireStorageFetchAuth`、`requireStorageReadAuth`）全部收口至 `server/gate/`；
  - `ATLAS_NO_AUTH=true` 单点总开关在 `createAtlasGate()` 装配期直接返回 Noop Gate，统一旁路鉴权与限流；
  - `server/routes/agentRoutes.ts`、`server/routes/roomRoutes.ts`、`server/storageRoutes.ts`、`server/roomServer.ts` 彻底清空内联 `noAuth`、密钥比对、限流器、代理头解析与 `Retry-After` 代码，只保留功能逻辑；`server/routes/authRoutes.ts`、`server/authSession.ts`、`server/trustedProxy.ts` 仅保留 1 行向后兼容 re-export。

## 新增（Added）

- **机械门禁边界守卫（`scripts/check-gate-boundary.mjs` + `.github/workflows/ci.yml`）**：
  - 在 CI 中接入 `Gate/feature boundary check` 步骤，静态扫描 `server/routes/`、`server/storageRoutes.ts`、`server/roomServer.ts`、`server/server.ts`，禁止权限门禁逻辑回流到功能代码。

## 修复（Fixed）

- **`server/gate/authRoutes.ts`**：多跳反代下按逗号拆分 `X-Forwarded-Proto` 取首跳判定 `isHttps`，避免 `https, http` 等串联值导致跨源会话 Cookie 丢失 `Secure` / `SameSite=None`。
- **`server/roomServer.ts` & `server/routes/roomRoutes.ts`**：移除未使用的 `MAX_DELETE_REV_DELTA` 常量与未调用的局部 `verifySaveKey` 死代码。
- **`server/mcpServer.ts`**：同步 `serverInfo.version` 至 `0.128.0`。

- **全仓禁止 `changelog.md` 门禁（`scripts/check-changelog.mjs` + `.github/workflows/ci.yml`）**：递归扫描仓库任意目录，禁止出现任何名为 `changelog.md`（忽略大小写）的文件，所有变更统一归档于 `changelog/<version>-<topic>.md`。
