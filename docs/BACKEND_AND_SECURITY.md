# 后端与安全默认值（v0.161）

## 运行模式与脚本执行

| 部署形态 | 统一脚本执行位置 | 默认行为 |
| --- | --- | --- |
| 有后端（`VITE_BACKEND_WS_URL=/ws`、`auto` 或开发服务内置后端） | 统一脚本部署为 `/fn/atlas-canvas/u_<hash>.js` 后调用 `POST /fn/atlas-canvas/u_<hash>`；显式 `fnPath` 直接调用 `/fn/<folder>/<name>` | 浏览器不执行自定义 JS |
| 纯静态页（GitHub Pages 等） | 浏览器 `Blob` Web Worker | `worker` 模式，无主线程 DOM/全局访问 |
| 受信任静态部署（显式开启） | 主线程直跑 | 仅 `VITE_ATLAS_CANVAS_JS_MODE=unrestricted` 或 `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true` 时启用 |

不要把匿名写用户直接暴露到开启 `unrestricted` 的公开静态实例；建议在 8787 外层加 TLS、速率限制与请求体上限。

## 鉴权与权限

- 会话 Cookie：`POST /api/auth/session` 签发 1 小时 HMAC 会话；`ATLAS_SESSION_SECRET` 配置后 WebSocket `/ws` 需要有效会话。
- Agent / 保存 API：`X-Agent-Api-Key`、`X-Blueprint-Save-Key` 保护写入与回档接口。
- 分区权限：`server/gate/` 与 WS state 帧执行 Zone ACL（读/写/运行），被吊销成员不会回退到旧会话。
- 上传安全：`uploads/web/*` 静态资源带隔离 CSP；上传与转存校验魔数头。
- 出站代理：`/api/proxy` 默认关闭（`ATLAS_ENABLE_PROXY=false`），开启后由 `server/security/proxySecurity.ts` 做 SSRF 拦截。
- 变量键过滤：`isSafeVarKey` 拒绝 `__proto__` / `constructor` / `prototype` 等原型污染键。

## 关键接口

- `GET /api/health`：存活、`authMode`、`no_auth` 探针。
- `GET /api/agent/schema`、`GET /api/rooms/<room>/agent/state`：Agent 工具与房间状态。
- `POST /api/rooms/<room>/ops`：原子批量写（≤50 条，支持 `dryRun` 与 `expectedRevision` 乐观锁）。
- `POST /api/rooms/<room>/blueprint/publish`：发布权威蓝图并广播。
- `POST /api/rooms/<room>/rollback`、`GET /api/history`：历史与回档。

## 反向代理（`server/upstreamProxy.ts`）

- `ATLAS_PI_UPSTREAM`：`/pi` 与 `/fn`（未单独配置 `ATLAS_FN_UPSTREAM` 时）。
- `ATLAS_FN_UPSTREAM`：独立函数引擎上游。
- `ATLAS_GITGW_UPSTREAM` + `ATLAS_GIT_OWNER`：Git Gateway。
- `ATLAS_S3_ENDPOINT` + `ATLAS_S3_BUCKET` + `ATLAS_S3_PROXY_ENABLED=true`：S3 代理。

保留前缀（`api`/`ws`/`assets`/`room`/`r`/`auth`/`auth.html`/`pi`/`fn`）不可被代理配置占用；上游不可达返回 `502 JSON`。