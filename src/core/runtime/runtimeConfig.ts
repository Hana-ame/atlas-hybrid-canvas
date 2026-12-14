/**
 * @file runtimeConfig.ts
 * @description 后端地址与运行模式的单一判定点。
 *
 * 规则只有一条，其余模块都从这里读，不要各自去摸 import.meta.env：
 *
 *   VITE_BACKEND_WS_URL 未配置              →  纯静态模式：/api/* 由浏览器内 mock 处理，无协同房间
 *   VITE_BACKEND_WS_URL = "/ws" 或 "auto"   →  同源连后端模式：运行时按 window.location 自动拼 ws(s)://<host>/ws
 *   VITE_BACKEND_WS_URL = "wss://..."       →  指定外部后端模式：协同房间连这个地址
 *
 * 为什么不给个 localhost 默认值：GitHub Pages 是静态托管，任何写死的 localhost
 * 在线上都指向"访问者自己的电脑"，必然连不上。与其给个看着能用、实际永远失败的
 * 默认值，不如空着、让 UI 明确显示"当前是演示模式"。
 *
 * 开发态（npm run dev）例外：同一个进程既提供 API 又提供房间，所以 defaultRoomWsUrl()
 * 会回落到本机 8787，让开箱即用。
 */

const RAW_BACKEND_WS_URL = String((import.meta.env ?? {} as Record<string, string | undefined>).VITE_BACKEND_WS_URL ?? '').trim();
const RAW_FORCE_BACKEND_PROXY = String(
  (import.meta.env ?? {} as Record<string, string | undefined>).VITE_FORCE_BACKEND_PROXY ?? ''
).trim();
const RAW_ENABLE_WEBRTC_P2P = String(
  (import.meta.env ?? {} as Record<string, string | undefined>).VITE_ENABLE_WEBRTC_P2P ?? ''
).trim();
const RAW_CANVAS_JS_MODE = String(
  (import.meta.env ?? {} as Record<string, string | undefined>).VITE_ATLAS_CANVAS_JS_MODE ?? ''
).trim();
const RAW_CANVAS_JS_UNRESTRICTED = String(
  (import.meta.env ?? {} as Record<string, string | undefined>).VITE_ATLAS_CANVAS_JS_UNRESTRICTED ?? ''
).trim();
const RAW_GIT_PROXY_URL = String(
  (import.meta.env ?? {} as Record<string, string | undefined>).VITE_ATLAS_GIT_PROXY_URL ?? ''
).trim();

export type CanvasJsMode = 'sandbox' | 'worker' | 'unrestricted';

/**
 * 解析画布 JS 执行与安全策略：
 * - `sandbox`（默认）：零源 `<iframe sandbox="allow-scripts">` + 词法拦截 + API 剥离 + 信任审计
 * - `worker`：原生 Web Worker（多线程、无 iframe 隔离、不剥离 API、跳过词法与信任拦截）。
 *   [AUDIT-NOTE / INTENTIONAL DESIGN] `worker` 是面向受信任自建画布的显式 opt-in 多线程全权限档位，
 *   有意保留同源 `blob:` Worker 与原生 `fetch`/`IndexedDB` 能力（不剥离 API、不套零源 iframe），
 *   并非用于隔离不可信脚本的安全沙箱；需要隔离时请保持默认 `sandbox` 模式。
 * - `unrestricted`：彻底关闭对画布 JS 的一切限制（主线程直跑、可访问完整 JS/DOM、跳过词法与信任拦截）
 * 快捷开关 `VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true` 等价于 `unrestricted`。
 */
export function parseCanvasJsMode(
  rawMode: string | undefined,
  rawUnrestricted?: string | undefined
): CanvasJsMode {
  const unres = String(rawUnrestricted ?? '').trim().toLowerCase();
  if (unres === 'true' || unres === '1' || unres === 'yes' || unres === 'on') {
    return 'unrestricted';
  }
  const norm = String(rawMode ?? '').trim().toLowerCase();
  if (norm === 'sandbox' || norm === 'strict') {
    return 'sandbox';
  }
  if (norm === 'worker') {
    return 'worker';
  }
  if (norm === 'unrestricted' || norm === 'off' || norm === 'none' || norm === 'direct') {
    return 'unrestricted';
  }
  if (unres === 'false' || unres === '0' || unres === 'no' || unres === 'off') {
    return 'sandbox';
  }
  // 默认安全沙箱模式（显式设 VITE_ATLAS_CANVAS_JS_UNRESTRICTED=true 或 VITE_ATLAS_CANVAS_JS_MODE=unrestricted 可放开）
  return 'sandbox';
}

let runtimeCanvasJsModeOverride: CanvasJsMode | null = null;

/** 运行时覆盖画布 JS 模式（用于测试或调试切换；传 null 恢复环境变量）。 */
export function setCanvasJsModeOverride(mode: CanvasJsMode | null): void {
  runtimeCanvasJsModeOverride = mode;
}

/** 当前画布 JS 模式（唯一判定点）。 */
export function getCanvasJsMode(): CanvasJsMode {
  if (runtimeCanvasJsModeOverride !== null) return runtimeCanvasJsModeOverride;
  return parseCanvasJsMode(RAW_CANVAS_JS_MODE, RAW_CANVAS_JS_UNRESTRICTED);
}

/** 是否已关闭画布 JS 的全部限制（主线程无限制直跑）。 */
export function isCanvasJsUnrestricted(): boolean {
  return getCanvasJsMode() === 'unrestricted';
}

/** 解析是否强制走后端 /api/proxy 的配置值；默认 true，设为 false/0/off/no 时放行直接 CORS/同源请求。 */
export function parseForceBackendProxy(raw: string | undefined): boolean {
  const norm = String(raw ?? '').trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'on' || norm === 'yes') {
    return true;
  }
  // 默认全部开放：允许前端直接 fetch / CORS 请求（显式设 true 时才强制走 /api/proxy）
  return false;
}

/** 当前构建是否默认强制走后端 /api/proxy（Docker 部署可配置为 false 以直连同源或 CORS 接口）。 */
export function forceBackendProxy(): boolean {
  return parseForceBackendProxy(RAW_FORCE_BACKEND_PROXY);
}

/** 结合单项显式覆盖与全局默认值，判定本次请求是否应走 /api/proxy。 */
export function shouldUseBackendProxy(explicit?: boolean): boolean {
  return explicit !== undefined ? Boolean(explicit) : forceBackendProxy();
}

/** 解析是否启用 WebRTC P2P DataChannel 辅助通道；默认 true（设为 false/0/off/no 时关闭，纯走 WS 服务端协同）。 */
export function parseEnableWebRtcP2p(raw: string | undefined): boolean {
  const norm = String(raw ?? '').trim().toLowerCase();
  if (norm === 'false' || norm === '0' || norm === 'off' || norm === 'no') {
    return false;
  }
  return true;
}

/** 当前构建是否启用 WebRTC P2P 网格（Docker 部署默认关闭，仅使用 WS 服务端中继）。 */
export function enableWebRtcP2p(): boolean {
  return parseEnableWebRtcP2p(RAW_ENABLE_WEBRTC_P2P);
}

export interface RuntimeLocationLike {
  protocol?: string;
  host?: string;
}

function getRuntimeLocation(override?: RuntimeLocationLike | null): RuntimeLocationLike | null {
  if (override !== undefined) return override;
  if (typeof window !== 'undefined' && window.location && window.location.host) {
    return window.location;
  }
  return null;
}

/**
 * 把用户填的地址规整成合法的 ws:// 或 wss:// URL；不合法返回 null。
 * 额外支持相对路径（如 `/ws`）与关键词 `auto` / `same-origin`，
 * 在浏览器运行时按当前页面协议与主机自动解析为 `ws(s)://<host><path>`，实现镜像一次构建、任意域名/HTTPS 运行。
 */
export function normalizeWsUrl(raw: string, locOverride?: RuntimeLocationLike | null): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (lower === 'auto' || lower === 'same-origin' || trimmed.startsWith('/')) {
    // 拦截协议相对地址 `//evil.com`
    if (trimmed.startsWith('//')) return null;
    const path = lower === 'auto' || lower === 'same-origin' ? '/ws' : trimmed === '/' ? '/ws' : trimmed;
    const loc = getRuntimeLocation(locOverride);
    if (loc && loc.host) {
      const wsProto = String(loc.protocol || '').toLowerCase() === 'https:' ? 'wss:' : 'ws:';
      try {
        return new URL(path, `${wsProto}//${loc.host}`).toString();
      } catch {
        return null;
      }
    }
    return path;
  }

  // 允许只填域名，自动补 wss://，减少填错概率
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^wss?:\/\//i.test(trimmed)) {
    return null;
  }
  const withScheme = /^wss?:\/\//i.test(trimmed) ? trimmed : `wss://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
    if (!url.pathname || url.pathname === '/') url.pathname = '/ws';
    return url.toString();
  } catch {
    return null;
  }
}

/** 是否配置了外部或同源后端。所有"要不要走真服务端"的判断都用这个，不要重复判断字符串。 */
export function hasBackend(): boolean {
  return normalizeWsUrl(RAW_BACKEND_WS_URL) !== null;
}

/**
 * 协同房间的默认地址。
 *
 * - 配置了 VITE_BACKEND_WS_URL（含 `/ws`、`auto` 或完整 `ws(s)://`）：按规则解析并使用。
 * - 没配置但处于开发态：回落到 ws://localhost:8787/ws —— 此时 npm run dev 起的
 *   同一个进程就带着房间服务，开箱即用。
 * - 没配置且是生产构建：返回空字符串，UI 应显示"演示模式，协同不可用"。
 */
export function defaultRoomWsUrl(): string {
  const configured = normalizeWsUrl(RAW_BACKEND_WS_URL);
  if (configured) return configured;
  if ((import.meta.env ?? {} as Record<string, string | undefined>).DEV) {
    const { protocol, hostname } = window.location;
    // dev 端口默认 8787；若 Vite 被配到别的端口，这里仍按 8787 回退，
    // 因为 server/server.ts 的 PORT 默认值就是 8787，两边对齐。
    void protocol;
    return `ws://${hostname || 'localhost'}:8787/ws`;
  }
  return '';
}


/** 默认 Git Proxy 网关地址（仅在显式配置 VITE_ATLAS_GIT_PROXY_URL 时生效；未配置时保持空串以尊重显式配置）。 */
export function defaultGitProxyBaseUrl(): string {
  return RAW_GIT_PROXY_URL.replace(/\/+$/, '');
}

export type ClientAuthRole = 'admin' | 'member' | 'guest';

export interface ClientAuthCapabilities {
  role: ClientAuthRole;
  memberId: string | null;
  name: string | null;
  rooms: string[];
  canReadRoom: boolean;
  canRunScripts: boolean;
  canPublish: boolean;
  gitProxyInteractive: boolean;
  probed: boolean;
}

const DEFAULT_CLIENT_AUTH_CAPABILITIES: ClientAuthCapabilities = {
  role: 'member',
  memberId: null,
  name: null,
  rooms: ['*'],
  canReadRoom: true,
  canRunScripts: true,
  canPublish: true,
  gitProxyInteractive: true,
  probed: false,
};

let currentClientAuthCapabilities: ClientAuthCapabilities = { ...DEFAULT_CLIENT_AUTH_CAPABILITIES };

/** 读取当前客户端在当前房间下的权限能力（用于拦截只读游客运行卡片脚本，同时保持 Git Proxy 默认可互动）。 */
export function getClientAuthCapabilities(): ClientAuthCapabilities {
  return currentClientAuthCapabilities;
}

/** 更新客户端权限状态（供探测结果写入或单元测试使用）。 */
export function setClientAuthCapabilities(patch: Partial<ClientAuthCapabilities>): ClientAuthCapabilities {
  currentClientAuthCapabilities = {
    ...currentClientAuthCapabilities,
    ...patch,
    rooms: Array.isArray(patch.rooms) ? [...patch.rooms] : [...currentClientAuthCapabilities.rooms],
  };
  return currentClientAuthCapabilities;
}

/** 重置客户端权限状态为默认本地可信模式。 */
export function resetClientAuthCapabilities(): void {
  currentClientAuthCapabilities = { ...DEFAULT_CLIENT_AUTH_CAPABILITIES, rooms: ['*'] };
}

/**
 * 向后端 `/api/auth/status?room=...` 探测当前 HttpOnly Cookie 对应的成员/游客权限。
 * 后端未启用或离线时静默保持当前状态（不影响纯静态演示模式）。
 */
export async function refreshClientAuthCapabilities(roomPath?: string): Promise<ClientAuthCapabilities> {
  if (typeof fetch !== 'function') return currentClientAuthCapabilities;
  const query = roomPath ? `?room=${encodeURIComponent(roomPath)}` : '';
  try {
    const resp = await fetch(`/api/auth/status${query}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) return currentClientAuthCapabilities;
    const data = (await resp.json()) as Partial<ClientAuthCapabilities> & { ok?: boolean };
    if (!data || data.ok !== true) return currentClientAuthCapabilities;
    const role: ClientAuthRole =
      data.role === 'admin' || data.role === 'member' || data.role === 'guest' ? data.role : 'guest';
    return setClientAuthCapabilities({
      role,
      memberId: typeof data.memberId === 'string' ? data.memberId : null,
      name: typeof data.name === 'string' ? data.name : null,
      rooms: Array.isArray(data.rooms) ? data.rooms.map(String) : [],
      canReadRoom: Boolean(data.canReadRoom),
      canRunScripts: Boolean(data.canRunScripts),
      canPublish: Boolean(data.canPublish),
      gitProxyInteractive: data.gitProxyInteractive !== false,
      probed: true,
    });
  } catch {
    return currentClientAuthCapabilities;
  }
}
