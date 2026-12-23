/**
 * @file server/storage/unifiedStore.ts
 * @description 统一事务存储层（纯 Per-Room SQLite3 WAL + 全局 `meta.db` + 关系型实体拆表）。
 *
 * 彻底移除 `wal.jsonl` / `snapshot.json` 整房 JSON 与降级逻辑：
 * - 运行时要求 Node >= 22.5（内置 `node:sqlite`）或 `better-sqlite3`（或显式传入 `sqliteDbOpener`）；
 * - 若均不可用则直接抛错失败，绝不静默降级回整房 JSON / WAL-JSONL。
 */

import path from 'node:path';
import type { RoomPath } from '../../src/core/types';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../../src/core/sync/roomPath';
import type { RoomHistoryAction, RoomHistoryMeta } from '../../src/core/boundarySchemas';
import {
  createPerRoomSqliteStore,
  getMetaSqlitePath,
  getRoomSqlitePath,
  openNativeSqliteDatabase,
  type SqliteDbOpener,
} from './sqliteBackend';
import type {
  AtlasUnifiedStore,
  LegacyMigrationReport,
  RoomBlueprintStore,
  RoomBlueprintStoreRegistry,
  RoomEntityOp,
  StoredMemberRecord,
  StoredRoomRecord,
  UnifiedStorageDriverKind,
} from './storageTypes';

export type {
  AtlasUnifiedStore,
  LegacyMigrationReport,
  RoomBlueprintStore,
  RoomBlueprintStoreRegistry,
  RoomEntityOp,
  StoredMemberRecord,
  StoredRoomRecord,
  UnifiedStorageDriverKind,
};

export { getMetaSqlitePath, getRoomSqlitePath };

const SQLITE_REQUIRED_ERROR =
  'SQLite3 runtime required: run on Node.js >= 22.5 (built-in node:sqlite) or install better-sqlite3. WAL-JSONL fallback has been removed.';

/**
 * 探测当前运行时可用的原生 SQLite3 驱动；若均不可用直接抛错（无降级）。
 */
export async function detectStorageDriver(): Promise<UnifiedStorageDriverKind> {
  if (String(process.env.ATLAS_SQLITE_DRIVER_MODULE || '').trim()) {
    return 'sqlite-native';
  }
  try {
    const modName = 'node:sqlite';
    const mod = (await import(/* @vite-ignore */ modName)) as { DatabaseSync?: unknown };
    if (typeof mod?.DatabaseSync === 'function') {
      return 'sqlite-node';
    }
  } catch {
    // Node < 22.5 无内置 node:sqlite，继续探测 better-sqlite3
  }
  try {
    const modName = 'better-sqlite3';
    const mod = (await import(/* @vite-ignore */ modName)) as { default?: unknown };
    if (typeof mod?.default === 'function') {
      return 'sqlite-native';
    }
  } catch {
    // unavailable
  }
  throw new Error(SQLITE_REQUIRED_ERROR);
}

/**
 * 创建统一事务存储实例（纯按房间分 SQLite3 WAL 库 + 全局 `meta.db` + 关系型拆表 + 有界 LRU 连接池）。
 */
export function createAtlasUnifiedStore(
  dataDir: string,
  opts?: {
    maxLoadedRooms?: number;
    sqliteDbOpener?: SqliteDbOpener;
  }
): AtlasUnifiedStore {
  const resolvedDir = path.resolve(dataDir);
  const maxOpenRoomDbs = Math.max(1, Math.floor(opts?.maxLoadedRooms ?? 64));

  let delegate: AtlasUnifiedStore | null = null;
  let initPromise: Promise<AtlasUnifiedStore> | null = null;
  let driverKind: UnifiedStorageDriverKind = 'sqlite-node';

  const ensureDelegate = async (): Promise<AtlasUnifiedStore> => {
    if (delegate) return delegate;
    if (!initPromise) {
      initPromise = (async () => {
        if (opts?.sqliteDbOpener) {
          driverKind = 'sqlite-native';
          const store = createPerRoomSqliteStore(resolvedDir, opts.sqliteDbOpener, driverKind, {
            maxOpenRoomDbs,
          });
          await store.ready();
          delegate = store;
          return store;
        }
        const detected = await detectStorageDriver();
        driverKind = detected;
        const opener: SqliteDbOpener = async (dbPath) => {
          const opened = await openNativeSqliteDatabase(dbPath, detected);
          if (!opened) {
            throw new Error(SQLITE_REQUIRED_ERROR);
          }
          driverKind = opened.driver;
          return opened.db;
        };
        const store = createPerRoomSqliteStore(resolvedDir, opener, detected, { maxOpenRoomDbs });
        await store.ready();
        delegate = store;
        return store;
      })().finally(() => {
        initPromise = null;
      });
    }
    return initPromise;
  };

  return {
    get driver() {
      return delegate ? delegate.driver : driverKind;
    },
    get dataDir() {
      return resolvedDir;
    },
    async ready() {
      await ensureDelegate();
    },
    loadedRoomCount() {
      return delegate ? delegate.loadedRoomCount() : 0;
    },
    async getRoom(roomPath) {
      return (await ensureDelegate()).getRoom(roomPath);
    },
    async putRoom(roomPath, blueprint) {
      return (await ensureDelegate()).putRoom(roomPath, blueprint);
    },
    async applyEntityOps(roomPath, ops) {
      return (await ensureDelegate()).applyEntityOps(roomPath, ops);
    },
    async listRooms() {
      return (await ensureDelegate()).listRooms();
    },
    async appendHistory(roomPath, action, hOpts) {
      return (await ensureDelegate()).appendHistory(roomPath, action, hOpts);
    },
    async listHistory(roomPath, hOpts) {
      return (await ensureDelegate()).listHistory(roomPath, hOpts);
    },
    async getHistoryEntry(roomPath, version) {
      return (await ensureDelegate()).getHistoryEntry(roomPath, version);
    },
    async listMembers() {
      return (await ensureDelegate()).listMembers();
    },
    async putMember(member) {
      return (await ensureDelegate()).putMember(member);
    },
    async deleteMember(memberId) {
      return (await ensureDelegate()).deleteMember(memberId);
    },
    async migrateLegacyJson(legacyDataDir) {
      return (await ensureDelegate()).migrateLegacyJson(legacyDataDir);
    },
    async compact() {
      return (await ensureDelegate()).compact();
    },
    async flush() {
      if (delegate) await delegate.flush();
    },
    async close() {
      if (delegate) {
        await delegate.close();
        delegate = null;
      }
    },
  };
}

/**
 * 将统一 SQLite3 存储引擎适配为标准 `RoomBlueprintStore` 接口。
 */
export function createUnifiedRoomBlueprintStore(
  engine: AtlasUnifiedStore,
  roomPath: RoomPath
): RoomBlueprintStore {
  const norm = normalizeRoomPath(roomPath);
  let inFlightWrites = 0;

  return {
    hasInFlightWrites: () => inFlightWrites > 0,
    async readRevision() {
      const rec = await engine.getRoom(norm);
      return rec?.revision ?? 1;
    },
    async writeRevision(_rev: number) {
      // revision 由 putRoom / applyEntityOps 在事务内原子递增
    },
    async readBlueprint() {
      const rec = await engine.getRoom(norm);
      return rec?.blueprint ?? null;
    },
    async writeBlueprint(bp: unknown) {
      inFlightWrites += 1;
      try {
        await engine.putRoom(norm, bp);
        return true;
      } finally {
        inFlightWrites = Math.max(0, inFlightWrites - 1);
      }
    },
    async applyEntityOps(ops: RoomEntityOp[]) {
      inFlightWrites += 1;
      try {
        const rec = await engine.applyEntityOps(norm, ops);
        return rec.revision;
      } finally {
        inFlightWrites = Math.max(0, inFlightWrites - 1);
      }
    },
    async recordHistory(action: RoomHistoryAction, hOpts?: { actor?: string; summary?: string; blueprint?: unknown }) {
      const entry = await engine.appendHistory(norm, action, hOpts);
      if (!entry) return null;
      return {
        version: entry.version,
        ts: entry.ts,
        action: entry.action,
        actor: entry.actor,
        summary: entry.summary,
      };
    },
    async listHistory(hOpts?: { nodeId?: string }): Promise<RoomHistoryMeta[]> {
      return engine.listHistory(norm, hOpts);
    },
    async rollbackToVersion(version: number, actor = 'system') {
      const target = await engine.getHistoryEntry(norm, version);
      if (!target) {
        return { ok: false, revision: await this.readRevision(), blueprint: null, error: `未找到历史版本 v${version}` };
      }
      const rec = await engine.putRoom(norm, target.blueprint);
      const entry = await this.recordHistory('rollback', {
        actor,
        summary: `回滚至版本 v${version}`,
        blueprint: target.blueprint,
      });
      return {
        ok: true,
        revision: rec.revision,
        blueprint: target.blueprint,
        entry: entry ?? undefined,
      };
    },
    async rollbackNodeToVersion(
      nodeId: string,
      version: number,
      opts?: { fields?: string[]; actor?: string }
    ) {
      const target = await engine.getHistoryEntry(norm, version);
      if (!target) {
        return { ok: false, revision: await this.readRevision(), blueprint: null, error: `未找到历史版本 v${version}` };
      }
      const targetBp = target.blueprint as { nodes?: Record<string, Record<string, unknown>> } | null;
      const historicalNode = targetBp?.nodes?.[nodeId];
      if (!historicalNode || typeof historicalNode !== 'object') {
        return {
          ok: false,
          revision: await this.readRevision(),
          blueprint: null,
          error: `历史版本 v${version} 中不存在卡片 ${nodeId}`,
        };
      }
      const currentRec = await engine.getRoom(norm);
      const currentBp = (currentRec?.blueprint ?? { version: 1, nodes: {}, annotations: {}, edges: {} }) as {
        version?: number;
        nodes?: Record<string, Record<string, unknown>>;
        annotations?: Record<string, unknown>;
        edges?: Record<string, unknown>;
      };
      const existingNode = currentBp.nodes?.[nodeId];
      const allowedFields = Array.isArray(opts?.fields) && opts.fields.length > 0
        ? new Set(opts.fields.map((f) => String(f).trim()).filter(Boolean))
        : null;
      let restoredNode: Record<string, unknown>;
      if (allowedFields && existingNode) {
        restoredNode = { ...existingNode };
        for (const field of allowedFields) {
          if (field === 'id') continue;
          if (field in historicalNode) {
            restoredNode[field] = historicalNode[field];
          } else {
            delete restoredNode[field];
          }
        }
        restoredNode.rev = Number(existingNode.rev ?? 1) + 1;
      } else {
        restoredNode = {
          ...historicalNode,
          rev: Math.max(Number(existingNode?.rev ?? 0), Number(historicalNode.rev ?? 0)) + 1,
        };
      }
      const nextBp = {
        ...currentBp,
        nodes: {
          ...(currentBp.nodes ?? {}),
          [nodeId]: restoredNode,
        },
      };
      const rec = await engine.putRoom(norm, nextBp);
      const actor = opts?.actor || 'system';
      const fieldDesc = allowedFields ? ` (${Array.from(allowedFields).join(',')})` : '';
      const entry = await this.recordHistory('rollback', {
        actor,
        summary: `单卡片局部回退: ${nodeId}${fieldDesc} -> v${version}`,
        blueprint: nextBp,
      });
      return {
        ok: true,
        revision: rec.revision,
        blueprint: nextBp,
        node: restoredNode,
        entry: entry ?? undefined,
      };
    },
  };
}

/**
 * 创建基于纯 SQLite3 统一存储引擎的房间注册表。
 */
export function createUnifiedRoomBlueprintRegistry(
  dataDir: string,
  opts?: { maxLoadedRooms?: number; sqliteDbOpener?: SqliteDbOpener }
): RoomBlueprintStoreRegistry & {
  engine: AtlasUnifiedStore;
  ready: () => Promise<void>;
  listPersistedRooms: () => Promise<string[]>;
  close: () => Promise<void>;
} {
  const engine = createAtlasUnifiedStore(dataDir, opts);
  const cache = new Map<RoomPath, RoomBlueprintStore>();
  let migrationDone = false;
  let migrationPromise: Promise<void> | null = null;

  const ensureMigrated = async (): Promise<void> => {
    if (migrationDone) return;
    if (!migrationPromise) {
      migrationPromise = (async () => {
        await engine.ready();
        await engine.migrateLegacyJson(dataDir);
        migrationDone = true;
      })().finally(() => {
        migrationPromise = null;
      });
    }
    await migrationPromise;
  };

  return {
    engine,
    ready: ensureMigrated,
    getStore(roomPath?: string): RoomBlueprintStore {
      const norm = normalizeRoomPath(roomPath || DEFAULT_ROOM_PATH);
      const existing = cache.get(norm);
      if (existing) return existing;
      const base = createUnifiedRoomBlueprintStore(engine, norm);
      const wrapped: RoomBlueprintStore = {
        hasInFlightWrites: base.hasInFlightWrites,
        async readRevision() {
          await ensureMigrated();
          return base.readRevision();
        },
        async writeRevision(rev: number) {
          await ensureMigrated();
          return base.writeRevision(rev);
        },
        async readBlueprint() {
          await ensureMigrated();
          return base.readBlueprint();
        },
        async writeBlueprint(bp: unknown) {
          await ensureMigrated();
          return base.writeBlueprint(bp);
        },
        async applyEntityOps(ops: RoomEntityOp[]) {
          await ensureMigrated();
          return base.applyEntityOps ? base.applyEntityOps(ops) : base.readRevision();
        },
        async recordHistory(action, hOpts) {
          await ensureMigrated();
          return base.recordHistory(action, hOpts);
        },
        async listHistory(hOpts) {
          await ensureMigrated();
          return base.listHistory(hOpts);
        },
        async rollbackToVersion(version, actor) {
          await ensureMigrated();
          return base.rollbackToVersion(version, actor);
        },
        async rollbackNodeToVersion(nodeId, version, rOpts) {
          await ensureMigrated();
          return base.rollbackNodeToVersion!(nodeId, version, rOpts);
        },
      };
      cache.set(norm, wrapped);
      return wrapped;
    },
    cachedCount(): number {
      return cache.size;
    },
    async listPersistedRooms(): Promise<string[]> {
      await ensureMigrated();
      return engine.listRooms();
    },
    async close(): Promise<void> {
      await engine.close();
    },
  };
}
