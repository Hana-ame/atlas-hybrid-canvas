# v132 — 边界 Schema 校验、品牌化标识与独立载体零源控件沙箱

日期：2026-12-09

## Core

- **品牌化标识与类型收敛**：引入 `Brand<T, B>`、`RoomPath`、`NodeId`、`EdgeId`、`ClientId`，清除 `crdt.ts`/`remoteBlueprint.ts`/`webrtcMesh.ts` 内的不安全 `as` 断言。
- **房间快照容器防污染**（`server/roomServer.ts`）：`RoomState.snapshot()` 的集合容器改为 `Object.create(null)`，避免普通对象原型被改写。
- **控件默认单端口单边约束**（`src/core/types.ts`、`src/core/scriptSandbox.ts`、`src/hooks/useCanvasEdgeConnections.ts`、`src/core/agentOps.ts`）：`BlueprintNode` 新增 `singleEdgePerPort`（默认 `true`），全部控件每个输入/输出端口默认仅允许连接 1 条边（UI 连线、重连、脚本 `widgets.connect` 与 Agent `connect_edge` 统一生效；显式设 `singleEdgePerPort: false` 可放开）。
- **独立沙箱静态载体**（`server/server.ts`、`public/sandbox-runner.js`）：新增 `GET /sandbox-runner.html` 与外链执行脚本 `public/sandbox-runner.js`，通过 `__atlasSandboxReady` 握手与 `postMessage` 传递控件代码与 payload。

## Gate

- **边界运行时校验与原型污染拦截**（`src/core/boundarySchemas.ts`）：新增零依赖边界 Schema 模块，统一覆盖 WS 线协议、持久化蓝图、Agent 操作集与远端蓝图信封；`isVersionedRecord()` 与 `delete_node`/`delete_ann`/`delete_edge` 统一拦截 `BLOCKED_OBJECT_KEYS`（`__proto__`、`prototype`、`constructor`）并限制 ID 长度。
- **零源 `<iframe sandbox="allow-scripts" src="/sandbox-runner.html">` 沙箱与独立 CSP**（`src/core/scriptSandbox.ts`、`server/server.ts`、`server/contentSecurityPolicy.ts`）：
  - 移除同源 `blob:` Worker 与 `iframe.srcdoc` 内联插值路径，彻底消除 CSP3 `srcdoc` 继承阻断（P0-1）、`</script>` 闭合注入（P0-2）及动态 `import()` 同源绕过（H1）。
  - `/sandbox-runner.html` 每请求生成随机 Nonce 并下发独立头 `Content-Security-Policy: default-src 'none'; script-src 'nonce-<rand>' 'unsafe-eval';`（零 `'unsafe-inline'`）。
  - 父文档 `'frame-src'` 收敛为 `'self'`；同步更新 `tests/contentSecurityPolicy.test.ts` 与 `scripts/security-mutations.mjs`。
- **Changelog 门禁升级**（`AGENTS.md`、`scripts/check-changelog.mjs`）：强制要求版本 changelog 显式包含 `## Core` 与 `## Gate` 两部分。

## 已知遗留 / 未生效项

- 主 SPA 响应头（`server/contentSecurityPolicy.ts`）默认 `allowUnsafeEval` 仍为 `true`（待确认无其他旧依赖后可默认关闭以彻底闭合 v117 F-08）。

## 验证记录

- `npx tsc --noEmit`：0 错误；`vite build`（1,792 modules）+ `build:server` + `build:mcp` 全通过。
- `npm test`：285/285 PASS（含 `scriptSandbox`、`contentSecurityPolicy`、`boundarySchemas`）。
- `check-gate-boundary.mjs`：0 违规；`security-mutations.mjs`：6/6 killed；`check-changelog.mjs`：PASS。
