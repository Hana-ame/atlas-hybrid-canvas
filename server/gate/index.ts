/**
 * @file server/gate/index.ts
 * @description Decoupled access-control, IP trust, rate-limit, and role-guard module for atlas-hybrid-canvas.
 *
 * Single top-level switch: `ATLAS_NO_AUTH=true` (`config.noAuth === true`) installs a
 * Noop gate that bypasses all authentication, key verification, and IP rate-limiting cleanly,
 * keeping business routes free of inline auth/noAuth branches.
 */

import crypto from 'node:crypto';
import type express from 'express';
import {
  extractWsSubprotocolToken,
  isExplicitNoAuth,
  parseCookieValue,
  validateStartupSecrets,
  verifySignedSessionToken,
} from './authSession';
import {
  auditTrustedProxies,
  isTrustedProxyPeer,
  parseTrustedProxies,
  resolveClientIp,
} from './trustedProxy';

export interface AtlasGateConfig {
  noAuth: boolean;
  trustProxy: boolean;
  trustedProxies: string[];
  corsAllowedOrigins: Set<string>;
  authSessionSecret: string;
  blueprintSaveKey: string;
  agentApiKey: string;
  proxyAccessKey: string;
  proxyApiKey: string;
  storageFetchKey: string;
  storageAdminKey: string;
  proxyRateLimitPerMin: number;
}

export interface AtlasGate {
  readonly enabled: boolean;
  readonly noAuth: boolean;
  readonly isTrustedProxyRequest: (req: express.Request) => boolean;
  readonly getRealClientIp: (req: express.Request) => string;
  readonly checkRateLimit: (ip: string) => { ok: boolean; retryAfterSec?: number };
  readonly verifyTimingSafeKey: (expected: string, provided: string) => boolean;
  readonly extractRequestProxyToken: (req: express.Request) => string;
  readonly verifyProxyClientToken: (provided: string) => boolean;
  readonly verifySaveKey: (providedKey: string) => boolean;
  readonly verifyAdminAuth: (req: express.Request) => boolean;
  readonly verifyDownloadKey: (req: express.Request) => { ok: boolean; status: number; error?: string };
  readonly requireClientAuth: express.RequestHandler;
  readonly requireProxyAdminAuth: express.RequestHandler;
  readonly requireAgentAuth: express.RequestHandler;
  readonly requireRollbackAuth: express.RequestHandler;
  readonly requireSessionOrAgentKey: express.RequestHandler;
  readonly requireStorageUploadAuth: express.RequestHandler;
  readonly requireStorageFetchAuth: express.RequestHandler;
  readonly requireStorageReadAuth: express.RequestHandler;
  readonly authorizeWsUpgrade: (req: import('node:http').IncomingMessage) => { ok: true; clientIp: string } | { ok: false; status: 401 | 403 };
  readonly resolveApiCoreSaveKey: () => string;
  readonly applyNoAuthHeaders: (headers: Record<string, string>) => void;
}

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
  };

  return { config, warnings };
}

export function verifyTimingSafeKey(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function createAtlasGate(config: AtlasGateConfig): AtlasGate {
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
    const fromCookie = parseCookieValue(req.header('cookie'), 'atlas_session').trim();
    if (fromCookie) return fromCookie;
    return '';
  };


  const authorizeWsUpgrade = (
    req: import('node:http').IncomingMessage
  ): { ok: true; clientIp: string } | { ok: false; status: 401 | 403 } => {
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
      return { ok: true, clientIp };
    }
    const headerToken = Array.isArray(req.headers['x-proxy-token'])
      ? req.headers['x-proxy-token'][0]
      : req.headers['x-proxy-token'];
    const cookieToken = parseCookieValue(req.headers.cookie, 'atlas_session');
    const subprotocolToken = extractWsSubprotocolToken(req.headers['sec-websocket-protocol']);
    const providedToken = String(headerToken || cookieToken || subprotocolToken || '').trim();
    const valid = !config.authSessionSecret || (Boolean(providedToken) && verifySignedSessionToken(config.authSessionSecret, providedToken).valid);
    if (!valid) {
      return { ok: false, status: 401 };
    }
    return { ok: true, clientIp };
  };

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
      verifyAdminAuth: () => true,
      verifyDownloadKey: () => ({ ok: true, status: 200 }),
      requireClientAuth: passthrough,
      requireProxyAdminAuth: passthrough,
      requireAgentAuth: passthrough,
      requireRollbackAuth: passthrough,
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
    };
  }

  const MAX_RATE_ENTRIES = 10_000;
  const proxyRateHits = new Map<string, number[]>();
  let lastRateSweepAt = 0;

  const checkRateLimit = (ip: string): { ok: boolean; retryAfterSec?: number } => {
    const now = Date.now();
    const windowMs = 60_000;
    if (now - lastRateSweepAt > 300_000 || proxyRateHits.size >= MAX_RATE_ENTRIES) {
      lastRateSweepAt = now;
      for (const [key, timestamps] of proxyRateHits) {
        const fresh = timestamps.filter((ts) => now - ts < windowMs);
        if (fresh.length === 0) proxyRateHits.delete(key);
        else proxyRateHits.set(key, fresh);
      }
      while (proxyRateHits.size >= MAX_RATE_ENTRIES) {
        const oldestKey = proxyRateHits.keys().next().value;
        if (oldestKey === undefined) break;
        proxyRateHits.delete(oldestKey);
      }
    }
    const list = (proxyRateHits.get(ip) ?? []).filter((ts) => now - ts < windowMs);
    if (list.length >= config.proxyRateLimitPerMin) {
      const oldest = list[0];
      proxyRateHits.set(ip, list);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
    }
    list.push(now);
    proxyRateHits.set(ip, list);
    return { ok: true };
  };

  const verifyProxyClientToken = (provided: string): boolean => {
    if (!config.authSessionSecret) return true;
    if (!provided) return false;
    return verifySignedSessionToken(config.authSessionSecret, provided).valid;
  };

  const verifySaveKey = (providedKey: string): boolean =>
    Boolean(config.blueprintSaveKey && verifyTimingSafeKey(config.blueprintSaveKey, providedKey));

  const verifyAdminAuth = (req: express.Request): boolean => {
    if (!config.storageAdminKey) return false;
    const provided = String(
      req.header('x-storage-admin-key') || req.header('x-blueprint-save-key') || ''
    ).trim();
    return verifyTimingSafeKey(config.storageAdminKey, provided);
  };

  const verifyDownloadKey = (req: express.Request): { ok: boolean; status: number; error?: string } => {
    if (!config.storageFetchKey) {
      return { ok: false, status: 403, error: '未配置 ATLAS_STORAGE_FETCH_KEY 或 ATLAS_SAVE_KEY，已禁用远程下载保存' };
    }
    const provided = String(
      req.header('x-storage-fetch-key') || req.header('x-blueprint-save-key') || ''
    ).trim();
    if (!verifyTimingSafeKey(config.storageFetchKey, provided)) {
      return { ok: false, status: 401, error: '无下载权限：缺少或错误的 X-Storage-Fetch-Key' };
    }
    return { ok: true, status: 200 };
  };

  const requireClientAuth: express.RequestHandler = (req, res, next) => {
    const provided = extractRequestProxyToken(req);
    if (!verifyProxyClientToken(provided)) {
      res.status(401).json({ ok: false, error: '未授权访问：缺少或无效的会话凭证' });
      return;
    }
    next();
  };

  const requireProxyAdminAuth: express.RequestHandler = (req, res, next) => {
    const providedAccessKey = String(
      req.header('x-proxy-access-key') || req.header('x-blueprint-save-key') || ''
    ).trim();
    if (config.proxyAccessKey) {
      if (!verifyTimingSafeKey(config.proxyAccessKey, providedAccessKey)) {
        res.status(401).json({
          ok: false,
          error: '代理调用未授权：缺少或错误的 X-Proxy-Access-Key',
        });
        return;
      }
      next();
      return;
    }
    if (config.proxyApiKey) {
      if (!config.blueprintSaveKey) {
        res.status(403).json({
          ok: false,
          error: '服务端已配置 ATLAS_PROXY_API_KEY，但未配置 ATLAS_PROXY_ACCESS_KEY 或 ATLAS_SAVE_KEY，已拒绝匿名代理调用',
        });
        return;
      }
      if (!verifyTimingSafeKey(config.blueprintSaveKey, providedAccessKey)) {
        res.status(401).json({
          ok: false,
          error: '该代理挂载了上游密钥 ATLAS_PROXY_API_KEY，需要携带 X-Proxy-Access-Key 或 X-Blueprint-Save-Key',
        });
        return;
      }
      next();
      return;
    }
    const provided = extractRequestProxyToken(req);
    if (!verifyProxyClientToken(provided)) {
      res.status(401).json({
        ok: false,
        error: '代理调用未授权：缺少或无效的会话令牌',
      });
      return;
    }
    next();
  };

  const requireAgentAuth: express.RequestHandler = (req, res, next) => {
    const rl = checkRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `Agent 请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return;
    }
    if (!config.agentApiKey) {
      res.status(403).json({ ok: false, error: '服务端未配置 ATLAS_AGENT_API_KEY，禁止 Agent 访问' });
      return;
    }
    const provided = String(req.header('x-agent-api-key') || '').trim();
    if (!verifyTimingSafeKey(config.agentApiKey, provided)) {
      res.status(401).json({ ok: false, error: 'Agent 鉴权失败：缺少或错误的 X-Agent-Api-Key' });
      return;
    }
    next();
  };

  const requireSessionOrAgentKey: express.RequestHandler = (req, res, next) => {
    const providedAgentKey = String(req.header('x-agent-api-key') || '').trim();
    if (providedAgentKey && config.agentApiKey && verifyTimingSafeKey(config.agentApiKey, providedAgentKey)) {
      next();
      return;
    }
    requireClientAuth(req, res, next);
  };

  const requireRollbackAuth: express.RequestHandler = (req, res, next) => {
    const rl = checkRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `回档请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return;
    }
    const saveKey = String(req.header('x-blueprint-save-key') || '').trim();
    const agentKeyHeader = String(req.header('x-agent-api-key') || '').trim();
    if (!config.blueprintSaveKey && !config.agentApiKey) {
      res.status(403).json({ ok: false, error: '服务端未配置 ATLAS_SAVE_KEY 或 ATLAS_AGENT_API_KEY，禁止回档' });
      return;
    }
    const okSave = Boolean(config.blueprintSaveKey && verifySaveKey(saveKey));
    const okAgent = Boolean(config.agentApiKey && verifyTimingSafeKey(config.agentApiKey, agentKeyHeader));
    if (!okSave && !okAgent) {
      res.status(401).json({ ok: false, error: '管理员或 Agent 密钥错误，拒绝回档' });
      return;
    }
    next();
  };

  const requireStorageUploadAuth: express.RequestHandler = (req, res, next) => {
    const rl = checkRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: '上传过于频繁，请稍后重试' });
      return;
    }
    if (!verifyProxyClientToken(extractRequestProxyToken(req))) {
      res.status(401).json({ ok: false, error: '未授权上传' });
      return;
    }
    const rawMime = String(req.header('content-type') || '').split(';')[0].trim().toLowerCase();
    if ((rawMime === 'image/svg+xml' || rawMime === 'text/html') && !verifyAdminAuth(req)) {
      res.status(403).json({
        ok: false,
        error: `上传 ${rawMime} 需要管理员权限（请提供 X-Storage-Admin-Key 或 X-Blueprint-Save-Key）`,
      });
      return;
    }
    next();
  };

  const requireStorageFetchAuth: express.RequestHandler = (req, res, next) => {
    const perm = verifyDownloadKey(req);
    if (!perm.ok) {
      res.status(perm.status).json({ ok: false, error: perm.error || '无下载权限' });
      return;
    }
    const rl = checkRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: '请求过于频繁' });
      return;
    }
    next();
  };

  const requireStorageReadAuth: express.RequestHandler = (req, res, next) => {
    if (!verifyProxyClientToken(extractRequestProxyToken(req))) {
      res.status(401).json({ ok: false, error: '未授权访问存储文件' });
      return;
    }
    next();
  };

  return {
    enabled: true,
    noAuth: false,
    isTrustedProxyRequest,
    getRealClientIp,
    checkRateLimit,
    verifyTimingSafeKey,
    extractRequestProxyToken,
    verifyProxyClientToken,
    verifySaveKey,
    verifyAdminAuth,
    verifyDownloadKey,
    requireClientAuth,
    requireProxyAdminAuth,
    requireAgentAuth,
    requireRollbackAuth,
    requireSessionOrAgentKey,
    requireStorageUploadAuth,
    requireStorageFetchAuth,
    requireStorageReadAuth,
    authorizeWsUpgrade,
    resolveApiCoreSaveKey: () => config.blueprintSaveKey,
    applyNoAuthHeaders: () => {},
  };
}

export function createDefaultWsUpgradeAuthorizer(opts: {
  verifyToken?: (token: string) => boolean;
  env?: NodeJS.ProcessEnv;
} = {}): (req: import('node:http').IncomingMessage) => { ok: true; clientIp: string } | { ok: false; status: 401 | 403 } {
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
