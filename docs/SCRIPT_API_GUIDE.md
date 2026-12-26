# 统一脚本 API 指南（v0.161）

统一脚本位于节点的 `script` 字段，在检查器 **高级 → 统一脚本** 中编辑。它只处理变量、事件与外部副作用，**不负责生成界面**；界面由 `defaultVars.contents` 声明。

## 声明式组件与脚本变量

- 文字组件：`{ type: 'text', name: 'statusText', text: '当前：{{count}}' }`
  - `bind: 'count'` 可直接显示 `vars.count`；
  - `text` 中的 `{{路径}}` 会从节点变量插值（支持 `a.b`）。
- 组件参数对象：给组件设置 `name: 'statusText'`，脚本写 `vars.statusText = { text: '…', color: '#10B981', bold: true }`，渲染时自动合并参数。
- 按钮：`{ type: 'button', id: 'inc', label: '+1', name: 'incBtn', variant: 'primary' }`
  - 点击默认调用统一脚本 `on('inc', ...)`；
  - 配置 `fnPath: '/fn/...'` 则直接调用后端 `/fn`；
  - 静态页（无后端）默认用隔离 Worker 执行统一脚本。

## 可用回调

```js
on('btnId', async () => { vars.count = (Number(vars.count) || 0) + 1; });
onSubmit('inputId', (value) => { vars.draft = ''; });
onChange(['valA', 'valB'], () => { vars.sum = Number(vars.valA) + Number(vars.valB); });
onValidateConnect((info) => info.source === info.target ? { ok: false, reason: '禁止自环' } : { ok: true });
```

## 可用上下文

- `vars`：节点变量；可改自身变量并驱动组件参数。
- `ctx`：当前节点实体信息（`ctx.entity`）。
- `lib`：`lib.now()`、`lib.inc(key, delta)`、`lib.evalJs(...)` 等工具。
- `widgets`：`widgets.get(id)`、`widgets.inputs(port?)`、`widgets.outputs(port?)`、`widgets.checkDag(from, to)`、`widgets.create(...)`。
- `emit(targetId, event, payload)` / `emitDownstream(event, payload, port?)` / `broadcast(event, payload)`。
- `canvas`：画布背景注释等操作（`canvas.setAnnotationBg(...)`）。
- `log(...args)`：写入检查器运行日志。

## 约束

- 不要再写 `vars.contents = [...]`：已有声明式内容的节点会丢弃脚本返回的 `contents`；旧房间靠兼容层只读展示，用户首次编辑组件时迁移。
- 按钮内联 `code` 不再是独立入口；事件逻辑写进统一脚本，或给按钮配置 `fnPath` 直连 `/fn`。
- 静态页（GitHub Pages）默认 Worker 执行；仅受信任部署在显式设置 `VITE_ATLAS_CANVAS_JS_MODE=unrestricted`（或 `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true`）后允许主线程直跑。