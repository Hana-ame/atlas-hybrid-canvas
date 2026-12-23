/**
 * @file src/plugins/builtinPlugins.ts
 * @description 内置重型业务卡片的房间级 Cordis 插件别名目录（与 `cordisControls.ts` 共用同一套控件真身与 `blockType` 命名）。
 *
 * 将 `builtin:git-gateway` / `builtin:pdf-viewer` / `builtin:pi-agent` / `builtin:api-poller`
 * 统一映射到 `git_gateway` / `pdf` / `pi_agent` / `api_poller`（消除历史 `pdf_viewer` 命名割裂）：
 * - 各房间可按需在 `BaseBlueprint.cordisPlugins` 或 `rooms.setRoomPlugins(...)` 中启用或覆盖所需卡片；
 * - 切房时由 `RoomCordisManager` 自动 LIFO 回收 `registerContentBlock` 与房间本地服务。
 */

import type { CordisContext, CordisPlugin, Disposer, RoomCordisManager } from '../../core/cordis/cordisPlugin';
import type { RegisterContentBlockOptions } from '../contentBlockStore';
import { INTEGRATION_BLOCK_RENDERERS } from './controls/integrationControls';
import { MEDIA_BLOCK_RENDERERS } from './controls/mediaControls';

export interface BuiltinBlockPluginSpec {
  readonly pluginName: string;
  readonly blockType: string;
  readonly displayName: string;
  readonly category: 'devtools' | 'document' | 'agent' | 'data' | 'runtime';
  readonly immersive?: boolean;
  readonly description: string;
}

export const BUILTIN_BLOCK_SPECS: readonly BuiltinBlockPluginSpec[] = [
  {
    pluginName: 'builtin:git-gateway',
    blockType: 'git_gateway',
    displayName: 'Git Gateway',
    category: 'devtools',
    description: '只读 Git 仓库目录浏览、源码查看与文件代理卡片',
  },
  {
    pluginName: 'builtin:pdf-viewer',
    blockType: 'pdf',
    displayName: 'PDF Viewer',
    category: 'document',
    immersive: true,
    description: '内嵌 PDF 分页渲染与高亮批注卡片',
  },
  {
    pluginName: 'builtin:pi-agent',
    blockType: 'pi_agent',
    displayName: 'Pi Agent',
    category: 'agent',
    description: '可视化 AI Agent 对话、工具调用与画布编排卡片',
  },
  {
    pluginName: 'builtin:api-poller',
    blockType: 'api_poller',
    displayName: 'API Poller',
    category: 'data',
    description: '定时轮询外部 JSON 接口并驱动画布节点变量的监控卡片',
  },
] as const;

export interface BuiltinBlockPluginConfig {
  readonly renderer?: unknown;
  readonly enabled?: boolean;
  readonly [key: string]: unknown;
}

/**
 * 为指定内置卡片规格构造标准 Cordis 插件：
 * - 在当前房间作用域内提供 `builtin.block.<blockType>` 元数据服务；
 * - 若宿主通过 `canvas.registerContentBlock` 注入了内容块注册表，则自动注册并在切房时回收。
 */
export function createBuiltinBlockPlugin(
  spec: BuiltinBlockPluginSpec,
  defaultRenderer?: unknown
): CordisPlugin<BuiltinBlockPluginConfig> {
  return {
    name: spec.pluginName,
    apply(ctx: CordisContext, config: BuiltinBlockPluginConfig = {}) {
      const roomPath = ctx.inject<string>('canvas.roomPath') || 'default';
      ctx.provide(`builtin.block.${spec.blockType}`, {
        ...spec,
        roomPath,
        config,
      });

      const registerContentBlock = ctx.inject<
        (type: string, renderer: unknown, opts?: RegisterContentBlockOptions) => Disposer
      >('canvas.registerContentBlock');
      const renderer = config.renderer ?? defaultRenderer;
      if (typeof registerContentBlock === 'function' && renderer !== undefined) {
        const unregister = registerContentBlock(
          spec.blockType,
          renderer,
          spec.immersive ? { immersive: true } : undefined
        );
        ctx.effect(unregister);
      }
    },
  };
}

/**
 * 将全部内置卡片插件注册到指定 `RoomCordisManager` 目录（仅注册目录，不预挂载任何房间）。
 */
export function registerBuiltinRoomPlugins(
  manager: RoomCordisManager,
  renderers?: Partial<Record<string, unknown>>
): Disposer {
  const disposers: Disposer[] = [];
  for (const spec of BUILTIN_BLOCK_SPECS) {
    const plug = createBuiltinBlockPlugin(spec, renderers?.[spec.blockType]);
    disposers.push(manager.registerCatalogPlugin(spec.pluginName, plug));
  }
  return () => {
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      disposers[i]();
    }
  };
}

/**
 * 注册内置重型卡片的按房异步加载器（复用统一的 `plugins/controls/*` 懒加载渲染器，
 * 切房时自动 LIFO 回收并配合 `activateRoomAsync` 防竞态泄漏）。
 */
export function registerBuiltinAsyncRoomPlugins(
  manager: RoomCordisManager,
  loaders?: Partial<Record<string, () => Promise<unknown>>>
): Disposer {
  const defaultLoaders: Record<string, () => Promise<unknown>> = {
    git_gateway: async () => INTEGRATION_BLOCK_RENDERERS.git_gateway,
    pdf: async () => MEDIA_BLOCK_RENDERERS.pdf,
    pi_agent: async () => INTEGRATION_BLOCK_RENDERERS.pi_agent,
    api_poller: async () => INTEGRATION_BLOCK_RENDERERS.api_poller,
  };
  const disposers: Disposer[] = [];
  for (const spec of BUILTIN_BLOCK_SPECS) {
    const loadRenderer = loaders?.[spec.blockType] ?? defaultLoaders[spec.blockType];
    disposers.push(
      manager.registerAsyncPluginLoader(spec.pluginName, async () => {
        const renderer = loadRenderer ? await loadRenderer() : undefined;
        return createBuiltinBlockPlugin(spec, renderer);
      })
    );
  }
  return () => {
    for (let i = disposers.length - 1; i >= 0; i -= 1) {
      disposers[i]();
    }
  };
}
