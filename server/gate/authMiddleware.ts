/**
 * @file server/gate/authMiddleware.ts
 * @description HTTP 鉴权与房间 ACL 中间件工厂（v156 Phase 4 从 server/gate/index.ts 拆离）。
 */

import type express from 'express';
import {
  ATLAS_SAVE_COOKIE_NAME,
  deriveSaveCookieSecret,
  parseCookieValue,
  verifySignedSessionToken,
} from './authSession';
import {
  deriveMemberCookieSecret,
  evaluateRoomPermission,
  type ResolvedRoomIdentity,
  type RoomAction,
  type RoomPermissionRegistry,
} from './roomPermissions';
import { normalizeRoomPath } from '../../src/core/sync/roomPath';
import type { AtlasGateConfig } from './gateTypes';
import type { RateLimitResult } from './rateLimiter';

export interface AuthMiddlewareDeps {
  config: AtlasGateConfig;
  roomPermissions: RoomPermissionRegistry;
  checkRateLimit: (ip: string) => RateLimitResult;
  getRealClientIp: (req: express.Request) => string;
  extractRequestProxyToken: (req: express.Request) => string;
  verifyTimingSafeKey: (expected: string, provided: string) => boolean;
}

export function createAuthMiddlewares(deps: AuthMiddlewareDeps) {
  const {
    config,
    roomPermissions,
    checkRateLimit,
    getRealClientIp,
    extractRequestProxyToken,
    verifyTimingSafeKey,
  } = deps;

  const verifyProxyClientToken = (provided: string): boolean => {
    if (!config.authSessionSecret) return true;
    if (!provided) return false;
    return verifySignedSessionToken(config.authSessionSecret, provided).valid;
  };

  const saveCookieSecret = deriveSaveCookieSecret(config.blueprintSaveKey);
  const memberCookieSecret = deriveMemberCookieSecret(config.authSessionSecret || config.blueprintSaveKey);

  const verifySaveKey = (providedKey: string): boolean =>
    Boolean(config.blueprintSaveKey && verifyTimingSafeKey(config.blueprintSaveKey, providedKey));

  const verifySaveCookie = (req: express.Request): boolean => {
    if (!saveCookieSecret) return false;
    const token = parseCookieValue(req.header('cookie'), ATLAS_SAVE_COOKIE_NAME).trim();
    if (!token) return false;
    return verifySignedSessionToken(saveCookieSecret, token).valid;
  };

  const applyAuthCookieHeaders = (req: express.Request, headers: Record<string, string>): void => {
    if (!headers['x-blueprint-save-key'] && config.blueprintSaveKey && verifySaveCookie(req)) {
      headers['x-blueprint-save-key'] = config.blueprintSaveKey;
    }
  };

  const resolveRequestIdentity = (req: express.Request): ResolvedRoomIdentity => {
    const headerSaveKey = String(req.header('x-blueprint-save-key') || '').trim();
    if (headerSaveKey && verifySaveKey(headerSaveKey)) {
      return { role: 'admin', memberId: null, name: 'admin', rooms: ['*'], source: 'save_key' };
    }
    if (verifySaveCookie(req)) {
      return { role: 'admin', memberId: null, name: 'admin', rooms: ['*'], source: 'save_cookie' };
    }
    if (memberCookieSecret) {
      const member = roomPermissions.resolveMemberFromCookie(memberCookieSecret, req.header('cookie'));
      if (member) {
        return {
          role: member.role,
          memberId: member.memberId,
          name: member.name,
          rooms: member.rooms,
          source: 'member_cookie',
        };
      }
    }
    const providedSession = extractRequestProxyToken(req);
    if (config.authSessionSecret && providedSession && verifySignedSessionToken(config.authSessionSecret, providedSession).valid) {
      return { role: 'guest', memberId: null, name: 'session-guest', rooms: [], source: 'session_cookie' };
    }
    return { role: 'guest', memberId: null, name: 'guest', rooms: [], source: 'guest' };
  };

  const canAccessRoom = (req: express.Request, roomPath: string, action: RoomAction): boolean => {
    const identity = resolveRequestIdentity(req);
    return evaluateRoomPermission(identity, roomPath, action, { publicReadOnly: config.publicReadOnly });
  };

  const requireClientAuth: express.RequestHandler = (req, res, next) => {
    const provided = extractRequestProxyToken(req);
    if (!verifyProxyClientToken(provided)) {
      res.status(401).json({ ok: false, error: '未授权访问：缺少或无效的会话凭证' });
      return;
    }
    next();
  };

  const requireRoomReadAuth = (resolveRoom: (req: express.Request) => string | null): express.RequestHandler => {
    return (req, res, next) => {
      const targetRoom = resolveRoom(req);
      if (targetRoom === null) {
        res.status(400).json({ ok: false, error: '非法房间路径编码' });
        return;
      }
      const providedAgentKey = String(req.header('x-agent-api-key') || '').trim();
      if (providedAgentKey && config.agentApiKey && verifyTimingSafeKey(config.agentApiKey, providedAgentKey)) {
        next();
        return;
      }
      const identity = resolveRequestIdentity(req);
      if (identity.role === 'admin') {
        next();
        return;
      }
      if (identity.source === 'member_cookie') {
        if (evaluateRoomPermission(identity, targetRoom, 'read', { publicReadOnly: config.publicReadOnly })) {
          next();
          return;
        }
        res.status(403).json({ ok: false, error: `成员 ${identity.memberId} 无权访问房间 ${targetRoom}` });
        return;
      }
      if (config.publicReadOnly) {
        next();
        return;
      }
      requireClientAuth(req, res, next);
    };
  };

  const requireRoomWriteAuth = (resolveRoom: (req: express.Request) => string | null): express.RequestHandler => {
    return (req, res, next) => {
      const rl = checkRateLimit(getRealClientIp(req));
      if (!rl.ok) {
        res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
        res.status(429).json({ ok: false, error: `房间写入请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
        return;
      }
      const targetRoom = resolveRoom(req);
      if (targetRoom === null) {
        res.status(400).json({ ok: false, error: '非法房间路径编码' });
        return;
      }
      const providedAgentKey = String(req.header('x-agent-api-key') || '').trim();
      if (providedAgentKey && config.agentApiKey && verifyTimingSafeKey(config.agentApiKey, providedAgentKey)) {
        next();
        return;
      }
      const identity = resolveRequestIdentity(req);
      if (identity.role === 'admin') {
        next();
        return;
      }
      if (identity.source === 'member_cookie') {
        if (evaluateRoomPermission(identity, targetRoom, 'write', { publicReadOnly: config.publicReadOnly })) {
          next();
          return;
        }
        res.status(403).json({ ok: false, error: `成员 ${identity.memberId} 无权操作房间 ${targetRoom}` });
        return;
      }
      if (config.publicReadOnly) {
        res.status(403).json({ ok: false, error: `只读模式下访客无权操作房间 ${targetRoom}` });
        return;
      }
      requireClientAuth(req, res, next);
    };
  };

  const applyRoomAuthHeaders = (
    req: express.Request,
    roomPath: string,
    headers: Record<string, string>
  ): { ok: boolean; status?: number; error?: string; actor?: string } => {
    const identity = resolveRequestIdentity(req);
    if (identity.role === 'admin') {
      if (!headers['x-blueprint-save-key'] && config.blueprintSaveKey) {
        headers['x-blueprint-save-key'] = config.blueprintSaveKey;
      }
      return { ok: true, actor: identity.memberId ? `member:${identity.memberId}` : undefined };
    }
    if (identity.source === 'member_cookie') {
      if (!evaluateRoomPermission(identity, roomPath, 'write', { publicReadOnly: config.publicReadOnly })) {
        return {
          ok: false,
          status: 403,
          error: `成员 ${identity.memberId} 无权发布到房间 ${roomPath}`,
        };
      }
      if (!headers['x-blueprint-save-key'] && config.blueprintSaveKey) {
        headers['x-blueprint-save-key'] = config.blueprintSaveKey;
      }
      return { ok: true, actor: `member:${identity.memberId}` };
    }
    // 非管理员且非成员（guest / 普通客户端会话）不得写房间；此前 fail-open 会放行 clone 等直接写库路由。
    return {
      ok: false,
      status: 401,
      error: `无权写入房间 ${roomPath}：需要管理员密钥或具备写权限的成员凭证`,
    };
  };

  const verifyAdminAuth = (req: express.Request): boolean => {
    if (!config.storageAdminKey) return false;
    const provided = String(
      req.header('x-storage-admin-key') || req.header('x-blueprint-save-key') || ''
    ).trim();
    if (verifyTimingSafeKey(config.storageAdminKey, provided)) return true;
    if (config.storageAdminKey === config.blueprintSaveKey && verifySaveCookie(req)) return true;
    if (config.storageAdminKey === config.blueprintSaveKey && resolveRequestIdentity(req).role === 'admin') return true;
    return false;
  };

  const verifyDownloadKey = (req: express.Request): { ok: boolean; status: number; error?: string } => {
    if (!config.storageFetchKey) {
      return { ok: false, status: 403, error: '未配置 ATLAS_STORAGE_FETCH_KEY 或 ATLAS_SAVE_KEY，已禁用远程下载保存' };
    }
    const provided = String(
      req.header('x-storage-fetch-key') || req.header('x-blueprint-save-key') || ''
    ).trim();
    const okHeader = verifyTimingSafeKey(config.storageFetchKey, provided);
    const okCookie = Boolean(config.storageFetchKey === config.blueprintSaveKey && verifySaveCookie(req));
    if (!okHeader && !okCookie) {
      return { ok: false, status: 401, error: '无下载权限：缺少或错误的 X-Storage-Fetch-Key' };
    }
    return { ok: true, status: 200 };
  };

  const requireProxyAdminAuth: express.RequestHandler = (req, res, next) => {
    const providedAccessKey = String(
      req.header('x-proxy-access-key') || req.header('x-blueprint-save-key') || ''
    ).trim();
    if (config.proxyAccessKey) {
      if (!verifyTimingSafeKey(config.proxyAccessKey, providedAccessKey)) {
        res.status(401).json({ ok: false, error: '代理调用未授权：缺少或错误的 X-Proxy-Access-Key' });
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
      if (!verifyTimingSafeKey(config.blueprintSaveKey, providedAccessKey) && !verifySaveCookie(req)) {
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
      res.status(401).json({ ok: false, error: '代理调用未授权：缺少或无效的会话令牌' });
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
    const rl = checkRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return;
    }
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
    const rawRoomParam = String((req.params as Record<string, string>)?.[0] || req.query.room || req.header('x-room-path') || '').trim();
    const targetRoom = normalizeRoomPath(rawRoomParam);
    const identity = resolveRequestIdentity(req);
    // 整房回档仅限管理员保存密钥 / 管理员 Cookie / Agent 密钥；普通成员即使有房间写权限也不能整房回档。
    const okSave = Boolean(config.blueprintSaveKey && (verifySaveKey(saveKey) || verifySaveCookie(req) || identity.role === 'admin'));
    const okAgent = Boolean(config.agentApiKey && verifyTimingSafeKey(config.agentApiKey, agentKeyHeader));
    if (!okSave && !okAgent) {
      if (identity.source === 'member_cookie') {
        res.status(403).json({ ok: false, error: `成员 ${identity.memberId} 无权回档房间 ${targetRoom}（需要管理员）` });
        return;
      }
      res.status(401).json({ ok: false, error: '管理员或 Agent 密钥错误，拒绝回档' });
      return;
    }
    next();
  };

  const requireMailboxClearAuth: express.RequestHandler = (req, res, next) => {
    const rl = checkRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `清空信箱请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return;
    }
    const agentKeyHeader = String(req.header('x-agent-api-key') || '').trim();
    const okAgent = Boolean(config.agentApiKey && verifyTimingSafeKey(config.agentApiKey, agentKeyHeader));
    const okAdmin = verifyAdminAuth(req);
    if (!okAgent && !okAdmin) {
      res.status(403).json({ ok: false, error: '清空信箱需要管理员密钥或 Agent 密钥' });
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
    verifyProxyClientToken,
    verifySaveKey,
    verifySaveCookie,
    verifyAdminAuth,
    verifyDownloadKey,
    applyAuthCookieHeaders,
    resolveRequestIdentity,
    canAccessRoom,
    requireClientAuth,
    requireProxyAdminAuth,
    requireAgentAuth,
    requireRollbackAuth,
    requireMailboxClearAuth,
    requireSessionOrAgentKey,
    requireStorageUploadAuth,
    requireStorageFetchAuth,
    requireStorageReadAuth,
    requireRoomReadAuth,
    requireRoomWriteAuth,
    applyRoomAuthHeaders,
  };
}
