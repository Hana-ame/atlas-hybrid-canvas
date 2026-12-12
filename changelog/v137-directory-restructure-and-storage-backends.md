# v137 — 目录按域重组、大文件拆分、存储后端预备

> 发布日期：2026-12-12
> 对应版本：`0.137.0`
> 来源：`atlas-hybrid-canvas-restructured-v3.zip`（该 zip 的 `package.json` 仍写 `0.135.0`，
> 内容实际基于 `0.136.0` 之上，版本号由本版补齐）

## Core

- **`src/core/` 按域分目录**：`graph/`（chunkManager、chunkTileCache、edgeGraph、edgePath、
  placement、rfEdgeBuilder、semanticFlow、viewportCulling、widgetScriptGraph）、`media/`
  （mediaHelper、pdfHelper、pdfClientUnpack）、`net/`（apiClient、apiCore、apiPoller、
  blockUrlSafety、httpButton、mockApi、piMuxStream、rpcBinaryFrame、rpcClient、storageClient、
  urlSafety）、`runtime/`（agentOps、agentOpsSupport、canvasHost、runtimeConfig、scriptAudit、
  scriptExecutors）、`sync/`（crdt、idbStorage、layeredStore、remoteBlueprint、roomClient、
  roomPath、roomTransport、webrtcMesh）、`templates/`（builtinTemplates、cheatsheetScript、
  customTemplatesStore、piWorkflowTemplates、seedBlueprint、widgetTemplates、`seed/` 三份
  种子数据）。根目录只留真正跨域的原语（`types`、`boundarySchemas`、`scriptSandbox`、
  `taskList`、`theme`、`widgetNodeUtils`）。
- **`src/canvas/` 按卡片类别分目录**：`blocks/controls/`、`blocks/integrations/`、
  `blocks/media/`，并新增 `blocks/registry/`（`shared.tsx` + `basicBlocks` / `controlBlocks` /
  `integrationBlocks` / `mediaBlocks` 四组渲染器）。`contentBlockRegistry.tsx` 从 739 行降到
  57 行，只负责按类别汇总；渲染实现搬到 registry 各组，新增卡片不再往单文件里堆。
- **`src/hooks/` 按用途分目录**：`canvas/`（拖拽、连线、节点操作、快捷键、工具条状态、
  UI 状态、RF 节点投影、工作区绑定、主题）、`room/`（后端保存、覆盖层同步、协同、URL 同步、
  版本历史）、`script/`（蓝图历史/IO、模板实例化、按钮执行器、实时交互、脚本执行）。
  `App.tsx` 从 1155 行降到 841 行，抽出 `useCanvasRfNodesSync`（RF 可见节点投影
  与防闪烁拖拽提交）与 `useWorkspaceBindings`（`workspaceUi` / `workspaceActions` 组装）。
- **`PiAgentBlock` 拆分**（971 → 811 行）：配置面板拆到 `blocks/integrations/PiAgentConfigPanel.tsx`，
  消息整形与流解析拆到 `piAgentHelpers.ts`。
- **`server/` 按职责分目录**：`gate/`（authRoutes、authSession、roomPermissions、trustedProxy、
  `index.ts`）、`security/`（contentSecurityPolicy、proxySecurity）、`storage/`（fileStore、
  s3StorageClient、unifiedStore、新增 sqliteBackend）、`net/`（新增 pinnedOutbound）、
  `routes/`（agentRoutes、roomRoutes、storageRoutes）。`server.ts` 从 823 行降到 673 行，
  改为只做接线。
- **新增 `server/net/pinnedOutbound.ts`**（192 行，从 `server.ts` 抽出）：先 `dns.lookup({all:true})`
  校验全部解析结果非内网/保留地址，再用自定义 `lookup` 把 TCP 连接钉死在已校验 IP 上，
  消除 DNS rebinding 的二次解析窗口；保留 TLS SNI 与 `Host` 头，不跟随 3xx，流式累计
  字节并在超限时立刻销毁连接。
- **新增 `server/storage/sqliteBackend.ts`**（437 行）：原生 SQLite WAL 后端，自动适配
  Node 22.5+ 内置 `node:sqlite` 与 `better-sqlite3`，建 `rooms` / `room_history` /
  `room_members` / `meta` 四表并开 `journal_mode = WAL`、`synchronous = NORMAL`，
  对外暴露与 WAL-JSONL 引擎一致的 `AtlasUnifiedStore` 契约。**本版未接线**，
  仅在 `tests/unifiedStore.test.ts` 里校验 DDL 形状。
- **`unifiedStore` +143 行**：补 `summarizeNodeDiff`（版本历史里给出节点级增删改摘要）
  与注册器 `cachedCount` / `listPersistedRooms` 的兼容层。
- **新增 `ATLAS_STORAGE_ENGINE` 开关**（`unified` 默认 / `file`）：`server.ts` 据此选择
  unified 注册器或传统单房 JSON 注册器，`.env.example` 已补说明。
- **新增自定义模板持久化**：`templates/customTemplatesStore.ts` 走 IndexedDB
  （`atlas-hybrid-custom-templates-v1`），读写都做形状过滤，不直接把反序列化结果当模板用。

## Gate

- **删掉三条 re-export 壳**：`server/authSession.ts`、`server/trustedProxy.ts`、
  `server/routes/authRoutes.ts` 原本只有一行 `export * from './gate/...'`。删除后权限实现
  只剩 `server/gate/` 一处，不存在「改了一条 import 路径就绕过门禁」的双入口。
- **`check-gate-boundary.mjs` 跟随新路径**：`server/storageRoutes.ts` →
  `server/routes/storageRoutes.ts`。若不改，脚本 `readFileSync` 直接抛异常，CI 会红在
  「找不到文件」而不是「违规」。
- **变异体脚本路径同修**：`scripts/security-mutations.mjs` 的 `CSP_FILE` 指向
  `server/security/contentSecurityPolicy.ts`（CSP 文件本次只做位置迁移，内容零改动）。
- **拒绝 zip 里的门禁回退**：zip 的 `security-mutations.mjs` 把 v136 定下的
  「`find` 未命中即失败」改回了静默 `continue`，且 `find` 靶子写成
  `else mode = enforce ? 'enforce' : 'report';` —— 与实际代码
  `else if (rawEnforce !== '') mode = enforce ? 'enforce' : 'report';` 不匹配，
  等于变异体必然跳过、守卫失效但 CI 全绿。本版保留 v136 的 `skipped > 0` 即 exit 1，
  靶子仍指向实际分支。
- **`scripts/benchmark.ts` 的 import 跟随重组**：`chunkManager` / `viewportCulling` →
  `src/core/graph/`，`agentOps` → `src/core/runtime/`。基准脚本不在 CI 内，但留着旧路径
  等于 `npm run bench` 一起废掉。

## 验证

- 本地未执行编译与测试，判定交由 GitHub Actions：`npm run typecheck`、`npm test`、
  `node scripts/security-mutations.mjs`、`node scripts/check-gate-boundary.mjs`、
  `node scripts/check-changelog.mjs`。
- 静态核对：五个 gate 边界文件（`routes/agentRoutes`、`routes/roomRoutes`、`roomServer`、
  `routes/storageRoutes`、`server`）逐条 grep 禁止模式，0 命中；旧模块路径引用扫描仅剩
  注释文字。
