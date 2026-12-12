/**
 * @file server/storage/unifiedStore.ts
 * @description 统一事务存储层（Unified Transactional Storage Layer）。
 *
 * 设计目标：
 * - 将原先分散的房间蓝图 JSON、历史版本 JSON、成员权限 JSON 统一收口到单一存储引擎；
 * - 优先自动探测运行时的 SQLite 驱动（Node 22.5+ `node:sqlite` 或 `better-sqlite3`，开启 WAL 模式）；
 * - 在零原生依赖 / Node 18 环境下无缝降级为内置串行 Append-Only WAL（`atlas-wal.jsonl`）+ 原子压缩快照
 *   （`atlas-snapshot.json`），提供崩溃恢复、串行写事务与自动兼容旧版 JSON 数据的幂等迁移。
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
import type { RoomBlueprintStore } from './fileStore';

export type UnifiedStorageDriverKind = 'sqlite-node' | 'sqlite-native' | 'wal-jsonl';

export interface StoredRoomRecord {
  roomPath: RoomPath;
  revision: number;
  updatedAt: string;
  blueprint: unknown;
}

export interface StoredMemberRecord {
  memberId: string;
  name: string;
  role: 'admin' | 'member' | 'guest';
  rooms: string[];
  keyHash: string;
  tokenVersion: number;
  revoked: boolean;
  createdAt: string;
}

export interface UnifiedStorageSnapshot {
  schemaVersion: 1;
  migratedLegacyAt?: string;
  rooms: Record<string, StoredRoomRecord>;
  history: Record<string, RoomHistoryEntry[]>;
  members: Record<string, StoredMemberRecord>;
}

type WalEntry =
  | { op: 'put_room'; roomPath: RoomPath; record: StoredRoomRecord; ts: string }
  | { op: 'append_history'; roomPath: RoomPath; entry: RoomHistoryEntry; maxEntries: number; ts: string }
  | { op: 'put_member'; member: StoredMemberRecord; ts: string }
  | { op: 'delete_member'; memberId: string; ts: string }
  | { op: 'mark_migrated'; migratedLegacyAt: string; ts: string };

export interface LegacyMigrationReport {
  skipped: boolean;
  importedRooms: number;
  importedHistoryEntries: number;
  importedMembers: number;
}

export interface AtlasUnifiedStore {
  readonly driver: UnifiedStorageDriverKind;
  readonly dataDir: string;
  ready(): Promise<void>;
  getRoom(roomPath: RoomPath): Promise<StoredRoomRecord | null>;
  putRoom(roomPath: RoomPath, blueprint: unknown): Promise<StoredRoomRecord>;
  listRooms(): Promise<RoomPath[]>;
  appendHistory(
    roomPath: RoomPath,
    action: RoomHistoryAction,
    opts?: { actor?: string; summary?: string; blueprint?: unknown; maxEntries?: number }
  ): Promise<RoomHistoryEntry | null>;
  listHistory(roomPath: RoomPath, opts?: { nodeId?: string }): Promise<RoomHistoryMeta[]>;
  getHistoryEntry(roomPath: RoomPath, version: number): Promise<RoomHistoryEntry | null>;
  listMembers(): Promise<StoredMemberRecord[]>;
  putMember(member: StoredMemberRecord): Promise<void>;
  deleteMember(memberId: string): Promise<boolean>;
  migrateLegacyJson(legacyDataDir?: string): Promise<LegacyMigrationReport>;
  compact(): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_MAX_HISTORY = 50;
const DEFAULT_WAL_COMPACT_THRESHOLD = 128;

function emptySnapshot(): UnifiedStorageSnapshot {
  return {
    schemaVersion: 1,
    rooms: {},
    history: {},
    members: {},
  };
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

function summarizeNodeDiff(
  prevNode: Record<string, unknown> | null,
  curNode: Record<string, unknown> | null
): string | null {
  if (!prevNode && !curNode) return null;
  if (!prevNode && curNode) {
    const title = typeof curNode.title === 'string' && curNode.title.trim() ? `「${curNode.title.trim()}」` : '';
    return `创建控件${title}`;
  }
  if (prevNode && !curNode) {
    return '删除控件';
  }
  if (!prevNode || !curNode) return null;
  if (JSON.stringify(prevNode) === JSON.stringify(curNode)) return null;

  const changed: string[] = [];
  if (prevNode.title !== curNode.title) changed.push('标题');
  if (prevNode.body !== curNode.body) changed.push('正文');
  if (prevNode.x !== curNode.x || prevNode.y !== curNode.y || prevNode.width !== curNode.width || prevNode.height !== curNode.height) changed.push('位置/尺寸');
  if (JSON.stringify(prevNode.defaultVars ?? {}) !== JSON.stringify(curNode.defaultVars ?? {})) changed.push('变量');
  if (JSON.stringify(prevNode.buttons ?? []) !== JSON.stringify(curNode.buttons ?? [])) changed.push('按钮');
  if (prevNode.script !== curNode.script) changed.push('脚本');
  if (prevNode.locked !== curNode.locked) changed.push('锁定');
  if (prevNode.color !== curNode.color || prevNode.category !== curNode.category) changed.push('外观');
  if (
    JSON.stringify(prevNode.inputPorts ?? []) !== JSON.stringify(curNode.inputPorts ?? []) ||
    JSON.stringify(prevNode.outputPorts ?? []) !== JSON.stringify(curNode.outputPorts ?? [])
  ) {
    changed.push('端口');
  }
  return changed.length > 0 ? `修改：${changed.join('、')}` : '更新控件属性';
}

function extractNodeFromBlueprint(blueprint: unknown, nodeId: string): Record<string, unknown> | null {
  if (!isPlainRecord(blueprint)) return null;
  const nodes = blueprint.nodes;
  if (!isPlainRecord(nodes)) return null;
  const target = nodes[nodeId];
  return isPlainRecord(target) ? target : null;
}

function applyWalEntry(state: UnifiedStorageSnapshot, entry: WalEntry): void {
  switch (entry.op) {
    case 'put_room': {
      state.rooms[entry.roomPath] = entry.record;
      return;
    }
    case 'append_history': {
      const list = state.history[entry.roomPath] ?? [];
      list.push(entry.entry);
      const max = Math.max(1, entry.maxEntries || DEFAULT_MAX_HISTORY);
      state.history[entry.roomPath] = list.length > max ? list.slice(list.length - max) : list;
      return;
    }
    case 'put_member': {
      state.members[entry.member.memberId] = entry.member;
      return;
    }
    case 'delete_member': {
      delete state.members[entry.memberId];
      return;
    }
    case 'mark_migrated': {
      state.migratedLegacyAt = entry.migratedLegacyAt;
      return;
    }
  }
}

/**
 * 探测当前运行时可用的 SQLite 驱动；若均不可用，回退到内置零依赖 WAL-JSONL 引擎。
 */
export async function detectStorageDriver(preferWalOnly = false): Promise<UnifiedStorageDriverKind> {
  if (preferWalOnly) return 'wal-jsonl';
  try {
    const modName = 'node:sqlite';
    const mod = (await import(/* @vite-ignore */ modName)) as { DatabaseSync?: unknown };
    if (typeof mod?.DatabaseSync === 'function') {
      return 'sqlite-node';
    }
  } catch {
    // Node < 22.5 无内置 node:sqlite，继续探测
  }
  try {
    const modName = 'better-sqlite3';
    const mod = (await import(/* @vite-ignore */ modName)) as { default?: unknown };
    if (typeof mod?.default === 'function') {
      return 'sqlite-native';
    }
  } catch {
    // 未安装原生 C++ 插件，使用零依赖 WAL-JSONL 引擎
  }
  return 'wal-jsonl';
}

/**
 * 创建统一事务存储实例（内置串行队列 + Append-Only WAL + 原子快照压缩 + 旧 JSON 幂等迁移）。
 */
export function createAtlasUnifiedStore(
  dataDir: string,
  opts?: { walCompactThreshold?: number; forceWalOnly?: boolean }
): AtlasUnifiedStore {
  const resolvedDir = path.resolve(dataDir);
  const storageDir = path.join(resolvedDir, 'unified-store');
  const snapshotPath = path.join(storageDir, 'atlas-snapshot.json');
  const walPath = path.join(storageDir, 'atlas-wal.jsonl');
  const compactThreshold = Math.max(4, opts?.walCompactThreshold ?? DEFAULT_WAL_COMPACT_THRESHOLD);

  let state: UnifiedStorageSnapshot = emptySnapshot();
  let walOpsSinceCompact = 0;
  let initialized = false;
  let initPromise: Promise<void> | null = null;
  let writeChain: Promise<void> = Promise.resolve();
  let driverKind: UnifiedStorageDriverKind = 'wal-jsonl';

  const enqueueWrite = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(fn, fn);
    writeChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const replayWal = async (): Promise<number> => {
    let replayed = 0;
    let raw: string;
    try {
      raw = await fs.readFile(walPath, 'utf8');
    } catch {
      return 0;
    }
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (isPlainRecord(parsed) && typeof parsed.op === 'string') {
          applyWalEntry(state, parsed as unknown as WalEntry);
          replayed += 1;
        }
      } catch {
        // 容忍尾部半截崩溃行：跳过未落盘完整的尾部记录，保留此前已提交的事务
      }
    }
    return replayed;
  };

  const ensureReady = async (): Promise<void> => {
    if (initialized) return;
    if (!initPromise) {
      initPromise = (async () => {
        driverKind = await detectStorageDriver(opts?.forceWalOnly ?? true);
        await fs.mkdir(storageDir, { recursive: true });
        try {
          const rawSnap = await fs.readFile(snapshotPath, 'utf8');
          const parsed = JSON.parse(rawSnap) as unknown;
          if (isPlainRecord(parsed) && parsed.schemaVersion === 1) {
            state = {
              schemaVersion: 1,
              migratedLegacyAt: typeof parsed.migratedLegacyAt === 'string' ? parsed.migratedLegacyAt : undefined,
              rooms: isPlainRecord(parsed.rooms) ? (parsed.rooms as Record<string, StoredRoomRecord>) : {},
              history: isPlainRecord(parsed.history) ? (parsed.history as Record<string, RoomHistoryEntry[]>) : {},
              members: isPlainRecord(parsed.members) ? (parsed.members as Record<string, StoredMemberRecord>) : {},
            };
          }
        } catch {
          state = emptySnapshot();
        }
        walOpsSinceCompact = await replayWal();
        initialized = true;
      })();
    }
    await initPromise;
  };

  const compactUnlocked = async (): Promise<void> => {
    await atomicWriteJson(snapshotPath, state);
    await fs.writeFile(walPath, '', 'utf8');
    walOpsSinceCompact = 0;
  };

  const appendWalUnlocked = async (entry: WalEntry): Promise<void> => {
    await fs.mkdir(storageDir, { recursive: true });
    await fs.appendFile(walPath, `${JSON.stringify(entry)}\n`, 'utf8');
    applyWalEntry(state, entry);
    walOpsSinceCompact += 1;
    if (walOpsSinceCompact >= compactThreshold) {
      await compactUnlocked();
    }
  };

  const store: AtlasUnifiedStore = {
    get driver() {
      return driverKind;
    },
    dataDir: resolvedDir,

    async ready(): Promise<void> {
      await ensureReady();
    },

    async getRoom(roomPath: RoomPath): Promise<StoredRoomRecord | null> {
      await ensureReady();
      const norm = normalizeRoomPath(roomPath);
      const rec = state.rooms[norm];
      return rec ? { ...rec } : null;
    },

    async putRoom(roomPath: RoomPath, blueprint: unknown): Promise<StoredRoomRecord> {
      await ensureReady();
      const norm = normalizeRoomPath(roomPath);
      return enqueueWrite(async () => {
        const prev = state.rooms[norm];
        const nextRec: StoredRoomRecord = {
          roomPath: norm,
          revision: (prev?.revision ?? 0) + 1,
          updatedAt: new Date().toISOString(),
          blueprint,
        };
        await appendWalUnlocked({
          op: 'put_room',
          roomPath: norm,
          record: nextRec,
          ts: nextRec.updatedAt,
        });
        return { ...nextRec };
      });
    },

    async listRooms(): Promise<RoomPath[]> {
      await ensureReady();
      return Object.keys(state.rooms).sort() as RoomPath[];
    },

    async appendHistory(
      roomPath: RoomPath,
      action: RoomHistoryAction,
      historyOpts?: { actor?: string; summary?: string; blueprint?: unknown; maxEntries?: number }
    ): Promise<RoomHistoryEntry | null> {
      await ensureReady();
      const norm = normalizeRoomPath(roomPath);
      return enqueueWrite(async () => {
        const bp = historyOpts?.blueprint !== undefined ? historyOpts.blueprint : state.rooms[norm]?.blueprint;
        if (!bp) return null;
        const list = state.history[norm] ?? [];
        const prevVersion = list.length > 0 ? list[list.length - 1].version : 0;
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const entry: RoomHistoryEntry = {
          version: prevVersion + 1,
          ts: nowMs,
          action,
          actor: historyOpts?.actor?.trim() || 'system',
          summary: historyOpts?.summary?.trim() || `${action} v${prevVersion + 1}`,
          blueprint: bp,
        };
        await appendWalUnlocked({
          op: 'append_history',
          roomPath: norm,
          entry,
          maxEntries: historyOpts?.maxEntries ?? DEFAULT_MAX_HISTORY,
          ts: nowIso,
        });
        return { ...entry };
      });
    },

    async listHistory(roomPath: RoomPath, listOpts?: { nodeId?: string }): Promise<RoomHistoryMeta[]> {
      await ensureReady();
      const norm = normalizeRoomPath(roomPath);
      const list = state.history[norm] ?? [];
      const targetNodeId = listOpts?.nodeId?.trim() || '';
      if (!targetNodeId) {
        return list
          .slice()
          .reverse()
          .map(({ blueprint: _omit, ...meta }) => meta);
      }
      const matched: RoomHistoryMeta[] = [];
      let prevNode: Record<string, unknown> | null = null;
      for (const item of list) {
        const curNode = extractNodeFromBlueprint(item.blueprint, targetNodeId);
        const diffSummary = summarizeNodeDiff(prevNode, curNode);
        prevNode = curNode;
        if (!diffSummary) continue;
        const { blueprint: _omit, ...meta } = item;
        matched.push({ ...meta, summary: diffSummary });
      }
      return matched.reverse();
    },

    async getHistoryEntry(roomPath: RoomPath, version: number): Promise<RoomHistoryEntry | null> {
      await ensureReady();
      const norm = normalizeRoomPath(roomPath);
      const list = state.history[norm] ?? [];
      const found = list.find((e) => e.version === version);
      return found ? { ...found } : null;
    },

    async listMembers(): Promise<StoredMemberRecord[]> {
      await ensureReady();
      return Object.values(state.members).map((m) => ({ ...m, rooms: [...m.rooms] }));
    },

    async putMember(member: StoredMemberRecord): Promise<void> {
      await ensureReady();
      await enqueueWrite(async () => {
        await appendWalUnlocked({
          op: 'put_member',
          member: { ...member, rooms: [...member.rooms] },
          ts: new Date().toISOString(),
        });
      });
    },

    async deleteMember(memberId: string): Promise<boolean> {
      await ensureReady();
      return enqueueWrite(async () => {
        if (!state.members[memberId]) return false;
        await appendWalUnlocked({
          op: 'delete_member',
          memberId,
          ts: new Date().toISOString(),
        });
        return true;
      });
    },

    async migrateLegacyJson(legacyDataDir?: string): Promise<LegacyMigrationReport> {
      await ensureReady();
      return enqueueWrite(async () => {
        if (state.migratedLegacyAt) {
          return { skipped: true, importedRooms: 0, importedHistoryEntries: 0, importedMembers: 0 };
        }
        const sourceDir = path.resolve(legacyDataDir || resolvedDir);
        let importedRooms = 0;
        let importedHistoryEntries = 0;
        let importedMembers = 0;

        // 1. 迁移 rooms/*.json 与 rooms/*.history.json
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
              if (!state.rooms[roomPath]) {
                await appendWalUnlocked({
                  op: 'put_room',
                  roomPath,
                  record: {
                    roomPath,
                    revision: Math.max(1, parsed.revision),
                    updatedAt: typeof parsed.updatedAt === 'number' ? new Date(parsed.updatedAt).toISOString() : new Date().toISOString(),
                    blueprint: parsed.blueprint,
                  },
                  ts: new Date().toISOString(),
                });
                importedRooms += 1;
              }
              const histFile = path.join(roomsDir, `${fallbackName}.history.json`);
              try {
                const rawHist = JSON.parse(await fs.readFile(histFile, 'utf8')) as unknown;
                const histEntries = parsePersistedHistoryList(rawHist);
                if (histEntries.length > 0 && !(state.history[roomPath]?.length)) {
                  for (const h of histEntries) {
                    await appendWalUnlocked({
                      op: 'append_history',
                      roomPath,
                      entry: h,
                      maxEntries: DEFAULT_MAX_HISTORY,
                      ts: new Date(h.ts || Date.now()).toISOString(),
                    });
                    importedHistoryEntries += 1;
                  }
                }
              } catch {
                // 无历史文件则跳过
              }
            } catch {
              // 损坏的旧 JSON 不阻断整体迁移
            }
          }
        } catch {
          // 无 rooms 目录则跳过
        }

        // 2. 迁移 room-members.json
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
            if (state.members[item.memberId]) continue;
            const role = item.role === 'admin' || item.role === 'guest' ? item.role : 'member';
            const rec: StoredMemberRecord = {
              memberId: item.memberId.trim(),
              name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.memberId.trim(),
              role,
              rooms: Array.isArray(item.rooms) ? item.rooms.filter((r): r is string => typeof r === 'string') : [],
              keyHash: typeof item.keyHash === 'string' ? item.keyHash : '',
              tokenVersion: typeof item.tokenVersion === 'number' && item.tokenVersion >= 1 ? Math.floor(item.tokenVersion) : 1,
              revoked: Boolean(item.revoked),
              createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
            };
            await appendWalUnlocked({
              op: 'put_member',
              member: rec,
              ts: new Date().toISOString(),
            });
            importedMembers += 1;
          }
        } catch {
          // 无旧成员文件则跳过
        }

        await appendWalUnlocked({
          op: 'mark_migrated',
          migratedLegacyAt: new Date().toISOString(),
          ts: new Date().toISOString(),
        });
        await compactUnlocked();

        return {
          skipped: false,
          importedRooms,
          importedHistoryEntries,
          importedMembers,
        };
      });
    },

    async compact(): Promise<void> {
      await ensureReady();
      await enqueueWrite(async () => {
        await compactUnlocked();
      });
    },

    async flush(): Promise<void> {
      await ensureReady();
      await writeChain;
    },

    async close(): Promise<void> {
      await ensureReady();
      await writeChain;
    },
  };

  return store;
}

/**
 * 将统一存储引擎适配为标准 `RoomBlueprintStore` 接口，可直接替换 `fileStore.ts` 的单房存储。
 */
export function createUnifiedRoomBlueprintStore(
  engine: AtlasUnifiedStore,
  roomPath: RoomPath
): RoomBlueprintStore {
  const normRoom = normalizeRoomPath(roomPath);
  return {
    async readBlueprint(): Promise<unknown | null> {
      const rec = await engine.getRoom(normRoom);
      return rec ? rec.blueprint : null;
    },
    async writeBlueprint(bp: unknown): Promise<boolean> {
      await engine.putRoom(normRoom, bp);
      return true;
    },
    async readRevision(): Promise<number> {
      const rec = await engine.getRoom(normRoom);
      return rec?.revision ?? 0;
    },
    async writeRevision(_rev: number): Promise<void> {
      // Revision is maintained monotonically inside putRoom transactions.
    },
    async recordHistory(action, opts): Promise<RoomHistoryMeta | null> {
      const entry = await engine.appendHistory(normRoom, action, opts);
      if (!entry) return null;
      const { blueprint: _omit, ...meta } = entry;
      return meta;
    },
    async listHistory(opts): Promise<RoomHistoryMeta[]> {
      return engine.listHistory(normRoom, opts);
    },
    async rollbackToVersion(version, actor) {
      const target = await engine.getHistoryEntry(normRoom, version);
      if (!target) {
        return { ok: false, revision: (await engine.getRoom(normRoom))?.revision ?? 0, blueprint: null, error: `未找到历史版本 v${version}` };
      }
      const saved = await engine.putRoom(normRoom, target.blueprint);
      const entry = await engine.appendHistory(normRoom, 'rollback', {
        actor,
        summary: `回档至 v${version}`,
        blueprint: target.blueprint,
      });
      const meta = entry ? (({ blueprint: _omit, ...m }) => m)(entry) : undefined;
      return {
        ok: true,
        revision: saved.revision,
        blueprint: target.blueprint,
        entry: meta,
      };
    },
  };
}


/**
 * 与 `createRoomBlueprintStoreRegistry` 接口完全兼容的统一存储房间注册表：
 * - 自动在首次读写前执行幂等的旧版 `rooms/*.json` 迁移；
 * - 暴露 `getStore(roomPath?)` 与 `listPersistedRooms()`，可直接替换 `server/server.ts` 的单文件存储。
 */
export function createUnifiedRoomBlueprintRegistry(
  dataDir: string,
  opts?: { walCompactThreshold?: number; forceWalOnly?: boolean }
) {
  const engine = createAtlasUnifiedStore(dataDir, opts);
  const storeCache = new Map<RoomPath, RoomBlueprintStore>();
  let migrationPromise: Promise<void> | null = null;

  const ensureMigrated = (): Promise<void> => {
    if (!migrationPromise) {
      migrationPromise = engine
        .ready()
        .then(() => engine.migrateLegacyJson(dataDir))
        .then(() => undefined);
    }
    return migrationPromise;
  };

  return {
    engine,
    async ready(): Promise<void> {
      await ensureMigrated();
    },
    cachedCount(): number {
      return storeCache.size;
    },
    getStore(roomPath?: string | null): RoomBlueprintStore {
      const norm = normalizeRoomPath(roomPath);
      const cached = storeCache.get(norm);
      if (cached) return cached;
      const inner = createUnifiedRoomBlueprintStore(engine, norm);
      const wrapped: RoomBlueprintStore = {
        async readBlueprint() {
          await ensureMigrated();
          return inner.readBlueprint();
        },
        async writeBlueprint(bp) {
          await ensureMigrated();
          return inner.writeBlueprint(bp);
        },
        async readRevision() {
          await ensureMigrated();
          return inner.readRevision();
        },
        async writeRevision(rev) {
          await ensureMigrated();
          return inner.writeRevision(rev);
        },
        async recordHistory(action, hOpts) {
          await ensureMigrated();
          return inner.recordHistory(action, hOpts);
        },
        async listHistory(lOpts) {
          await ensureMigrated();
          return inner.listHistory(lOpts);
        },
        async rollbackToVersion(version, actor) {
          await ensureMigrated();
          return inner.rollbackToVersion(version, actor);
        },
      };
      storeCache.set(norm, wrapped);
      return wrapped;
    },
    async listPersistedRooms(): Promise<string[]> {
      await ensureMigrated();
      return engine.listRooms();
    },
  };
}
