import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import {
  ATLAS_SAVE_COOKIE_NAME,
  ATLAS_SESSION_COOKIE_NAME,
  deriveSaveCookieSecret,
} from '../server/gate/authSession';
import { createAtlasGate, loadAtlasGateConfig } from '../server/gate';
import { registerAuthRoutes } from '../server/gate/authRoutes';

function extractCookiePairs(setCookieHeaders: string[]): string {
  return setCookieHeaders
    .map((line) => line.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

function httpRequest(
  urlStr: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; headers: http.IncomingHttpHeaders; setCookies: string[]; text: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: opts.method || 'GET',
        headers: opts.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const rawSetCookie = res.headers['set-cookie'];
          const setCookies = Array.isArray(rawSetCookie)
            ? rawSetCookie
            : rawSetCookie
              ? [rawSetCookie]
              : [];
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            setCookies,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

test('HttpOnly key-exchange: issues signed cookies, never leaks raw key, supports status/logout & lockout', async () => {
  const saveKey = 'atlas-super-secret-save-key-2026';
  const sessionSecret = 'atlas-session-hmac-secret-2026-ok';
  const { config } = loadAtlasGateConfig(
    {
      ATLAS_SAVE_KEY: saveKey,
      ATLAS_AGENT_API_KEY: 'atlas-agent-secret-key-2026-ok',
      ATLAS_SESSION_SECRET: sessionSecret,
    },
    { enableS3: false }
  );
  const gate = createAtlasGate(config);

  const app = express();
  app.use(express.json());
  registerAuthRoutes({
    app,
    noAuth: config.noAuth,
    authSessionSecret: config.authSessionSecret,
    blueprintSaveKey: config.blueprintSaveKey,
    corsAllowedOrigins: config.corsAllowedOrigins,
    trustProxy: config.trustProxy,
    isTrustedProxyRequest: gate.isTrustedProxyRequest,
    checkProxyRateLimit: gate.checkRateLimit,
    getRealClientIp: gate.getRealClientIp,
    verifyTimingSafeKey: gate.verifyTimingSafeKey,
    verifySaveKey: gate.verifySaveKey,
    verifySaveCookie: gate.verifySaveCookie,
    extractRequestProxyToken: gate.extractRequestProxyToken,
    verifyProxyClientToken: gate.verifyProxyClientToken,
  });

  // 模拟受 gate 保护的管理/保存/回档路由
  app.post('/api/test/publish', (req, res) => {
    const headers: Record<string, string> = {};
    gate.applyAuthCookieHeaders(req, headers);
    const ok = gate.verifySaveKey(headers['x-blueprint-save-key'] || '');
    res.status(ok ? 200 : 401).json({ ok });
  });
  app.post('/api/test/rollback', gate.requireRollbackAuth, (_req, res) => {
    res.json({ ok: true });
  });
  app.get('/api/test/admin', (req, res) => {
    res.status(gate.verifyAdminAuth(req) ? 200 : 401).json({ ok: gate.verifyAdminAuth(req) });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const origin = baseUrl;

  try {
    // 1. 缺少 Origin 时拒绝兑换
    const noOriginRes = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: saveKey }),
    });
    assert.equal(noOriginRes.status, 403);

    // 2. 初始状态未携带 Cookie
    const statusBefore = await httpRequest(`${baseUrl}/api/auth/status`);
    assert.equal(statusBefore.status, 200);
    const statusBeforeJson = JSON.parse(statusBefore.text) as { hasSaveCookie: boolean; hasSessionCookie: boolean };
    assert.equal(statusBeforeJson.hasSaveCookie, false);
    assert.equal(statusBeforeJson.hasSessionCookie, false);

    // 3. 正确密钥兑换 -> 签发 HttpOnly + SameSite=Strict Cookie，且不回显明文密钥
    const okRes = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ key: saveKey }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers['cache-control'], 'no-store');
    assert.equal(okRes.text.includes(saveKey), false, '响应 JSON 绝不能回显明文密钥');
    const okJson = JSON.parse(okRes.text) as { ok: boolean; hasSaveCookie: boolean; hasSessionCookie: boolean };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.hasSaveCookie, true);
    assert.equal(okJson.hasSessionCookie, true);

    assert.equal(okRes.setCookies.length, 2);
    const saveCookieLine = okRes.setCookies.find((c) => c.startsWith(`${ATLAS_SAVE_COOKIE_NAME}=`));
    const sessionCookieLine = okRes.setCookies.find((c) => c.startsWith(`${ATLAS_SESSION_COOKIE_NAME}=`));
    assert.ok(saveCookieLine, '必须签发 atlas_save_session Cookie');
    assert.ok(sessionCookieLine, '启用 ATLAS_SESSION_SECRET 时应同时签发 atlas_session Cookie');
    assert.match(saveCookieLine, /HttpOnly/i);
    assert.match(saveCookieLine, /SameSite=Strict/i);
    assert.match(saveCookieLine, /Path=\//i);
    assert.equal(saveCookieLine.includes(saveKey), false, 'Cookie 值必须为签名令牌而非明文密钥');

    const cookieHeader = extractCookiePairs(okRes.setCookies);

    // 4. 携带 HttpOnly Cookie 查询状态、发布蓝图、回档与管理校验均应通过
    const statusAfter = await httpRequest(`${baseUrl}/api/auth/status`, {
      headers: { Cookie: cookieHeader },
    });
    const statusAfterJson = JSON.parse(statusAfter.text) as { hasSaveCookie: boolean; hasSessionCookie: boolean };
    assert.equal(statusAfterJson.hasSaveCookie, true);
    assert.equal(statusAfterJson.hasSessionCookie, true);

    const publishRes = await httpRequest(`${baseUrl}/api/test/publish`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(publishRes.status, 200);

    const rollbackRes = await httpRequest(`${baseUrl}/api/test/rollback`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(rollbackRes.status, 200);

    const adminRes = await httpRequest(`${baseUrl}/api/test/admin`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(adminRes.status, 200);

    // 5. 篡改 Cookie 应立即失效
    const badPublishRes = await httpRequest(`${baseUrl}/api/test/publish`, {
      method: 'POST',
      headers: { Cookie: `${ATLAS_SAVE_COOKIE_NAME}=tampered.token` },
    });
    assert.equal(badPublishRes.status, 401);

    // 6. 登出清空两个 HttpOnly Cookie
    const logoutRes = await httpRequest(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Origin: origin },
    });
    assert.equal(logoutRes.status, 200);
    assert.ok(logoutRes.setCookies.some((c) => c.startsWith(`${ATLAS_SAVE_COOKIE_NAME}=`) && /Max-Age=0/i.test(c)));
    assert.ok(logoutRes.setCookies.some((c) => c.startsWith(`${ATLAS_SESSION_COOKIE_NAME}=`) && /Max-Age=0/i.test(c)));

    // 7. 连续错误密钥触发渐进锁定 (3次401后第4次429)
    for (let i = 0; i < 3; i += 1) {
      const badRes = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify({ key: 'wrong-key-attempt' }),
      });
      assert.equal(badRes.status, 401);
    }
    const lockedRes = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ key: 'wrong-key-attempt' }),
    });
    assert.equal(lockedRes.status, 429);
    assert.ok(Number(lockedRes.headers['retry-after']) >= 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('deriveSaveCookieSecret is deterministic and domain-separated from raw key', () => {
  const key = 'atlas-save-key-example-123456';
  const derived = deriveSaveCookieSecret(key);
  assert.equal(derived.length, 64);
  assert.notEqual(derived, key);
  assert.equal(deriveSaveCookieSecret(key), derived);
  assert.equal(deriveSaveCookieSecret(''), '');
});

test('GET /auth serves minimal static page with per-request nonce CSP, no-store, no-referrer, and end-to-end cookie publish', async () => {
  const authJsPath = path.resolve(process.cwd(), 'public/auth.js');
  const authJs = fs.readFileSync(authJsPath, 'utf8');
  assert.ok(authJs.includes('history.replaceState'), 'auth.js 必须立即抹除地址栏中的 #key');
  assert.ok(authJs.includes('/api/auth/key-exchange'), 'auth.js 必须调用 /api/auth/key-exchange');

  const port = 18790 + Math.floor(Math.random() * 500);
  const saveKey = 'atlas-integration-save-key-2026';
  const child = spawn(process.execPath, ['dist-server/server.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...(Number(process.versions.node.split('.')[0]) < 22 ? { ATLAS_SQLITE_DRIVER_MODULE: path.resolve('tests/helpers/pySqliteDriver.mjs') } : {}),
      NODE_ENV: 'production',
      ATLAS_HOST: '127.0.0.1',
      ATLAS_PORT: String(port),
      ATLAS_SAVE_KEY: saveKey,
      ATLAS_AGENT_API_KEY: 'atlas-integration-agent-key-2026',
      ATLAS_SESSION_SECRET: 'atlas-integration-session-sec-2026',
      ATLAS_ENABLE_S3: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 40; i += 1) {
      try {
        const health = await httpRequest(`${baseUrl}/api/health`);
        if (health.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // wait for server bind
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(ready, true, '后端测试实例应在超时前启动');

    const res = await httpRequest(`${baseUrl}/auth`);
    assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    const csp = String(res.headers['content-security-policy'] || '');
    const nonceMatch = csp.match(/script-src 'nonce-([^']+)'/);
    assert.ok(nonceMatch && nonceMatch[1], 'CSP 必须包含 per-request script nonce');
    assert.ok(csp.includes("frame-ancestors 'none'"));

    assert.ok(res.text.includes(`<script nonce="${nonceMatch[1]}">`), '内联脚本必须带对应 CSP nonce');
    assert.ok(res.text.includes(`<style nonce="${nonceMatch[1]}">`), '内联样式必须带对应 CSP nonce');
    assert.ok(res.text.includes('history.replaceState'));

    // 端到端验证：先用 /api/auth/key-exchange 兑换 HttpOnly Cookie，再免 Header 读取 /api/blueprint
    const ex = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ key: saveKey }),
    });
    assert.equal(ex.status, 200);
    const cookieHeader = extractCookiePairs(ex.setCookies);

    const bpRes = await httpRequest(`${baseUrl}/api/blueprint`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(bpRes.status, 200);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 100));
  }
});
