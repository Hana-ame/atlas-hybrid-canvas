/**
 * @file server/gate/wsAuthorizer.ts
 * @description WebSocket 升级鉴权器（Origin 校验、成员 Cookie / Save Cookie / 子协议令牌与房间 ACL 裁决，v156 Phase 4 从 server/gate/index.ts 拆离）。
 */

import {
  ATLAS_SAVE_COOKIE_NAME,
  deriveSaveCookieSecret,
  extractWsSubprotocolToken,
  parseCookieValue,
  verifySignedSessionToken,
} from './authSession';
import {
  isTrustedProxyPeer,
  parseTrustedProxies,
  resolveClientIp,
} from './trustedProxy';
import {
  ATLAS_MEMBER_COOKIE_NAME,
  deriveMemberCookieSecret,
  evaluateRoomPermission,
  type ResolvedRoomIdentity,
  type RoomPermissionRegistry,
} from './roomPermissions';
import { extractRoomPathFromWsPathname } from '../../src/core/sync/roomPath';
import type { AtlasGateConfig, WsUpgradeDecision } from './gateTypes';

export interface WsAuthorizerDeps {
  config: AtlasGateConfig;
  roomPermissions: RoomPermissionRegistry;
  verifyTimingSafeKey: (expected: string, provided: string) => boolean;
}

export function createWsUpgradeAuthorizer(
  deps: WsAuthorizerDeps
): (req: import('node:http').IncomingMessage) => WsUpgradeDecision {
  const { config, roomPermissions, verifyTimingSafeKey } = deps;
  const wsSaveCookieSecret = deriveSaveCookieSecret(config.blueprintSaveKey);
  const wsMemberCookieSecret = deriveMemberCookieSecret(config.authSessionSecret || config.blueprintSaveKey);

  return (req: import('node:http').IncomingMessage): WsUpgradeDecision => {
    const rawOrigin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
    const origin = String(rawOrigin || '').trim();
    if (origin) {
      const host = String(req.headers.host || '').trim();
      const isSameOrigin = Boolean(host && (origin === `http://${host}` || origin === `https://${host}`));
      const isAllowedCors = config.corsAllowedOrigins.has(origin);
      if (!isSameOrigin && !isAllowedCors) {
        return { ok: false, status: 403 };
      }
    }
    const rawSocketIp = String(req.socket?.remoteAddress || '').trim();
    const isTrustedPeer = config.trustProxy && isTrustedProxyPeer(rawSocketIp, config.trustedProxies);
    const clientIp = resolveClientIp({
      socketIp: rawSocketIp,
      trusted: isTrustedPeer,
      headers: req.headers as Record<string, unknown>,
    });
    if (config.noAuth) {
      return { ok: true, clientIp, readOnly: false, actor: 'no-auth' };
    }

    let targetRoom = 'default';
    try {
      const parsedUrl = new URL(req.url || '/', 'http://localhost');
      const extracted = extractRoomPathFromWsPathname(
        parsedUrl.pathname,
        '/ws',
        parsedUrl.searchParams.get('room')
      );
      if (extracted.matched && extracted.roomPath) {
        targetRoom = extracted.roomPath;
      }
    } catch {
      targetRoom = 'default';
    }

    const cookieHeader = Array.isArray(req.headers.cookie) ? req.headers.cookie.join('; ') : req.headers.cookie;
    const headerSaveKey = Array.isArray(req.headers['x-blueprint-save-key'])
      ? req.headers['x-blueprint-save-key'][0]
      : req.headers['x-blueprint-save-key'];
    if (headerSaveKey && config.blueprintSaveKey && verifyTimingSafeKey(config.blueprintSaveKey, String(headerSaveKey).trim())) {
      return { ok: true, clientIp, readOnly: false, actor: 'admin' };
    }

    const saveCookieToken = parseCookieValue(cookieHeader, ATLAS_SAVE_COOKIE_NAME).trim();
    if (wsSaveCookieSecret && saveCookieToken && verifySignedSessionToken(wsSaveCookieSecret, saveCookieToken).valid) {
      return { ok: true, clientIp, readOnly: false, actor: 'admin' };
    }

    if (wsMemberCookieSecret) {
      const member = roomPermissions.resolveMemberFromCookie(wsMemberCookieSecret, cookieHeader);
      if (member) {
        const identity: ResolvedRoomIdentity = {
          role: member.role,
          memberId: member.memberId,
          name: member.name,
          rooms: member.rooms,
          source: 'member_cookie',
        };
        if (targetRoom !== '__rpc__') {
          const canRead = evaluateRoomPermission(identity, targetRoom, 'read', { publicReadOnly: config.publicReadOnly });
          if (!canRead) {
            return { ok: false, status: 403 };
          }
          const canWrite = evaluateRoomPermission(identity, targetRoom, 'write', { publicReadOnly: config.publicReadOnly });
          return { ok: true, clientIp, readOnly: !canWrite, actor: `member:${member.memberId}` };
        }
        return { ok: true, clientIp, readOnly: member.role === 'guest', actor: `member:${member.memberId}` };
      }
    }

    const headerToken = Array.isArray(req.headers['x-proxy-token'])
      ? req.headers['x-proxy-token'][0]
      : req.headers['x-proxy-token'];
    const cookieToken = parseCookieValue(cookieHeader, 'atlas_session');
    const subprotocolToken = extractWsSubprotocolToken(req.headers['sec-websocket-protocol']);
    const providedToken = String(headerToken || cookieToken || subprotocolToken || '').trim();
    const hasStaleMemberCookie = Boolean(parseCookieValue(cookieHeader, ATLAS_MEMBER_COOKIE_NAME).trim());
    const memberSystemActive = Boolean(wsMemberCookieSecret && (roomPermissions.hasConfiguredMembers() || hasStaleMemberCookie));
    if (!config.authSessionSecret) {
      if (memberSystemActive) {
        if (config.publicReadOnly) {
          return { ok: true, clientIp, readOnly: true, actor: 'guest' };
        }
        return { ok: false, status: 401 };
      }
      return { ok: true, clientIp, readOnly: false };
    }
    if (providedToken && verifySignedSessionToken(config.authSessionSecret, providedToken).valid) {
      if (memberSystemActive) {
        if (config.publicReadOnly) {
          return { ok: true, clientIp, readOnly: true, actor: 'session-guest' };
        }
        return { ok: false, status: 403 };
      }
      return { ok: true, clientIp, readOnly: false, actor: 'session' };
    }
    if (config.publicReadOnly) {
      return { ok: true, clientIp, readOnly: true, actor: 'guest' };
    }
    return { ok: false, status: 401 };
  };
}

export function createDefaultWsUpgradeAuthorizer(opts: {
  verifyToken?: (token: string) => boolean;
  env?: NodeJS.ProcessEnv;
} = {}): (req: import('node:http').IncomingMessage) => WsUpgradeDecision {
  const env = opts.env ?? process.env;
  return (req) => {
    const rawOrigin = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
    const origin = String(rawOrigin || '').trim();
    if (origin) {
      const host = String(req.headers.host || '').trim();
      const allowedOrigins = new Set(
        String(env.ATLAS_CORS_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)
      );
      if (!(host && (origin === `http://${host}` || origin === `https://${host}`)) && !allowedOrigins.has(origin)) {
        return { ok: false, status: 403 };
      }
    }
    if (opts.verifyToken) {
      const headerToken = Array.isArray(req.headers['x-proxy-token']) ? req.headers['x-proxy-token'][0] : req.headers['x-proxy-token'];
      const providedToken = String(
        headerToken ||
        parseCookieValue(req.headers.cookie, 'atlas_session') ||
        extractWsSubprotocolToken(req.headers['sec-websocket-protocol']) ||
        ''
      ).trim();
      if (!opts.verifyToken(providedToken)) {
        return { ok: false, status: 401 };
      }
    }
    const trustProxy = String(env.ATLAS_TRUST_PROXY || '').trim().toLowerCase() === 'true' || env.ATLAS_TRUST_PROXY === '1';
    const rawSocketIp = String(req.socket?.remoteAddress || '').trim();
    const clientIp = resolveClientIp({
      socketIp: rawSocketIp,
      trusted: trustProxy && isTrustedProxyPeer(rawSocketIp, parseTrustedProxies(env.ATLAS_TRUSTED_PROXIES)),
      headers: req.headers as Record<string, unknown>,
    });
    return { ok: true, clientIp };
  };
}
