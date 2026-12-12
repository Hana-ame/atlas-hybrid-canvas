/**
 * @file server/storage/sqliteBackend.ts
 * @description 原生 SQLite WAL 后端实现（自动适配 Node 22.5+ 内置 `node:sqlite` 与 `better-sqlite3`）。
 *
 * 在支持原生 SQLite 的运行时自动创建 4 张核心表（`rooms` / `room_history` / `room_members` / `meta`）
 * 并开启 `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`，对外暴露与 `WAL-JSONL`
 * 引擎完全一致的 `AtlasUnifiedStore` 契约。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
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
import type {
  AtlasUnifiedStore,
  LegacyMigrationReport,
  StoredMemberRecord,
  StoredRoomRecord,
} from './unifiedStore';

export const SQLITE_SCHEMA_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS rooms (
  room_path TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  blueprint_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS room_history (
  room_path TEXT NOT NULL,
  version INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  summary TEXT NOT NULL,
  blueprint_json TEXT NOT NULL,
  PRIMARY KEY (room_path, version)
);

CREATE TABLE IF NOT EXISTS room_members (
  member_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  rooms_json TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  token_version INTEGER NOT NULL,
  revoked INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`.trim();

interface MinimalSqliteStatement {
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  run(...params: unknown[]): { changes?: number };
}

export interface MinimalSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): MinimalSqliteStatement;
  close(): void;
}

function extractNodeFromBlueprint(blueprint: unknown, nodeId: string): Record<string, unknown> | null {
  if (!isPlainRecord(blueprint)) return null;
  const nodes = blueprint.nodes;
  if (!isPlainRecord(nodes)) return null;
  const target = nodes[nodeId];
  return isPlainRecord(target) ? target : null;
}

/**
 * 动态打开原生 SQLite 数据库（优先 Node 22.5+ `node:sqlite`，其次 `better-sqlite3`）。
 */
export async function openNativeSqliteDatabase(
  dbPath: string,
  preferred: 'sqlite-node' | 'sqlite-native'
): Promise<{ db: MinimalSqliteDatabase; driver: 'sqlite-node' | 'sqlite-native' } | null> {
  await fs.mkdir(path.dirname(dbPath), { recursive: true });
  if (preferred === 'sqlite-node') {
    try {
      const modName = 'node:sqlite';
      const mod = (await import(/* @vite-ignore */ modName)) as {
        DatabaseSync?: new (filename: string) => MinimalSqliteDatabase;
      };
      if (typeof mod?.DatabaseSync === 'function') {
        return { db: new mod.DatabaseSync(dbPath), driver: 'sqlite-node' };
      }
    } catch {
      // fall through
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

/**
 * 基于已打开的 `MinimalSqliteDatabase` 构建标准 `AtlasUnifiedStore`（便于真实驱动运行与单元测试注入）。
 */
export function createSqliteBackedStore(
  dataDir: string,
  db: MinimalSqliteDatabase,
  driver: 'sqlite-node' | 'sqlite-native'
): AtlasUnifiedStore {
  const resolvedDir = path.resolve(dataDir);
  let initialized = false;

  const ensureSchema = () => {
    if (initialized) return;
    db.exec(SQLITE_SCHEMA_DDL);
    initialized = true;
  };

  return {
    driver,
    dataDir: resolvedDir,

    async ready(): Promise<void> {
      ensureSchema();
    },

    async getRoom(roomPath: RoomPath): Promise<StoredRoomRecord | null> {
      ensureSchema();
      const norm = normalizeRoomPath(roomPath);
      const row = db
        .prepare('SELECT room_path, revision, updated_at, blueprint_json FROM rooms WHERE room_path = ?')
        .get(norm);
      if (!row) return null;
      return {
        roomPath: norm,
        revision: Number(row.revision) || 0,
        updatedAt: String(row.updated_at || ''),
        blueprint: JSON.parse(String(row.blueprint_json || 'null')),
      };
    },

    async putRoom(roomPath: RoomPath, blueprint: unknown): Promise<StoredRoomRecord> {
      ensureSchema();
      const norm = normalizeRoomPath(roomPath);
      const prev = db.prepare('SELECT revision FROM rooms WHERE room_path = ?').get(norm);
      const nextRev = (Number(prev?.revision) || 0) + 1;
      const updatedAt = new Date().toISOString();
      db.prepare(
        `INSERT INTO rooms (room_path, revision, updated_at, blueprint_json)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(room_path) DO UPDATE SET
           revision = excluded.revision,
           updated_at = excluded.updated_at,
           blueprint_json = excluded.blueprint_json`
      ).run(norm, nextRev, updatedAt, JSON.stringify(blueprint));
      return { roomPath: norm, revision: nextRev, updatedAt, blueprint };
    },

    async listRooms(): Promise<RoomPath[]> {
      ensureSchema();
      const rows = db.prepare('SELECT room_path FROM rooms ORDER BY room_path ASC').all();
      return rows.map((r) => normalizeRoomPath(String(r.room_path || '')));
    },

    async appendHistory(
      roomPath: RoomPath,
      action: RoomHistoryAction,
      opts?: { actor?: string; summary?: string; blueprint?: unknown; maxEntries?: number }
    ): Promise<RoomHistoryEntry | null> {
      ensureSchema();
      const norm = normalizeRoomPath(roomPath);
      const bp = opts?.blueprint !== undefined ? opts.blueprint : (await this.getRoom(norm))?.blueprint;
      if (!bp) return null;
      const maxRow = db
        .prepare('SELECT COALESCE(MAX(version), 0) AS max_ver FROM room_history WHERE room_path = ?')
        .get(norm);
      const nextVer = (Number(maxRow?.max_ver) || 0) + 1;
      const nowMs = Date.now();
      const entry: RoomHistoryEntry = {
        version: nextVer,
        ts: nowMs,
        action,
        actor: opts?.actor?.trim() || 'system',
        summary: opts?.summary?.trim() || `${action} v${nextVer}`,
        blueprint: bp,
      };
      db.prepare(
        `INSERT INTO room_history (room_path, version, ts, action, actor, summary, blueprint_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(norm, entry.version, entry.ts, entry.action, entry.actor, entry.summary, JSON.stringify(entry.blueprint));

      const maxKeep = Math.max(1, opts?.maxEntries ?? 50);
      db.prepare(
        `DELETE FROM room_history
         WHERE room_path = ?
           AND version NOT IN (
             SELECT version FROM room_history WHERE room_path = ? ORDER BY version DESC LIMIT ?
           )`
      ).run(norm, norm, maxKeep);
      return entry;
    },

    async listHistory(roomPath: RoomPath, opts?: { nodeId?: string }): Promise<RoomHistoryMeta[]> {
      ensureSchema();
      const norm = normalizeRoomPath(roomPath);
      const rows = db
        .prepare(
          'SELECT version, ts, action, actor, summary, blueprint_json FROM room_history WHERE room_path = ? ORDER BY version ASC'
        )
        .all(norm);
      const entries: RoomHistoryEntry[] = rows.map((r) => ({
        version: Number(r.version) || 0,
        ts: Number(r.ts) || 0,
        action: String(r.action || 'publish') as RoomHistoryAction,
        actor: String(r.actor || 'system'),
        summary: String(r.summary || ''),
        blueprint: JSON.parse(String(r.blueprint_json || 'null')),
      }));
      const targetNodeId = opts?.nodeId?.trim() || '';
      if (!targetNodeId) {
        return entries
          .slice()
          .reverse()
          .map(({ blueprint: _omit, ...meta }) => meta);
      }
      const matched: RoomHistoryMeta[] = [];
      let prevNode: Record<string, unknown> | null = null;
      for (const item of entries) {
        const curNode = extractNodeFromBlueprint(item.blueprint, targetNodeId);
        const diffSummary = !prevNode && curNode
          ? `创建控件${typeof curNode.title === 'string' && curNode.title.trim() ? `「${curNode.title.trim()}」` : ''}`
          : prevNode && !curNode
            ? '删除控件'
            : prevNode && curNode && JSON.stringify(prevNode) !== JSON.stringify(curNode)
              ? '更新控件属性'
              : null;
        prevNode = curNode;
        if (!diffSummary) continue;
        const { blueprint: _omit, ...meta } = item;
        matched.push({ ...meta, summary: diffSummary });
      }
      return matched.reverse();
    },

    async getHistoryEntry(roomPath: RoomPath, version: number): Promise<RoomHistoryEntry | null> {
      ensureSchema();
      const norm = normalizeRoomPath(roomPath);
      const r = db
        .prepare(
          'SELECT version, ts, action, actor, summary, blueprint_json FROM room_history WHERE room_path = ? AND version = ?'
        )
        .get(norm, version);
      if (!r) return null;
      return {
        version: Number(r.version) || 0,
        ts: Number(r.ts) || 0,
        action: String(r.action || 'publish') as RoomHistoryAction,
        actor: String(r.actor || 'system'),
        summary: String(r.summary || ''),
        blueprint: JSON.parse(String(r.blueprint_json || 'null')),
      };
    },

    async listMembers(): Promise<StoredMemberRecord[]> {
      ensureSchema();
      const rows = db
        .prepare(
          'SELECT member_id, name, role, rooms_json, key_hash, token_version, revoked, created_at FROM room_members ORDER BY member_id ASC'
        )
        .all();
      return rows.map((r) => ({
        memberId: String(r.member_id || ''),
        name: String(r.name || ''),
        role: (r.role === 'admin' || r.role === 'guest' ? r.role : 'member') as StoredMemberRecord['role'],
        rooms: JSON.parse(String(r.rooms_json || '[]')),
        keyHash: String(r.key_hash || ''),
        tokenVersion: Number(r.token_version) || 1,
        revoked: Boolean(r.revoked),
        createdAt: String(r.created_at || ''),
      }));
    },

    async putMember(member: StoredMemberRecord): Promise<void> {
      ensureSchema();
      db.prepare(
        `INSERT INTO room_members (member_id, name, role, rooms_json, key_hash, token_version, revoked, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(member_id) DO UPDATE SET
           name = excluded.name,
           role = excluded.role,
           rooms_json = excluded.rooms_json,
           key_hash = excluded.key_hash,
           token_version = excluded.token_version,
           revoked = excluded.revoked`
      ).run(
        member.memberId,
        member.name,
        member.role,
        JSON.stringify(member.rooms),
        member.keyHash,
        member.tokenVersion,
        member.revoked ? 1 : 0,
        member.createdAt
      );
    },

    async deleteMember(memberId: string): Promise<boolean> {
      ensureSchema();
      const res = db.prepare('DELETE FROM room_members WHERE member_id = ?').run(memberId);
      return Number(res.changes || 0) > 0;
    },

    async migrateLegacyJson(legacyDataDir?: string): Promise<LegacyMigrationReport> {
      ensureSchema();
      const marker = db.prepare("SELECT value FROM meta WHERE key = 'migrated_legacy_at'").get();
      if (marker) {
        return { skipped: true, importedRooms: 0, importedHistoryEntries: 0, importedMembers: 0 };
      }
      const sourceDir = path.resolve(legacyDataDir || resolvedDir);
      let importedRooms = 0;
      let importedHistoryEntries = 0;
      let importedMembers = 0;

      const roomsDir = path.join(sourceDir, 'rooms');
      try {
        const entries = await fs.readdir(roomsDir);
        for (const file of entries) {
          if (!file.endsWith('.json') || file.endsWith('.history.json')) continue;
          try {
            const raw = JSON.parse(await fs.readFile(path.join(roomsDir, file), 'utf8')) as unknown;
            const parsed = parsePersistedBlueprintFile(raw);
            if (!parsed) continue;
            const fallbackName = file.slice(0, -'.json'.length);
            const roomPath = normalizeRoomPath(parsed.roomPath || fallbackName);
            const existing = await this.getRoom(roomPath);
            if (!existing) {
              db.prepare(
                'INSERT INTO rooms (room_path, revision, updated_at, blueprint_json) VALUES (?, ?, ?, ?)'
              ).run(
                roomPath,
                Math.max(1, parsed.revision),
                typeof parsed.updatedAt === 'number' ? new Date(parsed.updatedAt).toISOString() : new Date().toISOString(),
                JSON.stringify(parsed.blueprint)
              );
              importedRooms += 1;
            }
            const histFile = path.join(roomsDir, `${fallbackName}.history.json`);
            try {
              const rawHist = JSON.parse(await fs.readFile(histFile, 'utf8')) as unknown;
              const histEntries = parsePersistedHistoryList(rawHist);
              for (const h of histEntries) {
                db.prepare(
                  `INSERT OR IGNORE INTO room_history (room_path, version, ts, action, actor, summary, blueprint_json)
                   VALUES (?, ?, ?, ?, ?, ?, ?)`
                ).run(roomPath, h.version, h.ts, h.action, h.actor, h.summary, JSON.stringify(h.blueprint));
                importedHistoryEntries += 1;
              }
            } catch {
              // ignore missing history
            }
          } catch {
            // ignore corrupted legacy file
          }
        }
      } catch {
        // ignore missing rooms dir
      }

      const membersFile = path.join(sourceDir, 'room-members.json');
      try {
        const rawMembers = JSON.parse(await fs.readFile(membersFile, 'utf8')) as unknown;
        const list = Array.isArray(rawMembers)
          ? rawMembers
          : isPlainRecord(rawMembers) && Array.isArray(rawMembers.members)
            ? rawMembers.members
            : [];
        for (const item of list) {
          if (!isPlainRecord(item) || typeof item.memberId !== 'string' || !item.memberId.trim()) continue;
          await this.putMember({
            memberId: item.memberId.trim(),
            name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.memberId.trim(),
            role: item.role === 'admin' || item.role === 'guest' ? item.role : 'member',
            rooms: Array.isArray(item.rooms) ? item.rooms.filter((r): r is string => typeof r === 'string') : [],
            keyHash: typeof item.keyHash === 'string' ? item.keyHash : '',
            tokenVersion: typeof item.tokenVersion === 'number' && item.tokenVersion >= 1 ? Math.floor(item.tokenVersion) : 1,
            revoked: Boolean(item.revoked),
            createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
          });
          importedMembers += 1;
        }
      } catch {
        // ignore missing members file
      }

      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_legacy_at', ?)").run(
        new Date().toISOString()
      );
      return { skipped: false, importedRooms, importedHistoryEntries, importedMembers };
    },

    async compact(): Promise<void> {
      ensureSchema();
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    },

    async flush(): Promise<void> {
      ensureSchema();
    },

    async close(): Promise<void> {
      if (initialized) {
        db.close();
      }
    },
  };
}
