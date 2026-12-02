/**
 * @file canvasHost.ts
 * @description 0 出度叶子原语：Atlas Hybrid Canvas 原生宿主扩展底座（不绑定 Cordis，纯 TypeScript 零 Node 依赖）。
 *
 * 架构分层：
 * - Layer 0（本模块）：Canvas 本体自带的极简扩展插槽（全局浮层、类型化事件总线、原生插件挂载），
 *   Canvas 自身的开箱能力与原生插件无需依赖 Cordis 即可直接注册与卸载；
 * - Layer 1（如 `src/plugins/cordisPlugin.ts`）：Cordis 仅作为 Canvas 的一个可选插件挂载在本宿主之上；
 * - Layer 2（`dsh-*` 生态插件）：作为 Cordis 插件的子插件按需动态安装与卸载。
 */

export type Disposer = () => void;

export interface AgentStatusEvent {
  nodeId: string;
  status: string;
  backend?: string;
  timestamp?: number;
  detail?: string;
}

export interface CanvasEventMap {
  'agent/status': AgentStatusEvent;
  [event: string]: unknown;
}

export type CanvasOverlayRenderer = () => unknown;

export interface CanvasOverlayEntry {
  id: string;
  owner: string;
  zIndex: number;
  render: CanvasOverlayRenderer;
}

export interface NativeCanvasPlugin<TConfig = Record<string, unknown>, TExports = unknown> {
  name: string;
  setup: (host: CanvasHost, config: TConfig) => { exports?: TExports; dispose?: Disposer } | Disposer | void;
}

export interface MountedNativePlugin<TExports = unknown> {
  readonly name: string;
  readonly exports: TExports | undefined;
  readonly isDisposed: boolean;
  dispose: Disposer;
}

export class CanvasHost {
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  private readonly overlays = new Map<string, CanvasOverlayEntry>();
  private readonly overlaySubscribers = new Set<() => void>();
  private readonly mountedPlugins = new Map<string, MountedNativePlugin<unknown>>();
  private overlaySnapshot: readonly CanvasOverlayEntry[] = Object.freeze([]);

  private rebuildOverlaySnapshot(): void {
    const list = Array.from(this.overlays.values()).sort((a, b) => {
      if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
      return a.id.localeCompare(b.id);
    });
    this.overlaySnapshot = Object.freeze(list);
    for (const sub of Array.from(this.overlaySubscribers)) {
      try {
        sub();
      } catch {
        // isolate subscriber errors
      }
    }
  }

  /** 订阅 Canvas 原生事件总线，返回退订函数。 */
  on<K extends keyof CanvasEventMap>(
    event: K,
    listener: (payload: CanvasEventMap[K]) => void
  ): Disposer {
    const key = String(event);
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    const fn = listener as (payload: unknown) => void;
    set.add(fn);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const cur = this.listeners.get(key);
      if (!cur) return;
      cur.delete(fn);
      if (cur.size === 0) this.listeners.delete(key);
    };
  }

  /** 广播 Canvas 原生事件，隔离单个监听器异常。 */
  emit<K extends keyof CanvasEventMap>(event: K, payload: CanvasEventMap[K]): void {
    const set = this.listeners.get(String(event));
    if (!set || set.size === 0) return;
    for (const fn of Array.from(set)) {
      try {
        fn(payload);
      } catch {
        // isolate plugin listener error so canvas core stays stable
      }
    }
  }

  /** 注册全局画布浮层（供原生插件或 Cordis 插件桥接使用），返回注销函数。 */
  registerOverlay(entry: {
    id: string;
    render: CanvasOverlayRenderer;
    zIndex?: number;
    owner?: string;
  }): Disposer {
    const id = String(entry.id || '').trim();
    if (!id) throw new Error('Overlay id must be non-empty');
    const record: CanvasOverlayEntry = {
      id,
      owner: entry.owner || 'canvas-native',
      zIndex: typeof entry.zIndex === 'number' && Number.isFinite(entry.zIndex) ? entry.zIndex : 40,
      render: entry.render,
    };
    this.overlays.set(id, record);
    this.rebuildOverlaySnapshot();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      if (this.overlays.get(id) === record) {
        this.overlays.delete(id);
        this.rebuildOverlaySnapshot();
      }
    };
  }

  /** 获取当前激活浮层的不可变快照（兼容 React useSyncExternalStore）。 */
  getOverlays(): readonly CanvasOverlayEntry[] {
    return this.overlaySnapshot;
  }

  /** 订阅浮层列表变更（兼容 React useSyncExternalStore）。 */
  subscribeOverlays(listener: () => void): Disposer {
    this.overlaySubscribers.add(listener);
    return () => {
      this.overlaySubscribers.delete(listener);
    };
  }

  /** 安装一个 Canvas 原生插件（无需依赖 Cordis；Cordis 本身亦通过本接口挂载）。 */
  install<TConfig = Record<string, unknown>, TExports = unknown>(
    plugin: NativeCanvasPlugin<TConfig, TExports>,
    config?: TConfig
  ): MountedNativePlugin<TExports> {
    if (!plugin || typeof plugin.setup !== 'function' || !String(plugin.name || '').trim()) {
      throw new Error('NativeCanvasPlugin must provide a non-empty name and setup(host, config) function');
    }
    const name = plugin.name.trim();
    if (this.mountedPlugins.has(name)) {
      throw new Error(`Canvas plugin "${name}" is already installed`);
    }

    const result = plugin.setup(this, (config ?? {}) as TConfig);
    let customDispose: Disposer | undefined;
    let pluginExports: TExports | undefined;

    if (typeof result === 'function') {
      customDispose = result;
    } else if (result && typeof result === 'object') {
      customDispose = typeof result.dispose === 'function' ? result.dispose : undefined;
      pluginExports = result.exports;
    }

    let disposed = false;
    const handle: MountedNativePlugin<TExports> = {
      name,
      get exports() {
        return pluginExports;
      },
      get isDisposed() {
        return disposed;
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        this.mountedPlugins.delete(name);
        try {
          customDispose?.();
        } catch {
          // isolate teardown failure
        }
      },
    };

    this.mountedPlugins.set(name, handle as MountedNativePlugin<unknown>);
    return handle;
  }

  /** 查询已安装的 Canvas 原生插件句柄。 */
  getPlugin<TExports = unknown>(name: string): MountedNativePlugin<TExports> | undefined {
    return this.mountedPlugins.get(name) as MountedNativePlugin<TExports> | undefined;
  }

  /** 列出当前已安装的 Canvas 原生插件名称。 */
  listPlugins(): string[] {
    return Array.from(this.mountedPlugins.keys());
  }

  /** 卸载所有已安装插件并清空浮层与事件监听（常用于测试隔离或完全重置）。 */
  disposeAll(): void {
    const handles = Array.from(this.mountedPlugins.values()).reverse();
    for (const h of handles) {
      h.dispose();
    }
    this.mountedPlugins.clear();
    this.overlays.clear();
    this.listeners.clear();
    this.rebuildOverlaySnapshot();
  }
}

/** 全局默认 Canvas 宿主实例（默认零预装插件，保持干净开箱状态） */
export const canvasHost = new CanvasHost();

export function emitCanvasEvent<K extends keyof CanvasEventMap>(
  event: K,
  payload: CanvasEventMap[K]
): void {
  canvasHost.emit(event, payload);
}

export function onCanvasEvent<K extends keyof CanvasEventMap>(
  event: K,
  listener: (payload: CanvasEventMap[K]) => void
): Disposer {
  return canvasHost.on(event, listener);
}

export function registerCanvasOverlay(entry: {
  id: string;
  render: CanvasOverlayRenderer;
  zIndex?: number;
  owner?: string;
}): Disposer {
  return canvasHost.registerOverlay(entry);
}

export function getCanvasOverlaysSnapshot(): readonly CanvasOverlayEntry[] {
  return canvasHost.getOverlays();
}

export function subscribeCanvasOverlays(listener: () => void): Disposer {
  return canvasHost.subscribeOverlays(listener);
}
