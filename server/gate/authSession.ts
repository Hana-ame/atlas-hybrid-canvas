/**
 * @file authSession.ts
 * @description 零外部依赖的无状态 HMAC-SHA256 签名会话令牌签发、校验及启动门禁校验工具。
 * - 统一使用 `ATLAS_*` 环境变量前缀；
 * - 仅当 `ATLAS_NO_AUTH === 'true'` 或 `'1'` 时启用显式无门禁模式（CI/自测专用）；
 * - 默认模式下启动阶段执行 fail-closed 密钥强度校验（非空、非 `change-me-*`、长度 >= 16）。
 */

import crypto from 'node:crypto';

export interface SignedSessionPayload {
  sub: string;
  exp: number;
}

export const MIN_ATLAS_SECRET_LENGTH = 16;
export const ATLAS_SESSION_COOKIE_NAME = 'atlas_session';
export const ATLAS_SAVE_COOKIE_NAME = 'atlas_save_session';

/**
 * 从 ATLAS_SAVE_KEY 派生用于签发/校验 HttpOnly 保存凭证 Cookie 的域隔离子密钥。
 * 浏览器 Cookie 仅存放 HMAC-SHA256 签名令牌，绝不存放明文 ATLAS_SAVE_KEY。
 */
export function deriveSaveCookieSecret(saveKey: string): string {
  const trimmed = String(saveKey || '').trim();
  if (!trimmed) return '';
  return crypto.createHmac('sha256', trimmed).update('atlas-save-cookie-v1').digest('hex');
}

/**
 * 显式无门禁模式判定：仅当 `ATLAS_NO_AUTH === 'true'` 或 `ATLAS_NO_AUTH === '1'` 时为 true，默认 false。
 */
export function isExplicitNoAuth(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.ATLAS_NO_AUTH;
  return raw === 'true' || raw === '1';
}

/**
 * 校验密钥是否满足生产级基础要求：非空、非 `change-me-*` 占位符、长度 >= 16。
 */
export function isValidAtlasSecret(value: string | undefined): boolean {
  const trimmed = String(value || '').trim();
  if (trimmed.length < MIN_ATLAS_SECRET_LENGTH) return false;
  if (/^change-me-/i.test(trimmed)) return false;
  return true;
}

/**
 * 启动期 fail-closed 密钥校验：
 * - `noAuth === true`：跳过密钥校验并返回醒目告警；
 * - 默认模式（`!noAuth`）：强制校验 `ATLAS_SAVE_KEY`、`ATLAS_AGENT_API_KEY`，
 *   启用 S3 时还校验 `ATLAS_S3_SECRET_KEY`，任一不达标即抛错阻止启动；
 *   若未配置 `ATLAS_SESSION_SECRET` 则返回明确告警。
 */
export function validateStartupSecrets(
  env: NodeJS.ProcessEnv,
  opts: { noAuth: boolean; enableS3: boolean }
): { warnings: string[] } {
  if (opts.noAuth) {
    return {
      warnings: ['WARN: [atlas] RUNNING IN EXPLICIT NO-AUTH MODE (CI/SELF-TEST ONLY)'],
    };
  }

  const requiredKeys: string[] = ['ATLAS_SAVE_KEY', 'ATLAS_AGENT_API_KEY'];
  if (opts.enableS3) {
    requiredKeys.push('ATLAS_S3_SECRET_KEY');
  }

  const invalidKeys: string[] = [];
  for (const key of requiredKeys) {
    if (!isValidAtlasSecret(env[key])) {
      invalidKeys.push(key);
    }
  }

  if (invalidKeys.length > 0) {
    throw new Error(
      `[atlas] Startup aborted (fail-closed): missing or weak required secrets: ${invalidKeys.join(', ')}. ` +
        `Each must be non-empty, must not start with "change-me-", and must be at least ${MIN_ATLAS_SECRET_LENGTH} characters long ` +
        `(or set ATLAS_NO_AUTH=true explicitly for CI/self-test only).`
    );
  }

  const warnings: string[] = [];
  if (!String(env.ATLAS_SESSION_SECRET || '').trim()) {
    warnings.push(
      'WARN: [atlas] ATLAS_SESSION_SECRET is not set; session-authenticated endpoints will allow anonymous access, while GET /api/rooms remains restricted to admin key.'
    );
  }
  return { warnings };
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

/** 签发带过期时间的 HMAC-SHA256 会话令牌。 */
export function issueSignedSessionToken(
  secret: string,
  subject: string,
  ttlSec = 3600,
  nowMs = Date.now()
): string {
  const safeTtl = Math.max(1, Math.floor(ttlSec));
  const payload: SignedSessionPayload = {
    sub: String(subject || 'anonymous').slice(0, 120),
    exp: Math.floor(nowMs / 1000) + safeTtl,
  };
  const payloadB64 = toBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sig = crypto.createHmac('sha256', secret).update(payloadB64).digest();
  return `${payloadB64}.${toBase64Url(sig)}`;
}

/** 校验签名与过期时间（使用 timingSafeEqual 防时序侧信道）。 */
export function verifySignedSessionToken(
  secret: string,
  token: string,
  nowMs = Date.now()
): { valid: true; sub: string } | { valid: false } {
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
    const parsed = JSON.parse(payloadBuf.toString('utf8')) as Partial<SignedSessionPayload>;
    if (typeof parsed.sub !== 'string' || typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) {
      return { valid: false };
    }
    if (Math.floor(nowMs / 1000) >= parsed.exp) {
      return { valid: false };
    }
    return { valid: true, sub: parsed.sub };
  } catch {
    return { valid: false };
  }
}

/** 从 HTTP Cookie 请求头中提取指定名称的 Cookie 值（供 HttpOnly 会话鉴权使用）。 */
export function parseCookieValue(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader || !name) return '';
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const k = pair.slice(0, eq).trim();
    if (k === name) {
      const rawVal = pair.slice(eq + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return '';
}

/**
 * 从 WebSocket 握手头 `Sec-WebSocket-Protocol` 中提取 `atlas-auth.<base64url(token)>` 令牌。
 * 相比 URL 查询参数，子协议头不会进入浏览器历史、Referer 或 URL 访问日志，且支持跨源 WS 建连。
 */
export function extractWsSubprotocolToken(protocolHeader: string | string[] | undefined): string {
  const raw = Array.isArray(protocolHeader) ? protocolHeader.join(',') : String(protocolHeader || '');
  if (!raw) return '';
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('atlas-auth.')) continue;
    const b64url = trimmed.slice('atlas-auth.'.length);
    if (!b64url) continue;
    try {
      const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
      return Buffer.from(b64, 'base64').toString('utf8').trim();
    } catch {
      return '';
    }
  }
  return '';
}
