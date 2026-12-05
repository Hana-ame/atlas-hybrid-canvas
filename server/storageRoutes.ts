/**
 * @file storageRoutes.ts
 * @description 统一上传/存储路由与第三方代理开关：
 * - ATLAS_ENABLE_S3: 默认 true（on）
 * - ATLAS_ENABLE_PROXY: 默认 false（off），控制 /api/proxy、/api/proxy/binary 及 /api/storage/fetch-url
 * 安全加固：
 * - 上传魔数头校验（PNG/JPEG/WebP/GIF/MP4/WebM/OGG/PDF），拒绝伪装 HTML/SVG；
 * - 读取端强制鉴权 + X-Content-Type-Options: nosniff + 单区间 Range 校验；
 * - uploads/web/* 响应强制收紧 CSP 与 sandbox；
 * - 502 S3 错误响应脱敏，不泄露底层 err.message；
 * - /api/proxy/status 与 /api/storage/status 诚实反映第三方代理关闭状态及 no_auth 状态。
 */

import crypto from 'node:crypto';
import type express from 'express';
import { S3StorageClient, sanitizeSingleRangeHeader } from './s3StorageClient';

export const UPLOADS_WEB_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; frame-ancestors 'self'; sandbox allow-scripts";

export function parseEnvBool(raw: string | undefined, defaultVal: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return defaultVal;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'on' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'off' || v === 'no') return false;
  return defaultVal;
}

export const ADMIN_ONLY_UPLOAD_MIMES: ReadonlyMap<string, { ext: string; category: 'web' }> = new Map([
  ['image/svg+xml', { ext: 'svg', category: 'web' }],
  ['text/html', { ext: 'html', category: 'web' }],
]);

export const ALLOWED_UPLOAD_MIMES: ReadonlyMap<string, { ext: string; category: 'image' | 'video' | 'pdf' | 'file' }> =
  new Map([
    ['image/png', { ext: 'png', category: 'image' }],
    ['image/jpeg', { ext: 'jpg', category: 'image' }],
    ['image/webp', { ext: 'webp', category: 'image' }],
    ['image/gif', { ext: 'gif', category: 'image' }],
    ['video/mp4', { ext: 'mp4', category: 'video' }],
    ['video/webm', { ext: 'webm', category: 'video' }],
    ['video/ogg', { ext: 'ogv', category: 'video' }],
    ['application/pdf', { ext: 'pdf', category: 'pdf' }],
    ['application/octet-stream', { ext: 'bin', category: 'file' }],
  ]);

/** 魔数头校验：防止将 HTML/SVG/脚本伪装成图片、视频或 PDF 上传。 */
export function verifyMagicBytes(mime: string, buf: Buffer): boolean {
  if (buf.byteLength < 4) return mime === 'application/octet-stream';
  switch (mime) {
    case 'image/png':
      return buf.byteLength >= 8 &&
        buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
    case 'image/jpeg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/gif': {
      const h = buf.subarray(0, 6).toString('ascii');
      return h === 'GIF87a' || h === 'GIF89a';
    }
    case 'image/webp':
      return buf.byteLength >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP';
    case 'video/mp4':
      return buf.byteLength >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp';
    case 'video/webm':
      return buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    case 'video/ogg':
      return buf.subarray(0, 4).toString('ascii') === 'OggS';
    case 'application/pdf':
      return buf.subarray(0, 4).toString('ascii') === '%PDF';
    case 'image/svg+xml': {
      const head = buf.subarray(0, 512).toString('utf8').toLowerCase();
      return head.includes('<svg');
    }
    case 'text/html': {
      const head = buf.subarray(0, 512).toString('utf8').trim();
      return head.length > 0 && head.includes('<');
    }
    case 'application/octet-stream':
      return true;
    default:
      return false;
  }
}

/** 严格限制同源内联展示的 MIME，杜绝 text/html / image/svg+xml 同源 XSS。 */
export function resolveSafeDeliveryHeaders(rawContentType: string | undefined, isAdminWebPath = false): {
  contentType: string;
  disposition: 'inline' | 'attachment';
} {
  const mime = (rawContentType || '').split(';')[0].trim().toLowerCase();
  if (
    mime === 'image/png' ||
    mime === 'image/jpeg' ||
    mime === 'image/webp' ||
    mime === 'image/gif' ||
    mime === 'video/mp4' ||
    mime === 'video/webm' ||
    mime === 'video/ogg' ||
    mime === 'application/pdf'
  ) {
    return { contentType: mime, disposition: 'inline' };
  }
  if (isAdminWebPath && (mime === 'image/svg+xml' || mime === 'text/html')) {
    return { contentType: mime === 'text/html' ? 'text/html; charset=utf-8' : 'image/svg+xml', disposition: 'inline' };
  }
  return { contentType: 'application/octet-stream', disposition: 'attachment' };
}

export interface StorageRoutesDeps {
  app: express.Express;
  s3Client: S3StorageClient | null;
  enableS3Storage: boolean;          // 默认 true
  enableThirdPartyProxy: boolean;    // 默认 false
  noAuth?: boolean;                  // 显式无门禁模式，默认 false
  maxUploadBytes: number;            // 默认 50MB
  checkRateLimit: (ip: string) => { ok: boolean; retryAfterSec?: number };
  getRealClientIp: (req: express.Request) => string;
  verifyClientAuth: (req: express.Request) => boolean;
  verifyAdminAuth: (req: express.Request) => boolean;
  verifyDownloadKey: (req: express.Request) => { ok: boolean; status: number; error?: string };
  fetchRemoteBinary?: (rawUrl: string) => Promise<
    | { ok: true; status: number; headers: Record<string, string>; buffer: Buffer }
    | { ok: false; status: number; error: string }
  >;
}

const asyncHandler = (
  fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void>
): express.RequestHandler => (req, res, next) => {
  void fn(req, res, next).catch(next);
};

export function registerStorageAndProxyGates(deps: StorageRoutesDeps): void {
  const {
    app,
    s3Client,
    enableS3Storage,
    enableThirdPartyProxy,
    noAuth = false,
    maxUploadBytes,
    checkRateLimit,
    getRealClientIp,
    verifyClientAuth,
    verifyAdminAuth,
    verifyDownloadKey,
    fetchRemoteBinary,
  } = deps;

  // 1) 第三方出站代理总开关（默认 OFF）：保留路由但默认 403 拒绝；/api/proxy/status 诚实上报关闭状态
  app.use('/api/proxy', (req, res, next) => {
    if (req.path === '/status') {
      if (!enableThirdPartyProxy) {
        res.json({
          enabled: false,
          thirdPartyProxyEnabled: false,
          s3UploadEnabled: enableS3Storage && Boolean(s3Client),
          no_auth: noAuth,
          allowedHosts: [],
          hasUpstreamSecret: false,
        });
        return;
      }
      next();
      return;
    }
    if (!enableThirdPartyProxy) {
      res.status(403).json({
        ok: false,
        error: '第三方出站代理接口默认已关闭（如需启用请设置 ATLAS_ENABLE_PROXY=true）',
      });
      return;
    }
    next();
  });

  // 2) 前端能力探测接口：控件据此决定是否展示「直接上传」按钮
  app.get('/api/storage/status', (_req, res) => {
    res.json({
      ok: true,
      no_auth: noAuth,
      s3UploadEnabled: enableS3Storage && Boolean(s3Client),
      thirdPartyProxyEnabled: enableThirdPartyProxy,
      maxUploadBytes,
      allowedMimeTypes: Array.from(ALLOWED_UPLOAD_MIMES.keys()),
    });
  });

  // 3) 画布统一文件上传接口（图片 / 视频 / PDF / 附件 -> s3-proxy）
  app.post('/api/storage/upload', asyncHandler(async (req, res) => {
    if (!enableS3Storage || !s3Client) {
      res.status(503).json({ ok: false, error: 'S3 文件存储未启用（ATLAS_ENABLE_S3=false）' });
      return;
    }
    const rl = checkRateLimit(getRealClientIp(req));
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: '上传过于频繁，请稍后重试' });
      return;
    }
    if (!verifyClientAuth(req)) {
      res.status(401).json({ ok: false, error: '未授权上传' });
      return;
    }

    const rawMime = String(req.header('content-type') || '').split(';')[0].trim().toLowerCase();
    const adminSpec = ADMIN_ONLY_UPLOAD_MIMES.get(rawMime);
    if (adminSpec && !verifyAdminAuth(req)) {
      res.status(403).json({
        ok: false,
        error: `上传 ${rawMime} 需要管理员权限（请提供 X-Storage-Admin-Key 或 X-Blueprint-Save-Key）`,
      });
      return;
    }
    const spec = adminSpec ?? ALLOWED_UPLOAD_MIMES.get(rawMime);
    if (!spec) {
      res.status(415).json({
        ok: false,
        error: `不支持的文件类型：${rawMime || 'unknown'}（普通用户允许 PNG/JPEG/WebP/GIF/MP4/WebM/OGG/PDF；管理员额外允许 SVG/HTML）`,
      });
      return;
    }

    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (buf.byteLength === 0 || buf.byteLength > maxUploadBytes) {
      res.status(buf.byteLength === 0 ? 400 : 413).json({
        ok: false,
        error: `文件大小需在 1B–${Math.round(maxUploadBytes / (1024 * 1024))}MB 之间`,
      });
      return;
    }
    if (!verifyMagicBytes(rawMime, buf)) {
      res.status(400).json({ ok: false, error: `文件头魔数校验失败，内容与声明类型 ${rawMime} 不符` });
      return;
    }

    const id = crypto.randomBytes(12).toString('hex');
    const key = `uploads/${spec.category}/${id}.${spec.ext}`;
    try {
      const putResult = await s3Client.putObject(key, buf, rawMime, {
        ifMatch: req.header('if-match') || undefined,
        ifNoneMatch: req.header('if-none-match') || undefined,
      });
      if (putResult.conflict) {
        res.status(412).json({ ok: false, error: '对象并发冲突（If-Match / If-None-Match 乐观锁校验失败）' });
        return;
      }
      res.json({
        ok: true,
        key,
        category: spec.category,
        contentType: rawMime,
        size: buf.byteLength,
        url: `/api/storage/files/${key}`,
      });
    } catch (err) {
      console.error('[atlas] S3 putObject failed:', err);
      res.status(502).json({ ok: false, error: '写入 S3 存储失败' });
    }
  }));

  // 4) 远程 URL 下载保存到 S3（需同时开启第三方代理开关 + 拥有下载权限密钥）
  app.post('/api/storage/fetch-url', asyncHandler(async (req, res) => {
    if (!enableS3Storage || !s3Client) {
      res.status(503).json({ ok: false, error: 'S3 文件存储未启用' });
      return;
    }
    if (!enableThirdPartyProxy || !fetchRemoteBinary) {
      res.status(403).json({
        ok: false,
        error: '第三方代理下载默认已关闭（需开启 ATLAS_ENABLE_PROXY=true）',
      });
      return;
    }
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

    const rawUrl = String((req.body as { url?: unknown })?.url || '').trim();
    const fetched = await fetchRemoteBinary(rawUrl);
    if (!fetched.ok) {
      res.status(fetched.status).json({ ok: false, error: fetched.error });
      return;
    }

    const safe = resolveSafeDeliveryHeaders(fetched.headers['content-type']);
    const mimeMatches = verifyMagicBytes(safe.contentType, fetched.buffer);
    const finalMime = mimeMatches ? safe.contentType : 'application/octet-stream';
    const spec = ALLOWED_UPLOAD_MIMES.get(finalMime) ?? { ext: 'bin', category: 'file' as const };
    const id = crypto.randomBytes(12).toString('hex');
    const key = `downloads/${spec.category}/${id}.${spec.ext}`;
    try {
      await s3Client.putObject(key, fetched.buffer, finalMime);
    } catch (err) {
      console.error('[atlas] S3 putObject (fetch-url) failed:', err);
      res.status(502).json({ ok: false, error: '写入 S3 存储失败' });
      return;
    }
    res.json({
      ok: true,
      key,
      category: spec.category,
      contentType: finalMime,
      size: fetched.buffer.byteLength,
      url: `/api/storage/files/${key}`,
    });
  }));

  // 5) 统一文件读取（带鉴权 + Range 断点续传 + nosniff，供 <img> / <video> / PDF 使用）
  app.get('/api/storage/files/*', asyncHandler(async (req, res) => {
    if (!enableS3Storage || !s3Client) {
      res.status(503).json({ ok: false, error: 'S3 文件存储未启用' });
      return;
    }
    if (!verifyClientAuth(req)) {
      res.status(401).json({ ok: false, error: '未授权访问存储文件' });
      return;
    }
    const key = String((req.params as Record<string, string>)[0] || '').replace(/^\/+/, '');
    if (!key || key.includes('..') || !/^(uploads|downloads)\/[a-z]+\/[a-f0-9]+\.[a-z0-9]+$/.test(key)) {
      res.status(400).json({ ok: false, error: '非法存储对象路径' });
      return;
    }
    try {
      const rawRange = req.header('range');
      const safeRange = sanitizeSingleRangeHeader(rawRange);
      if (rawRange && !safeRange) {
        res.status(416).json({ ok: false, error: '仅支持标准单区间 Range 请求' });
        return;
      }
      const sendCommonHeaders = (headers: Record<string, string>) => {
        const isAdminWebPath = key.startsWith('uploads/web/');
        const safe = resolveSafeDeliveryHeaders(headers['content-type'], isAdminWebPath);
        res.setHeader('Content-Type', safe.contentType);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Disposition', safe.disposition);
        if (isAdminWebPath) {
          res.setHeader('Content-Security-Policy', UPLOADS_WEB_CSP);
        }
        res.setHeader('Accept-Ranges', 'bytes');
        if (headers['content-length']) res.setHeader('Content-Length', headers['content-length']);
        if (headers['content-range']) res.setHeader('Content-Range', headers['content-range']);
        if (headers['etag']) res.setHeader('ETag', headers['etag']);
        res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
      };

      if (typeof s3Client.getObjectStream === 'function') {
        const streamed = await s3Client.getObjectStream(key, safeRange);
        if (streamed.status === 404) {
          streamed.abort();
          res.status(404).json({ ok: false, error: '文件不存在' });
          return;
        }
        if (streamed.status >= 400) {
          streamed.abort();
          res.status(streamed.status).end();
          return;
        }
        sendCommonHeaders(streamed.headers);
        res.status(streamed.status);
        res.on('close', () => {
          if (!res.writableEnded) streamed.abort();
        });
        streamed.stream.on('error', () => {
          if (!res.headersSent) res.status(502).json({ ok: false, error: '读取 S3 存储失败' });
          else res.destroy();
        });
        streamed.stream.pipe(res);
        return;
      }

      const obj = await s3Client.getObject(key, safeRange);
      if (obj.status === 404) {
        res.status(404).json({ ok: false, error: '文件不存在' });
        return;
      }
      if (obj.status >= 400) {
        res.status(obj.status).end();
        return;
      }
      sendCommonHeaders(obj.headers);
      res.status(obj.status).send(obj.body);
    } catch (err) {
      console.error('[atlas] S3 getObject failed:', err);
      res.status(502).json({ ok: false, error: '读取 S3 存储失败' });
    }
  }));
}
