import type { RoomSnapshot } from '../types';

export interface RoomHistoryItem {
  rev: number;
  action: string;
  summary: string;
  createdAt: string;
}

export interface RoomClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Room API 客户端：支持加载/保存、克隆、导出下载、历史版本查询与整房/单卡回滚。
 */
export class RoomClient {
  private readonly baseUrl: string;
  private readonly doFetch: typeof fetch | undefined;
  private ws: WebSocket | null = null;

  constructor(options: RoomClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
    this.doFetch = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  }

  async loadRoom(roomId: string): Promise<RoomSnapshot | null> {
    if (!this.doFetch) return null;
    const res = await this.doFetch(`${this.baseUrl}/api/rooms/${encodeURIComponent(roomId)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`加载房间失败: HTTP ${res.status}`);
    return (await res.json()) as RoomSnapshot;
  }

  async saveRoom(snapshot: RoomSnapshot): Promise<void> {
    if (!this.doFetch) return;
    const res = await this.doFetch(
      `${this.baseUrl}/api/rooms/${encodeURIComponent(snapshot.roomId)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snapshot),
      }
    );
    if (!res.ok) throw new Error(`保存房间失败: HTTP ${res.status}`);
  }

  async cloneRoom(sourceRoomId: string, targetRoomId?: string, title?: string): Promise<RoomSnapshot> {
    if (!this.doFetch) throw new Error('fetch_unavailable');
    const res = await this.doFetch(
      `${this.baseUrl}/api/rooms/${encodeURIComponent(sourceRoomId)}/clone`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetRoomId, title }),
      }
    );
    if (!res.ok) throw new Error(`克隆房间失败: HTTP ${res.status}`);
    const data = (await res.json()) as { room: RoomSnapshot };
    return data.room;
  }

  async getHistory(roomId: string, limit = 30): Promise<RoomHistoryItem[]> {
    if (!this.doFetch) return [];
    const res = await this.doFetch(
      `${this.baseUrl}/api/rooms/${encodeURIComponent(roomId)}/history?limit=${limit}`
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { history?: RoomHistoryItem[] };
    return data.history ?? [];
  }

  async rollbackRoom(roomId: string, rev: number, cardId?: string): Promise<RoomSnapshot> {
    if (!this.doFetch) throw new Error('fetch_unavailable');
    const res = await this.doFetch(
      `${this.baseUrl}/api/rooms/${encodeURIComponent(roomId)}/rollback`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rev, cardId }),
      }
    );
    if (!res.ok) throw new Error(`回滚失败: HTTP ${res.status}`);
    const data = (await res.json()) as { room: RoomSnapshot };
    return data.room;
  }

  getExportUrl(roomId: string, format: 'json' | 'sqlite' = 'json'): string {
    return `${this.baseUrl}/api/rooms/${encodeURIComponent(roomId)}/export?format=${format}`;
  }

  connectWs(roomId: string, onRemoteUpdate: (snapshot: RoomSnapshot) => void): void {
    if (typeof WebSocket === 'undefined' || typeof location === 'undefined') return;
    this.disconnectWs();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/ws?room=${encodeURIComponent(roomId)}`;
    try {
      const ws = new WebSocket(wsUrl);
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type?: string; snapshot?: RoomSnapshot };
          if (msg.type === 'room_updated' && msg.snapshot) {
            onRemoteUpdate(msg.snapshot);
          }
        } catch {
          // ignore
        }
      };
      this.ws = ws;
    } catch {
      this.ws = null;
    }
  }

  disconnectWs(): void {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
