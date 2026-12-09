# v135 — 沙箱载体页补静态兜底、基路径解析与静态托管下的断网加固

> 发布日期：2026-12-10
> 对应版本：`0.135.0`

## Core

- **载体文档地址随部署基路径解析，不再写死站点根**（`src/core/scriptSandbox.ts`）：

  - `SANDBOX_RUNNER_SRC` 由常量 `'/sandbox-runner.html'` 改为按 `import.meta.env.BASE_URL`
    拼接（缺省 `/`），`runInSandboxedIframe()` 与 `executeBootstrapInSandboxedIframe()` 两处
    iframe 落点同时受益。
  - 修正的问题：GitHub Pages 项目页部署在 `/<repo>/` 子路径，绝对路径 `/sandbox-runner.html`
    会打到域名根，命中 404 —— iframe 收不到 `__atlasSandboxReady`，每个控件脚本都要白等一个
    `MAX_COMPUTE_MS`(5s) 超时后报「沙箱执行超时」，而不会报真实原因。
  - 同时修正 `executeBootstrapInSandboxedIframe()` 上方仍停留在 `srcdoc` 时代的注释
    （原文声称子文档自带 `script-src 'unsafe-inline' 'unsafe-eval'` 的 `<meta>` CSP）。

- **新增静态载体页 `public/sandbox-runner.html`**：

  - `vite build` 会把 `public/` 原样拷进 `dist/`，静态托管下 `/<base>/sandbox-runner.html`
    因此可命中；此前该路径只由 Node 路由提供，纯静态部署必然 404。
  - 脚本用相对路径 `./sandbox-runner.js` 加载，子路径部署与根路径部署都成立。
  - 自托管时 `server/server.ts` 的同名路由注册在 `express.static` 之前，优先级更高，
    per-request nonce CSP 的严格路径保持不变，静态文件只作兜底。

- **MCP 服务上报版本同步**（`server/mcpServer.ts`）：`serverInfo.version` 自 `0.128.0`
  起未跟随发版，本次对齐到 `0.135.0`。

- **版本号**：`package.json` 与 `package-lock.json`（顶层与 `packages[""]`）统一 `0.135.0`。

## Gate

- **静态托管下的断网面收紧**（`public/sandbox-runner.js`）：静态部署没有响应头 CSP 能力，
  `_windowBlocked` 是唯一防线，因此除原有的 `fetch` / `XMLHttpRequest` / `WebSocket` /
  `EventSource` / `WebTransport` / `navigator` / `document` 之外，补上不经 `document` 即可
  发起请求或读本地状态的构造器：`Request` / `Response` / `Headers` / `FileReader` /
  `Image` / `Audio` / `Notification` / `MessageChannel` / `createImageBitmap` /
  `RTCPeerConnection` / `webkitRTCPeerConnection` / `RTCDataChannel`。
  `Image` 与 `Audio` 是此前唯一可用于外发数据的通道（`new Image().src = 'https://…'`）。
- **回归断言**（`tests/scriptSandbox.test.ts`）：新增用例要求载体页存在、脚本为相对路径、
  `scriptSandbox.ts` 不得再出现写死的 `'/sandbox-runner.html'` 且必须引用 `BASE_URL`，
  并要求 runner 脚本内确实拦掉 `Image` / `Audio` / `Request` / `RTCPeerConnection` /
  `createImageBitmap`。删掉静态载体页或改回根路径会直接变红。

## 已知遗留 / 未生效项

- 静态托管形态没有响应头级 CSP（`default-src 'none'`），只剩脚本内 API 剥离与
  `sandbox="allow-scripts"` 的不透明源隔离。需要头级 CSP 时用自托管形态。
- 载体页握手仍用 `postMessage(..., '*')` 目标源通配（nonce + `contentWindow` 双重校验已阻断结果冒领）。

## 验证

- 本地未执行编译与测试，判定交由 GitHub Actions：`npm run typecheck`、`npm test`、
  `node scripts/security-mutations.mjs`、`node scripts/check-gate-boundary.mjs`、
  `node scripts/check-changelog.mjs`，以及 Pages 部署后用浏览器打开
  `/<repo>/sandbox-runner.html` 确认返回载体页而非 404。
