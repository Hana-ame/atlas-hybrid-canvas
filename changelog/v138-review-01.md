# v138 发布前审查记录

> 审查日期：2026-12-12
> 对应版本：`0.138.0`（`changelog/v138-collaborative-node-focus.md`）

## 审查范围

来源 `atlas-hybrid-canvas-ready-v4.zip`，相对 `origin/main`（`82b3a4b` / `0.137.0`）净结果
7 个文件、+112 行，无新增文件、无删除：

1. `server/roomServer.ts`（+4，`focus_node` 广播）
2. `src/core/boundarySchemas.ts`（+9，`focus_node` 解析）
3. `src/core/sync/roomClient.ts`（+7，`sendFocusNode`）
4. `src/store/canvasStore.ts`（+6，`activeEditingNodeId` / `peerFocusByCid`）
5. `src/components/NodeInspectorPanel.tsx`（+23，上报本端焦点 + 协作提示）
6. `src/hooks/room/useRoomCollaboration.ts`（+31，双向接线 —— 含本版修正）
7. `tests/roomServer.test.ts`（+33，`peer_focus` 广播用例）

zip 中另有 5 个文件与本仓不一致但**故意不采纳**：`scripts/check-gate-boundary.mjs`、
`scripts/security-mutations.mjs`、`scripts/benchmark.ts`、`package.json`、`package-lock.json`
（另加 `server/mcpServer.ts` 的版本字段），原因见下文。

## 审查方法

- 两侧按行尾归一化算 sha1 逐文件比对，先确定 zip 到底改了什么；结果只有 13 个 M、0 新增、0 删除。
- 对 13 个文件逐个 `diff`，区分「本版新功能」与「zip 基线落后于本仓」两类。
- 通读 zip 的 6 个功能文件全文，检查 hooks 调用位置与消息收发闭环（发出 → 服务端 → 接收 → 落地）。
- 核对 `canvasStore` 的 `subscribeSelector` / `setState` 签名与新增字段是否与调用方一致。
- 对新增代码做危险模式扫描，并复核 `check-gate-boundary.mjs` 五条规则涉及的文件未被本次改动触碰。

## 审查发现

### 已确认正确

- [Core] `focus_node` 不落盘：`roomServer` 分支只 `broadcast`，不调 `schedulePersistRoom`，
  也不进 `state.upsert`，因此不会污染 CRDT 的 `rev` 链，也不会让焦点状态被持久化到房间快照。
- [Core] 解析层对 `nodeId` 做了 `MAX_ENTITY_ID_LEN` 截断与空值归一，广播出去的
  `peer_focus.nodeId` 只能是 `string | null`，不存在透传任意载荷的通道。
- [Core] `sendFocusNode` 走 `sendImmediate` 而非 `send`，不进离线队列；重连后的当前值
  由 `useEffect` 在 `roomStatus === 'connected'` 时补发一次，语义正确（焦点是瞬时态，
  补发历史焦点没有意义）。
- [Core] `NodeInspectorPanel` 卸载时先比对 `canvasStore.getState().activeEditingNodeId`
  再置空，避免「切到另一个节点时旧面板的 cleanup 把新焦点抹掉」这个典型顺序错误。
- [Core] 接收端忽略 `cid === selfCid` 的帧，服务端 `broadcast` 本身也排除发送者，两层冗余。
- [Gate] `focus_node` 未加入只读拦截列表是有意的：它不改变房间状态。若后续有人把
  `peer_focus` 扩展成带任意字段的透传，才需要重新评估。

### 本版修正（zip 缺陷）

- [Core] **`useRoomCollaboration.ts` 里的 effect 位置是坏的**：zip 把
  `useEffect(() => {...}, [roomStatus])` 插进了 `mergeTrustEntries` 函数体内、
  `setTrustModalState` 的 updater 回调中间，并留下两行连续 `return { open: true, ... }`。
  这是在 React 状态更新函数里调用 Hook，运行期必触发 hooks 顺序错误，且第二个 `return`
  不可达。已把该 effect 移到 hook 顶层（最后一个 `useEffect` 之后、`return` 之前）。
- [Core] **`peer_focus` 接收端在 zip 里完全缺失**：`peerFocusByCid` 只有读方
  （`NodeInspectorPanel`）没有写方，服务端广播出来后没有任何代码落地，
  UI 的「协作者正在编辑」永远不显示 —— 功能等于空转。已补 `onRemoteMessage`
  里的 `peer_focus` 分支。

### 非阻断问题

- [Core] 协作提示里显示的是 `cid`（如 `alice`），不是显示名 —— 本仓没有房间成员昵称机制，
  沿用现有 `peer_joined` 的 cid 语义，未新增字段。
- [Core] 只读连接（`readOnly`）也能发 `focus_node` 并让其他人看到「正在看这个节点」。
  不影响数据安全，但语义上略微高估了游客的参与度；若在意，可把 `focus_node`
  也加进只读拦截列表。
- [Core] `peer_left` 目前没有清理 `peerFocusByCid` 中对应 cid 的条目，成员离开后
  该节点上可能残留「协作者正在编辑」直到自己断开房间。属既有缺口（`peer_left`
  在本仓本来就没有消费方），本版未扩大到成员生命周期。
- [Gate] 运行姿态沿袭前两版（CSP 默认不发头、画布 JS 默认 `unrestricted`、
  `ATLAS_PUBLIC_READONLY` 默认开），本版未改。

### 阻断问题

- 无。

## 验证记录

- 本地未执行 `npm run typecheck` / `npm test` / `security-mutations.mjs` /
  `check-gate-boundary.mjs`，按项目约定交由 GitHub Actions 判定。CI 覆盖：
  `npm run typecheck`、`npm test`（含新增 `focus_node` 广播用例，以及
  `tests/modularArchitecture.test.ts`、`tests/uiComponents.test.ts` 的渲染断言）、
  `scripts/security-mutations.mjs`（跳过即失败）、`scripts/check-gate-boundary.mjs`、
  `scripts/check-changelog.mjs`（本文件 Core/Gate 与 `[Gate]`/`[Core]` 标注、「结论：」）。

## 结论：可发布（以 CI 全绿为准）
