/**
 * @file cordisPlugin.ts
 * @description Cordis 运行时作为 Canvas 的一个独立插件（Layer 1），用于承载并兼容 `dsh-*` 生态子插件（Layer 2），
 * 并按房间（roomPath）严格隔离各房间的 Cordis 子插件实例、服务容器、浮层与动态卡片块。
 *
 * 定位说明：
 * - Cordis 只是 Canvas 的一个插件，通过 `canvasHost.install(cordisCanvasPlugin)` 按需安装，
 *   并不强制所有 Canvas 扩展都走 Cordis；
 * - 每个房间（`roomPath`）拥有独立的 `CordisContext` 房间作用域（隔离的本地服务容器 + 自动注入 `canvas.roomPath`），
 *   切换房间时自动以逆序（LIFO）卸载上一房间的全部 Cordis 子插件、浮层、自定义卡片块与事件监听，
 *   绝不跨房间串扰；
 * - 卸载 `cordisCanvasPlugin` 时，会按逆序自动卸载所有房间作用域与子插件，且绝不影响 Canvas 本体与其他非 Cordis 原生插件。
 */

export type { Disposer } from '../core/runtime/canvasHost';
import {
  canvasHost,
  type CanvasEventMap,
  type CanvasHost,
  type CanvasOverlayRenderer,
  type Disposer,
  type NativeCanvasPlugin,
} from '../core/runtime/canvasHost';
import { normalizeRoomPath } from '../core/sync/roomPath';
import type { RoomCordisPluginEntry } from '../core/types';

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
  private readonly serviceStore: Map<string, unknown>;
  private readonly disposers: Disposer[] = [];
  private readonly children = new Set<CordisContext>();
  private disposed = false;

  constructor(
    host: CanvasHost,
    name = 'cordis-root',
    parent: CordisContext | null = null,
    isolatedServices = false
  ) {
    this.name = name;
    this.parent = parent;
    this.root = parent ? parent.root : this;
    this.shared = parent ? parent.shared : { host, services: new Map() };
    // 房间隔离作用域拥有独立的 serviceStore，只向当前房间及其子插件提供服务，不污染根容器或其他房间
    this.serviceStore = isolatedServices
      ? new Map<string, unknown>()
      : parent
        ? parent.serviceStore
        : this.shared.services;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** 创建一个按房间隔离的子作用域（独立服务容器 + 自动注入 canvas.roomPath）。 */
  createRoomScope(roomPath: string): CordisContext {
    if (this.disposed) {
      throw new Error(`Cannot create room scope on disposed context "${this.name}"`);
    }
    const normalized = normalizeRoomPath(roomPath);
    const roomCtx = new CordisContext(this.shared.host, `room:${normalized}`, this, true);
    this.children.add(roomCtx);
    roomCtx.provide('canvas.roomPath', normalized);
    return roomCtx;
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

  /** 向当前 Cordis 服务容器提供命名服务，作用域卸载时自动回收。 */
  provide<T>(serviceName: string, value: T): Disposer {
    const key = String(serviceName || '').trim();
    if (!key) throw new Error('Service name must be non-empty');
    const store = this.serviceStore;
    store.set(key, value);
    return this.effect(() => {
      if (store.get(key) === value) {
        store.delete(key);
      }
    });
  }

  private hasService(serviceName: string): boolean {
    let cursor: CordisContext | null = this;
    while (cursor) {
      if (cursor.serviceStore.has(serviceName)) return true;
      cursor = cursor.parent;
    }
    return false;
  }

  /** 读取已注入的 Cordis 服务（优先当前房间隔离容器，未命中时向上回退至父/根容器）。 */
  inject<T = unknown>(serviceName: string): T | undefined {
    let cursor: CordisContext | null = this;
    while (cursor) {
      if (cursor.serviceStore.has(serviceName)) {
        return cursor.serviceStore.get(serviceName) as T;
      }
      cursor = cursor.parent;
    }
    return undefined;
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
        if (!this.hasService(dep)) {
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

export type RoomCordisPluginRegistration =
  | {
      /** 直接传入插件实现 */
      plugin: CordisPlugin<Record<string, unknown>>;
      config?: Record<string, unknown>;
      enabled?: boolean;
    }
  | RoomCordisPluginEntry;

export interface ActivateRoomOptions {
  /** 是否允许运行该房间的 Cordis 插件（只读游客模式传 false 时不挂载任何房间插件）。默认 true。 */
  canRunPlugins?: boolean;
}

/**
 * 按房间维度隔离与切换 Cordis 插件生命周期的管理器：
 * - 每个房间独立维护自己的插件清单与配置（可来自代码注册 `setRoomPlugins`，也可来自该房间蓝图 `BaseBlueprint.cordisPlugins`）；
 * - 切换房间时自动以 LIFO 卸载上一房间的 `CordisContext`，再为新房间创建隔离的 `room:<roomPath>` 作用域。
 */
export class RoomCordisManager {
  private readonly rootCtx: CordisContext;
  private readonly catalog = new Map<string, CordisPlugin<Record<string, unknown>>>();
  private readonly asyncLoaders = new Map<string, () => Promise<CordisPlugin<Record<string, unknown>>>>();
  private readonly roomBindings = new Map<string, RoomCordisPluginRegistration[]>();
  private activeRoom: string | null = null;
  private activeScope: CordisContext | null = null;
  private activePluginNames: string[] = [];
  private activationSeq = 0;

  constructor(rootCtx: CordisContext) {
    this.rootCtx = rootCtx;
  }

  /** 注册可按名称在各房间蓝图 `cordisPlugins` 中按需启用的 Cordis 插件目录项。 */
  registerCatalogPlugin<TConfig = Record<string, unknown>>(
    name: string,
    plugin: CordisPlugin<TConfig>
  ): Disposer {
    const key = String(name || '').trim();
    if (!key) throw new Error('Catalog plugin name must be non-empty');
    this.catalog.set(key, plugin as CordisPlugin<Record<string, unknown>>);
    return () => {
      if (this.catalog.get(key) === (plugin as CordisPlugin<Record<string, unknown>>)) {
        this.catalog.delete(key);
      }
    };
  }

  /** 注册按需懒加载的异步插件工厂（支持动态 `import()` 按房加载重型模块）。 */
  registerAsyncPluginLoader<TConfig = Record<string, unknown>>(
    name: string,
    loader: () => Promise<CordisPlugin<TConfig>>
  ): Disposer {
    const key = String(name || '').trim();
    if (!key) throw new Error('Async plugin loader name must be non-empty');
    const wrapped = loader as () => Promise<CordisPlugin<Record<string, unknown>>>;
    this.asyncLoaders.set(key, wrapped);
    return () => {
      if (this.asyncLoaders.get(key) === wrapped) {
        this.asyncLoaders.delete(key);
      }
    };
  }

  /** 列出当前所有已注册的同步与异步插件目录名称。 */
  listCatalogPlugins(): string[] {
    return Array.from(new Set([...this.catalog.keys(), ...this.asyncLoaders.keys()])).sort();
  }

  /** 为指定房间设置专属的 Cordis 插件列表（覆盖该房间原有代码级绑定）。 */
  setRoomPlugins(roomPath: string, entries: RoomCordisPluginRegistration[]): void {
    const norm = normalizeRoomPath(roomPath);
    if (!entries || entries.length === 0) {
      this.roomBindings.delete(norm);
    } else {
      this.roomBindings.set(norm, [...entries]);
    }
  }

  /** 查询指定房间通过代码绑定的插件清单。 */
  getRoomPlugins(roomPath: string): readonly RoomCordisPluginRegistration[] {
    return this.roomBindings.get(normalizeRoomPath(roomPath)) ?? [];
  }

  /**
   * 激活目标房间的 Cordis 作用域：
   * 1. 先完整卸载上一房间的 Cordis 作用域（清理其全部浮层、自定义卡片块、监听与房间本地服务）；
   * 2. 若 `canRunPlugins === false`（例如只读游客模式），保持空作用域不挂载插件；
   * 3. 否则挂载该房间专属的插件列表（合并代码绑定与该房间蓝图声明的 `cordisPlugins`）。
   */
  activateRoom(
    roomPath: string,
    blueprintPlugins?: readonly RoomCordisPluginEntry[] | null,
    opts?: ActivateRoomOptions
  ): CordisContext | null {
    this.activationSeq += 1;
    const norm = normalizeRoomPath(roomPath);
    if (this.activeScope) {
      this.activeScope.dispose();
      this.activeScope = null;
    }
    this.activeRoom = norm;
    this.activePluginNames = [];

    if (this.rootCtx.isDisposed || opts?.canRunPlugins === false) {
      return null;
    }

    const combined: RoomCordisPluginRegistration[] = [
      ...(this.roomBindings.get(norm) ?? []),
      ...(Array.isArray(blueprintPlugins) ? blueprintPlugins : []),
    ];
    if (combined.length === 0) {
      return null;
    }

    const scope = this.rootCtx.createRoomScope(norm);
    this.activeScope = scope;
    const mountedNames = new Set<string>();

    for (const entry of combined) {
      if (!entry || entry.enabled === false) continue;
      if ('plugin' in entry && entry.plugin) {
        const plug = entry.plugin;
        const pName =
          typeof plug === 'function'
            ? String(plug.name || 'anonymous-cordis-plugin')
            : String(plug.name || 'anonymous-cordis-plugin');
        if (mountedNames.has(pName)) continue;
        scope.plugin(plug, entry.config ?? {});
        mountedNames.add(pName);
      } else if ('name' in entry && typeof entry.name === 'string') {
        const pName = entry.name.trim();
        if (!pName || mountedNames.has(pName)) continue;
        const catalogPlug = this.catalog.get(pName);
        if (!catalogPlug) continue;
        scope.plugin(catalogPlug, entry.config ?? {});
        mountedNames.add(pName);
      }
    }

    this.activePluginNames = Array.from(mountedNames);
    return scope;
  }

  /**
   * 异步激活房间插件作用域：支持先执行 `registerAsyncPluginLoader` 注册的懒加载插件，
   * 并在快速切房时通过 `activationSeq` 自动丢弃已过期的异步加载结果，杜绝跨房泄漏。
   */
  async activateRoomAsync(
    roomPath: string,
    blueprintPlugins?: readonly RoomCordisPluginEntry[] | null,
    opts?: ActivateRoomOptions
  ): Promise<CordisContext | null> {
    const seq = ++this.activationSeq;
    const norm = normalizeRoomPath(roomPath);
    if (this.activeScope) {
      this.activeScope.dispose();
      this.activeScope = null;
    }
    this.activeRoom = norm;
    this.activePluginNames = [];

    if (this.rootCtx.isDisposed || opts?.canRunPlugins === false) {
      return null;
    }

    const combined: RoomCordisPluginRegistration[] = [
      ...(this.roomBindings.get(norm) ?? []),
      ...(Array.isArray(blueprintPlugins) ? blueprintPlugins : []),
    ];
    if (combined.length === 0) {
      return null;
    }

    const resolved: Array<{ name: string; plugin: CordisPlugin<Record<string, unknown>>; config: Record<string, unknown> }> = [];
    const seen = new Set<string>();

    for (const entry of combined) {
      if (!entry || entry.enabled === false) continue;
      if ('plugin' in entry && entry.plugin) {
        const plug = entry.plugin;
        const pName = String(plug.name || 'anonymous-cordis-plugin');
        if (seen.has(pName)) continue;
        seen.add(pName);
        resolved.push({ name: pName, plugin: plug, config: entry.config ?? {} });
      } else if ('name' in entry && typeof entry.name === 'string') {
        const pName = entry.name.trim();
        if (!pName || seen.has(pName)) continue;
        let plug = this.catalog.get(pName);
        if (!plug) {
          const loader = this.asyncLoaders.get(pName);
          if (loader) {
            plug = await loader();
            if (seq !== this.activationSeq || this.rootCtx.isDisposed) {
              return null;
            }
            this.catalog.set(pName, plug);
          }
        }
        if (!plug) continue;
        seen.add(pName);
        resolved.push({ name: pName, plugin: plug, config: entry.config ?? {} });
      }
    }

    if (seq !== this.activationSeq || this.rootCtx.isDisposed || resolved.length === 0) {
      return null;
    }

    const scope = this.rootCtx.createRoomScope(norm);
    this.activeScope = scope;
    const mountedNames: string[] = [];
    for (const item of resolved) {
      scope.plugin(item.plugin, item.config);
      mountedNames.push(item.name);
    }
    this.activePluginNames = mountedNames;
    return scope;
  }

  getActiveRoom(): string | null {
    return this.activeRoom;
  }

  getActiveScope(): CordisContext | null {
    return this.activeScope;
  }

  listActivePlugins(): string[] {
    return [...this.activePluginNames];
  }

  dispose(): void {
    this.activationSeq += 1;
    if (this.activeScope) {
      this.activeScope.dispose();
      this.activeScope = null;
    }
    this.activeRoom = null;
    this.activePluginNames = [];
  }
}

export interface CordisCanvasPluginConfig {
  /** 可选注入 Canvas 的动态块注册表，供 dsh-* 插件注册画布卡片 */
  registerContentBlock?: (type: string, renderer: unknown, options?: { immersive?: boolean }) => Disposer;
}

export interface CordisRuntimeExports {
  ctx: CordisContext;
  rooms: RoomCordisManager;
  parseDshPetManifest: typeof parseDshPetManifest;
}

/**
 * Cordis 作为 Canvas 原生插件的标准入口：
 * `const mounted = canvasHost.install(cordisCanvasPlugin, { registerContentBlock });`
 * `mounted.exports.rooms.setRoomPlugins('team-a/demo', [{ plugin: myPlugin, config }]);`
 * `mounted.exports.rooms.activateRoom('team-a/demo');`
 */
export const cordisCanvasPlugin: NativeCanvasPlugin<CordisCanvasPluginConfig, CordisRuntimeExports> = {
  name: 'cordis',
  setup(host, config = {}) {
    const ctx = new CordisContext(host, 'cordis');
    if (typeof config.registerContentBlock === 'function') {
      ctx.provide('canvas.registerContentBlock', config.registerContentBlock);
    }
    ctx.provide('dsh.parsePetManifest', parseDshPetManifest);
    const rooms = new RoomCordisManager(ctx);
    return {
      exports: { ctx, rooms, parseDshPetManifest },
      dispose: () => {
        rooms.dispose();
        ctx.dispose();
      },
    };
  },
};

/**
 * 获取全局 canvasHost 上已安装的房间级 Cordis 管理器；若尚未安装则返回 null（保持零预装干净开箱）。
 */
export function getActiveRoomCordisManager(): RoomCordisManager | null {
  const mounted = canvasHost.getPlugin<CordisRuntimeExports>('cordis');
  return mounted?.exports?.rooms ?? null;
}

/**
 * 在切换房间或加载新房间蓝图时同步当前房间的 Cordis 插件作用域。
 * 仅当全局已安装 `cordis` 插件时触发切换，零预装场景下保持零开销。
 */
export function syncActiveRoomCordis(
  roomPath: string,
  blueprintPlugins?: readonly RoomCordisPluginEntry[] | null,
  opts?: ActivateRoomOptions
): void {
  const manager = getActiveRoomCordisManager();
  if (!manager) return;
  manager.activateRoom(roomPath, blueprintPlugins, opts);
}

/**
 * 异步同步当前房间的 Cordis 插件作用域（支持按房懒加载的异步插件目录项）。
 */
export async function syncActiveRoomCordisAsync(
  roomPath: string,
  blueprintPlugins?: readonly RoomCordisPluginEntry[] | null,
  opts?: ActivateRoomOptions
): Promise<string[]> {
  const manager = getActiveRoomCordisManager();
  if (!manager) return [];
  await manager.activateRoomAsync(roomPath, blueprintPlugins, opts);
  return manager.listActivePlugins();
}
