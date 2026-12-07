import express from 'express';
import { createRoomBlueprintStoreRegistry, listPersistedRooms } from '../fileStore';
type RoomBlueprintStoreRegistry = ReturnType<typeof createRoomBlueprintStoreRegistry>;
import { parseEnvBool } from '../storageRoutes';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../../src/core/roomPath';
import {
  applyAgentOperations,
  getAgentToolSchema,
  listAgentTemplates,
  summarizeBlueprintForAgent,
} from '../../src/core/agentOps';
import { issueSignedSessionToken } from './authSession';
import { handleApiRequest, type ApiDeps, type ApiRequest, type ApiResult } from '../../src/core/apiCore';
import type { RoomServerHandle } from '../roomServer';

export interface AuthRoutesDeps {
  app: express.Express;
  noAuth: boolean;
  authSessionSecret: string;
  corsAllowedOrigins: Set<string>;
  /** ATLAS_TRUST_PROXY：信任反向代理注入的 Remote-User / X-Forwarded-* 头 */
  trustProxy: boolean;
  /** 仅当对端 socket IP 命中环回或 ATLAS_TRUSTED_PROXIES 时返回 true */
  isTrustedProxyRequest?: (req: express.Request) => boolean;
  checkProxyRateLimit: (ip: string) => { ok: boolean; retryAfterSec?: number };
  getRealClientIp: (req: express.Request) => string;
  verifyTimingSafeKey: (expected: string, provided: string) => boolean;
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

export function registerAuthRoutes(deps: AuthRoutesDeps): void {
  const { app, noAuth, authSessionSecret, corsAllowedOrigins, trustProxy, isTrustedProxyRequest, checkProxyRateLimit, getRealClientIp, verifyTimingSafeKey } = deps;
  const passwordAuthGuard = createSessionAuthFailureGuard();
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'up',
      uptimeSec: Math.round(process.uptime()),
      no_auth: noAuth,
      authMode: noAuth ? 'no_auth' : authSessionSecret ? 'session' : 'open',
    });
  });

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
    const origin = String(req.header('origin') || '').trim();
    const host = String(req.header('host') || '').trim();
    const isSameOrigin = Boolean(origin && host && (origin === `http://${host}` || origin === `https://${host}`));
    const isAllowedCorsOrigin = Boolean(origin && corsAllowedOrigins.has(origin));
    if (!origin || (!isSameOrigin && !isAllowedCorsOrigin)) {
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
    const isTrustedPeer = isTrustedProxyRequest ? isTrustedProxyRequest(req) : trustProxy;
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
    const forwardedProto = String(req.header('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
    const isHttps = req.secure || (isTrustedPeer && forwardedProto === 'https');
    const sameSite = !isSameOrigin && isAllowedCorsOrigin && isHttps ? 'SameSite=None' : 'SameSite=Strict';
    const cookieParts = [
      `atlas_session=${encodeURIComponent(token)}`,
      'HttpOnly',
      sameSite,
      'Path=/',
      `Max-Age=${ttlSec}`,
    ];
    if (isHttps || sameSite === 'SameSite=None') cookieParts.push('Secure');
    res.setHeader('Set-Cookie', cookieParts.join('; '));
    res.json({ ok: true, token, expiresInSec: ttlSec, mode: 'signed' });
  });

}
