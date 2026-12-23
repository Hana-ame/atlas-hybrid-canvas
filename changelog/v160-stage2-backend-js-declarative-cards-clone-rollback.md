# v160（0.160.0）第二阶段落地：复用 `pi-runner` 原生 `/fn` 通用 JS、声明式卡片体系、单卡局部回退与一键副本房间

> 发布日期：2026-12-23
> 对应版本：`0.160.0`

## 架构决议（Decision）：前后端职责边界与全后端执行

> 状态：已正式拍板（v160 落盘，后续迭代须严格遵守）

1. **前端职责收敛**：前端**只保留画布渲染、组件交互控制与状态显示**，不作为业务逻辑、自定义脚本或 Agent 编排的执行宿主。
2. **全后端执行（通用 JS 复用 `pi-runner` 原生 `/fn`）**：**所有通用 JS 与 `pi-agent` 控制逻辑一律在后端运行**；通用 JS 直接复用 `pi-runner` 原生 `/fn` 功能（`PUT /fn/:folder/:file.js` 部署、`POST /fn/:folder/:fn` 经热池执行并返回结果，已由 `server/upstreamProxy.ts` 在 `/fn/*` 统一反代），**严禁另造 `/run-script` 等特化接口或在 Canvas 服务端重复实现第二套 JS 沙箱**。
3. **唯一前端回退例外（仅限 GitHub Pages）**：仅在无后端服务的 GitHub Pages（`gh-pages`）纯静态演示页面下，保留一次浏览器 Web Worker 的 JS 执行回退以维持离线演示可用；**仅限于此**，不再在前端扩展浏览器端脚本执行器。

## Core（功能 / 运行时 / 路由 / 并发 / 缓存 / 文档）

1. **通用 JS 统一复用 `pi-runner` 原生 `/fn` 能力**：
   - `server/workflow/backendScriptExecutor.ts`：提供基于 `pi-runner` 原生 `/fn` API 的薄适配函数：`parseFnTarget`、`deployFnToPiRunner`（`PUT /fn/:folder/:name.js`，携带 `Bearer <PI_FN_ADMIN_KEY>`）、`invokePiRunnerFn`（`POST /fn/:folder/:name`，携带 `Bearer <PI_FN_EXEC_KEY>` + 原型污染键过滤）、`executeRoomNodeViaPiRunnerFn`（叠加 `v158` 显式 `parentZoneId` Zone ACL `canRun` 与输出冻结锁校验）。
   - `server/workflow/builtinExecutors.ts` & `server/server.ts`：在 `registerBuiltinCardExecutors` 中注册原生 `fn` 执行型控件，使后端 `CardHeadlessRunner` 可直接调度 `pi-runner` 的 `POST /fn/:folder/:fn` 并取回结果；不新增任何 `/run-script` 特化路由。
   - `src/core/runtime/backendScriptClient.ts` & `src/hooks/script/useWidgetScriptExecution.ts`：连接后端且卡片配置了 `fnPath`（`folder/name`）时，直接通过 Canvas 同源反代调用 `POST /fn/:folder/:fn`；仅在无后端的 `gh-pages` 静态演示模式下回退至单次 Web Worker。
2. **声明式卡片体系（JSON Schema 拼装 + 轻量预设）**：
   - 新增纯 TS 零 React 模块 `src/core/runtime/declarativeCardSchema.ts`：定义 `DeclarativeCardSpec`、`compileDeclarativeCardSpec` 及 3 套轻量 JSON 预设（`decl-form-trigger`、`decl-approval-gate`、`decl-metric-monitor`），无需新增重型定制 React 模板即可通过声明式 JSON 编译为标准 `BlueprintNode`。
   - `src/core/boundarySchemas.ts` & `src/core/runtime/agentOps.ts`：新增 `create_declarative_card` 操作并写入 `getAgentToolSchema()`，支持外部 AI Agent / MCP 直接用声明式规格或预设 ID 组装交互卡片。
3. **单卡片局部属性回退 + 一键克隆副本房间试跑（务实替代图结构三路合并）**：
   - `server/storage/storageTypes.ts` & `server/storage/unifiedStore.ts`：在 `RoomBlueprintStore` 新增 `rollbackNodeToVersion(nodeId, version, { fields, actor })`，复用 Per-Room SQLite 历史表仅恢复单张卡片的全部或指定字段，不触碰同房其他卡片、连线与分区。
   - `server/routes/roomRoutes.ts`：新增 `POST /api/rooms/:room/nodes/:nodeId/rollback`（单卡局部回退）与 `POST /api/rooms/:room/clone`（一键将源房间实时快照深拷贝到独立 Per-Room SQLite 副本房间安全试跑，默认防覆写 `409`）。

## Gate（鉴权 / 限流 / CSP / 沙箱 / 输入校验 / 安全边界）

- `parseFnTarget` 严格按 `pi-runner` 命名规范（`/^[a-zA-Z0-9_-]+$/`）校验 `folder/name`，拦截路径穿越；`deployFnToPiRunner` / `invokePiRunnerFn` 均经 `pinnedOutboundRequest` 拦截 3xx 重定向与超大响应，并用 `isSafeVarKey` 过滤返回变量中的原型污染键；`executeRoomNodeViaPiRunnerFn` 强制校验显式 `parentZoneId` Zone ACL `canRun`（拒绝返回 `403`）。
- `compileDeclarativeCardSpec` 强制复用 `controlContractRegistry.validateControlBlocks`，拦截不安全 `javascript:` / 非法媒体 URL。
- `POST /api/rooms/:room/nodes/:nodeId/rollback` 挂接 `writeRoomGuard`；`POST /api/rooms/:room/clone` 强制同时校验源房间 `readRoomGuard` 与目标房间 `applyRoomAuthHeaders` 写权限，防止越权跨房读写或误覆写既有房间。
- `dist-server/server.mjs` 与 `dist-server/mcp-server.mjs` 保持 100% 零 React 依赖；`check-gate-boundary.mjs` 与 `check-architecture-locks.mjs` 全部保持 0 违规、0 环、0 Hub。

## 验证

- `node scripts/check-changelog.mjs`：PASS（`0.160.0` → `v160`）
- `node scripts/check-gate-boundary.mjs`：PASS（`0 violations`）
- `node scripts/check-architecture-locks.mjs`：PASS（`0 violations, 0 runtime cycles, 0 total cycles, 0 hubs`）
- `npm run typecheck`、`VITE_BACKEND_WS_URL=/ws npm run build`、`npm run build:server`、`npm run build:mcp`：全部 PASS
- `npm test`：全量单测与新增 `tests/phase2BackendJsDeclarativeClone.test.ts`（5 项）全绿通过
