/**
 * @file useRoomVersionHistory.ts
 * @description Encapsulates room-level and widget-level version history loading state extracted from App.tsx.
 */
import { useCallback, useRef, useState, type MutableRefObject } from 'react';
import { buildRoomHistoryUrl } from '../core/roomPath';
import type { RoomHistoryEntryItem } from '../core/types';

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
        const resp = await fetch(buildRoomHistoryUrl(roomNameRef.current, nodeId), {
          headers: getHeaders(),
          credentials: 'same-origin',
        });
        if (!resp.ok) return null;
        const json = (await resp.json()) as { ok?: boolean; entries?: RoomHistoryEntryItem[] };
        return json.ok && Array.isArray(json.entries) ? json.entries : null;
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
