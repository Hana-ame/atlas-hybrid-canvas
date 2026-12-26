/**
 * @file src/core/templates/templateCatalog.ts
 * @description 首屏轻量模板入口与重型模板/种子蓝图按需懒加载器（v156 Phase 4）。
 *
 * 将近 2900 行的 `builtinTemplates.ts` + `seedNodes.ts` 从首屏主包剥离到独立异步 chunk，
 * 首屏仅保留极轻量的 `createEmptyBlueprint()` 与 `BLANK_WIDGET_TEMPLATE`。
 */

import type { BaseBlueprint, BlueprintTemplate } from '../types';

export function createEmptyBlueprint(): BaseBlueprint {
  return {
    version: 1,
    chunkSize: 512,
    nodes: {},
    annotations: {},
    edges: {},
  };
}

export const BLANK_WIDGET_TEMPLATE: BlueprintTemplate = {
  id: 'tpl-blank-widget',
  name: '空白自由控件',
  description: '万能组件容器卡：添加内容、按钮、输入框、拖动条、2D Pad、图片等组件并绑定变量与端口',
  group: '核心',
  kind: 'node',
  color: '#64748B',
  nodePreset: {
    width: 280,
    height: 170,
    title: '空白控件',
    body: '',
    category: '自定义',
    color: '#64748B',
    defaultVars: { contents: [] },
  },
};

let cachedBuiltinTemplatesPromise: Promise<BlueprintTemplate[]> | null = null;

/** 按需动态加载完整内置模板集（独立 chunk，带单次缓存）。 */
export function loadBuiltinTemplatesAsync(): Promise<BlueprintTemplate[]> {
  if (!cachedBuiltinTemplatesPromise) {
    cachedBuiltinTemplatesPromise = import('./builtinTemplates').then((m) => m.BUILTIN_TEMPLATES);
  }
  return cachedBuiltinTemplatesPromise;
}

/** 按需动态加载种子演示蓝图（独立 chunk，仅在空房间或离线无后端时拉取）。 */
export async function loadSeedBlueprintAsync(): Promise<BaseBlueprint> {
  const mod = await import('./seedBlueprint');
  return mod.createSeedBlueprint();
}

/** 按需动态加载跨区压测蓝图生成器（仅在工程诊断触发压测时拉取）。 */
export async function loadSpawnStressChunksAsync(): Promise<(base: BaseBlueprint) => BaseBlueprint> {
  const mod = await import('./seedBlueprint');
  return mod.spawnStressChunks;
}
