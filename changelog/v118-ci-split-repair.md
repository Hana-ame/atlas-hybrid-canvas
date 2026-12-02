# atlas-hybrid-canvas v118 CI 红转绿：拆分收尾与接线补齐 Changelog

> 日期：2026-12-03

## 1. 要求（Requirements）
1. 修复 main 上持续变红的 CI（`Typecheck, Test & Build` 与 `Deploy to GitHub Pages`），恢复 v117 拆分前的绿色基线。
2. 修复必须落在「拆分没做完」的部分，不得回滚 v117 的审计整改（服务端鉴权加固、协同推送、路由拆分）。
3. 拆分后代码要保住不变量：协同推送不能因为拆分变成哑巴，源码级锁测要跟着代码搬家而不是被删掉。

## 2. 针对要求怎么做（Design & Plan）
- 先按错误码分类（146 条）：`TS2304` 未定义符号 39 条、隐式 `any` / `unknown` 102 条、其余 5 条。
- 根因三条，逐条治：
  1. 四个 hook 与三个路由文件的文件头被整段替换成了单体版 import 头，且在 `Zap,` 之后被截断（`import { ..., Zap,` 直接接下一行 `import`），产生首屏语法错；
  2. `App.tsx` 把实现搬进 hook 后，仍在原处调用 `executeUnifiedWidgetScript` / `commitInteractiveNodePatches` / `buildPeerSnapshots` / `buildEdgeSnapshots`，而 hook 既没返回、也没回灌 ctx；
  3. 所有 hook 与路由都用 `Record<string, any>` 接收依赖，解构出的 setter/ref 全是 `any`，`Object.entries(edgesRef.current)` 因此推断成 `unknown`。
- 不做「按文件回滚」，改为按契约补齐：给 hook 定义精确的 ctx 类型，路由用 getter 取实时句柄。

## 3. 做了什么（Concrete Changes）
- 新增 `src/hooks/canvasCtx.ts`：`CanvasHookCtx` / `CanvasNodeOpsCtx` / `CanvasEdgeOpsCtx` 三个强类型契约，替代 `Record<string, any>`；四个 hook 的签名换成对应契约（顺带消灭 102 条隐式 `any`/`unknown`）。
- 修复四个 hook 的 import 头：按实际使用裁剪（如 `useCanvasDragDrop` 只需 `useCallback` / `DragEvent` / `TEMPLATE_DRAG_MIME` / `BlueprintTemplate`），删除拖放 hook 里与职责无关的 `executeUnifiedWidgetScriptRef` 占位。
- `useWidgetScriptExecution`：补回 `executeUnifiedWidgetScriptRef` 声明与「真实实现回填」，并把 `executeUnifiedWidgetScript` / `buildPeerSnapshots` / `buildEdgeSnapshots` / `commitInteractiveNodePatches` 一并 return。
- `useCanvasEdgeOps`：把 `selectedEdgeIds` / `setSelectedEdgeIds` / `editingEdgeLabelId` / `setEditingEdgeLabelId` 一并 return。
- `App.tsx`：`canvasCtx` / `edgeCtx` 标注契约类型；新增 `nodeOpsCtx = { ...canvasCtx, commitInteractiveNodePatches, executeUnifiedWidgetScript }` 后再调 `useCanvasNodeOps`（解决「holder 需要 hook 产物、ctx 又在 hook 之前构造」的顺序问题）。
- 服务端（**关键行为修复**，不只是编译）：
  - `server/server.ts` 补 `let lastRateSweepAt = 0`（限流桶清理从未执行过，`lastRateSweepAt` 未声明）。
  - `routerServer` 句柄改为 `getRoomServer: () => roomServer` 传参：路由注册发生在 `app.listen` 之前、`attachRoomServer` 在之后，原实现按值捕获，路由里永远拿到 `null` → 回档/Agent 操作的 WS 广播全部丢失。
  - `authRoutes` 补 `trustProxy`，`roomRoutes` 补 `getRealClientIp` 与 `node:crypto` 导入，`agentRoutes` 补 `requireClientAuth`，均按 `server.ts` 已有的 register 调用对齐。
- 锁测跟随搬家：`tests/inlineLabelIndependent.test.ts` 的内联编辑断言改读 `useCanvasEdgeOps.ts`；`tests/v4Locks.test.ts` 的 `/api/rooms` 门禁改为「server.ts + roomRoutes.ts 合并判定」。
- `tests/scriptSandbox.test.ts`：`workerBootstrap` 提取正则改为 `\r?\n`，修掉 Windows（`core.autocrlf=true`）本地必红、CI 必绿的环境性假失败。

## 4. 怎么检验（Verification）
- `npx tsc --noEmit` → 0 error（修复前 146）。
- `npm run build:server && npm run build:mcp` → `dist-server/server.mjs` / `mcp-server.mjs` 正常产出。
- `npm test` → 248 用例全绿（含 `tests/serverIntegration.test.ts` 的 7 条真后端 E2E：会话、发布、历史、回档 `replace:true` 帧、Agent ops 实时同步、MCP stdio）。
- `node scripts/security-mutations.mjs` → 6 个变异体全部 killed。
- `npm run build` → 前端 51s 构建通过，`dist/index.html` 存在。

## 5. 效果怎么样（Results）
- CI 三步（typecheck / test / build）与 mutation job 全部通过，main 恢复可发布状态。
- 修掉了拆分引入的两处**运行时功能回归**：回档与 Agent 操作不再丢 WS 推送（`getRoomServer` 实时取值），节点操作不再引用未定义的 `executeUnifiedWidgetScript`。
- hook 依赖由 `Record<string, any>` 收成显式契约：少传/错传一个 ctx 字段即编译报错，同类「拆分静默掉线」不会再发生。

## 6. 目的达成没（Verdict）
**达成**。CI 与本地全链路（typecheck → 服务端打包 → 单测/E2E → 前端构建 → 变异校验）均为绿，且未回滚 v117 的任何审计整改。

遗留观察项（不影响 CI）：`src/App.tsx` 仍有约 1,880 行，chunk/LOD 渲染与协同合流还耦合在组件体内，可继续往 `useChunkRender` / `useRoomBlueprintSync` 拆；拆分时建议直接为每个 hook 定义 ctx 契约（本次的 `canvasCtx.ts` 可作模板），而不是先复制单体 import 头再裁剪。
