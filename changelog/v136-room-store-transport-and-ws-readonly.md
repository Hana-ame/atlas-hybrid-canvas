# v136 — 房间存储/传输/插件目录收口，WS 只读连接服务端强制

> 发布日期：2026-12-12
> 对应版本：`0.136.0`

## Core

- **新增 `src/store/canvasStore.ts`**（147 行）：极简外部 store，只持有 `roomName` 与
  `authCapabilities` 两片状态。`CanvasTopBar`、`App.tsx` 改为订阅它，避免把权限探测结果
  通过 prop 链一路下传；`authCapabilities` 变化按引用比较，未变化时不触发重渲染。
- **新增 `src/core/roomTransport.ts`**（350 行）：把 `blueprint` / `blueprint/publish` /
  `history` / `rollback` 四类房间请求收成一处，统一 `credentials: 'same-origin'`、
  `X-Blueprint-Save-Key` 注入与响应体形状校验（`isPlainRecord` 边界判定）。
- **新增 `src/plugins/builtinPlugins.ts`**（114 行）：内置卡片插件（git_gateway / pdf_viewer /
  pi_agent / api_poller / elyfn_runner）改成「目录注册 + 按房间激活」，不再预挂载；
  切房间时按 LIFO 回收上一房间的渲染器。
- **新增 `server/storage/unifiedStore.ts`**（591 行）：单快照（`atlas-snapshot.json`）+
  追加日志（`atlas-wal.jsonl`）的统一存储驱动，实现 `RoomBlueprintStore` 接口；
  保留从旧 `rooms/` 目录导入的迁移路径，房间键一律经 `normalizeRoomPath` 归一，不做
  用户输入到文件路径的拼接。
- **`server/roomServer.ts`：WS 只读连接记录与写帧拦截**：`RoomMember` 增加 `readOnly` /
  `actor`，`join()` 接收升级阶段判定结果；收到 `state` / `upsert_*` / `delete_*` 且
  连接为只读时回 `{ t: 'error', error: '只读连接无权修改房间状态' }` 并丢弃该帧。
- **`server/gate/index.ts`：WS 升级补房间 ACL**：从升级 URL 解析目标房间
  （`extractRoomPathFromWsPathname`），save key / save cookie 判 admin，
  member cookie 按房间白名单判 `read`/`write` 并下发 `readOnly`；`__rpc__` 通道单独放行。
- **客户端只读态收口**：顶栏在 `caps.probed && !caps.canPublish` 时显示「只读访客 · 登录」
  并禁用保存按钮；`EsmPluginBlock` 在只读访客下停止 `/pi/dsh/api/*` 数据请求并给出可读提示。

## Gate

- **只读不再只是 UI 装饰**：此前游客只读只是前端隐藏按钮，任何人拿 WS 直接发
  `upsert_node` 都能改房间；本版把判定下沉到 `authorizeWsUpgrade` + `roomServer` 写帧拦截，
  UI 与协议两层一致。新增 `tests/roomPermissions.test.ts` 的 Phase 1 用例（真实 HTTP + `ws`
  客户端）覆盖：无凭证升级 401、跨房间 member 403、guest 写帧被拒、只读连接仍可读。
- **变异体校准 + 跳过即失败**（`scripts/security-mutations.mjs`）：v135 重写 CSP 配置级联后，
  `csp-default-enforce` 变异体的 `find` 靶子（`else mode = enforce ? 'enforce' : 'report';`）
  已不存在 —— 脚本此前对「找不到靶子」只 `continue`，于是这条守卫静默失效、CI 仍全绿。
  现在 `find` 重新指向显式配置分支，并把跳过计入失败（`skipped > 0` 直接 exit 1），
  避免下次重构再出现「守卫消失但报通过」。
- **MCP 上报版本**：`serverInfo.version` 同步 `0.136.0`。

## 运行姿态说明（非本版引入，仅记录）

上一版（`1cc4d0a`，已在 `main`）把四类默认值改成「全部开放」，本版沿袭未改：
CSP 默认不发头、画布 JS 默认 `unrestricted`（主线程直跑）、前端默认不走 `/api/proxy`、
`ATLAS_PUBLIC_READONLY` 默认开启（匿名可只读浏览房间）。收紧方式：
`ATLAS_CSP_ENFORCE=true`、`VITE_ATLAS_CANVAS_JS_MODE=sandbox`、`ATLAS_PUBLIC_READONLY=false`。

## 验证

- 本地未执行编译与测试，判定交由 GitHub Actions：`npm run typecheck`、`npm test`、
  `node scripts/security-mutations.mjs`（现在跳过也会红）、`node scripts/check-gate-boundary.mjs`、
  `node scripts/check-changelog.mjs`。
