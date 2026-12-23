/**
 * @file server/storage/storageTypes.ts
 * @description 统一存储层共享类型契约（零运行时依赖，供 `unifiedStore.ts`、`sqliteBackend.ts`、
 * `roomServer.ts` 与路由层共享，彻底消除类型环与对旧 `fileStore.ts` 的依赖）。
 */

import type { BlueprintStore } from '../../src/core/net/apiCore';
import type { RoomPath } from '../../src/core/types';
import type {
  RoomHistoryAction,
  RoomHistoryEntry,
  RoomHistoryMeta,
} from '../../src/core/boundarySchemas';

export type UnifiedStorageDriverKind = 'sqlite-node' | 'sqlite-native';

export type RoomEntityKind = 'node' | 'annotation' | 'edge';

export type RoomEntityOp =
  | { op: 'upsert'; kind: RoomEntityKind; id: string; record: Record<string, unknown> }
  | { op: 'delete'; kind: RoomEntityKind; id: string };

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
  loadedRoomCount(): number;
  getRoom(roomPath: RoomPath): Promise<StoredRoomRecord | null>;
  putRoom(roomPath: RoomPath, blueprint: unknown): Promise<StoredRoomRecord>;
  /**
   * 仅按变更实体行增量写入房间 SQLite（`nodes` / `annotations` / `edges`），
   * 绝不序列化或重写未变更节点与整房 JSON。
   */
  applyEntityOps(roomPath: RoomPath, ops: RoomEntityOp[]): Promise<StoredRoomRecord>;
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

export interface RoomBlueprintStore extends BlueprintStore {
  hasInFlightWrites?: () => boolean;
  applyEntityOps?: (ops: RoomEntityOp[]) => Promise<number>;
  recordHistory: (
    action: RoomHistoryAction,
    opts?: { actor?: string; summary?: string; blueprint?: unknown }
  ) => Promise<RoomHistoryMeta | null>;
  listHistory: (opts?: { nodeId?: string }) => Promise<RoomHistoryMeta[]>;
  rollbackToVersion: (
    version: number,
    actor?: string
  ) => Promise<{ ok: boolean; revision: number; blueprint: unknown; entry?: RoomHistoryMeta; error?: string }>;
  rollbackNodeToVersion?: (
    nodeId: string,
    version: number,
    opts?: { fields?: string[]; actor?: string }
  ) => Promise<{ ok: boolean; revision: number; blueprint: unknown; node?: unknown; entry?: RoomHistoryMeta; error?: string }>;
}

export interface RoomBlueprintStoreRegistry {
  getStore: (roomPath?: string) => RoomBlueprintStore;
  cachedCount: () => number;
  listPersistedRooms?: () => Promise<string[]>;
}
