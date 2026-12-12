/**
 * @file customTemplatesStore.ts
 * @description 用户自定义模板的 IndexedDB 读写与节点转换。
 */
import { idbGet, idbSet } from '../sync/idbStorage';
import type { BlueprintNode, BlueprintTemplate } from '../types';

const CUSTOM_TEMPLATES_KEY = 'atlas-hybrid-custom-templates-v1';

export async function loadCustomTemplates(): Promise<BlueprintTemplate[]> {
  const saved = await idbGet<unknown>(CUSTOM_TEMPLATES_KEY);
  if (!Array.isArray(saved)) return [];
  return saved.filter((item): item is BlueprintTemplate => {
    if (!item || typeof item !== 'object') return false;
    const t = item as Partial<BlueprintTemplate>;
    if (typeof t.id !== 'string' || !t.id.trim()) return false;
    if (typeof t.name !== 'string' || !t.name.trim()) return false;
    if (typeof t.color !== 'string') return false;
    if (t.kind === 'node') {
      return Boolean(t.nodePreset && typeof t.nodePreset === 'object' && typeof t.nodePreset.title === 'string');
    }
    if (t.kind === 'annotation') {
      return Boolean(t.annotationPreset && typeof t.annotationPreset === 'object');
    }
    return false;
  });
}

export async function saveCustomTemplates(templates: BlueprintTemplate[]): Promise<void> {
  await idbSet(CUSTOM_TEMPLATES_KEY, templates);
}

export function nodeToCustomTemplate(node: BlueprintNode, name: string): BlueprintTemplate {
  return {
    id: `custom-tpl-${Date.now()}`,
    name: name.trim() || node.title,
    description: `基于「${node.title}」保存的自定义模板`,
    group: '我的模板',
    kind: 'node',
    color: node.color,
    nodePreset: {
      width: node.width,
      height: node.height,
      title: node.title,
      body: node.body,
      category: node.category,
      color: node.color,
      script: node.script,
      defaultVars: { ...node.defaultVars },
      buttons: node.buttons ? node.buttons.map((b) => ({ ...b })) : [],
      inputPorts: node.inputPorts ? node.inputPorts.map((p) => ({ ...p })) : undefined,
      outputPorts: node.outputPorts ? node.outputPorts.map((p) => ({ ...p })) : undefined,
    },
  };
}
