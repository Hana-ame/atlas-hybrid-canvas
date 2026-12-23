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
  description: '无预设按钮的干净节点，随时点击编辑扩展',
  group: '其他',
  kind: 'node',
  color: '#334155',
  nodePreset: {
    width: 260,
    height: 150,
    title: '新控件',
    body: '点击卡片在右侧面板编辑正文内容…',
    category: '通用',
    color: '#334155',
    defaultVars: {},
    buttons: [],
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
