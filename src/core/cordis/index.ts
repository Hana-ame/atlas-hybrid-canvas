import type { ReactNode } from 'react';
import type { AssistantRequestInput } from '../assistant/types';
import type { CardRecord, ContentBlock } from '../types';

export type Disposer = () => void;

export type CordisBlockCategory = 'basic' | 'interactive' | 'media' | 'integration' | 'custom';

export interface BlockPreviewRenderCtx {
  card: CardRecord;
  isSelected: boolean;
  onSelect: () => void;
  onVarChange: (key: string, value: unknown) => void;
  onDispatch: (req: AssistantRequestInput) => void;
}

export interface BlockEditorRenderCtx {
  card: CardRecord;
  onPatch: (patch: Record<string, unknown>) => void;
}

export interface CordisBlockDefinition<T extends ContentBlock = ContentBlock> {
  readonly pluginName: string;
  readonly blockType: string;
  readonly displayName: string;
  readonly category: CordisBlockCategory;
  readonly createDefault: () => T;
  readonly summarize: (block: T) => string;
  readonly renderPreview: (block: T, ctx: BlockPreviewRenderCtx) => ReactNode;
  readonly renderEditor: (block: T, ctx: BlockEditorRenderCtx) => ReactNode;
}

export interface CordisCardPreset {
  readonly pluginName: string;
  readonly presetId: string;
  readonly title: string;
  readonly category: string;
  readonly createCard: (id?: string) => CardRecord;
}

export interface CordisPluginObject<C = unknown> {
  readonly name: string;
  apply(ctx: CordisContext, config?: C): void | Disposer;
}

export type CordisPlugin<C = unknown> =
  | CordisPluginObject<C>
  | ((ctx: CordisContext, config?: C) => void | Disposer);

/**
 * 极简 Cordis 插件内核：
 * - 所有卡片预设（CardPreset）与卡片内积木（Block）必须通过 Cordis 插件注册
 * - CardPreview 与 CardEditor 只消费 CordisContext 注册表，零硬编码分支
 */
export class CordisContext {
  private readonly blocks = new Map<string, CordisBlockDefinition>();
  private readonly presets = new Map<string, CordisCardPreset>();
  private readonly pluginDisposers = new Map<string, Disposer[]>();
  private readonly listeners = new Set<() => void>();

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  subscribe(listener: () => void): Disposer {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  plugin<C = unknown>(plugin: CordisPlugin<C>, config?: C): Disposer {
    const name =
      typeof plugin === 'function' ? plugin.name || `anonymous-${this.pluginDisposers.size + 1}` : plugin.name;
    // 同名插件热替换前先卸载旧注册
    this.disposePlugin(name);

    const disposers: Disposer[] = [];
    const scoped = this.createScopedView(disposers);
    const ret = typeof plugin === 'function' ? plugin(scoped, config) : plugin.apply(scoped, config);
    if (typeof ret === 'function') disposers.push(ret);
    this.pluginDisposers.set(name, disposers);
    this.emit();

    return () => this.disposePlugin(name);
  }

  private createScopedView(disposers: Disposer[]): CordisContext {
    const root = this;
    return Object.create(root, {
      registerBlock: {
        value: <T extends ContentBlock>(def: CordisBlockDefinition<T>): Disposer => {
          const d = root.registerBlock(def);
          disposers.push(d);
          return d;
        },
      },
      registerCardPreset: {
        value: (preset: CordisCardPreset): Disposer => {
          const d = root.registerCardPreset(preset);
          disposers.push(d);
          return d;
        },
      },
    }) as CordisContext;
  }

  disposePlugin(name: string): void {
    const list = this.pluginDisposers.get(name);
    if (!list) return;
    for (const d of list.reverse()) d();
    this.pluginDisposers.delete(name);
    this.emit();
  }

  listPlugins(): string[] {
    return [...this.pluginDisposers.keys()];
  }

  registerBlock<T extends ContentBlock>(def: CordisBlockDefinition<T>): Disposer {
    this.blocks.set(def.blockType, def as unknown as CordisBlockDefinition);
    this.emit();
    return () => {
      if (this.blocks.get(def.blockType)?.pluginName === def.pluginName) {
        this.blocks.delete(def.blockType);
        this.emit();
      }
    };
  }

  registerCardPreset(preset: CordisCardPreset): Disposer {
    this.presets.set(preset.presetId, preset);
    this.emit();
    return () => {
      if (this.presets.get(preset.presetId)?.pluginName === preset.pluginName) {
        this.presets.delete(preset.presetId);
        this.emit();
      }
    };
  }

  getBlock(blockType: string): CordisBlockDefinition | undefined {
    return this.blocks.get(blockType);
  }

  listBlocks(): CordisBlockDefinition[] {
    return [...this.blocks.values()];
  }

  getCardPreset(presetId: string): CordisCardPreset | undefined {
    return this.presets.get(presetId);
  }

  listCardPresets(): CordisCardPreset[] {
    return [...this.presets.values()];
  }
}

export function defineCardBlockPlugin<T extends ContentBlock>(
  def: Omit<CordisBlockDefinition<T>, 'pluginName'> & { name: string }
): CordisPluginObject {
  return {
    name: def.name,
    apply(ctx) {
      return ctx.registerBlock<T>({
        ...def,
        pluginName: def.name,
      });
    },
  };
}

export function defineCardPresetPlugin(
  def: Omit<CordisCardPreset, 'pluginName'> & { name: string }
): CordisPluginObject {
  return {
    name: def.name,
    apply(ctx) {
      return ctx.registerCardPreset({
        ...def,
        pluginName: def.name,
      });
    },
  };
}
