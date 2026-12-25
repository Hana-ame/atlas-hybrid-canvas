import { registerAuthRoutes } from './gate/authRoutes';
import { registerRoomRoutes } from './routes/roomRoutes';
import { registerAgentRoutes } from './routes/agentRoutes';
import { registerMailboxRoutes } from './routes/mailboxRoutes';
import { registerCardWorkflowRoutes } from './routes/cardWorkflowRoutes';
import { createCardHeadlessRunner } from './workflow/cardHeadlessRunner';
import { registerBuiltinCardExecutors } from './workflow/builtinExecutors';
import { createMailboxStore } from './storage/mailboxStore';
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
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
} from './security/proxySecurity';
import { attachRoomServer, type RoomServerHandle, type RpcHandler } from './roomServer';
import { createUnifiedRoomBlueprintRegistry } from './storage/unifiedStore';
import { createServerHttpFetcher, pinnedOutboundRequest } from './net/pinnedOutbound';
import { attachAtlasRequestIdMiddleware } from './gate/requestId';
import { S3StorageClient } from './storage/s3StorageClient';
import { parseEnvBool } from './envUtils';
import { registerStorageAndProxyGates } from './routes/storageRoutes';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../src/core/sync/roomPath';
import { applyAgentOperations, getAgentToolSchema, listAgentTemplates, summarizeBlueprintForAgent } from '../src/core/runtime/agentOps';
import { createAtlasGate, loadAtlasGateConfig } from './gate';
import {
  handleApiRequest,
  type ApiDeps,
  type ApiRequest,
  type ApiResult,
  type HttpFetcher,
} from '../src/core/net/apiCore';
import { createUpstreamProxyMiddleware, resolveUpstreamProxyRoutes } from './upstreamProxy';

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
const unifiedRegistry = createUnifiedRoomBlueprintRegistry(DATA_DIR);
const roomBlueprintRegistry = unifiedRegistry;
const listPersistedRooms = (_dir: string): Promise<string[]> => unifiedRegistry.listPersistedRooms();
const sharedStore = roomBlueprintRegistry.getStore();

// 房间服务实例。必须在 httpServer 建好之后才能 attach，而 stats 路由又要注册在
// SPA fallback 之前，所以用模块级变量在注册时先捕获引用、attach 后再赋值。
let roomServer: RoomServerHandle | null = null;
const cardHeadlessRunner = createCardHeadlessRunner(() => roomServer);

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
  const enableS3Storage = parseEnvBool(process.env.ATLAS_ENABLE_S3, true);
  const enableThirdPartyProxy = parseEnvBool(process.env.ATLAS_ENABLE_PROXY, false);

  const { config: gateConfig, warnings: startupWarnings } = loadAtlasGateConfig(process.env, {
    enableS3: enableS3Storage,
  });
  for (const warnMsg of startupWarnings) {
    console.warn(warnMsg);
  }
  await unifiedRegistry.ready();
  const gate = createAtlasGate(gateConfig, { dataDir: DATA_DIR, memberStore: unifiedRegistry.engine });
  await gate.roomPermissions.hydrateFromStore();
  const {
    noAuth,
    trustProxy,
    authSessionSecret,
    blueprintSaveKey,
    agentApiKey,
    proxyApiKey,
    proxyRateLimitPerMin,
  } = gateConfig;
  const {
    isTrustedProxyRequest,
    getRealClientIp,
    checkRateLimit: checkProxyRateLimit,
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
  } = gate;

  const app = express();
  // Optional built-in reverse proxy (/pi, /fn, /<owner>, /<bucket>) — MUST run BEFORE
  // Canvas CSP, express.json(), and Vite/SPA fallbacks so bodies, SSE, and upstream CSP stay intact.
  const upstreamRoutes = resolveUpstreamProxyRoutes(process.env);
  if (upstreamRoutes.length > 0) {
    app.use(createUpstreamProxyMiddleware(upstreamRoutes));
    console.log(
      `[Atlas] built-in upstream proxy enabled: ${upstreamRoutes.map((r) => `${r.prefix} -> ${r.target.origin}`).join(', ')}`
    );
  }
  const corsAllowedOrigins = new Set(
    String(process.env.ATLAS_CORS_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );

  // Dedicated minimal static key-exchange page (/auth#key=...) for converting Atlas keys to HttpOnly cookies.
  // Served before global CSP & Vite/SPA fallback with per-request nonce CSP, no-store, and no-referrer.
  const readAuthStaticAsset = (filename: string): string | null => {
    const roots = [path.resolve(__dirname, '..'), path.resolve(__dirname, '../..'), process.cwd()];
    for (const root of roots) {
      for (const sub of ['public', 'dist']) {
        const candidate = path.join(root, sub, filename);
        if (fs.existsSync(candidate)) {
          return fs.readFileSync(candidate, 'utf8');
        }
      }
    }
    return null;
  };
  app.get(['/auth', '/auth.html'], (_req, res) => {
    const authNonce = crypto.randomBytes(16).toString('base64');
    const htmlRaw = readAuthStaticAsset('auth.html');
    const jsRaw = readAuthStaticAsset('auth.js');
    if (!htmlRaw || !jsRaw) {
      res.status(404).type('text/plain').send('Auth page assets not found');
      return;
    }
    const safeInlineJs = jsRaw.replace(/<\/script/gi, '<\\/script');
    const renderedHtml = htmlRaw
      .replace('<style>', `<style nonce="${authNonce}">`)
      .replace('<script src="./auth.js"></script>', `<script nonce="${authNonce}">\n${safeInlineJs}\n</script>`);
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'nonce-${authNonce}'; style-src 'nonce-${authNonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none';`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.status(200).send(renderedHtml);
  });
  app.use(attachAtlasRequestIdMiddleware(Boolean(noAuth)));

  app.use((req, res, next) => {
    const origin = String(req.header('origin') || '').trim();
    if (origin && corsAllowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, X-Proxy-Token, X-Proxy-Access-Key, X-Agent-Api-Key, X-Blueprint-Save-Key, X-Room-Path, X-Storage-Admin-Key, X-Storage-Fetch-Key, X-Pdf-Filename, X-File-Name, X-Atlas-Access-Password, X-Atlas-Request-Id'
      );
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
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


  const upstreamBaseUrl = (process.env.ATLAS_PROXY_UPSTREAM || '').trim();
  const rawAllowedHosts =
    process.env.ATLAS_PROXY_ALLOWED_HOSTS === undefined
      ? 'api.github.com'
      : process.env.ATLAS_PROXY_ALLOWED_HOSTS;
  const allowedHosts = parseAllowedHosts(rawAllowedHosts);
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
  const serverFetcher: HttpFetcher = createServerHttpFetcher({
    upstreamBaseUrl,
    allowedHosts,
    proxyApiKey,
    proxyApiKeyHeader,
    proxyApiKeyPrefix,
    defaultTimeoutMs: PROXY_DEFAULT_TIMEOUT_MS,
  });

  const apiDeps: ApiDeps = {
    store: sharedStore,
    proxy: {
      allowedHosts,
      upstreamBaseUrl,
      hasUpstreamSecret: Boolean(proxyApiKey),
      saveKey: gate.resolveApiCoreSaveKey(),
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
    gate.applyNoAuthHeaders(headers);
    gate.applyAuthCookieHeaders(req, headers);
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
    requireUploadAuth: gate.requireStorageUploadAuth,
    requireFetchAuth: gate.requireStorageFetchAuth,
    requireReadAuth: gate.requireStorageReadAuth,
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

  registerAuthRoutes({
    app,
    noAuth,
    authSessionSecret,
    blueprintSaveKey: gateConfig.blueprintSaveKey,
    publicReadOnly: gate.publicReadOnly,
    corsAllowedOrigins,
    trustProxy,
    isTrustedProxyRequest,
    checkProxyRateLimit,
    getRealClientIp,
    verifyTimingSafeKey,
    verifySaveKey: gate.verifySaveKey,
    verifySaveCookie: gate.verifySaveCookie,
    verifyAdminAuth: gate.verifyAdminAuth,
    extractRequestProxyToken: gate.extractRequestProxyToken,
    verifyProxyClientToken: gate.verifyProxyClientToken,
    roomPermissions: gate.roomPermissions,
    resolveRequestIdentity: gate.resolveRequestIdentity,
  });
  registerRoomRoutes({
    app,
    DATA_DIR,
    getRoomServer: () => roomServer,
    requireClientAuth,
    requireRoomReadAuth: gate.requireRoomReadAuth,
    requireRoomWriteAuth: gate.requireRoomWriteAuth,
    applyRoomAuthHeaders: gate.applyRoomAuthHeaders,
    verifyAdminAuth,
    asyncHandler,
    safeDecodeRoomParam,
    toApiRequest,
    resolveRoomApiDeps,
    runSerializedForRoom,
    writeApiResult,
    roomBlueprintRegistry,
    listPersistedRooms,
    getRealClientIp,
  });
  const mailboxStore = createMailboxStore(DATA_DIR);
  const piUpstreamBaseUrl = (process.env.ATLAS_PI_UPSTREAM || '').trim();
  const fnUpstreamBaseUrl = (process.env.ATLAS_FN_UPSTREAM || piUpstreamBaseUrl).trim();
  registerBuiltinCardExecutors({
    mailboxStore,
    allowedHosts,
    upstreamBaseUrl,
    piUpstreamBaseUrl,
    fnUpstreamBaseUrl,
    fnExecKey: (process.env.ATLAS_FN_EXEC_KEY || '').trim() || undefined,
  });
  registerMailboxRoutes({
    app,
    mailboxStore,
    requireReadAuth: gate.requireStorageReadAuth,
    requireWriteAuth: gate.requireStorageUploadAuth,
    requireClearAuth: gate.requireMailboxClearAuth,
  });

  registerCardWorkflowRoutes(app, {
    runner: cardHeadlessRunner,
    requireClientAuth,
    requireSessionOrAgentKey,
    requireRoomReadAuth: gate.requireRoomReadAuth,
    requireRoomWriteAuth: gate.requireRoomWriteAuth,
    safeDecodeRoomParam,
    resolveRequestIdentity: (req) => {
      const id = gate.resolveRequestIdentity(req);
      return { actor: id.memberId || id.name || id.source || 'anonymous', role: id.role || 'member' };
    },
  });

  registerAgentRoutes({
    app, DATA_DIR, listPersistedRooms, getRoomServer: () => roomServer, roomBlueprintRegistry, getRealClientIp,
    asyncHandler, safeDecodeRoomParam, runSerializedForRoom,
    requireAgentAuth, requireRollbackAuth, requireSessionOrAgentKey,
    authorizeAgentOpsWrite: (req, roomPath) => {
      const providedAgentKey = String(req.header('x-agent-api-key') || '').trim();
      if (providedAgentKey && gateConfig.agentApiKey && gate.verifyTimingSafeKey(gateConfig.agentApiKey, providedAgentKey)) {
        return { ok: true, bypassZoneAcl: true, actor: 'agent-key', role: 'admin' };
      }
      if (!gate.verifyProxyClientToken(gate.extractRequestProxyToken(req))) {
        return { ok: false, status: 401, error: '未授权访问：缺少或无效的会话凭证' };
      }
      if (!gate.canAccessRoom(req, roomPath, 'write')) {
        return { ok: false, status: 403, error: `无权向房间 ${roomPath} 下发变更命令` };
      }
      const identity = gate.resolveRequestIdentity(req);
      if (identity.role === 'admin') {
        return { ok: true, bypassZoneAcl: true, actor: identity.memberId || 'admin', role: 'admin' };
      }
      return {
        ok: true,
        bypassZoneAcl: false,
        actor: identity.memberId || 'guest',
        role: identity.role,
      };
    },
    agentOps: {
      applyAgentOperations, getAgentToolSchema, listAgentTemplates, summarizeBlueprintForAgent,
    },
  });
  for (const routePath of [
    '/api/blueprint',
    '/api/blueprint/publish',
    '/api/proxy/status',
    '/api/proxy',
  ]) {
    const authMiddleware: express.RequestHandler =
      routePath === '/api/proxy'
        ? (_req, _res, next) => next()
        : routePath === '/api/blueprint'
          ? gate.requireRoomReadAuth((req) => normalizeRoomPath(String(req.query.room || req.header('x-room-path') || '').trim()))
          : requireClientAuth;
    app.all(routePath, authMiddleware, asyncHandler(async (req, res) => {
      const requestedRoom = String(req.query.room || req.header('x-room-path') || '').trim();
      const targetRoom = normalizeRoomPath(requestedRoom);
      const runPublish = async () => {
        const deps =
          (routePath === '/api/blueprint' || routePath === '/api/blueprint/publish') && requestedRoom
            ? resolveRoomApiDeps(requestedRoom)
            : apiDeps;
        const apiReq = toApiRequest(req);
        // 同 roomRoutes 的蓝图读取：读 revision 之前先把待落盘的 WS 快照刷下去，
        // 避免客户端拿到旧 revision 后被自己触发的 flush 判成 409。
        if (req.method === 'GET' && routePath === '/api/blueprint' && requestedRoom) {
          await roomServer?.flushRoomSnapshot(targetRoom);
        }
        let publishActor: string | undefined;
        if (routePath === '/api/blueprint/publish') {
          const authCheck = gate.applyRoomAuthHeaders(req, targetRoom, apiReq.headers);
          if (!authCheck.ok) {
            res.status(authCheck.status || 403).json({ ok: false, error: authCheck.error || '无权发布到此房间' });
            return;
          }
          publishActor = authCheck.actor;
        }
        const result = await handleApiRequest(deps, apiReq);
        if (!result) {
          res.status(404).json({ ok: false, error: `未实现的接口：${routePath}` });
          return;
        }
        if (routePath === '/api/blueprint/publish' && result.status === 200) {
          const bp = (req.body as { blueprint?: unknown } | undefined)?.blueprint;
          if (bp) {
            await roomBlueprintRegistry.getStore(targetRoom).recordHistory('publish', {
              actor: publishActor || getRealClientIp(req),
              summary: publishActor ? `成员 ${publishActor} 发布蓝图` : '管理员发布蓝图',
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

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, '../dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '365d',
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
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
  roomServer = attachRoomServer(
    httpServer,
    '/ws',
    makeRpcHandler(),
    DATA_DIR,
    verifyProxyClientToken,
    (rp) => roomBlueprintRegistry.getStore(rp),
    gate.authorizeWsUpgrade,
    (roomName) => cardHeadlessRunner.notifyRoomChanged(roomName)
  );

  void cardHeadlessRunner
    .recoverOnStartup(() => listPersistedRooms(DATA_DIR))
    .then(({ roomsScanned, cardsRecovered }) => {
      if (cardsRecovered > 0) {
        console.log(`[Atlas] Card Headless Runner 启动恢复：扫描 ${roomsScanned} 个房间，恢复 ${cardsRecovered} 张中断卡片`);
      }
    })
    .catch((err) => {
      console.warn('[Atlas] Card Headless Runner 启动恢复失败：', err);
    });

  const shutdown = () => {
    cardHeadlessRunner.close();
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
