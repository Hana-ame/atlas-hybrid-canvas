/**
 * @file src/hooks/room/useRoomLifecycle.ts
 * @description 房间 URL 同步、自定义/内置模板异步加载、按房间隔离的本地叠加层恢复、后端蓝图加载、Cordis 插件同步与版本回档。
 */

import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { normalizeRoomPath } from '../../core/sync/roomPath';
import { flushLocalOverlaySave, loadLocalOverlay } from '../../core/sync/layeredStore';
import { proxyHeaders, waitForAuthSessionReady } from '../../core/net/apiClient';
import { getClientAuthCapabilities, hasBackend, refreshClientAuthCapabilities } from '../../core/runtime/runtimeConfig';
import { createDefaultRoomTransport } from '../../core/sync/roomTransport';
import { createEmptyBlueprint, loadBuiltinTemplatesAsync, loadSeedBlueprintAsync } from '../../core/templates/templateCatalog';
import { loadCustomTemplates } from '../../core/templates/customTemplatesStore';
import { subscribeMockRoomBlueprint } from '../../core/workflow/browserCardRunner';
import { syncActiveRoomCordisAsync } from '../../core/cordis/cordisPlugin';
import { canvasStore, canvasStoreActions } from '../../store/canvasStore';
import { useRoomUrlSync } from './useRoomUrlSync';
import { useOverlaySync } from './useOverlaySync';
import type { BaseBlueprint, BlueprintNode, BlueprintTemplate, LocalOverlayState } from '../../core/types';

export interface UseRoomLifecycleParams {
  roomName: string;
  roomNameRef: MutableRefObject<string>;
  base: BaseBlueprint;
  baseRef: MutableRefObject<BaseBlueprint>;
  overlay: LocalOverlayState;
  renderedScriptsRef: MutableRefObject<Set<string>>;
  saveKeyInput: string;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setOverlay: Dispatch<SetStateAction<LocalOverlayState>>;
  setCustomTemplates: Dispatch<SetStateAction<BlueprintTemplate[]>>;
  setBuiltinTemplates: Dispatch<SetStateAction<BlueprintTemplate[]>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  setIsSavingBase: Dispatch<SetStateAction<boolean>>;
  setRollbackError: Dispatch<SetStateAction<string | null>>;
  loadRoomHistory: () => Promise<void>;
}

export function useRoomLifecycle(p: UseRoomLifecycleParams) {
  const {
    roomName,
    roomNameRef,
    base,
    baseRef,
    overlay,
    renderedScriptsRef,
    saveKeyInput,
    setBase,
    setOverlay,
    setCustomTemplates,
    setBuiltinTemplates,
    setChunkSyncTick,
    setIsSavingBase,
    setRollbackError,
    loadRoomHistory,
  } = p;

  const [loadedRoomName, setLoadedRoomName] = useState<string | null>(null);
  const [overlayHydrated, setOverlayHydrated] = useState(false);
  const overlayHydratedRef = useRef(false);

  useRoomUrlSync(roomName, canvasStoreActions.setRoomName);

  // 启动时并行异步加载自定义模板与内置模板分包（不阻塞首屏主包）
  useEffect(() => {
    let active = true;
    void loadCustomTemplates().then((savedTpls) => {
      if (active) setCustomTemplates(savedTpls);
    });
    void loadBuiltinTemplatesAsync().then((builtins) => {
      if (active) setBuiltinTemplates(builtins);
    });
    return () => {
      active = false;
    };
  }, [setBuiltinTemplates, setCustomTemplates]);

  // 随 roomName 隔离加载对应房间的本地叠加层
  useEffect(() => {
    let active = true;
    flushLocalOverlaySave();
    overlayHydratedRef.current = false;
    setOverlayHydrated(false);
    void loadLocalOverlay(roomName).then((savedOverlay) => {
      if (!active) return;
      overlayHydratedRef.current = true;
      setOverlayHydrated(true);
      setOverlay(savedOverlay);
      setChunkSyncTick((t) => t + 1);
    });
    return () => {
      active = false;
    };
  }, [roomName, setChunkSyncTick, setOverlay]);

  // 按当前房间路径加载独立蓝图（空房或离线回退按需动态加载 seedBlueprint 分包）
  useEffect(() => {
    let active = true;
    void (async () => {
      await waitForAuthSessionReady();
      if (!active) return;
      if (hasBackend()) {
        void refreshClientAuthCapabilities(roomName).then((caps) => {
          canvasStore.setState({ authCapabilities: caps });
          void syncActiveRoomCordisAsync(roomName, baseRef.current.cordisPlugins, {
            canRunPlugins: caps.canRunScripts,
          }).then((names) => canvasStore.setState({ activePluginNames: names }));
        });
      }
      let hydratedFromRemote = false;
      try {
        const transport = createDefaultRoomTransport({
          hasBackend: hasBackend(),
          getHeaders: proxyHeaders,
        });
        const loaded = await transport.loadBlueprint(roomName);
        if (loaded.ok && active) {
          const bp = loaded.blueprint as BaseBlueprint | null;
          if (bp && bp.nodes) {
            renderedScriptsRef.current.clear();
            setBase(bp);
            setChunkSyncTick((t) => t + 1);
            hydratedFromRemote = true;
          }
        }
      } catch {
        // 离线或无后端时回退加载种子演示蓝图
      }
      if (!hydratedFromRemote && active) {
        const isDemoRoom = normalizeRoomPath(roomName) === 'demo';
        const fallbackBp = isDemoRoom ? await loadSeedBlueprintAsync() : createEmptyBlueprint();
        if (active) {
          renderedScriptsRef.current.clear();
          setBase(fallbackBp);
          setChunkSyncTick((t) => t + 1);
        }
      }
      if (active) setLoadedRoomName(roomName);
    })();
    return () => {
      active = false;
    };
  }, [baseRef, renderedScriptsRef, roomName, setBase, setChunkSyncTick]);

  // 同步当前房间 Cordis 插件列表与鉴权能力
  useEffect(() => {
    const activeCaps = getClientAuthCapabilities();
    canvasStore.setState({ authCapabilities: activeCaps });
    void syncActiveRoomCordisAsync(roomName, base.cordisPlugins, {
      canRunPlugins: activeCaps.canRunScripts,
    }).then((names) => canvasStore.setState({ activePluginNames: names }));
  }, [roomName, base.cordisPlugins]);

  // 浏览器静态 Mock 执行器写回卡片工作流状态时即时合并到当前画布
  useEffect(() => {
    const activeRoom = normalizeRoomPath(roomName);
    return subscribeMockRoomBlueprint((updatedRoom, rawBp) => {
      if (updatedRoom !== activeRoom || !rawBp || typeof rawBp !== 'object') return;
      const incomingNodes = (rawBp as { nodes?: Record<string, BlueprintNode> }).nodes;
      if (!incomingNodes || typeof incomingNodes !== 'object') return;
      setBase((prev) => ({
        ...prev,
        nodes: { ...prev.nodes, ...incomingNodes },
      }));
      setChunkSyncTick((t) => t + 1);
    });
  }, [roomName, setBase, setChunkSyncTick]);

  // 本地叠加层 300ms 防抖写盘 + beforeunload 刷盘 + BroadcastChannel 跨页签防回环同步
  const handleRemoteOverlayApplied = useCallback(() => setChunkSyncTick((t) => t + 1), [setChunkSyncTick]);
  useOverlaySync(overlay, overlayHydrated, setOverlay, canvasStoreActions.setStatusLog, handleRemoteOverlayApplied, roomName);

  const handleRollbackVersion = useCallback(
    async (version: number): Promise<boolean> => {
      const key = saveKeyInput.trim();
      setIsSavingBase(true);
      setRollbackError(null);
      try {
        const transport = createDefaultRoomTransport({
          hasBackend: hasBackend(),
          getHeaders: proxyHeaders,
        });
        const res = await transport.rollback(roomNameRef.current, version, key ? { saveKey: key } : undefined);
        if (!res.ok || !res.blueprint) {
          setRollbackError(res.error || `回档失败 (HTTP ${res.status})`);
          return false;
        }
        renderedScriptsRef.current.clear();
        setBase(res.blueprint as BaseBlueprint);
        setChunkSyncTick((t) => t + 1);
        canvasStoreActions.setStatusLog(`已回档至版本 v${version}`);
        void loadRoomHistory();
        return true;
      } catch (err) {
        setRollbackError(err instanceof Error ? err.message : '回档请求失败');
        return false;
      } finally {
        setIsSavingBase(false);
      }
    },
    [loadRoomHistory, renderedScriptsRef, roomNameRef, saveKeyInput, setBase, setChunkSyncTick, setIsSavingBase, setRollbackError]
  );

  return {
    loadedRoomName,
    overlayHydrated,
    handleRollbackVersion,
  };
}
