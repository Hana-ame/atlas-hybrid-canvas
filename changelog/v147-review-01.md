# v147 架构与安全审查（v147-review-01）

> 审查日期：2026-12-22
> 审查范围：`CardWorkflowBar.tsx`、`WidgetNode.tsx`、`browserCardRunner.ts`、`App.tsx`、`cardHeadlessRunner.ts`、`builtinExecutors.ts`、`check-architecture-locks.mjs` 与全量 335 项单测

## 结论：v147 四项补齐（P0 UI 闭环与静态实时刷新、P1 真实内置执行器与滑动并发槽位池、P2 注释清理与 CI 锁增强）均符合 v139–v146 Last-One-Wins 架构基线；审查中同步修复了 `check-architecture-locks.mjs` 里 `WidgetNode.tsx` 路径误写导致遗留 `entity.buttons` 门禁空跑的问题，全量 335/335 单测与三端构建全部通过。

## 审查要点与问题修复

### 1. `[Gate]` 修复 `scripts/check-architecture-locks.mjs` 中 `WidgetNode.tsx` 路径偏差
- **发现**：前版脚本检查的是 `src/canvas/nodes/WidgetNode.tsx`（不存在），导致 `entity.buttons` 回退拦截实际未命中真实的 `src/canvas/WidgetNode.tsx`。
- **修复**：已更正为 `src/canvas/WidgetNode.tsx`，并补齐对 `src/canvas/CardWorkflowBar.tsx` 与 `server/workflow/builtinExecutors.ts` 的锁定。

### 2. `[Gate]` 核验 `builtinExecutors.ts` 的 SSRF、LIFO 安全校验继承与零 React 隔离
- `api_poller` 强制经 `validateProxyTargetUrl` + `pinnedOutboundRequest`，单测已验证 `http://127.0.0.1:8080/secret` 被拦截并落入 `FAILED`；
- 因 `controlContractRegistry` 已在 v146-review-04 改为 LIFO 栈独立查找，注册 `execute` 不会屏蔽 `api_poller` 原有的 `validate` URL 安全校验；
- `dist-server/server.mjs` 与 `dist-server/mcp-server.mjs` 经构建校验保持零 React 导入。

### 3. `[Core]` 核验滑动并发槽位池与静态模式实时订阅无竞态与内存泄漏
- `cardHeadlessRunner.ts` 的 `roomInFlight` 在每张卡片 `finally` 中清理并在集合清空时删除房间键，无内存泄漏；单测验证 `slowA`（120ms）在 `RUNNING` 期间后触发的 `fastB`（10ms）先完成，彻底消除队头阻塞；
- `App.tsx` 订阅 `subscribeMockRoomBlueprint` 在 `roomName` 变更或卸载时自动取消订阅，避免跨房间误合并。

### 4. `[Core]` 审查拦截滑动并发槽位池在 CRDT 拒绝写入时的空转死循环
- **发现**：初版滑动槽位池在 `runSingleCard` 的 `.finally()` 中无条件调用 `scheduleDrain(roomName)`；当 `applySystemNodePatch` 因 CRDT 竞争拒绝写入返回 `false` 时（被 `v146-review-03` 回归用例抓出），会立即重复拉起同一张卡片导致死循环。
- **修复**：改为仅当 `runSingleCard` 返回 `progressed === true` 时才触发下一轮 `scheduleDrain(roomName)`，彻底消除空转。
