/**
 * @file fileStore.ts
 * @description 零外部依赖的原子文件持久化引擎（替代进程重启即丢数据的纯内存存储）。
 * - 蓝图底座（BlueprintStore）落盘到 `<dataDir>/blueprint.json`；
 * - 协同房间快照落盘到 `<dataDir>/rooms/<safeName>.json`；
 * - 所有写入均走「串行队列 + 写临时文件 + fs.rename 原子替换」，避免并发写坏或进程崩溃留半截 JSON；
 * - 所有磁盘读盘均经 `boundarySchemas.ts` 集中校验，绝不裸做 `JSON.parse(...) as T`。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type { RoomPath } from '../../src/core/types';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../../src/core/sync/roomPath';
import {
  parsePersistedBlueprintFile,
  parsePersistedHistoryList,
  type PersistedBlueprintFile,
  type RoomHistoryAction,
  type RoomHistoryEntry,
  type RoomHistoryMeta,
} from '../../src/core/boundarySchemas';
import {
  atomicWriteJson,
  extractNodeFromBlueprint,
  roomPathToFileKey,
  summarizeNodeDiff,
} from './storageUtils';
import type { RoomBlueprintStore } from './storageTypes';

export type { RoomHistoryAction, RoomHistoryEntry, RoomHistoryMeta };

async function safeReadUnknownJson(filePath: string): Promise<unknown> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export { roomPathToFileKey };
export type { RoomBlueprintStore };

const MAX_HISTORY_ENTRIES = 50;

function createSingleFileBlueprintStore(filePath: string, roomPath: RoomPath): RoomBlueprintStore {
  const historyPath = filePath.replace(/\.json$/i, '.history.json');
  let loaded = false;
  let loadPromise: Promise<void> | null = null;
  let revision = 1;
  let blueprint: unknown = null;
  let historyLoaded = false;
  let historyLoadPromise: Promise<void> | null = null;
  let historyEntries: RoomHistoryEntry[] = [];
  let lastBlueprintJson = '';
  let writeChain: Promise<void> = Promise.resolve();
  let inFlightWrites = 0;

  const ensureLoaded = async (): Promise<void> => {
    if (loaded) return;
    if (!loadPromise) {
      loadPromise = (async () => {
        const saved = parsePersistedBlueprintFile(await safeReadUnknownJson(filePath));
        if (saved) {
          revision = saved.revision;
          if (saved.blueprint !== undefined) {
            blueprint = saved.blueprint;
            try {
              lastBlueprintJson = JSON.stringify(blueprint);
            } catch {
              lastBlueprintJson = '';
            }
          }
        }
        loaded = true;
      })().finally(() => {
        loadPromise = null;
      });
    }
    await loadPromise;
  };

  const ensureHistoryLoaded = async (): Promise<void> => {
    if (historyLoaded) return;
    if (!historyLoadPromise) {
      historyLoadPromise = (async () => {
        historyEntries = parsePersistedHistoryList(
          await safeReadUnknownJson(historyPath),
          MAX_HISTORY_ENTRIES
        );
        historyLoaded = true;
      })().finally(() => {
        historyLoadPromise = null;
      });
    }
    await historyLoadPromise;
  };

  const enqueuePersistMain = (): Promise<void> => {
    const snap: PersistedBlueprintFile = {
      roomPath,
      revision,
      blueprint,
      updatedAt: Date.now(),
    };
    inFlightWrites += 1;
    const nextWrite = writeChain
      .then(() => atomicWriteJson(filePath, snap))
      .catch((err) => {
        console.error('[Atlas] persist blueprint failed:', filePath, err);
        throw err;
      })
      .finally(() => {
        inFlightWrites = Math.max(0, inFlightWrites - 1);
      });
    writeChain = nextWrite.catch(() => {});
    return nextWrite;
  };

  const enqueuePersistHistory = (): Promise<void> => {
    const snap = historyEntries.slice(-MAX_HISTORY_ENTRIES);
    inFlightWrites += 1;
    const nextWrite = writeChain
      .then(() => atomicWriteJson(historyPath, snap))
      .catch((err) => {
        console.error('[Atlas] persist history failed:', historyPath, err);
        throw err;
      })
      .finally(() => {
        inFlightWrites = Math.max(0, inFlightWrites - 1);
      });
    writeChain = nextWrite.catch(() => {});
    return nextWrite;
  };

  return {
    hasInFlightWrites() {
      return inFlightWrites > 0;
    },
    async readRevision() {
      await ensureLoaded();
      return revision;
    },
    async writeRevision(rev: number) {
      await ensureLoaded();
      revision = rev;
      await enqueuePersistMain();
    },
    async readBlueprint() {
      await ensureLoaded();
      return blueprint;
    },
    async writeBlueprint(bp: unknown) {
      await ensureLoaded();
      blueprint = bp;
      try {
        lastBlueprintJson = JSON.stringify(bp);
      } catch {
        lastBlueprintJson = '';
      }
      await enqueuePersistMain();
      return true;
    },
    async recordHistory(action, opts) {
      await ensureLoaded();
      await ensureHistoryLoaded();
      const targetBp = opts?.blueprint !== undefined ? opts.blueprint : blueprint;
      if (!targetBp || typeof targetBp !== 'object') return null;
      let serialized = '';
      try {
        serialized = JSON.stringify(targetBp);
      } catch {
        return null;
      }
      const latest = historyEntries[historyEntries.length - 1];
      if (action === 'collab' && latest) {
        try {
          if (JSON.stringify(latest.blueprint) === serialized) return null;
        } catch {
          // ignore
        }
      }
      const nextVersion = (latest?.version ?? 0) + 1;
      const entry: RoomHistoryEntry = {
        version: nextVersion,
        ts: Date.now(),
        action,
        actor: String(opts?.actor || 'system').slice(0, 80),
        summary: String(
          opts?.summary ||
            (action === 'publish' ? '发布蓝图' : action === 'rollback' ? '版本回档' : '协同变更')
        ).slice(0, 120),
        blueprint: JSON.parse(serialized),
      };
      historyEntries.push(entry);
      if (historyEntries.length > MAX_HISTORY_ENTRIES) {
        historyEntries = historyEntries.slice(-MAX_HISTORY_ENTRIES);
      }
      await enqueuePersistHistory();
      return {
        version: entry.version,
        ts: entry.ts,
        action: entry.action,
        actor: entry.actor,
        summary: entry.summary,
      };
    },
    async listHistory(opts) {
      await ensureHistoryLoaded();
      const targetNodeId = opts?.nodeId?.trim();
      if (!targetNodeId) {
        return historyEntries
          .slice()
          .reverse()
          .map(({ version, ts, action, actor, summary }) => ({
            version,
            ts,
            action,
            actor,
            summary,
          }));
      }
      const filtered: RoomHistoryMeta[] = [];
      let prevNode: Record<string, unknown> | null = null;
      for (const entry of historyEntries) {
        const curNode = extractNodeFromBlueprint(entry.blueprint, targetNodeId);
        const diffSummary = summarizeNodeDiff(prevNode, curNode);
        if (diffSummary !== null) {
          filtered.push({
            version: entry.version,
            ts: entry.ts,
            action: entry.action,
            actor: entry.actor,
            summary: entry.action === 'rollback' ? `${entry.summary}（${diffSummary}）` : diffSummary,
          });
        }
        prevNode = curNode;
      }
      return filtered.reverse();
    },
    async rollbackToVersion(version, actor = 'admin') {
      await ensureLoaded();
      await ensureHistoryLoaded();
      const target = historyEntries.find((e) => e.version === version);
      if (!target) {
        return { ok: false, revision, blueprint, error: `未找到版本 v${version}` };
      }
      let cloned: unknown;
      try {
        cloned = JSON.parse(JSON.stringify(target.blueprint));
      } catch {
        cloned = target.blueprint;
      }
      blueprint = cloned;
      revision += 1;
      try {
        lastBlueprintJson = JSON.stringify(cloned);
      } catch {
        lastBlueprintJson = '';
      }
      await enqueuePersistMain();

      const latest = historyEntries[historyEntries.length - 1];
      const rollbackEntry: RoomHistoryEntry = {
        version: (latest?.version ?? 0) + 1,
        ts: Date.now(),
        action: 'rollback',
        actor: String(actor || 'admin').slice(0, 80),
        summary: `回档至 v${version}`,
        blueprint: JSON.parse(lastBlueprintJson || 'null'),
      };
      historyEntries.push(rollbackEntry);
      if (historyEntries.length > MAX_HISTORY_ENTRIES) {
        historyEntries = historyEntries.slice(-MAX_HISTORY_ENTRIES);
      }
      await enqueuePersistHistory();
      return {
        ok: true,
        revision,
        blueprint: cloned,
        entry: {
          version: rollbackEntry.version,
          ts: rollbackEntry.ts,
          action: rollbackEntry.action,
          actor: rollbackEntry.actor,
          summary: rollbackEntry.summary,
        },
      };
    },
  };
}

/**
 * 按房间路径隔离的统一房间存储注册表（有界 LRU 缓存，REST 与 WS 共用同一实例与同一串行写队列）：
 * - 主状态落盘到 `<dataDir>/rooms/<roomPathToFileKey>.json`；
 * - 修改日志与回档快照落盘到 `<dataDir>/rooms/<roomPathToFileKey>.history.json`。
 */
export function createRoomBlueprintStoreRegistry(
  dataDir: string,
  maxCachedStores = 100
): {
  getStore: (roomPath?: string | null) => RoomBlueprintStore;
  cachedCount: () => number;
} {
  const cap = Math.max(1, Math.floor(maxCachedStores));
  const stores = new Map<RoomPath, RoomBlueprintStore>();
  return {
    getStore(roomPath?: string | null): RoomBlueprintStore {
      const normalized = normalizeRoomPath(roomPath);
      const isDefault = normalized === DEFAULT_ROOM_PATH || normalized === 'default';
      const cacheKey: RoomPath = isDefault ? DEFAULT_ROOM_PATH : normalized;
      const existing = stores.get(cacheKey);
      if (existing) {
        stores.delete(cacheKey);
        stores.set(cacheKey, existing);
        return existing;
      }
      const targetFile = path.join(dataDir, 'rooms', `${roomPathToFileKey(cacheKey)}.json`);
      const created = createSingleFileBlueprintStore(targetFile, normalized);
      stores.set(cacheKey, created);
      if (stores.size > cap) {
        for (const [candidateKey, candidateStore] of stores.entries()) {
          if (stores.size <= cap) break;
          if (candidateKey === cacheKey) continue;
          if (candidateStore.hasInFlightWrites?.()) continue;
          stores.delete(candidateKey);
        }
      }
      return created;
    },
    cachedCount(): number {
      return stores.size;
    },
  };
}

/** 列出已落盘的房间逻辑路径（优先读取文件内 roomPath，兼容老文件回退为文件键，排除 .history.json）。 */
export async function listPersistedRooms(dataDir: string): Promise<string[]> {
  const rooms = new Set<string>();
  const roomsDir = path.join(dataDir, 'rooms');
  try {
    const entries = await fs.readdir(roomsDir);
    for (const name of entries) {
      if (name.endsWith('.json') && !name.endsWith('.history.json')) {
        const parsed = parsePersistedBlueprintFile(await safeReadUnknownJson(path.join(roomsDir, name)));
        const logical = parsed?.roomPath || name.slice(0, -5);
        rooms.add(logical);
      }
    }
  } catch {
    // 目录尚未创建时忽略
  }
  return Array.from(rooms).sort();
}
