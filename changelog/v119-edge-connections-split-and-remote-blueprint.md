# Changelog — atlas-hybrid-canvas v119 (2026-12-03)

## 1. 摘要
基于 `91380f8`（`v118-ci-split-repair.md`）的强类型 `canvasCtx.ts` 契约，将 `src/App.tsx` 中 370 行连线校验/重连/悬空插头/边变更逻辑拆出为独立 Hook `src/hooks/useCanvasEdgeConnections.ts`（`App.tsx` 从 1,898 行降至 1,541 行），并落地 `?blueprint=https://raw.githubusercontent.com/...` 远端蓝图安全加载模块与单测。

## 2. 架构拆分与新增能力
- **强类型契约拆分 `useCanvasEdgeConnections` (`src/hooks/canvasCtx.ts`, `src/hooks/useCanvasEdgeConnections.ts`, `src/App.tsx`)**：
  - 在 `src/hooks/canvasCtx.ts` 新增 `CanvasEdgeConnectionsCtx`（继承 `CanvasNodeOpsCtx`，补齐 `buildEdgeSnapshots`、`buildPeerSnapshots`、`handleRemoveDanglingPlug`、`setEditingEdgeLabelId`、`setSelectedEdgeIds`），零 `any`、零单体 import 头复制。
  - 将 `validateConnectionByWidgets`、`onConnect`、`onReconnectStart`、`onReconnect`、`onReconnectEnd`、`onEdgesChange` 整体迁入 `src/hooks/useCanvasEdgeConnections.ts`，并清理 `App.tsx` 中已不再使用的对应 import。
  - `tests/modularArchitecture.test.ts` 同步增加对 `useCanvasEdgeConnections.ts` 与 `remoteBlueprint.ts` 的架构锁测。
- **远端 `?blueprint=` 安全加载 (`src/core/remoteBlueprint.ts`, `src/hooks/useBlueprintIO.ts`, `tests/remoteBlueprint.test.ts`)**：
  - 强制 HTTPS、禁凭据/localhost/IP/未授权域名、在 `new URL()` 归一化前拦截原始 `..`/`%2e%2e` 路径穿越（默认白名单 `raw.githubusercontent.com`、`gist.githubusercontent.com`）。
  - 强制 `redirect: 'error'`、`credentials: 'omit'`、15s 超时与 2 MiB 双重大小上限；过滤 `__proto__`/`prototype`/`constructor` 原型污染键。
  - 与本地 JSON 导入共用 `applyImportedBlueprint`，所有远端蓝图必经 `auditBlueprintScripts` 锁死未信任脚本并弹出 `ScriptTrustModal`。

## 3. 新增与变更文件
- 新增：`src/hooks/useCanvasEdgeConnections.ts`、`src/core/remoteBlueprint.ts`、`tests/remoteBlueprint.test.ts`、`changelog/v119-edge-connections-split-and-remote-blueprint.md`
- 修改：`src/hooks/canvasCtx.ts`、`src/App.tsx`、`src/hooks/useBlueprintIO.ts`、`tests/modularArchitecture.test.ts`

## 4. 部署配置说明（CSP）
- 启用 `?blueprint=https://raw.githubusercontent.com/...` 时配置现有环境变量：
  `ATLAS_CSP_CONNECT_SRC=https://raw.githubusercontent.com,https://gist.githubusercontent.com`

## 5. 静态审计与验证记录
- 零 `any` 审计：`canvasCtx.ts`、`useCanvasEdgeConnections.ts`、`remoteBlueprint.ts`、`useBlueprintIO.ts` 全部零 `any`。
- 括号配平与锁测审计：全部改动文件 `{}`/`()`/`[]` 严格配平，`inlineLabelIndependent.test.ts` 与 `modularArchitecture.test.ts` 源码断言全部满足。
- 运行时单测（Node v18.20.4）：`remoteBlueprint.ts` 4/4 运行时测试通过（含真实 `gongwen-room.blueprint.json` 载荷解析）。
- **宿主机最终验证命令**（沙箱无 `node_modules`/`tsc`）：
  `npm run typecheck && npm test && npm run build && npm run test:mutation`

## 6. 遗留与后续
- `App.tsx` 剩余 ~1,541 行中的 chunk/LOD 节点增量同步（`rfNodes` / `rfEdges` / `onNodesChange`）可在宿主机 `tsc` 跑绿 v119 后，按同样 `canvasCtx.ts` 模式继续拆为 `useCanvasFlowSync.ts`。

## 7. 预期问题与注意事项
- **CSP 拦截与非直链被拒**：默认 `connect-src` 仅含 `'self'`，未配置 `ATLAS_CSP_CONNECT_SRC=https://raw.githubusercontent.com,https://gist.githubusercontent.com` 时浏览器会直接拦截 `?blueprint=` 请求；同时 `fetchRemoteBlueprint` 强制 `redirect: 'error'`，传入 `github.com/.../blob/...` 或 302 短链会被主动拒绝，必须使用 `raw.githubusercontent.com` 直链。
- **`?blueprint=` 与协同房间时序竞争**：`useBlueprintIO` 在挂载 `useEffect` 中异步拉取远端蓝图并写入本地视图、清空 `overlay`；若 URL 同时带协同房间路径，WebSocket 首帧与远端蓝图拉取存在先后覆盖竞争，且远端蓝图不会自动覆写服务端房间（审阅脚本后需手动点「保存」）。
- **编译与类型边界**：沙箱无 `node_modules`/`tsc`，覆盖至 `91380f8` 后须在宿主机执行 `npm run typecheck && npm test && npm run build && npm run test:mutation` 兜底；另 `src/App.tsx` 第 114–116 行残留 3 个 `91380f8` 原有未使用类型导入（`EdgeSnapshot`、`PeerWidgetSnapshot`、`ScriptTriggerEvent`），当前 `tsconfig.json` 未开 `noUnusedLocals` 不会报错，后续收紧严检时清理即可。
