# v132 — 边界 Schema 校验、品牌化标识与零源控件沙箱加固

日期：2026-12-09

## 变更背景

1. 消除运行时外部输入边界的隐式类型断言，用零依赖运行时解析器与 Branded Types 收敛跨边界数据契约。
2. 针对安全审计指出的同源 `blob:` Worker 沙箱逃逸（H1：原型链 `WorkerGlobalScope.prototype` 泄露及语言级动态 `import()` 绕过正则发起同源带 Cookie 请求），彻底将控件脚本执行链路迁移至零源隔离沙箱。

## 核心改动

- **边界运行时校验与类型收口**：
  - 新增 `src/core/boundarySchemas.ts`（零依赖叶子原语），覆盖 WS 线协议与二进制 RPC 元数据、持久化蓝图与历史记录、Agent 操作集（9 种 `AgentOperation` 单一真相源）、远程蓝图信封与品牌化 ID 解析。
  - 在 `src/core/types.ts` 引入 `Brand<T, B>`、`RoomPath`、`NodeId`、`EdgeId`、`ClientId`，贯通 `src/core/roomPath.ts`、`server/fileStore.ts` 与 `server/roomServer.ts`；清除 `crdt.ts`、`remoteBlueprint.ts`、`webrtcMesh.ts` 内的不安全 `as` 断言并补齐 `roomServer.ts` 穷尽性检查。
  - 新增 `tests/boundarySchemas.test.ts`。
- **零源 `<iframe sandbox="allow-scripts">` 控件沙箱（彻底封死 H1）**：
  - `src/core/scriptSandbox.ts`：移除同源 `blob:` Worker 池化与创建路径，`runInIsolatedWorker()` 改为通过一次性零源 `<iframe sandbox="allow-scripts">`（不授予 `allow-same-origin`）配合子文档严格断网 CSP（`default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval';`）执行完整控件 DSL；继续沿原型链屏蔽危险全局 API（补齐 `navigator` / `location` / `Atomics` 等），父子通信强制校验随机 Nonce、`ev.origin === 'null'` 与 `ev.source === iframe.contentWindow`，结算或超时后立即销毁 iframe。
  - `server/contentSecurityPolicy.ts`：将 `'frame-src'` 由 `'none'` 调整为 `'self'` 以兼容零源 `srcdoc` 沙箱，仍拦截全部外部域 iframe；同步更新 `tests/contentSecurityPolicy.test.ts` 与 `scripts/security-mutations.mjs`。
  - `tests/scriptSandbox.test.ts`：新增 3 层原型链屏蔽测试及零源 `iframe` 沙箱回归测试。

## 验证记录

- `npx tsc --noEmit`：0 错误。
- `npm run build` / `npm run build:server` / `npm run build:mcp`：全部通过（1,792 modules）。
- `npx tsx --test tests/scriptSandbox.test.ts tests/contentSecurityPolicy.test.ts`：32/32 PASS。
- `node scripts/check-gate-boundary.mjs`：0 违规。
- `node scripts/security-mutations.mjs`：6/6 变异体全杀。
- `node scripts/check-changelog.mjs`：PASS。
