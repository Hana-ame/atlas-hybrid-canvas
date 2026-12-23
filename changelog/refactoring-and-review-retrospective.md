# Atlas Hybrid Canvas 审阅方向与修改思路全景总结（v23 → v156）

> 沉淀日期：2026-12-23
> 覆盖范围：`v23`–`v156` 共 106 份版本级审查记录、4 份全仓库横向审查（`audit-2026-11-23` 至 `audit-2026-12-07`）及 `v148`–`v156` 四阶段架构重构
> 文档定位：按 `AGENTS.md` 登记的 `流程手册 / 规范沉淀` 归档，系统复盘至今为止的所有审阅主轴、近期重构的核心决策思路与机械化门禁体系

---

## 一、至今为止的所有审阅方向（7 大主轴）

本仓库从 `v23` 起累计沉淀了 106 份审查记录，审阅重心从早期的单点 Bug 复核，逐步演进为覆盖**安全边界、并发竞态、数据模型、架构正交性与机械化门禁**的系统性对抗审查体系。

### 1. 审阅方法论与反形式主义防线（`[Core]` / 流程）
- **独立对抗复查，不采信交付自评**：`v30`、`v33`、`v36`、`v39`、`v42`、`v48`、`v49-review-02` 连续多次抓出上游交付自带审查声称“可发布、无阻断”却遗漏真实缺陷或整体回退前版修复的问题，由此确立**逐行人工比对 + 独立负向断言**原则。
- **测试全绿 ≠ 无 Bug**：`v82-review-02`、`v88-review-01` 与 `qa-workflow-and-review-playbook.md` 明确要求每份审查诚实拆分为“已逐行阅读范围 / 实际执行验证 / 未覆盖盲区”，P0/P1 一律走 **先红测试 → 再修绿 → 再关单**。
- **流程规则机械化**：`v122`–`v123` 起通过 `scripts/check-changelog.mjs` 强制每个版本必须同时存在版本文件、审查文件与明确 `结论：`；`v134` 起进一步强制 `## Core` / `## Gate` 显式分章与 `[Core]` / `[Gate]` 问题归属标注，杜绝靠自觉执行。

### 2. 安全边界与 Gate 鉴权防线（`[Gate]`）
- **代理头、真实 IP 与限流/锁定防绕过**：`v61`、`v82`、`v121`–`v127` 反复审阅开放代理默认值、`CF-Connecting-IP` 读取与取消环回隐式信任、垃圾 `X-Forwarded-For` / `X-Real-IP` 绕过渐进锁定（统一走 `parseIpLiteral` 回退 socket IP）、IPv6 CIDR 128 位匹配与 mapped 地址归一化、WS 握手接入 `resolveClientIp`、以及限流器桶容量上限防内存耗尽。
- **出站安全、沙箱隔离与反代防穿越**：`v31`、`v41`–`v42`、`v46`、`v48`、`v89`、`v116`、`v132`–`v135`、`v141`、`v143`–`v144`、`v148` 持续核查上游密钥防泄漏、私网/IMDS/DNS Rebinding SSRF 拦截、`blocks` 内嵌 `javascript:` / `blob:` 危险 URL 拦截、零源独立 runner 沙箱与静态托管兜底、内置反代路径穿越拦截与非 SSE 请求超时、以及 `pi_agent` 出站加固。
- **房间 / 分区 / 工作流 ACL 与 Core/Gate 物理边界**：`v128` 抽离 `server/gate/` 并引入 `scripts/check-gate-boundary.mjs` 机械封堵跨界引用；`v136`、`v139`、`v141`、`v146-review-03/04`、`v148` 严审 WS 只读服务端强制、分区写锁、history 越权访问、Card 工作流房间级 Gate ACL 及 LIFO 安全校验屏蔽问题。

### 3. 并发一致性、异步竞态与状态机健壮性（`[Core]`）
- **图执行与扇出并发**：`v30`、`v39`–`v40` 聚焦并发扇出竞态与 `checkDag()` 自环/邻接表清理缺陷。
- **人机协同写冲突与水合窗口**：`v88`–`v89`、`v98` 聚焦 WS 1.5s 防抖窗口内人类编辑被 Agent `/ops` 或 `/rollback` 覆盖的竞态，推动落地 `flushRoomSnapshot()`、按房间串行队列 `runSerializedForRoom`、`expectedRevision` 乐观锁（冲突返回 `409`）与首次异步磁盘水合守卫。
- **Card-Native 状态机深度对抗审阅**：`v146-review-01` 至 `v146-review-04` 连续 4 轮对抗复查，重点围剿 `RUNNING` 重入竞态、路由编码越界、异步生命周期与唤醒缺口、以及 `v147` 滑动并发槽位池边界。

### 4. 存储持久化、数据模型与内存/IO 边界（`[Core]`）
- **消灭大文件写放大与 OOM 隐患**：`v49` 查出缓存仅按份数限额导致 OOM；`v149`–`v150` 聚焦全房间塞进单大文件导致写放大、启动全库灌入内存且永不卸载的架构病灶。
- **消灭存储双源与 JSON 偷懒列**：`v151`–`v154` 严审成员权限与房间存储分裂、隐式 `wal-jsonl` 降级后门、以及在 SQLite 表里塞入 `blueprint_json` / `data_json` / `extra_json` / `rooms_json` 的“伪关系化”做法，最终强制要求 100% Per-Component 关系型表结构并经 `PRAGMA table_info(...)` 自动化核验。

### 5. 架构正交性、全仓依赖图与去壳边界（`[Core]` & `[Gate]`）
- **依赖图零环与零枢纽**：`v145`–`v148` 建立 `scripts/check-architecture-locks.mjs`，全量扫描 `src/` + `server/`（当前 `176` 模块），强制 `0` 运行时循环依赖、`0` 含类型循环依赖、`0` 高耦合 Hub（`in >= 5 && out >= 8`）、`0` `src/core -> server` 跨端倒挂、`0` 运行时逆向分层（`core -> hooks/canvas/components/plugins/server`、`hooks -> canvas/components`）。
- **纯核零 React 与去壳防复活**：强制 `server/**`、`src/core/workflow/**`、`controlContractRegistry.ts` 零 React 依赖；严禁复活已退役的 `src/canvas/blocks/registry/`、`IMMERSIVE_BLOCK_TYPES` 与 `elyfn_runner`；严禁 `WidgetNode` 绕过 Cordis 控件手写遗留 `<button>`。

### 6. 前端交互精度、状态单一真相源与首屏性能（`[Core]`）
- **交互与几何精度**：`v23`–`v26`、`v91`–`v97`、`v100`、`v133`、`v142` 覆盖拖拽缩放弹回、双击连线标签吞事件、按钮布局抖动、重构遗漏浮动工具条、Centripetal Catmull-Rom 避让几何手算核验、以及流光动画默认关闭 + 8fps 全局节流。
- **状态单一真相源与体积治理**：`v130`–`v132` 持续拆分 `App.tsx` 并引入 Context；`v155` 彻底清剿 `App.tsx` 与 `canvasStore` 双源影子同步 `useEffect` 与 20+ setter 透传；`v156` 治理重型模板/种子静态打入首屏主包的体积膨胀问题。

### 7. 输入健壮性与 CI 构建契约一致性（`[Core]` & `[Gate]`）
- **坏输入零未捕获异常**：`v88`–`v89`、`v132` 重点检查畸形 URL 编码（`%ZZ`、`%E0%A4%A`）、路径穿越、超限载荷与边界 Schema 校验。
- **CI 与实测产物一致**：`v89`、`v118`、`v126-review-02`、`v153` 持续审阅 CI 是否前置构建 `dist-server/server.mjs` / `dist-server/mcp-server.mjs`、测试签名是否漂移、架构红线是否在 `npm ci` 之前即可秒级失败。

---

## 二、近期重构（v148 → v156）的核心修改思路

这段时间围绕 `docs/REFACTORING_PLAN.md` 完成了全部 4 个阶段的重构（`v149` → `v156`），贯穿始终的核心修改思路可归纳为五条原则：

### 1. 彻底清除降级与双轨包袱（No Fallback / No Pseudo-Relational）
- **演进路径**：`v149`（按房间物理分文件 + 隔离写队列）→ `v150`（按需懒加载 + 有界 LRU `maxLoadedRooms = 64`）→ `v151`（Per-Room SQLite3 WAL + 全局 `meta.db`）→ `v152`（彻底删掉 `wal-jsonl` 降级、`wal.jsonl`、`snapshot.json`、`STORAGE_ENGINE=file` 与整房 `blueprint_json`）→ `v154`（彻底重写为 100% 纯 Per-Component 关系型 SQLite3）。
- **核心思路**：不做“先留个 JSON 兜底”或“保留老引擎降级开关”的折中。每一条保留下来的双轨路径都会立刻变成数据漂移、写放大和测试盲区。通过 `sqliteRelationalCodec.ts` + `sqliteBackend.ts`，将每个房间的节点、端口、按钮、积木、积木属性、变量、工作流、分区标注、分区 ACL、连线、控制点、CRDT 字段版本与历史字段全部拆成 **15+ 张独立关系表**，实现全库 **零 `*_json` 列**，并通过 `applyEntityOps` 增量落盘替代整房序列化覆盖。

### 2. 全栈收归单一真相源（Single Source of Truth）
- **服务端权限收口（`v151`）**：将原本独立落盘的 `server/gate/roomPermissions.ts` 收编进全局 `meta.db`（`room_members` + `room_member_rooms`），与 `unifiedStore` 共用同一事务与生命周期。
- **前端状态收口（`v155`）**：将 `roomName`、`roomStatus`、`selectedNodeId`、`selectedEdgeId` 及全部抽屉/弹窗/模式开关态统一迁入 `src/store/canvasStore.ts`，提供引用恒定的 `canvasStoreActions`，彻底删除 `App.tsx` 中 `useEffect(() => canvasStore.setState(...))` 单向影子拷贝补丁，让 `CanvasTopBar` / `CanvasSideDrawers` / `CanvasModalsOverlay` 直接通过 `useCanvasStore(selector)` 细粒度订阅，彻底拆除 `useWorkspaceBindings` 20+ setter 透传层。

### 3. 按职责边界垂直拆巨石，保持低耦合正交分层
- **后端拆离**：
  - `v150` 从 `roomServer.ts` 抽离纯状态机 `server/roomState.ts`，抽离重复存储原语至 `server/storage/storageUtils.ts`。
  - `v156` 将 `server/gate/index.ts`（`814` → `207` 行）按职责拆分为 `gateTypes.ts`、`rateLimiter.ts`、`wsAuthorizer.ts`、`authMiddleware.ts`，保留 `index.ts` 仅作轻量聚合导出与 100% 向后兼容。
- **前端拆离**：
  - `v155` 从 `src/App.tsx`（`1110` → `485` 行）抽离 `useCanvasViewport.ts`、`useRoomLifecycle.ts`、`useCanvasGroupOps.ts` 与 `CanvasMinimapPanel.tsx`，把组合根压回清晰可读的装配层。

### 4. 首屏轻量化与重型资产按需分包
- `v156` 新增轻量入口 `src/core/templates/templateCatalog.ts`（仅含空蓝图工厂、空白卡片模板与异步加载器），切断 `App.tsx` 与核心 Hooks 对 `seedBlueprint.ts`（含千行种子节点）和 `builtinTemplates.ts`（含千行内置模板脚本）的静态导入。
- 实测首屏主包 `dist/assets/index-*.js` 从 `477.64 kB`（gzip `148.38 kB`）降至 `353.93 kB`（gzip `112.02 kB`），降幅 **`-25.9%`**；重型模板与种子蓝图自动拆分为独立懒加载 chunk（`seedBlueprint-*.js` `58.41 kB`、`builtinTemplates-*.js` `66.66 kB`）。

### 5. 经验即代码：把每条重构成果锁死进 CI 静态门禁
不靠文档口头约束，把近期所有硬性边界全部固化进 `scripts/check-architecture-locks.mjs` 与 `.github/workflows/ci.yml`：
- **Rule 1–6（`v145`–`v148`）**：全仓 `0` 环（含类型环）、`0` Hub（`in >= 5 && out >= 8`）、`0` 逆向分层、去壳防复活、纯核零 React、禁 `elyfn_runner`、禁 `installMockApi` 同步健康探测。
- **Rule 7（`v152`–`v154`）**：纯 Per-Component 关系型 SQLite3 红线——源码禁出现 `wal-jsonl` / `wal.jsonl` / `snapshot.json` / `forceWalOnly` / `blueprint_json` / `data_json` / `extra_json` / `rooms_json`、`server.ts` 禁回退 `fileStore`、强制声明 15 张 Per-Component 核心表。
- **Rule 8（`v155`）**：`src/App.tsx <= 550` 行（当前 `485` 行），严禁回退 `selectedNodeId: inspectingNodeId` 影子拷贝 `useEffect`。
- **Rule 9（`v156`）**：`src/App.tsx` 严禁静态导入 `seedBlueprint` / `builtinTemplates` / `widgetTemplates`，`server/gate/index.ts <= 250` 行（当前 `207` 行）。

---

## 三、至今为止所有修改方向演进总览（v23 → v156）

| 阶段区间 | 主导修改方向 | 标志性落地产出 |
| :--- | :--- | :--- |
| **`v23`–`v80`** | **画布渲染、交互体验、脚本沙箱与基础安全打底** | 离线分块渲染与离屏卸载、DAG 传播与并发扇出、二进制代理 SSRF/魔数校验、触屏适配、首轮全量逐行安全审计 |
| **`v81`–`v115`** | **Agent 化、MCP 接入、并发锁与对抗性 QA 体系落地** | Agent 只读/写入/`dryRun`/回档 API、`server/mcpServer.ts`、房间串行队列与乐观锁、连线避让几何收敛、`qa-workflow-and-review-playbook.md` |
| **`v116`–`v135`** | **纵深安全收口、Gate 独立解耦与 CI 流程机械化** | `TRUST_PROXY` / `CF-Connecting-IP` / IPv6 CIDR 加固、`server/gate/` 独立解耦 + `check-gate-boundary.mjs`、`check-changelog.mjs` 强制 Core/Gate 分章、零源独立 runner 沙箱与静态兜底、`CanvasWorkspaceProvider` |
| **`v136`–`v148`** | **多人协同、Cordis 控件去壳与 Card-Native 工作流引擎** | 协同节点焦点、分区 ACL 与邮件库、Pin Data 数据锁、内置零依赖反代、Cordis 全量控件插件化去壳、Card-Native CRDT 状态机 + Headless Peer + 滑动并发池、`check-architecture-locks.mjs` 正交出入度锁 |
| **`v149`–`v156`** | **四阶段架构债务清零（存储、状态、分包、模块化）** | Phase 1 分文件 + 懒加载 LRU + `RoomState` 拆离；Phase 2 100% 纯 Per-Component 关系型 Per-Room SQLite3（零 `*_json`、零降级）+ Rule 7；Phase 3 `canvasStore` SSOT + `App.tsx` 瘦身至 485 行 + Rule 8；Phase 4 模板按需懒分包（主包 `-25.9%`）+ `gate/index.ts` 拆至 207 行 + Rule 9 |

---

## 四、当前已确认的遗留与后续演进候选

1. **`server/gate/authRoutes.ts` 体积偏大（670 行）**：可按认证登录/登出、会话/Token 管理、房间成员 ACL 管理拆为子路由模块，并纳入 `check-architecture-locks.mjs` 行数红线。
2. **遗留 `server/storage/fileStore.ts` 清理评估**：`server/server.ts` 已彻底断链并被 Rule 7 锁定禁止回退，待确认无外部脚本/历史测试依赖后可评估彻底移除。
3. **跨仓安全契约一致性**：历史上在 `audit-2026-12-07-全仓库.md` 记录的跨仓 IP 工具函数去重与锁定归零窗口统一（15min vs 30min）仍属跨仓治理议题，尚未有跨仓机械门禁。
