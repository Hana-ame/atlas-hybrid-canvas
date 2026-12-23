/**
 * @file src/store/canvasStore.ts
 * @description 零依赖外部画布状态库（兼容 React `useSyncExternalStore` 与非 React 模块订阅）。
 *
 * v155（Phase 3）：收编房间会话与全量工作台 UI 状态为单一真相源（SSOT），彻底消除
 * `App.tsx` 本地 `useState` 与 `canvasStore` 之间的双源分裂与 `useEffect` 影子同步。
 */

import { useSyncExternalStore, type Dispatch, type SetStateAction } from 'react';
import type { GhostDiffPayload, OfflineReconcilePlan, RoomPath, WorkspaceProjectionView } from '../core/types';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../core/sync/roomPath';
import { getClientAuthCapabilities, type ClientAuthCapabilities } from '../core/runtime/runtimeConfig';

export type RoomConnectionStatus = 'offline' | 'disconnected' | 'connecting' | 'reconnecting' | 'connected' | 'error';

export interface QuickAddPosition {
  screenX: number;
  screenY: number;
  worldX: number;
  worldY: number;
}

export interface CanvasStoreState {
  // 房间与协同会话状态
  roomName: RoomPath;
  roomStatus: RoomConnectionStatus;
  peerCount: number;
  revision: number;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  activeEditingNodeId: string | null;
  peerFocusByCid: Record<string, string>;
  activePluginNames: string[];
  authCapabilities: ClientAuthCapabilities;
  // 工作台 UI / 抽屉 / 弹窗单一真相源状态（v155 迁入）
  templateDrawerOpen: boolean;
  historyDrawerOpen: boolean;
  multiSelectMode: boolean;
  annotationEditMode: boolean;
  showMinimap: boolean;
  showDiagnostics: boolean;
  showChunkGrid: boolean;
  searchOpen: boolean;
  roomModalOpen: boolean;
  saveModalOpen: boolean;
  quickAddPos: QuickAddPosition | null;
  widgetHistoryNodeId: string | null;
  busyButtonKey: string | null;
  statusLog: string;
  // v158 多视图投影与智能体幽灵预览状态
  workspaceView: WorkspaceProjectionView;
  ghostDiff: GhostDiffPayload | null;
  // v161 离线草稿重连冲突人工确认计划
  offlineConflictPlan: OfflineReconcilePlan | null;
}

export type CanvasStoreUpdater =
  | Partial<CanvasStoreState>
  | ((prev: CanvasStoreState) => Partial<CanvasStoreState>);

export interface CanvasStore {
  getState(): CanvasStoreState;
  setState(updater: CanvasStoreUpdater): void;
  subscribe(listener: () => void): () => void;
  subscribeSelector<T>(
    selector: (state: CanvasStoreState) => T,
    listener: (next: T, prev: T) => void,
    isEqual?: (a: T, b: T) => boolean
  ): () => void;
  resetForRoom(roomPath: string): void;
}

function defaultCanvasStoreState(): CanvasStoreState {
  return {
    roomName: DEFAULT_ROOM_PATH,
    roomStatus: 'disconnected',
    peerCount: 0,
    revision: 0,
    selectedNodeId: null,
    selectedEdgeId: null,
    activeEditingNodeId: null,
    peerFocusByCid: {},
    activePluginNames: [],
    authCapabilities: getClientAuthCapabilities(),
    templateDrawerOpen: typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
    historyDrawerOpen: false,
    multiSelectMode: false,
    annotationEditMode: false,
    showMinimap: true,
    showDiagnostics: false,
    showChunkGrid: true,
    searchOpen: false,
    roomModalOpen: false,
    saveModalOpen: false,
    quickAddPos: null,
    widgetHistoryNodeId: null,
    busyButtonKey: null,
    statusLog: '',
    workspaceView: 'canvas',
    ghostDiff: null,
    offlineConflictPlan: null,
  };
}

function shallowChanged(prev: CanvasStoreState, next: CanvasStoreState): boolean {
  const keys = Object.keys(next) as Array<keyof CanvasStoreState>;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!Object.is(prev[k], next[k])) return true;
  }
  return false;
}

export function createCanvasStore(initial?: Partial<CanvasStoreState>): CanvasStore {
  let state: CanvasStoreState = {
    ...defaultCanvasStoreState(),
    ...(initial || {}),
  };
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // 单个订阅方异常不阻断其他订阅方
      }
    }
  };

  return {
    getState(): CanvasStoreState {
      return state;
    },

    setState(updater: CanvasStoreUpdater): void {
      const patch = typeof updater === 'function' ? updater(state) : updater;
      if (!patch || typeof patch !== 'object') return;
      const next: CanvasStoreState = { ...state, ...patch };
      if (!shallowChanged(state, next)) return;
      state = next;
      emit();
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    subscribeSelector<T>(
      selector: (s: CanvasStoreState) => T,
      listener: (next: T, prev: T) => void,
      isEqual: (a: T, b: T) => boolean = Object.is
    ): () => void {
      let current = selector(state);
      return this.subscribe(() => {
        const next = selector(state);
        if (!isEqual(current, next)) {
          const prev = current;
          current = next;
          listener(next, prev);
        }
      });
    },

    resetForRoom(roomPath: string): void {
      const normalized = normalizeRoomPath(roomPath);
      this.setState({
        roomName: normalized,
        selectedNodeId: null,
        selectedEdgeId: null,
        widgetHistoryNodeId: null,
        peerCount: 0,
        activePluginNames: [],
      });
    },
  };
}

/** 全局默认画布状态库单例。 */
export const canvasStore = createCanvasStore();

/**
 * 为指定字段生成与 React `Dispatch<SetStateAction<T>>` 兼容的稳定写入器，
 * 供 hooks 与组件直接读写 `canvasStore`，彻底免去中转 `useState`。
 */
export function createCanvasFieldSetter<K extends keyof CanvasStoreState>(
  key: K,
  store: CanvasStore = canvasStore
): Dispatch<SetStateAction<CanvasStoreState[K]>> {
  return (nextOrFn) => {
    store.setState((prev) => {
      const nextVal =
        typeof nextOrFn === 'function'
          ? (nextOrFn as (p: CanvasStoreState[K]) => CanvasStoreState[K])(prev[key])
          : nextOrFn;
      return { [key]: nextVal } as Partial<CanvasStoreState>;
    });
  };
}

/** 常用字段的稳定单例写入器（引用恒定，永不触发子组件无效重渲染）。 */
export const canvasStoreActions = {
  setRoomName: ((nextOrFn) => {
    canvasStore.setState((prev) => {
      const raw = typeof nextOrFn === 'function' ? nextOrFn(prev.roomName) : nextOrFn;
      return { roomName: normalizeRoomPath(raw) };
    });
  }) as Dispatch<SetStateAction<string>>,
  setRoomStatus: createCanvasFieldSetter('roomStatus'),
  setInspectingNodeId: createCanvasFieldSetter('selectedNodeId'),
  setInspectingEdgeId: createCanvasFieldSetter('selectedEdgeId'),
  setTemplateDrawerOpen: createCanvasFieldSetter('templateDrawerOpen'),
  setHistoryDrawerOpen: createCanvasFieldSetter('historyDrawerOpen'),
  setMultiSelectMode: createCanvasFieldSetter('multiSelectMode'),
  setAnnotationEditMode: createCanvasFieldSetter('annotationEditMode'),
  setShowMinimap: createCanvasFieldSetter('showMinimap'),
  setShowDiagnostics: createCanvasFieldSetter('showDiagnostics'),
  setShowChunkGrid: createCanvasFieldSetter('showChunkGrid'),
  setSearchOpen: createCanvasFieldSetter('searchOpen'),
  setRoomModalOpen: createCanvasFieldSetter('roomModalOpen'),
  setSaveModalOpen: createCanvasFieldSetter('saveModalOpen'),
  setQuickAddPos: createCanvasFieldSetter('quickAddPos'),
  setWidgetHistoryNodeId: createCanvasFieldSetter('widgetHistoryNodeId'),
  setBusyButtonKey: createCanvasFieldSetter('busyButtonKey'),
  setStatusLog: createCanvasFieldSetter('statusLog'),
  setSelectedNodeId: createCanvasFieldSetter('selectedNodeId'),
  setWorkspaceView: createCanvasFieldSetter('workspaceView'),
  setGhostDiff: createCanvasFieldSetter('ghostDiff'),
};

/**
 * React 细粒度订阅 Hook：基于 `useSyncExternalStore`，仅当 selector 返回值变化时重渲染。
 */
export function useCanvasStore<T>(
  selector: (state: CanvasStoreState) => T,
  store: CanvasStore = canvasStore
): T {
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState())
  );
}
