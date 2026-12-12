/**
 * @file EsmPluginBlock.tsx
 * @description 插件节点容器（当前仅保留纯数据 / JSON API 模式；主窗口动态 ESM `import()` 已禁用）。
 *
 * 架构选型与安全不变量：
 * 1. 【当前落地 — 方案 1：Web Worker + 声明式 `vars.contents`】
 *    - 常规交互插件与编排卡片统一走 `src/core/scriptSandbox.ts` 的 Web Worker 沙箱，通过声明式
 *      `vars.contents`（text/input/textarea/button/slider/pdf/elyfn_runner/pi_agent 等积木）渲染；
 *    - Worker 无 DOM、无 `window.sessionStorage` / Cookie 访问权限，且与主画布缩放、主题、拖拽完全原生一致；
 *    - 本组件仅保留纯 JSON 数据展示（模式 B，直连 `/pi/dsh/api/*`），彻底移除主窗口 `attachShadow` + `import()`，
 *      避免外部蓝图夹带 `entryUrl`（尤其是同源路径或 `blob:`）在主线程直接窃取 `sessionStorage` 中的
 *      `atlas-pi-admin-key` / `atlas-pi-llm-key`。
 *    - 保持 `server/contentSecurityPolicy.ts` 的 `frame-src 'none'` 纹丝不动；
 *    - 纯前端无 pi-runner 后端（如 github.io）时静默展示「未连接 pi-runner」，绝不抛错。
 *
 * 2. 【备用方案 — 方案 2：零源 `<iframe sandbox="allow-scripts">`（暂不实现，仅作未来扩展预案）】
 *    - 若未来确有必须自带任意自定义 DOM / Canvas / 第三方前端库的插件需求，切勿恢复主窗口 `import()`，
 *      而是按以下边界实现零源 iframe 隔离：
 *      (a) 使用 `<iframe sandbox="allow-scripts">`（严禁添加 `allow-same-origin`），使浏览器强制赋予
 *          `origin === "null"`，从内核层面阻断读取主窗口 `sessionStorage`、`localStorage` 与 Cookie；
 *      (b) 通过 `srcdoc` 注入最小宿主引导脚本，并附带严格 `<meta http-equiv="Content-Security-Policy">`；
 *      (c) 使用带随机 nonce 校验的 `window.postMessage` 桥接 `sdk.emit` / `sdk.on` / `sdk.fetchJson`
 *          （校验 `ev.origin === 'null'` 与 `ev.source === iframe.contentWindow`），宿主按白名单代理数据请求；
 *      (d) 画布拖拽/缩放期间为 iframe 施加 `pointer-events: none` 防止吞掉 React Flow 指针事件，并由子帧上报高度；
 *      (e) 启用前需同步评审并调整 `server/contentSecurityPolicy.ts` 的 `frame-src` 指令（当前为 `'none'`）。
 */

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Puzzle, ShieldAlert, WifiOff } from 'lucide-react';
import type { emitCanvasEvent, onCanvasEvent } from '../../../core/runtime/canvasHost';
import { getClientAuthCapabilities } from '../../../core/runtime/runtimeConfig';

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
 * 校验 ESM 插件入口 URL（保留导出以兼容历史校验/测试调用）：
 * 仅允许同源相对路径 `/...`（排除 `//...`）、同源绝对 http(s) URL 或同源 `blob:` URL。
 * 注意：运行时主窗口动态 `import()` 已禁用，实际业务卡片请使用 Web Worker + 声明式 `vars.contents`。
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

  if (trimmed.startsWith('//')) {
    return { ok: false, reason: '禁止协议相对 URL (//...)' };
  }

  if (trimmed.startsWith('/')) {
    return {
      ok: true,
      resolvedUrl: origin ? `${origin}${trimmed}` : trimmed,
    };
  }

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

  if (/^(?:javascript|data|vbscript|file):/i.test(trimmed)) {
    return { ok: false, reason: `禁止不安全协议：${trimmed.split(':')[0]}:` };
  }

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
  pluginId,
  title,
  baseUrl,
  apiPath,
  entryUrl,
}: EsmPluginBlockProps) {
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

  // 模式 A（主窗口动态 ESM import）已禁用：
  // 任何携带 entryUrl 的节点均直接拦截并提示改用 Web Worker + 声明式 vars.contents。
  // （若未来需支持自定义 DOM 插件，见文件顶部「方案 2：零源 iframe」备用设计注释，暂不实现。）
  useEffect(() => {
    if (!trimmedEntry) return;
    setJsonData(null);
    setStatus('blocked');
    setMessage('已禁用主窗口 ESM 动态加载以隔离 sessionStorage 凭据；请改用 Web Worker + 声明式 vars.contents 卡片');
  }, [trimmedEntry]);

  // 模式 B：纯数据 / JSON API 型插件（直连 /pi/dsh/api/*）
  const loadApiData = useCallback(async () => {
    if (trimmedEntry) return;
    const authCaps = getClientAuthCapabilities();
    if (authCaps.probed && !authCaps.canRunScripts) {
      setJsonData(null);
      setStatus('blocked');
      setMessage('当前为只读访客模式，已暂停插件数据请求（请先登录授权）');
      return;
    }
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

      {!trimmedEntry &&
        status === 'ready' &&
        jsonData !== null && (
          <pre className="nowheel max-h-48 overflow-auto rounded bg-slate-50 p-2 font-mono text-[10.5px] leading-relaxed text-slate-700 dark:bg-slate-950 dark:text-slate-200">
            {typeof jsonData === 'string' ? jsonData : JSON.stringify(jsonData, null, 2)}
          </pre>
        )}
    </div>
  );
}
