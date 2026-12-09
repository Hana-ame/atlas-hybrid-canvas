# v134 — 零源沙箱改为独立 runner 页面、单端口单边校验与 changelog 强制 Core/Gate 分章

> 发布日期：2026-12-10
> 对应版本：`0.134.0`

## Core

- **控件脚本沙箱改为独立载体页面**（`server/server.ts`、`public/sandbox-runner.js`、`src/core/scriptSandbox.ts`）：

  - 新增 `GET /sandbox-runner.html`：每次请求生成 16 字节随机 nonce，返回
    `Cache-Control: no-store`、`X-Content-Type-Options: nosniff` 与
    `Content-Type: text/html; charset=utf-8` 的最小 HTML 骨架，脚本只以 `src="/sandbox-runner.js"` 外链加载。
  - `runInSandboxedIframe()` 由 `iframe.srcdoc` 内联脚本改为 `iframe.src = '/sandbox-runner.html'`，
    并等待子文档发出 `__atlasSandboxReady` 握手消息后再投递 `{ __atlasNonce, mode, code, payload }`；
    `document.body` 缺失时直接返回失败，避免在无 DOM 环境下挂监听器。
  - `public/sandbox-runner.js` 在原型链上逐层把 `fetch` / `XMLHttpRequest` / `WebSocket` / `EventSource` /
    `Worker` / `WebAssembly` / `importScripts` / `indexedDB` / `caches` / `localStorage` /
    `sessionStorage` / `location` / `document` / `parent` / `top` 等 API 定义为不可写属性，
    且只接受首个带 nonce 的消息（`_handled` 单向锁），执行完即移除监听。
  - 效果：返回 `null` 源的不透明域不再继承父 SPA 的 CSP，父页 `frame-src 'self'` 语义保持不变；
    原先 `srcdoc` 内联脚本依赖 `'unsafe-inline'`，现在改为 per-request nonce，子文档侧无需放宽 `script-src`。

- **新增单端口单边约束校验**（`src/core/scriptSandbox.ts`）：

  - `validateSingleEdgePerPort(edges, source, target, fromPort, toPort, nodes)`：默认每个端口只允许 1 条边，
    `danglingPlug` 节点与 `singleEdgePerPort === false` 的节点豁免；跳过 `dangling` 边；端口缺省按
    `out-1` / `in-1` 归一。

- **回归修复：浮动工具条重新挂载**（`src/components/CanvasTopBar.tsx`、`tests/canvasWorkspaceContext.test.ts`）：

  - 按 `0.133.0` 的修复恢复 `CanvasTopBar` 的 Fragment 结构与 `<ConnectedFloatingToolbar>` 渲染，
    连同 3 条 SSR 断言（主题按钮 / 工程诊断入口 / 适配视图按钮必须出现在消渲染 HTML 中）。
  - 原因：v132 拆分顶栏时只搬了 props 解构、漏搬渲染 JSX，`ConnectedFloatingToolbar` 被 import 却未挂载，
    底部胶囊工具条 7 个按钮整体从 DOM 消失；若缺这 3 条断言，测试对「壳层到底渲染了什么」不设防。

- **版本号对齐**：`package.json` 与 `package-lock.json`（顶层与 `packages[""]` 两处）统一为 `0.134.0`，
  修正 lock 自 v127 起停在 `0.127.0` 的漂移。

## Gate

- **沙箱载体文档 CSP 收紧**（`server/server.ts`）：`default-src 'none'; script-src 'nonce-<per-request>' 'unsafe-eval';`，
  不再给内联脚本开 `'unsafe-inline'`；`unsafe-eval` 仅为 `AsyncFunction` 执行用户脚本所需。
- **子文档来源绑定**：父侧只接受 `ev.origin === 'null'` 且 `ev.source === iframe.contentWindow` 的消息，
  并以 nonce 二次校验，防止同页其他 iframe 冒领结果。
- **changelog 机械门禁扩展到 Core/Gate 分章**（`scripts/check-changelog.mjs`、`AGENTS.md`）：
  版本文件必须同时含 `## Core` 与 `## Gate` 两个二级标题（某侧无改动写「无」）；
  `minor >= 133` 的审查文件必须用 `[Gate]` / `[Core]` 标注问题归属，并给出「结论：」。
  历史文件 `v132-canvas-workspace-context-provider.md` 走显式豁免清单，不改写已发布内容。

## 已知遗留 / 未生效项

- `/sandbox-runner.html` 只由 Node 服务端路由提供；`vite build` 产物里没有同名静态文件，
  因此纯静态部署（GitHub Pages 演示）下该路径会 404，控件脚本执行在静态预览中不可用。
  自托管（`tsx server/server.ts` 或容器）不受影响。

## 验证

- 本地未执行编译与测试，判定交由 GitHub Actions：`npm run typecheck`、`npm test`、
  `node scripts/security-mutations.mjs`、`node scripts/check-gate-boundary.mjs`、`node scripts/check-changelog.mjs`。
