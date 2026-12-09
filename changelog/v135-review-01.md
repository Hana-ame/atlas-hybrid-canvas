# v135 发布前审查记录

> 审查日期：2026-12-10
> 对应版本：`0.135.0`（`changelog/v135-sandbox-carrier-static-fallback.md`）

## 审查范围

1. `src/core/scriptSandbox.ts`（载体地址改为按 `BASE_URL` 解析，两处 iframe 落点；注释纠偏）
2. `public/sandbox-runner.html`（新增静态载体页）
3. `public/sandbox-runner.js`（`_windowBlocked` 扩充）
4. `tests/scriptSandbox.test.ts`（新增子路径 / 静态兜底回归用例）
5. `server/mcpServer.ts`（`serverInfo.version` 对齐）
6. `package.json` / `package-lock.json`（`0.135.0`）

## 审查发现

### 已确认正确

- [Core] `SANDBOX_RUNNER_SRC` 由 `import.meta.env.BASE_URL` 拼接，缺省 `/`；Node 测试环境下
  `import.meta.env` 为 `undefined`，回退后仍是 `/sandbox-runner.html`，既有断言
  `createdIframe.src === '/sandbox-runner.html'` 继续成立，未破坏服务端路径行为。
- [Core] 静态载体页位于 `public/`，`vite build` 原样拷入 `dist/`；`express` 路由注册在
  `express.static` 之前（`server.ts` 路由在前、静态挂载在后），自托管仍走 nonce CSP 分支，
  两条路径互不遮蔽。
- [Core] 静态页脚本为相对路径 `./sandbox-runner.js`，在 `/` 与 `/<repo>/` 两种基路径下都解析正确。
- [Gate] 新增的 `Image` / `Audio` / `Request` / `Response` / `Headers` / `FileReader` /
  `Notification` / `MessageChannel` / `createImageBitmap` / `RTCPeerConnection` 等全部走同一条
  `Object.defineProperty(..., { writable: false, configurable: false })` 逐层剥离路径，
  与既有条目行为一致，不引入新的可重定义面。
- [Gate] 新增回归用例是静态断言而非运行时断言：`scriptSandbox.test.ts` 通过读取源文件校验
  「不得写死根路径 / 必须引用 BASE_URL / 必须存在静态载体页 / 必须拦特定构造器」，
  删除任一项会直接变红，符合本仓既有测试风格。

### 非阻断问题

- [Gate] 静态托管形态拿不到响应头 CSP，断网只剩脚本内 API 剥离。原因：Pages 无响应头能力；
  静态页写 `<meta http-equiv="Content-Security-Policy">` 对外链脚本无效（不透明源下 `'self'`
  与任何主机源都匹配不上，`'unsafe-inline'` 也管不住外链），写了只会得到看似严格实则无效的头。
  处理动作：不写 meta CSP，改为扩充 `_windowBlocked` 并在载体页注释里说明取舍；需要头级 CSP 用自托管。
- [Gate] 载体页握手仍使用 `postMessage(..., '*')` 通配目标源。处理动作：沿用 v134 结论
  ——nonce + `contentWindow` 双重校验已阻断结果冒领，风险仅限同页 frame 可窥探 payload，本轮不改。

### 阻断问题

- 无。

## 验证记录

- 本地未执行 `npm run typecheck` / `npm test` / `security-mutations.mjs`，按项目约定交由
  GitHub Actions 判定。CI 覆盖：`tests/scriptSandbox.test.ts`（含新增子路径用例）、
  `scripts/check-changelog.mjs`（本文件 Core/Gate 与 `[Gate]`/`[Core]` 标注、`结论：`）、
  `scripts/check-gate-boundary.mjs`。
- Pages 侧需人工确认一次：部署后 `/<repo>/sandbox-runner.html` 应返回载体页（200），
  而非 Pages 的 404 页。

## 结论：可发布（以 CI 全绿为准）
