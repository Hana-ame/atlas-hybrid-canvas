# v141 — 安全审计修复：WS 吊销防回退、默认沙箱与强制 CSP、state 分区写锁、history 越权

> 发布日期：2026-12-14
> 对应版本：`0.141.0`
> 来源：`atlas-workshop-suite-fixed-all.zip` 中的 `atlas-hybrid-canvas`

## Core

- **WS 鉴权回退封堵**（`server/gate/index.ts`）：`authorizeWsUpgrade` 在
  「已配置成员」或「携带失效 `atlas_member_session` Cookie」时，不再允许无状态
  `atlas_session` 分支（以及未配置 `ATLAS_SESSION_SECRET` 时的空分支）直接给出
  `readOnly: false`。两条路都改为：`publicReadOnly` 开时降级为只读访客
  （`actor: 'guest'` / `'session-guest'`），否则 `401` / `403`。
  原实现下，成员被吊销后只要手上还有一张有效 `atlas_session` 就能重拿写权限，
  且该分支完全绕过房间 ACL。
- **WS `case 'state'` 补分区写锁**（`server/roomServer.ts`）：全量 `state` 帧原先
  逐条按 `(rev, cid)` 裁决后直接落库，绕开了 `upsert_node` / `upsert_ann` 上的
  Zone ACL。现在非管理员对每条 `nodes` 记录做 `evaluateZoneAccess`（旧记录与新记录
  双侧校验），对 `annotations` 拦截 `acl` 字段的任何增删改，并拒绝写锁内的分区自改；
  被拒条目跳过，其余仍正常落库，最后回一条 `error` 告知存在越权条目。
- **`GET /api/history` 越权**（`server/routes/roomRoutes.ts`）：`readRoomGuard` 原先
  只用 `req.params[0]` 解析房间，字面路由 `/api/history` 没有该参数，于是恒定回落成
  `atlas-main` —— 任何通过 `/api/history` 的请求都在校验默认房间的权限。
  现在无路径参数时回落到 `req.query.room` / `x-room-path`，再退回 `atlas-main`。
- **默认安全姿态反转**（`src/core/runtime/runtimeConfig.ts`、
  `server/security/contentSecurityPolicy.ts`）：`parseCanvasJsMode` 默认值由
  `unrestricted` 改回 `sandbox`；`resolveCspConfig` 在未显式配置时由「不发头」
  改为 `enforce`（`ATLAS_CSP_ENFORCE=false` 才降为 Report-Only，
  `ATLAS_CSP_MODE=off` 或 unrestricted 开关仍可整条关闭）。
- **`worker` 模式标注为显式 opt-in**：`runtimeConfig` / `scriptExecutors` 补
  `[AUDIT-NOTE / INTENTIONAL DESIGN]` 注释，说明同源 `blob:` Worker + 不剥离 API
  是受信任自建画布的刻意设计，不是沙箱逃逸缺陷。
- **速查卡 block id 改名**：`USAGE_CHEATSHEET_SCRIPT` 里 `api_poller` 的 `id`
  由 `'fetch'` 改为 `'http_req'` —— `fetch` 在默认 `sandbox` 模式的词法校验里
  是被封禁的标识符，示例脚本会直接跑不起来。

- **蓝图读取前先落盘待刷快照**（`server/routes/roomRoutes.ts`、`server/server.ts`）：
  unified 存储每次 `putRoom` 都会把 revision +1，而 WS 编辑是防抖落盘的。原先
  `GET /api/rooms/:room/blueprint` 直接把盘上旧 revision 返回给客户端，客户端拿它去做
  `expectedRevision` 写入时，ops 处理器开头的一次 `flushRoomSnapshot` 恰好把待落盘
  快照刷下去并把 revision 顶高 —— 请求被自己触发的 flush 判成 409，读后写永远失败。
  现在两条蓝图读取路径都先 flush 再读 revision（agent state 早已如此）。

## Gate

- **测试同步**：新增 `tests/securityAuditFixes.test.ts`（WS 吊销防回退、默认
  sandbox/CSP、`state` 分区写锁与 `/api/history?room=` 解析）；`tests/canvasJsMode`、
  `tests/contentSecurityPolicy`、`tests/v4Locks` 三处默认值断言由「不发头 /
  unrestricted」改为「强制 CSP / sandbox」。
- **changelog 门禁**：本版按 `scripts/check-changelog.mjs` 要求重写版本文件
  （zip 原文用「## 核心改动」，缺 Core / Gate 分章，直接进 CI 会红），并补
  `v141-review-01.md`。
- 版本号三处同步：`package.json`、`package-lock.json`、`server/mcpServer.ts`
  的 `serverInfo.version` 均为 `0.141.0`。

- **全链路 `X-Atlas-Request-Id` 与同构 Gate 审计日志**（`server/gate/requestId.ts`、`server/server.ts`）：
  新增 `attachAtlasRequestIdMiddleware`，校验并透传合法的 `X-Atlas-Request-Id`（否则生成随机 16 位 hex）回写响应头，并在 CORS 允许头中补齐 `X-Atlas-Request-Id`；所有 `401`/`403`/`429` 拒绝响应输出同构 `[gate-audit]` JSONL 日志。

## 遗留（未擅改）

- `.env.example` 仍把 `VITE_ATLAS_CANVAS_JS_MODE=unrestricted` /
  `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true` / `ATLAS_CANVAS_JS_UNRESTRICTED=true`
  写成**未注释**的生效行，并把 `ATLAS_CSP_ENFORCE` 注释成「默认全部开放」——
  与本次「默认 sandbox + 强制 CSP」相反。照抄示例部署会把这个修复直接抵消。
  属部署策略选择，未改。
- `state` 帧对 `annotations.acl` 的拦截比 `upsert_ann` 更严：前者禁止非管理员
  新建带 acl 的注释（JSON 比对不一致即拒），后者允许新建。两条路径行为不一致。

---

结论：可发布。四项审计问题都在代码与测试两侧闭环，默认姿态已由「全开放」
反转为 fail-safe；`.env.example` 与本版默认值相反，属部署侧遗留。

- **画布卡片悬停联动高亮**：在 `src/core/graph/rfEdgeBuilder.ts`、`src/canvas/WidgetNode.tsx`、`src/canvas/ControllableEdge.tsx` 与 `src/App.tsx` 中接入节点悬停高亮（区分自身、上游、下游、双向关联节点与连线流光高亮，并柔和压暗无关卡片与连线；无连线孤立卡片不触发全局压暗），新增 `tests/hoverHighlight.test.ts` 单测。
