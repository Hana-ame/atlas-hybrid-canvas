/**
 * @file EsmPluginBlock.tsx
 * @description 通用原生插件节点容器（零 iframe、零 CSP 放宽、支持数据/API 型与受信任同源 ESM Shadow DOM 型）。
 *
 * 安全不变量：
 * - 不使用任何 <iframe>，保持 server/contentSecurityPolicy.ts 的 frame-src 'none' 纹丝不动；
 * - API 基址默认 `/pi/dsh/api`（走 nginx `/pi/` -> pi-runner `/dsh/api/*`，避开 mockApi.ts 对 `/api/*` 的劫持）；
 * - 自带前端代码的 ESM 插件强制校验 `entryUrl` 仅允许同源路径或同源 `blob:` URL，与 `script-src: 'self' blob:` 严丝合缝；
 * - 纯前端无 pi-runner 后端（如 github.io）时静默展示「未连接 pi-runner」，绝不抛错。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, Puzzle, ShieldAlert, WifiOff } from 'lucide-react';
import { emitCanvasEvent, onCanvasEvent } from '../core/canvasHost';

export interface EsmPluginSdk {
  nodeId: string;
  pluginId: string;
  apiBaseUrl: string;
  config: Record<string, unknown>;
  emit: typeof emitCanvasEvent;
  on: typeof onCanvasEvent;
  fetchJson: (path: string, init?: RequestInit) => Promise<unknown>;
}

export interface EsmPluginBlockProps {
  nodeId: string;
  pluginId: string;
  title?: string;
  baseUrl?: string;
  apiPath?: string;
  entryUrl?: string;
  config?: Record<string, unknown>;
}

export interface EntryUrlValidation {
  ok: boolean;
  resolvedUrl?: string;
  reason?: string;
}

const DEFAULT_DSH_API_BASE = '/pi/dsh/api';

/**
 * 校验 ESM 插件入口 URL：仅允许同源相对路径 `/...`（排除 `//...`）、同源绝对 http(s) URL 或 `blob:` URL。
 * 与 server/contentSecurityPolicy.ts 的 `script-src 'self' blob:` 严格对齐。
 */
export function isAllowedEsmEntryUrl(raw: unknown, currentOrigin?: string): EntryUrlValidation {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'entryUrl 必须为字符串' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, reason: 'entryUrl 不能为空' };
  }

  const origin =
    typeof currentOrigin === 'string' && currentOrigin.trim()
      ? currentOrigin.trim()
      : typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : '';

  // Reject protocol-relative URLs
  if (trimmed.startsWith('//')) {
    return { ok: false, reason: '禁止协议相对 URL (//...)' };
  }

  // Same-origin relative path
  if (trimmed.startsWith('/')) {
    return {
      ok: true,
      resolvedUrl: origin ? `${origin}${trimmed}` : trimmed,
    };
  }

  // blob: URL (allowed by CSP script-src 'self' blob:)
  if (trimmed.toLowerCase().startsWith('blob:')) {
    if (origin && trimmed.length > 5) {
      const inner = trimmed.slice(5);
      if (/^https?:\/\//i.test(inner)) {
        try {
          if (new URL(inner).origin !== origin) {
            return { ok: false, reason: '禁止跨源 blob: URL' };
          }
        } catch {
          return { ok: false, reason: '非法 blob: URL' };
        }
      }
    }
    return { ok: true, resolvedUrl: trimmed };
  }

  // Reject dangerous schemes explicitly
  if (/^(?:javascript|data|vbscript|file):/i.test(trimmed)) {
    return { ok: false, reason: `禁止不安全协议：${trimmed.split(':')[0]}:` };
  }

  // Absolute http(s) URL: MUST match current origin
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: `不支持的协议：${parsed.protocol}` };
    }
    if (!origin || parsed.origin !== origin) {
      return { ok: false, reason: 'ESM 插件仅允许同源或 blob: 地址（已拦截跨源脚本）' };
    }
    return { ok: true, resolvedUrl: parsed.href };
  } catch {
    return { ok: false, reason: '非法 URL 格式' };
  }
}

export function resolvePluginApiUrl(baseUrl?: string, apiPath?: string): string {
  const cleanBase = String(baseUrl || DEFAULT_DSH_API_BASE).trim().replace(/\/+$/, '') || DEFAULT_DSH_API_BASE;
  const cleanPath = String(apiPath || '').trim();
  if (!cleanPath) return cleanBase;
  return `${cleanBase}/${cleanPath.replace(/^\/+/, '')}`;
}

export function EsmPluginBlock({
  nodeId,
  pluginId,
  title,
  baseUrl,
  apiPath,
  entryUrl,
  config,
}: EsmPluginBlockProps) {
  const shadowHostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'offline' | 'blocked' | 'error'>('idle');
  const [message, setMessage] = useState<string>('');
  const [jsonData, setJsonData] = useState<unknown>(null);

  const effectiveBase = String(baseUrl || DEFAULT_DSH_API_BASE).trim() || DEFAULT_DSH_API_BASE;
  const trimmedEntry = typeof entryUrl === 'string' ? entryUrl.trim() : '';

  const fetchJson = useCallback(
    async (relPath: string, init?: RequestInit): Promise<unknown> => {
      const targetUrl = resolvePluginApiUrl(effectiveBase, relPath);
      const resp = await fetch(targetUrl, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...(init?.headers || {}),
        },
      });
      const contentType = resp.headers.get('content-type') || '';
      if (!resp.ok || !contentType.toLowerCase().includes('application/json')) {
        const err = new Error(`HTTP_${resp.status}`);
        (err as Error & { offline?: boolean }).offline = resp.status === 404 || resp.status === 502 || resp.status === 503;
        throw err;
      }
      return resp.json();
    },
    [effectiveBase]
  );

  // 模式 A：受信任同源 / blob: ESM 插件（Shadow DOM 隔离 CSS，无 iframe）
  useEffect(() => {
    if (!trimmedEntry) return;
    const check = isAllowedEsmEntryUrl(trimmedEntry);
    if (!check.ok || !check.resolvedUrl) {
      setStatus('blocked');
      setMessage(check.reason || '非法插件入口地址');
      return;
    }

    const host = shadowHostRef.current;
    if (!host) return;

    let cancelled = false;
    let unmountFn: (() => void) | null = null;
    setStatus('loading');
    setMessage('');

    const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '';
    const mountEl = document.createElement('div');
    mountEl.setAttribute('data-plugin-root', pluginId);
    shadow.appendChild(mountEl);

    const sdk: EsmPluginSdk = {
      nodeId,
      pluginId,
      apiBaseUrl: effectiveBase,
      config: config || {},
      emit: emitCanvasEvent,
      on: onCanvasEvent,
      fetchJson,
    };

    import(/* @vite-ignore */ check.resolvedUrl)
      .then((mod: Record<string, unknown>) => {
        if (cancelled) return;
        const mount =
          typeof mod.mount === 'function'
            ? mod.mount
            : mod.default && typeof (mod.default as Record<string, unknown>).mount === 'function'
              ? (mod.default as Record<string, unknown>).mount
              : null;
        if (typeof mount !== 'function') {
          setStatus('error');
          setMessage('插件模块未导出 mount(el, sdk)');
          return;
        }
        const ret = (mount as (el: HTMLElement, sdk: EsmPluginSdk) => unknown)(mountEl, sdk);
        if (typeof ret === 'function') {
          unmountFn = ret as () => void;
        }
        setStatus('ready');
      })
      .catch(() => {
        if (cancelled) return;
        setStatus('offline');
        setMessage('未连接 pi-runner 或插件模块不可用');
      });

    return () => {
      cancelled = true;
      if (unmountFn) {
        try {
          unmountFn();
        } catch {
          // isolate plugin unmount error
        }
      }
      shadow.innerHTML = '';
    };
  }, [trimmedEntry, nodeId, pluginId, effectiveBase, config, fetchJson]);

  // 模式 B：纯数据 / JSON API 型插件（直连 /pi/dsh/api/*）
  const loadApiData = useCallback(async () => {
    if (trimmedEntry) return;
    setStatus('loading');
    setMessage('');
    try {
      const targetPath = apiPath || `/${encodeURIComponent(pluginId)}`;
      const data = await fetchJson(targetPath);
      setJsonData(data);
      setStatus('ready');
    } catch {
      // github.io 纯前端或未开启 pi-runner 时静默降级，绝不抛错
      setJsonData(null);
      setStatus('offline');
      setMessage('未连接 pi-runner');
    }
  }, [trimmedEntry, apiPath, pluginId, fetchJson]);

  useEffect(() => {
    if (!trimmedEntry) {
      void loadApiData();
    }
  }, [trimmedEntry, loadApiData]);

  return (
    <div
      className="nodrag nopan flex w-full flex-col gap-2 rounded-lg border border-slate-200 bg-white/90 p-2.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-100"
      data-esm-plugin-id={pluginId}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 font-medium">
          <Puzzle className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
          <span className="truncate">{title || pluginId || '插件卡片'}</span>
        </div>
        {!trimmedEntry && (
          <button
            type="button"
            onClick={() => void loadApiData()}
            className="inline-flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            title="刷新插件数据"
          >
            <RefreshCw className={`h-2.5 w-2.5 ${status === 'loading' ? 'animate-spin' : ''}`} />
            刷新
          </button>
        )}
      </div>

      {status === 'blocked' && (
        <div className="flex items-center gap-1.5 rounded bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
          <span>{message}</span>
        </div>
      )}

      {status === 'offline' && (
        <div
          className="flex items-center gap-1.5 rounded bg-slate-100 px-2 py-1.5 text-[11px] text-slate-500 dark:bg-slate-800/80 dark:text-slate-400"
          data-plugin-offline="true"
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          <span>{message || '未连接 pi-runner'}</span>
        </div>
      )}

      {status === 'error' && (
        <div className="rounded bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
          {message}
        </div>
      )}

      {trimmedEntry ? (
        <div ref={shadowHostRef} className="min-h-[36px] w-full" />
      ) : (
        status === 'ready' &&
        jsonData !== null && (
          <pre className="nowheel max-h-48 overflow-auto rounded bg-slate-50 p-2 font-mono text-[10.5px] leading-relaxed text-slate-700 dark:bg-slate-950 dark:text-slate-200">
            {typeof jsonData === 'string' ? jsonData : JSON.stringify(jsonData, null, 2)}
          </pre>
        )
      )}
    </div>
  );
}
