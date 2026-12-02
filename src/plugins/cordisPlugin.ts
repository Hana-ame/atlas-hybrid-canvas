/**
 * @file cordisPlugin.ts
 * @description Cordis 运行时作为 Canvas 的一个独立插件（Layer 1），用于承载并兼容 `dsh-*` 生态子插件（Layer 2）。
 *
 * 定位说明：
 * - Cordis 只是 Canvas 的一个插件，通过 `canvasHost.install(cordisCanvasPlugin)` 按需安装，
 *   并不强制所有 Canvas 扩展都走 Cordis；
 * - 卸载 `cordisCanvasPlugin` 时，会按逆序（LIFO）自动卸载其托管的全部 `dsh-*` 子插件、
 *   清理所有由其注册的浮层、服务与事件监听，且绝不影响 Canvas 本体与其他非 Cordis 原生插件。
 */

import type {
  CanvasEventMap,
  CanvasHost,
  CanvasOverlayRenderer,
  Disposer,
  NativeCanvasPlugin,
} from '../core/canvasHost';

export type CordisPluginFn<TConfig = Record<string, unknown>> = (
  ctx: CordisContext,
  config: TConfig
) => void | Disposer;

export interface CordisPluginObject<TConfig = Record<string, unknown>> {
  name: string;
  inject?: readonly string[];
  apply: CordisPluginFn<TConfig>;
}

export type CordisPlugin<TConfig = Record<string, unknown>> =
  | CordisPluginFn<TConfig>
  | CordisPluginObject<TConfig>;

export interface DshPetManifestClip {
  mood: string;
  format: 'webm-alpha' | 'sprite2d' | 'frames2d';
  src: string;
  loop: boolean;
}

export interface NormalizedDshPetPack {
  version: 1 | 2;
  name: string;
  format: 'webm-alpha' | 'sprite2d' | 'frames2d';
  clips: Record<string, DshPetManifestClip>;
}

interface CordisSharedState {
  host: CanvasHost;
  services: Map<string, unknown>;
}

/**
 * 解析标准 DSH 社区 pet.json（兼容 v1 / v2、sprite2d / frames2d / VP9-alpha .webm），
 * 供通过 Cordis 动态安装的外部 `dsh-pet` 类插件复用（Canvas 仓库本身不预装任何具体宠物插件）。
 */
export function parseDshPetManifest(raw: unknown, baseUrl = '/'): NormalizedDshPetPack | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const version: 1 | 2 = Number(obj.version) === 2 ? 2 : 1;
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'dsh-pet';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;

  const resolveSrc = (rel: string): string => {
    const s = rel.trim();
    if (/^(?:https?:|blob:|data:)/i.test(s)) return s;
    return `${normalizedBase}${s.replace(/^\/+/, '')}`;
  };

  const detectFormat = (hint: unknown, src: string): 'webm-alpha' | 'sprite2d' | 'frames2d' => {
    const h = String(hint || '').trim().toLowerCase();
    if (h === 'sprite2d' || h === 'spritesheet') return 'sprite2d';
    if (h === 'frames2d' || h === 'frames') return 'frames2d';
    if (h === 'webm' || h === 'webm-alpha' || /\.webm(?:$|\?)/i.test(src)) return 'webm-alpha';
    return 'sprite2d';
  };

  const sourceMap =
    (obj.states && typeof obj.states === 'object' ? (obj.states as Record<string, unknown>) : null) ||
    (obj.animations && typeof obj.animations === 'object' ? (obj.animations as Record<string, unknown>) : null) ||
    (obj.clips && typeof obj.clips === 'object' ? (obj.clips as Record<string, unknown>) : null);

  if (!sourceMap) return null;

  const clips: Record<string, DshPetManifestClip> = {};
  for (const [key, val] of Object.entries(sourceMap)) {
    const mood = key.trim().toLowerCase();
    if (!mood) continue;
    if (typeof val === 'string' && val.trim()) {
      const src = resolveSrc(val);
      clips[mood] = { mood, format: detectFormat(obj.format, src), src, loop: true };
    } else if (val && typeof val === 'object') {
      const entry = val as Record<string, unknown>;
      const rawSrc =
        (typeof entry.webm === 'string' && entry.webm) ||
        (typeof entry.src === 'string' && entry.src) ||
        (typeof entry.sprite === 'string' && entry.sprite) ||
        (Array.isArray(entry.frames) && typeof entry.frames[0] === 'string' ? entry.frames[0] : '');
      if (!rawSrc) continue;
      const src = resolveSrc(rawSrc);
      clips[mood] = {
        mood,
        format: detectFormat(entry.format || obj.format, src),
        src,
        loop: entry.loop !== false,
      };
    }
  }

  const keys = Object.keys(clips);
  if (keys.length === 0) return null;

  return {
    version,
    name,
    format: clips.idle?.format || clips[keys[0]].format,
    clips,
  };
}

export class CordisContext {
  readonly name: string;
  readonly parent: CordisContext | null;
  readonly root: CordisContext;

  private readonly shared: CordisSharedState;
  private readonly disposers: Disposer[] = [];
  private readonly children = new Set<CordisContext>();
  private disposed = false;

  constructor(host: CanvasHost, name = 'cordis-root', parent: CordisContext | null = null) {
    this.name = name;
    this.parent = parent;
    this.root = parent ? parent.root : this;
    this.shared = parent ? parent.shared : { host, services: new Map() };
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** 注册副作用清理函数；作用域卸载时按逆序（LIFO）执行。 */
  effect(disposer: Disposer): Disposer {
    if (typeof disposer !== 'function') return () => {};
    let called = false;
    const wrapped: Disposer = () => {
      if (called) return;
      called = true;
      const idx = this.disposers.indexOf(wrapped);
      if (idx >= 0) this.disposers.splice(idx, 1);
      disposer();
    };
    if (this.disposed) {
      wrapped();
      return wrapped;
    }
    this.disposers.push(wrapped);
    return wrapped;
  }

  /** 向 Cordis 服务容器提供命名服务，作用域卸载时自动回收。 */
  provide<T>(serviceName: string, value: T): Disposer {
    const key = String(serviceName || '').trim();
    if (!key) throw new Error('Service name must be non-empty');
    this.shared.services.set(key, value);
    return this.effect(() => {
      if (this.shared.services.get(key) === value) {
        this.shared.services.delete(key);
      }
    });
  }

  /** 读取已注入的 Cordis 服务。 */
  inject<T = unknown>(serviceName: string): T | undefined {
    return this.shared.services.get(serviceName) as T | undefined;
  }

  /** 桥接 Canvas 宿主事件总线，作用域卸载时自动退订。 */
  on<K extends keyof CanvasEventMap>(
    event: K,
    listener: (payload: CanvasEventMap[K]) => void
  ): Disposer {
    const off = this.shared.host.on(event, listener);
    return this.effect(off);
  }

  /** 向 Canvas 宿主事件总线发射事件。 */
  emit<K extends keyof CanvasEventMap>(event: K, payload: CanvasEventMap[K]): void {
    this.shared.host.emit(event, payload);
  }

  /** 通过 Canvas 宿主插槽注册浮层，作用域卸载时自动移除。 */
  registerOverlay(entry: {
    id: string;
    render: CanvasOverlayRenderer;
    zIndex?: number;
  }): Disposer {
    const off = this.shared.host.registerOverlay({
      ...entry,
      owner: `cordis:${this.name}`,
    });
    return this.effect(off);
  }

  /** 在 Cordis 内挂载一个子插件（如各类 dsh-* 插件），返回独立子作用域。 */
  plugin<TConfig = Record<string, unknown>>(
    plug: CordisPlugin<TConfig>,
    config?: TConfig
  ): CordisContext {
    if (this.disposed) {
      throw new Error(`Cannot mount Cordis plugin on disposed context "${this.name}"`);
    }
    const isObj = typeof plug === 'object' && plug !== null && typeof plug.apply === 'function';
    const isFn = typeof plug === 'function';
    if (!isObj && !isFn) {
      throw new Error('Cordis plugin must be a function or an object with apply(ctx, config)');
    }
    const pluginName = isObj
      ? String(plug.name || 'anonymous-cordis-plugin')
      : String(plug.name || 'anonymous-cordis-plugin');

    if (isObj && Array.isArray(plug.inject)) {
      for (const dep of plug.inject) {
        if (!this.shared.services.has(dep)) {
          throw new Error(`Cordis plugin "${pluginName}" requires missing service "${dep}"`);
        }
      }
    }

    const child = new CordisContext(this.shared.host, pluginName, this);
    this.children.add(child);
    try {
      // 直接对 plug 做判别式收窄：`isObj` 这个布尔别名在联合类型上不足以让 TS 认定可调用
      const fn: CordisPluginFn<TConfig> = typeof plug === 'function' ? plug : plug.apply;
      const maybeDisposer = fn(child, (config ?? {}) as TConfig);
      if (typeof maybeDisposer === 'function') {
        child.effect(maybeDisposer);
      }
    } catch (err) {
      child.dispose();
      throw err;
    }
    return child;
  }

  /** Cordis 风格别名 */
  use<TConfig = Record<string, unknown>>(
    plug: CordisPlugin<TConfig>,
    config?: TConfig
  ): CordisContext {
    return this.plugin(plug, config);
  }

  /** 卸载当前作用域及全部子插件，LIFO 逆序执行 effect。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.parent) {
      this.parent.children.delete(this);
    }
    const childList = Array.from(this.children).reverse();
    this.children.clear();
    for (const child of childList) {
      try {
        child.dispose();
      } catch {
        // isolate child disposal errors
      }
    }
    const toRun = this.disposers.splice(0, this.disposers.length).reverse();
    for (const fn of toRun) {
      try {
        fn();
      } catch {
        // isolate disposer errors
      }
    }
  }
}

export interface CordisCanvasPluginConfig {
  /** 可选注入 Canvas 的动态块注册表，供 dsh-* 插件注册画布卡片 */
  registerContentBlock?: (type: string, renderer: unknown) => Disposer;
}

export interface CordisRuntimeExports {
  ctx: CordisContext;
  parseDshPetManifest: typeof parseDshPetManifest;
}

/**
 * Cordis 作为 Canvas 原生插件的标准入口：
 * `const mounted = canvasHost.install(cordisCanvasPlugin, { registerContentBlock });`
 * `const dshScope = mounted.exports.ctx.plugin(externalDshPlugin, cfg);`
 */
export const cordisCanvasPlugin: NativeCanvasPlugin<CordisCanvasPluginConfig, CordisRuntimeExports> = {
  name: 'cordis',
  setup(host, config = {}) {
    const ctx = new CordisContext(host, 'cordis');
    if (typeof config.registerContentBlock === 'function') {
      ctx.provide('canvas.registerContentBlock', config.registerContentBlock);
    }
    ctx.provide('dsh.parsePetManifest', parseDshPetManifest);
    return {
      exports: { ctx, parseDshPetManifest },
      dispose: () => ctx.dispose(),
    };
  },
};
