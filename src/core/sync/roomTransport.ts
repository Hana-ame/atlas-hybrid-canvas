/**
 * @file src/core/roomTransport.ts
 * @description 统一房间数据传输层抽象（RoomTransport）。
 *
 * 替代全局 monkey-patch `window.fetch` 的静态模式桥接方式：
 * - `createHttpRoomTransport`: 标准后端模式，直连 `/api/rooms/<roomPath>/*` REST 接口；
 * - `createLocalRoomTransport`: 纯静态 / 离线模式，基于可插拔本地异步存储（默认内存或 IndexedDB 适配）
 *   实现与后端完全一致的蓝图读写、版本历史与回档契约，无需劫持全局 `fetch`。
 */

import type { RoomHistoryEntry, RoomHistoryMeta } from '../boundarySchemas';
import { isPlainRecord } from '../boundarySchemas';
import { encodeRoomPathForUrl, normalizeRoomPath } from './roomPath';
import { idbGet, idbSet } from './idbStorage';

export interface RoomTransportLoadResult {
  ok: boolean;
  status: number;
  blueprint: unknown | null;
  revision: number;
  error?: string;
}

export interface RoomTransportPublishResult {
  ok: boolean;
  status: number;
  revision: number;
  error?: string;
}

export interface RoomTransportRollbackResult {
  ok: boolean;
  status: number;
  revision: number;
  blueprint: unknown | null;
  error?: string;
}

export interface RoomTransport {
  readonly kind: 'http' | 'local';
  loadBlueprint(roomPath: string): Promise<RoomTransportLoadResult>;
  publishBlueprint(
    roomPath: string,
    blueprint: unknown,
    opts?: { saveKey?: string; actor?: string; summary?: string }
  ): Promise<RoomTransportPublishResult>;
  loadHistory(roomPath: string, opts?: { nodeId?: string }): Promise<RoomHistoryMeta[]>;
  rollback(
    roomPath: string,
    version: number,
    opts?: { saveKey?: string; actor?: string }
  ): Promise<RoomTransportRollbackResult>;
}

export interface LocalRoomStorageAdapter {
  getRoom(roomPath: string): Promise<{ revision: number; blueprint: unknown } | null>;
  setRoom(roomPath: string, data: { revision: number; blueprint: unknown }): Promise<void>;
  getHistory(roomPath: string): Promise<RoomHistoryEntry[]>;
  setHistory(roomPath: string, entries: RoomHistoryEntry[]): Promise<void>;
}

function createInMemoryLocalStorage(): LocalRoomStorageAdapter {
  const rooms = new Map<string, { revision: number; blueprint: unknown }>();
  const histories = new Map<string, RoomHistoryEntry[]>();
  return {
    async getRoom(roomPath) {
      const hit = rooms.get(roomPath);
      return hit ? { revision: hit.revision, blueprint: structuredClone(hit.blueprint) } : null;
    },
    async setRoom(roomPath, data) {
      rooms.set(roomPath, { revision: data.revision, blueprint: structuredClone(data.blueprint) });
    },
    async getHistory(roomPath) {
      return structuredClone(histories.get(roomPath) ?? []);
    },
    async setHistory(roomPath, entries) {
      histories.set(roomPath, structuredClone(entries));
    },
  };
}

function extractNodeSnapshot(bp: unknown, nodeId: string): Record<string, unknown> | null {
  if (!isPlainRecord(bp)) return null;
  const nodes = bp.nodes;
  if (!isPlainRecord(nodes)) return null;
  const target = nodes[nodeId];
  return isPlainRecord(target) ? target : null;
}

/**
 * 标准 HTTP REST 传输实现：直连服务端 `/api/rooms/<roomPath>/*`。
 */

/**
 * 基于浏览器 IndexedDB（`idbStorage.ts`）的本地持久化房间存储适配器：
 * 纯静态/离线模式下自动将房间蓝图与历史版本持久化到 IndexedDB，无需劫持全局 `window.fetch`。
 */
export function createIndexedDbRoomStorage(namespace = 'room-transport'): LocalRoomStorageAdapter {
  const roomKey = (roomPath: string) => `${namespace}:bp:${roomPath}`;
  const histKey = (roomPath: string) => `${namespace}:hist:${roomPath}`;
  return {
    async getRoom(roomPath) {
      const hit = await idbGet<{ revision: number; blueprint: unknown }>(roomKey(roomPath));
      return hit && typeof hit.revision === 'number' ? hit : null;
    },
    async setRoom(roomPath, data) {
      const ok = await idbSet(roomKey(roomPath), data);
      if (!ok) throw new Error('本地房间蓝图写入失败（IndexedDB 配额不足或事务中止）');
    },
    async getHistory(roomPath) {
      const hit = await idbGet<RoomHistoryEntry[]>(histKey(roomPath));
      return Array.isArray(hit) ? hit : [];
    },
    async setHistory(roomPath, entries) {
      const ok = await idbSet(histKey(roomPath), entries);
      if (!ok) throw new Error('本地房间历史写入失败（IndexedDB 配额不足或事务中止）');
    },
  };
}

export function createHttpRoomTransport(opts?: {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  getHeaders?: () => Record<string, string>;
}): RoomTransport {
  const baseUrl = String(opts?.baseUrl || '').replace(/\/+$/, '');
  const doFetch = opts?.fetchImpl ?? globalThis.fetch;
  const baseHeaders = (extra?: Record<string, string>): Record<string, string> => ({
    ...(opts?.getHeaders ? opts.getHeaders() : {}),
    ...(extra || {}),
  });

  const roomApi = (roomPath: string, suffix: string): string => {
    const encoded = encodeRoomPathForUrl(normalizeRoomPath(roomPath));
    return `${baseUrl}/api/rooms/${encoded}/${suffix.replace(/^\/+/, '')}`;
  };

  return {
    kind: 'http',

    async loadBlueprint(roomPath: string): Promise<RoomTransportLoadResult> {
      try {
        const res = await doFetch(roomApi(roomPath, 'blueprint'), {
          method: 'GET',
          credentials: 'same-origin',
          headers: baseHeaders({ Accept: 'application/json' }),
        });
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!res.ok) {
          return {
            ok: false,
            status: res.status,
            blueprint: null,
            revision: 0,
            error: typeof data?.error === 'string' ? data.error : `HTTP ${res.status}`,
          };
        }
        return {
          ok: true,
          status: res.status,
          blueprint: data?.blueprint ?? data,
          revision: typeof data?.serverRevision === 'number' ? data.serverRevision : typeof data?.revision === 'number' ? data.revision : 0,
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          blueprint: null,
          revision: 0,
          error: err instanceof Error ? err.message : '网络请求失败',
        };
      }
    },

    async publishBlueprint(roomPath, blueprint, pubOpts): Promise<RoomTransportPublishResult> {
      const headers: Record<string, string> = baseHeaders({
        'Content-Type': 'application/json',
        Accept: 'application/json',
      });
      if (pubOpts?.saveKey?.trim()) {
        headers['X-Blueprint-Save-Key'] = pubOpts.saveKey.trim();
      }
      try {
        const res = await doFetch(roomApi(roomPath, 'blueprint/publish'), {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ blueprint, summary: pubOpts?.summary }),
        });
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!res.ok) {
          return {
            ok: false,
            status: res.status,
            revision: 0,
            error: typeof data?.error === 'string' ? data.error : `HTTP ${res.status}`,
          };
        }
        return {
          ok: true,
          status: res.status,
          revision: typeof data?.serverRevision === 'number' ? data.serverRevision : typeof data?.revision === 'number' ? data.revision : 0,
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          revision: 0,
          error: err instanceof Error ? err.message : '发布失败',
        };
      }
    },

    async loadHistory(roomPath, histOpts): Promise<RoomHistoryMeta[]> {
      const qs = histOpts?.nodeId?.trim() ? `?nodeId=${encodeURIComponent(histOpts.nodeId.trim())}` : '';
      try {
        const res = await doFetch(`${roomApi(roomPath, 'history')}${qs}`, {
          method: 'GET',
          credentials: 'same-origin',
          headers: baseHeaders({ Accept: 'application/json' }),
        });
        if (!res.ok) return [];
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        return Array.isArray(data?.entries) ? (data.entries as RoomHistoryMeta[]) : [];
      } catch {
        return [];
      }
    },

    async rollback(roomPath, version, rbOpts): Promise<RoomTransportRollbackResult> {
      const headers: Record<string, string> = baseHeaders({
        'Content-Type': 'application/json',
        Accept: 'application/json',
      });
      if (rbOpts?.saveKey?.trim()) {
        headers['X-Blueprint-Save-Key'] = rbOpts.saveKey.trim();
      }
      try {
        const res = await doFetch(roomApi(roomPath, 'rollback'), {
          method: 'POST',
          credentials: 'same-origin',
          headers,
          body: JSON.stringify({ version }),
        });
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        if (!res.ok) {
          return {
            ok: false,
            status: res.status,
            revision: 0,
            blueprint: null,
            error: typeof data?.error === 'string' ? data.error : `HTTP ${res.status}`,
          };
        }
        return {
          ok: true,
          status: res.status,
          revision: typeof data?.serverRevision === 'number' ? data.serverRevision : typeof data?.revision === 'number' ? data.revision : 0,
          blueprint: data?.blueprint ?? null,
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          revision: 0,
          blueprint: null,
          error: err instanceof Error ? err.message : '回档失败',
        };
      }
    },
  };
}

/**
 * 纯静态 / 离线本地传输实现：无需劫持 `window.fetch`，完全对齐 `RoomTransport` 契约。
 */
export function createLocalRoomTransport(opts?: {
  storage?: LocalRoomStorageAdapter;
  maxHistory?: number;
}): RoomTransport {
  const storage = opts?.storage ?? createInMemoryLocalStorage();
  const maxHistory = Math.max(1, opts?.maxHistory ?? 50);

  return {
    kind: 'local',

    async loadBlueprint(roomPath: string): Promise<RoomTransportLoadResult> {
      const norm = normalizeRoomPath(roomPath);
      const hit = await storage.getRoom(norm);
      if (!hit) {
        return { ok: true, status: 200, blueprint: null, revision: 0 };
      }
      return { ok: true, status: 200, blueprint: hit.blueprint, revision: hit.revision };
    },

    async publishBlueprint(roomPath, blueprint, pubOpts): Promise<RoomTransportPublishResult> {
      const norm = normalizeRoomPath(roomPath);
      const prev = await storage.getRoom(norm);
      const nextRev = (prev?.revision ?? 0) + 1;
      try {
        await storage.setRoom(norm, { revision: nextRev, blueprint });
        const list = await storage.getHistory(norm);
        const nextVer = (list.length > 0 ? list[list.length - 1].version : 0) + 1;
        list.push({
          version: nextVer,
          ts: Date.now(),
          action: 'publish',
          actor: pubOpts?.actor?.trim() || 'local',
          summary: pubOpts?.summary?.trim() || `本地发布 v${nextVer}`,
          blueprint,
        });
        await storage.setHistory(norm, list.length > maxHistory ? list.slice(list.length - maxHistory) : list);
        return { ok: true, status: 200, revision: nextRev };
      } catch (err) {
        return {
          ok: false,
          status: 507,
          revision: prev?.revision ?? 0,
          error: err instanceof Error ? err.message : '本地存储写入失败',
        };
      }
    },

    async loadHistory(roomPath, histOpts): Promise<RoomHistoryMeta[]> {
      const norm = normalizeRoomPath(roomPath);
      const list = await storage.getHistory(norm);
      const targetNodeId = histOpts?.nodeId?.trim() || '';
      const filtered = targetNodeId
        ? list.filter((item, idx) => {
            const curr = extractNodeSnapshot(item.blueprint, targetNodeId);
            if (idx === 0) return curr !== null;
            const prev = extractNodeSnapshot(list[idx - 1].blueprint, targetNodeId);
            return JSON.stringify(curr) !== JSON.stringify(prev);
          })
        : list;
      return filtered
        .slice()
        .reverse()
        .map(({ blueprint: _omit, ...meta }) => meta);
    },

    async rollback(roomPath, version, rbOpts): Promise<RoomTransportRollbackResult> {
      const norm = normalizeRoomPath(roomPath);
      const list = await storage.getHistory(norm);
      const target = list.find((e) => e.version === version);
      if (!target) {
        const cur = await storage.getRoom(norm);
        return {
          ok: false,
          status: 404,
          revision: cur?.revision ?? 0,
          blueprint: null,
          error: `未找到历史版本 v${version}`,
        };
      }
      const prev = await storage.getRoom(norm);
      const nextRev = (prev?.revision ?? 0) + 1;
      try {
        await storage.setRoom(norm, { revision: nextRev, blueprint: target.blueprint });

        const nextVer = (list.length > 0 ? list[list.length - 1].version : 0) + 1;
        list.push({
          version: nextVer,
          ts: Date.now(),
          action: 'rollback',
          actor: rbOpts?.actor?.trim() || 'local',
          summary: `回档至 v${version}`,
          blueprint: target.blueprint,
        });
        await storage.setHistory(norm, list.length > maxHistory ? list.slice(list.length - maxHistory) : list);
      } catch (err) {
        return {
          ok: false,
          status: 507,
          revision: prev?.revision ?? 0,
          blueprint: null,
          error: err instanceof Error ? err.message : '本地存储写入失败',
        };
      }

      return {
        ok: true,
        status: 200,
        revision: nextRev,
        blueprint: target.blueprint,
      };
    },
  };
}

export function createDefaultRoomTransport(opts?: {
  hasBackend?: boolean;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  getHeaders?: () => Record<string, string>;
  storage?: LocalRoomStorageAdapter;
}): RoomTransport {
  if (opts?.hasBackend === false) {
    const defaultStorage =
      opts.storage ?? (typeof indexedDB !== 'undefined' ? createIndexedDbRoomStorage() : undefined);
    return createLocalRoomTransport({ storage: defaultStorage });
  }
  return createHttpRoomTransport({
    baseUrl: opts?.baseUrl,
    fetchImpl: opts?.fetchImpl,
    getHeaders: opts?.getHeaders,
  });
}
