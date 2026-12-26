/**
 * @file nodeContents.ts
 * @description 控件组件的唯一解析入口：优先读取 defaultVars.contents（声明式唯一真相）。
 *
 * 兼容层只做「读取时归一化」，不再在渲染/检查器里保留 body、node.buttons、
 * effectiveVars.contents 多套并行分支：
 * 1. 新数据与已迁移数据只认 defaultVars.contents；
 * 2. 旧房间若没有声明式 contents，但脚本仍在运行时计算了 vars.contents，则只读回退展示；
 * 3. 更早的 body / node.buttons 字段在读取时一次性归一化为文本/按钮组件，不覆写用户数据。
 */
import type {
  AnyContentBlock,
  BlueprintNode,
  ContentFlowItem,
  EffectiveBlueprintNode,
  WidgetButtonSpec,
} from './types';

type ContentSourceNode = Pick<BlueprintNode, 'id' | 'body' | 'buttons' | 'script'> & {
  defaultVars?: Record<string, unknown>;
  effectiveVars?: Record<string, unknown>;
};

function isNonEmptyArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0;
}

/** 旧 body / node.buttons 转成声明式组件数组。 */
export function migrateLegacyBodyAndButtons(node: Pick<BlueprintNode, 'id' | 'body' | 'buttons'>): ContentFlowItem[] {
  const items: ContentFlowItem[] = [];
  if (typeof node.body === 'string' && node.body.trim()) {
    const block: AnyContentBlock = {
      type: 'text',
      id: `body-${node.id}`,
      text: node.body,
    };
    items.push(block);
  }
  for (const btn of node.buttons ?? []) {
    const block: AnyContentBlock = btn.actionType === 'proxy_http'
      ? {
          type: 'button',
          id: btn.id,
          label: btn.label,
          variant: btn.variant,
          proxyUrl: btn.proxyUrl,
          proxyMethod: btn.proxyMethod,
          proxyBody: btn.proxyBody,
          useProxy: btn.useProxy,
        }
      : {
          type: 'button',
          id: btn.id,
          label: btn.label,
          variant: btn.variant,
          ...(btn.fnPath ? { fnPath: btn.fnPath } : {}),
        };
    items.push(block);
  }
  return items;
}

/** 旧按钮内联 code 合成到统一脚本的 on(id) 事件处理，避免继续保留独立执行入口。 */
export function synthesizeLegacyButtonScript(buttons: WidgetButtonSpec[] | undefined): string {
  if (!Array.isArray(buttons) || buttons.length === 0) return '';
  const blocks: string[] = [];
  for (const btn of buttons) {
    if (btn.actionType !== 'script' || !btn.code || !btn.code.trim()) continue;
    blocks.push(`on(${JSON.stringify(btn.id)}, async () => {\n${btn.code}\n});`);
  }
  return blocks.join('\n');
}

/**
 * 读取节点当前应渲染的组件流：
 * - defaultVars.contents 非空：唯一真相（即使运行时旧值存在也不覆盖声明）；
 * - 否则若旧脚本计算了 effectiveVars.contents：只读兼容回退（用户首次编辑会写回声明）；
 * - 否则把旧 body / node.buttons 归一化为文本/按钮组件。
 */
export function resolveNodeContents(node: ContentSourceNode): ContentFlowItem[] {
  const declared = node.defaultVars?.contents;
  // 显式声明过 contents（包括空数组 []，表示用户清空了组件）即以声明为准，不再回退旧字段。
  if (Array.isArray(declared)) {
    return declared as ContentFlowItem[];
  }
  const legacyRuntime = node.effectiveVars?.contents;
  if (isNonEmptyArray(legacyRuntime)) {
    return legacyRuntime as ContentFlowItem[];
  }
  return migrateLegacyBodyAndButtons(node);
}

export function hasDeclaredContents(node: Pick<BlueprintNode, 'defaultVars'>): boolean {
  return isNonEmptyArray(node.defaultVars?.contents);
}

/**
 * 将节点旧模型（body / buttons / 按钮内联 code）在内存中归一化为声明式内容与统一脚本。
 * 仅生成新的 effective 节点，不直接改写后端蓝图。
 */
function mergeUnifiedScript(existing: string | undefined, addition: string): string | undefined {
  const base = typeof existing === 'string' ? existing.trimEnd() : '';
  const extra = addition.trim();
  if (!extra) return base || undefined;
  if (!base) return extra;
  if (base.includes(extra)) return base;
  return `${base}\n${extra}`;
}

export function normalizeLegacyNodeModel(node: EffectiveBlueprintNode): EffectiveBlueprintNode {
  const declared = node.defaultVars?.contents;
  const hasDeclared = Array.isArray(declared);
  const legacyButtons = Array.isArray(node.buttons) ? node.buttons : [];
  const hasLegacyButtons = legacyButtons.length > 0;
  if (hasDeclared) {
    // 声明式节点如仍残留旧 buttons 内联 code，合并进统一脚本，避免点击静默失效；
    // 旧 buttons 不再保留独立执行入口。
    const legacyScript = synthesizeLegacyButtonScript(legacyButtons);
    if (!legacyScript && !hasLegacyButtons && !node.body) return node;
    return {
      ...node,
      body: '',
      buttons: undefined,
      script: mergeUnifiedScript(node.script, legacyScript),
    };
  }

  const hasLegacyRuntimeContents = isNonEmptyArray(node.effectiveVars?.contents);
  const hasLegacyBody = typeof node.body === 'string' && node.body.trim().length > 0;
  // 旧脚本仍在使用 vars.contents 动态生成界面时，不能把正文提前升格为声明式内容，
  // 否则脚本输出会被「声明式唯一真相」过滤掉；保留只读兼容，等迁移脚本后再切声明式。
  const scriptWritesContents = typeof node.script === 'string' && /vars\.contents\s*=/.test(node.script);
  if (hasLegacyRuntimeContents || scriptWritesContents) {
    const legacyScript = synthesizeLegacyButtonScript(legacyButtons);
    if (legacyScript) {
      return { ...node, script: mergeUnifiedScript(node.script, legacyScript), buttons: undefined };
    }
    return node;
  }

  if (!hasLegacyBody && !hasLegacyButtons) return node;

  const migratedContents = migrateLegacyBodyAndButtons(node);
  const nextDefaultVars = {
    ...(node.defaultVars ?? {}),
    contents: migratedContents,
  };
  const legacyScript = synthesizeLegacyButtonScript(legacyButtons);
  return {
    ...node,
    body: '',
    buttons: undefined,
    script: mergeUnifiedScript(node.script, legacyScript),
    defaultVars: nextDefaultVars,
    effectiveVars: {
      ...(node.effectiveVars ?? {}),
      contents: migratedContents,
    },
  };
}

/** 从组件流里提取可供脚本读取的纯文本（合并所有文字组件，每块一行）。 */
export function contentsToPlainText(items: unknown): string {
  if (!Array.isArray(items)) return '';
  const parts: string[] = [];
  for (const item of items) {
    if (Array.isArray(item)) {
      const nested = contentsToPlainText(item);
      if (nested) parts.push(nested);
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, unknown>;
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

/**
 * 按块 id 替换组件流中的叶子块（保留行数组结构），用于文字组件里待办复选框回写。
 */
export function replaceFlowBlockById(
  items: ContentFlowItem[],
  blockId: string,
  updater: (block: AnyContentBlock) => AnyContentBlock
): ContentFlowItem[] {
  let changed = false;
  const next: ContentFlowItem[] = items.map((item) => {
    if (Array.isArray(item)) {
      let rowChanged = false;
      const nextRow = item.map((leaf) => {
        const block = leaf as AnyContentBlock & { id?: string };
        if (block.id !== blockId) return leaf;
        const updated = updater(leaf as AnyContentBlock);
        if (updated !== leaf) {
          changed = true;
          rowChanged = true;
        }
        return updated;
      });
      return rowChanged ? nextRow : item;
    }
    const block = item as AnyContentBlock & { id?: string };
    if (block.id !== blockId) return item;
    const updated = updater(item as AnyContentBlock);
    if (updated !== item) {
      changed = true;
      return updated;
    }
    return item;
  });
  return changed ? next : items;
}