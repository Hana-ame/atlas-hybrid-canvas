/**
 * @file useBlueprintIO.ts
 * @description 蓝图 JSON 导出、外部本地/远端 `?blueprint=` 导入（统一经脚本安全审计门禁）与 Chunk 深链复制 Hook。
 */

import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { applyOverlayToBase, createEmptyOverlay } from '../../core/sync/layeredStore';
import {
  fetchRemoteBlueprint,
  normalizeBlueprintPayload,
  parseRemoteBlueprintQuery,
} from '../../core/sync/remoteBlueprint';
import { auditBlueprintScripts } from '../../core/runtime/scriptAudit';
import type { BaseBlueprint, LocalOverlayState, ScriptConsoleEntry } from '../../core/types';
import type { TrustModalState } from '../room/useRoomCollaboration';

export interface UseBlueprintIOOptions {
  selfCid: string;
  baseRef: MutableRefObject<BaseBlueprint>;
  overlayRef: MutableRefObject<LocalOverlayState>;
  rfStore: { getState: () => { transform: [number, number, number]; width: number; height: number } };
  pushHistory: () => void;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setOverlay: Dispatch<SetStateAction<LocalOverlayState>>;
  setStatusLog: Dispatch<SetStateAction<string>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  setScriptLogsByNode: Dispatch<SetStateAction<Record<string, ScriptConsoleEntry[]>>>;
  setUntrustedScriptKeys: Dispatch<SetStateAction<Set<string>>>;
  setTrustModalState: Dispatch<SetStateAction<TrustModalState>>;
  renderedScriptsRef: MutableRefObject<Set<string>>;
  /** 是否在挂载时自动检测 `?blueprint=https://...` 参数（默认 true） */
  enableRemoteQueryAutoLoad?: boolean;
  /** 可选覆盖远端蓝图允许域名白名单 */
  allowedRemoteBlueprintHosts?: readonly string[];
}

export function useBlueprintIO({
  selfCid,
  baseRef,
  overlayRef,
  rfStore,
  pushHistory,
  setBase,
  setOverlay,
  setStatusLog,
  setChunkSyncTick,
  setScriptLogsByNode,
  setUntrustedScriptKeys,
  setTrustModalState,
  renderedScriptsRef,
  enableRemoteQueryAutoLoad = true,
  allowedRemoteBlueprintHosts,
}: UseBlueprintIOOptions) {
  const hasAutoLoadedRemoteRef = useRef(false);

  const applyImportedBlueprint = useCallback(
    (normalized: BaseBlueprint, sourceLabel: string) => {
      pushHistory();
      const entries = auditBlueprintScripts(normalized);
      renderedScriptsRef.current.clear();
      setScriptLogsByNode({});
      setBase(normalized);
      setOverlay(createEmptyOverlay());
      setChunkSyncTick((t) => t + 1);
      if (entries.length > 0) {
        setUntrustedScriptKeys(new Set(entries.map((e) => e.key)));
        setTrustModalState({ open: true, sourceLabel, entries });
        setStatusLog(`已导入「${sourceLabel}」，检测到 ${entries.length} 条外部脚本已默认锁定等待审阅`);
      } else {
        setUntrustedScriptKeys(new Set());
        setStatusLog(`已安全导入蓝图「${sourceLabel}」`);
      }
    },
    [
      pushHistory,
      renderedScriptsRef,
      setBase,
      setChunkSyncTick,
      setOverlay,
      setScriptLogsByNode,
      setStatusLog,
      setTrustModalState,
      setUntrustedScriptKeys,
    ]
  );

  const handleCopyChunkLink = useCallback(async () => {
    const { transform, width, height } = rfStore.getState();
    const [tx, ty, zoom] = transform;
    const centerWorldX = (width * 0.5 - tx) / zoom;
    const centerWorldY = (height * 0.5 - ty) / zoom;
    const cx = Math.floor(centerWorldX / 512);
    const cy = Math.floor(centerWorldY / 512);
    const hash = `#chunk=${cx},${cy}&zoom=${zoom.toFixed(2)}`;
    try {
      window.history.replaceState(null, '', hash);
    } catch {
      // about:blank / srcdoc / file:// 下禁止 replaceState，安全降级
    }
    const baseOrigin = window.location.origin && window.location.origin !== 'null' ? window.location.origin : '';
    const fullUrl = `${baseOrigin}${window.location.pathname}${hash}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setStatusLog(`已复制分区坐标链接：Chunk (${cx}, ${cy}) @ ${Math.round(zoom * 100)}%`);
    } catch {
      setStatusLog(`已更新地址栏坐标：${hash}`);
    }
  }, [rfStore, setStatusLog]);

  const handleExportJSON = useCallback(() => {
    const merged = applyOverlayToBase(baseRef.current, overlayRef.current, selfCid);
    const blob = new Blob([JSON.stringify(merged, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `atlas-blueprint-v${merged.version}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusLog('已导出完整蓝图 JSON 文件');
  }, [baseRef, overlayRef, selfCid, setStatusLog]);

  const handleImportJSONFile = useCallback(
    (file: File) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed: unknown = JSON.parse(String(reader.result || ''));
          const normalized = normalizeBlueprintPayload(parsed);
          if (!normalized.ok) {
            setStatusLog(`导入失败：${normalized.reason}`);
            return;
          }
          applyImportedBlueprint(normalized.blueprint, file.name);
        } catch {
          setStatusLog('导入失败：文件不是合法的 JSON 格式');
        }
      };
      reader.readAsText(file);
    },
    [applyImportedBlueprint, setStatusLog]
  );

  const handleImportBlueprintFromUrl = useCallback(
    async (rawUrl: string, overrideAllowedHosts?: readonly string[]): Promise<boolean> => {
      setStatusLog(`正在拉取远端蓝图：${rawUrl}`);
      const res = await fetchRemoteBlueprint(rawUrl, {
        allowedHosts: overrideAllowedHosts ?? allowedRemoteBlueprintHosts,
      });
      if (!res.ok) {
        setStatusLog(`远端蓝图加载失败：${res.reason}`);
        return false;
      }
      applyImportedBlueprint(res.blueprint, res.sourceLabel);
      return true;
    },
    [allowedRemoteBlueprintHosts, applyImportedBlueprint, setStatusLog]
  );

  useEffect(() => {
    if (!enableRemoteQueryAutoLoad || hasAutoLoadedRemoteRef.current) return;
    if (typeof window === 'undefined' || !window.location) return;
    const remoteUrl = parseRemoteBlueprintQuery(window.location.search);
    if (!remoteUrl) return;
    hasAutoLoadedRemoteRef.current = true;
    void handleImportBlueprintFromUrl(remoteUrl);
  }, [enableRemoteQueryAutoLoad, handleImportBlueprintFromUrl]);

  return {
    handleCopyChunkLink,
    handleExportJSON,
    handleImportJSONFile,
    handleImportBlueprintFromUrl,
  };
}
