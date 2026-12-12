# v140 — 数据锁（Pin Data）：冻结卡片数据与输出

> 发布日期：2026-12-13
> 对应版本：`0.140.0`
> 来源：`atlas-hybrid-canvas-v7.zip`（该 zip 的 `package.json` 仍写 `0.135.0`，
> 内容基于 `0.139.0` 之上；版本号由本版补齐）

## Core

- **`dataLocked` 与 `locked` 解耦**：`locked` 是 UI 锁（不可拖拽/缩放/删除），
  `dataLocked` 是数据锁（Pin），冻结本节点的运行时变量与输出，不阻止拖动与交互。
  `BlueprintNode` / `EffectiveBlueprintNode` / `LocalNodePatch` 同时增加该可选字段。
- **脚本可开关**：`dataLocked` 加入 `RESERVED_WIDGET_PROP_VARS`，由
  `extractVarDrivenProps` 解析 `vars.dataLocked`（布尔），因此卡片脚本
  `vars.dataLocked = true` 即可自锁，`false` 解锁。
- **`clearConflictingRuntimeVars` 一并清理**：手动改 title / 尺寸 / 颜色 / `locked`
  时，同样丢弃 runtimeVars 里残留的 `dataLocked` 键，避免脚本旧值把手动状态弹回。
- **传播链路冻结**（`src/core/graph/widgetScriptGraph.ts` 的 `planLiveVarPropagation`）：
  语义传播不再为 `dataLocked` 目标写入 `mergedTargetVars`，`downstreamNodeIds`
  也把这些目标排除，下游不再因上游变化被重跑。
- **执行期短路**（`useWidgetScriptExecution` `executeUnifiedWidgetScript`）：
  `render` / `message` 两类被动触发对 `dataLocked` 节点直接返回 —— 页面载入、
  协作事件、上游链路重跑都不会覆盖冻结值；`click` / `submit` 等显式用户动作保持可用。
- **写入闸门**（`useWidgetLiveInteractions`）：`handleBatchUpdateRuntimeVars`
  对 `dataLocked` 节点丢弃热路径补丁，唯一例外是 `patch.dataLocked === false`
  的解锁请求本身。
- **客户端补漏**（本版新增，zip 未覆盖）：`useCanvasEdgeConnections` 的三处
  直写 `runtimeVars` —— 新建连线、改连/插头接入、拔出悬空 —— 均跳过
  `dataLocked` 目标；否则「拖一条线过去」就能静默覆写已冻结的数据，绕过上面的闸门。

## UI

- **`WidgetNode` 工具栏新增 Pin 按钮**（`Pin` / `PinOff`）：挂在 UI 锁按钮之后，
  开启时高亮为天蓝底，`title` 说明「与位置锁独立、可在脚本用 `vars.dataLocked` 开关」。
  `useCanvasRfNodesSync` 透传 `onToggleDataLock`，`App` 从
  `useWidgetScriptExecution` 取出 `handleToggleDataLock` 后回灌 ctx。

## Tests

- `tests/zonePermissions.test.ts` 追加用例：`runtimeVars.dst.dataLocked = true`
  经 `resolveEffectiveNodes` 生效、`locked` 仍为假，且 `planLiveVarPropagation`
  不得为 `dst` 产出 `mergedTargetVars`、`downstreamNodeIds` 不得含 `dst`。

## Gate

- `changelog` 门禁（`scripts/check-changelog.mjs`）要求的版本文件 + 审查文件 +
  Core/Gate 分章 + 「结论：」在本版一并补齐。
- **门禁脚本不接受 zip 版本**：`scripts/benchmark.ts`（三个 import 指回
  `src/core/` 根）、`scripts/check-gate-boundary.mjs`（`storageRoutes` 指回已删除的
  `server/storageRoutes.ts`）、`scripts/security-mutations.mjs`（`CSP_FILE` 旧路径 +
  靶子写成代码里不存在的 `else mode = …` + 去掉 `skipped > 0` 即失败）三处若按 zip
  覆盖，CI 会绿着失效；本版全部保留现存版本。
- 版本号三处同步：`package.json`、`package-lock.json`、`server/mcpServer.ts` 的
  `serverInfo.version` 均为 `0.140.0`。

## 拒绝

- zip 中 `roomServer` / `server.ts` / `mailboxRoutes` 退回 v139 之前状态（分区 ACL
  的三处服务端强制、admin 角色还原、mailbox 三道路由鉴权全部消失），
  `tests/mailboxTemplate` 同步退回免鉴权签名，`scriptSandbox` 删除 `lib.evalJs`
  的内联黑名单与 4KB 上限，`useRoomCollaboration` 又把 focus effect 塞回
  `setTrustModalState` 的 updater 且仍缺 `peer_focus` 接收端。均保留本仓版本。
- `scripts/{benchmark,check-gate-boundary,security-mutations}`、`package*.json`、
  `server/mcpServer.ts` 为 v135 旧基线，未采纳。

---

结论：数据锁在 Core / UI / 测试三层落地，传播与执行两侧都已冻结，客户端三处
直写 runtimeVars 的旁路一并堵上；zip 里对 v138/v139 修复的七处回退全部拒收。
