# v126 二次审查（修复测试签名阻断项）

## 发现与修复

- **阻断项（已修复）**：`tests/roomServer.test.ts` 新增的 WS 握手 `resolveClientIp` 回归用例误将对象 `{ rpcHandler }` 作为第 2 参数传给 `attachRoomServer`，而 `server/roomServer.ts:255-262` 仅接受位置参数 `(httpServer, wsPath = '/ws', rpcHandler?, ...)`，会导致 `tsc --noEmit` 报错与运行时 `wsPrefix.endsWith('/')` 抛出 `TypeError`。
- **修复内容**：已改为位置参数 `attachRoomServer(server, '/ws', async (frame) => { ... })`，与同文件第 458 行调用方式完全对齐。
- **其余校验**：核对 `Client` 构造、`new WebSocket(url, { headers })`、`client.send` / `client.waitFor` / `client.close` 签名均与现有 `tests/roomServer.test.ts` 一致。

## 结论：可发布

阻断项已消除。因离线环境不含 `node_modules`，`npm run typecheck && npm test` 仍需在目标环境或 CI 中复验。
