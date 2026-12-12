/**
 * @file useCanvasUiState.ts
 * @description 画布 UI 面板、弹窗、脚本信任锁与日志状态容器（从 App.tsx 抽离，降低组合根单文件认知负荷）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScriptConsoleEntry } from '../../core/types';
import type { TrustModalState } from './canvasCtx';

export function useCanvasUiState() {
  const [showChunkGrid, setShowChunkGrid] = useState(true);
  const [saveKeyInput, setSaveKeyInput] = useState('');
  const [saveKeyError, setSaveKeyError] = useState<string | null>(null);
  const [rollbackError, setRollbackError] = useState<string | null>(null);
  const [isSavingBase, setIsSavingBase] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [roomModalOpen, setRoomModalOpen] = useState(false);

  const [untrustedScriptKeys, setUntrustedScriptKeys] = useState<Set<string>>(() => new Set());
  const untrustedScriptKeysRef = useRef<Set<string>>(untrustedScriptKeys);
  untrustedScriptKeysRef.current = untrustedScriptKeys;

  const [trustModalState, setTrustModalState] = useState<TrustModalState>({
    open: false,
    sourceLabel: '',
    entries: [],
  });

  const [statusLog, setStatusLog] = useState<string>('');
  const [scriptLogsByNode, setScriptLogsByNode] = useState<Record<string, ScriptConsoleEntry[]>>({});

  const appendNodeLogs = useCallback(
    (nodeId: string, triggerLabel: string, entries: Array<{ level: 'log' | 'error' | 'info'; message: string }>) => {
      if (entries.length === 0) return;
      const now = new Date();
      const ts = now.toTimeString().slice(0, 8);
      const stamped: ScriptConsoleEntry[] = entries.map((e, idx) => ({
        id: `${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        ts,
        level: e.level,
        trigger: triggerLabel,
        message: e.message,
      }));
      setScriptLogsByNode((prev) => {
        const cur = prev[nodeId] ?? [];
        const merged = [...cur, ...stamped].slice(-50);
        return { ...prev, [nodeId]: merged };
      });
    },
    []
  );

  const handleClearScriptLogs = useCallback((nodeId: string) => {
    setScriptLogsByNode((prev) => {
      if (!prev[nodeId]) return prev;
      const next = { ...prev };
      delete next[nodeId];
      return next;
    });
  }, []);

  useEffect(() => {
    if (!statusLog) return;
    const t = window.setTimeout(() => setStatusLog(''), 3500);
    return () => window.clearTimeout(t);
  }, [statusLog]);

  return {
    showChunkGrid,
    setShowChunkGrid,
    saveKeyInput,
    setSaveKeyInput,
    saveKeyError,
    setSaveKeyError,
    rollbackError,
    setRollbackError,
    isSavingBase,
    setIsSavingBase,
    searchOpen,
    setSearchOpen,
    roomModalOpen,
    setRoomModalOpen,
    untrustedScriptKeys,
    setUntrustedScriptKeys,
    untrustedScriptKeysRef,
    trustModalState,
    setTrustModalState,
    statusLog,
    setStatusLog,
    scriptLogsByNode,
    setScriptLogsByNode,
    appendNodeLogs,
    handleClearScriptLogs,
  };
}
