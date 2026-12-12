/**
 * @file src/plugins/builtinPlugins.ts
 * @description 内置重型业务卡片的 Cordis 插件化目录。
 *
 * 将 `git-gateway` / `pdf-viewer` / `pi-agent` / `api-poller` / `elyfn-runner`
 * 抽象为标准的房间级 Cordis 插件目录项：
 * - 核心画布保持干净零预装；
 * - 各房间可按需在 `BaseBlueprint.cordisPlugins` 或 `rooms.setRoomPlugins(...)` 中启用所需卡片；
 * - 切房时由 `RoomCordisManager` 自动 LIFO 回收 `registerContentBlock` 与房间本地服务。
 */

import type { CordisContext, CordisPlugin, Disposer, RoomCordisManager } from './cordisPlugin';

export interface BuiltinBlockPluginSpec {
  readonly pluginName: string;
  readonly blockType: string;
  readonly displayName: string;
  readonly category: 'devtools' | 'document' | 'agent' | 'data' | 'runtime';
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
    blockType: 'pdf_viewer',
    displayName: 'PDF Viewer',
    category: 'document',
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
  {
    pluginName: 'builtin:elyfn-runner',
    blockType: 'elyfn_runner',
    displayName: 'Elyfn Runner',
    category: 'runtime',
    description: '轻量函数/工作流执行器与结果回显卡片',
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

      const registerContentBlock = ctx.inject<(type: string, renderer: unknown) => Disposer>(
        'canvas.registerContentBlock'
      );
      const renderer = config.renderer ?? defaultRenderer;
      if (typeof registerContentBlock === 'function' && renderer !== undefined) {
        const unregister = registerContentBlock(spec.blockType, renderer);
        ctx.effect(unregister);
      }
    },
  };
}

/**
 * 将全部 5 个内置卡片插件注册到指定 `RoomCordisManager` 目录（仅注册目录，不预挂载任何房间）。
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
 * 以动态 `import()` 方式注册 5 个内置重型卡片的按房异步加载器：
 * 仅当某个房间在 `cordisPlugins` 中启用对应插件时，才会动态加载该卡片模块，
 * 切房时自动 LIFO 回收并配合 `activateRoomAsync` 防竞态泄漏。
 */
export function registerBuiltinAsyncRoomPlugins(
  manager: RoomCordisManager,
  loaders?: Partial<Record<string, () => Promise<unknown>>>
): Disposer {
  const defaultLoaders: Record<string, () => Promise<unknown>> = {
    git_gateway: () => import('../canvas/blocks/integrations/GitGatewayBlock').then((m) => m.GitGatewayBlock),
    pdf_viewer: () => import('../canvas/blocks/media/PdfViewerBlock').then((m) => m.PdfViewerBlock),
    pi_agent: () => import('../canvas/blocks/integrations/PiAgentBlock').then((m) => m.PiAgentBlock),
    api_poller: () => import('../canvas/blocks/integrations/ApiPollerBlock').then((m) => m.ApiPollerBlock),
    elyfn_runner: () => import('../canvas/blocks/integrations/ElyfnRunnerBlock').then((m) => m.ElyfnRunnerBlock),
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
