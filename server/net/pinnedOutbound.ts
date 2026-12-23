/**
 * @file server/net/pinnedOutbound.ts
 * @description 固定已校验 IP 的安全出站 HTTP/HTTPS 客户端（从 server/server.ts 抽离）。
 *
 * - 先 `dns.lookup({ all: true })` 校验全部解析结果均非内网/保留地址；
 * - 通过自定义 `lookup` 将 TCP 连接严格钉死在已校验 IP，消除 DNS rebinding 二次解析窗口；
 * - 保留 TLS SNI (`servername`) 与 `Host` 头，不跟随 3xx 重定向，流式累计字节并在超限时立即销毁连接防 OOM。
 */

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { HttpFetcher } from '../../src/core/net/apiCore';
import { isPrivateOrReservedIP, sanitizeProxyHeaders, validateProxyTargetUrl } from '../security/proxySecurity';

export interface PinnedOutboundOptions {
  method: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  maxBytes: number;
  timeoutMs?: number;
  /** 仅限运维显式配置的环境变量上游（如 ATLAS_PI_UPSTREAM）；仍严格拦截云元数据与链路本地地址 */
  allowPrivateNetwork?: boolean;
}

function isMetadataOrLinkLocalIP(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  if (ip.startsWith('169.254.') || ip.startsWith('0.')) return true;
  if (ip === '::' || ip.startsWith('fe80:') || ip.startsWith('fd00:ec2:')) return true;
  if (ip.startsWith('::ffff:169.254.') || ip.startsWith('::ffff:0.')) return true;
  return false;
}

export type PinnedOutboundResult =
  | { ok: true; status: number; headers: Record<string, string>; buffer: Buffer }
  | { ok: false; kind: 'dns_blocked' | 'dns_failed' | 'too_large' | 'network'; error: string };

export async function pinnedOutboundRequest(
  targetUrl: URL,
  opts: PinnedOutboundOptions,
  defaultTimeoutMs = 15_000
): Promise<PinnedOutboundResult> {
  const lookupHost = targetUrl.hostname.replace(/^\[|\]$/g, '');
  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(lookupHost, { all: true });
  } catch {
    return { ok: false, kind: 'dns_failed', error: '目标域名解析失败' };
  }
  const isBlocked = opts.allowPrivateNetwork
    ? (addr: string) => isMetadataOrLinkLocalIP(addr)
    : (addr: string) => isPrivateOrReservedIP(addr);
  if (records.length === 0 || records.some((r) => isBlocked(r.address))) {
    return {
      ok: false,
      kind: 'dns_blocked',
      error: '安全限制：目标域名解析到受保护的内网或元数据地址，已拒绝代理',
    };
  }
  const pinned = records[0];
  const isHttps = targetUrl.protocol === 'https:';
  const port = targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80;
  const reqHeaders: Record<string, string | number> = {
    ...opts.headers,
    host: targetUrl.host,
  };
  const bodyBuf = opts.body && opts.body.byteLength > 0 ? Buffer.from(opts.body) : undefined;
  if (bodyBuf) reqHeaders['content-length'] = bodyBuf.byteLength;

  return new Promise((resolve) => {
    let settled = false;
    const done = (result: PinnedOutboundResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const pinnedLookup = (
      _hostname: string,
      lookupOpts: unknown,
      cb: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void
    ) => {
      const wantsAll =
        typeof lookupOpts === 'object' &&
        lookupOpts !== null &&
        Boolean((lookupOpts as { all?: boolean }).all);
      if (wantsAll) {
        cb(null, [{ address: pinned.address, family: pinned.family }]);
      } else {
        cb(null, pinned.address, pinned.family);
      }
    };

    const reqFn = isHttps ? https.request : http.request;
    const req = reqFn(
      {
        hostname: lookupHost,
        port,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: opts.method,
        headers: reqHeaders,
        lookup: pinnedLookup as unknown as typeof import('node:dns').lookup,
        ...(isHttps && net.isIP(lookupHost) === 0 ? { servername: lookupHost } : {}),
      },
      (res) => {
        const contentLen = Number(res.headers['content-length'] || 0);
        if (Number.isFinite(contentLen) && contentLen > opts.maxBytes) {
          res.destroy();
          done({ ok: false, kind: 'too_large', error: '上游响应体超过安全上限' });
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > opts.maxBytes) {
            res.destroy();
            done({ ok: false, kind: 'too_large', error: '上游响应体超过安全上限' });
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const outHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (v === undefined) continue;
            outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
          }
          done({
            ok: true,
            status: res.statusCode ?? 502,
            headers: outHeaders,
            buffer: Buffer.concat(chunks),
          });
        });
        res.on('error', (err) => {
          done({ ok: false, kind: 'network', error: err.message || '上游读取失败' });
        });
      }
    );

    const timer = setTimeout(() => {
      req.destroy(new Error('上游请求超时'));
    }, opts.timeoutMs ?? defaultTimeoutMs);

    req.on('error', (err) => {
      done({ ok: false, kind: 'network', error: err.message || '上游请求失败' });
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export function createServerHttpFetcher(opts: {
  upstreamBaseUrl: string;
  allowedHosts: string[];
  proxyApiKey: string;
  proxyApiKeyHeader: string;
  proxyApiKeyPrefix: string;
  defaultTimeoutMs?: number;
}): HttpFetcher {
  return {
    async fetch(url, init) {
      const target = validateProxyTargetUrl(url, {
        upstreamBaseUrl: opts.upstreamBaseUrl,
        allowedHosts: opts.allowedHosts,
      });
      if (!target.ok) throw new Error(target.error);

      const headerCheck = sanitizeProxyHeaders(init.headers);
      if (!headerCheck.ok) throw new Error(headerCheck.error);

      const outboundHeaders: Record<string, string> = { ...headerCheck.headers };
      if (opts.proxyApiKey && target.injectSecret) {
        const hasClientOverride = Object.keys(outboundHeaders).some(
          (k) => k.toLowerCase() === opts.proxyApiKeyHeader.toLowerCase()
        );
        if (!hasClientOverride) {
          outboundHeaders[opts.proxyApiKeyHeader] = `${opts.proxyApiKeyPrefix}${opts.proxyApiKey}`;
        }
      }

      const out = await pinnedOutboundRequest(
        target.url,
        {
          method: init.method,
          headers: outboundHeaders,
          body: init.body,
          maxBytes: 2 * 1024 * 1024,
        },
        opts.defaultTimeoutMs
      );
      if (!out.ok) {
        if (out.kind === 'too_large') {
          throw new Error('上游响应体超过 2MB 安全上限，已中止读取');
        }
        throw new Error(out.error);
      }
      return { status: out.status, headers: out.headers, body: new Uint8Array(out.buffer) };
    },
  };
}
