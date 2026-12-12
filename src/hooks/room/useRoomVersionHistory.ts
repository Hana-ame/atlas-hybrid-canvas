/**
 * @file useRoomVersionHistory.ts
 * @description Encapsulates room-level and widget-level version history loading state extracted from App.tsx.
 */
import { useCallback, useRef, useState, type MutableRefObject } from 'react';
import { createDefaultRoomTransport } from '../../core/sync/roomTransport';
import { hasBackend } from '../../core/runtime/runtimeConfig';
import type { RoomHistoryEntryItem } from '../../core/types';

export interface UseRoomVersionHistoryOptions {
  roomNameRef: MutableRefObject<string>;
  getHeaders: () => Record<string, string>;
}

export function useRoomVersionHistory({ roomNameRef, getHeaders }: UseRoomVersionHistoryOptions) {
  const [roomHistory, setRoomHistory] = useState<RoomHistoryEntryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyReqSeqRef = useRef(0);
  const [widgetHistory, setWidgetHistory] = useState<RoomHistoryEntryItem[]>([]);
  const [widgetHistoryLoading, setWidgetHistoryLoading] = useState(false);
  const widgetHistoryReqSeqRef = useRef(0);

  const fetchHistoryEntries = useCallback(
    async (nodeId?: string): Promise<RoomHistoryEntryItem[] | null> => {
      try {
        const transport = createDefaultRoomTransport({
          hasBackend: hasBackend(),
          getHeaders,
        });
        const entries = await transport.loadHistory(roomNameRef.current, nodeId ? { nodeId } : undefined);
        return entries as RoomHistoryEntryItem[];
      } catch {
        return null;
      }
    },
    [roomNameRef, getHeaders]
  );

  const loadRoomHistory = useCallback(async () => {
    const seq = ++historyReqSeqRef.current;
    setHistoryLoading(true);
    try {
      const entries = await fetchHistoryEntries();
      if (seq === historyReqSeqRef.current && entries) {
        setRoomHistory(entries);
      }
    } finally {
      if (seq === historyReqSeqRef.current) setHistoryLoading(false);
    }
  }, [fetchHistoryEntries]);

  const loadWidgetHistory = useCallback(
    async (nodeId: string) => {
      const seq = ++widgetHistoryReqSeqRef.current;
      setWidgetHistoryLoading(true);
      setWidgetHistory([]);
      try {
        const entries = await fetchHistoryEntries(nodeId);
        if (seq === widgetHistoryReqSeqRef.current && entries) {
          setWidgetHistory(entries);
        }
      } finally {
        if (seq === widgetHistoryReqSeqRef.current) setWidgetHistoryLoading(false);
      }
    },
    [fetchHistoryEntries]
  );

  return {
    roomHistory,
    setRoomHistory,
    historyLoading,
    widgetHistory,
    setWidgetHistory,
    widgetHistoryLoading,
    fetchHistoryEntries,
    loadRoomHistory,
    loadWidgetHistory,
  };
}
