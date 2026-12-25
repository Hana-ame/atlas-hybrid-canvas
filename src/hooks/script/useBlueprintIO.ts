/**
 * @file useBlueprintIO.ts
 * @description 蓝图 JSON 导出、外部本地/远端 `?blueprint=` 导入与 Chunk 深链复制 Hook。
 */

import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { applyOverlayToBase, createEmptyOverlay } from '../../core/sync/layeredStore';
import {
  buildBlueprintImportScriptWarning,
  fetchRemoteBlueprint,
  normalizeBlueprintPayload,
  parseRemoteBlueprintQuery,
  summarizeBlueprintExecutableScripts,
} from '../../core/sync/remoteBlueprint';
import type { BaseBlueprint, LocalOverlayState, ScriptConsoleEntry } from '../../core/types';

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
  renderedScriptsRef,
  enableRemoteQueryAutoLoad = true,
  allowedRemoteBlueprintHosts,
}: UseBlueprintIOOptions) {
  const hasAutoLoadedRemoteRef = useRef(false);

  const confirmExternalBlueprintScripts = useCallback(
    (blueprint: BaseBlueprint, sourceLabel: string): boolean => {
      const summary = summarizeBlueprintExecutableScripts(blueprint);
      if (summary.totalCount === 0) return true;
      if (typeof globalThis.confirm !== 'function') return false;
      return globalThis.confirm(buildBlueprintImportScriptWarning(sourceLabel, summary));
    },
    []
  );

  const applyImportedBlueprint = useCallback(
    (normalized: BaseBlueprint, sourceLabel: string) => {
      pushHistory();
      renderedScriptsRef.current.clear();
      setScriptLogsByNode({});
      setBase(normalized);
      setOverlay(createEmptyOverlay());
      setChunkSyncTick((t) => t + 1);
      setStatusLog(`已导入蓝图「${sourceLabel}」（信任全部自定义 JS）`);
    },
    [
      pushHistory,
      renderedScriptsRef,
      setBase,
      setChunkSyncTick,
      setOverlay,
      setScriptLogsByNode,
      setStatusLog,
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
          if (!confirmExternalBlueprintScripts(normalized.blueprint, file.name)) {
            setStatusLog(`已取消导入「${file.name}」：其中包含可执行脚本，未获用户确认`);
            return;
          }
          applyImportedBlueprint(normalized.blueprint, file.name);
        } catch {
          setStatusLog('导入失败：文件不是合法的 JSON 格式');
        }
      };
      reader.readAsText(file);
    },
    [applyImportedBlueprint, confirmExternalBlueprintScripts, setStatusLog]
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
      if (!confirmExternalBlueprintScripts(res.blueprint, res.sourceLabel)) {
        setStatusLog(`已取消导入远端蓝图「${res.sourceLabel}」：其中包含可执行脚本，未获用户确认`);
        return false;
      }
      applyImportedBlueprint(res.blueprint, res.sourceLabel);
      return true;
    },
    [allowedRemoteBlueprintHosts, applyImportedBlueprint, confirmExternalBlueprintScripts, setStatusLog]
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
