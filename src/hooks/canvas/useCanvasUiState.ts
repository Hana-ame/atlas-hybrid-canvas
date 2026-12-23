/**
 * @file useCanvasUiState.ts
 * @description 画布表单与脚本日志状态容器；共享面板/提示态（showChunkGrid / searchOpen / roomModalOpen / statusLog）
 * 已于 v155 迁入 `canvasStore` 单一真相源。
 */
import { useCallback, useEffect, useState } from 'react';
import type { ScriptConsoleEntry } from '../../core/types';
import { canvasStoreActions, useCanvasStore } from '../../store/canvasStore';

export function useCanvasUiState() {
  const showChunkGrid = useCanvasStore((s) => s.showChunkGrid);
  const searchOpen = useCanvasStore((s) => s.searchOpen);
  const roomModalOpen = useCanvasStore((s) => s.roomModalOpen);
  const statusLog = useCanvasStore((s) => s.statusLog);

  const [saveKeyInput, setSaveKeyInput] = useState('');
  const [saveKeyError, setSaveKeyError] = useState<string | null>(null);
  const [rollbackError, setRollbackError] = useState<string | null>(null);
  const [isSavingBase, setIsSavingBase] = useState(false);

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
    const t = window.setTimeout(() => canvasStoreActions.setStatusLog(''), 3500);
    return () => window.clearTimeout(t);
  }, [statusLog]);

  return {
    showChunkGrid,
    setShowChunkGrid: canvasStoreActions.setShowChunkGrid,
    saveKeyInput,
    setSaveKeyInput,
    saveKeyError,
    setSaveKeyError,
    rollbackError,
    setRollbackError,
    isSavingBase,
    setIsSavingBase,
    searchOpen,
    setSearchOpen: canvasStoreActions.setSearchOpen,
    roomModalOpen,
    setRoomModalOpen: canvasStoreActions.setRoomModalOpen,
    statusLog,
    setStatusLog: canvasStoreActions.setStatusLog,
    scriptLogsByNode,
    setScriptLogsByNode,
    appendNodeLogs,
    handleClearScriptLogs,
  };
}
