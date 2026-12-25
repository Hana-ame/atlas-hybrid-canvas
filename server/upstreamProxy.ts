/**
 * @file server/upstreamProxy.ts
 * @description Optional zero-dependency same-origin reverse proxy mounted inside Atlas Hybrid Canvas.
 *
 * When enabled via ATLAS_*_UPSTREAM env vars, Canvas serves as the single HTTP entry point
 * (eliminating the need for a separate Nginx process in local/single-owner setups):
 *   - `ATLAS_PI_UPSTREAM`      -> `= /pi`, `^~ /pi/` (and default for `/fn` if `ATLAS_FN_UPSTREAM` is unset)
 *   - `ATLAS_FN_UPSTREAM`      -> `= /fn`, `^~ /fn/`
 *   - `ATLAS_GITGW_UPSTREAM`   -> `= /<ATLAS_GIT_OWNER>`, `^~ /<ATLAS_GIT_OWNER>/`
 *   - `ATLAS_S3_PROXY_ENABLED` -> `= /<ATLAS_S3_BUCKET>`, `^~ /<ATLAS_S3_BUCKET>/` (targets `ATLAS_S3_ENDPOINT`)
 *
 * Mounted BEFORE `express.json()` and SPA/Vite fallbacks so:
 *   1. Raw/multipart request bodies reach backends untouched.
 *   2. Upstream CSP headers (e.g., pi-runner nonce CSP) are never overwritten by Canvas CSP.
 *   3. SSE event streams flush chunk-by-chunk with zero buffering.
 *   4. Original `Host` headers are preserved (required for S3 SigV4).
 */
import http from 'node:http';
import https from 'node:https';
import type express from 'express';

export interface UpstreamProxyRoute {
  readonly name: 'pi' | 'fn' | 'git-gateway' | 's3proxy';
  readonly prefix: string; // normalized '/segment' without trailing slash
  readonly target: URL;
}

const RESERVED_PREFIX_SEGMENTS = new Set([
  'api',
  'ws',
  'assets',
  'room',
  'r',
  'auth',
  'auth.html',
  'pi',
  'fn',
]);

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
]);

function parseHttpUpstream(raw: string | undefined, envName: string): URL | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${envName}: "${trimmed}" is not a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid ${envName}: only http:// and https:// are supported (got "${parsed.protocol}")`);
  }
  return parsed;
}

function normalizeSingleSegment(raw: string | undefined, fallback: string, envName: string): string {
  const seg = String(raw || fallback).trim().replace(/^\/+|\/+$/g, '');
  if (!seg || !/^[A-Za-z0-9._-]+$/.test(seg) || seg === '.' || seg === '..') {
    throw new Error(`Invalid ${envName}: "${raw}" must be a single safe URL path segment`);
  }
  if (RESERVED_PREFIX_SEGMENTS.has(seg.toLowerCase())) {
    throw new Error(`Invalid ${envName}: "${seg}" collides with a reserved Atlas route prefix`);
  }
  return seg;
}

function isTruthy(raw: string | undefined): boolean {
  const v = String(raw || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}

export function resolveUpstreamProxyRoutes(env: NodeJS.ProcessEnv = process.env): UpstreamProxyRoute[] {
  const routes: UpstreamProxyRoute[] = [];
  const piTarget = parseHttpUpstream(env.ATLAS_PI_UPSTREAM, 'ATLAS_PI_UPSTREAM');
  const fnTarget = parseHttpUpstream(env.ATLAS_FN_UPSTREAM, 'ATLAS_FN_UPSTREAM') || piTarget;
  const gitTarget = parseHttpUpstream(env.ATLAS_GITGW_UPSTREAM, 'ATLAS_GITGW_UPSTREAM');
  const s3ProxyEnabled = isTruthy(env.ATLAS_S3_PROXY_ENABLED);
  const s3Target = s3ProxyEnabled
    ? parseHttpUpstream(env.ATLAS_S3_ENDPOINT, 'ATLAS_S3_ENDPOINT')
    : null;

  if (piTarget) routes.push({ name: 'pi', prefix: '/pi', target: piTarget });
  if (fnTarget) routes.push({ name: 'fn', prefix: '/fn', target: fnTarget });

  let gitOwner = '';
  if (gitTarget) {
    gitOwner = normalizeSingleSegment(env.ATLAS_GIT_OWNER, 'Hana-ame', 'ATLAS_GIT_OWNER');
    routes.push({ name: 'git-gateway', prefix: `/${gitOwner}`, target: gitTarget });
  }

  if (s3Target) {
    const s3Bucket = normalizeSingleSegment(env.ATLAS_S3_BUCKET, 'atlas', 'ATLAS_S3_BUCKET');
    if (gitOwner && s3Bucket.toLowerCase() === gitOwner.toLowerCase()) {
      throw new Error(`Invalid ATLAS_S3_BUCKET: "${s3Bucket}" collides with ATLAS_GIT_OWNER "${gitOwner}"`);
    }
    routes.push({ name: 's3proxy', prefix: `/${s3Bucket}`, target: s3Target });
  }

  return routes;
}

export function matchUpstreamRoute(pathname: string, routes: readonly UpstreamProxyRoute[]): UpstreamProxyRoute | null {
  for (const route of routes) {
    if (pathname === route.prefix || pathname.startsWith(`${route.prefix}/`)) {
      return route;
    }
  }
  return null;
}

function copyFilteredHeaders(
  src: http.IncomingHttpHeaders,
  extraDrop: Set<string> = new Set()
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [key, val] of Object.entries(src)) {
    const lower = key.toLowerCase();
    if (val === undefined || HOP_BY_HOP_HEADERS.has(lower) || extraDrop.has(lower)) continue;
    out[key] = val;
  }
  return out;
}

function parseConnectionTokens(connHeader: string | string[] | undefined): Set<string> {
  const tokens = new Set<string>();
  const raw = Array.isArray(connHeader) ? connHeader.join(',') : String(connHeader || '');
  for (const part of raw.split(',')) {
    const t = part.trim().toLowerCase();
    if (t) tokens.add(t);
  }
  return tokens;
}

const DEFAULT_UPSTREAM_TIMEOUT_MS = 60_000;

export interface UpstreamProxyOptions {
  timeoutMs?: number;
}

export function resolveUpstreamTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = String(env.ATLAS_UPSTREAM_TIMEOUT_MS ?? '').trim();
  if (!raw) return DEFAULT_UPSTREAM_TIMEOUT_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_UPSTREAM_TIMEOUT_MS;
  return Math.floor(n);
}

/**
 * Detects dot-dot (`..`), encoded `%2e%2e` (up to 2 passes), backslash (`\`),
 * or encoded slash traversal segments so `/pi/../api/health` is rejected with
 * 400 rather than proxied upstream under the wrong prefix.
 */
export function hasTraversalSegment(pathname: string): boolean {
  let candidate = pathname;
  for (let pass = 0; pass < 3; pass++) {
    if (candidate.includes('\\')) return true;
    const segments = candidate.split('/');
    for (const seg of segments) {
      if (seg === '..') return true;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(candidate);
    } catch {
      // 原始请求的畸形百分号编码按 fail-closed 拒绝；后续解码轮次遇到的是已解码出的字面量 '%'，
      // 说明前几轮没有出现 '..'，直接放行（如 /atlas/100%25.txt -> /atlas/100%.txt）。
      return pass === 0;
    }
    if (decoded === candidate) break;
    candidate = decoded;
  }
  return false;
}

export function createUpstreamProxyMiddleware(
  routes: readonly UpstreamProxyRoute[],
  options: UpstreamProxyOptions = {}
): express.RequestHandler {
  if (routes.length === 0) {
    return (_req, _res, next) => next();
  }
  const timeoutMs =
    options.timeoutMs !== undefined ? Math.max(0, Math.floor(options.timeoutMs)) : resolveUpstreamTimeoutMs();

  return (req, res, next) => {
    const rawUrl = req.originalUrl || req.url || '/';
    const qIdx = rawUrl.indexOf('?');
    const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    const route = matchUpstreamRoute(pathname, routes);
    if (!route) {
      next();
      return;
    }
    if (hasTraversalSegment(pathname)) {
      res.status(400).json({
        ok: false,
        error: `Invalid path traversal segment in ${route.name} proxy request`,
      });
      return;
    }

    const reqConnTokens = parseConnectionTokens(req.headers.connection);
    const outHeaders = copyFilteredHeaders(req.headers, reqConnTokens);

    // Preserve Host verbatim (required for S3 SigV4 & backend self-links).
    const socketIp = String(req.socket?.remoteAddress || '');
    const proto = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https' : 'http';
    if (socketIp) {
      outHeaders['x-real-ip'] = socketIp;
      outHeaders['x-forwarded-for'] = socketIp;
    }
    if (req.headers.host) {
      outHeaders['x-forwarded-host'] = req.headers.host;
    }
    outHeaders['x-forwarded-proto'] = proto;

    const basePath = route.target.pathname && route.target.pathname !== '/'
      ? route.target.pathname.replace(/\/+$/, '')
      : '';
    const upstreamPath = `${basePath}${rawUrl}`;
    const transport = route.target.protocol === 'https:' ? https : http;

    let timedOut = false;

    const upstreamReq = transport.request(
      {
        protocol: route.target.protocol,
        hostname: route.target.hostname,
        port: route.target.port || (route.target.protocol === 'https:' ? 443 : 80),
        method: req.method,
        path: upstreamPath,
        headers: outHeaders,
      },
      (upstreamRes) => {
        const resConnTokens = parseConnectionTokens(upstreamRes.headers.connection);
        const resHeaders = copyFilteredHeaders(upstreamRes.headers, resConnTokens);
        // Disable reverse-proxy/browser buffering and idle timeout on SSE streams
        const contentType = String(upstreamRes.headers['content-type'] || '').toLowerCase();
        if (contentType.includes('text/event-stream')) {
          resHeaders['cache-control'] = 'no-cache, no-transform';
          resHeaders['x-accel-buffering'] = 'no';
          upstreamReq.setTimeout(0);
          upstreamRes.setTimeout(0);
        }
        res.writeHead(upstreamRes.statusCode || 502, resHeaders);
        res.flushHeaders();
        upstreamRes.pipe(res);
      }
    );

    if (timeoutMs > 0) {
      upstreamReq.setTimeout(timeoutMs, () => {
        timedOut = true;
        upstreamReq.destroy(new Error(`Upstream ${route.name} timed out after ${timeoutMs}ms`));
      });
    }

    upstreamReq.on('error', (err) => {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      if (timedOut) {
        res.status(504).json({
          ok: false,
          error: `Upstream ${route.name} timed out after ${timeoutMs}ms`,
        });
        return;
      }
      res.status(502).json({
        ok: false,
        error: `Upstream ${route.name} unavailable: ${err.message}`,
      });
    });

    const onClientClose = () => {
      if (!upstreamReq.destroyed && !res.writableEnded) {
        upstreamReq.destroy();
      }
    };
    res.on('close', onClientClose);
    upstreamReq.on('close', () => {
      res.off('close', onClientClose);
    });

    req.pipe(upstreamReq);
  };
}
