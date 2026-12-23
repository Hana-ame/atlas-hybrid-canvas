# Changelog

## [2.0.0] - 2026-12-23

### 架构重构（相对 0.161.0）
- **单份 `state + vars` 模型**：彻底移除 `BaseBlueprint / LocalOverlayState / nodePatches / defaultVars / runtimeVars / effectiveVars` 三层叠加，Canvas WebUI 成为唯一实时真值。
- **Cordis 全卡片插件集成**：新增 `src/core/cordis/` 与 `src/plugins/`，全部 12 类积木（`text / input / slider / button / image / video / pdf / image_button / pad_2d / git_gateway / pi_agent / api_poller`）与 4 套卡片预设全部通过 Cordis 注册；`CardPreview` 与 `CardEditor` 零硬编码分支。
- **`core/assistant` 取代旧 `CardHeadlessRunner` 并接管全部反代**：
  - 下线服务端 `cardHeadlessRunner.ts`、`cardWorkflowRoutes.ts`、`browserCardRunner.ts`。
  - 前端请求统一走 `AssistantBus.dispatch()` → 后端 `server/assistantProxy.ts`（`POST /api/assistant/forward`）反代至无状态上游服务（`git-gateway`、`pi-runner`、`s3proxy`），统一接管反馈并回写单份 `state + vars`。
- **Per-Room SQLite（4 张表）**：从 25 张关系表瘦身为每房间独立 `.sqlite` 文件，仅存 `room_meta`、`cards(state_json, vars_json)`、`edges`、`room_history`。
- **MCP Server 重构**：`server/mcpServer.ts` 改为直连 Per-Room SQLite，保持 JSON-RPC 2.0 协议与全部 6 个工具兼容（`atlas_list_rooms`、`atlas_list_templates`、`atlas_inspect_room`、`atlas_apply_ops`、`atlas_get_history`、`atlas_rollback_room`）。
- **独立组件与功能补齐**：抽出零 `@xyflow/react` 依赖的 `CardPreview` 与极简 `CardEditor`（圆点内嵌勾选选色、芯片直接拖拽并同行/拆行、`/fn` 单输入框实时候选、滑块 `min/max/step/unit`），并补齐模板抽屉（`TemplateDrawer`）、暗黑模式、组件按条目显示、房间克隆、房间下载、历史版本与整房/单卡回滚。

### 与之前版本（0.161.0）的 Gap 记录

> **Review 核心约束：交互需要补在card里面。**（当前版本按要求暂不补齐，留待后续按单张卡片逐项补实。）

| 模块 | 0.161.0 能力 | 2.0.0 现状 | 后续计划 / 备注 |
| :--- | :--- | :--- | :--- |
| **重型积木内部交互** | `GitGatewayBlock` PR 详情/评论、`PiAgentBlock` 流式对话与配置、`ApiPollerBlock` 真实定时轮询、`MediaSourcePicker` S3 上传 | 已通过 Cordis 接入基础预览、编辑与 `assistant` 转发 | **交互需要补在card里面**（暂缓，见 `REVIEW.md`） |
| **小众积木** | `MailboxBlock`、`EsmPluginBlock` | 未迁入 | 按需作为独立 Cordis 插件补充 |
| **画布外围能力** | 批注/分区框（`annotations` + Zone ACL）、看板/表格多视图（`CanvasProjectionViews`） | 未迁入 | 保持画布壳子轻量化，按需再加 |
| **安全与权限网关** | `server/gate/*`（Session、房间成员权限、限流、WS 鉴权） | 仅保留 `assistantProxy` 目标白名单与路径穿越校验 | 公网多人部署前按需补回中间件 |
| **协同与旧库迁移** | CRDT 字段级合并、WebRTC P2P、25 表旧库读写 | 整房间 `PUT` + WS 广播（LWW），全新 Per-Room 4 表 | 如需承接老线上数据再补一次性迁移脚本 |
