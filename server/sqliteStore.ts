import fs from 'node:fs/promises';
import path from 'node:path';
import type { CardRecord, EdgeRecord, RoomSnapshot } from '../src/core/types';

/**
 * 每个房间独占一个 SQLite DB（<dataDir>/rooms/<roomKey>.sqlite）：
 * 只存 4 张表：room_meta / cards(state_json + vars_json) / edges / room_history
 */
export const PER_ROOM_SQLITE_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS room_meta (
  room_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cards (
  card_id TEXT PRIMARY KEY,
  state_json TEXT NOT NULL,
  vars_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS edges (
  edge_id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  source_port TEXT,
  target TEXT NOT NULL,
  target_port TEXT
);

CREATE TABLE IF NOT EXISTS room_history (
  rev INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

export interface RoomHistoryEntry {
  rev: number;
  action: string;
  summary: string;
  createdAt: string;
  snapshot?: RoomSnapshot;
}

export interface MinimalSqliteStatement {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

export interface MinimalSqliteDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): MinimalSqliteStatement;
  close(): void;
}

export interface RoomDiskStore {
  readonly driver: 'node:sqlite' | 'better-sqlite3' | 'json-disk';
  listRooms(): Promise<Array<{ roomId: string; title: string; updatedAt: string }>>;
  loadRoom(roomId: string): Promise<RoomSnapshot | null>;
  saveRoom(snapshot: RoomSnapshot, meta?: { action?: string; summary?: string }): Promise<void>;
  deleteRoom(roomId: string): Promise<void>;
  cloneRoom(sourceRoomId: string, targetRoomId: string, title?: string): Promise<RoomSnapshot | null>;
  getHistory(roomId: string, limit?: number): Promise<RoomHistoryEntry[]>;
  rollbackRoom(roomId: string, rev: number, cardId?: string): Promise<RoomSnapshot | null>;
  getRoomStorageFile(roomId: string): Promise<string | null>;
  close(): void;
}

export function roomIdToFileKey(roomId: string): string {
  const safe = roomId.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
  return safe || 'default';
}

async function openNativeSqlite(dbFile: string): Promise<{
  db: MinimalSqliteDatabase;
  driver: 'node:sqlite' | 'better-sqlite3';
} | null> {
  try {
    const modName = 'node:sqlite';
    const mod = (await import(/* @vite-ignore */ modName)) as {
      DatabaseSync?: new (filename: string) => MinimalSqliteDatabase;
    };
    if (typeof mod?.DatabaseSync === 'function') {
      return { db: new mod.DatabaseSync(dbFile), driver: 'node:sqlite' };
    }
  } catch {
    // Node < 22.5 无内置 node:sqlite
  }

  try {
    const modName = 'better-sqlite3';
    const mod = (await import(/* @vite-ignore */ modName)) as {
      default?: new (filename: string) => MinimalSqliteDatabase;
    };
    if (typeof mod?.default === 'function') {
      return { db: new mod.default(dbFile), driver: 'better-sqlite3' };
    }
  } catch {
    // 未安装 better-sqlite3
  }
  return null;
}

async function detectSqliteDriver(): Promise<'node:sqlite' | 'better-sqlite3' | 'json-disk'> {
  try {
    const modName = 'node:sqlite';
    const mod = (await import(/* @vite-ignore */ modName)) as { DatabaseSync?: unknown };
    if (typeof mod?.DatabaseSync === 'function') return 'node:sqlite';
  } catch {
    // noop
  }
  try {
    const modName = 'better-sqlite3';
    const mod = (await import(/* @vite-ignore */ modName)) as { default?: unknown };
    if (typeof mod?.default === 'function') return 'better-sqlite3';
  } catch {
    // noop
  }
  return 'json-disk';
}

/**
 * Per-Room SQLite 磁盘存储：
 * - 每个房间独立文件 `<dataDir>/rooms/<roomKey>.sqlite`（Node 22.5+ 原生 SQLite）
 * - Node < 22 无原生驱动时自动降级为同目录 `<roomKey>.json` + `<roomKey>.history.json`
 */
export async function openRoomDiskStore(dataDir: string): Promise<RoomDiskStore> {
  const roomsDir = path.join(dataDir, 'rooms');
  await fs.mkdir(roomsDir, { recursive: true });
  const driver = await detectSqliteDriver();

  if (driver !== 'json-disk') {
    const dbCache = new Map<string, MinimalSqliteDatabase>();
    const dbFileOf = (roomId: string) => path.join(roomsDir, `${roomIdToFileKey(roomId)}.sqlite`);

    const getRoomDb = async (roomId: string): Promise<MinimalSqliteDatabase> => {
      const key = roomIdToFileKey(roomId);
      const existing = dbCache.get(key);
      if (existing) return existing;
      const opened = await openNativeSqlite(dbFileOf(roomId));
      if (!opened) throw new Error('sqlite_open_failed');
      opened.db.exec(PER_ROOM_SQLITE_DDL);
      dbCache.set(key, opened.db);
      return opened.db;
    };

    const loadFromDb = (db: MinimalSqliteDatabase, fallbackRoomId: string): RoomSnapshot | null => {
      const meta = db.prepare('SELECT room_id, title, updated_at FROM room_meta LIMIT 1').get();
      if (!meta) return null;

      const cardRows = db
        .prepare('SELECT card_id, state_json, vars_json, updated_at FROM cards')
        .all();
      const cards: Record<string, CardRecord> = {};
      for (const row of cardRows) {
        const id = String(row.card_id);
        cards[id] = {
          id,
          state: JSON.parse(String(row.state_json)),
          vars: JSON.parse(String(row.vars_json)),
          updatedAt: String(row.updated_at),
        };
      }

      const edgeRows = db
        .prepare('SELECT edge_id, source, source_port, target, target_port FROM edges')
        .all();
      const edges: EdgeRecord[] = edgeRows.map((r) => ({
        id: String(r.edge_id),
        source: String(r.source),
        sourcePort: r.source_port ? String(r.source_port) : undefined,
        target: String(r.target),
        targetPort: r.target_port ? String(r.target_port) : undefined,
      }));

      return {
        roomId: String(meta.room_id || fallbackRoomId),
        title: String(meta.title || fallbackRoomId),
        cards,
        edges,
        updatedAt: String(meta.updated_at),
      };
    };

    const store: RoomDiskStore = {
      driver,
      async listRooms() {
        const files = await fs.readdir(roomsDir);
        const out: Array<{ roomId: string; title: string; updatedAt: string }> = [];
        for (const f of files) {
          if (!f.endsWith('.sqlite')) continue;
          const roomId = f.replace(/\.sqlite$/, '');
          const db = await getRoomDb(roomId);
          const meta = db.prepare('SELECT room_id, title, updated_at FROM room_meta LIMIT 1').get();
          if (meta) {
            out.push({
              roomId: String(meta.room_id),
              title: String(meta.title),
              updatedAt: String(meta.updated_at),
            });
          }
        }
        return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      },
      async loadRoom(roomId: string) {
        const file = dbFileOf(roomId);
        try {
          await fs.access(file);
        } catch {
          return null;
        }
        const db = await getRoomDb(roomId);
        return loadFromDb(db, roomId);
      },
      async saveRoom(snapshot: RoomSnapshot, meta) {
        const db = await getRoomDb(snapshot.roomId);
        const now = snapshot.updatedAt || new Date().toISOString();
        const normalized: RoomSnapshot = {
          roomId: snapshot.roomId,
          title: snapshot.title || snapshot.roomId,
          cards: snapshot.cards,
          edges: snapshot.edges ?? [],
          updatedAt: now,
        };
        db.exec('BEGIN');
        try {
          db.prepare('DELETE FROM room_meta').run();
          db.prepare('INSERT INTO room_meta (room_id, title, updated_at) VALUES (?, ?, ?)').run(
            normalized.roomId,
            normalized.title,
            now
          );
          db.prepare('DELETE FROM cards').run();
          const insCard = db.prepare(
            'INSERT INTO cards (card_id, state_json, vars_json, updated_at) VALUES (?, ?, ?, ?)'
          );
          for (const card of Object.values(normalized.cards)) {
            insCard.run(
              card.id,
              JSON.stringify(card.state),
              JSON.stringify(card.vars ?? {}),
              card.updatedAt || now
            );
          }
          db.prepare('DELETE FROM edges').run();
          const insEdge = db.prepare(
            'INSERT INTO edges (edge_id, source, source_port, target, target_port) VALUES (?, ?, ?, ?, ?)'
          );
          for (const edge of normalized.edges) {
            insEdge.run(
              edge.id,
              edge.source,
              edge.sourcePort ?? null,
              edge.target,
              edge.targetPort ?? null
            );
          }
          db.prepare(
            'INSERT INTO room_history (action, summary, snapshot_json, created_at) VALUES (?, ?, ?, ?)'
          ).run(
            meta?.action || 'save',
            meta?.summary || `保存房间（${Object.keys(normalized.cards).length} 张卡）`,
            JSON.stringify(normalized),
            now
          );
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      },
      async deleteRoom(roomId: string) {
        const key = roomIdToFileKey(roomId);
        const cached = dbCache.get(key);
        if (cached) {
          cached.close();
          dbCache.delete(key);
        }
        await fs.rm(dbFileOf(roomId), { force: true });
      },
      async cloneRoom(sourceRoomId: string, targetRoomId: string, title?: string) {
        const src = await store.loadRoom(sourceRoomId);
        if (!src) return null;
        const cloned: RoomSnapshot = {
          ...structuredClone(src),
          roomId: targetRoomId,
          title: title || `${src.title} (副本)`,
          updatedAt: new Date().toISOString(),
        };
        await store.saveRoom(cloned, { action: 'clone', summary: `从 ${sourceRoomId} 克隆` });
        return cloned;
      },
      async getHistory(roomId: string, limit = 30) {
        const file = dbFileOf(roomId);
        try {
          await fs.access(file);
        } catch {
          return [];
        }
        const db = await getRoomDb(roomId);
        const rows = db
          .prepare('SELECT rev, action, summary, created_at FROM room_history ORDER BY rev DESC LIMIT ?')
          .all(limit);
        return rows.map((r) => ({
          rev: Number(r.rev),
          action: String(r.action),
          summary: String(r.summary),
          createdAt: String(r.created_at),
        }));
      },
      async rollbackRoom(roomId: string, rev: number, cardId?: string) {
        const file = dbFileOf(roomId);
        try {
          await fs.access(file);
        } catch {
          return null;
        }
        const db = await getRoomDb(roomId);
        const row = db
          .prepare('SELECT snapshot_json FROM room_history WHERE rev = ?')
          .get(rev);
        if (!row) return null;
        const targetSnap = JSON.parse(String(row.snapshot_json)) as RoomSnapshot;
        let next: RoomSnapshot;
        if (cardId) {
          const cur = (await store.loadRoom(roomId)) ?? targetSnap;
          const oldCard = targetSnap.cards[cardId];
          if (!oldCard) return null;
          next = {
            ...cur,
            cards: { ...cur.cards, [cardId]: structuredClone(oldCard) },
            updatedAt: new Date().toISOString(),
          };
        } else {
          next = { ...targetSnap, roomId, updatedAt: new Date().toISOString() };
        }
        await store.saveRoom(next, {
          action: 'rollback',
          summary: cardId ? `回滚卡片 ${cardId} 至 rev#${rev}` : `回滚房间至 rev#${rev}`,
        });
        return next;
      },
      async getRoomStorageFile(roomId: string) {
        const file = dbFileOf(roomId);
        try {
          await fs.access(file);
          return file;
        } catch {
          return null;
        }
      },
      close() {
        for (const db of dbCache.values()) db.close();
        dbCache.clear();
      },
    };
    return store;
  }

  // Node < 22 无原生 SQLite 驱动时：Per-Room JSON + History 降级实现（保持完全一致 API）
  const fileOf = (roomId: string) => path.join(roomsDir, `${roomIdToFileKey(roomId)}.json`);
  const histFileOf = (roomId: string) =>
    path.join(roomsDir, `${roomIdToFileKey(roomId)}.history.json`);

  const readHistoryRaw = async (roomId: string): Promise<RoomHistoryEntry[]> => {
    try {
      const raw = await fs.readFile(histFileOf(roomId), 'utf8');
      return JSON.parse(raw) as RoomHistoryEntry[];
    } catch {
      return [];
    }
  };

  const jsonStore: RoomDiskStore = {
    driver: 'json-disk',
    async listRooms() {
      const files = await fs.readdir(roomsDir);
      const out: Array<{ roomId: string; title: string; updatedAt: string }> = [];
      for (const f of files) {
        if (!f.endsWith('.json') || f.endsWith('.history.json')) continue;
        const raw = await fs.readFile(path.join(roomsDir, f), 'utf8');
        const snap = JSON.parse(raw) as RoomSnapshot;
        out.push({ roomId: snap.roomId, title: snap.title, updatedAt: snap.updatedAt });
      }
      return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    async loadRoom(roomId: string) {
      try {
        const raw = await fs.readFile(fileOf(roomId), 'utf8');
        return JSON.parse(raw) as RoomSnapshot;
      } catch {
        return null;
      }
    },
    async saveRoom(snapshot: RoomSnapshot, meta) {
      const now = snapshot.updatedAt || new Date().toISOString();
      const clean: RoomSnapshot = {
        roomId: snapshot.roomId,
        title: snapshot.title || snapshot.roomId,
        cards: Object.fromEntries(
          Object.entries(snapshot.cards).map(([id, c]) => [
            id,
            { id: c.id, state: c.state, vars: c.vars ?? {}, updatedAt: c.updatedAt || now },
          ])
        ),
        edges: snapshot.edges ?? [],
        updatedAt: now,
      };
      await fs.writeFile(fileOf(snapshot.roomId), JSON.stringify(clean, null, 2), 'utf8');

      const hist = await readHistoryRaw(snapshot.roomId);
      const nextRev = (hist[hist.length - 1]?.rev ?? 0) + 1;
      hist.push({
        rev: nextRev,
        action: meta?.action || 'save',
        summary: meta?.summary || `保存房间（${Object.keys(clean.cards).length} 张卡）`,
        createdAt: now,
        snapshot: clean,
      });
      await fs.writeFile(histFileOf(snapshot.roomId), JSON.stringify(hist.slice(-100), null, 2), 'utf8');
    },
    async deleteRoom(roomId: string) {
      await fs.rm(fileOf(roomId), { force: true });
      await fs.rm(histFileOf(roomId), { force: true });
    },
    async cloneRoom(sourceRoomId: string, targetRoomId: string, title?: string) {
      const src = await jsonStore.loadRoom(sourceRoomId);
      if (!src) return null;
      const cloned: RoomSnapshot = {
        ...structuredClone(src),
        roomId: targetRoomId,
        title: title || `${src.title} (副本)`,
        updatedAt: new Date().toISOString(),
      };
      await jsonStore.saveRoom(cloned, { action: 'clone', summary: `从 ${sourceRoomId} 克隆` });
      return cloned;
    },
    async getHistory(roomId: string, limit = 30) {
      const hist = await readHistoryRaw(roomId);
      return hist
        .slice(-limit)
        .reverse()
        .map(({ rev, action, summary, createdAt }) => ({ rev, action, summary, createdAt }));
    },
    async rollbackRoom(roomId: string, rev: number, cardId?: string) {
      const hist = await readHistoryRaw(roomId);
      const hit = hist.find((h) => h.rev === rev);
      if (!hit?.snapshot) return null;
      let next: RoomSnapshot;
      if (cardId) {
        const cur = (await jsonStore.loadRoom(roomId)) ?? hit.snapshot;
        const oldCard = hit.snapshot.cards[cardId];
        if (!oldCard) return null;
        next = {
          ...cur,
          cards: { ...cur.cards, [cardId]: structuredClone(oldCard) },
          updatedAt: new Date().toISOString(),
        };
      } else {
        next = { ...hit.snapshot, roomId, updatedAt: new Date().toISOString() };
      }
      await jsonStore.saveRoom(next, {
        action: 'rollback',
        summary: cardId ? `回滚卡片 ${cardId} 至 rev#${rev}` : `回滚房间至 rev#${rev}`,
      });
      return next;
    },
    async getRoomStorageFile(roomId: string) {
      const file = fileOf(roomId);
      try {
        await fs.access(file);
        return file;
      } catch {
        return null;
      }
    },
    close() {
      // noop
    },
  };
  return jsonStore;
}
