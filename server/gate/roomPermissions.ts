/**
 * @file server/gate/roomPermissions.ts
 * @description 房间级成员权限管理与「一人一 Cookie」无状态+可吊销签发校验模块。
 *
 * 设计要点：
 * - 每个成员拥有独立的 `memberId`、`key`、`role`、`rooms`（房间白名单）与 `tokenVersion`；
 * - 兑换后签发的 `atlas_member_session` HttpOnly Cookie 包含 `mid`、`role`、`rooms`、`tv` 及每次随机 `jti`，
 *   确保每个成员的 Cookie 互不相同，且管理员可通过 `revokeMember()` 单独吊销某个成员而不影响其他人；
 * - 权限分层：
 *   - `admin`：全房间读/运行/发布/回档 + 成员管理；
 *   - `member`：仅授权房间内可读/运行/发布/回档，跨房间写操作返回 403；
 *   - `guest`：公开只读模式下可看画布、禁止运行卡片 JS 与写入，默认可通过 Git Proxy 互动。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeRoomPath } from '../../src/core/sync/roomPath';
import { parseCookieValue } from './authSession';

export const ATLAS_MEMBER_COOKIE_NAME = 'atlas_member_session';

export type RoomRole = 'admin' | 'member' | 'guest';
export type RoomAction = 'read' | 'run' | 'write' | 'admin';

export interface RoomMemberRecord {
  memberId: string;
  name: string;
  key: string;
  role: RoomRole;
  rooms: string[];
  disabled?: boolean;
  tokenVersion: number;
}

export interface PublicRoomMemberView {
  memberId: string;
  name: string;
  role: RoomRole;
  rooms: string[];
  disabled: boolean;
  tokenVersion: number;
}

export interface MemberCookiePayload {
  mid: string;
  name: string;
  role: RoomRole;
  rooms: string[];
  tv: number;
  jti: string;
  exp: number;
}

export interface ResolvedRoomIdentity {
  role: RoomRole;
  memberId: string | null;
  name: string;
  rooms: string[];
  source: 'no_auth' | 'save_key' | 'save_cookie' | 'member_cookie' | 'session_cookie' | 'guest';
}

export function deriveMemberCookieSecret(baseSecret: string): string {
  const trimmed = String(baseSecret || '').trim();
  if (!trimmed) return '';
  return crypto.createHmac('sha256', trimmed).update('atlas-member-cookie-v1').digest('hex');
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(raw: string): Buffer | null {
  if (!raw || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  const pad = raw.length % 4 === 0 ? '' : '='.repeat(4 - (raw.length % 4));
  const b64 = raw.replace(/-/g, '+').replace(/_/g, '/') + pad;
  try {
    return Buffer.from(b64, 'base64');
  } catch {
    return null;
  }
}

function timingSafeEqualsSha256(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function sanitizeRoomPattern(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (trimmed === '*') return '*';
  if (trimmed.endsWith('/*')) {
    const prefix = normalizeRoomPath(trimmed.slice(0, -2));
    return prefix ? `${prefix}/*` : '*';
  }
  return normalizeRoomPath(trimmed);
}

/** 校验目标房间路径是否命中成员的房间白名单（支持 `*`、精确匹配、`team-a/*` 前缀匹配）。 */
export function roomMatchesPatterns(roomPath: string, patterns: readonly string[]): boolean {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  const normRoom = normalizeRoomPath(roomPath);
  for (const raw of patterns) {
    const pat = sanitizeRoomPattern(raw);
    if (!pat) continue;
    if (pat === '*') return true;
    if (pat.endsWith('/*')) {
      const prefix = pat.slice(0, -2);
      if (normRoom === prefix || normRoom.startsWith(`${prefix}/`)) return true;
    } else if (normRoom === pat) {
      return true;
    }
  }
  return false;
}

/** 为指定成员签发专属的 HMAC-SHA256 HttpOnly Cookie 令牌（含随机 jti，确保一人一 Cookie）。 */
export function issueMemberCookieToken(
  secret: string,
  member: Pick<RoomMemberRecord, 'memberId' | 'name' | 'role' | 'rooms' | 'tokenVersion'>,
  ttlSec = 86400,
  nowMs = Date.now()
): string {
  const safeTtl = Math.max(60, Math.floor(ttlSec));
  const payload: MemberCookiePayload = {
    mid: member.memberId,
    name: member.name,
    role: member.role,
    rooms: member.rooms,
    tv: Math.max(1, Math.floor(member.tokenVersion || 1)),
    jti: crypto.randomBytes(12).toString('hex'),
    exp: Math.floor(nowMs / 1000) + safeTtl,
  };
  const payloadB64 = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest();
  return `${payloadB64}.${toBase64Url(sig)}`;
}

/** 校验成员 Cookie 签名与过期时间。 */
export function verifyMemberCookieToken(
  secret: string,
  token: string,
  nowMs = Date.now()
): { valid: true; payload: MemberCookiePayload } | { valid: false } {
  if (!secret || !token) return { valid: false };
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return { valid: false };

  const payloadB64 = token.slice(0, dot);
  const sigB64 = token.slice(dot + 1);
  const providedSig = fromBase64Url(sigB64);
  if (!providedSig) return { valid: false };

  const expectedSig = crypto.createHmac('sha256', secret).update(payloadB64).digest();
  if (providedSig.length !== expectedSig.length) return { valid: false };
  if (!crypto.timingSafeEqual(providedSig, expectedSig)) return { valid: false };

  const payloadBuf = fromBase64Url(payloadB64);
  if (!payloadBuf) return { valid: false };
  try {
    const parsed = JSON.parse(payloadBuf.toString('utf8')) as Partial<MemberCookiePayload>;
    if (
      typeof parsed.mid !== 'string' ||
      !parsed.mid.trim() ||
      (parsed.role !== 'admin' && parsed.role !== 'member' && parsed.role !== 'guest') ||
      !Array.isArray(parsed.rooms) ||
      typeof parsed.tv !== 'number' ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return { valid: false };
    }
    if (Math.floor(nowMs / 1000) >= parsed.exp) {
      return { valid: false };
    }
    return {
      valid: true,
      payload: {
        mid: parsed.mid,
        name: typeof parsed.name === 'string' ? parsed.name : parsed.mid,
        role: parsed.role,
        rooms: parsed.rooms.map((r) => String(r)),
        tv: parsed.tv,
        jti: typeof parsed.jti === 'string' ? parsed.jti : '',
        exp: parsed.exp,
      },
    };
  } catch {
    return { valid: false };
  }
}

function normalizeMemberInput(raw: unknown): RoomMemberRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const memberId = String(obj.memberId || obj.id || '').trim();
  const key = String(obj.key || '').trim();
  if (!memberId || !/^[a-zA-Z0-9._-]{1,64}$/.test(memberId)) return null;
  if (!key) return null;
  const rawRole = String(obj.role || 'member').trim().toLowerCase();
  const role: RoomRole = rawRole === 'admin' ? 'admin' : rawRole === 'guest' ? 'guest' : 'member';
  const rawRooms = Array.isArray(obj.rooms) ? obj.rooms : [];
  const rooms = rawRooms.map((r) => sanitizeRoomPattern(String(r))).filter(Boolean);
  const name = String(obj.name || memberId).trim().slice(0, 64) || memberId;
  const tokenVersion = Math.max(1, Math.floor(Number(obj.tokenVersion || 1) || 1));
  return {
    memberId,
    name,
    key,
    role,
    rooms: rooms.length > 0 ? rooms : role === 'admin' ? ['*'] : [],
    disabled: Boolean(obj.disabled),
    tokenVersion,
  };
}

export interface RoomMemberPersistenceSink {
  listMembers(): Promise<Array<{
    memberId: string;
    name: string;
    role: RoomRole;
    rooms: string[];
    keyHash: string;
    tokenVersion: number;
    revoked: boolean;
    createdAt: string;
  }>>;
  putMember(member: {
    memberId: string;
    name: string;
    role: RoomRole;
    rooms: string[];
    keyHash: string;
    tokenVersion: number;
    revoked: boolean;
    createdAt: string;
  }): Promise<void>;
  deleteMember(memberId: string): Promise<boolean>;
}

export interface RoomPermissionRegistry {
  hasConfiguredMembers(): boolean;
  authenticateKey(providedKey: string): RoomMemberRecord | null;
  resolveMemberFromCookie(secret: string, cookieHeader: string | undefined): RoomMemberRecord | null;
  getMember(memberId: string): RoomMemberRecord | null;
  listPublicMembers(): PublicRoomMemberView[];
  upsertMember(input: {
    memberId: string;
    name?: string;
    key?: string;
    role?: RoomRole;
    rooms?: string[];
    disabled?: boolean;
  }): { member: RoomMemberRecord; generatedKey?: string };
  revokeMember(memberId: string, opts?: { disable?: boolean }): RoomMemberRecord | null;
  deleteMember(memberId: string): boolean;
  hydrateFromStore(): Promise<void>;
}

export function createRoomPermissionRegistry(opts: {
  initialMembersJson?: string;
  dataDir?: string;
  memberStore?: RoomMemberPersistenceSink;
} = {}): RoomPermissionRegistry {
  const members = new Map<string, RoomMemberRecord>();
  const persistPath = opts.dataDir ? path.join(opts.dataDir, 'room-members.json') : '';

  const loadArray = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const norm = normalizeMemberInput(item);
      if (norm) members.set(norm.memberId, norm);
    }
  };

  if (opts.initialMembersJson && opts.initialMembersJson.trim()) {
    try {
      loadArray(JSON.parse(opts.initialMembersJson));
    } catch (err) {
      console.warn('[atlas] Failed to parse ATLAS_ROOM_MEMBERS_JSON:', err instanceof Error ? err.message : String(err));
    }
  }

  if (persistPath && fs.existsSync(persistPath)) {
    try {
      loadArray(JSON.parse(fs.readFileSync(persistPath, 'utf8')));
    } catch (err) {
      console.warn('[atlas] Failed to load room-members.json:', err instanceof Error ? err.message : String(err));
    }
  }

  const syncMemberToStore = (rec: RoomMemberRecord) => {
    if (!opts.memberStore) return;
    void opts.memberStore.putMember({
      memberId: rec.memberId,
      name: rec.name,
      role: rec.role,
      rooms: [...rec.rooms],
      keyHash: rec.key,
      tokenVersion: rec.tokenVersion,
      revoked: Boolean(rec.disabled),
      createdAt: new Date().toISOString(),
    }).catch((err) => {
      console.warn('[atlas] Failed to persist member to unified store:', err instanceof Error ? err.message : String(err));
    });
  };

  const persist = () => {
    if (opts.memberStore) return;
    if (!persistPath) return;
    fs.mkdirSync(path.dirname(persistPath), { recursive: true });
    const tmp = `${persistPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(Array.from(members.values()), null, 2), 'utf8');
    fs.renameSync(tmp, persistPath);
  };

  const toPublic = (m: RoomMemberRecord): PublicRoomMemberView => ({
    memberId: m.memberId,
    name: m.name,
    role: m.role,
    rooms: m.rooms.slice(),
    disabled: Boolean(m.disabled),
    tokenVersion: m.tokenVersion,
  });

  return {
    hasConfiguredMembers() {
      return members.size > 0;
    },
    authenticateKey(providedKey: string): RoomMemberRecord | null {
      const trimmed = String(providedKey || '').trim();
      if (!trimmed) return null;
      let matched: RoomMemberRecord | null = null;
      for (const m of members.values()) {
        if (!m.disabled && timingSafeEqualsSha256(m.key, trimmed)) {
          matched = m;
        }
      }
      return matched;
    },
    resolveMemberFromCookie(secret: string, cookieHeader: string | undefined): RoomMemberRecord | null {
      if (!secret || !cookieHeader) return null;
      const rawToken = parseCookieValue(cookieHeader, ATLAS_MEMBER_COOKIE_NAME).trim();
      if (!rawToken) return null;
      const verified = verifyMemberCookieToken(secret, rawToken);
      if (!verified.valid) return null;
      const live = members.get(verified.payload.mid);
      if (!live || live.disabled) return null;
      if (live.tokenVersion !== verified.payload.tv) return null;
      return live;
    },
    getMember(memberId: string): RoomMemberRecord | null {
      return members.get(String(memberId || '').trim()) ?? null;
    },
    listPublicMembers(): PublicRoomMemberView[] {
      return Array.from(members.values()).map(toPublic);
    },
    upsertMember(input) {
      const memberId = String(input.memberId || '').trim();
      if (!memberId || !/^[a-zA-Z0-9._-]{1,64}$/.test(memberId)) {
        throw new Error('memberId 仅支持 1-64 位字母、数字、._-');
      }
      const existing = members.get(memberId);
      let generatedKey: string | undefined;
      let key = String(input.key || '').trim();
      if (!key) {
        if (existing) {
          key = existing.key;
        } else {
          generatedKey = `atlas_m_${crypto.randomBytes(18).toString('hex')}`;
          key = generatedKey;
        }
      }
      const role: RoomRole =
        input.role === 'admin' || input.role === 'member' || input.role === 'guest'
          ? input.role
          : existing?.role ?? 'member';
      const rooms = Array.isArray(input.rooms)
        ? input.rooms.map((r) => sanitizeRoomPattern(String(r))).filter(Boolean)
        : existing?.rooms ?? (role === 'admin' ? ['*'] : []);
      const record: RoomMemberRecord = {
        memberId,
        name: String(input.name ?? existing?.name ?? memberId).trim().slice(0, 64) || memberId,
        key,
        role,
        rooms,
        disabled: input.disabled !== undefined ? Boolean(input.disabled) : Boolean(existing?.disabled),
        tokenVersion: existing ? existing.tokenVersion : 1,
      };
      members.set(memberId, record);
      syncMemberToStore(record);
      persist();
      return { member: record, generatedKey };
    },
    revokeMember(memberId: string, revokeOpts?: { disable?: boolean }): RoomMemberRecord | null {
      const existing = members.get(String(memberId || '').trim());
      if (!existing) return null;
      const updated: RoomMemberRecord = {
        ...existing,
        tokenVersion: existing.tokenVersion + 1,
        disabled: revokeOpts?.disable !== undefined ? Boolean(revokeOpts.disable) : existing.disabled,
      };
      members.set(updated.memberId, updated);
      syncMemberToStore(updated);
      persist();
      return updated;
    },
    deleteMember(memberId: string): boolean {
      const id = String(memberId || '').trim();
      const deleted = members.delete(id);
      if (deleted) {
        if (opts.memberStore) {
          void opts.memberStore.deleteMember(id).catch((err) => {
            console.warn('[atlas] Failed to delete member from unified store:', err instanceof Error ? err.message : String(err));
          });
        }
        persist();
      }
      return deleted;
    },
    async hydrateFromStore(): Promise<void> {
      if (!opts.memberStore) return;
      const stored = await opts.memberStore.listMembers();
      for (const s of stored) {
        if (!s.memberId || !s.keyHash) continue;
        if (members.has(s.memberId)) continue;
        members.set(s.memberId, {
          memberId: s.memberId,
          name: s.name || s.memberId,
          key: s.keyHash,
          role: s.role === 'admin' || s.role === 'guest' ? s.role : 'member',
          rooms: Array.isArray(s.rooms) ? [...s.rooms] : [],
          disabled: Boolean(s.revoked),
          tokenVersion: Math.max(1, Math.floor(s.tokenVersion || 1)),
        });
      }
    },
  };
}

/** 统一裁决某身份在指定房间是否可执行指定动作（read / run / write / admin）。 */
export function evaluateRoomPermission(
  identity: ResolvedRoomIdentity,
  roomPath: string,
  action: RoomAction,
  opts: { publicReadOnly: boolean }
): boolean {
  if (identity.source === 'no_auth' || identity.role === 'admin') {
    return true;
  }
  if (action === 'admin') {
    return false;
  }
  if (identity.role === 'member') {
    const inRoom = roomMatchesPatterns(roomPath, identity.rooms);
    if (inRoom) return true;
    return action === 'read' && opts.publicReadOnly;
  }
  // guest: 公开只读模式下仅允许 read，禁止 run 与 write
  return action === 'read' && opts.publicReadOnly;
}
