# v160 代码与架构评审记录

- [Core] 核验 `server/workflow/backendScriptExecutor.ts`、`server/workflow/builtinExecutors.ts` 与 `src/core/runtime/backendScriptClient.ts`：通用 JS 已完全收口至 `pi-runner` 原生 `/fn` 功能（`PUT /fn/:folder/:file.js` + `POST /fn/:folder/:fn`），无任何 `/run-script` 特化接口或重复沙箱；前端仅保留画布渲染、组件控制与状态显示，`gh-pages` 静态演示保留唯一 Web Worker 回退。
- [Core] 核验 `src/core/runtime/declarativeCardSchema.ts` 与 `src/core/runtime/agentOps.ts`：`create_declarative_card` 纯 TS 零 React 编译为标准 `BlueprintNode`，支持轻量预设复用与字段覆写。
- [Core] 核验 `server/storage/unifiedStore.ts` 与 `server/routes/roomRoutes.ts`：`rollbackNodeToVersion` 仅恢复目标卡片指定属性且不影响同房其他卡片；`/api/rooms/:room/clone` 将源房间实时快照隔离克隆至独立 Per-Room SQLite 副本并默认拒绝覆盖已有房间（409）。
- [Gate] 核验权限与安全边界：`parseFnTarget` 严校目录/函数名、`pinnedOutboundRequest` 拦截 3xx 与超大响应、`isSafeVarKey` 过滤原型污染键、`executeRoomNodeViaPiRunnerFn` 强校 Zone ACL `canRun`（显式 `parentZoneId` 优先）与输出冻结锁；`declarativeCardSchema` 强制经 `validateControlBlocks` 拦截危险 URL；`/clone` 双侧校验源房读权限与目标房写权限；全仓 `check-gate-boundary` 0 违规、`check-architecture-locks` 0 环 0 Hub、`dist-server` 0 React 污染。

结论：通过，第二阶段（v160）四项核心能力（复用 `pi-runner` 原生 `/fn` 通用 JS、声明式卡片体系、单卡局部回退、一键副本房间）及全部静态门禁与回归测试均已闭环。
