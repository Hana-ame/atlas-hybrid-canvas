/**
 * @file useCanvasBackendSave.ts
 * @description 后端蓝图发布保存（handleSaveToBackend）与压测节点生成（handleSpawnStress），从 `src/App.tsx` 抽离。
 */
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { proxyHeaders } from '../core/apiClient';
import { applyOverlayToBase } from '../core/layeredStore';
import { buildRoomBlueprintPublishUrl } from '../core/roomPath';
import { spawnStressChunks } from '../core/seedBlueprint';
import type { BaseBlueprint, LocalOverlayState } from '../core/types';

export interface CanvasBackendSaveParams {
  SELF_CID: string;
  base: BaseBlueprint;
  overlay: LocalOverlayState;
  saveKeyInput: string;
  historyDrawerOpen: boolean;
  roomNameRef: MutableRefObject<string>;
  rf: ReactFlowInstance;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setOverlay: Dispatch<SetStateAction<LocalOverlayState>>;
  setIsSavingBase: Dispatch<SetStateAction<boolean>>;
  setSaveKeyError: Dispatch<SetStateAction<string | null>>;
  setSaveModalOpen: Dispatch<SetStateAction<boolean>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  setStatusLog: Dispatch<SetStateAction<string>>;
  loadRoomHistory: () => Promise<void>;
}

export function useCanvasBackendSave(params: CanvasBackendSaveParams) {
  const {
    SELF_CID,
    base,
    overlay,
    saveKeyInput,
    historyDrawerOpen,
    roomNameRef,
    rf,
    setBase,
    setOverlay,
    setIsSavingBase,
    setSaveKeyError,
    setSaveModalOpen,
    setChunkSyncTick,
    setStatusLog,
    loadRoomHistory,
  } = params;

  const handleSaveToBackend = useCallback(async () => {
    const key = saveKeyInput.trim();
    setIsSavingBase(true);
    setSaveKeyError(null);
    const merged = applyOverlayToBase(base, overlay, SELF_CID);
    try {
      const publishUrl = buildRoomBlueprintPublishUrl(roomNameRef.current);
      const reqHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (key) {
        reqHeaders['X-Blueprint-Save-Key'] = key;
      }
      const res = await fetch(publishUrl, {
        method: 'POST',
        headers: proxyHeaders(reqHeaders),
        credentials: 'same-origin',
        body: JSON.stringify({ blueprint: merged }),
      });
      const json = (await res.json()) as { ok: boolean; serverRevision?: number; error?: string };
      if (!res.ok || !json.ok) {
        const errMsg =
          !key && (res.status === 401 || res.status === 403)
            ? '未检测到有效保存凭证：请输入保存密钥，或前往 /auth 兑换 HttpOnly Cookie'
            : json.error || `保存被拒绝 (HTTP ${res.status})`;
        setSaveKeyError(errMsg);
        setStatusLog(`保存失败：${errMsg}`);
        return;
      }
      const publishedNodeIds = new Set(Object.keys(overlay.nodePatches));
      const publishedAnnIds = new Set(Object.keys(overlay.annotationOverrides ?? {}));
      const publishedOverlaySnapshot: LocalOverlayState = {
        runtimeVars: {},
        nodePatches: { ...overlay.nodePatches },
        annotationOverrides: { ...(overlay.annotationOverrides ?? {}) },
        trustedRemoteScripts: {},
      };
      setBase((prev) => applyOverlayToBase(prev, publishedOverlaySnapshot, SELF_CID));
      setOverlay((prev) => {
        const nextNodePatches = { ...prev.nodePatches };
        for (const nid of publishedNodeIds) {
          if (nextNodePatches[nid] === overlay.nodePatches[nid]) delete nextNodePatches[nid];
        }
        const nextAnnOverrides = { ...(prev.annotationOverrides ?? {}) };
        for (const aid of publishedAnnIds) {
          if (nextAnnOverrides[aid] === overlay.annotationOverrides?.[aid]) delete nextAnnOverrides[aid];
        }
        return { ...prev, nodePatches: nextNodePatches, annotationOverrides: nextAnnOverrides };
      });
      setChunkSyncTick((t) => t + 1);
      setSaveModalOpen(false);
      if (historyDrawerOpen) void loadRoomHistory();
      setStatusLog(`已通过凭证校验并保存到后端 (rev #${json.serverRevision})`);
    } catch {
      setSaveKeyError('无法连接到后端保存接口，当前修改仍安全保留在本地 IndexedDB');
    } finally {
      setIsSavingBase(false);
    }
  }, [
    SELF_CID,
    base,
    overlay,
    saveKeyInput,
    historyDrawerOpen,
    roomNameRef,
    setBase,
    setOverlay,
    setIsSavingBase,
    setSaveKeyError,
    setSaveModalOpen,
    setChunkSyncTick,
    setStatusLog,
    loadRoomHistory,
  ]);

  const handleSpawnStress = useCallback(() => {
    setBase((prev) => spawnStressChunks(prev));
    setStatusLog('已生成 360+ 跨区压测节点！缩远至 < 32% 可体验全景瓦片与清晰大字标题');
    setTimeout(() => rf.fitView({ padding: 0.15, duration: 400 }), 80);
  }, [rf, setBase, setStatusLog]);

  return { handleSaveToBackend, handleSpawnStress };
}
