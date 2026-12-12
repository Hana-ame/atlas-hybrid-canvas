# v138 — 协同节点焦点：谁在编辑同一个节点

> 发布日期：2026-12-12
> 对应版本：`0.138.0`
> 来源：`atlas-hybrid-canvas-ready-v4.zip`（该 zip 的 `package.json` 仍写 `0.135.0`，
> 内容基于 `0.137.0` 之上；版本号由本版补齐）

## Core

- **新增 `focus_node` / `peer_focus` 协议帧**：`RoomWireMessage` 增加
  `{ t: 'focus_node'; nodeId: string | null }`（本端上报）与
  `{ t: 'peer_focus'; cid: string; nodeId: string | null }`（服务端广播）。
  `boundarySchemas.parseWireMessage` 增加 `focus_node` 分支：`nodeId` 走
  `MAX_ENTITY_ID_LEN` 截断，空串 / null / undefined 一律归一为 `null`（表示放弃焦点）。
- **`server/roomServer.ts`：`focus_node` 只做转发不落盘**。收到后广播
  `{ t: 'peer_focus', cid: <发送者>, nodeId }` 给同房间其他连接，不写房间状态、
  不触发 `schedulePersistRoom`、不进 CRDT 版本链 —— 焦点是瞬时 UI 状态，不该产生 rev。
- **`CollaborativeRoomClient.sendFocusNode(nodeId)`**：走 `sendImmediate` 直发，
  不进离线队列（重连后由调用方补发当前值），避免断线期间堆积一堆过期焦点帧。
- **`canvasStore` 新增两片状态**：`activeEditingNodeId`（本端正在检查面板里打开的节点）
  与 `peerFocusByCid`（远端 cid → nodeId）。`shallowChanged` 同步纳入，二者变化才触发重渲染。
- **`NodeInspectorPanel` 上报本端焦点**：面板打开节点时写 `activeEditingNodeId`，
  卸载时仅当值仍属于自己才清空（避免关旧面板把新面板的值抹掉）。
- **`useRoomCollaboration` 双向接线**：连上房间时先补发当前 `activeEditingNodeId`，
  再用 `canvasStore.subscribeSelector` 订阅后续变化；断开时清空 `peerFocusByCid`。
  收到 `peer_focus` 时按 cid 写入 / 删除 `peerFocusByCid`，并忽略自己发的帧。
- **面板提示**：`peerFocusByCid` 里命中当前节点时，面板顶部显示
  「协作者（cid）正在编辑此节点，同字段后写会覆盖先写，请避免同时修改同一脚本」。

## Gate

- **focus 帧不携带写入能力**：`focus_node` 不在 `roomServer` 的只读拦截列表里
  （它不改房间状态，游客上报只会让别人看到「有人在看这个节点」），但同样不能被当作
  写操作利用 —— 广播出去的是固定形状的 `peer_focus`，`nodeId` 已被解析层截断，
  不存在把任意载荷透传给其他客户端的通路。
- **拒绝采纳 zip 的三处门禁回退**：`scripts/check-gate-boundary.mjs`（`storageRoutes`
  路径退回 `server/storageRoutes.ts`）、`scripts/security-mutations.mjs`（`CSP_FILE`
  退回旧路径、变异靶子换成不存在的 `else mode = ...`、且去掉 `skipped > 0` 即失败）、
  `scripts/benchmark.ts`（三个 import 退回 `src/core/` 根）。全部保留 v137 版本。
- **修正 zip 里写坏的 Hook**：`useRoomCollaboration.ts` 的 `focus_node` effect 被插进了
  `mergeTrustEntries` 内部（`setTrustModalState` 的 updater 里调 `useEffect`，
  并留下两个连续 `return`），既违反 hooks 规则也不可能执行。本版把它移到 hook 顶层，
  并补上 zip 缺失的 `peer_focus` 接收端 —— 否则 UI 提示永远为空、功能等于空转。

## 验证

- 本地未执行编译与测试，判定交由 GitHub Actions：`npm run typecheck`、`npm test`、
  `node scripts/security-mutations.mjs`、`node scripts/check-gate-boundary.mjs`、
  `node scripts/check-changelog.mjs`。
- 新增 `tests/roomServer.test.ts` 用例：两个真实 `ws` 客户端进同一房间，
  A 发 `focus_node`，断言 B 收到 `peer_focus` 且 `cid` / `nodeId` 与发送方一致。
