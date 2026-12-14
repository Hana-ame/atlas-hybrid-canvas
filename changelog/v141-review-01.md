# v141 发布前审查记录

> 审查日期：2026-12-14
> 对应版本：`0.141.0`（`changelog/v141-security-audit-hardening.md`）

## 审查范围

来源 `atlas-workshop-suite-fixed-all.zip` 中的 `atlas-hybrid-canvas`，相对
`origin/main`（`4e560e1` / `0.140.0`）净结果 12 个文件、+186/−15：
2 个新增、10 个修改，无删除。

- 新增：`tests/securityAuditFixes.test.ts`、`changelog/v141-security-audit-hardening.md`。
- 修改：`server/gate/index.ts`、`server/roomServer.ts`、`server/routes/roomRoutes.ts`、
  `server/security/contentSecurityPolicy.ts`、`src/core/runtime/runtimeConfig.ts`、
  `src/core/runtime/scriptExecutors.ts`、`src/core/templates/cheatsheetScript.ts`、
  `tests/{canvasJsMode,contentSecurityPolicy,v4Locks}.test.ts`。

zip 覆盖 466 个 tracked 文件，本仓 464 个，双向差集只有上面 12 个 —— 没有任何
「zip 里没有、本仓有」的文件被误删，也没有 v135 旧基线回退（这是第一次全套 zip
没有携带旧版本脚本/package 文件）。

## 审查方法

五仓各自 `git init` + `core.autocrlf=input` 建索引取 blob 哈希，与本仓 tracked
文件逐路径对撞，先定位 A/M/D，再对每个差异文件做去行尾 diff 判读。

## 逐项核对

- `[Core]` WS 吊销防回退：`ATLAS_MEMBER_COOKIE_NAME`、`wsMemberCookieSecret`、
  `roomPermissions.hasConfiguredMembers()` 三个符号在 `server/gate/index.ts` 中均已
  存在且语义匹配；改后两条分支都只返回只读或拒绝，不再落到 `readOnly: false`。
  新测试用真实 `issueSignedSessionToken` / `issueMemberCookieToken` 与
  `revokeMember(..., { disable: true })` 构造，跑的是真实 gate 实例。
- `[Core]` `state` 帧 ACL：`currentMember.role` 由 v139 的 gate 判定写入
  （`decision.actor === 'admin' | 'no-auth'` → `admin`），与 `upsert_node` /
  `delete_node` 使用的是同一个 `evaluateZoneAccess` 与同一份 `state.snapshot()`；
  被拒条目 `continue` 而非整帧丢弃，不会让一次越权尝试连带清空同帧的合法改动。
- `[Core]` 默认姿态反转：`resolveCspConfig` 六个分支逐一核对，未配置时走到
  `enforce ? 'enforce' : 'report'`，`enforce` 空值时默认 `true`；unrestricted
  开关仍优先整条关闭。三份测试的默认断言与实现一致，无残留旧断言。
- `[Core]` `cheatsheetScript`：`api_poller` 的 `id` 改为 `http_req` 后，
  `bindUrl` / `bindJsonPath` 未变，卡片仍靠 `type: 'api_poller'` 匹配渲染器。

## 遗留（未擅改）

1. **[Gate] `.env.example` 与默认值相反**：文件里 `VITE_ATLAS_CANVAS_JS_MODE=unrestricted`、
   `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true`、`ATLAS_CANVAS_JS_UNRESTRICTED=true`
   是**生效行**，且注释写着「默认全部开放 (CSP=off)」。照抄部署会把本版两项修复抵消。
   这是部署策略选择（示例即生产配置），未改。
2. **[Core] 两条 ACL 路径不一致**：`state` 帧禁止非管理员新建带 `acl` 的注释
   （JSON 比对），`upsert_ann` 允许。前者更严，后者是 v139 记录在案的产品决策。
3. `[Core]` 默认切回 `sandbox` 后，依赖主线程 `fetch`/`IndexedDB` 的既有画布脚本
   需显式开 `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true` 才能继续工作 —— 行为变更，
   本版按审计结论采纳。

---

结论：可发布。四项审计问题均已在代码与测试两侧闭环，默认姿态反转为 fail-safe；
`.env.example` 仍下发 unrestricted / CSP=off，属部署侧遗留，需人工决定是否同步。
