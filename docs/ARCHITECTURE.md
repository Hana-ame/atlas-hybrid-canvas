# 架构说明（v0.161）

## 目录

- `src/core/`：与 React 无关的核心模型
  - `types.ts`：蓝图、节点、组件块、模板类型
  - `nodeContents.ts`：组件流唯一解析入口与旧模型归一化
  - `textBlockBinding.ts`：文字组件 `bind` / `{{变量}}` 模板插值
  - `scriptSandbox.ts` / `runtime/scriptExecutors.ts`：统一脚本本地执行器（默认 Worker）
  - `sync/layeredStore.ts`：服务端蓝图 + 本地叠加层 + 运行时变量合并
- `src/card-engine/`：卡片渲染、内容块注册表与检查器
  - `CardSurface.tsx`：卡片外壳与组件流渲染（只读 `resolveNodeContents()`）
  - `inspector/NodeInspectorPanel.tsx`：组件/端口变量/高级（统一脚本 + 运行日志）三页签
- `src/hooks/script/`：脚本触发、按钮运行、自动运行与蓝图读写
- `src/components/`：画布控件、模板抽屉、对话框等
- `server/`：Express + WebSocket 房间服务、`/fn` 与 `/pi` 反向代理、MCP Server
- `docs/`：架构、脚本 API、后端安全与产品范围

## 唯一组件模型

1. `BlueprintNode.defaultVars.contents` 是界面唯一声明位置，类型为 `ContentFlowItem[]`（叶子组件或横向行数组）。
2. `resolveNodeContents(node)` 统一决定显示内容：
   - `defaultVars.contents` 非空 → 直接使用（唯一真相，运行时旧 `vars.contents` 不覆盖）；
   - 未声明但旧房间脚本仍输出 `effectiveVars.contents` → 只读兼容展示；
   - 更早的 `body` / `node.buttons` → 读取时归一化为内容组件，旧按钮内联 `code` 合成到统一脚本 `on(id)`。
3. 运行 `normalizeLegacyNodeModel()` 时不改写后端蓝图，只在有效节点上归一化。
4. 快速添加组件、检查器编辑、待办勾选都写回 `defaultVars.contents`。
5. 脚本返回的 `updatedVars.contents` 在节点已有声明式内容时会被过滤，避免再次出现双来源。

## 统一脚本与 /fn

- 节点脚本 `node.script` 是唯一脚本编辑入口（检查器「高级 → 统一脚本」）。
- 有后端时，渲染、点击、输入、`onChange`、按钮自动运行都调用 `runUnifiedScript()`：卡片未配置 `fnPath` 时，先按脚本内容 `PUT /fn/atlas-canvas/u_<hash>.js` 部署并在内容变化时重新部署，再 `POST /fn/atlas-canvas/u_<hash>` 执行；浏览器不执行自定义 JS。
- 纯静态部署（GitHub Pages 等）没有后端时，回退 `runInIsolatedWorker()`：
  - 默认 `worker`：把 bootstrap 放进 `Blob` Web Worker；
  - 只有显式 `VITE_ATLAS_CANVAS_JS_MODE=unrestricted` 或 `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true` 才允许主线程直跑。
- 按钮点击优先级：
  1. 内容块配置 `fnPath` → 直连 `/fn`；
  2. 旧兼容的 `proxyUrl` → `/api/proxy`；
  3. 其余 → 统一脚本 `on(buttonId)`。
- 按钮不再支持内联 `code` 执行分支。

## 数据合并

`resolveEffectiveNodes()` 将 `base`、`patch`、`defaultVars` 与本地 `runtimeVars` 合并：
- `defaultVars.contents` 存在时强制覆盖 `effectiveVars.contents`；
- 其他变量按「运行时 > 本地补丁 > 默认值」优先级生效；
- 参数绑定字段（`title`、`color`、`width` 等）从变量提取为节点属性。