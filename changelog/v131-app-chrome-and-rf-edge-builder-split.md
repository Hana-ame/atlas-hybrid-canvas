# v131 — App.tsx 全面瘦身至 1,200 行以内，消除全栈最后一条组合根体积告警

> 发布日期：2026-12-08

## 重构（Refactored）

- **新增 `src/core/rfEdgeBuilder.ts`**：抽离 `rfEdges` 投影纯函数 `buildReactFlowEdges()`。
- **新增 `src/components/CanvasTopBar.tsx`**：抽离顶栏三区控制台 JSX。
- **新增 `src/components/CanvasSideDrawers.tsx`**：抽离左侧模板库抽屉、右侧属性/历史/连线面板与浮动提示条。
- **新增 `src/components/CanvasModalsOverlay.tsx`**：抽离搜索/快捷添加、脚本信任锁、协同房间、保存密钥及插件浮层合集。
- **新增 `src/hooks/useCanvasBackendSave.ts` & `src/hooks/useTemplateInstantiation.ts`**：抽离后端发布保存、压测生成与模板实例化避让逻辑。
- **`src/App.tsx` 降至 1,195 行以内**（较 v128 的 1,541 行减少约 350 行），彻底消除 `[ROUTER-BLOAT]` 软告警；版本对齐 `0.131.0`。
