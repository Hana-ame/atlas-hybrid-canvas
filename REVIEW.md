# Atlas Canvas v2 Review & 待办清单

## 核心约束备忘

> **交互需要补在card里面。**（暂时不需要补，保留到下一阶段按单张卡片逐个补实。）

## 下一阶段待补入 Card 内部的交互项（暂缓）
- [ ] `git_gateway`（`git card`）：PR 列表展开、详情与评论/合并操作交互补在 card 内部（继续经 `core/assistant` 转发）。
- [ ] `pi_agent`（`pi card`）：流式对话输出渲染、模型与提示词配置交互补在 card 内部（继续经 `core/assistant` 转发）。
- [ ] `api_poller`（轮询卡）：真实定时轮询启停与状态刷新交互补在 card 内部。
- [ ] 媒体类卡片（`image` / `video` / `pdf`）：S3 上传选择器（`MediaSourcePicker`）交互补在 card 内部（经 `core/assistant` 反代至 `s3proxy`）。

## 当前 v2 已完成并验证的功能
- [x] 单份 `state + vars` 模型（彻底移除 `defaultVars / runtimeVars / overlay`）
- [x] Cordis 全集成（全部 12 类积木与 4 套卡片预设均通过 Cordis 注册）
- [x] `core/assistant` 取代旧 Headless + 统一反代 `/api/assistant/forward`
- [x] 每房间独立 SQLite DB（`room_meta / cards / edges / room_history` 4 表）
- [x] 历史版本与整房/单卡回滚（REST + MCP 6 工具全兼容）
- [x] 模板抽屉（`TemplateDrawer`）、暗黑模式、房间克隆、房间下载、组件按条目显示
