/**
 * @file src/store/canvasStore.ts
 * @description 零依赖外部画布状态库（兼容 React `useSyncExternalStore` 与非 React 模块订阅）。
 *
 * 将房间连接态、当前房间路径、鉴权能力、活跃插件列表与选中态抽离出 `App.tsx` 的
 * 本地 `useState` 树，支持细粒度 selector 订阅，避免顶层状态变化引发整树无效重渲染。
 */

import { useSyncExternalStore } from 'react';
import type { RoomPath } from '../core/types';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../core/sync/roomPath';
import { getClientAuthCapabilities, type ClientAuthCapabilities } from '../core/runtime/runtimeConfig';

export type RoomConnectionStatus = 'offline' | 'disconnected' | 'connecting' | 'reconnecting' | 'connected' | 'error';

export interface CanvasStoreState {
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
    roomStatus: 'offline',
    peerCount: 0,
    revision: 0,
    selectedNodeId: null,
    selectedEdgeId: null,
    activeEditingNodeId: null,
    peerFocusByCid: {},
    activePluginNames: [],
    authCapabilities: getClientAuthCapabilities(),
  };
}

function shallowChanged(prev: CanvasStoreState, next: CanvasStoreState): boolean {
  return (
    prev.roomName !== next.roomName ||
    prev.roomStatus !== next.roomStatus ||
    prev.peerCount !== next.peerCount ||
    prev.revision !== next.revision ||
    prev.selectedNodeId !== next.selectedNodeId ||
    prev.selectedEdgeId !== next.selectedEdgeId ||
    prev.activeEditingNodeId !== next.activeEditingNodeId ||
    prev.peerFocusByCid !== next.peerFocusByCid ||
    prev.activePluginNames !== next.activePluginNames ||
    prev.authCapabilities !== next.authCapabilities
  );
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
        peerCount: 0,
        activePluginNames: [],
      });
    },
  };
}

/** 全局默认画布状态库单例。 */
export const canvasStore = createCanvasStore();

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
