/**
 * @file server/gate/index.ts
 * @description Decoupled access-control, IP trust, rate-limit, and role-guard orchestrator for atlas-hybrid-canvas.
 *
 * v156（Phase 4）：已按职责拆离 `rateLimiter.ts`、`wsAuthorizer.ts`、`authMiddleware.ts` 与 `gateTypes.ts`，
 * 本文件仅负责配置加载、Noop 开关与子模块装配导出。
 */

import crypto from 'node:crypto';
import type express from 'express';
import { isExplicitNoAuth, parseCookieValue, validateStartupSecrets } from './authSession';
import { auditTrustedProxies, isTrustedProxyPeer, parseTrustedProxies, resolveClientIp } from './trustedProxy';
import { createRoomPermissionRegistry, type RoomMemberPersistenceSink } from './roomPermissions';
import { createIpRateLimiter } from './rateLimiter';
import { createDefaultWsUpgradeAuthorizer, createWsUpgradeAuthorizer } from './wsAuthorizer';
import { createAuthMiddlewares } from './authMiddleware';
import type { AtlasGate, AtlasGateConfig, WsUpgradeDecision } from './gateTypes';

export type { AtlasGate, AtlasGateConfig, WsUpgradeDecision };
export { createDefaultWsUpgradeAuthorizer };

export function loadAtlasGateConfig(
  env: NodeJS.ProcessEnv = process.env,
  opts: { enableS3: boolean }
): { config: AtlasGateConfig; warnings: string[] } {
  const noAuth = isExplicitNoAuth(env);
  const { warnings } = validateStartupSecrets(env, { noAuth, enableS3: opts.enableS3 });

  const trustProxy =
    String(env.ATLAS_TRUST_PROXY || '').trim().toLowerCase() === 'true' ||
    env.ATLAS_TRUST_PROXY === '1';
  const parsedTrusted = parseTrustedProxies(env.ATLAS_TRUSTED_PROXIES);
  const proxyAudit = auditTrustedProxies(parsedTrusted);
  for (const bad of proxyAudit.invalid) {
    warnings.push(`[Atlas] ATLAS_TRUSTED_PROXIES 条目「${bad.rule}」不会生效：${bad.reason}`);
  }
  for (const wide of proxyAudit.open) {
    warnings.push(
      `[Atlas] ATLAS_TRUSTED_PROXIES 条目「${wide}」匹配所有对端：任何客户端都能伪造 ` +
        'CF-Connecting-IP 自选限流 key，口令渐进锁定同时失效。仅调试时这样配。'
    );
  }
  const trustedProxies = proxyAudit.valid;
  if (trustProxy && trustedProxies.length === 0) {
    const why =
      proxyAudit.invalid.length > 0
        ? `（${proxyAudit.invalid.length} 条条目语法非法，见上）`
        : '为空';
    warnings.push(
      `[Atlas] ATLAS_TRUST_PROXY=true 但 ATLAS_TRUSTED_PROXIES ${why}：没有对端被授权，` +
        '所有客户端将塌缩为代理 IP 这一个限流 key。host 模式请配置 ' +
        'ATLAS_TRUSTED_PROXIES=127.0.0.1/32,::1。'
    );
  }

  const blueprintSaveKey = (env.ATLAS_SAVE_KEY || '').trim();
  const config: AtlasGateConfig = {
    noAuth,
    trustProxy,
    trustedProxies,
    corsAllowedOrigins: new Set(String(env.ATLAS_CORS_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)),
    authSessionSecret: (env.ATLAS_SESSION_SECRET || '').trim(),
    blueprintSaveKey,
    agentApiKey: (env.ATLAS_AGENT_API_KEY || '').trim(),
    proxyAccessKey: (env.ATLAS_PROXY_ACCESS_KEY || '').trim(),
    proxyApiKey: (env.ATLAS_PROXY_API_KEY || '').trim(),
    storageFetchKey: (env.ATLAS_STORAGE_FETCH_KEY || blueprintSaveKey || '').trim(),
    storageAdminKey: (env.ATLAS_STORAGE_ADMIN_KEY || blueprintSaveKey || '').trim(),
    proxyRateLimitPerMin: Math.max(1, Number(env.ATLAS_PROXY_RATE_LIMIT_PER_MIN || 30)),
    publicReadOnly: !/^(0|false|no|off)$/i.test(String(env.ATLAS_PUBLIC_READONLY ?? '').trim()),
    roomMembersJson: String(env.ATLAS_ROOM_MEMBERS_JSON || '').trim(),
  };

  return { config, warnings };
}

export function verifyTimingSafeKey(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function createAtlasGate(
  config: AtlasGateConfig,
  opts?: { dataDir?: string; memberStore?: RoomMemberPersistenceSink }
): AtlasGate {
  const roomPermissions = createRoomPermissionRegistry({
    initialMembersJson: config.roomMembersJson,
    dataDir: opts?.dataDir,
    memberStore: opts?.memberStore,
  });

  let untrustedPeerWarned = false;
  const isTrustedProxyRequest = (req: express.Request): boolean => {
    if (!config.trustProxy) return false;
    const rawSocketIp = String(req.socket?.remoteAddress || '').trim();
    const trusted = isTrustedProxyPeer(rawSocketIp, config.trustedProxies);
    if (!trusted && !untrustedPeerWarned) {
      untrustedPeerWarned = true;
      console.warn(
        `[Atlas] ATLAS_TRUST_PROXY=true，但对端 ${rawSocketIp || 'unknown'} 不在 ` +
          'ATLAS_TRUSTED_PROXIES 内：该请求及后续同类请求都按代理 IP 计限流。' +
          '若这就是你的 nginx，请把它的地址加进白名单。'
      );
    }
    return trusted;
  };

  const getRealClientIp = (req: express.Request): string =>
    resolveClientIp({
      socketIp: String(req.socket?.remoteAddress || ''),
      trusted: isTrustedProxyRequest(req),
      headers: req.headers as Record<string, unknown>,
    });

  const extractRequestProxyToken = (req: express.Request): string => {
    const fromHeader = String(req.header('x-proxy-token') || '').trim();
    if (fromHeader) return fromHeader;
    return parseCookieValue(req.header('cookie'), 'atlas_session').trim();
  };

  const authorizeWsUpgrade = createWsUpgradeAuthorizer({
    config,
    roomPermissions,
    verifyTimingSafeKey,
  });

  // Single kill-switch: ATLAS_NO_AUTH=true installs a pure Noop gate.
  if (config.noAuth) {
    const passthrough: express.RequestHandler = (_req, _res, next) => next();
    return {
      enabled: false,
      noAuth: true,
      isTrustedProxyRequest,
      getRealClientIp,
      checkRateLimit: () => ({ ok: true }),
      verifyTimingSafeKey,
      extractRequestProxyToken,
      verifyProxyClientToken: () => true,
      verifySaveKey: () => true,
      verifySaveCookie: () => true,
      verifyAdminAuth: () => true,
      verifyDownloadKey: () => ({ ok: true, status: 200 }),
      requireClientAuth: passthrough,
      requireProxyAdminAuth: passthrough,
      requireAgentAuth: passthrough,
      requireRollbackAuth: passthrough,
      requireMailboxClearAuth: passthrough,
      requireSessionOrAgentKey: passthrough,
      requireStorageUploadAuth: passthrough,
      requireStorageFetchAuth: passthrough,
      requireStorageReadAuth: passthrough,
      authorizeWsUpgrade,
      resolveApiCoreSaveKey: () => config.blueprintSaveKey || '__atlas_no_auth__',
      applyNoAuthHeaders: (headers: Record<string, string>) => {
        if (!headers['x-blueprint-save-key']) {
          headers['x-blueprint-save-key'] = config.blueprintSaveKey || '__atlas_no_auth__';
        }
      },
      applyAuthCookieHeaders: () => {},
      roomPermissions,
      publicReadOnly: true,
      resolveRequestIdentity: () => ({
        role: 'admin',
        memberId: null,
        name: 'no-auth',
        rooms: ['*'],
        source: 'no_auth',
      }),
      canAccessRoom: () => true,
      requireRoomReadAuth: () => passthrough,
      requireRoomWriteAuth: () => passthrough,
      applyRoomAuthHeaders: (_req, _roomPath, headers) => {
        if (!headers['x-blueprint-save-key']) {
          headers['x-blueprint-save-key'] = config.blueprintSaveKey || '__atlas_no_auth__';
        }
        return { ok: true };
      },
    };
  }

  const checkRateLimit = createIpRateLimiter(config.proxyRateLimitPerMin);
  const middlewares = createAuthMiddlewares({
    config,
    roomPermissions,
    checkRateLimit,
    getRealClientIp,
    extractRequestProxyToken,
    verifyTimingSafeKey,
  });

  return {
    enabled: true,
    noAuth: false,
    isTrustedProxyRequest,
    getRealClientIp,
    checkRateLimit,
    verifyTimingSafeKey,
    extractRequestProxyToken,
    ...middlewares,
    authorizeWsUpgrade,
    resolveApiCoreSaveKey: () => config.blueprintSaveKey,
    applyNoAuthHeaders: () => {},
    roomPermissions,
    publicReadOnly: config.publicReadOnly,
  };
}
