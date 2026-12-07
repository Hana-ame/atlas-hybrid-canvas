# `server/gate` — Atlas Hybrid Canvas 权限门禁模块

本目录承载 `atlas-hybrid-canvas` 的全部访问控制、会话鉴权、可信代理 IP 解析、按 IP 限流与口令渐进锁定逻辑。**`server/gate/` 之外的路由与引擎代码只包含功能逻辑，不直接处理密钥校验、限流或 `noAuth` 分支。**

## 一键关闭开关

| 环境变量 | 生效值 | 行为 |
| --- | --- | --- |
| `ATLAS_NO_AUTH` | `true` / `1` | 整块卸载门禁：跳过启动期密钥强度校验，`createAtlasGate()` 返回 Noop 实现，所有角色中间件直通放行、限流返回 `{ ok: true }`（仅用于 CI / 本地自测，启动时打印醒目告警）。 |

## 模块文件

- `index.ts`：`loadAtlasGateConfig()` 与 `createAtlasGate()`，集中管理：
  - 启动期密钥强度校验（`ATLAS_SAVE_KEY`、`ATLAS_AGENT_API_KEY`、`ATLAS_S3_SECRET_KEY`）与可信代理白名单审计；
  - 真实客户端 IP 解析（`CF-Connecting-IP` 优先，严格校验字面量，仅信任 `ATLAS_TRUSTED_PROXIES`）；
  - 有界滑动窗口限流器（`MAX_RATE_ENTRIES = 10_000` + FIFO 驱逐）；
  - 角色中间件：`requireClientAuth`、`requireProxyAdminAuth`、`requireAgentAuth`、`requireRollbackAuth`、`requireSessionOrAgentKey`，以及 `verifyAdminAuth`、`verifyDownloadKey`、`verifySaveKey`、`verifyProxyClientToken`。
- `authRoutes.ts`：`POST /api/auth/session` 会话签发与口令渐进锁定（30 分钟归零窗口，60/300/900s 锁定 + `Retry-After`）、`GET /api/health` 认证状态回报。

## 关联环境变量（全部归属本模块）

- 总开关：`ATLAS_NO_AUTH`（默认 `false`）
- 角色密钥：`ATLAS_SAVE_KEY`、`ATLAS_AGENT_API_KEY`、`ATLAS_STORAGE_ADMIN_KEY`、`ATLAS_STORAGE_FETCH_KEY`、`ATLAS_PROXY_ACCESS_KEY`、`ATLAS_PROXY_API_KEY`
- 会话与口令：`ATLAS_SESSION_SECRET`、`ATLAS_ACCESS_PASSWORD`、`ATLAS_ALLOW_ANONYMOUS_SESSION`、`ATLAS_TRUST_REMOTE_USER_HEADER`
- 代理与限流：`ATLAS_TRUST_PROXY`、`ATLAS_TRUSTED_PROXIES`、`ATLAS_PROXY_RATE_LIMIT_PER_MIN`

## 边界约束

- 本体业务路由（`server/routes/agentRoutes.ts`、`roomRoutes.ts`、`storageRoutes.ts`、`roomServer.ts`）只能通过挂载 `gate.*` 中间件或回调完成准入控制，不得直接读取密钥环境变量或内联 `noAuth` / `timingSafeEqual` / 限流逻辑。
- 本体数据与执行底线（文件魔数校验、请求体体积上限、SSRF 钉 IP 校验、CRDT 单帧体积限制）属于功能健壮性，保留在本体模块中，不受 `ATLAS_NO_AUTH` 关闭。
