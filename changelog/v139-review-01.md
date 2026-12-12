# v139 发布前审查记录

> 审查日期：2026-12-13
> 对应版本：`0.139.0`（`changelog/v139-zone-acl-and-mailbox.md`）

## 审查范围

来源 `atlas-hybrid-canvas-v6.zip`，相对 `origin/main`（`c0600e0` / `0.138.0`）净结果
35 个文件、+2136/−1115：7 个新增、1 个删除、27 个修改。

- 新增：`src/core/graph/zonePermissions.ts`、`src/core/templates/mailboxTemplate.ts`、
  `src/canvas/blocks/integrations/MailboxBlock.tsx`、`server/storage/mailboxStore.ts`、
  `server/routes/mailboxRoutes.ts`、`tests/zonePermissions.test.ts`、`tests/mailboxTemplate.test.ts`。
- 删除：`src/canvas/blocks/integrations/ElyfnRunnerBlock.tsx`（连带 `elyfn_runner`
  卡片全链路移除，属有意下线）。
- 修改：`roomServer` / `server.ts` / `types.ts` / `boundarySchemas.ts` / `scriptSandbox.ts`
  / `scriptAudit.ts` / `agentOps.ts` / `builtinPlugins.ts` / 若干画布与 hook、测试。

zip 中另有 7 个文件与本仓不一致但**不采纳**：`scripts/{benchmark,check-gate-boundary,
security-mutations}`、`package.json`、`package-lock.json`、`server/mcpServer.ts`
（均为 v135 基线旧版，会把既有门禁回退），以及 `src/hooks/room/useRoomCollaboration.ts`
（把 v138 修好的 focus effect 又插回状态更新函数里）。

## 审查方法

- 两侧按行尾归一化算 sha1 逐文件比对，确认增量边界（41 个差异文件，其中 6 个是旧基线）。
- 逐个 diff 通读，对新增文件读全文（zonePermissions 133 行、mailboxStore 156 行、
  mailboxRoutes 61 行、MailboxBlock 265 行、mailboxTemplate 361 行）。
- 对新增路由逐个核对鉴权是否挂载，与既有 `storageRoutes` 的门禁写法对照。
- 追踪 `zoneAccess` / `peer_focus` / `evalJs` / `mailbox` 的读写闭环，确认没有「只有读方没有写方」。
- 核对 `check-gate-boundary.mjs` 五条规则涉及的文件是否被本次改动触碰。
- 检查被删卡片是否残留类型/导入/测试引用。

## 审查发现

### 已确认正确

- [Core] `zonePermissions` 是纯函数、无副作用，默认放行（无 `acl` 或未命中分区即 `true`），
  重叠分区取交集，`admin` 短路。
- [Core] `readOptionalZoneAcl` 对 `acl` 逐字段校验布尔并跳过 `__proto__` / `constructor` /
  `prototype` 键，`boxId` 走白名单字符 + 长度上限，两者都把房间蓝图当作不可信输入。
- [Core] `mailboxStore` 有分箱上限（500 封）、正文上限（32KB）、`seq` 单调递增，
  写入走 WAL 追加；`normalizeBoxId` 保证 box 名不会拼出非法路径。
- [Core] `elyfn_runner` 移除是完整的：类型、插件目录、动态 loader、审计端点集合、
  `agentOps` 分支、渲染器、组件本体、SSR 用例一并清理，全仓 grep 只剩两处注释文字。
- [Core] `evalJs` 补的检查覆盖了实际绕过路径：源码在 worker 内才被 `new Function`
  编译，外层 `BLOCKED_TOKENS` 对它无效；现在内联黑名单 + 4KB 上限堵住 `return this`。
- [Gate] `mailbox` 三个动词的鉴权与 storage 读/上传/回滚保持同一套，且为必填依赖。
- [Gate] `roomServer` 的 admin 还原逻辑只在 `decision.actor === 'admin' | 'no-auth'` 时
  生效，其余按 `readOnly` 分 guest/member，不会把普通成员误判为管理员。

### 本版修正（zip 缺陷）

- [Gate] **`/api/mailbox` 完全无鉴权**：匿名 GET 可读任意 box、POST 可写入任意 box、
  DELETE 可清空任意 box。已按 storage 同类操作挂门禁，并要求调用方显式提供。
- [Gate] **分区写锁可被 `delete_node` 绕过**：zip 只校验 `upsert_node`。已补删除路径。
- [Gate] **分区策略可被自己改写**：任意成员 `upsert_ann` 覆盖带 `acl` 的分区即可解锁。
  已补「非 admin 需对该分区自身有 write」。
- [Gate] **admin 会被自己的锁拦住**：zip 的 role 推导永远得不到 `admin`。已在
  `join()` 按 gate 结论还原角色。
- [Core] **`lib.evalJs` 未受静态检查约束**：见上。

### 非阻断问题

- [Core] 客户端与服务端的分区判定输入不一致：客户端用 `SELF_CID` 或
  `getClientAuthCapabilities()` 推角色、拿不到自己的 `member:<id>` actor，
  服务端用 gate 的 `actor`。表现是「界面允许拖拽但保存被拒」，不会造成越权。
- [Core] 普通成员仍可**新建**带 `acl` 的分区（zip 的测试就依赖这一点），也就意味着
  可以在别人的节点上盖一个 `write: false` 的分区把对方锁住。属产品决策（谁有权建分区），
  本版未改；若要收紧，需要同时调整 `tests/zonePermissions.test.ts` 的建区用例。
- [Core] `main` 的 `delete_edge` 不受分区约束 —— 边没有位置信息，无法归属分区，
  当前语义是「受分区保护的是节点本身，边跟随节点重连」。记录备查。
- [Core] `Pad2DControlBlock` 新增的 `onPress` / `onRelease` 没有被 `controlBlocks`
  接线（press/release 事件目前由模板脚本 `xyPad:press` / `xyPad:release` 承担），
  属预留 prop，不影响现有行为。
- [Core] `useWidgetScriptExecution.ts` 新增了一条未使用的 `evaluateZoneAccess` 导入；
  `tsconfig` 未开 `noUnusedLocals`，不影响 typecheck。
- [Gate] 运行姿态沿袭此前几版（CSP 默认不发头、画布 JS 默认 `unrestricted`、
  `ATLAS_PUBLIC_READONLY` 默认开），本版未改。

### 阻断问题

- 无。

## 验证记录

- 本地未执行 `npm run typecheck` / `npm test` / `security-mutations.mjs` /
  `check-gate-boundary.mjs`，按项目约定交由 GitHub Actions 判定。CI 覆盖：
  `npm run typecheck`、`npm test`（含 `zonePermissions` / `mailboxTemplate` 新用例与
  `uiComponents` / `scriptSandbox` 的改写）、`scripts/security-mutations.mjs`、
  `scripts/check-gate-boundary.mjs`、`scripts/check-changelog.mjs`。

## 结论：可发布（以 CI 全绿为准）
