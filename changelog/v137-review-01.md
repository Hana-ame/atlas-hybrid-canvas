# v137 发布前审查记录

> 审查日期：2026-12-12
> 对应版本：`0.137.0`（`changelog/v137-directory-restructure-and-storage-backends.md`）

## 审查范围

来源为 `atlas-hybrid-canvas-restructured-v3.zip`，相对 `origin/main`（`ccf6570` / `0.136.0`）
净结果 175 个文件、+4479/−3124：

- 75 个重命名（`R`）：`src/core/*` → `graph|media|net|runtime|sync|templates`、
  `src/canvas/*` → `blocks/{controls,integrations,media}`、`src/hooks/*` →
  `canvas|room|script`、`server/*` → `gate|security|storage|net|routes`；多数只改 import 路径。
- 19 个新增（`A`）：`server/net/pinnedOutbound.ts`、`server/storage/sqliteBackend.ts`、
  `src/canvas/blocks/registry/*`（5 个）、`blocks/integrations/{PiAgentConfigPanel,piAgentHelpers}`、
  `src/core/templates/{cheatsheetScript,customTemplatesStore,seedBlueprint,widgetTemplates,seed/*}`、
  `src/hooks/{canvas/useCanvasRfNodesSync,canvas/useWorkspaceBindings,script/useWidgetButtonRunner,script/useWidgetLiveInteractions}`。
- 3 个删除（`D`）：`server/authSession.ts`、`server/trustedProxy.ts`、`server/routes/authRoutes.ts`
  —— 均为一行 `export * from './gate/...'` 的壳。
- 78 个修改（`M`）：`App.tsx`、`contentBlockRegistry.tsx`、`server.ts`、`unifiedStore.ts`、
  `PiAgentBlock` 等拆分/接线，其余多为 import 路径同步。

## 审查方法

- 两侧都先按行尾归一化（`\r\n` / `\r` → `\n`）再算 sha1，逐文件比对，避免 CRLF 造成全仓假改动。
- 用 `git add -A` 后 `git diff --cached -M` 做重命名检测，把「目录搬迁」与「内容改动」分开看：
  75 个 `R` 里绝大多数只有 import 路径差异，符合纯重组预期。
- 对 78 个待删旧路径逐个 `basename` 反查新位置，确认 78/78 都有唯一对应文件，无「删了没搬走」。
- 对 3 个 `D` 用 `git show HEAD:<old>` 与 `<new>` 逐行 diff，确认旧文件只是 re-export 壳。
- 对新增行做危险模式扫描（`@ts-ignore`、`.skip(`、`return true`、`innerHTML`、
  `child_process`、`allow-same-origin`）。
- 静态核对 `check-gate-boundary.mjs` 五条规则在重命名后的实际文件上是否 0 命中，且脚本
  自身路径是否仍指向存在的文件。
- 扫描全部脚本与 CI 配置里的硬编码路径（`src/core/*`、`server/*`）。

## 审查发现

### 已确认正确

- [Core] 目录重组是机械搬迁：75 个重命名中，除 `PiAgentBlock`、`CanvasWorkspaceContext`、
  `ScriptTrustModal` 等少数有实质内容变化（拆分子模块或改类型签名），其余仅 import 路径调整。
- [Core] `contentBlockRegistry.tsx` 739 → 57 行，五组 `blocks/registry/*` 承接渲染实现；
  `shared.tsx` 集中 `VARIANT_CLASSES` / `IMMERSIVE_BLOCK_TYPES` / `parseVarBoolean`
  等原文件内的私有工具，没有复制粘贴出两份实现。
- [Core] `App.tsx` 1155 → 841 行，`useCanvasRfNodesSync` 承接视口投影与拖拽提交，
  `useWorkspaceBindings` 承接 context 值组装；两者均以 `Dispatch` / `MutableRefObject`
  显式收参，不读全局。
- [Core] `unifiedStore.ts` 591 → 706 行，新增 `summarizeNodeDiff` 与注册器兼容层；
  原子写入路径（tmp + rename）、`normalizeRoomPath` 归一、`boundarySchemas` 校验三条不变。
- [Core] `sqliteBackend.ts` 只在测试里被 `import`（校验 DDL 形状），`server.ts` 未接线，
  运行期行为与 v136 完全一致 —— 属预备代码，不改变现有存储路径。
- [Gate] 三个 re-export 壳删除后，`server/gate/` 仍是唯一实现处；`server/gate/index.ts`
  等内容除 import 路径外无逻辑差异（`diff` 仅 1 行）。
- [Gate] `check-gate-boundary.mjs` 的 `server/storageRoutes.ts` 已改为
  `server/routes/storageRoutes.ts`；对 `routes/agentRoutes`、`routes/roomRoutes`、
  `roomServer`、`routes/storageRoutes`、`server` 五个文件逐条 grep 禁止模式，0 命中。
- [Gate] 拒绝采纳 zip 对 `scripts/security-mutations.mjs` 的改动：它把 v136 的
  「`find` 未命中即 exit 1」退回静默 `continue`，且 `find` 靶子
  `else mode = enforce ? 'enforce' : 'report';` 与实际代码
  `else if (rawEnforce !== '') mode = enforce ? 'enforce' : 'report';` 不匹配 ——
  采纳等于门禁静默失效而 CI 全绿。本版恢复 v136 版本，仅把 `CSP_FILE` 指向新路径
  `server/security/contentSecurityPolicy.ts`（CSP 文件本身内容零改动）。
- [Core] `scripts/benchmark.ts` 三处 import 跟随重组（`chunkManager` / `viewportCulling` →
  `core/graph`，`agentOps` → `core/runtime`），否则 `npm run bench` 直接模块解析失败。

### 非阻断问题

- [Core] `src/core/boundarySchemas.ts`、`src/core/net/mockApi.ts`、`src/core/net/apiCore.ts`、
  `server/roomServer.ts` 的头注释里仍写着旧路径（`src/core/agentOps.ts`、
  `src/core/apiCore.ts`、`src/core/crdt.ts` 等）。只是注释文字，不影响解析；
  本版未改，留待下次动这些文件时顺手同步。
- [Core] zip 的 `package.json` 仍是 `0.135.0`，比 `origin/main` 低一个版本，但内容确实包含
  v136 的 unifiedStore / roomTransport / builtinPlugins 改动 —— 属 zip 生成时的版本号遗漏。
  本版统一为 `0.137.0`（`package.json`、`package-lock.json` 两处、`server/mcpServer.ts`
  的 `serverInfo.version`）。
- [Core] `server/storage/sqliteBackend.ts` 有 437 行实现但无调用方，`ATLAS_STORAGE_ENGINE`
  只识别 `unified` / `file`。属有意预留，代码体积代价明显（437 行死代码），
  若下个版本仍不接线建议先移出主分支。
- [Gate] 运行姿态沿袭 v136（CSP 默认不发头、画布 JS 默认 `unrestricted`、
  `ATLAS_PUBLIC_READONLY` 默认开），本版未改，也未新增收紧/放开开关。

### 阻断问题

- 无。

## 验证记录

- 本地未执行 `npm run typecheck` / `npm test` / `security-mutations.mjs` / `check-gate-boundary.mjs`，
  按项目约定交由 GitHub Actions 判定。CI 覆盖：`npm run typecheck`（含 `src`、`server`）、
  `npm test`（含 `tests/modularArchitecture.test.ts` 的 hooks 导入路径断言）、
  `scripts/security-mutations.mjs`（跳过即失败）、`scripts/check-gate-boundary.mjs`、
  `scripts/check-changelog.mjs`（本文件 Core/Gate 与 `[Gate]`/`[Core]` 标注、「结论：」）。

## 结论：可发布（以 CI 全绿为准）
