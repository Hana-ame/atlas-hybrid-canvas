/**
 * @file src/plugins/cordisBootstrap.ts
 * @description Cordis 一等运行时引导器：
 * 1. 在全局 `canvasHost` 上安装 `cordisCanvasPlugin`，注入 `canvas.registerContentBlock`；
 * 2. 通过 Cordis `ctx.plugin(allBuiltinControlsPlugin)` 挂载全部 15 种画布控件（不再绕过 Cordis 静态注册）；
 * 3. 向 `rooms` 目录注册全部单控件插件、控件组插件以及 `builtin:*` 懒加载目录，支持房间蓝图按需启用或覆盖。
 */
import { canvasHost, type MountedNativePlugin } from '../../core/runtime/canvasHost';
import {
  NOOP_CANVAS_NODE_ACTIONS,
  pushActiveCanvasNodeActions,
  type CanvasNodeActions,
} from '../../core/runtime/canvasNodeActions';
import { registerContentBlock } from '../contentBlockStore';
import type { BlockRenderer } from '../blocks/blockContext';
import {
  cordisCanvasPlugin,
  type CordisContext,
  type CordisRuntimeExports,
  type Disposer,
} from '../../core/cordis/cordisPlugin';
import {
  ALL_CONTROL_PACK_PLUGINS,
  ALL_INDIVIDUAL_CONTROL_PLUGINS,
  allBuiltinControlsPlugin,
} from './cordisControls';
import { registerBuiltinAsyncRoomPlugins } from './builtinPlugins';

export interface BootstrappedCordisRuntime {
  readonly mounted: MountedNativePlugin<CordisRuntimeExports>;
  readonly controlsScope: CordisContext;
  readonly exports: CordisRuntimeExports;
}

let activeBootstrap: {
  runtime: BootstrappedCordisRuntime;
  catalogDisposers: Disposer[];
} | null = null;

/**
 * 幂等初始化 Cordis 宿主与全量控件插件树。
 * 在 `main.tsx` 启动时显式调用，同时由 `contentBlockRegistry.tsx` 兜底调用以确保单测与独立渲染同样走 Cordis。
 */
export function ensureCordisRuntimeBootstrapped(): BootstrappedCordisRuntime {
  const existingMounted = canvasHost.getPlugin<CordisRuntimeExports>('cordis');
  if (
    activeBootstrap &&
    existingMounted &&
    existingMounted === activeBootstrap.runtime.mounted &&
    !existingMounted.isDisposed &&
    !activeBootstrap.runtime.controlsScope.isDisposed
  ) {
    return activeBootstrap.runtime;
  }

  const mounted =
    existingMounted && !existingMounted.isDisposed
      ? existingMounted
      : canvasHost.install(cordisCanvasPlugin, {
          registerContentBlock: (type, renderer, options) => {
            if (typeof renderer !== 'function') {
              throw new Error(`Content block renderer for "${type}" must be a function`);
            }
            return registerContentBlock(type, renderer as BlockRenderer, options);
          },
        });

  const exports = mounted.exports!;
  if (!exports.ctx.inject<CanvasNodeActions>('canvas.nodeActions')) {
    exports.ctx.provide('canvas.nodeActions', NOOP_CANVAS_NODE_ACTIONS);
  }
  const controlsScope = exports.ctx.plugin(allBuiltinControlsPlugin);

  const catalogDisposers: Disposer[] = [];
  for (const plug of ALL_INDIVIDUAL_CONTROL_PLUGINS) {
    catalogDisposers.push(exports.rooms.registerCatalogPlugin(plug.name, plug));
  }
  for (const pack of ALL_CONTROL_PACK_PLUGINS) {
    catalogDisposers.push(exports.rooms.registerCatalogPlugin(pack.name, pack));
  }
  catalogDisposers.push(exports.rooms.registerCatalogPlugin(allBuiltinControlsPlugin.name, allBuiltinControlsPlugin));
  catalogDisposers.push(registerBuiltinAsyncRoomPlugins(exports.rooms));

  const runtime: BootstrappedCordisRuntime = {
    mounted,
    controlsScope,
    exports,
  };
  activeBootstrap = { runtime, catalogDisposers };
  return runtime;
}

export function getCordisRuntime(): BootstrappedCordisRuntime | null {
  return activeBootstrap ? activeBootstrap.runtime : null;
}

/** 列出当前通过 Cordis 根作用域挂载的全部内置控件插件名称。 */
export function listMountedCordisControlPlugins(): string[] {
  if (!activeBootstrap || activeBootstrap.runtime.controlsScope.isDisposed) return [];
  return ALL_INDIVIDUAL_CONTROL_PLUGINS.map((p) => p.name);
}

/** 仅供测试清理全局 Cordis 引导状态使用。 */
export function resetCordisRuntimeForTests(): void {
  if (!activeBootstrap) return;
  const { runtime, catalogDisposers } = activeBootstrap;
  activeBootstrap = null;
  for (let i = catalogDisposers.length - 1; i >= 0; i -= 1) {
    try {
      catalogDisposers[i]();
    } catch {
      // ignore
    }
  }
  runtime.controlsScope.dispose();
  runtime.mounted.dispose();
}

/**
 * 将当前 React 画布的统一节点动作服务绑定到 Cordis 根容器，
 * 并同步到 `canvasNodeActions` 活跃栈（供 `resolveNodeActions` 自动兜底）。
 */
export function bindCordisNodeActions(actions: CanvasNodeActions): Disposer {
  const runtime = ensureCordisRuntimeBootstrapped();
  const disposeProvide = runtime.exports.ctx.provide('canvas.nodeActions', actions);
  const disposeActive = pushActiveCanvasNodeActions(actions);
  return () => {
    disposeActive();
    disposeProvide();
  };
}

/** 读取当前绑定在 Cordis 根容器上的统一节点动作服务。 */
export function getCordisNodeActions(): CanvasNodeActions {
  const runtime = ensureCordisRuntimeBootstrapped();
  return runtime.exports.ctx.inject<CanvasNodeActions>('canvas.nodeActions') ?? NOOP_CANVAS_NODE_ACTIONS;
}
