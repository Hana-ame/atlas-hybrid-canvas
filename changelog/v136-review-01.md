# v136 发布前审查记录

> 审查日期：2026-12-12
> 对应版本：`0.136.0`（`changelog/v136-room-store-transport-and-ws-readonly.md`）

## 审查范围

本版是 zip 相对 `origin/main`（`1cc4d0a`）的真实增量，15 个文件、+2107/−32，无文件删除：

1. `server/gate/index.ts`、`server/roomServer.ts`（WS 只读与房间 ACL）
2. `server/storage/unifiedStore.ts`（新增，591 行）
3. `src/store/canvasStore.ts`、`src/core/roomTransport.ts`、`src/plugins/builtinPlugins.ts`（新增）
4. `src/App.tsx`、`src/components/CanvasTopBar.tsx`、`src/canvas/EsmPluginBlock.tsx`、`src/plugins/cordisPlugin.ts`
5. `tests/{canvasStore,roomTransport,unifiedStore}.test.ts`（新增）、`tests/{roomPermissions,cordisPluginInstall}.test.ts`（纯追加）
6. `scripts/security-mutations.mjs`、`package.json` / `package-lock.json` / `server/mcpServer.ts`

## 审查方法

- 逐文件按行尾归一化比对 sha1，先确定「zip 相对远端到底改了什么」，避免上一轮那种
  整包覆盖回退（zip 里大多数文件与 `1cc4d0a` 逐字节一致，不是新改动）。
- 用 `git log -S` 与基线内容比对区分「zip 是旧版还是新版」，不看时间戳。
- 对全部新增行做一次危险模式扫描（`@ts-ignore` / `.skip(` / `return true` / `innerHTML` /
  `child_process` / `..` / `allow-same-origin`），逐条人工确认。
- 核对 `scripts/check-gate-boundary.mjs` 的 5 条规则在被改文件里是否仍满足（逐条 grep）。

## 审查发现

### 已确认正确

- [Gate] WS 升级判定顺序合理：origin 白名单 → `noAuth` → save key（timing-safe）→ save cookie
  （HMAC 派生密钥）→ member cookie（房间 ACL）→ session token（timing-safe）→
  `publicReadOnly` 放行 guest → 否则 401。密钥派生用 `deriveSaveCookieSecret` /
  `deriveMemberCookieSecret`（HMAC-SHA256 域隔离），不与会话密钥混用。
- [Gate] 只读连接在协议层被拦截，不只靠前端的按钮禁用；`state` 整份覆盖帧同样被拦，
  不会出现「只读游客一发 state 抹掉别人数据」。
- [Gate] `unifiedStore` 的房间键全部经 `normalizeRoomPath` 归一后作为 JSON 记录的 key，
  不存在「用户输入拼进文件路径」的穿越面；写入走 `tmp-<pid>-<ts>` + rename 的原子替换。
- [Core] `canvasStore` 只存 `roomName` 与 `authCapabilities`，无副作用；`App.tsx` 在
  `hasBackend()` 分支刷新权限后同步写入 store，纯静态（Pages）下 `probed` 保持 false，
  不会误判只读。
- [Core] `registerBuiltinRoomPlugins` 只登记目录、不预挂载；`activateRoom` 返回 scope，
  切房按 LIFO 回收，`tests/cordisPluginInstall.test.ts` 的 Phase 5 用例覆盖了「未激活时
  `mountedBlocks.size === 0`」这条容易被写坏的不变量。
- [Core] `roomTransport` 统一 `credentials: 'same-origin'`，save key 走请求头而非 URL 查询串
  （不会进 referer/history）。
- [Core] 新增测试均为纯追加（`roomPermissions` +198、`cordisPluginInstall` +103），
  没有任何既有断言被删除或放宽；`CanvasTopBar` 的浮动工具条渲染与 3 条 SSR 断言（v134 修复）
  仍完整保留，未被本版回退。
- [Gate] `security-mutations.mjs` 的 6 个变异体 `find` 靶子逐个核对：5 个仍命中；
  `csp-default-enforce` 因 v135 重写级联而失配，已重新指向显式配置分支
  （`else if (rawEnforce !== '') mode = enforce ? 'enforce' : 'report';`），
  变异后 `ATLAS_CSP_ENFORCE=false` 会变成强制模式，测试断言
  「must force Report-Only」必红，守卫有效。

### 非阻断问题

- [Core] `.env.example` 里画布 JS 模式那段的说明写着「sandbox（默认）」，但同一段落下方
  实际下发的是 `VITE_ATLAS_CANVAS_JS_MODE=unrestricted`，代码默认也是 `unrestricted`。
  该文件上一版已合入 `main`，本版未改；属文档措辞不一致，不影响运行。
- [Gate] 默认开放姿态（CSP 不发头 / 画布 JS 主线程直跑 / 前端直连 / 匿名只读）由上一版引入，
  本版沿袭。已写入 v136 changelog「运行姿态说明」并给出收紧开关；
  对外提供公共服务时应显式设置 `ATLAS_CSP_ENFORCE=true` 与
  `VITE_ATLAS_CANVAS_JS_MODE=sandbox`。
- [Gate] member cookie 的 `SameSite` 在跨域白名单 + HTTPS 场景下降为 `None`（必须配 `Secure`），
  写操作仍依赖 Origin 校验兜底；该组合与上一版一致，未新增缺口。

### 阻断问题

- 无。

## 验证记录

- 本地未执行 `npm run typecheck` / `npm test` / `security-mutations.mjs`，按项目约定交由
  GitHub Actions 判定。CI 覆盖：`tests/{scriptSandbox,roomPermissions,unifiedStore,roomTransport,
  canvasStore,cordisPluginInstall}.test.ts`、`scripts/check-changelog.mjs`（本文件 Core/Gate 与
  `[Gate]`/`[Core]` 标注、「结论：」）、`scripts/check-gate-boundary.mjs`、
  `scripts/security-mutations.mjs`（跳过即失败）。

## 结论：可发布（以 CI 全绿为准）
