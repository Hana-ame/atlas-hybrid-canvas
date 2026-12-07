# v126 — WS 握手接入 `resolveClientIp` 与彻底废弃代理层（Proxy Deprecated）架构决议

> 发布日期：2026-12-07

## 修复（Fixed）

- **`server/roomServer.ts` · WebSocket `upgrade` 握手**：改用 `trustedProxy.resolveClientIp()`，
  与 HTTP 路由收口到同一套客户端 IP 解析器。
  - 优先读取可信对端下发的 `CF-Connecting-IP`，回退经 `parseIpLiteral()` 严格校验的 XFF，
    环回不再隐式可信，非法字符串一律退回 socket IP。
  - 移除未再使用的 `normalizeIp` 导入与过时的「只信任环回对端」注释。

## 新增（Added）

- **`tests/roomServer.test.ts`**：新增 WS 握手 `resolveClientIp` 回归用例，锁住三条语义：
  1. 显式信任 `127.0.0.1/32` 时，`CF-Connecting-IP` 优先于 `X-Forwarded-For`；
  2. 无 `CF-Connecting-IP` 且 XFF 为垃圾值（如 `not-an-ip:9999`）时，退回 socket IP；
  3. `ATLAS_TRUSTED_PROXIES` 为空时，环回不再隐式可信，所有转发头均被忽略。

## 架构决议（Decision）：Proxy 完全废弃（Deprecated）

经 2026-12-07 五仓全量审查确认，**代理层（包括应用内出站代理与大一统反代聚合层）彻底废弃**，
各服务回归独立进程、按各自 raw URL 直接访问与跨机器部署的架构：

1. **应用内第三方出站代理完全废弃**：
   - 范围：`/api/proxy`、`/api/proxy/binary`、`/api/proxy/status`、`/api/storage/fetch-url`、
     `server/proxySecurity.ts`、`src/core/apiCore.ts` proxy 分支，以及前端 `useProxy` /
     `VITE_FORCE_BACKEND_PROXY` 开关（`ApiPollerBlock.tsx`、`httpButton.ts`、
     `NodeInspectorPanel.tsx`、`runtimeConfig.ts`、`widgetTemplates.ts` 默认 `pollUrl` 改指向 `/api/health`、`pdfHelper.ts`）。
   - 核查结论：`pi-runner`、`git-gateway`、`s3proxy` 均为零引用；前端组件移除代理开关后直接按 raw URL 发起请求。
2. **统一反代聚合层（`atlas-workshop` 大一统 `nginx.conf`）完全废弃**：
   - 各后端服务（`atlas-hybrid-canvas`、`pi-runner`、`git-gateway`、`s3proxy`）本身已具备独立 HTTP 服务、鉴权、渐进锁定与 CORS 白名单，不再强绑在单一 `:8080` 同源前缀下；
   - 跨机器独立部署时，前端直接填写各服务的 raw URL，由各节点边缘层（如 Cloudflare Tunnel / Caddy）各自负责 TLS 终结与真实 IP 下发，各服务通过自身 `*_CORS_ALLOWED_ORIGINS` 放行前端 Origin。
3. **后续清理约束（下一版本落地）**：
   - `server/server.ts` 中的 `checkProxyRateLimit` 仍被 `/api/auth/session`（`authRoutes.ts`）、`/api/storage/*`（`storageRoutes.ts`）与 `/api/agent/*`（`agentRoutes.ts`）三处复用，清理 `/api/proxy` 时必须保留并更名为通用限流器（同时补齐 `maxEntries` 上限与 FIFO 驱逐）。

## 验证

- `node scripts/check-changelog.mjs`：通过（版本文件 + 审查文件 + 明确结论）。
- `tsc --noEmit` 与全量单测（含新增 `roomServer.test.ts` 用例）由目标环境/CI 复验。
