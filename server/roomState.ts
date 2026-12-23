/**
 * @file server/roomState.ts
 * @description 服务端房间内存 CRDT 状态机（与前端 `src/core/sync/crdt.ts` 同源 LWW 裁决规则）。
 * 从 `roomServer.ts` 拆离，使房间状态裁决与 WebSocket 传输/心跳/防抖持久化职责正交。
 */

import { isPlainRecord, isVersionedRecord, type VersionedRecord } from '../src/core/boundarySchemas';
import { beats, mergeRecordFieldsLWW } from '../src/core/sync/crdt';

/** 三大集合，与 BaseBlueprint 的 nodes / annotations / edges 对应。 */
export const ROOM_COLLECTIONS = ['nodes', 'annotations', 'edges'] as const;
export type RoomCollection = (typeof ROOM_COLLECTIONS)[number];

/** 每个集合最多允许的记录数，防止恶意帧无限膨胀。 */
export const MAX_RECORDS_PER_COLLECTION = 5000;
/** 删除墓碑保留时长与每集合上限，防止离线旧快照复活已删节点。 */
export const TOMBSTONE_TTL_MS = 10 * 60_000;
export const MAX_TOMBSTONES_PER_COLLECTION = 5000;

interface TombstoneEntry {
  rev: number;
  cid: string;
  deletedAt: number;
  [k: string]: unknown;
}

/** 房间状态：三个按 id 索引的 CRDT 集合与删除墓碑表。 */
export class RoomState {
  private readonly data: Record<RoomCollection, Map<string, VersionedRecord>> = {
    nodes: new Map(),
    annotations: new Map(),
    edges: new Map(),
  };
  private readonly tombstones: Record<RoomCollection, Map<string, TombstoneEntry>> = {
    nodes: new Map(),
    annotations: new Map(),
    edges: new Map(),
  };

  upsert(kind: RoomCollection, rec: VersionedRecord): boolean {
    const bucket = this.data[kind];
    const tombs = this.tombstones[kind];
    const id = rec.id;
    const tomb = tombs.get(id);
    if (tomb) {
      if (!beats(rec, tomb)) return false;
      tombs.delete(id);
    }
    const existing = bucket.get(id);
    if (!existing) {
      if (bucket.size >= MAX_RECORDS_PER_COLLECTION) return false;
      bucket.set(id, rec);
      return true;
    }
    // 直接复用客户端同源的 mergeRecordFieldsLWW，彻底消除两端字段级 CRDT 裁决分歧
    const res = mergeRecordFieldsLWW(existing, rec);
    if (!res.changed) return false;
    bucket.set(id, res.merged);
    return true;
  }

  remove(
    kind: RoomCollection,
    id: string,
    meta?: { rev?: number; cid?: string }
  ): { removed: boolean; rev: number; cid: string } {
    const bucket = this.data[kind];
    const tombs = this.tombstones[kind];
    const existing = bucket.get(id);
    const prevTomb = tombs.get(id);
    const baseRev = Math.max(Number(existing?.rev) || 0, prevTomb?.rev ?? 0);
    // 强制使用服务端单调递增 rev（忽略不可信客户端 msg.rev），防止恶意客户端用未来 rev 压制后续合法写入
    const nextTomb: TombstoneEntry = {
      rev: baseRev + 1,
      cid: typeof meta?.cid === 'string' && meta.cid ? meta.cid : '\uffff',
      deletedAt: Date.now(),
    };
    tombs.delete(id);
    tombs.set(id, nextTomb);
    while (tombs.size > MAX_TOMBSTONES_PER_COLLECTION) {
      const oldestId = tombs.keys().next().value;
      if (oldestId === undefined) break;
      tombs.delete(oldestId);
    }
    const removed = bucket.delete(id);
    return { removed, rev: nextTomb.rev, cid: nextTomb.cid };
  }

  pruneTombstones(now = Date.now(), ttlMs = TOMBSTONE_TTL_MS): void {
    for (const kind of ROOM_COLLECTIONS) {
      const tombs = this.tombstones[kind];
      for (const [id, entry] of tombs.entries()) {
        if (now - entry.deletedAt > ttlMs) {
          tombs.delete(id);
        }
      }
    }
  }

  replaceSnapshot(bp: Record<string, unknown>): void {
    for (const kind of ROOM_COLLECTIONS) {
      this.data[kind].clear();
      this.tombstones[kind].clear();
      const col = bp[kind];
      if (!isPlainRecord(col)) continue;
      for (const rec of Object.values(col)) {
        if (isVersionedRecord(rec)) this.upsert(kind, rec);
      }
    }
  }

  get(kind: RoomCollection, id: string): VersionedRecord | undefined {
    return this.data[kind].get(id);
  }

  snapshot(): Record<RoomCollection, Record<string, VersionedRecord>> {
    const out: Record<RoomCollection, Record<string, VersionedRecord>> = {
      nodes: Object.create(null),
      annotations: Object.create(null),
      edges: Object.create(null),
    };
    for (const kind of ROOM_COLLECTIONS) {
      for (const [id, rec] of this.data[kind]) out[kind][id] = rec;
    }
    return out;
  }

  get size(): number {
    return this.data.nodes.size + this.data.annotations.size + this.data.edges.size;
  }
}
