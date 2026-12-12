# v139 — 画布分区权限锁与共享邮件库

> 发布日期：2026-12-13
> 对应版本：`0.139.0`
> 来源：`atlas-hybrid-canvas-v6.zip`（该 zip 的 `package.json` 仍写 `0.135.0`，
> 内容基于 `0.138.0` 之上；版本号由本版补齐）

## Core

- **画布分区权限锁**（`src/core/graph/zonePermissions.ts`，133 行）：带 `acl` 的
  `CanvasAnnotation` 矩形即一个分区，节点中心点落入其中即受其约束。评估顺序
  `admin` → `acl.users[actor]` → `acl.users[role]` → `acl.users['*']` → `acl.default`
  → 默认放行；重叠分区取严格交集（任一分区拒绝即拒绝）。`read` / `write` / `run`
  三个标志分别对应只读、拖拽与改字段、运行脚本。
- **`types.ts` 增加 `ZoneAclPolicy` / `ZoneAccessFlags`**，`boundarySchemas` 增加
  `readOptionalZoneAcl`：逐字段校验布尔，跳过 `__proto__` / `constructor` / `prototype`
  键名，key 截断到 64 字符 —— 分区策略来自房间蓝图的 JSON，必须按不可信输入解析。
- **客户端落地**：`useCanvasRfNodesSync` 按 `zoneAccess` 关掉节点的 `draggable`，
  `useWidgetButtonRunner` 在 `canRun` 为假时拒绝执行并给出提示，`WidgetNode`
  在 `!canWrite || !canRun` 时显示锁标记、禁用标题编辑。
- **共享邮件库**（新增 4 个文件）：
  - `server/storage/mailboxStore.ts`（156 行）：WAL-JSONL 持久化，按 `boxId` 分箱，
    `boxId` 走 `normalizeBoxId`（小写 + 非法字符替换 + 64 字符上限），
    每箱上限 500 封、正文上限 32KB、seq 单调递增。
  - `server/routes/mailboxRoutes.ts`（61 行）：`GET/POST/DELETE /api/mailbox`。
  - `src/canvas/blocks/integrations/MailboxBlock.tsx`（265 行）：画布卡片，
    按 `boxId` 轮询同一后端邮箱，任意位置拖出的同 box 卡片共享同一份邮件流。
  - `src/core/templates/mailboxTemplate.ts`（361 行）：`tpl-mailbox`（入库中继）、
    `tpl-mail-compose`、`tpl-mail-filter`（筛选后输出纯文本给 Agent / 拼接器）。
- **移除 `elyfn_runner` 卡片**：`types.ts` 的 `ContentElyfnRunnerBlock`、
  `builtinPlugins` 的插件条目与动态 loader、`scriptAudit` 的远端端点集合、
  `agentOps` 的分支、`integrationBlocks` 的渲染器、`ElyfnRunnerBlock.tsx` 本体、
  `tests/uiComponents` 的相关用例全部删除；远端信任提示改由 `pi_agent` / `git_gateway`
  / `plugin` 承担。
- **`lib.evalJs` 补齐静态检查**：该 API 用于「通用 JS 节点卡」把表达式交给 worker 内
  `new Function` 编译，外层 `validateScriptSafety` 看不到这段源码 —— 补内联黑名单
  （`self` / `globalThis` / `fetch` / `importScripts` / `Function` / `constructor` /
  `getPrototypeOf` / `__proto__` 等）与 4KB 上限，否则一句
  `lib.evalJs('return this')` 就能拿到 worker 全局并绕过整条封禁。
- **其他**：`WidgetNode` 增加 `zoneAccess` 透传；`Pad2DControlBlock` 增加
  `onPress` / `onRelease`；`GitGatewayBlock` 把 CI 失败状态回写到节点变量
  （`gitCiStatus` / `gitCiFailureLog`）；`useWidgetLiveInteractions` 增加
  `pendingLivePropagateRef`，把 45ms 节流改成「合并待发送的传播」并在 32ms 内收口。

## Gate

- **`/api/mailbox` 三个动词全部挂门禁**：zip 里这三条路由是裸奔的 ——
  匿名可读任意 box、可写入任意 box、可 `DELETE` 清空整个 box。本版改为
  `GET` → `gate.requireStorageReadAuth`、`POST` → `gate.requireStorageUploadAuth`、
  `DELETE` → `requireRollbackAuth`（管理员级），并把这些中间件作为
  `MailboxRoutesDeps` 的必填项（不再是「忘了传就放行」）。
- **`roomServer` 还原 admin 角色**：zip 用 `readOnly ? 'guest' : 'member'` 推角色，
  `zonePermissions` 里 `role === 'admin'` 的短路永远不成立 —— 结果持 save key 的
  管理员会被自己设的分区写锁拦住。现在由 gate 的 `decision.actor`（`admin` / `no-auth`）
  还原 `Member.role`，`join()` 显式接收。
- **删除也受分区写锁约束**：zip 只在 `upsert_node` 校验，`delete_node` 是一条绕过
  写锁的捷径，`delete_ann` 更能直接把分区本身拆掉。本版对 `delete_node`（按已存在
  节点的位置）与 `delete_ann`（按该 annotation 自身）补同一套校验，admin 除外。
- **分区策略不可被无权者改写**：`upsert_ann` 覆盖一条已带 `acl` 的 annotation 时，
  非 admin 必须对该分区自身有 `write` —— 否则任何人只要 `upsert_ann` 把自己的
  actor 写进 `acl.users` 就能解锁。
- **拒绝 zip 对 `useRoomCollaboration` 的退化版本**：zip 该文件把 v138 修正过的
  focus effect 又插回 `setTrustModalState` 的 updater 里、且仍然缺 `peer_focus`
  接收端。保留 v138 版本，不做二次覆盖。

## 验证

- 本地未执行编译与测试，判定交由 GitHub Actions：`npm run typecheck`、`npm test`、
  `node scripts/security-mutations.mjs`、`node scripts/check-gate-boundary.mjs`、
  `node scripts/check-changelog.mjs`。
- 新增测试：`tests/zonePermissions.test.ts`（304 行，纯函数评估 + 两个真实 ws 客户端
  的房间写锁拦截）、`tests/mailboxTemplate.test.ts`（217 行，Store 分箱隔离与
  REST 形状）。
