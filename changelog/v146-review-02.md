# v146 二轮全量对抗复查（v146-review-02）

> 复查日期：2026-12-21
> 复查范围：全量测试套件（`npm test` 全部 328→329 项用例）、持久层/同步层/边界 Schema 透传检查、路由编码安全与并发重入竞态

## 结论：全量对抗复查共抓出 4 项真实缺陷（1 项全量单测回归 + 1 项路由编码越界 + 1 项 RUNNING 重入竞态 + 1 项浏览器 Mock 异常未捕获），已全部修复并通过全量 329/329 单测、类型检查、Core/Gate 边界检查与三端构建；`card.workflow` 同步/持久层透传已逐项核实无剥离。

## 发现的问题与修复明细

### 1. `[Core]` `installMockApi()` 隐式触发 `/api/health` 导致静态模式单测失败
- **发现方式**：补跑全量 `npm test` 时，`tests/coreTransports.test.ts` 中 `mockApi: installMockApi intercepts /api/* locally in static mode and passes non-/api/ through` 失败（实际拦截到 `['http://localhost:5173/api/health', 'https://example.com/asset.png']`，期望仅透传后者）。
- **根因**：`src/core/net/mockApi.ts` 在 `installMockApi()` 尾部直接调用 `void recheckBackendHealth()`，使安装 fetch 拦截器产生非预期的副作用网络请求。
- **修复**：移除 `installMockApi()` 中的 `void recheckBackendHealth()`；改为在 `src/components/BackendModeBanner.tsx` 的 `useEffect` 挂载时（当 `mode === 'checking'`）触发探测，既保留浏览器 UI 降级横幅，又不污染纯函数/静态测试环境。

### 2. `[Gate]` 非法百分号编码导致静默回落到 `default` 房间或未捕获 `URIError`
- **根因**：
  - `server/server.ts` 注入 `cardWorkflowRoutes` 时把 `safeDecodeRoomParam(raw || '') || ''` 的 `null` 转成空串，随后 `normalizeRoomPath('')` 会把非法编码的房间路径静默回落到 `default` 房间；
  - `server/routes/cardWorkflowRoutes.ts` 与 `src/core/workflow/browserCardRunner.ts` 对 `nodeId` / `room` 直接调用 `decodeURIComponent(...)`，遇到畸形 `%` 编码（如 `%E0%A4%A`）会抛出 `URIError`。
- **修复**：
  - `server/server.ts` 直接透传返回 `string | null` 的 `safeDecodeRoomParam`；
  - `server/routes/cardWorkflowRoutes.ts` 与 `src/core/workflow/browserCardRunner.ts` 统一改用 `safeDecodeNodeId` / `safeDecodeSegment`，对非法编码或空 `nodeId` 明确返回 `400 Bad Request`。

### 3. `[Core]` 对 `RUNNING` 态卡片重复 `trigger` 会覆盖在途执行状态
- **根因**：`server/workflow/cardHeadlessRunner.ts` 的 `triggerCardInRoom` 与 `browserCardRunner.ts` 未拦截 `RUNNING` 态卡片的重复触发，直接覆写为 `PENDING`，与正在执行的后台任务形成竞态。
- **修复**：两处均在进入 `triggerCard` 前拦截 `status === 'RUNNING'`，Runner 返回 `{ changed: false, conflict: true }`，HTTP 控制面与 Mock 路由统一返回 `409 Conflict`。

### 4. `[Core]` 浏览器 Mock 执行器缺少异常捕获
- **根因**：`src/core/workflow/browserCardRunner.ts` 的 `drainBrowserRoom` 直接 `await executeCardInBrowser(...)`，若自定义控件 `execute` 抛异常会中断请求而非写入 `FAILED`/`RETRYING`。
- **修复**：包入 `try/catch`，把抛出的错误转成 `{ ok: false, error }` 交由 `completeCard` 统一流转。

### 5. `[Core]` `card.workflow` 全链路透传核查（已通过，无需修改）
- `src/core/boundarySchemas.ts`：`isVersionedRecord`、`parseWireMessage`、`parsePersistedBlueprintFile` 均原样透传节点对象；
- `server/roomServer.ts`：WS `upsert_node` / `state` 及磁盘/SQLite 持久化不剥离 `workflow`；
- `src/core/sync/remoteBlueprint.ts`（`normalizeBlueprintPayload`）与 `src/core/sync/layeredStore.ts`（`resolveEffectiveNodes`）均通过展开运算符保留顶层 `workflow` 字段。

## 复查后全量验证
- 全量 `npm test`：329 / 329 PASS（0 failed）
- `npm run changelog:check`：PASS
- `node scripts/check-gate-boundary.mjs`：PASS（0 violations）
- `npm run typecheck`：PASS（0 error）
- `npm run build:server` & `npm run build:mcp` & `VITE_BACKEND_WS_URL=/ws npm run build`：全部 PASS
