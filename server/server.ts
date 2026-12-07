import { registerAuthRoutes } from './routes/authRoutes';
import { registerRoomRoutes } from './routes/roomRoutes';
import { registerAgentRoutes } from './routes/agentRoutes';
import 'dotenv/config';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isPrivateOrReservedIP,
  parseAllowedHosts,
  PROXY_DEFAULT_TIMEOUT_MS,
  sanitizeProxyHeaders,
  sanitizeBinaryProxyContentType,
  validateProxyTargetUrl,
} from './proxySecurity';
import { attachRoomServer, type RoomServerHandle, type RpcHandler } from './roomServer';
import { createRoomBlueprintStoreRegistry, listPersistedRooms } from './fileStore';
import { S3StorageClient } from './s3StorageClient';
import { parseEnvBool, registerStorageAndProxyGates } from './storageRoutes';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../src/core/roomPath';
import { applyAgentOperations, getAgentToolSchema, listAgentTemplates, summarizeBlueprintForAgent } from '../src/core/agentOps';
import {
  isExplicitNoAuth,
  issueSignedSessionToken,
  parseCookieValue,
  validateStartupSecrets,
  verifySignedSessionToken,
} from './authSession';
import {
  handleApiRequest,
  type ApiDeps,
  type ApiRequest,
  type ApiResult,
  type HttpFetcher,
} from '../src/core/apiCore';
import { resolveCspConfig } from './contentSecurityPolicy';
import {
  auditTrustedProxies,
  isTrustedProxyPeer,
  normalizeIp,
  parseTrustedProxies,
  resolveClientIp,
} from './trustedProxy';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// 端口默认 8787：与前端 App.tsx 里 ws://localhost:8787/ws 的默认房间地址保持一致，
// 让 `npm run dev` 起的就是"API + 协同房间"合一的单一进程，不需要再单独拉 room-go/。
function parseBindAddr(raw?: string): { host: string; port: number } | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (s.startsWith('[')) {
    const m = s.match(/^\[([^\]]+)\]:(\d+)$/);
    if (m) return { host: m[1], port: Number(m[2]) };
    return null;
  }
  const idx = s.lastIndexOf(':');
  if (idx > 0 && idx < s.length - 1) {
    const host = s.slice(0, idx).trim();
    const port = Number(s.slice(idx + 1).trim());
    if (host && Number.isFinite(port) && port >= 1 && port <= 65535) {
      return { host, port: Math.floor(port) };
    }
  }
  return null;
}
const parsedBind = parseBindAddr(process.env.ATLAS_ADDR);
const HOST = parsedBind?.host || String(process.env.ATLAS_HOST || '0.0.0.0').trim();
const PORT = parsedBind?.port || Number(process.env.ATLAS_PORT || 8787);
const IS_PROD = process.env.NODE_ENV === 'production';

// PDF 上传单文件上限。走二进制直传，不再有 base64 的 4/3 膨胀，
// 因此这里就是文件的真身体积；前后端共用同一数值，避免两边阈值漂移。
const PDF_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
const PDF_UPLOAD_MAX_LABEL = '50MB';

// 权威底座与协同房间持久化目录（默认 .atlas-data/，可通过 ATLAS_DATA_DIR 覆盖）。
const DATA_DIR = path.resolve(process.env.ATLAS_DATA_DIR || path.join(__dirname, '../.atlas-data'));
const roomBlueprintRegistry = createRoomBlueprintStoreRegistry(DATA_DIR);
const sharedStore = roomBlueprintRegistry.getStore();

// 房间服务实例。必须在 httpServer 建好之后才能 attach，而 stats 路由又要注册在
// SPA fallback 之前，所以用模块级变量在注册时先捕获引用、attach 后再赋值。
let roomServer: RoomServerHandle | null = null;

/**
 * WS-to-127.0.0.1 TCP 自回环 RPC 已退役：
 * WebSocket 仅保留用于实时 CRDT 协同，浏览器与外部调用方应直接请求 HTTP /api/*。
 */
function makeRpcHandler(): RpcHandler {
  return async (frame) => ({
    t: 'rpc_res',
    id: frame.id,
    status: 426,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      ok: false,
      error: 'WS-to-HTTP self-loopback RPC has been retired; call HTTP /api/* directly.',
    }),
    bodyEncoding: 'text',
  });
}

async function startServer() {
  const noAuth = isExplicitNoAuth(process.env);
  const enableS3Storage = parseEnvBool(process.env.ATLAS_ENABLE_S3, true);
  const enableThirdPartyProxy = parseEnvBool(process.env.ATLAS_ENABLE_PROXY, false);

  const { warnings: startupWarnings } = validateStartupSecrets(process.env, {
    noAuth,
    enableS3: enableS3Storage,
  });
  for (const warnMsg of startupWarnings) {
    console.warn(warnMsg);
  }

  const app = express();
  const trustProxy =
    String(process.env.ATLAS_TRUST_PROXY || '').trim().toLowerCase() === 'true' ||
    process.env.ATLAS_TRUST_PROXY === '1';
  const parsedTrusted = parseTrustedProxies(process.env.ATLAS_TRUSTED_PROXIES);
  const proxyAudit = auditTrustedProxies(parsedTrusted);
  // 非法条目在运行期会被静默跳过（ipMatchesCidr 返回 false），所以必须在启动时说，
  // 否则「白名单里写了 nginx 地址却不生效」只能靠抓包或翻限流日志才能发现。
  for (const bad of proxyAudit.invalid) {
    console.warn(`[Atlas] ATLAS_TRUSTED_PROXIES 条目「${bad.rule}」不会生效：${bad.reason}`);
  }
  for (const wide of proxyAudit.open) {
    console.warn(
      `[Atlas] ATLAS_TRUSTED_PROXIES 条目「${wide}」匹配所有对端：任何客户端都能伪造 ` +
        'CF-Connecting-IP 自选限流 key，口令渐进锁定同时失效。仅调试时这样配。'
    );
  }
  const trustedProxies = proxyAudit.valid;
  if (trustProxy && trustedProxies.length === 0) {
    // 这是最容易踩的坑：开了信任却没给白名单 → 没有任何对端被授权，所有客户端
    // 塌缩成代理 IP 一个 key。表现为限流变全局（30 次/分钟全站共享），且口令渐进
    // 锁定会一个人连错就把所有人锁住。静默降级比直接报错更难查，所以必须说出来。
    const why = proxyAudit.invalid.length > 0
      ? `（${proxyAudit.invalid.length} 条条目语法非法，见上）`
      : '为空';
    console.warn(
      `[Atlas] ATLAS_TRUST_PROXY=true 但 ATLAS_TRUSTED_PROXIES ${why}：没有对端被授权，` +
        '所有客户端将塌缩为代理 IP 这一个限流 key。host 模式请配置 ' +
        'ATLAS_TRUSTED_PROXIES=127.0.0.1/32,::1。'
    );
  }
  // 只告警一次：漏配白名单时每个请求都会走到这里，逐次打印会把日志刷爆
  let untrustedPeerWarned = false;
  const isTrustedProxyRequest = (req: express.Request): boolean => {
    if (!trustProxy) return false;
    const rawSocketIp = String(req.socket?.remoteAddress || '').trim();
    const trusted = isTrustedProxyPeer(rawSocketIp, trustedProxies);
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
  const corsAllowedOrigins = new Set(
    String(process.env.ATLAS_CORS_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  // ---------------------------------------------------------------
  // Content-Security-Policy — browser-enforced backstop for the widget
  // script sandbox. The worker sandbox in src/core/scriptSandbox.ts is a
  // lexical/token defence that obfuscation can bypass; CSP guarantees that
  // even fully successful script execution cannot reach the network, load
  // remote code, or be framed by an untrusted parent.
  //
  // Registered FIRST so it also covers static assets and error responses.
  // Defaults to ENFORCE (ATLAS_CSP_ENFORCE=true); override via ATLAS_CSP_MODE / ATLAS_CSP_ENFORCE.
  // Sets `res.locals.cspNonce` for any future inline <script> that needs it.
  // ---------------------------------------------------------------
  const cspConfig = resolveCspConfig(process.env);
  if (cspConfig.headerName) {
    app.use((_req, res, next) => {
      res.setHeader(cspConfig.headerName as string, cspConfig.headerValue);
      next();
    });
  }

  app.use((req, res, next) => {
    const origin = String(req.header('origin') || '').trim();
    if (origin && corsAllowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, X-Proxy-Token, X-Proxy-Access-Key, X-Agent-Api-Key, X-Blueprint-Save-Key, X-Room-Path, X-Storage-Admin-Key, X-Storage-Fetch-Key, X-Pdf-Filename, X-File-Name, X-Atlas-Access-Password'
      );
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  const getRealClientIp = (req: express.Request): string =>
    resolveClientIp({
      socketIp: String(req.socket?.remoteAddress || ''),
      trusted: isTrustedProxyRequest(req),
      headers: req.headers as Record<string, unknown>,
    });
  app.disable('x-powered-by');
  // PDF 上传改成直接传二进制（Content-Type: application/pdf），不再走 base64 JSON。
  // 原来的 base64 会把 15MB 膨胀成 20.00MB，正好撞上 express.json 的 limit，
  // 导致文件在进入路由前就被 413 掉。这里用 express.raw 精确接住 PDF 字节，
  // 体积按原始大小算，上限就是文件真实大小，不再有编码膨胀这层耦合。
  // json 的 limit 设为 10mb，足以承载大型协同画布 blueprint JSON。
  app.use('/api/storage/upload', express.raw({ type: '*/*', limit: PDF_UPLOAD_MAX_BYTES }));
  app.use(express.json({ limit: '10mb' }));

  // 协同房间在线统计。必须注册在 Vite / SPA fallback 之前，否则会被 `app.get('*')`
  // 的兜底先吃掉、返回首页 HTML。房间服务实例要等 httpServer 建好才能 attach，
  // 所以这里通过闭包读模块级变量，等 listen 之后再赋值。


  const blueprintSaveKey = (process.env.ATLAS_SAVE_KEY || '').trim();
  // 外部 AI Agent 操作接口专用密钥（不再回退 ATLAS_SAVE_KEY）
  const agentApiKey = (process.env.ATLAS_AGENT_API_KEY || '').trim();
  const upstreamBaseUrl = (process.env.ATLAS_PROXY_UPSTREAM || '').trim();
  const rawAllowedHosts =
    process.env.ATLAS_PROXY_ALLOWED_HOSTS === undefined
      ? 'api.github.com'
      : process.env.ATLAS_PROXY_ALLOWED_HOSTS;
  const allowedHosts = parseAllowedHosts(rawAllowedHosts);
  const proxyApiKey = (process.env.ATLAS_PROXY_API_KEY || '').trim();
  // 出站代理管理密钥（与匿名会话令牌解耦，防止匿名会话借用 ATLAS_PROXY_API_KEY）
  const proxyAccessKey = (process.env.ATLAS_PROXY_ACCESS_KEY || '').trim();
  // 防自动化会话签名密钥（仅留 Node 侧读取，前端零静态密钥）
  const authSessionSecret = (process.env.ATLAS_SESSION_SECRET || '').trim();
  const proxyRateLimitPerMin = Math.max(1, Number(process.env.ATLAS_PROXY_RATE_LIMIT_PER_MIN || 30));
  const proxyRateHits = new Map<string, number[]>();
  // 上次清理过期 IP 桶的时间戳（0 表示从未清理过，首次调用即扫一遍）
  let lastRateSweepAt = 0;

  const verifyProxyClientToken = (provided: string): boolean => {
    if (noAuth) return true;
    if (!authSessionSecret) return true;
    if (!provided) return false;
    return verifySignedSessionToken(authSessionSecret, provided).valid;
  };

  const verifyTimingSafeKey = (expected: string, provided: string): boolean => {
    if (!expected || !provided) return false;
    const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
    const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
    return crypto.timingSafeEqual(a, b);
  };

  // 服务健康检查探针（供 Docker/K8s/反向代理做存活与就绪检测）
  const extractRequestProxyToken = (req: express.Request): string => {
    const fromHeader = String(req.header('x-proxy-token') || '').trim();
    if (fromHeader) return fromHeader;
    const fromCookie = parseCookieValue(req.header('cookie'), 'atlas_session').trim();
    if (fromCookie) return fromCookie;
    return '';
  };

  // 签发短时效 HMAC-SHA256 会话令牌，并下发 HttpOnly Cookie 供 <img> 与 /ws 使用
  const MAX_RATE_ENTRIES = 10_000;
  const checkProxyRateLimit = (ip: string): { ok: boolean; retryAfterSec?: number } => {
    const now = Date.now();
    const windowMs = 60_000;
    // 仅按时间间隔（满 5 分钟）或触及容量硬上限时做全表清理，并执行 FIFO 驱逐防 O(N^2) 与 OOM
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
    if (list.length >= proxyRateLimitPerMin) {
      const oldest = list[0];
      proxyRateHits.set(ip, list);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
    }
    list.push(now);
    proxyRateHits.set(ip, list);
    return { ok: true };
  };
  const proxyApiKeyHeader = (process.env.ATLAS_PROXY_API_KEY_HEADER || 'Authorization').trim() || 'Authorization';
  const proxyApiKeyPrefix =
    process.env.ATLAS_PROXY_API_KEY_PREFIX !== undefined
      ? process.env.ATLAS_PROXY_API_KEY_PREFIX
      : proxyApiKeyHeader.toLowerCase() === 'authorization'
        ? 'Bearer '
        : '';

  // 1) 获取/发布后端权威底座（Base Blueprint + defaultVars）
  //    以及 2) 防 SSRF 服务端密钥代理 —— 这两个的业务逻辑**不在本文件里**，
  //    唯一实现在 src/core/apiCore.ts。这里只做传输适配：把 Express 的 req/res
  //    翻译成 ApiRequest / ApiResult。浏览器端跑的是同一份 apiCore。

  /**
   * 服务端出站请求：承载 apiCore 无法在浏览器里做到的那部分防护。
   * 浏览器拿不到对端 IP、也没有 DNS 解析权限，所以这些检查只能在这里做——
   * 这正是"同一份业务逻辑、各环境用各自真实能力"的落点。
   */
  /**
   * 固定已校验 IP 的出站 HTTP/HTTPS 请求（彻底消除 DNS rebinding 二次解析窗口）。
   * - 先 dns.lookup({ all: true }) 校验全部解析结果均非内网/保留地址；
   * - 通过自定义 lookup 将 TCP 连接严格钉死在已校验 IP，同时保留 TLS SNI (servername) 与 Host 头；
   * - 不跟随 3xx 重定向，流式累计字节并在超限时立即销毁连接防 OOM。
   */
  const pinnedOutboundRequest = async (
    targetUrl: URL,
    opts: {
      method: string;
      headers: Record<string, string>;
      body?: Uint8Array;
      maxBytes: number;
      timeoutMs?: number;
    }
  ): Promise<
    | { ok: true; status: number; headers: Record<string, string>; buffer: Buffer }
    | { ok: false; kind: 'dns_blocked' | 'dns_failed' | 'too_large' | 'network'; error: string }
  > => {
    const lookupHost = targetUrl.hostname.replace(/^\[|\]$/g, '');
    let records: Array<{ address: string; family: number }>;
    try {
      records = await dns.lookup(lookupHost, { all: true });
    } catch {
      return { ok: false, kind: 'dns_failed', error: '目标域名解析失败' };
    }
    if (records.length === 0 || records.some((r) => isPrivateOrReservedIP(r.address))) {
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
      const done = (
        result:
          | { ok: true; status: number; headers: Record<string, string>; buffer: Buffer }
          | { ok: false; kind: 'dns_blocked' | 'dns_failed' | 'too_large' | 'network'; error: string }
      ) => {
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
      }, opts.timeoutMs ?? PROXY_DEFAULT_TIMEOUT_MS);

      req.on('error', (err) => {
        done({ ok: false, kind: 'network', error: err.message || '上游请求失败' });
      });

      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
  };

  const serverFetcher: HttpFetcher = {
    async fetch(url, init) {
      // a) 目标 URL 形状与白名单（复用 proxySecurity，别在这里重写一份）
      const target = validateProxyTargetUrl(url, { upstreamBaseUrl, allowedHosts });
      if (!target.ok) throw new Error(target.error);

      // b) 头净化（去掉 Host / Cookie 这类不该透传的）
      const headerCheck = sanitizeProxyHeaders(init.headers);
      if (!headerCheck.ok) throw new Error(headerCheck.error);

      // c) 按配置注入上游密钥。调用方自己带了同名头就不覆盖。
      const outboundHeaders: Record<string, string> = { ...headerCheck.headers };
      if (proxyApiKey && target.injectSecret) {
        const hasClientOverride = Object.keys(outboundHeaders).some(
          (k) => k.toLowerCase() === proxyApiKeyHeader.toLowerCase()
        );
        if (!hasClientOverride) {
          outboundHeaders[proxyApiKeyHeader] = `${proxyApiKeyPrefix}${proxyApiKey}`;
        }
      }

      // d) 固定已校验 IP 发请求（防 DNS rebinding + 不跟随 3xx + 2MB 流式上限）
      const out = await pinnedOutboundRequest(target.url, {
        method: init.method,
        headers: outboundHeaders,
        body: init.body,
        maxBytes: 2 * 1024 * 1024,
      });
      if (!out.ok) {
        if (out.kind === 'too_large') {
          throw new Error('上游响应体超过 2MB 安全上限，已中止读取');
        }
        throw new Error(out.error);
      }
      return { status: out.status, headers: out.headers, body: new Uint8Array(out.buffer) };
    },
  };

  const apiDeps: ApiDeps = {
    store: sharedStore,
    proxy: {
      allowedHosts,
      upstreamBaseUrl,
      hasUpstreamSecret: Boolean(proxyApiKey),
      saveKey: noAuth ? blueprintSaveKey || '__atlas_no_auth__' : blueprintSaveKey,
      rateLimitPerMin: proxyRateLimitPerMin,
    },
    // 复用已有的 checkProxyRateLimit（带定期清理），只做接口适配，不另起一份实现。
    rateLimiter: { check: (clientId: string) => checkProxyRateLimit(clientId) },
    fetcher: serverFetcher,
    mode: 'server',
  };

  /** 把 Express 的 req 转成传输无关的 ApiRequest。 */
  const toApiRequest = (req: express.Request): ApiRequest => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers[k] = v;
      else if (Array.isArray(v)) headers[k] = v.join(', ');
    }
    if (noAuth && !headers['x-blueprint-save-key']) {
      headers['x-blueprint-save-key'] = blueprintSaveKey || '__atlas_no_auth__';
    }
    let body = new Uint8Array(0);
    // express.json / express.raw 已经把体解析好了；这里统一还原成字节，
    // 让 apiCore 只面对一种输入形态。
    if (Buffer.isBuffer(req.body)) {
      body = new Uint8Array(req.body);
    } else if (req.body && typeof req.body === 'object') {
      body = new TextEncoder().encode(JSON.stringify(req.body));
    }
    return {
      method: req.method,
      path: req.originalUrl || req.url,
      headers,
      body,
      clientId: getRealClientIp(req),
    };
  };

  /** 把 ApiResult 写回 Express 的 res。 */
  const writeApiResult = (res: express.Response, result: ApiResult): void => {
    res.status(result.status);
    for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
    res.end(Buffer.from(result.body));
  };

  /**
   * 部署层出站代理鉴权（/api/proxy 与 /api/proxy/binary 统一由此中间件保护）：
   * 0) 若显式启用 ATLAS_NO_AUTH=true，则放行鉴权（SSRF 与白名单仍强制生效）；
   * 1) 若配置了 ATLAS_PROXY_ACCESS_KEY，必须携带匹配的 X-Proxy-Access-Key；
   * 2) 若配置了上游密钥 ATLAS_PROXY_API_KEY，禁止仅凭匿名会话令牌借用上游密钥，
   *    必须提供匹配 ATLAS_PROXY_ACCESS_KEY 或 ATLAS_SAVE_KEY 的管理密钥；
   * 3) 否则在启用 ATLAS_SESSION_SECRET 时校验签名会话令牌（X-Proxy-Token 或 HttpOnly Cookie）。
   */
  const storageFetchKey = (process.env.ATLAS_STORAGE_FETCH_KEY || blueprintSaveKey || '').trim();
  const storageAdminKey = (process.env.ATLAS_STORAGE_ADMIN_KEY || blueprintSaveKey || '').trim();
  const verifyAdminAuth = (req: express.Request): boolean => {
    if (noAuth) return true;
    if (!storageAdminKey) return false;
    const provided = String(
      req.header('x-storage-admin-key') || req.header('x-blueprint-save-key') || ''
    ).trim();
    return verifyTimingSafeKey(storageAdminKey, provided);
  };
  const s3Client = enableS3Storage
    ? new S3StorageClient({
        endpoint: (process.env.ATLAS_S3_ENDPOINT || 'http://127.0.0.1:9000').trim(),
        region: (process.env.ATLAS_S3_REGION || 'us-east-1').trim(),
        bucket: (process.env.ATLAS_S3_BUCKET || 'atlas').trim(),
        accessKey: (process.env.ATLAS_S3_ACCESS_KEY || 'atlas-local').trim(),
        secretKey: (process.env.ATLAS_S3_SECRET_KEY || '').trim(),
        maxResponseBytes: PDF_UPLOAD_MAX_BYTES + 1024 * 1024,
      })
    : null;

  registerStorageAndProxyGates({
    app,
    s3Client,
    enableS3Storage,
    enableThirdPartyProxy,
    noAuth,
    maxUploadBytes: PDF_UPLOAD_MAX_BYTES,
    checkRateLimit: checkProxyRateLimit,
    getRealClientIp,
    verifyClientAuth: (req) => verifyProxyClientToken(extractRequestProxyToken(req)),
    verifyAdminAuth,
    verifyDownloadKey: (req) => {
      if (noAuth) return { ok: true, status: 200 };
      if (!storageFetchKey) {
        return { ok: false, status: 403, error: '未配置 ATLAS_STORAGE_FETCH_KEY 或 ATLAS_SAVE_KEY，已禁用远程下载保存' };
      }
      const provided = String(
        req.header('x-storage-fetch-key') || req.header('x-blueprint-save-key') || ''
      ).trim();
      if (!verifyTimingSafeKey(storageFetchKey, provided)) {
        return { ok: false, status: 401, error: '无下载权限：缺少或错误的 X-Storage-Fetch-Key' };
      }
      return { ok: true, status: 200 };
    },
    fetchRemoteBinary: async (rawUrl) => {
      const target = validateProxyTargetUrl(rawUrl, { upstreamBaseUrl, allowedHosts });
      if (!target.ok) return { ok: false, status: target.status, error: target.error };
      const out = await pinnedOutboundRequest(target.url, {
        method: 'GET',
        headers: {},
        maxBytes: PDF_UPLOAD_MAX_BYTES,
      });
      if (!out.ok) {
        const status = out.kind === 'dns_blocked' ? 403 : out.kind === 'too_large' ? 413 : 502;
        return { ok: false, status, error: out.error };
      }
      if (out.status >= 300 && out.status < 400) {
        return { ok: false, status: 502, error: '安全限制：已拦截上游 3xx 重定向' };
      }
      return { ok: true, status: out.status, headers: out.headers, buffer: out.buffer };
    },
  });

  const requireProxyAdminAuth: express.RequestHandler = (req, res, next) => {
    if (noAuth) {
      next();
      return;
    }
    const providedAccessKey = String(
      req.header('x-proxy-access-key') || req.header('x-blueprint-save-key') || ''
    ).trim();
    if (proxyAccessKey) {
      if (!verifyTimingSafeKey(proxyAccessKey, providedAccessKey)) {
        res.status(401).json({
          ok: false,
          error: '代理调用未授权：缺少或错误的 X-Proxy-Access-Key',
        });
        return;
      }
      next();
      return;
    }
    if (proxyApiKey) {
      if (!blueprintSaveKey) {
        res.status(403).json({
          ok: false,
          error: '服务端已配置 ATLAS_PROXY_API_KEY，但未配置 ATLAS_PROXY_ACCESS_KEY 或 ATLAS_SAVE_KEY，已拒绝匿名代理调用',
        });
        return;
      }
      if (!verifyTimingSafeKey(blueprintSaveKey, providedAccessKey)) {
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

  app.use('/api/proxy', (req, res, next) => {
    if (req.path === '/status') {
      next();
      return;
    }
    requireProxyAdminAuth(req, res, next);
  });

  /**
   * 统一挂载：路径列表与 apiCore 的 switch 一一对应。
   * 加新接口只需在 apiCore 里加一个 case，这里加一行路径。
   */
  const resolveRoomApiDeps = (roomPath?: string | null) => {
    const normalized = normalizeRoomPath(roomPath);
    return {
      ...apiDeps,
      store: roomBlueprintRegistry.getStore(normalized),
    };
  };

  const asyncHandler = (
    fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void>
  ): express.RequestHandler => (req, res, next) => {
    void fn(req, res, next).catch(next);
  };

  const safeDecodeRoomParam = (raw: string): string | null => {
    try {
      return normalizeRoomPath(decodeURIComponent(raw));
    } catch {
      return null;
    }
  };

  // 按房间串行化写入（发布 / Agent ops / 回档共用同一把房间锁），避免并发请求互相覆盖
  const agentRoomQueues = new Map<string, Promise<void>>();
  const runSerializedForRoom = async <T>(roomKey: string, task: () => Promise<T>): Promise<T> => {
    const prev = agentRoomQueues.get(roomKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const nextChain = prev.then(() => gate);
    agentRoomQueues.set(roomKey, nextChain);
    await prev;
    try {
      return await task();
    } finally {
      release();
      if (agentRoomQueues.get(roomKey) === nextChain) {
        agentRoomQueues.delete(roomKey);
      }
    }
  };

  const requireClientAuth: express.RequestHandler = (req, res, next) => {
    const provided = extractRequestProxyToken(req);
    if (!verifyProxyClientToken(provided)) {
      res.status(401).json({ ok: false, error: '未授权访问：缺少或无效的会话凭证' });
      return;
    }
    next();
  };

  const verifySaveKey = (providedKey: string): boolean => Boolean(blueprintSaveKey && verifyTimingSafeKey(blueprintSaveKey, providedKey));
  registerAuthRoutes({ app, noAuth, authSessionSecret, corsAllowedOrigins, trustProxy, isTrustedProxyRequest, checkProxyRateLimit, getRealClientIp, verifyTimingSafeKey });
  registerRoomRoutes({ app, DATA_DIR, getRoomServer: () => roomServer, requireClientAuth, verifyAdminAuth, asyncHandler, safeDecodeRoomParam, toApiRequest, resolveRoomApiDeps, runSerializedForRoom, writeApiResult, roomBlueprintRegistry, blueprintSaveKey, verifyTimingSafeKey, getRealClientIp });
  registerAgentRoutes({ app, noAuth, getRoomServer: () => roomServer, roomBlueprintRegistry, agentApiKey, blueprintSaveKey, checkProxyRateLimit, getRealClientIp, asyncHandler, safeDecodeRoomParam, runSerializedForRoom, verifyTimingSafeKey, verifySaveKey, verifyProxyClientToken, extractRequestProxyToken, requireClientAuth });
  for (const routePath of [
    '/api/blueprint',
    '/api/blueprint/publish',
    '/api/proxy/status',
    '/api/proxy',
  ]) {
    const authMiddleware: express.RequestHandler =
      routePath === '/api/proxy' ? (_req, _res, next) => next() : requireClientAuth;
    app.all(routePath, authMiddleware, asyncHandler(async (req, res) => {
      const requestedRoom = String(req.query.room || req.header('x-room-path') || '').trim();
      const targetRoom = normalizeRoomPath(requestedRoom);
      const runPublish = async () => {
        const deps =
          (routePath === '/api/blueprint' || routePath === '/api/blueprint/publish') && requestedRoom
            ? resolveRoomApiDeps(requestedRoom)
            : apiDeps;
        const result = await handleApiRequest(deps, toApiRequest(req));
        if (!result) {
          res.status(404).json({ ok: false, error: `未实现的接口：${routePath}` });
          return;
        }
        if (routePath === '/api/blueprint/publish' && result.status === 200) {
          const bp = (req.body as { blueprint?: unknown } | undefined)?.blueprint;
          if (bp) {
            await roomBlueprintRegistry.getStore(targetRoom).recordHistory('publish', {
              actor: getRealClientIp(req),
              summary: '管理员发布蓝图',
              blueprint: bp,
            });
            roomServer?.syncPublishedBlueprint(targetRoom, bp);
          }
        }
        if (routePath === '/api/proxy/status' && result.status === 200) {
          try {
            const parsed = JSON.parse(new TextDecoder().decode(result.body)) as Record<string, unknown>;
            res.json({ ...parsed, no_auth: noAuth });
            return;
          } catch {
            // fall through
          }
        }
        writeApiResult(res, result);
      };
      if (routePath === '/api/blueprint/publish') {
        await runSerializedForRoom(targetRoom, runPublish);
      } else {
        await runPublish();
      }
    }));
  }

  // 2.5) 二进制代理转发（复用同套 SSRF、限流与可选令牌鉴权）

  app.get('/api/proxy/binary', asyncHandler(async (req, res) => {
    const clientIp = getRealClientIp(req);
    const rl = checkProxyRateLimit(clientIp);
    if (!rl.ok) {
      res.setHeader('Retry-After', String(rl.retryAfterSec ?? 10));
      res.status(429).json({ ok: false, error: `代理请求过于频繁，请 ${rl.retryAfterSec} 秒后重试` });
      return;
    }
    const rawUrl = String(req.query.url || '').trim();
    const target = validateProxyTargetUrl(rawUrl, { upstreamBaseUrl, allowedHosts });
    if (!target.ok) {
      res.status(target.status).json({ ok: false, error: target.error });
      return;
    }
    const headers: Record<string, string> = {};
    if (proxyApiKey && target.injectSecret) {
      headers[proxyApiKeyHeader] = `${proxyApiKeyPrefix}${proxyApiKey}`;
    }
    const out = await pinnedOutboundRequest(target.url, {
      method: 'GET',
      headers,
      maxBytes: PDF_UPLOAD_MAX_BYTES,
    });
    if (!out.ok) {
      if (out.kind === 'dns_blocked') {
        res.status(403).json({ ok: false, error: '安全限制：目标域名解析到受保护地址' });
        return;
      }
      if (out.kind === 'too_large') {
        res.status(413).json({ ok: false, error: `PDF 文件超过 ${PDF_UPLOAD_MAX_LABEL} 代理上限` });
        return;
      }
      res.status(502).json({ ok: false, error: out.error || 'PDF 代理拉取失败' });
      return;
    }
    if (out.status >= 300 && out.status < 400) {
      res.status(502).json({ ok: false, error: '安全限制：已拦截上游 3xx 重定向' });
      return;
    }
    // 上游 Content-Type 不可全信：透传 text/html 或 image/svg+xml 配合 inline 会在同源执行脚本。
    res.setHeader('Content-Type', sanitizeBinaryProxyContentType(out.headers['content-type'] ?? null));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.status(out.status).send(out.buffer);
  }));

  // 服务端 /api/pdf/* 双内存缓存与解包接口已全面废弃，统一返回 410 Gone
  app.all('/api/pdf/*', (_req, res) => {
    res.status(410).json({
      ok: false,
      deprecated: true,
      error: '服务端 /api/pdf/* 接口已废弃，请使用客户端 PDF 解包（unpackPdfBytesInBrowser）',
    });
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, '../dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // 请求体解析类错误（典型是 express.raw 超限）发生在进入路由之前，
  // 不接住的话用户只会看到 Express 默认的 HTML 错误页。
  // 注册在所有路由与静态资源之后，只兜底未被处理的错误，并统一改成 JSON。
  app.use(
    (
      err: (Error & { type?: string; status?: number }) | null,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!err) {
        next();
        return;
      }
      if (res.headersSent) {
        next(err);
        return;
      }
      if (err.type === 'entity.too.large') {
        res.status(413).json({ ok: false, error: `PDF 文件大小需在 1B–${PDF_UPLOAD_MAX_LABEL} 之间` });
        return;
      }
      const status = typeof err.status === 'number' ? err.status : 500;
      if (status >= 500) {
        console.error('[Atlas] unhandled server error:', err);
        res.status(status).json({ ok: false, error: '服务端内部错误，请稍后重试' });
        return;
      }
      res.status(status).json({ ok: false, error: err.message || '请求处理失败' });
    }
  );

  const httpServer = app.listen(PORT, HOST, () => {
    const displayHost = HOST === '0.0.0.0' ? 'localhost' : HOST;
    console.log(`[Atlas Hybrid Canvas] listening on ${HOST}:${PORT} (http://${displayHost}:${PORT})`);
    console.log(`[Atlas Hybrid Canvas] 协同房间 WebSocket: ws://${displayHost}:${PORT}/ws`);
  });

  // 房间服务与 Express 共用同一个 HTTP server 与端口，靠 upgrade 事件按 /ws 分流。
  roomServer = attachRoomServer(httpServer, '/ws', makeRpcHandler(), DATA_DIR, verifyProxyClientToken, (rp) => roomBlueprintRegistry.getStore(rp));

  const shutdown = () => {
    void roomServer!.close().finally(() => {
      httpServer.close(() => process.exit(0));
    });
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
