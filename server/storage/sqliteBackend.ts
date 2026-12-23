/**
 * @file server/storage/sqliteBackend.ts
 * @description 纯原生 SQLite3 WAL 后端（按房间分库 Per-Room SQLite + 全局 `meta.db` + Per-Component 关系表）。
 *
 * 磁盘布局（全库零 `*_json` 大字段、零 `wal.jsonl`、零降级）：
 * - `<dataDir>/unified-store/meta.db`：`room_index`、`room_members`、`room_member_rooms`、`meta`；
 * - `<dataDir>/unified-store/rooms/<roomFileKey>.sqlite`：每个房间独占一个 SQLite WAL 库，
 *   按组件拆分为 `room_meta`、`room_meta_attrs`、`room_cordis_plugins`、`room_cordis_plugin_config`、
 *   `nodes`、`node_ports`、`node_buttons`、`node_blocks`、`node_block_props`、`node_vars`、`node_workflow`、`node_extra_attrs`、
 *   `annotations`、`annotation_acl`、`annotation_extra_attrs`、`edges`、`edge_control_points`、`edge_extra_attrs`、
 *   `entity_field_revs`、`room_history`、`room_history_fields`。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { RoomPath } from '../../src/core/types';
import { normalizeRoomPath } from '../../src/core/sync/roomPath';
import {
  isPlainRecord,
  parsePersistedBlueprintFile,
  parsePersistedHistoryList,
  type RoomHistoryAction,
  type RoomHistoryEntry,
  type RoomHistoryMeta,
} from '../../src/core/boundarySchemas';
import { roomPathToFileKey, summarizeNodeDiff } from './storageUtils';
import type {
  AtlasUnifiedStore,
  LegacyMigrationReport,
  StoredMemberRecord,
  StoredRoomRecord,
  UnifiedStorageDriverKind,
} from './storageTypes';
import {
  assembleBlueprintFromHistoryFields,
  decodeTypedVal,
  decomposeBlueprintToHistoryFields,
  deleteAnnotationRelational,
  deleteEdgeRelational,
  deleteNodeRelational,
  readBlueprintRelational,
  upsertAnnotationRelational,
  upsertEdgeRelational,
  upsertNodeRelational,
  writeRoomEnvelopeRelational,
  type MinimalSqliteDatabase,
  type MinimalSqliteStatement,
} from './sqliteRelationalCodec';

export type { MinimalSqliteDatabase, MinimalSqliteStatement };

/** 全局 `meta.db` DDL（零 `rooms_json` 列：成员房间权限拆表至 `room_member_rooms`）。 */
export const SQLITE_META_SCHEMA_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS room_index (
  room_path TEXT PRIMARY KEY,
  file_key TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  member_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  token_version INTEGER NOT NULL,
  revoked INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_member_rooms (
  member_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  room_pattern TEXT NOT NULL,
  PRIMARY KEY (member_id, seq)
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`.trim();

/**
 * 单房间 `<roomFileKey>.sqlite` Per-Component 关系型 DDL（全库零 `*_json` 列）：
 */
export const SQLITE_ROOM_SCHEMA_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS room_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  room_path TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  bp_version INTEGER NOT NULL DEFAULT 1,
  chunk_size INTEGER NOT NULL DEFAULT 512
);

CREATE TABLE IF NOT EXISTS room_meta_attrs (
  attr_key TEXT PRIMARY KEY,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_cordis_plugins (
  seq INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  enabled INTEGER
);

CREATE TABLE IF NOT EXISTS room_cordis_plugin_config (
  plugin_seq INTEGER NOT NULL,
  cfg_key TEXT NOT NULL,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL,
  PRIMARY KEY (plugin_seq, cfg_key)
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  x REAL,
  y REAL,
  width REAL,
  height REAL,
  title TEXT,
  body TEXT,
  category TEXT,
  color TEXT,
  script TEXT,
  locked INTEGER,
  data_locked INTEGER,
  dangling_plug INTEGER,
  single_edge_per_port INTEGER,
  rev INTEGER NOT NULL DEFAULT 0,
  cid TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS node_ports (
  node_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  seq INTEGER NOT NULL,
  port_id TEXT NOT NULL,
  label TEXT,
  PRIMARY KEY (node_id, direction, seq)
);

CREATE TABLE IF NOT EXISTS node_buttons (
  node_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  button_id TEXT NOT NULL,
  label TEXT NOT NULL,
  variant TEXT,
  action_type TEXT NOT NULL,
  code TEXT,
  proxy_url TEXT,
  proxy_method TEXT,
  proxy_body TEXT,
  use_proxy INTEGER,
  PRIMARY KEY (node_id, seq)
);

CREATE TABLE IF NOT EXISTS node_blocks (
  node_id TEXT NOT NULL,
  row_idx INTEGER NOT NULL,
  col_idx INTEGER NOT NULL,
  is_row_array INTEGER NOT NULL DEFAULT 0,
  block_id TEXT,
  block_type TEXT NOT NULL,
  PRIMARY KEY (node_id, row_idx, col_idx)
);

CREATE TABLE IF NOT EXISTS node_block_props (
  node_id TEXT NOT NULL,
  row_idx INTEGER NOT NULL,
  col_idx INTEGER NOT NULL,
  prop_key TEXT NOT NULL,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL,
  PRIMARY KEY (node_id, row_idx, col_idx, prop_key)
);

CREATE TABLE IF NOT EXISTS node_vars (
  node_id TEXT NOT NULL,
  var_key TEXT NOT NULL,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL,
  PRIMARY KEY (node_id, var_key)
);

CREATE TABLE IF NOT EXISTS node_workflow (
  node_id TEXT NOT NULL,
  field_key TEXT NOT NULL,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL,
  PRIMARY KEY (node_id, field_key)
);

CREATE TABLE IF NOT EXISTS node_extra_attrs (
  node_id TEXT NOT NULL,
  attr_key TEXT NOT NULL,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL,
  PRIMARY KEY (node_id, attr_key)
);

CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  kind TEXT,
  x REAL,
  y REAL,
  width REAL,
  height REAL,
  text TEXT,
  font_size REAL,
  color TEXT,
  bg_color TEXT,
  bg_opacity REAL,
  shape TEXT,
  image_url TEXT,
  weight TEXT,
  non_interactive INTEGER,
  rev INTEGER NOT NULL DEFAULT 0,
  cid TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS annotation_acl (
  annotation_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  can_read INTEGER,
  can_write INTEGER,
  can_run INTEGER,
  PRIMARY KEY (annotation_id, subject)
);

CREATE TABLE IF NOT EXISTS annotation_extra_attrs (
  annotation_id TEXT NOT NULL,
  attr_key TEXT NOT NULL,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL,
  PRIMARY KEY (annotation_id, attr_key)
);

CREATE TABLE IF NOT EXISTS edges (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  source_handle TEXT,
  target_handle TEXT,
  name TEXT,
  label TEXT,
  dangling INTEGER,
  dangling_end TEXT,
  color TEXT,
  dashed INTEGER,
  stroke_style TEXT,
  stroke_width REAL,
  path_type TEXT,
  animated INTEGER,
  bidirectional INTEGER,
  rev INTEGER NOT NULL DEFAULT 0,
  cid TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS edge_control_points (
  edge_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL,
  PRIMARY KEY (edge_id, seq)
);

CREATE TABLE IF NOT EXISTS edge_extra_attrs (
  edge_id TEXT NOT NULL,
  attr_key TEXT NOT NULL,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL,
  PRIMARY KEY (edge_id, attr_key)
);

CREATE TABLE IF NOT EXISTS entity_field_revs (
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('node', 'annotation', 'edge')),
  entity_id TEXT NOT NULL,
  field_name TEXT NOT NULL,
  rev INTEGER NOT NULL,
  cid TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (entity_kind, entity_id, field_name)
);

CREATE TABLE IF NOT EXISTS room_history (
  version INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  summary TEXT NOT NULL,
  bp_version INTEGER NOT NULL DEFAULT 1,
  chunk_size INTEGER NOT NULL DEFAULT 512,
  fingerprint TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS room_history_fields (
  version INTEGER NOT NULL,
  entity_kind TEXT NOT NULL CHECK (entity_kind IN ('meta', 'plugin', 'node', 'annotation', 'edge')),
  entity_id TEXT NOT NULL,
  field_path TEXT NOT NULL,
  val_type TEXT NOT NULL,
  val_text TEXT NOT NULL,
  PRIMARY KEY (version, entity_kind, entity_id, field_path)
);

CREATE INDEX IF NOT EXISTS idx_room_history_fields_entity
  ON room_history_fields(entity_kind, entity_id, version);
`.trim();

export type SqliteDbOpener = (dbPath: string) => Promise<MinimalSqliteDatabase>;

const DEFAULT_MAX_OPEN_ROOM_DBS = 64;
const DEFAULT_MAX_HISTORY = 50;

export function getMetaSqlitePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), 'unified-store', 'meta.db');
}

export function getRoomSqlitePath(dataDir: string, roomPath: RoomPath): string {
  const norm = normalizeRoomPath(roomPath);
  const fileKey = roomPathToFileKey(norm);
  return path.join(path.resolve(dataDir), 'unified-store', 'rooms', `${fileKey}.sqlite`);
}

/**
 * 动态打开原生 SQLite3 数据库（优先 Node 22.5+ 内置 `node:sqlite`，其次 `better-sqlite3`）。
 * 若设置 `ATLAS_SQLITE_DRIVER_MODULE`（如自定义/测试 SQLite3 驱动模块），优先加载该模块。
 */
export async function openNativeSqliteDatabase(
  dbPath: string,
  preferred?: UnifiedStorageDriverKind
): Promise<{ db: MinimalSqliteDatabase; driver: UnifiedStorageDriverKind } | null> {
  await fs.mkdir(path.dirname(dbPath), { recursive: true });

  const customMod = String(process.env.ATLAS_SQLITE_DRIVER_MODULE || '').trim();
  if (customMod) {
    const specifier =
      customMod.startsWith('file://') || !customMod.includes(path.sep)
        ? customMod
        : pathToFileURL(path.resolve(customMod)).href;
    const mod = (await import(/* @vite-ignore */ specifier)) as {
      openSqliteDatabase?: (p: string) => Promise<MinimalSqliteDatabase> | MinimalSqliteDatabase;
    };
    if (typeof mod?.openSqliteDatabase === 'function') {
      const db = await mod.openSqliteDatabase(dbPath);
      return { db, driver: 'sqlite-native' };
    }
    throw new Error(`ATLAS_SQLITE_DRIVER_MODULE (${customMod}) must export openSqliteDatabase(dbPath).`);
  }

  if (!preferred || preferred === 'sqlite-node') {
    try {
      const modName = 'node:sqlite';
      const mod = (await import(/* @vite-ignore */ modName)) as {
        DatabaseSync?: new (filename: string) => MinimalSqliteDatabase;
      };
      if (typeof mod?.DatabaseSync === 'function') {
        return { db: new mod.DatabaseSync(dbPath), driver: 'sqlite-node' };
      }
    } catch {
      // Node < 22.5 无内置 node:sqlite，继续尝试 better-sqlite3
    }
  }

  try {
    const modName = 'better-sqlite3';
    const mod = (await import(/* @vite-ignore */ modName)) as {
      default?: new (filename: string) => MinimalSqliteDatabase;
    };
    if (typeof mod?.default === 'function') {
      return { db: new mod.default(dbPath), driver: 'sqlite-native' };
    }
  } catch {
    // unavailable
  }

  return null;
}

function runInTransaction<T>(db: MinimalSqliteDatabase, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

function readCurrentRoomRecord(db: MinimalSqliteDatabase, norm: RoomPath): StoredRoomRecord | null {
  const metaRow = db
    .prepare('SELECT room_path, revision, updated_at, bp_version, chunk_size FROM room_meta WHERE id = 1')
    .get();
  if (!metaRow) return null;
  const blueprint = readBlueprintRelational(
    db,
    Number(metaRow.bp_version ?? 1),
    Number(metaRow.chunk_size ?? 512)
  );
  return {
    roomPath: normalizeRoomPath(String(metaRow.room_path || norm)),
    revision: Number(metaRow.revision) || 1,
    updatedAt: String(metaRow.updated_at || new Date().toISOString()),
    blueprint,
  };
}

function syncFullBlueprintRelational(
  db: MinimalSqliteDatabase,
  blueprint: unknown,
  now: string
): { bpVersion: number; chunkSize: number } {
  const src = isPlainRecord(blueprint) ? blueprint : {};
  const { bpVersion, chunkSize } = writeRoomEnvelopeRelational(db, src);

  // Sync nodes
  const nextNodes = isPlainRecord(src.nodes) ? src.nodes : {};
  const existingNodeIds = new Set(
    db.prepare('SELECT id FROM nodes').all().map((r) => String(r.id))
  );
  for (const oldId of existingNodeIds) {
    if (!Object.prototype.hasOwnProperty.call(nextNodes, oldId)) {
      deleteNodeRelational(db, oldId);
    }
  }
  for (const [id, rec] of Object.entries(nextNodes)) {
    if (!isPlainRecord(rec)) continue;
    upsertNodeRelational(db, id, rec, now);
  }

  // Sync annotations
  const nextAnns = isPlainRecord(src.annotations) ? src.annotations : {};
  const existingAnnIds = new Set(
    db.prepare('SELECT id FROM annotations').all().map((r) => String(r.id))
  );
  for (const oldId of existingAnnIds) {
    if (!Object.prototype.hasOwnProperty.call(nextAnns, oldId)) {
      deleteAnnotationRelational(db, oldId);
    }
  }
  for (const [id, rec] of Object.entries(nextAnns)) {
    if (!isPlainRecord(rec)) continue;
    upsertAnnotationRelational(db, id, rec, now);
  }

  // Sync edges
  const nextEdges = isPlainRecord(src.edges) ? src.edges : {};
  const existingEdgeIds = new Set(
    db.prepare('SELECT id FROM edges').all().map((r) => String(r.id))
  );
  for (const oldId of existingEdgeIds) {
    if (!Object.prototype.hasOwnProperty.call(nextEdges, oldId)) {
      deleteEdgeRelational(db, oldId);
    }
  }
  for (const [id, rec] of Object.entries(nextEdges)) {
    if (!isPlainRecord(rec)) continue;
    upsertEdgeRelational(db, id, rec, now);
  }

  return { bpVersion, chunkSize };
}

/**
 * 创建「按房间分 SQLite 库 + 全局 `meta.db` + Per-Component 关系型拆表」的统一存储引擎。
 */
export function createPerRoomSqliteStore(
  dataDir: string,
  openDb: SqliteDbOpener,
  driver: UnifiedStorageDriverKind,
  opts?: { maxOpenRoomDbs?: number }
): AtlasUnifiedStore {
  const resolvedDir = path.resolve(dataDir);
  const metaDbPath = getMetaSqlitePath(resolvedDir);
  const roomsDir = path.join(resolvedDir, 'unified-store', 'rooms');
  const maxOpenRoomDbs = Math.max(1, Math.floor(opts?.maxOpenRoomDbs ?? DEFAULT_MAX_OPEN_ROOM_DBS));

  let metaDb: MinimalSqliteDatabase | null = null;
  let metaInitPromise: Promise<MinimalSqliteDatabase> | null = null;
  const openRoomDbs = new Map<RoomPath, MinimalSqliteDatabase>();
  const openingRoomDbs = new Map<RoomPath, Promise<MinimalSqliteDatabase>>();

  const ensureMetaDb = async (): Promise<MinimalSqliteDatabase> => {
    if (metaDb) return metaDb;
    if (!metaInitPromise) {
      metaInitPromise = (async () => {
        await fs.mkdir(roomsDir, { recursive: true });
        const db = await openDb(metaDbPath);
        db.exec(SQLITE_META_SCHEMA_DDL);
        metaDb = db;
        return db;
      })().finally(() => {
        metaInitPromise = null;
      });
    }
    return metaInitPromise;
  };

  const evictIdleRoomDbsIfNeeded = (pinRoom?: RoomPath): void => {
    if (openRoomDbs.size <= maxOpenRoomDbs) return;
    for (const [candidate, db] of openRoomDbs.entries()) {
      if (openRoomDbs.size <= maxOpenRoomDbs) break;
      if (candidate === pinRoom) continue;
      if (openingRoomDbs.has(candidate)) continue;
      openRoomDbs.delete(candidate);
      try {
        db.close();
      } catch {
        // ignore close error on eviction
      }
    }
  };

  const ensureRoomDb = async (norm: RoomPath): Promise<MinimalSqliteDatabase> => {
    const existing = openRoomDbs.get(norm);
    if (existing) {
      openRoomDbs.delete(norm);
      openRoomDbs.set(norm, existing);
      return existing;
    }
    let pending = openingRoomDbs.get(norm);
    if (!pending) {
      pending = (async () => {
        const roomDbPath = getRoomSqlitePath(resolvedDir, norm);
        await fs.mkdir(path.dirname(roomDbPath), { recursive: true });
        const db = await openDb(roomDbPath);
        db.exec(SQLITE_ROOM_SCHEMA_DDL);
        openRoomDbs.set(norm, db);
        evictIdleRoomDbsIfNeeded(norm);
        return db;
      })().finally(() => {
        openingRoomDbs.delete(norm);
      });
      openingRoomDbs.set(norm, pending);
    }
    return pending;
  };

  const touchRoomIndex = (mdb: MinimalSqliteDatabase, norm: RoomPath, updatedAt: string): void => {
    mdb
      .prepare('INSERT OR REPLACE INTO room_index (room_path, file_key, updated_at) VALUES (?, ?, ?)')
      .run(norm, roomPathToFileKey(norm), updatedAt);
  };

  return {
    get driver() {
      return driver;
    },
    get dataDir() {
      return resolvedDir;
    },
    async ready() {
      await ensureMetaDb();
    },
    loadedRoomCount() {
      return openRoomDbs.size;
    },
    async getRoom(roomPath) {
      const mdb = await ensureMetaDb();
      const norm = normalizeRoomPath(roomPath);
      const indexed = mdb.prepare('SELECT room_path FROM room_index WHERE room_path = ?').get(norm);
      if (!indexed) {
        const candidatePath = getRoomSqlitePath(resolvedDir, norm);
        try {
          await fs.access(candidatePath);
        } catch {
          return null;
        }
      }
      const rdb = await ensureRoomDb(norm);
      const record = readCurrentRoomRecord(rdb, norm);
      if (record && !indexed) {
        touchRoomIndex(mdb, norm, record.updatedAt);
      }
      return record;
    },
    async putRoom(roomPath, blueprint) {
      const mdb = await ensureMetaDb();
      const norm = normalizeRoomPath(roomPath);
      const rdb = await ensureRoomDb(norm);
      const now = new Date().toISOString();

      const revision = runInTransaction(rdb, () => {
        const prev = rdb.prepare('SELECT revision FROM room_meta WHERE id = 1').get();
        const nextRev = prev ? Number(prev.revision) + 1 : 2;
        const { bpVersion, chunkSize } = syncFullBlueprintRelational(rdb, blueprint, now);
        rdb
          .prepare(
            'INSERT OR REPLACE INTO room_meta (id, room_path, revision, updated_at, bp_version, chunk_size) VALUES (1, ?, ?, ?, ?, ?)'
          )
          .run(norm, nextRev, now, bpVersion, chunkSize);
        return nextRev;
      });

      touchRoomIndex(mdb, norm, now);
      return {
        roomPath: norm,
        revision,
        updatedAt: now,
        blueprint,
      };
    },
    async applyEntityOps(roomPath, ops) {
      const mdb = await ensureMetaDb();
      const norm = normalizeRoomPath(roomPath);
      const rdb = await ensureRoomDb(norm);
      const now = new Date().toISOString();

      const revision = runInTransaction(rdb, () => {
        const prev = rdb.prepare('SELECT revision, bp_version, chunk_size FROM room_meta WHERE id = 1').get();
        const nextRev = prev ? Number(prev.revision) + 1 : 2;
        const bpVersion = prev ? Number(prev.bp_version ?? 1) : 1;
        const chunkSize = prev ? Number(prev.chunk_size ?? 512) : 512;

        for (const op of ops) {
          if (op.op === 'delete') {
            if (op.kind === 'node') deleteNodeRelational(rdb, op.id);
            else if (op.kind === 'annotation') deleteAnnotationRelational(rdb, op.id);
            else if (op.kind === 'edge') deleteEdgeRelational(rdb, op.id);
            continue;
          }
          if (op.kind === 'node') upsertNodeRelational(rdb, op.id, op.record, now);
          else if (op.kind === 'annotation') upsertAnnotationRelational(rdb, op.id, op.record, now);
          else if (op.kind === 'edge') upsertEdgeRelational(rdb, op.id, op.record, now);
        }

        rdb
          .prepare(
            'INSERT OR REPLACE INTO room_meta (id, room_path, revision, updated_at, bp_version, chunk_size) VALUES (1, ?, ?, ?, ?, ?)'
          )
          .run(norm, nextRev, now, bpVersion, chunkSize);
        return nextRev;
      });

      touchRoomIndex(mdb, norm, now);
      return {
        roomPath: norm,
        revision,
        updatedAt: now,
        blueprint: null,
      };
    },
    async listRooms() {
      const mdb = await ensureMetaDb();
      const rows = mdb.prepare('SELECT room_path FROM room_index ORDER BY room_path ASC').all();
      return rows.map((r) => normalizeRoomPath(String(r.room_path)));
    },
    async appendHistory(roomPath, action, opts) {
      const mdb = await ensureMetaDb();
      const norm = normalizeRoomPath(roomPath);
      const indexed = mdb.prepare('SELECT room_path FROM room_index WHERE room_path = ?').get(norm);
      if (!indexed && opts?.blueprint === undefined) {
        return null;
      }
      const rdb = await ensureRoomDb(norm);

      let resolvedBlueprint: unknown = opts?.blueprint;
      if (resolvedBlueprint === undefined) {
        const cur = readCurrentRoomRecord(rdb, norm);
        if (!cur) return null;
        resolvedBlueprint = cur.blueprint;
      }

      const decomposed = decomposeBlueprintToHistoryFields(resolvedBlueprint);
      const maxEntries = Math.max(1, opts?.maxEntries ?? DEFAULT_MAX_HISTORY);

      const created = runInTransaction(rdb, () => {
        const last = rdb
          .prepare('SELECT version, fingerprint FROM room_history ORDER BY version DESC LIMIT 1')
          .get();
        if (last && action !== 'rollback' && String(last.fingerprint || '') === decomposed.fingerprint) {
          return null;
        }
        const version = last ? Number(last.version) + 1 : 1;
        const ts = Date.now();
        const actor = (opts?.actor || 'system').trim().slice(0, 80) || 'system';
        const summary = (opts?.summary || action).trim().slice(0, 160) || action;

        rdb
          .prepare(
            'INSERT INTO room_history (version, ts, action, actor, summary, bp_version, chunk_size, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          )
          .run(version, ts, action, actor, summary, decomposed.bpVersion, decomposed.chunkSize, decomposed.fingerprint);

        const fieldStmt = rdb.prepare(
          'INSERT INTO room_history_fields (version, entity_kind, entity_id, field_path, val_type, val_text) VALUES (?, ?, ?, ?, ?, ?)'
        );
        for (const r of decomposed.rows) {
          fieldStmt.run(version, r.entityKind, r.entityId, r.fieldPath, r.valType, r.valText);
        }

        const totalRow = rdb.prepare('SELECT COUNT(*) AS cnt FROM room_history').get();
        const total = Number(totalRow?.cnt ?? 0);
        if (total > maxEntries) {
          const cutoffRow = rdb
            .prepare('SELECT version FROM room_history ORDER BY version DESC LIMIT 1 OFFSET ?')
            .get(maxEntries - 1);
          if (cutoffRow) {
            const minKeepVersion = Number(cutoffRow.version);
            rdb.prepare('DELETE FROM room_history_fields WHERE version < ?').run(minKeepVersion);
            rdb.prepare('DELETE FROM room_history WHERE version < ?').run(minKeepVersion);
          }
        }

        return {
          version,
          ts,
          action,
          actor,
          summary,
          blueprint: resolvedBlueprint,
        } satisfies RoomHistoryEntry;
      });

      if (created && !indexed) {
        touchRoomIndex(mdb, norm, new Date(created.ts).toISOString());
      }
      return created;
    },
    async listHistory(roomPath, opts) {
      const mdb = await ensureMetaDb();
      const norm = normalizeRoomPath(roomPath);
      const indexed = mdb.prepare('SELECT room_path FROM room_index WHERE room_path = ?').get(norm);
      if (!indexed) return [];
      const rdb = await ensureRoomDb(norm);
      const nodeId = opts?.nodeId?.trim();

      if (!nodeId) {
        const rows = rdb
          .prepare('SELECT version, ts, action, actor, summary FROM room_history ORDER BY version DESC')
          .all();
        return rows.map((r) => ({
          version: Number(r.version),
          ts: Number(r.ts),
          action: String(r.action) as RoomHistoryAction,
          actor: String(r.actor),
          summary: String(r.summary),
        }));
      }

      const metaRows = rdb
        .prepare('SELECT version, ts, action, actor, summary FROM room_history ORDER BY version ASC')
        .all();
      const fieldRows = rdb
        .prepare(
          "SELECT version, field_path, val_type, val_text FROM room_history_fields WHERE entity_kind = 'node' AND entity_id = ? ORDER BY version ASC"
        )
        .all(nodeId);

      const nodeByVersion = new Map<number, Record<string, unknown>>();
      for (const r of fieldRows) {
        const ver = Number(r.version);
        let obj = nodeByVersion.get(ver);
        if (!obj) {
          obj = {};
          nodeByVersion.set(ver, obj);
        }
        obj[String(r.field_path)] = decodeTypedVal(String(r.val_type), String(r.val_text));
      }

      const filtered: RoomHistoryMeta[] = [];
      let prevNode: Record<string, unknown> | null = null;
      for (const row of metaRows) {
        const ver = Number(row.version);
        const curNode = nodeByVersion.get(ver) ?? null;
        const diff = summarizeNodeDiff(prevNode, curNode);
        prevNode = curNode;
        if (!diff) continue;
        filtered.push({
          version: ver,
          ts: Number(row.ts),
          action: String(row.action) as RoomHistoryAction,
          actor: String(row.actor),
          summary: diff,
        });
      }
      return filtered.reverse();
    },
    async getHistoryEntry(roomPath, version) {
      const mdb = await ensureMetaDb();
      const norm = normalizeRoomPath(roomPath);
      const indexed = mdb.prepare('SELECT room_path FROM room_index WHERE room_path = ?').get(norm);
      if (!indexed) return null;
      const rdb = await ensureRoomDb(norm);
      const row = rdb
        .prepare('SELECT version, ts, action, actor, summary, bp_version, chunk_size FROM room_history WHERE version = ?')
        .get(version);
      if (!row) return null;
      const fieldRows = rdb
        .prepare('SELECT entity_kind, entity_id, field_path, val_type, val_text FROM room_history_fields WHERE version = ?')
        .all(version) as Array<{
        entity_kind: string;
        entity_id: string;
        field_path: string;
        val_type: string;
        val_text: string;
      }>;

      return {
        version: Number(row.version),
        ts: Number(row.ts),
        action: String(row.action) as RoomHistoryAction,
        actor: String(row.actor),
        summary: String(row.summary),
        blueprint: assembleBlueprintFromHistoryFields(
          Number(row.bp_version ?? 1),
          Number(row.chunk_size ?? 512),
          fieldRows
        ),
      };
    },
    async listMembers() {
      const mdb = await ensureMetaDb();
      const rows = mdb.prepare('SELECT * FROM room_members ORDER BY created_at ASC').all();
      const roomRows = mdb
        .prepare('SELECT member_id, room_pattern FROM room_member_rooms ORDER BY member_id, seq ASC')
        .all();
      const roomsByMember = new Map<string, string[]>();
      for (const rr of roomRows) {
        const mid = String(rr.member_id);
        let list = roomsByMember.get(mid);
        if (!list) {
          list = [];
          roomsByMember.set(mid, list);
        }
        list.push(String(rr.room_pattern));
      }
      return rows.map((r) => {
        const memberId = String(r.member_id);
        return {
          memberId,
          name: String(r.name),
          role: (String(r.role) as StoredMemberRecord['role']) || 'member',
          rooms: roomsByMember.get(memberId) ?? [],
          keyHash: String(r.key_hash),
          tokenVersion: Number(r.token_version) || 1,
          revoked: Boolean(r.revoked),
          createdAt: String(r.created_at),
        };
      });
    },
    async putMember(member) {
      const mdb = await ensureMetaDb();
      runInTransaction(mdb, () => {
        mdb
          .prepare(
            'INSERT OR REPLACE INTO room_members (member_id, name, role, key_hash, token_version, revoked, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
          )
          .run(
            member.memberId,
            member.name,
            member.role,
            member.keyHash,
            member.tokenVersion,
            member.revoked ? 1 : 0,
            member.createdAt
          );
        mdb.prepare('DELETE FROM room_member_rooms WHERE member_id = ?').run(member.memberId);
        const roomStmt = mdb.prepare(
          'INSERT INTO room_member_rooms (member_id, seq, room_pattern) VALUES (?, ?, ?)'
        );
        member.rooms.forEach((pattern, idx) => {
          roomStmt.run(member.memberId, idx, pattern);
        });
      });
    },
    async deleteMember(memberId) {
      const mdb = await ensureMetaDb();
      return runInTransaction(mdb, () => {
        mdb.prepare('DELETE FROM room_member_rooms WHERE member_id = ?').run(memberId);
        const res = mdb.prepare('DELETE FROM room_members WHERE member_id = ?').run(memberId);
        return (res.changes ?? 0) > 0;
      });
    },
    async migrateLegacyJson(legacyDataDir) {
      const mdb = await ensureMetaDb();
      const marker = mdb.prepare("SELECT value FROM meta WHERE key = 'migrated_legacy_at'").get();
      if (marker) {
        return { skipped: true, importedRooms: 0, importedHistoryEntries: 0, importedMembers: 0 };
      }
      const sourceDir = path.resolve(legacyDataDir || resolvedDir);
      let importedRooms = 0;
      let importedHistoryEntries = 0;
      let importedMembers = 0;

      // 1. 迁移旧版 rooms/*.json 与 rooms/*.history.json 到 Per-Component 关系型 SQLite
      const legacyRoomsDir = path.join(sourceDir, 'rooms');
      try {
        const files = await fs.readdir(legacyRoomsDir);
        for (const name of files) {
          if (!name.endsWith('.json') || name.endsWith('.history.json')) continue;
          const filePath = path.join(legacyRoomsDir, name);
          try {
            const raw = JSON.parse(await fs.readFile(filePath, 'utf8')) as unknown;
            const parsed = parsePersistedBlueprintFile(raw);
            if (!parsed || parsed.blueprint === undefined) continue;
            const norm = normalizeRoomPath(parsed.roomPath || name.replace(/\.json$/i, ''));
            const rdb = await ensureRoomDb(norm);
            const existingMeta = rdb.prepare('SELECT id FROM room_meta WHERE id = 1').get();
            if (!existingMeta) {
              const now =
                typeof parsed.updatedAt === 'string' && parsed.updatedAt
                  ? parsed.updatedAt
                  : new Date().toISOString();
              runInTransaction(rdb, () => {
                const { bpVersion, chunkSize } = syncFullBlueprintRelational(rdb, parsed.blueprint, now);
                rdb
                  .prepare(
                    'INSERT OR REPLACE INTO room_meta (id, room_path, revision, updated_at, bp_version, chunk_size) VALUES (1, ?, ?, ?, ?, ?)'
                  )
                  .run(norm, parsed.revision, now, bpVersion, chunkSize);
              });
              touchRoomIndex(mdb, norm, now);
              importedRooms += 1;
            }
            const histPath = filePath.replace(/\.json$/i, '.history.json');
            try {
              const histRaw = JSON.parse(await fs.readFile(histPath, 'utf8')) as unknown;
              const entries = parsePersistedHistoryList(histRaw, DEFAULT_MAX_HISTORY);
              for (const entry of entries) {
                const decomposed = decomposeBlueprintToHistoryFields(entry.blueprint);
                runInTransaction(rdb, () => {
                  const res = rdb
                    .prepare(
                      'INSERT OR IGNORE INTO room_history (version, ts, action, actor, summary, bp_version, chunk_size, fingerprint) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
                    )
                    .run(
                      entry.version,
                      entry.ts,
                      entry.action,
                      entry.actor,
                      entry.summary,
                      decomposed.bpVersion,
                      decomposed.chunkSize,
                      decomposed.fingerprint
                    );
                  if ((res.changes ?? 0) > 0) {
                    const fieldStmt = rdb.prepare(
                      'INSERT OR REPLACE INTO room_history_fields (version, entity_kind, entity_id, field_path, val_type, val_text) VALUES (?, ?, ?, ?, ?, ?)'
                    );
                    for (const r of decomposed.rows) {
                      fieldStmt.run(entry.version, r.entityKind, r.entityId, r.fieldPath, r.valType, r.valText);
                    }
                    importedHistoryEntries += 1;
                  }
                });
              }
            } catch {
              // 无历史文件
            }
          } catch {
            // 忽略单个损坏旧文件
          }
        }
      } catch {
        // 无 legacy rooms 目录
      }

      // 2. 迁移旧版 room-members.json 到 meta.db (room_members + room_member_rooms)
      const membersFile = path.join(sourceDir, 'room-members.json');
      try {
        const raw = JSON.parse(await fs.readFile(membersFile, 'utf8')) as unknown;
        const list = Array.isArray(raw) ? raw : isPlainRecord(raw) && Array.isArray(raw.members) ? raw.members : [];
        for (const item of list) {
          if (!isPlainRecord(item) || typeof item.memberId !== 'string' || typeof item.keyHash !== 'string') continue;
          const rooms = Array.isArray(item.rooms) ? item.rooms.map(String) : ['*'];
          const inserted = runInTransaction(mdb, () => {
            const res = mdb
              .prepare(
                'INSERT OR IGNORE INTO room_members (member_id, name, role, key_hash, token_version, revoked, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
              )
              .run(
                item.memberId,
                typeof item.name === 'string' ? item.name : item.memberId,
                item.role === 'admin' || item.role === 'guest' ? item.role : 'member',
                item.keyHash,
                typeof item.tokenVersion === 'number' ? item.tokenVersion : 1,
                item.revoked ? 1 : 0,
                typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString()
              );
            if ((res.changes ?? 0) > 0) {
              const roomStmt = mdb.prepare(
                'INSERT INTO room_member_rooms (member_id, seq, room_pattern) VALUES (?, ?, ?)'
              );
              rooms.forEach((p, idx) => roomStmt.run(item.memberId, idx, p));
              return true;
            }
            return false;
          });
          if (inserted) importedMembers += 1;
        }
      } catch {
        // 无 room-members.json
      }

      mdb
        .prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_legacy_at', ?)")
        .run(new Date().toISOString());
      return { skipped: false, importedRooms, importedHistoryEntries, importedMembers };
    },
    async compact() {
      const mdb = await ensureMetaDb();
      mdb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      for (const rdb of openRoomDbs.values()) {
        rdb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      }
    },
    async flush() {
      await ensureMetaDb();
    },
    async close() {
      for (const rdb of openRoomDbs.values()) {
        try {
          rdb.close();
        } catch {
          // ignore
        }
      }
      openRoomDbs.clear();
      if (metaDb) {
        try {
          metaDb.close();
        } catch {
          // ignore
        }
        metaDb = null;
      }
    },
  };
}
