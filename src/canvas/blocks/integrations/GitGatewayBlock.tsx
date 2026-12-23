/**
 * @file GitGatewayBlock.tsx
 * @description git-gateway 仓库看板控件：
 * - 自动从 `GET <baseUrl>/repos` 拉取白名单仓库与别名目录；
 * - 支持定时自动刷新仓库目录、Open PR 与 TODO（离屏与后台页签自动休眠）；
 * - 支持一键切换仓库，实时浏览 Open PR 列表、按 PR 查询 CI 状态与失败日志，以及查看仓库 TODO；
 * - 将仓库摘要同步写回节点 vars，可供下游连线节点消费。
 */

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Clock, ExternalLink, FileText, GitPullRequest, Loader2, RefreshCw } from 'lucide-react';
import { isSafeHttpUrl } from '../../../core/net/urlSafety';
import { defaultGitProxyBaseUrl } from '../../../core/runtime/runtimeConfig';

export interface GitGatewayRepoItem {
  id: string;
  owner: string;
  repo: string;
  path: string;
  aliases?: string[];
}

interface GitPrItem {
  number: number;
  title: string;
  state: string;
  head_branch?: string;
  base_branch?: string;
  html_url?: string;
}

export interface GitGatewayBlockProps {
  baseUrl?: string;
  selectedRepo?: string;
  activeTab?: 'prs' | 'todo';
  autoRefreshSec?: number;
  mediaActive?: boolean;
  onChangeBaseUrl: (next: string) => void;
  onChangeSelectedRepo: (next: string) => void;
  onChangeActiveTab: (next: 'prs' | 'todo') => void;
  onChangeAutoRefreshSec?: (nextSec: number) => void;
  onSyncState: (patch: {
    gitRepo?: string;
    gitOpenPrCount?: number;
    gitTodoPreview?: string;
    gitUpdatedAt?: string;
    gitCiStatus?: string;
    gitCiFailureLog?: string;
  }) => void;
}

const REFRESH_OPTIONS = [
  { label: '关', value: 0 },
  { label: '15s', value: 15 },
  { label: '30s', value: 30 },
  { label: '60s', value: 60 },
  { label: '5m', value: 300 },
];

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function isGitGatewayConfigured(raw: string): boolean {
  return normalizeBaseUrl(raw).length > 0;
}

export function buildRepoUrl(prefix: string, repoFullName: string, suffix: string): string {
  const normPrefix = normalizeBaseUrl(prefix);
  const cleanedRepo = repoFullName.trim().replace(/^\/+|\/+$/g, '');
  const cleanedSuffix = suffix.trim().replace(/^\/+/, '');

  let repoPart = cleanedRepo;
  const slashIdx = cleanedRepo.indexOf('/');
  if (normPrefix && slashIdx > 0) {
    const owner = cleanedRepo.slice(0, slashIdx);
    const rest = cleanedRepo.slice(slashIdx + 1);
    let prefixPath = normPrefix;
    if (/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(normPrefix)) {
      try {
        prefixPath = new URL(normPrefix).pathname.replace(/\/+$/, '');
      } catch {
        prefixPath = '';
      }
    }
    const lastSegment = prefixPath.split('/').filter(Boolean).pop() ?? '';
    if (lastSegment && lastSegment.toLowerCase() === owner.toLowerCase()) {
      repoPart = rest;
    }
  }

  const baseWithRepo = repoPart ? `${normPrefix}/${repoPart}` : normPrefix;
  return cleanedSuffix ? `${baseWithRepo}/${cleanedSuffix}` : baseWithRepo;
}

function normalizeRefreshSec(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(5, Math.min(3600, Math.floor(n)));
}

function GitGatewayBlockInner({
  baseUrl = '',
  selectedRepo = '',
  activeTab = 'prs',
  autoRefreshSec = 0,
  mediaActive = true,
  onChangeBaseUrl,
  onChangeSelectedRepo,
  onChangeActiveTab,
  onChangeAutoRefreshSec,
  onSyncState,
}: GitGatewayBlockProps) {
  const resolvedBaseUrl = baseUrl || defaultGitProxyBaseUrl();
  const [baseDraft, setBaseDraft] = useState(resolvedBaseUrl);
  const [repoDraft, setRepoDraft] = useState(selectedRepo);
  const [tab, setTab] = useState<'prs' | 'todo'>(activeTab === 'todo' ? 'todo' : 'prs');
  const [refreshSec, setRefreshSec] = useState(() => normalizeRefreshSec(autoRefreshSec));
  const [showBaseInput, setShowBaseInput] = useState(false);
  const [pageVisible, setPageVisible] = useState(
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );

  const [repos, setRepos] = useState<GitGatewayRepoItem[]>([]);
  const [prs, setPrs] = useState<GitPrItem[]>([]);
  const [todoText, setTodoText] = useState('');
  const [ciSummary, setCiSummary] = useState<Record<number, string>>({});
  const [ciLogs, setCiLogs] = useState<string>('');

  const [loadingRepos, setLoadingRepos] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const mountedRef = useRef(true);
  const reposAbortRef = useRef<AbortController | null>(null);
  const reposSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const detailSeqRef = useRef(0);
  const ciAbortRef = useRef<AbortController | null>(null);
  const ciSeqRef = useRef(0);
  const repoDraftRef = useRef(repoDraft);
  repoDraftRef.current = repoDraft;
  const onChangeSelectedRepoRef = useRef(onChangeSelectedRepo);
  onChangeSelectedRepoRef.current = onChangeSelectedRepo;
  const onSyncStateRef = useRef(onSyncState);
  onSyncStateRef.current = onSyncState;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reposAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      ciAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVis = () => setPageVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  useEffect(() => {
    setBaseDraft(resolvedBaseUrl);
  }, [resolvedBaseUrl]);

  useEffect(() => {
    setRepoDraft(selectedRepo);
  }, [selectedRepo]);

  useEffect(() => {
    setTab(activeTab === 'todo' ? 'todo' : 'prs');
  }, [activeTab]);

  useEffect(() => {
    setRefreshSec(normalizeRefreshSec(autoRefreshSec));
  }, [autoRefreshSec]);

  const fetchRepoDetail = useCallback(
    async (targetRepo: string) => {
      const cleaned = targetRepo.trim().replace(/^\/+|\/+$/g, '');
      if (!cleaned) return;
      detailAbortRef.current?.abort();
      const ctrl = new AbortController();
      detailAbortRef.current = ctrl;
      const seq = ++detailSeqRef.current;
      setLoadingDetail(true);
      setErrorMsg('');
      setCiLogs('');
      const prefix = normalizeBaseUrl(baseDraft);
      if (!prefix) {
        setLoadingDetail(false);
        return;
      }
      try {
        const [prsRes, todoRes] = await Promise.all([
          fetch(buildRepoUrl(prefix, cleaned, 'prs?state=open&limit=20'), {
            headers: { Accept: 'application/json' },
            signal: ctrl.signal,
          }),
          fetch(buildRepoUrl(prefix, cleaned, 'todo?format=json'), {
            headers: { Accept: 'application/json' },
            signal: ctrl.signal,
          }),
        ]);

        let nextPrs: GitPrItem[] = [];
        let nextTodo = '';
        if (prsRes.ok) {
          const prData = (await prsRes.json().catch(() => ({}))) as Record<string, unknown>;
          if (Array.isArray(prData.prs)) {
            nextPrs = prData.prs as GitPrItem[];
          }
        }
        if (todoRes.ok) {
          const tdData = (await todoRes.json().catch(() => ({}))) as Record<string, unknown>;
          nextTodo = String(tdData.content ?? tdData.todo ?? '');
        }
        if (!mountedRef.current || seq !== detailSeqRef.current) return;
        setPrs(nextPrs);
        setTodoText(nextTodo);
        if (!prsRes.ok && !todoRes.ok) {
          setErrorMsg(`加载仓库失败（PR:${prsRes.status} / TODO:${todoRes.status}）`);
        }
        onSyncStateRef.current({
          gitRepo: cleaned,
          gitOpenPrCount: nextPrs.length,
          gitTodoPreview: nextTodo.slice(0, 240),
          gitUpdatedAt: new Date().toLocaleTimeString(),
        });
      } catch (err) {
        if (!mountedRef.current || seq !== detailSeqRef.current) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setErrorMsg(`请求异常：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (mountedRef.current && seq === detailSeqRef.current) setLoadingDetail(false);
      }
    },
    [baseDraft]
  );

  const fetchRepos = useCallback(async () => {
    const prefix = normalizeBaseUrl(baseDraft);
    if (!prefix) {
      reposAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      setLoadingRepos(false);
      setLoadingDetail(false);
      setRepos([]);
      setPrs([]);
      setTodoText('');
      setErrorMsg('');
      return;
    }
    reposAbortRef.current?.abort();
    const ctrl = new AbortController();
    reposAbortRef.current = ctrl;
    const seq = ++reposSeqRef.current;
    setLoadingRepos(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${prefix}/repos`, {
        headers: { Accept: 'application/json' },
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!mountedRef.current || seq !== reposSeqRef.current) return;
      if (!res.ok) {
        setErrorMsg(`拉取仓库目录失败：HTTP ${res.status}`);
        return;
      }
      const list = Array.isArray(data.repos) ? (data.repos as GitGatewayRepoItem[]) : [];
      setRepos(list);
      const current = repoDraftRef.current.trim();
      if (!current && list.length > 0) {
        const firstPath = list[0].path || list[0].id;
        setRepoDraft(firstPath);
        onChangeSelectedRepoRef.current(firstPath);
        void fetchRepoDetail(firstPath);
      } else if (current) {
        void fetchRepoDetail(current);
      }
    } catch (err) {
      if (!mountedRef.current || seq !== reposSeqRef.current) return;
      if (err instanceof Error && err.name === 'AbortError') return;
      setErrorMsg(`目录拉取异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (mountedRef.current && seq === reposSeqRef.current) setLoadingRepos(false);
    }
  }, [baseDraft, fetchRepoDetail]);

  useEffect(() => {
    if (!mediaActive) return;
    void fetchRepos();
  }, [mediaActive, fetchRepos]);

  // 定时自动刷新仓库目录、PR 与 TODO（离屏、后台页签或未配置基址时自动休眠）
  useEffect(() => {
    if (!mediaActive || !pageVisible || refreshSec <= 0 || !isGitGatewayConfigured(baseDraft)) return;
    const timer = setInterval(() => {
      void fetchRepos();
    }, refreshSec * 1000);
    return () => clearInterval(timer);
  }, [mediaActive, pageVisible, refreshSec, fetchRepos]);

  const inspectPrCi = useCallback(
    async (prNumber: number) => {
      const cleaned = repoDraft.trim().replace(/^\/+|\/+$/g, '');
      if (!cleaned) return;
      ciAbortRef.current?.abort();
      const ctrl = new AbortController();
      ciAbortRef.current = ctrl;
      const seq = ++ciSeqRef.current;
      const prefix = normalizeBaseUrl(baseDraft);
      if (!prefix) return;
      setCiSummary((prev) => ({ ...prev, [prNumber]: '查询中…' }));
      try {
        const res = await fetch(buildRepoUrl(prefix, cleaned, `prs/${prNumber}/ci`), {
          headers: { Accept: 'application/json' },
          signal: ctrl.signal,
        });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        if (!mountedRef.current || seq !== ciSeqRef.current) return;
        const status = String(data.status ?? (res.ok ? 'unknown' : `HTTP ${res.status}`));
        setCiSummary((prev) => ({ ...prev, [prNumber]: status }));
        if (status === 'failed') {
          const logRes = await fetch(buildRepoUrl(prefix, cleaned, `prs/${prNumber}/logs?tail=60`), {
            signal: ctrl.signal,
          });
          const text = await logRes.text();
          if (mountedRef.current && seq === ciSeqRef.current) {
            const clipped = text.slice(0, 3000);
            setCiLogs(clipped);
            onSyncStateRef.current({
              gitRepo: cleaned,
              gitCiStatus: `PR #${prNumber} failed`,
              gitCiFailureLog: clipped.slice(0, 2000),
              gitUpdatedAt: new Date().toLocaleTimeString(),
            });
          }
        } else {
          onSyncStateRef.current({
            gitRepo: cleaned,
            gitCiStatus: `PR #${prNumber} ${status}`,
            gitUpdatedAt: new Date().toLocaleTimeString(),
          });
        }
      } catch (err) {
        if (!mountedRef.current || seq !== ciSeqRef.current) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setCiSummary((prev) => ({
          ...prev,
          [prNumber]: err instanceof Error ? err.message : 'err',
        }));
      }
    },
    [baseDraft, repoDraft]
  );

  return (
    <div
      className="nodrag nopan nowheel flex w-full flex-col gap-2 rounded-md border border-emerald-200 dark:border-emerald-500/40 bg-emerald-50/40 dark:bg-emerald-950/35 p-2 text-xs text-slate-800 dark:text-slate-100"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* 仓库选择 + 定时刷新 + 立即刷新 */}
      <div className="flex items-center gap-1">
        <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
        <div role="group" aria-label="选择仓库" className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          {repos.length === 0 ? (
            <span className="text-[10px] text-slate-500 dark:text-slate-400">未获取到仓库，可手动输入</span>
          ) : (
            repos.map((r) => {
              const val = r.path || r.id;
              const active = repoDraft === val;
              return (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setRepoDraft(val);
                    onChangeSelectedRepo(val);
                    void fetchRepoDetail(val);
                  }}
                  className={`max-w-full truncate rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                    active
                      ? 'border-emerald-500 bg-emerald-600 text-white'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
                  }`}
                >
                  {r.id}
                </button>
              );
            })
          )}
        </div>
        <div
          role="group"
          aria-label="自动刷新间隔"
          title="定时自动刷新看板间隔（离屏/后台自动暂停）"
          className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-300 bg-slate-100 p-0.5 text-[10px] dark:border-slate-700 dark:bg-slate-900"
        >
          <Clock className="mx-0.5 h-3 w-3 shrink-0 text-slate-500" />
          {REFRESH_OPTIONS.map((opt) => {
            const active = refreshSec === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  const next = normalizeRefreshSec(opt.value);
                  setRefreshSec(next);
                  onChangeAutoRefreshSec?.(next);
                }}
                className={`rounded px-1 py-0.5 transition-colors ${
                  active
                    ? 'bg-white font-semibold text-emerald-700 shadow-sm dark:bg-slate-800 dark:text-emerald-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          title="立即刷新仓库目录与看板"
          disabled={loadingRepos || loadingDetail}
          onClick={() => void fetchRepos()}
          className="inline-flex items-center justify-center rounded-md border border-slate-300 bg-white p-2.5 text-slate-700 shadow-xs hover:bg-slate-100 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 ${loadingRepos || loadingDetail ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          title="自定义 git-gateway 基址"
          onClick={() => setShowBaseInput((v) => !v)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-100"
        >
          基址
        </button>
      </div>

      {showBaseInput && (
        <div className="flex gap-1">
          <input
            type="text"
            value={baseDraft}
            placeholder="留空走当前同源，或填 /<owner> 或 https://git.example.com"
            onChange={(e) => setBaseDraft(e.target.value)}
            onBlur={() => onChangeBaseUrl(baseDraft.trim())}
            className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-emerald-500"
          />
          <input
            type="text"
            value={repoDraft}
            placeholder="owner/repo"
            onChange={(e) => setRepoDraft(e.target.value)}
            onBlur={() => {
              const v = repoDraft.trim();
              onChangeSelectedRepo(v);
              if (v) void fetchRepoDetail(v);
            }}
            className="w-32 rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] outline-none focus:border-emerald-500"
          />
        </div>
      )}

      {/* Tab 切换 */}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setTab('prs');
            onChangeActiveTab('prs');
          }}
          className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3.5 py-2.5 text-sm font-semibold shadow-xs transition ${
            tab === 'prs' ? 'bg-emerald-700 text-white hover:bg-emerald-800' : 'bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          <GitPullRequest className="h-4 w-4" />
          <span>PR / CI ({prs.length})</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('todo');
            onChangeActiveTab('todo');
          }}
          className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3.5 py-2.5 text-sm font-semibold shadow-xs transition ${
            tab === 'todo' ? 'bg-emerald-700 text-white hover:bg-emerald-800' : 'bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          <FileText className="h-4 w-4" />
          <span>TODO</span>
        </button>
      </div>

      {errorMsg && (
        <div className="rounded bg-rose-50 px-2 py-1 text-[11px] text-rose-700">{errorMsg}</div>
      )}

      {loadingDetail ? (
        <div className="flex items-center justify-center gap-1 py-4 text-[11px] text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>加载中…</span>
        </div>
      ) : tab === 'prs' ? (
        <div className="flex max-h-44 flex-col gap-1.5 overflow-auto">
          {prs.length === 0 ? (
            <div className="rounded bg-white px-2 py-3 text-center text-[11px] text-slate-400">
              当前无 Open PR
            </div>
          ) : (
            prs.map((pr) => (
              <div
                key={pr.number}
                className="flex flex-col gap-1 rounded border border-slate-200 bg-white p-1.5"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-medium text-slate-800">
                    #{pr.number} {pr.title}
                  </span>
                  {pr.html_url && isSafeHttpUrl(pr.html_url) && (
                    <a
                      href={pr.html_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 text-emerald-700 hover:underline"
                    >
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
                <div className="flex items-center justify-between text-[10px] text-slate-500">
                  <span className="truncate font-mono">
                    {pr.head_branch || ''} → {pr.base_branch || ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => void inspectPrCi(pr.number)}
                    className="shrink-0 rounded-md bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200"
                  >
                    {ciSummary[pr.number] ? `CI: ${ciSummary[pr.number]}` : '查 CI'}
                  </button>
                </div>
              </div>
            ))
          )}
          {ciLogs && (
            <pre className="max-h-28 overflow-auto rounded border border-slate-700/60 bg-slate-900 dark:bg-slate-950 p-1.5 font-mono text-[10px] text-amber-200">
              {ciLogs}
            </pre>
          )}
        </div>
      ) : (
        <pre className="max-h-44 overflow-auto whitespace-pre-wrap rounded border border-slate-200 bg-white p-2 font-mono text-[11px] leading-relaxed text-slate-700">
          {todoText.trim() || '（暂无 TODO 内容）'}
        </pre>
      )}
    </div>
  );
}

export const GitGatewayBlock = memo(GitGatewayBlockInner);
