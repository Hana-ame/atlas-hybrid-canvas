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
import { issueSignedSessionToken } from '../authSession';
import { handleApiRequest, type ApiDeps, type ApiRequest, type ApiResult } from '../../src/core/apiCore';
import type { RoomServerHandle } from '../roomServer';

export interface AuthRoutesDeps {
  app: express.Express;
  noAuth: boolean;
  authSessionSecret: string;
  corsAllowedOrigins: Set<string>;
  /** ATLAS_TRUST_PROXY：信任反向代理注入的 Remote-User / X-Forwarded-* 头 */
  trustProxy: boolean;
  checkProxyRateLimit: (ip: string) => { ok: boolean; retryAfterSec?: number };
  getRealClientIp: (req: express.Request) => string;
  verifyTimingSafeKey: (expected: string, provided: string) => boolean;
}

export function registerAuthRoutes(deps: AuthRoutesDeps): void {
  const { app, noAuth, authSessionSecret, corsAllowedOrigins, trustProxy, checkProxyRateLimit, getRealClientIp, verifyTimingSafeKey } = deps;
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
    const trustRemoteUserHeader =
      trustProxy && parseEnvBool(process.env.ATLAS_TRUST_REMOTE_USER_HEADER, false);
    const providedPassword = String(
      (req.body as { password?: unknown } | undefined)?.password ||
      req.header('x-atlas-access-password') ||
      ''
    ).trim();
    const remoteUser = trustRemoteUserHeader
      ? String(req.header('remote-user') || req.header('x-forwarded-user') || '').trim()
      : '';
    if (accessPassword) {
      if (!providedPassword || !verifyTimingSafeKey(accessPassword, providedPassword)) {
        res.status(401).json({ ok: false, error: '访问口令错误或缺失，拒绝签发会话令牌' });
        return;
      }
    } else if (!allowAnonSession && !remoteUser) {
      res.status(403).json({
        ok: false,
        error: '已启用 ATLAS_SESSION_SECRET 但未配置 ATLAS_ACCESS_PASSWORD；请配置访问口令，或显式设置 ATLAS_ALLOW_ANONYMOUS_SESSION=true',
      });
      return;
    }
    const sub = String(remoteUser || (req.body as { cid?: unknown } | undefined)?.cid || getRealClientIp(req) || 'atlas-client');
    const ttlSec = 3600;
    const token = issueSignedSessionToken(authSessionSecret, sub, ttlSec);
    const isHttps = req.secure || String(req.header('x-forwarded-proto') || '').toLowerCase() === 'https';
    const sameSite = isAllowedCorsOrigin && isHttps ? 'SameSite=None' : 'SameSite=Strict';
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

  let lastRateSweepAt = Date.now();
}
