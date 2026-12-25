/**
 * @file PiAgentBlock.tsx
 * @description Atlas 画布上的 Pi Agent 摘要/抽象卡片（v111）：
 * - 画布职责定位为「多会话编排 + 状态摘要 + 停止条件设置」，不把厚重的完整对话流硬塞进小卡片；
 * - 点击右上角「会话页 ↗」即可跳转到 pi-runner 托管的独立单会话 Harness HTML 页面（`/pi/ui/:room/:nodeId`），
 *   查看该会话完整历史对话、思考链、工具日志、会话树并享有全部控制权（同源自动共享 sessionStorage 中的 PI_ADMIN_KEY）。
 */

import { emitCanvasEvent } from '../../../core/runtime/canvasHost';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Download,
  ExternalLink,
  FileCode2,
  KeyRound,
  Loader2,
  Play,
  Plug,
  Send,
  Settings2,
  Shield,
  Square,
  Wrench,
} from 'lucide-react';
import { subscribePiMux } from '../../../core/net/piMuxStream';
import { isSafeHttpUrl, isSafeRelativePath } from '../../../core/net/urlSafety';

import {
  KEY_SYNC_EVENT,
  SESSION_LLM_ENV_STORAGE,
  SESSION_LLM_KEY_STORAGE,
  buildAbstractPreview,
  encodeRoomForUrl,
  extractTextDelta,
  getCurrentRoomPath,
  normalizeBaseUrl,
  readSessionValue,
  resolveNormalizedOrigin,
  scopedSessionKey,
  truncateTailOutput,
  type PiAgentBlockProps,
  type PiHealthInfo,
} from './piAgentHelpers';
import { PiAgentConfigPanel } from './PiAgentConfigPanel';

export type { PiAgentBlockProps };

const SESSION_ADMIN_KEY_STORAGE = 'atlas-pi-admin-key';
const SESSION_CROSS_ORIGIN_CONFIRM_STORAGE = 'atlas-pi-cross-origin-confirmed';

function PiAgentBlockInner({
  nodeId,
  baseUrl = '',
  publicEnabled = false,
  allowedInputPorts = ['prompt'],
  provider = '',
  model = '',
  upstreamInput = '',
  lastStatus = '',
  lastOutput = '',
  lastUpdatedAt = '',
  onChangeBaseUrl,
  onRunResult,
}: PiAgentBlockProps) {
  const ports = useMemo(
    () => (Array.isArray(allowedInputPorts) && allowedInputPorts.length > 0 ? allowedInputPorts : ['prompt']),
    [allowedInputPorts]
  );

  const [mode, setMode] = useState<'public' | 'admin'>(publicEnabled ? 'public' : 'admin');
  const [baseDraft, setBaseDraft] = useState(baseUrl);
  const normalizedOrigin = useMemo(() => resolveNormalizedOrigin(normalizeBaseUrl(baseDraft)), [baseDraft]);
  const [adminKey, setAdminKey] = useState(() => {
    const origin = resolveNormalizedOrigin(normalizeBaseUrl(baseUrl));
    return origin ? readSessionValue(scopedSessionKey(SESSION_ADMIN_KEY_STORAGE, origin), '') : '';
  });
  const [llmApiKey, setLlmApiKey] = useState(() => {
    const origin = resolveNormalizedOrigin(normalizeBaseUrl(baseUrl));
    return origin ? readSessionValue(scopedSessionKey(SESSION_LLM_KEY_STORAGE, origin), '') : '';
  });
  const [llmApiKeyEnv, setLlmApiKeyEnv] = useState(() => {
    const origin = resolveNormalizedOrigin(normalizeBaseUrl(baseUrl));
    return origin
      ? readSessionValue(scopedSessionKey(SESSION_LLM_ENV_STORAGE, origin), 'DEEPSEEK_API_KEY')
      : 'DEEPSEEK_API_KEY';
  });
  const [showConfig, setShowConfig] = useState(false);

  // Stop conditions (canvas sets graph + stop conditions; full session lives in /pi/ui/...)
  const [maxTurns, setMaxTurns] = useState('');
  const [stopRegex, setStopRegex] = useState('');
  const [maxDurationSec, setMaxDurationSec] = useState('');
  const [autoApproveUi, setAutoApproveUi] = useState(true);

  const [inputs, setInputs] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const p of ports) init[p] = '';
    return init;
  });
  const [quickPrompt, setQuickPrompt] = useState('');

  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState(lastStatus || 'idle');
  const [fullOutput, setFullOutput] = useState(() => truncateTailOutput(lastOutput || ''));
  const [toolCount, setToolCount] = useState(0);
  const [modifiedFiles, setModifiedFiles] = useState<string[]>([]);
  const [stopNotice, setStopNotice] = useState('');
  const [errorText, setErrorText] = useState('');
  const [atlasMcpInjected, setAtlasMcpInjected] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [health, setHealth] = useState<PiHealthInfo | null>(null);
  const [installingPi, setInstallingPi] = useState(false);

  const esRef = useRef<EventSource | null>(null);
  const muxUnsubRef = useRef<(() => void) | null>(null);
  const outputRef = useRef(fullOutput);
  outputRef.current = fullOutput;
  const lastUpstreamRef = useRef(upstreamInput);
  // 父组件每次重渲染都会传入新的 onRunResult 闭包；放进 ref，避免
  // commitResult → applyPiEvent → ensureAdminStream → SSE 订阅 effect 随父渲染反复退订重订。
  const onRunResultRef = useRef(onRunResult);
  onRunResultRef.current = onRunResult;

  useEffect(() => {
    setBaseDraft(baseUrl);
  }, [baseUrl]);

  // 按 normalized origin 隔离读取密钥：切换 baseUrl origin 时立即重载对应域密钥，绝不跨不同 baseUrl 自动复发
  useEffect(() => {
    const syncForOrigin = () => {
      if (!normalizedOrigin) {
        setAdminKey('');
        setLlmApiKey('');
        setLlmApiKeyEnv('DEEPSEEK_API_KEY');
        return;
      }
      setAdminKey(readSessionValue(scopedSessionKey(SESSION_ADMIN_KEY_STORAGE, normalizedOrigin), ''));
      setLlmApiKey(readSessionValue(scopedSessionKey(SESSION_LLM_KEY_STORAGE, normalizedOrigin), ''));
      setLlmApiKeyEnv(
        readSessionValue(scopedSessionKey(SESSION_LLM_ENV_STORAGE, normalizedOrigin), 'DEEPSEEK_API_KEY')
      );
    };
    syncForOrigin();
    window.addEventListener(KEY_SYNC_EVENT, syncForOrigin);
    return () => window.removeEventListener(KEY_SYNC_EVENT, syncForOrigin);
  }, [normalizedOrigin]);

  useEffect(() => {
    return () => {
      esRef.current?.close();
      esRef.current = null;
      muxUnsubRef.current?.();
      muxUnsubRef.current = null;
    };
  }, []);

  const prefix = normalizeBaseUrl(baseDraft);
  const roomPath = getCurrentRoomPath();
  const encodedRoom = encodeRoomForUrl(roomPath);
  const encodedNode = encodeURIComponent(nodeId);
  const rawSessionTicketUrl = `${prefix}/pi/ui/${encodedRoom}/${encodedNode}`;
  const rawEditorBaseUrl = `${prefix}/pi/editor/${encodedRoom}/${encodedNode}`;
  const sessionTicketUrl = isSafeHttpUrl(rawSessionTicketUrl) ? rawSessionTicketUrl : '';
  const editorBaseUrl = isSafeHttpUrl(rawEditorBaseUrl) ? rawEditorBaseUrl : '';

  const probeHealth = useCallback(async () => {
    const healthUrl = `${prefix}/pi/health`;
    if (!isSafeHttpUrl(healthUrl)) return;
    try {
      const resp = await fetch(healthUrl);
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && typeof data === 'object') {
        setHealth({
          ok: Boolean(data.ok),
          noAuth: Boolean(data.no_auth),
          piInstalled: data.piInstalled !== false,
          piVersion: typeof data.piVersion === 'string' ? data.piVersion : null,
          piInstallHint: typeof data.piInstallHint === 'string' ? data.piInstallHint : '',
          elyfnInstallPath:
            typeof data.elyfnInstallPath === 'string' ? data.elyfnInstallPath : '/fn/setup/install-pi?async=1',
        });
      }
    } catch {
      // ignore offline probe
    }
  }, [prefix]);

  useEffect(() => {
    void probeHealth();
  }, [probeHealth]);

  const commitResult = useCallback(
    (status: string, output: string, error = '') => {
      const updatedAt = new Date().toTimeString().slice(0, 8);
      const safeOutput = truncateTailOutput(output);
      setStatusText(status);
      setErrorText(error);
      emitCanvasEvent('agent/status', { nodeId, status });
      onRunResultRef.current({ status, output: safeOutput, updatedAt, error });
    },
    [nodeId]
  );

  const handleInstallPiViaElyfn = useCallback(async () => {
    if (installingPi) return;
    setInstallingPi(true);
    setErrorText('');
    setStopNotice('正在调用 elyfn 安装宿主机 Pi Agent…');
    try {
      const rawInstallPath = health?.elyfnInstallPath;
      const targetPath = isSafeRelativePath(rawInstallPath) ? rawInstallPath : '/fn/setup/install-pi?async=1';
      const resp = await fetch(`${prefix}${targetPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ package: '@earendil-works/pi-coding-agent' }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setErrorText(`elyfn 安装返回 HTTP ${resp.status}，请检查 ${targetPath.split('?')[0]} 函数或宿主机手动安装`);
        setStopNotice('');
      } else {
        setStopNotice(data.jobId ? `已触发 elyfn 安装 (${data.jobId})` : '已触发 elyfn 安装任务');
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
      setStopNotice('');
    } finally {
      setInstallingPi(false);
    }
  }, [health?.elyfnInstallPath, installingPi, prefix]);

  const applyPiEvent = useCallback(
    (parsed: Record<string, unknown>) => {
      const delta = extractTextDelta(parsed);
      if (delta) {
        setFullOutput((prev) => {
          const next = truncateTailOutput(prev + delta);
          outputRef.current = next;
          return next;
        });
      }
      if (parsed.type === 'tool_execution_start') {
        setToolCount((c) => c + 1);
      } else if (parsed.type === 'workspace_files_changed' && Array.isArray(parsed.files)) {
        setModifiedFiles(parsed.files.map((x) => String(x)).filter(Boolean).slice(-6));
      } else if (parsed.type === 'stop_condition_triggered') {
        setStopNotice(`停止条件命中：${String(parsed.reason || '')}`);
      } else if (parsed.type === 'agent_settled') {
        setRunning(false);
        commitResult('idle', outputRef.current, '');
      }
    },
    [commitResult]
  );

  const effectiveNoAuth = Boolean(health?.noAuth);
  const crossOriginTargetOrigin = useMemo(() => resolveNormalizedOrigin(prefix), [prefix]);
  const isCrossOriginTarget = useMemo(() => {
    if (!crossOriginTargetOrigin) return false;
    const currentOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
    return Boolean(currentOrigin && crossOriginTargetOrigin !== currentOrigin);
  }, [crossOriginTargetOrigin]);
  const confirmCrossOriginSecretUse = useCallback(
    (hasSecret: boolean, actionLabel: string): boolean => {
      if (!hasSecret || !isCrossOriginTarget || !crossOriginTargetOrigin) return true;
      const confirmKey = scopedSessionKey(SESSION_CROSS_ORIGIN_CONFIRM_STORAGE, crossOriginTargetOrigin);
      if (readSessionValue(confirmKey, '') === '1') return true;
      if (typeof window.confirm !== 'function') return false;
      const ok = window.confirm(
        `Pi Agent「${actionLabel}」目标地址 ${crossOriginTargetOrigin} 与当前站点不同源。\n` +
          `继续将向该外部地址发送 PI_ADMIN_KEY 或 LLM API Key。\n确认信任该地址并继续吗？`
      );
      if (ok) {
        try {
          window.sessionStorage.setItem(confirmKey, '1');
        } catch {
          // sessionStorage 不可用时仅本次允许
        }
      }
      return ok;
    },
    [crossOriginTargetOrigin, isCrossOriginTarget]
  );

  const ensureAdminStream = useCallback(
    (key: string, allowCrossOrigin = false, allowNoAuth = effectiveNoAuth) => {
      if (muxUnsubRef.current) return;
      muxUnsubRef.current = subscribePiMux(
        prefix,
        key,
        roomPath,
        nodeId,
        (env) => {
          if (env.eventName === 'pi_event') {
            applyPiEvent(env.payload);
          } else if (env.eventName === 'session_exit') {
            setRunning(false);
            setStatusText('exited');
          }
        },
        { allowCrossOrigin, allowNoAuth }
      );
    },
    [applyPiEvent, effectiveNoAuth, nodeId, prefix, roomPath]
  );

  // 默认仅对同源（prefix === ''）自动订阅复用 SSE，避免跨 origin 自动外发密钥
  useEffect(() => {
    if (mode !== 'admin' || (!adminKey.trim() && !effectiveNoAuth) || prefix !== '') {
      muxUnsubRef.current?.();
      muxUnsubRef.current = null;
      return;
    }
    ensureAdminStream(adminKey.trim(), false, effectiveNoAuth);
    return () => {
      muxUnsubRef.current?.();
      muxUnsubRef.current = null;
    };
  }, [adminKey, effectiveNoAuth, ensureAdminStream, mode, prefix]);

  const handlePublicRun = useCallback(
    async (overrideInputs?: Record<string, string>) => {
      if (running) return;
      esRef.current?.close();
      esRef.current = null;
      setRunning(true);
      setErrorText('');
      setStopNotice('');
      setFullOutput('');
      setToolCount(0);
      setStatusText('running');

      const src = overrideInputs || inputs;
      const payloadInputs: Record<string, string> = {};
      for (const p of ports) {
        if (src[p] !== undefined) payloadInputs[p] = src[p];
      }

      try {
        const resp = await fetch(`${prefix}/pi/public/${encodedRoom}/${encodedNode}/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ inputs: payloadInputs }),
        });
        const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
        if (!resp.ok || !data.ok) {
          setRunning(false);
          commitResult('failed', '', String(data.error || `HTTP ${resp.status}`));
          return;
        }
        const safeStreamPath = isSafeRelativePath(data.streamUrl)
          ? data.streamUrl
          : `/pi/runs/${encodeURIComponent(String(data.runId || ''))}/stream`;
        const es = new EventSource(`${prefix}${safeStreamPath}`);
        esRef.current = es;
        es.addEventListener('pi_event', (ev) => {
          try {
            applyPiEvent(JSON.parse((ev as MessageEvent).data) as Record<string, unknown>);
          } catch {
            // ignore
          }
        });
        es.addEventListener('done', (ev) => {
          es.close();
          esRef.current = null;
          setRunning(false);
          try {
            const parsed = JSON.parse((ev as MessageEvent).data) as Record<string, unknown>;
            const finalOut = truncateTailOutput(String(parsed.outputText ?? outputRef.current ?? ''));
            setFullOutput(finalOut);
            commitResult(String(parsed.status ?? 'completed'), finalOut, String(parsed.error ?? ''));
          } catch {
            commitResult('completed', outputRef.current, '');
          }
        });
        es.onerror = () => {
          es.close();
          esRef.current = null;
          setRunning(false);
          commitResult('disconnected', outputRef.current, 'SSE 连接中断');
        };
      } catch (err) {
        setRunning(false);
        commitResult('failed', '', err instanceof Error ? err.message : String(err));
      }
    },
    [applyPiEvent, commitResult, encodedNode, encodedRoom, inputs, ports, prefix, running]
  );

  const handleAdminRun = useCallback(
    async (overridePrompt?: string) => {
      const msg = (overridePrompt ?? quickPrompt).trim();
      if (!msg) return;
      const key = adminKey.trim();
      if (!key && !effectiveNoAuth) {
        setErrorText('请先点击右上角设置填写 PI_ADMIN_KEY');
        setShowConfig(true);
        return;
      }
      if (!confirmCrossOriginSecretUse(Boolean(key || llmApiKey.trim()), '运行')) {
        setErrorText('已取消：非同源 Pi Agent 地址需要确认后才能发送密钥');
        return;
      }
      setRunning(true);
      setErrorText('');
      setStopNotice('');
      setFullOutput('');
      setToolCount(0);
      setStatusText('running');

      ensureAdminStream(key, true, effectiveNoAuth);

      const stopCondition: Record<string, unknown> = { autoApproveUi };
      if (Number(maxTurns) > 0) stopCondition.maxTurns = Number(maxTurns);
      if (stopRegex.trim()) stopCondition.stopRegex = stopRegex.trim();
      if (Number(maxDurationSec) > 0) stopCondition.maxDurationMs = Number(maxDurationSec) * 1000;

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (key) headers['X-Pi-Admin-Key'] = key;
        const resp = await fetch(`${prefix}/pi/admin/${encodedRoom}/${encodedNode}/prompt`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            message: msg,
            provider,
            model,
            stopCondition,
            llmApiKey: llmApiKey.trim() || undefined,
            llmApiKeyEnv: llmApiKey.trim() ? llmApiKeyEnv : undefined,
          }),
        });
        const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
        if (!resp.ok || !data.ok) {
          setRunning(false);
          commitResult('failed', outputRef.current, String(data.error || `HTTP ${resp.status}`));
          return;
        }
        if (typeof data.atlasMcpInjected === 'boolean') setAtlasMcpInjected(data.atlasMcpInjected);
        if (!overridePrompt) setQuickPrompt('');
        if (data.status === 'idle') {
          setRunning(false);
          commitResult('idle', outputRef.current, '');
        }
      } catch (err) {
        setRunning(false);
        commitResult('failed', outputRef.current, err instanceof Error ? err.message : String(err));
      }
    },
    [
      adminKey,
      autoApproveUi,
      commitResult,
      confirmCrossOriginSecretUse,
      effectiveNoAuth,
      encodedNode,
      encodedRoom,
      ensureAdminStream,
      llmApiKey,
      llmApiKeyEnv,
      maxDurationSec,
      maxTurns,
      model,
      prefix,
      provider,
      quickPrompt,
      stopRegex,
    ]
  );

  const handleToggleMcp = useCallback(async () => {
    const key = adminKey.trim();
    if (!key && !effectiveNoAuth) {
      setErrorText('请先填写 PI_ADMIN_KEY');
      setShowConfig(true);
      return;
    }
    if (!confirmCrossOriginSecretUse(Boolean(key), '切换 Atlas MCP')) {
      setErrorText('已取消：非同源 Pi Agent 地址需要确认后才能发送密钥');
      return;
    }
    if (mcpBusy) return;
    setMcpBusy(true);
    try {
      const nextEnable = !atlasMcpInjected;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (key) headers['X-Pi-Admin-Key'] = key;
      const resp = await fetch(`${prefix}/pi/admin/${encodedRoom}/${encodedNode}/mcp`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ enable: nextEnable, restart: true }),
      });
      const data = await resp.json().catch(() => ({ ok: false }));
      if (resp.ok && data.ok) {
        setAtlasMcpInjected(Boolean(data.atlasMcpInjected));
        muxUnsubRef.current?.();
        muxUnsubRef.current = null;
        ensureAdminStream(key, true, effectiveNoAuth);
      } else {
        setErrorText(String(data.error || `HTTP ${resp.status}`));
      }
    } finally {
      setMcpBusy(false);
    }
  }, [adminKey, atlasMcpInjected, confirmCrossOriginSecretUse, effectiveNoAuth, encodedNode, encodedRoom, ensureAdminStream, mcpBusy, prefix]);

  const handleAbort = useCallback(async () => {
    const key = adminKey.trim();
    if (!key && !effectiveNoAuth) return;
    if (!confirmCrossOriginSecretUse(Boolean(key), '中止会话')) return;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (key) headers['X-Pi-Admin-Key'] = key;
    await fetch(`${prefix}/pi/admin/${encodedRoom}/${encodedNode}/abort`, {
      method: 'POST',
      headers,
      body: '{}',
    }).catch(() => {});
    setRunning(false);
    commitResult('aborted', outputRef.current, '');
  }, [adminKey, commitResult, confirmCrossOriginSecretUse, effectiveNoAuth, encodedNode, encodedRoom, prefix]);

  const stopSummary = useMemo(() => {
    const parts: string[] = [];
    if (Number(maxTurns) > 0) parts.push(`轮数≤${maxTurns}`);
    if (Number(maxDurationSec) > 0) parts.push(`${maxDurationSec}s`);
    if (stopRegex.trim()) parts.push(`/${stopRegex.trim()}/`);
    parts.push(autoApproveUi ? '无人值守' : '人工审批');
    return parts.join(' · ');
  }, [autoApproveUi, maxDurationSec, maxTurns, stopRegex]);

  const abstractPreview = useMemo(() => buildAbstractPreview(fullOutput), [fullOutput]);

  return (
    <div
      className="nodrag nopan flex w-full flex-col gap-2 text-xs text-slate-800 dark:text-slate-100"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* 顶栏：模式切换 + 状态 + 打开独立单会话页面 */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-0.5">
          <button
            type="button"
            onClick={() => setMode('public')}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
              mode === 'public'
                ? 'bg-slate-900 dark:bg-blue-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <Shield className="h-3 w-3" />
            访客
          </button>
          <button
            type="button"
            onClick={() => setMode('admin')}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
              mode === 'admin'
                ? 'bg-slate-900 dark:bg-blue-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <KeyRound className="h-3 w-3" />
            管理员
          </button>
        </div>

        <div className="flex items-center gap-1">
          {mode === 'admin' && (
            <button
              type="button"
              disabled={mcpBusy}
              onClick={() => void handleToggleMcp()}
              title="手动向此会话注入/移除 Atlas MCP"
              className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                atlasMcpInjected
                  ? 'border-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Plug className="h-2.5 w-2.5" />
              {atlasMcpInjected ? 'MCP' : '+MCP'}
            </button>
          )}
          {sessionTicketUrl ? (
            <a
              href={sessionTicketUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="打开 pi-runner 独立单会话 Harness 页面（查看全部对话并享有完整控制）"
              className="inline-flex items-center gap-0.5 rounded border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60"
            >
              会话页
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          ) : (
            <span
              aria-disabled="true"
              title="无效或不安全的 pi-runner 地址，已禁用链接"
              className="inline-flex cursor-not-allowed items-center gap-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400"
            >
              会话页
              <ExternalLink className="h-2.5 w-2.5" />
            </span>
          )}
          {editorBaseUrl ? (
            <a
              href={`${editorBaseUrl}?tab=diff`}
              target="_blank"
              rel="noopener noreferrer"
              title="新标签打开独立文件编辑器与 Git Diff 站点"
              className="inline-flex items-center gap-0.5 rounded border border-violet-300 dark:border-violet-700 bg-violet-50 dark:bg-violet-950/60 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700 dark:text-violet-300 hover:bg-violet-100 dark:hover:bg-violet-900/60"
            >
              <FileCode2 className="h-2.5 w-2.5" />
              Diff
            </a>
          ) : (
            <span
              aria-disabled="true"
              title="无效或不安全的编辑器地址，已禁用链接"
              className="inline-flex cursor-not-allowed items-center gap-0.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400"
            >
              <FileCode2 className="h-2.5 w-2.5" />
              Diff
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowConfig((v) => !v)}
            title="设置 API Key 与停止条件"
            className="rounded border border-slate-200 dark:border-slate-700 p-1 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Settings2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* 宿主机未装 Pi 提示 */}
      {health && !health.piInstalled && (
        <div className="flex items-center justify-between gap-1.5 rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 px-2 py-1 text-[10px] text-amber-900 dark:text-amber-200">
          <span className="inline-flex items-center gap-1 truncate">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            宿主机未装 Pi Agent
          </span>
          <button
            type="button"
            disabled={installingPi}
            onClick={() => void handleInstallPiViaElyfn()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-amber-700"
          >
            {installingPi ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            elyfn 安装
          </button>
        </div>
      )}

      {/* 上游画布连线摘要条 */}
      {upstreamInput.trim() && (
        <div className="flex items-center justify-between gap-1 rounded border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 px-2 py-1 text-[10px] text-blue-800 dark:text-blue-200">
          <span className="truncate">上游: {upstreamInput.slice(0, 48)}</span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => {
                if (mode === 'admin') setQuickPrompt(upstreamInput);
                else setInputs((prev) => ({ ...prev, [ports[0]]: upstreamInput }));
              }}
              className="rounded bg-blue-600 px-1.5 py-0.5 text-white hover:bg-blue-700"
            >
              填入
            </button>
          </div>
        </div>
      )}

      {/* 折叠配置：API Key（sessionStorage 共享）与停止条件 */}
      {showConfig && (
        <PiAgentConfigPanel
          mode={mode}
          baseDraft={baseDraft}
          normalizedOrigin={normalizedOrigin}
          sessionAdminKeyStorage={SESSION_ADMIN_KEY_STORAGE}
          adminKey={adminKey}
          llmApiKeyEnv={llmApiKeyEnv}
          llmApiKey={llmApiKey}
          maxTurns={maxTurns}
          maxDurationSec={maxDurationSec}
          stopRegex={stopRegex}
          autoApproveUi={autoApproveUi}
          onChangeBaseDraft={setBaseDraft}
          onCommitBaseUrl={onChangeBaseUrl}
          onChangeAdminKey={setAdminKey}
          onChangeLlmApiKeyEnv={setLlmApiKeyEnv}
          onChangeLlmApiKey={setLlmApiKey}
          onChangeMaxTurns={setMaxTurns}
          onChangeMaxDurationSec={setMaxDurationSec}
          onChangeStopRegex={setStopRegex}
          onChangeAutoApproveUi={setAutoApproveUi}
        />
      )}

      {/* 极简触发区 */}
      {mode === 'public' ? (
        <div className="space-y-2">
          {ports.map((p) => (
            <input
              key={p}
              type="text"
              value={inputs[p] ?? ''}
              onChange={(e) => setInputs((prev) => ({ ...prev, [p]: e.target.value }))}
              placeholder={`${p}…`}
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs outline-none focus:border-blue-500"
            />
          ))}
          <button
            type="button"
            disabled={running}
            onClick={() => void handlePublicRun()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 dark:bg-blue-600 px-5 py-3.5 text-base font-bold text-white shadow-md transition hover:bg-slate-700 dark:hover:bg-blue-500 active:scale-[0.99] disabled:opacity-50"
          >
            {running ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="h-5 w-5" />}
            {running ? '运行中…' : '启动 Pi Agent'}
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <input
            type="text"
            value={quickPrompt}
            onChange={(e) => setQuickPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleAdminRun();
              }
            }}
            placeholder="快速下发任务（回车启动）…"
            className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs outline-none focus:border-blue-500"
          />
          {running ? (
            <button
              type="button"
              onClick={() => void handleAbort()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-rose-600 px-5 py-3.5 text-base font-bold text-white shadow-md transition hover:bg-rose-700 active:scale-[0.99]"
              title="中断"
            >
              <Square className="h-5 w-5" />
              中断 Pi Agent
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleAdminRun()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 dark:bg-blue-600 px-5 py-3.5 text-base font-bold text-white shadow-md transition hover:bg-slate-700 dark:hover:bg-blue-500 active:scale-[0.99]"
              title="启动任务"
            >
              <Send className="h-5 w-5" />
              启动 Pi Agent
            </button>
          )}
        </div>
      )}

      {/* 状态摘要条（状态 + 停止条件 + 工具计数） */}
      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500 dark:text-slate-400">
        <span className="font-mono">
          {statusText}
          {lastUpdatedAt ? ` · ${lastUpdatedAt}` : ''}
        </span>
        <div className="flex items-center gap-1.5">
          {toolCount > 0 && (
            <span className="inline-flex items-center gap-0.5 font-mono">
              <Wrench className="h-2.5 w-2.5" />
              {toolCount}
            </span>
          )}
          {mode === 'admin' && <span className="truncate max-w-[150px]">{stopSummary}</span>}
        </div>
      </div>

      {stopNotice && (
        <div className="rounded bg-blue-50 dark:bg-blue-950/50 px-2 py-1 text-[10px] text-blue-700 dark:text-blue-300">
          {stopNotice}
        </div>
      )}
      {errorText && (
        <div className="rounded border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-2 py-1 text-[10px] text-rose-700 dark:text-rose-300">
          {errorText}
        </div>
      )}

      {/* 文件修改提示条（仅提示 + 新标签直达独立编辑器 / Diff） */}
      {modifiedFiles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 rounded border border-violet-200 dark:border-violet-800 bg-violet-50/80 dark:bg-violet-950/40 px-2 py-1 text-[10px] text-violet-800 dark:text-violet-200">
          <FileCode2 className="h-3 w-3 shrink-0" />
          <span>已改 {modifiedFiles.length} 文件:</span>
          {modifiedFiles.slice(-3).map((f) =>
            editorBaseUrl ? (
              <a
                key={f}
                href={`${editorBaseUrl}?file=${encodeURIComponent(f)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-violet-600 dark:hover:text-violet-100 font-mono"
              >
                {f.split('/').pop()}
              </a>
            ) : (
              <span key={f} className="font-mono text-slate-400">
                {f.split('/').pop()}
              </span>
            )
          )}
          {editorBaseUrl && (
            <a
              href={`${editorBaseUrl}?tab=diff`}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto font-semibold underline"
            >
              查看 Diff ↗
            </a>
          )}
        </div>
      )}

      {/* 精简摘要预览（完整对话与全部控制请点右上角「会话页 ↗」） */}
      <div className="min-h-[44px] max-h-24 overflow-hidden rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-950/80 px-2 py-1.5 font-mono text-[11px] leading-snug text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words">
        {abstractPreview || (
          <span className="inline-flex items-center gap-1 text-slate-400">
            <Bot className="h-3 w-3" />
            摘要视图 · 点击「会话页 ↗」进入完整控制
          </span>
        )}
      </div>
    </div>
  );
}

export const PiAgentBlock = memo(PiAgentBlockInner);
