/**
 * @file ElyfnRunnerBlock.tsx
 * @description elyfn 函数目录与调用控件：
 * - 自动从 `GET <baseUrl>/catalog` 拉取已部署函数目录（只读，不含源码）；
 * - 支持定时自动刷新目录（后台页签与离屏自动休眠）；
 * - 支持下拉选择函数、编辑 JSON 入参、可选 Bearer 执行密钥与一键调用 `POST /:folder/:fn`；
 * - 将执行结果同步写回节点 vars，供下游连线控件联动消费。
 */

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Clock, KeyRound, Loader2, Play, RefreshCw, Terminal } from 'lucide-react';
import { isSafeRelativePath } from '../../../core/net/urlSafety';

export interface ElyfnCatalogItem {
  folder: string;
  name: string;
  id: string;
  endpoint: string;
}

export interface ElyfnRunnerBlockProps {
  baseUrl?: string;
  selectedFn?: string;
  payloadText?: string;
  autoRefreshSec?: number;
  asyncMode?: boolean;
  lastStatus?: string;
  lastResult?: string;
  lastUpdatedAt?: string;
  mediaActive?: boolean;
  onChangeBaseUrl: (next: string) => void;
  onChangeSelectedFn: (next: string) => void;
  onChangePayload: (next: string) => void;
  onChangeAutoRefreshSec?: (nextSec: number) => void;
  onChangeAsyncMode?: (next: boolean) => void;
  onRunResult: (result: {
    selectedFn: string;
    status: string;
    result: string;
    updatedAt: string;
    error: string;
  }) => void;
}

const REFRESH_OPTIONS = [
  { label: '关', value: 0 },
  { label: '15s', value: 15 },
  { label: '30s', value: 30 },
  { label: '60s', value: 60 },
  { label: '5m', value: 300 },
];

const DEFAULT_FN_BASE_URL = '/fn';

export function normalizeBaseUrl(raw: string): string {
  const cleaned = raw.trim().replace(/\/+$/, '');
  return cleaned || DEFAULT_FN_BASE_URL;
}

function resolveBaseOrigin(raw: string): string {
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost';
  try {
    return new URL(normalizeBaseUrl(raw), fallbackOrigin).origin;
  } catch {
    return '';
  }
}

function normalizeRefreshSec(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(5, Math.min(3600, Math.floor(n)));
}

function parseCatalogItems(data: unknown): ElyfnCatalogItem[] {
  if (!data || typeof data !== 'object') return [];
  const obj = data as Record<string, unknown>;
  if (Array.isArray(obj.endpoints)) {
    return obj.endpoints
      .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
      .map((e) => {
        const folder = String(e.folder ?? '');
        const name = String(e.name ?? '');
        const id = String(e.id ?? `${folder}/${name}`);
        const endpoint = String(e.endpoint ?? `/${id}`);
        return { folder, name, id, endpoint };
      })
      .filter((e) => Boolean(e.folder && e.name));
  }
  if (obj.functions && typeof obj.functions === 'object') {
    const items: ElyfnCatalogItem[] = [];
    for (const [folder, list] of Object.entries(obj.functions as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      for (const rawName of list) {
        const name = String(rawName).replace(/\.(js|ts)$/i, '');
        if (!name) continue;
        items.push({ folder, name, id: `${folder}/${name}`, endpoint: `/${folder}/${name}` });
      }
    }
    return items;
  }
  return [];
}

function ElyfnRunnerBlockInner({
  baseUrl = DEFAULT_FN_BASE_URL,
  selectedFn = '',
  payloadText = '{}',
  autoRefreshSec = 0,
  asyncMode = false,
  lastStatus = '',
  lastResult = '',
  lastUpdatedAt = '',
  mediaActive = true,
  onChangeBaseUrl,
  onChangeSelectedFn,
  onChangePayload,
  onChangeAutoRefreshSec,
  onChangeAsyncMode,
  onRunResult,
}: ElyfnRunnerBlockProps) {
  const [baseDraft, setBaseDraft] = useState(baseUrl);
  const [fnDraft, setFnDraft] = useState(selectedFn);
  const [payloadDraft, setPayloadDraft] = useState(payloadText || '{}');
  const [refreshSec, setRefreshSec] = useState(() => normalizeRefreshSec(autoRefreshSec));
  const [asyncDraft, setAsyncDraft] = useState(Boolean(asyncMode));
  const [livePollHint, setLivePollHint] = useState('');
  const [execKey, setExecKey] = useState('');
  const prevOriginRef = useRef<string>(resolveBaseOrigin(baseUrl));
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [pageVisible, setPageVisible] = useState(
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );

  const [catalog, setCatalog] = useState<ElyfnCatalogItem[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const mountedRef = useRef(true);
  const catalogAbortRef = useRef<AbortController | null>(null);
  const catalogSeqRef = useRef(0);
  const runAbortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);
  const fnDraftRef = useRef(fnDraft);
  fnDraftRef.current = fnDraft;
  const onChangeSelectedFnRef = useRef(onChangeSelectedFn);
  onChangeSelectedFnRef.current = onChangeSelectedFn;
  const onRunResultRef = useRef(onRunResult);
  onRunResultRef.current = onRunResult;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      catalogAbortRef.current?.abort();
      runAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setPageVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    setBaseDraft(baseUrl);
  }, [baseUrl]);

  // 切换 baseDraft origin 时立即清空 execKey，防止跨源凭据泄露
  useEffect(() => {
    const nextOrigin = resolveBaseOrigin(baseDraft);
    if (nextOrigin !== prevOriginRef.current) {
      prevOriginRef.current = nextOrigin;
      setExecKey('');
    }
  }, [baseDraft]);

  useEffect(() => {
    setFnDraft(selectedFn);
  }, [selectedFn]);

  useEffect(() => {
    setPayloadDraft(payloadText || '{}');
  }, [payloadText]);

  useEffect(() => {
    setRefreshSec(normalizeRefreshSec(autoRefreshSec));
  }, [autoRefreshSec]);

  const fetchCatalog = useCallback(async () => {
    catalogAbortRef.current?.abort();
    const ctrl = new AbortController();
    catalogAbortRef.current = ctrl;
    const seq = ++catalogSeqRef.current;
    setLoadingCatalog(true);
    setErrorMsg('');
    try {
      const prefix = normalizeBaseUrl(baseDraft);
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (execKey.trim()) {
        headers.Authorization = `Bearer ${execKey.trim()}`;
      }
      const res = await fetch(`${prefix}/catalog`, { method: 'GET', headers, signal: ctrl.signal });
      const data = await res.json().catch(() => ({}));
      if (!mountedRef.current || seq !== catalogSeqRef.current) return;
      if (!res.ok) {
        const msg = (data as Record<string, unknown>)?.error
          ? String((data as Record<string, unknown>).error)
          : `HTTP ${res.status}`;
        setErrorMsg(`拉取目录失败：${msg}`);
        return;
      }
      const items = parseCatalogItems(data);
      setCatalog(items);
      if (!fnDraftRef.current.trim() && items.length > 0) {
        setFnDraft(items[0].id);
        onChangeSelectedFnRef.current(items[0].id);
      }
    } catch (err) {
      if (!mountedRef.current || seq !== catalogSeqRef.current) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      setErrorMsg(`目录请求异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (mountedRef.current && seq === catalogSeqRef.current) setLoadingCatalog(false);
    }
  }, [baseDraft, execKey]);

  useEffect(() => {
    if (!mediaActive) return;
    void fetchCatalog();
  }, [mediaActive, fetchCatalog]);

  // 定时自动刷新目录（离屏或后台页签自动休眠）
  useEffect(() => {
    if (!mediaActive || !pageVisible || refreshSec <= 0) return;
    const timer = setInterval(() => {
      void fetchCatalog();
    }, refreshSec * 1000);
    return () => clearInterval(timer);
  }, [mediaActive, pageVisible, refreshSec, fetchCatalog]);

  const runFunction = useCallback(async () => {
    const target = fnDraft.trim().replace(/^\/+/, '');
    if (!target || !target.includes('/')) {
      setErrorMsg('请先选择或输入合法函数路径（如 folder/fn）');
      return;
    }

    let parsedPayload: unknown = {};
    const trimmedPayload = payloadDraft.trim();
    if (trimmedPayload) {
      try {
        parsedPayload = JSON.parse(trimmedPayload);
      } catch {
        setErrorMsg('入参不是合法 JSON，请检查格式');
        return;
      }
    }

    const seq = ++runSeqRef.current;
    runAbortRef.current?.abort();
    const ac = new AbortController();
    runAbortRef.current = ac;

    setRunning(true);
    setErrorMsg('');
    setLivePollHint('');
    const t0 = Date.now();
    try {
      const prefix = normalizeBaseUrl(baseDraft);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };
      if (execKey.trim()) {
        headers.Authorization = `Bearer ${execKey.trim()}`;
      }
      const url = asyncDraft ? `${prefix}/${target}?async=1` : `${prefix}/${target}`;
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(parsedPayload),
        signal: ac.signal,
      });
      const text = await res.text();
      let parsedJson: Record<string, unknown> | null = null;
      let formatted = text;
      try {
        const obj = JSON.parse(text);
        if (obj && typeof obj === 'object') parsedJson = obj as Record<string, unknown>;
        formatted = JSON.stringify(obj, null, 2);
      } catch {
        // 保留原始文本
      }

      // 后台异步挂起 + GET /jobs/:id 轮询闭环
      if (res.status === 202 && parsedJson?.async && typeof parsedJson.jobId === 'string') {
        const jobId = parsedJson.jobId;
        const safeStatusPath = isSafeRelativePath(parsedJson.statusUrl) ? parsedJson.statusUrl : `${prefix}/jobs/${encodeURIComponent(jobId)}`;
        const jobUrl = prefix && safeStatusPath.startsWith(`${prefix}/`) ? safeStatusPath : `${prefix}${safeStatusPath}`;
        const pollHeaders: Record<string, string> = { Accept: 'application/json' };
        if (execKey.trim()) pollHeaders.Authorization = `Bearer ${execKey.trim()}`;

        const deadline = Date.now() + 310_000;
        let finalJob: Record<string, unknown> | null = null;
        while (Date.now() < deadline && !ac.signal.aborted && seq === runSeqRef.current) {
          const elapsedSec = ((Date.now() - t0) / 1000).toFixed(1);
          if (mountedRef.current) setLivePollHint(`202 后台运行中 (${elapsedSec}s)…`);
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 1000);
            ac.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          if (ac.signal.aborted || !mountedRef.current || seq !== runSeqRef.current) return;

          const pollRes = await fetch(jobUrl, { headers: pollHeaders, signal: ac.signal });
          if (!pollRes.ok) {
            throw new Error(`轮询任务状态失败 (HTTP ${pollRes.status})`);
          }
          const jobJson = (await pollRes.json()) as Record<string, unknown>;
          if (jobJson.status === 'completed' || jobJson.status === 'failed') {
            finalJob = jobJson;
            break;
          }
        }

        if (!mountedRef.current || seq !== runSeqRef.current) return;
        const elapsed = Date.now() - t0;
        if (!finalJob) {
          throw new Error('后台任务轮询超时');
        }
        const ok = finalJob.status === 'completed';
        const outRaw = ok ? finalJob.result : { error: finalJob.error || 'Async job failed' };
        const outFormatted = JSON.stringify(outRaw, null, 2);
        const statusText = ok ? `200 async (${elapsed}ms)` : `ERR async (${elapsed}ms)`;
        const updatedAt = new Date().toLocaleTimeString();
        setLivePollHint('');
        if (!ok) setErrorMsg(`后台执行失败：${String(finalJob.error || 'Async job failed')}`);
        onRunResultRef.current({
          selectedFn: target,
          status: statusText,
          result: outFormatted.slice(0, 4000),
          updatedAt,
          error: ok ? '' : String(finalJob.error || 'Async job failed').slice(0, 500),
        });
        return;
      }

      const elapsed = Date.now() - t0;
      const statusText = `${res.status} (${elapsed}ms)`;
      const updatedAt = new Date().toLocaleTimeString();
      if (!mountedRef.current || seq !== runSeqRef.current) return;
      if (!res.ok) {
        setErrorMsg(`执行失败 ${statusText}`);
      }
      onRunResultRef.current({
        selectedFn: target,
        status: statusText,
        result: formatted.slice(0, 4000),
        updatedAt,
        error: res.ok ? '' : formatted.slice(0, 500),
      });
    } catch (err) {
      if (!mountedRef.current || seq !== runSeqRef.current) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : String(err);
      setLivePollHint('');
      setErrorMsg(`调用失败：${msg}`);
      onRunResultRef.current({
        selectedFn: target,
        status: 'ERR',
        result: '',
        updatedAt: new Date().toLocaleTimeString(),
        error: msg,
      });
    } finally {
      if (mountedRef.current && seq === runSeqRef.current) setRunning(false);
    }
  }, [asyncDraft, baseDraft, execKey, fnDraft, payloadDraft]);

  return (
    <div
      className="nodrag nopan nowheel flex w-full flex-col gap-2 rounded-md border border-violet-200 dark:border-violet-500/40 bg-violet-50/40 dark:bg-violet-950/35 p-2 text-xs text-slate-800 dark:text-slate-100"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* 顶栏：目录拉取 + 定时刷新 + Key 切换 */}
      <div className="flex items-center gap-1">
        <Terminal className="h-3.5 w-3.5 shrink-0 text-violet-600" />
        <select
          value={catalog.some((c) => c.id === fnDraft) ? fnDraft : ''}
          onChange={(e) => {
            const v = e.target.value;
            setFnDraft(v);
            onChangeSelectedFn(v);
          }}
          className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs outline-none focus:border-violet-500"
        >
          <option value="">
            {catalog.length > 0 ? `选择函数（共 ${catalog.length} 个）…` : '暂无已部署函数，可手动输入'}
          </option>
          {catalog.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id}
            </option>
          ))}
        </select>
        <div
          title="定时自动刷新目录间隔（离屏/后台自动暂停）"
          className={`inline-flex items-center rounded border px-1 py-0.5 text-[10px] ${
            refreshSec > 0
              ? 'border-violet-400 dark:border-violet-500/50 bg-violet-100 dark:bg-violet-900/50 text-violet-800 dark:text-violet-200'
              : 'border-slate-300 bg-white text-slate-600'
          }`}
        >
          <Clock className="mr-0.5 h-3 w-3 shrink-0" />
          <select
            value={refreshSec}
            onChange={(e) => {
              const next = normalizeRefreshSec(e.target.value);
              setRefreshSec(next);
              onChangeAutoRefreshSec?.(next);
            }}
            className="bg-transparent text-[10px] outline-none"
          >
            {REFRESH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          title="立即刷新函数目录 (/catalog)"
          disabled={loadingCatalog}
          onClick={() => void fetchCatalog()}
          className="inline-flex items-center justify-center rounded border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          title="配置可选执行密钥 (Bearer EXEC_KEY)"
          onClick={() => setShowKeyInput((v) => !v)}
          className={`inline-flex items-center justify-center rounded border p-1.5 ${
            execKey
              ? 'border-violet-400 dark:border-violet-500/50 bg-violet-100 dark:bg-violet-900/50 text-violet-700 dark:text-violet-200'
              : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100'
          }`}
        >
          <KeyRound className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* 手动函数路径输入 + 执行按钮 */}
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          value={fnDraft}
          placeholder="folder/fn（如 demo/greet）"
          onChange={(e) => setFnDraft(e.target.value)}
          onBlur={() => onChangeSelectedFn(fnDraft.trim())}
          className="min-w-0 flex-1 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] outline-none focus:border-violet-500"
        />
        <label
          title="开启 ?async=1 后台挂起执行并轮询 /jobs/:id（适合长耗时任务）"
          className="inline-flex shrink-0 cursor-pointer select-none items-center gap-1 rounded border border-slate-300 bg-white px-1.5 py-1 text-[10px] text-slate-700 hover:bg-slate-50"
        >
          <input
            type="checkbox"
            checked={asyncDraft}
            onChange={(e) => {
              const next = e.target.checked;
              setAsyncDraft(next);
              onChangeAsyncMode?.(next);
            }}
            className="h-3 w-3 rounded border-slate-300 text-violet-700"
          />
          <span>异步</span>
        </label>
        <button
          type="button"
          disabled={running}
          onClick={() => void runFunction()}
          className="inline-flex shrink-0 items-center gap-1 rounded bg-violet-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-violet-800 disabled:opacity-50"
        >
          {running ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
          <span>执行</span>
        </button>
      </div>

      {showKeyInput && (
        <div className="flex flex-col gap-1 rounded border border-violet-200 dark:border-violet-500/40 bg-white dark:bg-slate-900/90 p-1.5">
          <input
            type="text"
            value={baseDraft}
            placeholder="服务基址（留空默认 /fn，或填 https://fn.example.com）"
            onChange={(e) => {
              const nextVal = e.target.value;
              const nextOrigin = resolveBaseOrigin(nextVal);
              if (nextOrigin !== prevOriginRef.current) {
                prevOriginRef.current = nextOrigin;
                setExecKey('');
              }
              setBaseDraft(nextVal);
            }}
            onBlur={() => onChangeBaseUrl(baseDraft.trim())}
            className="w-full rounded border border-slate-200 px-2 py-1 text-[11px] outline-none focus:border-violet-500"
          />
          <input
            type="password"
            value={execKey}
            placeholder="可选 Bearer EXEC_KEY（仅存当前会话内存）"
            onChange={(e) => setExecKey(e.target.value)}
            className="w-full rounded border border-slate-200 px-2 py-1 text-[11px] outline-none focus:border-violet-500"
          />
        </div>
      )}

      {/* JSON 入参 */}
      <textarea
        rows={3}
        value={payloadDraft}
        placeholder='JSON 入参，例如 {"x": 5}'
        onChange={(e) => setPayloadDraft(e.target.value)}
        onBlur={() => onChangePayload(payloadDraft)}
        className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-violet-500"
      />

      {/* 状态与返回结果 */}
      {errorMsg && (
        <div className="rounded bg-rose-50 px-2 py-1 text-[11px] text-rose-700">{errorMsg}</div>
      )}
      <div className="flex items-center justify-between text-[10px] text-slate-500">
        <span>状态：{livePollHint || lastStatus || '未调用'}</span>
        <span>{lastUpdatedAt ? `更新于 ${lastUpdatedAt}` : ''}</span>
      </div>
      {lastResult && (
        <pre className="max-h-32 overflow-auto rounded border border-slate-200 dark:border-slate-700 bg-slate-900 dark:bg-slate-950 p-2 font-mono text-[11px] leading-relaxed text-emerald-300">
          {lastResult}
        </pre>
      )}
    </div>
  );
}

export const ElyfnRunnerBlock = memo(ElyfnRunnerBlockInner);
