# v146 四轮深度对抗复查（v146-review-04）

> 复查日期：2026-12-21
> 复查范围：LIFO 契约栈安全继承、异步执行中删卡一致性、HTTP 发布/Agent Ops 写入后的调度唤醒路径、零 React/零 `elyfn` 隔离与依赖环检查

## 结论：四轮对抗复查再抓出 3 项高隐蔽性缺陷（1 项 Gate LIFO 安全校验屏蔽 + 2 项 Core 异步生命周期/唤醒缺口），已全部修复并补充回归测试；随后进行第五轮零发现收敛审计（见文末收敛核验）。

## 发现的问题与修复明细

### 1. `[Gate]` `controlContractRegistry` 仅注册 `execute` 时静默屏蔽内置 `validate` 安全校验
- **根因**：`getControlContract` 只取 LIFO 栈顶元素；若插件为内置控件（如 `image` / `pdf` / `api_poller`）叠加注册仅含 `{ execute }` 的契约，栈顶元素缺少 `validate`，会导致 `validateControlBlock` 跳过底层内置 URL 安全校验。同理，仅注册 `{ validate }` 也会屏蔽底层 `execute`。
- **修复**：`src/core/runtime/controlContractRegistry.ts` 中 `validateControlBlock` 与 `getControlExecutor` 均改为沿 LIFO 栈自顶向下独立查找首个定义对应钩子的契约条目。

### 2. `[Core]` 卡片执行期间被删除后可能复活为幽灵节点并误触发下游
- **根因**：`server/workflow/cardHeadlessRunner.ts` 在 `executor` 返回后回读快照时使用 `afterGraph.nodes[nodeId] ?? runningCard`；若卡片在执行期间已被用户删除，该回退会继续调用 `completeCard` 写回节点并推进下游。
- **修复**：`afterGraph.nodes[nodeId]` 不存在或为 `danglingPlug` 时直接返回，放弃写回与下游推进。

### 3. `[Core]` `syncPublishedBlueprint` 未唤醒 `CardHeadlessRunner`
- **根因**：HTTP `/api/rooms/:room/blueprint/publish`、Agent Ops 或版本回档调用 `roomServer.syncPublishedBlueprint` 替换房间快照后，未触发 `onRoomMutation`，导致通过 HTTP/Agent 写入的 `PENDING` 卡片不会自动拉起执行。
- **修复**：在 `server/roomServer.ts` 的 `syncPublishedBlueprint` 尾部补齐 `onRoomMutation?.(roomName)`。

## 第五轮零发现收敛审计
对 `v146` 全部新增与修改文件（状态机核心、Node Headless Peer、Browser Mock Runner、HTTP 路由、RoomServer 桥接、契约注册表、降级横幅）再次逐文件核查：
- 依赖环检查（`src/` 全量静态 import 图）：`0 cycles`；
- 服务端零 React / 零 `elyfn` 执行器隔离：`dist-server/server.mjs` 与 `dist-server/mcp-server.mjs` 0 违规；
- 全量单元测试：`npm test` 334 / 334 PASS（含静态红线脚本 `scripts/check-architecture-locks.mjs` + 真实 HTTP/WS 活体端到端锁 `tests/newArchitectureLocks.test.ts`，双层接入 `.github/workflows/ci.yml`）（0 fail）；
- 未发现任何新的功能、并发、安全或回归缺陷，本轮对抗审计收敛结束。
