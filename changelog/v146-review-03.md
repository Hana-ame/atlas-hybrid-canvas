# v146 三轮深度对抗复查（v146-review-03）

> 复查日期：2026-12-21
> 复查范围：状态机数值与原型安全边界、WS 与 HTTP 双端 Zone ACL 闭合性、CRDT 并发竞争与水合去重、纯静态降级探测逻辑

## 结论：三轮对抗复查从安全边界、数值健壮性与并发一致性 3 个维度共抓出 7 项深层缺陷（2 项 Gate 权限绕过 + 5 项 Core 健壮性/并发问题），已全部修复并补充专项回归测试。

## 发现的问题与修复明细

### 1. `[Gate]` `GET /api/rooms/:room/cards/workflow` 绕过 `v139` Zone ACL `canRead` 泄露私有分区输出
- **根因**：`cardHeadlessRunner.ts` 的 `listRoomCardStates` 未接收用户身份，也未调用 `evaluateZoneAccess(...).canRead`，导致非 admin 成员可通过该接口读取 `read: false` 私有分区内卡片的 `title` 与 `workflow.output`。
- **修复**：`listRoomCardStates(roomName, user?)` 增加 `canRead` 过滤，`cardWorkflowRoutes.ts` 传入 `resolveRequestIdentity(req)`。

### 2. `[Gate]` WebSocket `upsert_node` / `state` 帧可绕过 `write: true, run: false` 分区运行锁
- **根因**：`server/roomServer.ts` 在 `upsert_node` 与 `state` 分支仅校验了 `canWrite`，当分区配置为可写但不可运行（`write: true, run: false`）时，客户端可通过 WS 直接篡改 `node.workflow` 诱导 Node Headless Peer 拉起执行。
- **修复**：在 `server/roomServer.ts` 的 `state` 与 `upsert_node` 路径中检测 `workflow` 字段是否变更；若变更则强制追加校验 `canRun`，越权时拒绝写入并回传明确错误。

### 3. `[Core]` `readCardWorkflowState` 遭遇 `NaN` / `Infinity` 产生 `NaN` 退避或无限重试 DoS
- **根因**：`Number("abc")` 经 `Math.min`/`Math.max` 仍为 `NaN`；`maxRetries: Infinity` 或超大整数未设上限，恶意客户端可制造无限重试循环。
- **修复**：新增 `MAX_CARD_RETRIES = 10` 与 `toSafeInt` 有限数夹紧函数，对 `attempt`、`maxRetries`、`retryBackoffMs`、`nextRetryAt`、`updatedAt` 全部执行 `Number.isFinite` 校验与范围收口。

### 4. `[Core]` `collectUpstreamOutputs` 未防护原型污染键
- **根因**：`out` 使用普通对象 `{}` 且直接以 `edge.source` / `edge.targetHandle` 作为属性名赋值，遇到 `__proto__` / `constructor` / `prototype` 存在原型污染风险。
- **修复**：改为 `Object.create(null)` 并显式过滤 `__proto__`、`constructor`、`prototype`。

### 5. `[Core]` `runSingleCard` 未检查 `applySystemNodePatch` 返回值导致 CRDT 竞争落败后仍执行任务
- **根因**：`cardHeadlessRunner.ts` 调用 `bridge.applySystemNodePatch(roomName, runningCard)` 后未判断返回值；若节点在并发瞬间已被更高 `rev` 的取消/编辑覆盖，仍会继续执行 `executor`。
- **修复**：改为 `if (!bridge.applySystemNodePatch(...)) return false;`，CRDT 竞争落败即刻中止。

### 6. `[Core]` `applySystemNodePatch` 广播未合并旧记录 & `getRoomSnapshot` 缺少并发水合去重
- **根因**：`server/roomServer.ts` 的 `applySystemNodePatch` 在 `st.upsert` 字段级 LWW 合并后仍广播入参 `node` 而非合并后的权威节点；`getRoomSnapshot` 未把磁盘水合 Promise 登记到 `hydrationPromises`，并发冷启动可能重复读盘。
- **修复**：`RoomState` 新增 `get(kind, id)` 供 `applySystemNodePatch` 广播合并后的权威节点；`getRoomSnapshot` 复用 `hydrationPromises` 去重。

### 7. `[Core]` 纯静态构建下 `recheckBackendHealth()` 误报 `connected`
- **根因**：当 `VITE_BACKEND_WS_URL` 未配置（`RPC_WS_URL === null`）时，`installMockApi` 恒定走本地浏览器 Mock，但 `recheckBackendHealth()` 仍去探测 `window.location.origin/api/health`，在开发服或同源部署下会误报 `connected` 隐藏降级横幅，在 GitHub Pages 下则多出一次无意义 404 请求。
- **修复**：`RPC_WS_URL === null` 时直接返回 `mode: 'mock'`（`未配置后端地址 (VITE_BACKEND_WS_URL)`），不再误探同源。
