/**
 * @file mockApi.ts
 * @description 浏览器端的 /api/* 入口与 fetch 拦截器。
 *
 * 这里**不含任何业务逻辑**。业务逻辑全在 `src/core/apiCore.ts`，服务端与浏览器
 * 跑的是同一份。本文件只做三件事，都是浏览器特有的：
 *
 *   1. 装上 fetch 拦截器，把 /api/* 请求导向后端 HTTP Origin（或本地 apiCore）
 *   2. 提供 IndexedDB 版 BlueprintStore（服务端用的是内存版）
 *   3. 提供基于浏览器 fetch 的 HttpFetcher（服务端那版额外带 SSRF 防护）
 *
 * 两种模式：
 *   - 配置了 VITE_BACKEND_WS_URL：直接向后端对应的 HTTP Origin 发起原生 HTTP 请求（WS 仅用于实时 CRDT 协同）。
 *     此时安全边界（白名单、限流、SSRF 防护、鉴权）生效。
 *   - 没配置：在浏览器里直接跑 apiCore，数据存 IndexedDB。
 *     能离线演示，但没有可信边界——CORS 之外的一切限制都只是"提示"，用户改前端就能绕。
 *
 * 两种模式下接口契约与返回结构完全一致，所以 App.tsx 一行都不用改。
 */

import { idbGet, idbSet } from '../sync/idbStorage';
import { normalizeWsUrl } from '../runtime/runtimeConfig';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../sync/roomPath';
import { handleMockCardWorkflowRequest } from '../workflow/browserCardRunner';
import {
  createWindowRateLimiter,
  handleApiRequest,
  type ApiDeps,
  type ApiRequest,
  type ApiResult,
  type BlueprintStore,
  type HttpFetcher,
} from './apiCore';

export type BackendRuntimeMode = 'checking' | 'connected' | 'mock';

export interface BackendRuntimeStatus {
  mode: BackendRuntimeMode;
  reason?: string;
  checkedAt: number;
}

let backendRuntimeStatus: BackendRuntimeStatus = {
  mode: 'checking',
  checkedAt: 0,
};
const runtimeStatusListeners = new Set<(status: BackendRuntimeStatus) => void>();

function setBackendRuntimeStatus(next: BackendRuntimeStatus): void {
  if (
    backendRuntimeStatus.mode === next.mode &&
    backendRuntimeStatus.reason === next.reason
  ) {
    return;
  }
  backendRuntimeStatus = next;
  for (const listener of runtimeStatusListeners) {
    try {
      listener(next);
    } catch {
      /* ignore */
    }
  }
}

export function getBackendRuntimeStatus(): BackendRuntimeStatus {
  return backendRuntimeStatus;
}

export function subscribeBackendRuntimeStatus(
  listener: (status: BackendRuntimeStatus) => void
): () => void {
  runtimeStatusListeners.add(listener);
  return () => {
    runtimeStatusListeners.delete(listener);
  };
}

export async function recheckBackendHealth(): Promise<BackendRuntimeStatus> {
  const baseHref =
    typeof window !== 'undefined' && /^https?:\/\//i.test(window.location.href)
      ? window.location.href
      : 'http://atlas.local/';
  if (RPC_WS_URL === null) {
    const mockStatus: BackendRuntimeStatus = {
      mode: 'mock',
      reason: '未配置后端地址 (VITE_BACKEND_WS_URL)',
      checkedAt: Date.now(),
    };
    setBackendRuntimeStatus(mockStatus);
    return mockStatus;
  }
  const targetOrigin = resolveRemoteHttpOrigin(RPC_WS_URL, baseHref);
  if (!targetOrigin) {
    const mockStatus: BackendRuntimeStatus = {
      mode: 'mock',
      reason: '后端地址无效',
      checkedAt: Date.now(),
    };
    setBackendRuntimeStatus(mockStatus);
    return mockStatus;
  }

  const doFetch = rawWindowFetch ?? (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) {
    const mockStatus: BackendRuntimeStatus = {
      mode: 'mock',
      reason: '当前环境不支持网络探测',
      checkedAt: Date.now(),
    };
    setBackendRuntimeStatus(mockStatus);
    return mockStatus;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await doFetch(`${targetOrigin}/api/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      const connected: BackendRuntimeStatus = {
        mode: 'connected',
        checkedAt: Date.now(),
      };
      setBackendRuntimeStatus(connected);
      return connected;
    }
    const mockStatus: BackendRuntimeStatus = {
      mode: 'mock',
      reason: `后端未响应健康检查 (HTTP ${res.status})`,
      checkedAt: Date.now(),
    };
    setBackendRuntimeStatus(mockStatus);
    return mockStatus;
  } catch {
    const mockStatus: BackendRuntimeStatus = {
      mode: 'mock',
      reason: '无法连接后端服务',
      checkedAt: Date.now(),
    };
    setBackendRuntimeStatus(mockStatus);
    return mockStatus;
  } finally {
    clearTimeout(timer);
  }
}

export interface MockProxyStatus {
  enabled: boolean;
  mock: true;
  hasUpstreamSecret: boolean;
  allowedHosts: string[];
}

// ─────────────────────────── 浏览器侧依赖实现 ───────────────────────────

const BLUEPRINT_KEY = 'atlas-hybrid-mock-server-blueprint-v1';
const REVISION_KEY = 'atlas-hybrid-mock-server-revision-v1';

/** IndexedDB 版存储，接口与服务端的 createMemoryStore() 完全一致。 */
function createBrowserRoomStore(rawRoomPath?: string | null): BlueprintStore {
  const normalized = normalizeRoomPath(rawRoomPath);
  const isDefault = normalized === DEFAULT_ROOM_PATH;
  const bpKey = isDefault ? BLUEPRINT_KEY : `atlas-hybrid-mock-server-room:${normalized}:blueprint`;
  const revKey = isDefault ? REVISION_KEY : `atlas-hybrid-mock-server-room:${normalized}:revision`;
  return {
    async readRevision() {
      const raw = await idbGet<number>(revKey);
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 1;
    },
    async writeRevision(rev) {
      await idbSet(revKey, rev);
    },
    async readBlueprint() {
      return idbGet<unknown>(bpKey);
    },
    async writeBlueprint(bp) {
      return idbSet(bpKey, bp);
    },
  };
}

const browserStore: BlueprintStore = createBrowserRoomStore(DEFAULT_ROOM_PATH);

/**
 * 浏览器版出站请求。
 *
 * 刻意**不做**内网 IP 拦截：浏览器拿不到 DNS 解析结果，也读不到对端 IP，
 * 写个判断只会是自我安慰。真正的 SSRF 防护只能在服务端做——这也是为什么
 * 配了 VITE_BACKEND_WS_URL 时要把请求交给服务端。
 */
let rawWindowFetch: typeof window.fetch | null = null;

const browserFetcher: HttpFetcher = {
  async fetch(url, init) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const doFetch = rawWindowFetch ?? fetch;
    try {
      const res = await doFetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body ? new Uint8Array(init.body) : undefined,
        redirect: 'manual',
        signal: controller.signal,
      });
      // 浏览器 redirect:'manual' 遇到 3xx 返回 opaqueredirect (status === 0)，映射为 302 由 apiCore 统一拦截
      if (res.type === 'opaqueredirect' || res.status === 0) {
        return { status: 302, headers: {}, body: new Uint8Array(0) };
      }
      const MAX_BROWSER_PROXY_BYTES = 2 * 1024 * 1024;
      const contentLen = Number(res.headers.get('content-length') || 0);
      if (Number.isFinite(contentLen) && contentLen > MAX_BROWSER_PROXY_BYTES) {
        throw new Error(`响应体超过 ${MAX_BROWSER_PROXY_BYTES} 字节上限`);
      }
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.byteLength > MAX_BROWSER_PROXY_BYTES) {
        throw new Error(`响应体超过 ${MAX_BROWSER_PROXY_BYTES} 字节上限`);
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k] = v;
      });
      return { status: res.status, headers, body: buf };
    } finally {
      clearTimeout(timer);
    }
  },
};

/** 与服务端同名的白名单解析，默认值和 .env.example 保持一致。 */
function parseAllowedHosts(raw: string | undefined): string[] {
  return (raw ?? 'httpbin.org,api.github.com')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

const ALLOWED_HOSTS = parseAllowedHosts((import.meta.env ?? {} as Record<string, string | undefined>).VITE_PROXY_ALLOWED_HOSTS);
const MOCK_SAVE_KEY = ((import.meta.env ?? {} as Record<string, string | undefined>).VITE_MOCK_SAVE_KEY || 'atlas-demo-key').trim();
const PROXY_RATE_LIMIT_PER_MIN = Math.max(
  1,
  Number((import.meta.env ?? {} as Record<string, string | undefined>).VITE_PROXY_RATE_LIMIT_PER_MIN || 30)
);

const browserDeps: ApiDeps = {
  store: browserStore,
  getRoomStore: createBrowserRoomStore,
  proxy: {
    allowedHosts: ALLOWED_HOSTS,
    hasUpstreamSecret: false,
    saveKey: MOCK_SAVE_KEY,
    rateLimitPerMin: PROXY_RATE_LIMIT_PER_MIN,
  },
  rateLimiter: createWindowRateLimiter(PROXY_RATE_LIMIT_PER_MIN),
  fetcher: browserFetcher,
  mode: 'browser',
};

// ─────────────────────────── 后端 HTTP Origin 解析 ───────────────────────────

const RPC_WS_URL = normalizeWsUrl(String((import.meta.env ?? {} as Record<string, string | undefined>).VITE_BACKEND_WS_URL ?? ''));

function resolveRemoteHttpOrigin(wsUrl: string, baseHref: string): string | null {
  try {
    const wsU = new URL(wsUrl, baseHref);
    const protocol = wsU.protocol === 'wss:' || wsU.protocol === 'https:' ? 'https:' : 'http:';
    return `${protocol}//${wsU.host}`;
  } catch {
    return null;
  }
}

// ─────────────────────────── 拦截器 ───────────────────────────

/** 把 ApiResult 还原成标准 Response，让调用方继续用 res.json() / res.blob()。 */
function resultToResponse(result: ApiResult): Response {
  const nullBody = result.status === 204 || result.status === 304;
  return new Response(nullBody ? null : new Uint8Array(result.body), {
    status: result.status,
    headers: result.headers,
  });
}

/** 从 Request 取出 apiCore 需要的传输无关结构。 */
async function toApiRequest(req: Request, url: URL): Promise<ApiRequest> {
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => {
    headers[k] = v;
  });
  let body = new Uint8Array(0);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    body = new Uint8Array(await req.clone().arrayBuffer());
  }
  return {
    method: req.method,
    path: url.pathname + url.search,
    headers,
    body,
    clientId: 'browser',
  };
}

/**
 * 装上拦截器：只接管 /api/ 前缀，其余请求原样放行。
 *
 * 有配置后端时直接向后端 HTTP Origin 发起原生 HTTP 请求（不再走已退役的 WS 自回环 RPC）；
 * 请求失败（服务端没起、断网）时退回到本地跑 apiCore，并在控制台留一条警告。
 * 这样"服务端挂了页面还能用"，但数据只落在本机，绝不会出现"看着在协同、其实各存各的"这种静默错配。
 */
export function installMockApi(): void {
  const originalFetch = window.fetch.bind(window);
  rawWindowFetch = originalFetch;
  const hasRemote = RPC_WS_URL !== null;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let url: URL;
    let req: Request | null = null;

    // 在 about:blank / srcdoc / file:// 等非 HTTP 宿主页中，window.location.href 不能作为相对路径 base
    const baseHref = /^https?:\/\//i.test(window.location.href)
      ? window.location.href
      : 'http://atlas.local/';
    if (input instanceof Request) {
      req = input;
      url = new URL(input.url, baseHref);
    } else {
      url = new URL(typeof input === 'string' ? input : input.toString(), baseHref);
    }

    const baseOrigin = new URL(baseHref).origin;
    if (url.origin !== baseOrigin || !url.pathname.startsWith('/api/')) {
      return originalFetch(input as RequestInfo, init);
    }

    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase();
    let reqBody: BodyInit | undefined = init?.body ?? undefined;
    if (method === 'GET' || method === 'HEAD') {
      reqBody = undefined;
    } else if (reqBody === undefined && req) {
      const buf = await req.clone().arrayBuffer();
      if (buf.byteLength > 0) reqBody = buf;
    }
    const merged: RequestInit = {
      method,
      headers: init?.headers ?? req?.headers,
      ...(reqBody !== undefined ? { body: reqBody } : {}),
    };
    const syntheticReq = new Request(url.toString(), merged);

    // 1) 有后端时直接向后端 HTTP Origin 发起原生 HTTP 请求（WS-to-HTTP 自回环 RPC 已退役）。
    if (hasRemote && RPC_WS_URL) {
      const httpOrigin = resolveRemoteHttpOrigin(RPC_WS_URL, baseHref);
      if (httpOrigin) {
        try {
          const isSameOrigin = httpOrigin === baseOrigin;
          return await originalFetch(`${httpOrigin}${url.pathname}${url.search}`, {
            method,
            headers: merged.headers,
            ...(reqBody !== undefined ? { body: reqBody } : {}),
            credentials: isSameOrigin ? 'same-origin' : 'include',
          });
        } catch (err) {
          setBackendRuntimeStatus({
            mode: 'mock',
            reason: '后端请求失败，已自动降级',
            checkedAt: Date.now(),
          });
          if (url.pathname !== '/api/auth/session') {
            // eslint-disable-next-line no-console
            console.warn(
              `%c[Atlas] 后端 HTTP 请求失败，已退回本地处理：${method} ${url.pathname}`,
              'color:#b45309;font-weight:bold',
              err
            );
          }
        }
      }
    }

    // 2) 本地 Card-native Mock 状态机（直接读写房间 Card 顶层 workflow 字段）。
    const mockCardRes = await handleMockCardWorkflowRequest(method, url.pathname, createBrowserRoomStore);
    if (mockCardRes) return mockCardRes;

    // 3) 本地跑同一份 apiCore。
    const result = await handleApiRequest(browserDeps, await toApiRequest(syntheticReq, url));
    if (result) return resultToResponse(result);
    return originalFetch(input as RequestInfo, init);
  };

  // eslint-disable-next-line no-console
  if (hasRemote && RPC_WS_URL) {
    const baseHref = /^https?:\/\//i.test(window.location.href)
      ? window.location.href
      : 'http://atlas.local/';
    const httpOrigin = resolveRemoteHttpOrigin(RPC_WS_URL, baseHref) ?? RPC_WS_URL;
    console.info(
      `%c[Atlas] 已连接后端：/api/* 直接走 HTTP 请求到 ${httpOrigin}`,
      'color:#0f766e;font-weight:bold'
    );
  } else {
    console.info(
      '%c[Atlas] 纯静态演示模式：/api/* 在浏览器内执行（与后端同一份 apiCore，数据存 IndexedDB）',
      'color:#0f766e;font-weight:bold'
    );
  }

  // 后端健康探测由 UI 层的 BackendModeBanner 在挂载时触发，避免 installMockApi 产生隐式网络副作用
}
