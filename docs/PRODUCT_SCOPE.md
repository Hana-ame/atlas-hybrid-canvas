# Atlas Hybrid Canvas 产品范围（v0.161）

## 主打场景（核心路径）

### 1. Agent 协作看板
- 多人 / 多 Agent 在同一个房间内共享画布、变量与连线。
- 关键能力：WebSocket 协同与 CRDT 合并、分区 Zone ACL、原子 `agentOps` API、stdin/stdout MCP Server、`/api/agent/schema` 与 `/api/rooms/<room>/ops`。
- 卡片执行统一走 `/fn`（由 `pi-runner` 或 `ATLAS_FN_UPSTREAM` 提供），适合把函数执行卡、输入卡与数据源卡串成协作流水线。

### 2. 交互控件画布
- 每张卡片由 `defaultVars.contents` 的声明式组件列表定义，支持内容、按钮、单/多行输入、拖动条、2D Pad、四态图片按钮、图片、视频、PDF 与邮件库等块。
- 统一脚本（`node.script`）只处理变量与事件：`on(id)`、`onSubmit`、`onChange`、`onValidateConnect`、`emit` / `emitDownstream` / `broadcast` 等；界面本身不再由脚本动态拼装。
- 内容组件支持 `bind` 与 `{{变量.路径}}` 模板；组件 `name` 对应 `defaultVars[name]` 参数对象，脚本通过改变量对象控制文字、颜色、禁用态、按钮文案等，不需要写 `vars.contents`。
- 文本组件里的 `- [ ] / - [x]` 待办行可直接点击勾选并回写 `defaultVars.contents`。

## 实验功能（默认折叠）

模板抽屉默认只展示核心模板；以下能力标记为 `experimental`，点击抽屉里的「显示实验功能」后才会出现（也可用 URL `?experimental=1`、`localStorage['atlas:experimental']='1'` 或构建变量 `VITE_ATLAS_EXPERIMENTAL=true` 打开）：

- Mailbox 共享邮件库（`tpl-mailbox`）：依赖 `/fn` 状态持久化与外部上游，面向特定工作流，尚未进入默认核心路径。
- Pi Agent 运行卡（`tpl-pi-agent`）：依赖外部 `pi-runner` 桥接服务，按部署环境按需开启。
- 外部蓝图导入与第三方集成能力：依赖外部进程、网络与明确信任确认。

## 不做什么（边界）

- 不把不可信自定义 JS 默认放到主线程：静态回退默认隔离 Worker，只有部署方显式开启 `unrestricted` 才允许主线程直跑。
- 不再保留 `body` 与 `node.buttons` 的独立渲染/执行分支；旧数据在读取时归一化为声明式组件与统一脚本，不再新增旧模型用法。
- 不再为每类控件维护独立脚本入口；需要后端函数时，按钮统一配置 `fnPath` 走 `/fn`。