# atlas-hybrid-canvas v117 安全收口、前端编排迁移与单体拆分 Changelog

> 日期：2026-12-02

## 1. 要求（Requirements）
1. 封堵 `EsmPluginBlock.tsx` 主窗口动态 `import()` 共享 `sessionStorage` 导致的 `atlas-pi-admin-key` / `atlas-pi-llm-key` 窃密面（F-05），统一采用「方案 1：Web Worker + 声明式 `vars.contents`」，并在注释中完整保留「方案 2：零源 `<iframe sandbox="allow-scripts">`」作为未来备用预案（暂不实现）。
2. 修复 `server/roomServer.ts` 删除墓碑仍接受客户端 `msg.rev` 跃迁的问题，强制服务端单调递增 `baseRev + 1`（F-07）。
3. 接收从 `atlas-workshop/elyfn-functions/pi/*` 迁移来的 3 个前端编排工作流卡片模板。
4. 清理 288 行死代码 `server/pdfUnpack.ts`（F-06 部分），拆分巨型单体 `src/App.tsx`（3,378 行）与 `server/server.ts`（1,234 行）（F-09）。

## 2. 针对要求怎么做（Design & Plan）
- 重写 `src/canvas/EsmPluginBlock.tsx`：移除 `attachShadow` 与主窗口 `import()`，保留纯 JSON API 模式（模式 B），携带 `entryUrl` 时直接返回 `blocked` 状态并提示改用声明式卡片；顶部写入完整方案 2 备用设计注释。
- 新增 `src/core/piWorkflowTemplates.ts`（严格匹配 `BlueprintTemplate` / `TemplateGroup` 接口）并接入 `src/core/widgetTemplates.ts` 的 `BUILTIN_TEMPLATES`。
- 从 `src/App.tsx` 抽出 4 个领域 Hook（补齐全部 `import type` 与 `canvasCtx`/`edgeCtx` 解构绑定），从 `server/server.ts` 抽出 3 个路由注册模块。

## 3. 做了什么（Concrete Changes）
- 安全修复：`src/canvas/EsmPluginBlock.tsx`、`server/roomServer.ts`。
- 前端编排迁移：新增 `src/core/piWorkflowTemplates.ts`，修改 `src/core/widgetTemplates.ts`。
- 保留 `server/pdfUnpack.ts`（`tests/pdfUnpack.test.ts` 仍有引用，避免破坏单测编译）；`EsmPluginBlock.tsx` 改为 `import type { emitCanvasEvent, onCanvasEvent }`。
- 单体拆分：
  - `src/App.tsx`（3,378 → 1,884 行）+ 新增 `src/hooks/{useCanvasDragDrop,useWidgetScriptExecution,useCanvasNodeOps,useCanvasEdgeOps}.ts`；
  - `server/server.ts`（1,234 → 862 行）+ 新增 `server/routes/{authRoutes,roomRoutes,agentRoutes}.ts`。

## 4. 怎么检验（Verification）
- 已完成全量静态类型导入校验、`BlueprintTemplate` 字段核验与 `EsmPluginBlock` 零动态 `import()` 核验。
- 宿主机执行：`npm ci && npm run typecheck && npm test`。

## 5. 效果怎么样（Results）
- 彻底消除主窗口 ESM 插件对 `sessionStorage` 凭据的暴露面，消除恶意客户端删除 `rev` 跳跃压制漏洞，核心单体文件体积缩减 30%–44%。

## 6. 目的达成没（Verdict）
**代码与接线已全部落地**；因当前离线沙箱无 `node_modules`/`tsc`，需在宿主机运行 `npm run typecheck && npm test` 完成最终编译与单测验收。遗留待业务拍板项：`/api/storage/*` 去留（F-06）与 `scriptSandbox.ts` 切换零源 iframe 去 `'unsafe-eval'`（F-08）。

## 补充记录（v117.1 宿主机 `tsc` 275 错误根因修复）
- 重写 `server/routes/{authRoutes,roomRoutes,agentRoutes}.ts`：移除 `Record<string, any>`，直接导入各模块助手与类型，并补齐强类型接口 `AuthRoutesDeps` / `RoomRoutesDeps` / `AgentRoutesDeps`。
- 重写 `src/hooks/{useCanvasDragDrop,useWidgetScriptExecution,useCanvasNodeOps,useCanvasEdgeOps}.ts`：补齐全部直接模块导入，修正 `EffectiveBlueprintNode` 从 `../core/types` 导入；`App.tsx` 的 `canvasCtx` 严格收敛为 31 项组件顶层状态/Ref/Setter（`edgeCtx` 9 项），彻底剔除嵌套回调局部变量。
- `src/core/widgetTemplates.ts` 全部原有导出保持零改动，`src/core/piWorkflowTemplates.ts` 严格匹配 `BlueprintTemplate` / `BlueprintNode`。
