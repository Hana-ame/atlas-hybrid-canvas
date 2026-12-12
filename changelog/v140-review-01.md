# v140 发布前审查记录

> 审查日期：2026-12-13
> 对应版本：`0.140.0`（`changelog/v140-pin-data-lock.md`）

## 审查范围

来源 `atlas-hybrid-canvas-v7.zip`，相对 `origin/main`（`ca8968b` / `0.139.0`）净结果
9 个文件、+94/−7（另有一处本事后补的旁路修复）：全部为修改，无新增/删除。

- 采纳：`src/core/types.ts`、`src/core/graph/widgetScriptGraph.ts`、
  `src/core/sync/layeredStore.ts`、`src/canvas/WidgetNode.tsx`、`src/App.tsx`、
  `src/hooks/canvas/useCanvasRfNodesSync.ts`、
  `src/hooks/script/useWidgetLiveInteractions.ts`、
  `src/hooks/script/useWidgetScriptExecution.ts`、`tests/zonePermissions.test.ts`。
- 本版自行修改：`src/hooks/canvas/useCanvasEdgeConnections.ts`（数据锁旁路）。

zip 中另有 12 个文件与本仓不一致且**不采纳**（归属见下表标签）：

| 文件 | 归属 | 问题 |
|---|---|---|
| `server/roomServer.ts` | [Core] | 删掉分区 ACL 的 `upsert_node` 角色还原、`upsert_ann` 分区自改拦截、`delete_node`/`delete_ann` 写锁强制（v139 加固全丢） |
| `server/server.ts` | [Core] | `registerMailboxRoutes` 退回两参调用，三道路由鉴权依赖消失 |
| `server/routes/mailboxRoutes.ts` | [Core] | `GET/POST/DELETE /api/mailbox` 退回零鉴权（匿名可读、可写、可清空） |
| `tests/mailboxTemplate.test.ts` | [Core] | 同步退回免鉴权签名 |
| `src/core/scriptSandbox.ts` | [Core] | 删除 `lib.evalJs` 内联黑名单与 4KB 上限（worker 内 `new Function`，外层校验看不见） |
| `src/hooks/room/useRoomCollaboration.ts` | [Core] | focus effect 又插回 `setTrustModalState` 的 updater（hooks 违规 + 双 return），且仍缺 `peer_focus` 接收端 |
| `scripts/benchmark.ts` | [Gate] | 三个 import 退回 `src/core/` 根路径（v137 重组后已迁走） |
| `scripts/check-gate-boundary.mjs` | [Gate] | `storageRoutes` 指回已删除的 `server/storageRoutes.ts` |
| `scripts/security-mutations.mjs` | [Gate] | `CSP_FILE` 退回旧路径、靶子换成代码里不存在的 `else mode = …`、去掉 `skipped > 0` 即失败 |
| `package.json` / `package-lock.json` / `server/mcpServer.ts` | [Gate] | 版本退回 `0.135.0` |

zip 还缺 `changelog/v136…v139` 共 8 个文件（基线在 v135 之后就没再跟进），保留本仓现有文件。

## 审查方法

`git init` + `core.autocrlf=input` 对 zip 全部 454 个文件建索引取 blob 哈希，
与本仓 462 个 tracked 文件逐路径对撞，先定位 M/A/D，再对每个差异文件做去行尾 diff，
据内容而非时间戳判断新旧。差异 21 个文件、缺失 8 个，其中 9 个采纳、12 个拒收。

## 功能审查

- `dataLocked` 语义闭环：类型 → `vars` 驱动 → effective 解析 → 传播计划 → 执行短路
  → 热路径闸门 → UI 按钮 → 测试断言，逐层核对引用均存在（`onToggleDataLock`
  在 `WidgetNodeData` 上为可选，`useCanvasRfNodesSync` 透传，`App` 从
  `useWidgetScriptExecution` 解构）。`upsert_node` 走 `isVersionedRecord` 宽松校验，
  `dataLocked` 不会被边界 schema 剥掉。
- 语义边界：`click` / `submit` / `varsChanged` 对锁定节点仍然可执行，符合
  「冻结被上游/被动事件覆写，不冻结显式操作」的设计；`locked` 与 `dataLocked` 互不影响。

## 遗留（未擅改）

1. **[Core] 脚本 `widgets.remove` 可删除任意节点，不校验 `locked` / `dataLocked`**：
   `useWidgetScriptExecution` 的 `op.op === 'remove'` 直接进 `batchNodeIdsToRemove`。
   这是 `locked` 上线时就存在的洞，非本版引入，属产品决策（脚本能否拆别人的卡片）。
2. **[Core] 旁路修复仅覆盖客户端**：`upsert_node` 由远端广播来的节点整条记录覆盖，
   若对端未携带 `dataLocked`，本端 Pin 状态在协同房间内会丢失 —— 与 `locked`
   现状一致（两者都只存在本地 `nodePatches` 里）。
3. [Core] `WidgetNode` 工具栏已有 7 个按钮，Pin 加入后小尺寸卡片上更拥挤。

---

结论：可发布。数据锁功能完整、传播与执行两侧均已冻结，客户端三处直写
`runtimeVars` 的旁路已补齐；zip 对 v138/v139 的七处回退与三处门禁旧基线全部拒收。
