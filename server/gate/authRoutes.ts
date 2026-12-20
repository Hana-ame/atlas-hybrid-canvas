import express from 'express';
import { parseEnvBool } from '../envUtils';
import { normalizeRoomPath } from '../../src/core/sync/roomPath';
import {
  ATLAS_SAVE_COOKIE_NAME,
  ATLAS_SESSION_COOKIE_NAME,
  deriveSaveCookieSecret,
  issueSignedSessionToken,
  parseCookieValue,
  verifySignedSessionToken,
} from './authSession';
import {
  ATLAS_MEMBER_COOKIE_NAME,
  deriveMemberCookieSecret,
  evaluateRoomPermission,
  issueMemberCookieToken,
  type ResolvedRoomIdentity,
  type RoomPermissionRegistry,
  type RoomRole,
} from './roomPermissions';

export interface AuthRoutesDeps {
  app: express.Express;
  noAuth: boolean;
  authSessionSecret: string;
  blueprintSaveKey?: string;
  publicReadOnly?: boolean;
  corsAllowedOrigins: Set<string>;
  /** ATLAS_TRUST_PROXY：信任反向代理注入的 Remote-User / X-Forwarded-* 头 */
  trustProxy: boolean;
  /** 仅当对端 socket IP 命中环回或 ATLAS_TRUSTED_PROXIES 时返回 true */
  isTrustedProxyRequest?: (req: express.Request) => boolean;
  checkProxyRateLimit: (ip: string) => { ok: boolean; retryAfterSec?: number };
  getRealClientIp: (req: express.Request) => string;
  verifyTimingSafeKey: (expected: string, provided: string) => boolean;
  verifySaveKey?: (provided: string) => boolean;
  verifySaveCookie?: (req: express.Request) => boolean;
  verifyAdminAuth?: (req: express.Request) => boolean;
  extractRequestProxyToken?: (req: express.Request) => string;
  verifyProxyClientToken?: (provided: string) => boolean;
  roomPermissions?: RoomPermissionRegistry;
  resolveRequestIdentity?: (req: express.Request) => ResolvedRoomIdentity;
}

interface AuthFailureRecord {
  failures: number;
  lockedUntil: number;
  lastFailureAt: number;
}

function createSessionAuthFailureGuard(opts?: {
  maxFreeAttempts?: number;
  lockoutScheduleSec?: number[];
  resetWindowMs?: number;
  maxEntries?: number;
}) {
  const maxFreeAttempts = opts?.maxFreeAttempts ?? 3;
  const lockoutScheduleSec = opts?.lockoutScheduleSec ?? [60, 300, 900];
  const resetWindowMs = opts?.resetWindowMs ?? 30 * 60_000;
  const maxEntries = opts?.maxEntries ?? 10_000;
  const records = new Map<string, AuthFailureRecord>();

  const pruneIfNeeded = (now: number) => {
    if (records.size < maxEntries) return;
    for (const [ip, rec] of records.entries()) {
      if (now - rec.lastFailureAt > resetWindowMs && now >= rec.lockedUntil) {
        records.delete(ip);
      }
    }
    while (records.size >= maxEntries) {
      const oldestKey = records.keys().next().value;
      if (oldestKey === undefined) break;
      records.delete(oldestKey);
    }
  };

  return {
    checkLocked(ip: string, now = Date.now()) {
      const rec = records.get(ip);
      if (!rec) return { locked: false, retryAfterSec: 0, failures: 0 };
      if (now < rec.lockedUntil) {
        return {
          locked: true,
          retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)),
          failures: rec.failures,
        };
      }
      if (now - rec.lastFailureAt > resetWindowMs) {
        records.delete(ip);
        return { locked: false, retryAfterSec: 0, failures: 0 };
      }
      return { locked: false, retryAfterSec: 0, failures: rec.failures };
    },
    recordFailure(ip: string, now = Date.now()) {
      let rec = records.get(ip);
      if (!rec) pruneIfNeeded(now);
      if (!rec || now - rec.lastFailureAt > resetWindowMs) {
        rec = { failures: 0, lockedUntil: 0, lastFailureAt: now };
        records.set(ip, rec);
      }
      rec.failures += 1;
      rec.lastFailureAt = now;
      if (rec.failures > maxFreeAttempts) {
        const tierIdx = Math.min(rec.failures - maxFreeAttempts - 1, lockoutScheduleSec.length - 1);
        const lockSec = lockoutScheduleSec[tierIdx] || 60;
        rec.lockedUntil = now + lockSec * 1000;
        return { locked: true, retryAfterSec: lockSec, failures: rec.failures, remainingAttempts: 0 };
      }
      return {
        locked: false,
        retryAfterSec: 0,
        failures: rec.failures,
        remainingAttempts: Math.max(0, maxFreeAttempts - rec.failures),
      };
    },
    recordSuccess(ip: string) {
      records.delete(ip);
    },
  };
}

function buildHttpOnlyCookie(
  name: string,
  value: string,
  opts: { maxAgeSec: number; sameSite: 'SameSite=Strict' | 'SameSite=None'; secure: boolean; expire?: boolean }
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'HttpOnly',
    opts.sameSite,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(opts.maxAgeSec))}`,
  ];
  if (opts.expire) {
    parts.push('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  if (opts.secure || opts.sameSite === 'SameSite=None') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function registerAuthRoutes(deps: AuthRoutesDeps): void {
  const {
    app,
    noAuth,
    authSessionSecret,
    corsAllowedOrigins,
    trustProxy,
    isTrustedProxyRequest,
    checkProxyRateLimit,
    getRealClientIp,
    verifyTimingSafeKey,
    roomPermissions,
  } = deps;
  const blueprintSaveKey = String(deps.blueprintSaveKey ?? process.env.ATLAS_SAVE_KEY ?? '').trim();
  const publicReadOnly = Boolean(deps.publicReadOnly);
  const saveCookieSecret = deriveSaveCookieSecret(blueprintSaveKey);
  const memberCookieSecret = deriveMemberCookieSecret(authSessionSecret || blueprintSaveKey);
  const passwordAuthGuard = createSessionAuthFailureGuard();
  const keyExchangeGuard = createSessionAuthFailureGuard();

  const checkOrigin = (req: express.Request) => {
    const origin = String(req.header('origin') || '').trim();
    const host = String(req.header('host') || '').trim();
    const isTrustedPeer = isTrustedProxyRequest ? isTrustedProxyRequest(req) : false;
    const fwdHost = isTrustedPeer ? String(req.header('x-forwarded-host') || '').split(',')[0].trim() : '';
    const isSameOrigin = Boolean(
      origin && (
        (host && (origin === `http://${host}` || origin === `https://${host}`)) ||
        (fwdHost && (origin === `http://${fwdHost}` || origin === `https://${fwdHost}`))
      )
    );
    const isAllowedCorsOrigin = Boolean(origin && (corsAllowedOrigins.has('*') || corsAllowedOrigins.has(origin)));
    return { origin, isSameOrigin, isAllowedCorsOrigin, allowed: Boolean(origin && (noAuth || isSameOrigin || isAllowedCorsOrigin)) };
  };

  const resolveCookieAttrs = (req: express.Request, isSameOrigin: boolean, isAllowedCorsOrigin: boolean) => {
    const isTrustedPeer = isTrustedProxyRequest ? isTrustedProxyRequest(req) : trustProxy;
    const forwardedProto = String(req.header('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
    const isHttps = req.secure || (isTrustedPeer && forwardedProto === 'https');
    const sameSite: 'SameSite=Strict' | 'SameSite=None' =
      !isSameOrigin && isAllowedCorsOrigin && isHttps ? 'SameSite=None' : 'SameSite=Strict';
    return { isHttps, sameSite, isTrustedPeer };
  };

  const hasValidSaveCookie = (req: express.Request): boolean => {
    if (noAuth) return true;
    if (deps.verifySaveCookie) return deps.verifySaveCookie(req);
    if (!saveCookieSecret) return false;
    const token = parseCookieValue(req.header('cookie'), ATLAS_SAVE_COOKIE_NAME).trim();
    return Boolean(token && verifySignedSessionToken(saveCookieSecret, token).valid);
  };

  const hasValidSessionCookie = (req: express.Request): boolean => {
    if (noAuth || !authSessionSecret) return true;
    const cookieToken = parseCookieValue(req.header('cookie'), ATLAS_SESSION_COOKIE_NAME).trim();
    if (!cookieToken) return false;
    return verifySignedSessionToken(authSessionSecret, cookieToken).valid;
  };

  const resolveIdentity = (req: express.Request): ResolvedRoomIdentity => {
    if (deps.resolveRequestIdentity) return deps.resolveRequestIdentity(req);
    if (noAuth) {
      return { role: 'admin', memberId: null, name: 'no-auth', rooms: ['*'], source: 'no_auth' };
    }
    if (hasValidSaveCookie(req)) {
      return { role: 'admin', memberId: null, name: 'admin', rooms: ['*'], source: 'save_cookie' };
    }
    if (roomPermissions && memberCookieSecret) {
      const m = roomPermissions.resolveMemberFromCookie(memberCookieSecret, req.header('cookie'));
      if (m) {
        return { role: m.role, memberId: m.memberId, name: m.name, rooms: m.rooms, source: 'member_cookie' };
      }
    }
    return { role: 'guest', memberId: null, name: 'guest', rooms: [], source: 'guest' };
  };

  const isAdminReq = (req: express.Request): boolean => {
    if (noAuth) return true;
    if (deps.verifyAdminAuth) return deps.verifyAdminAuth(req);
    return resolveIdentity(req).role === 'admin';
  };

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'up',
      uptimeSec: Math.round(process.uptime()),
      no_auth: noAuth,
      authMode: noAuth ? 'no_auth' : authSessionSecret ? 'session' : 'open',
    });
  });

  app.get('/api/auth/status', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const room = normalizeRoomPath(String(req.query.room || req.header('x-room-path') || ''));
    const identity = resolveIdentity(req);
    const hasMemberCookie = identity.source === 'member_cookie';
    const hasSaveCookie = hasValidSaveCookie(req);
    const hasSessionCookie = hasValidSessionCookie(req);
    const canReadRoom = evaluateRoomPermission(identity, room, 'read', { publicReadOnly });
    const canRunScripts = evaluateRoomPermission(identity, room, 'run', { publicReadOnly });
    const canPublish = evaluateRoomPermission(identity, room, 'write', { publicReadOnly });

    res.json({
      ok: true,
      noAuth,
      publicReadOnly,
      authMode: noAuth ? 'no_auth' : authSessionSecret ? 'session' : 'open',
      room,
      role: identity.role,
      memberId: identity.memberId,
      name: identity.name,
      rooms: identity.rooms,
      hasSessionCookie,
      hasSaveCookie,
      hasMemberCookie,
      canReadRoom,
      canRunScripts,
      canPublish,
      gitProxyInteractive: true,
    });
  });

  app.post('/api/auth/key-exchange', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const clientIp = getRealClientIp(req);
    const rl = checkProxyRateLimit(clientIp);
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `密钥兑换过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return;
    }

    const originCheck = checkOrigin(req);
    if (!originCheck.allowed) {
      res.status(403).json({ ok: false, error: '缺少或非法的 Origin，拒绝兑换 HttpOnly Cookie' });
      return;
    }

    if (noAuth) {
      res.json({
        ok: true,
        noAuth: true,
        role: 'admin',
        memberId: null,
        name: 'no-auth',
        rooms: ['*'],
        hasSaveCookie: true,
        hasSessionCookie: true,
        hasMemberCookie: false,
        canRunScripts: true,
        canPublish: true,
        gitProxyInteractive: true,
        expiresInSec: 0,
      });
      return;
    }

    const lockState = keyExchangeGuard.checkLocked(clientIp);
    if (lockState.locked) {
      res.setHeader('Retry-After', String(lockState.retryAfterSec));
      res.status(429).json({
        ok: false,
        error: `密钥校验失败次数过多，IP 已临时锁定 ${lockState.retryAfterSec} 秒`,
        retryAfterSec: lockState.retryAfterSec,
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      key?: unknown;
      password?: unknown;
      cid?: unknown;
    };
    const providedKey = String(body.key || req.header('x-blueprint-save-key') || '').trim();
    const providedPassword = String(body.password || req.header('x-atlas-access-password') || '').trim();

    if (!providedKey && !providedPassword) {
      res.status(400).json({ ok: false, error: '请提供成员/保存密钥 (key) 或访问口令 (password)' });
      return;
    }

    const accessPassword = String(process.env.ATLAS_ACCESS_PASSWORD || '').trim();
    const matchedMember = providedKey && roomPermissions ? roomPermissions.authenticateKey(providedKey) : null;
    let saveKeyOk = false;
    let passwordOk = false;

    if (providedKey && !matchedMember) {
      const matchedGlobal = deps.verifySaveKey
        ? deps.verifySaveKey(providedKey)
        : Boolean(blueprintSaveKey && verifyTimingSafeKey(blueprintSaveKey, providedKey));
      if (!matchedGlobal) {
        const failRes = keyExchangeGuard.recordFailure(clientIp);
        if (failRes.locked) {
          res.setHeader('Retry-After', String(failRes.retryAfterSec));
          res.status(429).json({
            ok: false,
            error: `密钥校验失败次数过多，IP 已临时锁定 ${failRes.retryAfterSec} 秒`,
            retryAfterSec: failRes.retryAfterSec,
          });
          return;
        }
        res.status(401).json({
          ok: false,
          error: '密钥错误或未匹配任何成员/管理员密钥',
          remainingAttempts: failRes.remainingAttempts,
        });
        return;
      }
      saveKeyOk = true;
    }

    if (providedPassword) {
      if (!accessPassword || !verifyTimingSafeKey(accessPassword, providedPassword)) {
        const failRes = keyExchangeGuard.recordFailure(clientIp);
        if (failRes.locked) {
          res.setHeader('Retry-After', String(failRes.retryAfterSec));
          res.status(429).json({
            ok: false,
            error: `口令校验失败次数过多，IP 已临时锁定 ${failRes.retryAfterSec} 秒`,
            retryAfterSec: failRes.retryAfterSec,
          });
          return;
        }
        res.status(401).json({
          ok: false,
          error: '访问口令错误或服务端未配置 ATLAS_ACCESS_PASSWORD',
          remainingAttempts: failRes.remainingAttempts,
        });
        return;
      }
      passwordOk = true;
    }

    keyExchangeGuard.recordSuccess(clientIp);

    const { isHttps, sameSite } = resolveCookieAttrs(req, originCheck.isSameOrigin, originCheck.isAllowedCorsOrigin);
    const sub = matchedMember
      ? `member:${matchedMember.memberId}`
      : String(body.cid || clientIp || 'atlas-client');
    const cookies: string[] = [];
    const saveTtlSec = Math.max(60, Number(process.env.ATLAS_SAVE_COOKIE_TTL_SEC || 86400));
    const memberTtlSec = Math.max(60, Number(process.env.ATLAS_MEMBER_COOKIE_TTL_SEC || 86400));
    const sessionTtlSec = 3600;

    if (matchedMember && memberCookieSecret) {
      const memberToken = issueMemberCookieToken(memberCookieSecret, matchedMember, memberTtlSec);
      cookies.push(
        buildHttpOnlyCookie(ATLAS_MEMBER_COOKIE_NAME, memberToken, {
          maxAgeSec: memberTtlSec,
          sameSite,
          secure: isHttps,
        })
      );
      // 如果之前残留了管理员 save cookie 而本次切到了普通成员，清掉旧 save cookie 避免串权
      if (matchedMember.role !== 'admin') {
        cookies.push(
          buildHttpOnlyCookie(ATLAS_SAVE_COOKIE_NAME, '', {
            maxAgeSec: 0,
            sameSite,
            secure: isHttps,
            expire: true,
          })
        );
      } else if (saveCookieSecret) {
        const saveToken = issueSignedSessionToken(saveCookieSecret, `save:${matchedMember.memberId}`, saveTtlSec);
        cookies.push(
          buildHttpOnlyCookie(ATLAS_SAVE_COOKIE_NAME, saveToken, {
            maxAgeSec: saveTtlSec,
            sameSite,
            secure: isHttps,
          })
        );
        saveKeyOk = true;
      }
    } else if (saveKeyOk && saveCookieSecret) {
      const saveToken = issueSignedSessionToken(saveCookieSecret, `save:${sub}`, saveTtlSec);
      cookies.push(
        buildHttpOnlyCookie(ATLAS_SAVE_COOKIE_NAME, saveToken, {
          maxAgeSec: saveTtlSec,
          sameSite,
          secure: isHttps,
        })
      );
      // 切到全局管理员时，如请求仍携带旧成员 cookie 则顺手清空
      if (parseCookieValue(req.headers.cookie, ATLAS_MEMBER_COOKIE_NAME)) {
        cookies.push(
          buildHttpOnlyCookie(ATLAS_MEMBER_COOKIE_NAME, '', {
            maxAgeSec: 0,
            sameSite,
            secure: isHttps,
            expire: true,
          })
        );
      }
    }

    const shouldIssueSession = Boolean(authSessionSecret && (passwordOk || saveKeyOk || matchedMember));
    if (shouldIssueSession) {
      const sessionToken = issueSignedSessionToken(authSessionSecret, sub, sessionTtlSec);
      cookies.push(
        buildHttpOnlyCookie(ATLAS_SESSION_COOKIE_NAME, sessionToken, {
          maxAgeSec: sessionTtlSec,
          sameSite,
          secure: isHttps,
        })
      );
    }

    if (cookies.length > 0) {
      res.setHeader('Set-Cookie', cookies);
    }

    const role: RoomRole = matchedMember ? matchedMember.role : saveKeyOk ? 'admin' : 'guest';
    res.json({
      ok: true,
      role,
      memberId: matchedMember ? matchedMember.memberId : null,
      name: matchedMember ? matchedMember.name : saveKeyOk ? 'admin' : 'guest',
      rooms: matchedMember ? matchedMember.rooms : saveKeyOk ? ['*'] : [],
      hasSaveCookie: saveKeyOk,
      hasMemberCookie: Boolean(matchedMember),
      hasSessionCookie: shouldIssueSession || !authSessionSecret,
      canRunScripts: role !== 'guest',
      canPublish: role !== 'guest',
      gitProxyInteractive: true,
      expiresInSec: matchedMember ? memberTtlSec : saveKeyOk ? saveTtlSec : sessionTtlSec,
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const originCheck = checkOrigin(req);
    if (!originCheck.allowed) {
      res.status(403).json({ ok: false, error: '缺少或非法的 Origin，拒绝清除凭证' });
      return;
    }
    const { isHttps, sameSite } = resolveCookieAttrs(req, originCheck.isSameOrigin, originCheck.isAllowedCorsOrigin);
    res.setHeader('Set-Cookie', [
      buildHttpOnlyCookie(ATLAS_SESSION_COOKIE_NAME, '', { maxAgeSec: 0, sameSite, secure: isHttps, expire: true }),
      buildHttpOnlyCookie(ATLAS_SAVE_COOKIE_NAME, '', { maxAgeSec: 0, sameSite, secure: isHttps, expire: true }),
      buildHttpOnlyCookie(ATLAS_MEMBER_COOKIE_NAME, '', { maxAgeSec: 0, sameSite, secure: isHttps, expire: true }),
    ]);
    res.json({ ok: true });
  });

  // ---------------------------------------------------------------
  // 房间成员管理接口（仅管理员可调用；不回显已有成员明文 key）
  // ---------------------------------------------------------------
  if (roomPermissions) {
    app.get('/api/admin/room-members', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!isAdminReq(req)) {
        res.status(401).json({ ok: false, error: '需要管理员权限访问成员列表' });
        return;
      }
      res.json({ ok: true, members: roomPermissions.listPublicMembers() });
    });

    app.post('/api/admin/room-members', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!isAdminReq(req)) {
        res.status(401).json({ ok: false, error: '需要管理员权限管理房间成员' });
        return;
      }
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        memberId?: unknown;
        name?: unknown;
        key?: unknown;
        role?: unknown;
        rooms?: unknown;
        disabled?: unknown;
      };
      try {
        const { member, generatedKey } = roomPermissions.upsertMember({
          memberId: String(body.memberId || ''),
          name: body.name !== undefined ? String(body.name) : undefined,
          key: body.key !== undefined ? String(body.key) : undefined,
          role:
            body.role === 'admin' || body.role === 'member' || body.role === 'guest'
              ? body.role
              : undefined,
          rooms: Array.isArray(body.rooms) ? body.rooms.map((r) => String(r)) : undefined,
          disabled: body.disabled !== undefined ? Boolean(body.disabled) : undefined,
        });
        const firstRoom = member.rooms.find((r) => r !== '*' && !r.endsWith('/*'));
        const nextQuery = firstRoom ? `&next=/${encodeURIComponent(firstRoom)}` : '&next=/';
        res.json({
          ok: true,
          member: {
            memberId: member.memberId,
            name: member.name,
            role: member.role,
            rooms: member.rooms,
            disabled: Boolean(member.disabled),
            tokenVersion: member.tokenVersion,
          },
          ...(generatedKey
            ? { generatedKey, authPath: `/auth#key=${encodeURIComponent(generatedKey)}${nextQuery}` }
            : {}),
        });
      } catch (err) {
        res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });

    app.post('/api/admin/room-members/:memberId/revoke', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!isAdminReq(req)) {
        res.status(401).json({ ok: false, error: '需要管理员权限吊销成员凭证' });
        return;
      }
      const memberId = String(req.params.memberId || '').trim();
      const disable = Boolean((req.body as { disable?: unknown } | undefined)?.disable);
      const updated = roomPermissions.revokeMember(memberId, { disable: disable ? true : undefined });
      if (!updated) {
        res.status(404).json({ ok: false, error: `成员不存在：${memberId}` });
        return;
      }
      res.json({
        ok: true,
        member: {
          memberId: updated.memberId,
          name: updated.name,
          role: updated.role,
          rooms: updated.rooms,
          disabled: Boolean(updated.disabled),
          tokenVersion: updated.tokenVersion,
        },
      });
    });

    app.delete('/api/admin/room-members/:memberId', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!isAdminReq(req)) {
        res.status(401).json({ ok: false, error: '需要管理员权限删除成员' });
        return;
      }
      const memberId = String(req.params.memberId || '').trim();
      const deleted = roomPermissions.deleteMember(memberId);
      if (!deleted) {
        res.status(404).json({ ok: false, error: `成员不存在：${memberId}` });
        return;
      }
      res.json({ ok: true, memberId });
    });
  }

  // 从请求头或 HttpOnly Cookie 提取会话/代理令牌（不再依赖 URL 查询参数透传长期 bearer token）

  app.post('/api/auth/session', (req, res) => {
    const rl = checkProxyRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `会话签发过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return;
    }
    if (noAuth || !authSessionSecret) {
      res.json({ ok: true, token: '', expiresInSec: 0, mode: noAuth ? 'no_auth' : 'open', no_auth: noAuth });
      return;
    }
    const originCheck = checkOrigin(req);
    if (!originCheck.allowed) {
      res.status(403).json({ ok: false, error: '缺少或非法的 Origin，拒绝签发会话令牌' });
      return;
    }
    // 认证加固：启用 ATLAS_SESSION_SECRET 时绝不仅凭 Origin 签发会话令牌。
    // 1) 配置了 ATLAS_ACCESS_PASSWORD 时，必须通过 SHA-256 + timingSafeEqual 口令校验；
    // 2) 未配置口令时，仅允许在显式开启 ATLAS_ALLOW_ANONYMOUS_SESSION=true 或同时开启
    //    ATLAS_TRUST_PROXY=true 与 ATLAS_TRUST_REMOTE_USER_HEADER=true 且代理注入了 Remote-User / X-Forwarded-User 时签发。
    const accessPassword = String(process.env.ATLAS_ACCESS_PASSWORD || '').trim();
    const allowAnonSession = parseEnvBool(process.env.ATLAS_ALLOW_ANONYMOUS_SESSION, false);
    const clientIp = getRealClientIp(req);
    const { isHttps, sameSite, isTrustedPeer } = resolveCookieAttrs(
      req,
      originCheck.isSameOrigin,
      originCheck.isAllowedCorsOrigin
    );
    const trustRemoteUserHeader =
      isTrustedPeer && parseEnvBool(process.env.ATLAS_TRUST_REMOTE_USER_HEADER, false);
    const providedPassword = String(
      (req.body as { password?: unknown } | undefined)?.password ||
      req.header('x-atlas-access-password') ||
      ''
    ).trim();
    const remoteUser = trustRemoteUserHeader
      ? String(req.header('remote-user') || req.header('x-forwarded-user') || '').trim()
      : '';
    if (accessPassword) {
      const lockState = passwordAuthGuard.checkLocked(clientIp);
      if (lockState.locked) {
        res.setHeader('Retry-After', String(lockState.retryAfterSec));
        res.status(429).json({
          ok: false,
          error: `口令校验失败次数过多，IP 已临时锁定 ${lockState.retryAfterSec} 秒`,
          retryAfterSec: lockState.retryAfterSec,
        });
        return;
      }
      if (!providedPassword || !verifyTimingSafeKey(accessPassword, providedPassword)) {
        const failRes = passwordAuthGuard.recordFailure(clientIp);
        if (failRes.locked) {
          res.setHeader('Retry-After', String(failRes.retryAfterSec));
          res.status(429).json({
            ok: false,
            error: `口令校验失败次数过多，IP 已临时锁定 ${failRes.retryAfterSec} 秒`,
            retryAfterSec: failRes.retryAfterSec,
          });
          return;
        }
        res.status(401).json({
          ok: false,
          error: '访问口令错误或缺失，拒绝签发会话令牌',
          remainingAttempts: failRes.remainingAttempts,
        });
        return;
      }
      passwordAuthGuard.recordSuccess(clientIp);
    } else if (!allowAnonSession && !remoteUser) {
      res.status(403).json({
        ok: false,
        error: '已启用 ATLAS_SESSION_SECRET 但未配置 ATLAS_ACCESS_PASSWORD；请配置访问口令，或显式设置 ATLAS_ALLOW_ANONYMOUS_SESSION=true',
      });
      return;
    }
    const sub = String(remoteUser || (req.body as { cid?: unknown } | undefined)?.cid || clientIp || 'atlas-client');
    const ttlSec = 3600;
    const token = issueSignedSessionToken(authSessionSecret, sub, ttlSec);
    res.setHeader(
      'Set-Cookie',
      buildHttpOnlyCookie(ATLAS_SESSION_COOKIE_NAME, token, { maxAgeSec: ttlSec, sameSite, secure: isHttps })
    );
    res.json({ ok: true, token, expiresInSec: ttlSec, mode: 'signed' });
  });
}
