# v134 发布前审查记录

> 审查日期：2026-12-10
> 对应版本：`0.134.0`（`changelog/v134-sandbox-runner-page-and-changelog-gate.md`）

## 审查范围

1. `server/server.ts`（新增 `/sandbox-runner.html` 路由与 CSP 头）
2. `public/sandbox-runner.js`（新增载体脚本）
3. `src/core/scriptSandbox.ts`（`srcdoc` → `iframe.src` + 握手；新增 `validateSingleEdgePerPort`）
4. `src/components/CanvasTopBar.tsx`、`tests/canvasWorkspaceContext.test.ts`（恢复 0.133.0 修复与 3 条断言）
5. `scripts/check-changelog.mjs`、`AGENTS.md`（Core/Gate 分章门禁）
6. `package.json` / `package-lock.json`（版本对齐 `0.134.0`）

## 审查发现

### 已确认正确

- [Gate] 载体文档 CSP 为 `default-src 'none'; script-src 'nonce-…' 'unsafe-eval';`，脚本用 `src` 外链加载，
  不再需要 `'unsafe-inline'`；父页 `frame-src 'self'` 与 `sandbox="allow-scripts"` 组合仍使子域为不透明源。
- [Gate] 父侧消息校验三重：`ev.origin === 'null'`、`ev.source === iframe.contentWindow`、`ev.data.__atlasNonce === nonce`；
  超时仍走 `MAX_COMPUTE_MS` 定时器并在 `cleanup()` 里统一移除监听。
- [Gate] 载体脚本只处理首条消息（`_handled` 锁），执行前把网络 / 存储 / DOM / 导航类 API 逐层置为不可写，
  执行后立即 `removeEventListener`，不残留可复用通道。
- [Core] `CanvasTopBar.tsx` 与 `tests/canvasWorkspaceContext.test.ts` 已按 0.133.0 内容恢复：
  工具条以 Fragment 兄弟节点形式渲染，最近的定位祖先是 `App.tsx` 的 `relative h-full w-full`，`bottom-4` 不会被顶栏容器改写。
- [Core] `validateSingleEdgePerPort` 对 `dangling` 边、`danglingPlug` 节点、`singleEdgePerPort === false` 节点均有豁免分支，
  缺省端口名归一为 `out-1` / `in-1`，与 `validateDagConnection` 的端口命名一致。

### 非阻断问题

- [Core] `/sandbox-runner.html` 只有服务端路由，没有静态产物。GitHub Pages 是纯静态托管，
  该路径 404 → 静态演示里控件脚本执行不可用。处理动作：记入已知遗留，不改本轮范围
  （自托管是主运行形态；若要让 Pages 可用，需要额外产出带静态 nonce 的 HTML 或用 `srcdoc` 回退分支）。
- [Core] 载体页轮的 `postMessage(..., '*')` 目标源仍为通配，可被同页其他不透明源 frame 观察；
  当前 nonce 与 `contentWindow` 双重校验已阻断结果冒领，风险仅限「用户脚本执行的 payload 可被同页 frame 窥探」。
  处理动作：记入已知遗留。

### 阻断问题

- 无。

## 验证记录

- 本地未执行 `npm run typecheck` / `npm test` / `security-mutations.mjs`，按项目约定交由 GitHub Actions 判定。
  CI 覆盖：`check-changelog.mjs`（本版本文件与审查文件的 Core/Gate 与 [Gate]/[Core] 标注）、
  `check-gate-boundary.mjs`、`tests/scriptSandbox.test.ts`、`tests/canvasWorkspaceContext.test.ts`。

## 结论：可发布（以 CI 全绿为准）
