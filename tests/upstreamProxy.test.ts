import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  createUpstreamProxyMiddleware,
  hasTraversalSegment,
  matchUpstreamRoute,
  resolveUpstreamProxyRoutes,
  resolveUpstreamTimeoutMs,
} from '../server/upstreamProxy';

function listen(server: http.Server): Promise<{ port: number; url: string }> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      resolve({ port: addr.port, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('upstreamProxy', () => {
  it('defaults to zero routes when env vars are unset', () => {
    assert.deepEqual(resolveUpstreamProxyRoutes({}), []);
  });

  it('rejects reserved owner/bucket prefixes and owner==bucket collision', () => {
    assert.throws(
      () => resolveUpstreamProxyRoutes({ ATLAS_GITGW_UPSTREAM: 'http://127.0.0.1:8000', ATLAS_GIT_OWNER: 'api' }),
      /reserved/
    );
    assert.throws(
      () => resolveUpstreamProxyRoutes({
        ATLAS_S3_PROXY_ENABLED: 'true',
        ATLAS_S3_ENDPOINT: 'http://127.0.0.1:9000',
        ATLAS_S3_BUCKET: 'pi',
      }),
      /reserved/
    );
    assert.throws(
      () => resolveUpstreamProxyRoutes({
        ATLAS_GITGW_UPSTREAM: 'http://127.0.0.1:8000',
        ATLAS_GIT_OWNER: 'atlas',
        ATLAS_S3_PROXY_ENABLED: 'true',
        ATLAS_S3_ENDPOINT: 'http://127.0.0.1:9000',
        ATLAS_S3_BUCKET: 'atlas',
      }),
      /collides/
    );
    assert.throws(
      () => resolveUpstreamProxyRoutes({ ATLAS_PI_UPSTREAM: 'ftp://127.0.0.1:4000' }),
      /http:\/\/ and https:\/\//
    );
  });

  it('matches exact prefix boundaries without swallowing sibling paths', () => {
    const routes = resolveUpstreamProxyRoutes({
      ATLAS_PI_UPSTREAM: 'http://127.0.0.1:4000',
      ATLAS_GITGW_UPSTREAM: 'http://127.0.0.1:8000',
      ATLAS_GIT_OWNER: 'Hana-ame',
      ATLAS_S3_PROXY_ENABLED: '1',
      ATLAS_S3_ENDPOINT: 'http://127.0.0.1:9000',
      ATLAS_S3_BUCKET: 'atlas',
    });
    assert.equal(matchUpstreamRoute('/pi', routes)?.name, 'pi');
    assert.equal(matchUpstreamRoute('/pi/health', routes)?.name, 'pi');
    assert.equal(matchUpstreamRoute('/fn/catalog', routes)?.name, 'fn');
    assert.equal(matchUpstreamRoute('/Hana-ame/repos', routes)?.name, 'git-gateway');
    assert.equal(matchUpstreamRoute('/atlas/file.png', routes)?.name, 's3proxy');
    assert.equal(matchUpstreamRoute('/pirate', routes), null);
    assert.equal(matchUpstreamRoute('/api/health', routes), null);
    assert.equal(matchUpstreamRoute('/room/pi', routes), null);
  });

  it('forwards raw bodies, preserves Host & upstream CSP, streams SSE, and returns 502 when down', async () => {
    const upstream = http.createServer((req, res) => {
      if (req.url === '/pi/ui/demo') {
        res.writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Security-Policy': "default-src 'self'; script-src 'nonce-abc'",
        });
        res.end('ok-ui');
        return;
      }
      if (req.url === '/pi/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.flushHeaders();
        res.write('event: pi_event\ndata: {"n":1}\n\n');
        setTimeout(() => {
          res.write('event: done\ndata: {"ok":true}\n\n');
          res.end();
        }, 30);
        return;
      }
      if (req.url === '/fn/upload' && req.method === 'PUT') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            host: req.headers.host,
            contentType: req.headers['content-type'],
            rawBody: Buffer.concat(chunks).toString('utf8'),
          }));
        });
        return;
      }
      res.writeHead(404);
      res.end('nope');
    });
    const upAddr = await listen(upstream);

    const deadServer = http.createServer();
    const deadAddr = await listen(deadServer);
    await close(deadServer);

    const routes = resolveUpstreamProxyRoutes({
      ATLAS_PI_UPSTREAM: upAddr.url,
      ATLAS_GITGW_UPSTREAM: deadAddr.url,
      ATLAS_GIT_OWNER: 'Hana-ame',
    });

    const app = express();
    app.use(createUpstreamProxyMiddleware(routes));
    // Mount global CSP & json parser AFTER proxy to confirm proxy intercepts first
    app.use((_req, res, next) => {
      res.setHeader('Content-Security-Policy', "default-src 'none'");
      next();
    });
    app.use(express.json());
    app.get('/api/local', (_req, res) => res.json({ ok: true, local: true }));

    const gw = http.createServer(app);
    const gwAddr = await listen(gw);

    try {
      // 1. Canvas route untouched
      const localRes = await fetch(`${gwAddr.url}/api/local`);
      assert.equal(localRes.status, 200);
      assert.deepEqual(await localRes.json(), { ok: true, local: true });
      assert.equal(localRes.headers.get('content-security-policy'), "default-src 'none'");

      // 2. Upstream CSP preserved verbatim
      const uiRes = await fetch(`${gwAddr.url}/pi/ui/demo`);
      assert.equal(uiRes.status, 200);
      assert.equal(uiRes.headers.get('content-security-policy'), "default-src 'self'; script-src 'nonce-abc'");
      assert.equal(await uiRes.text(), 'ok-ui');

      // 3. Raw body + original Host preserved
      const putRes = await fetch(`${gwAddr.url}/fn/upload`, {
        method: 'PUT',
        headers: { 'Content-Type': 'text/plain' },
        body: 'raw-payload-123',
      });
      assert.equal(putRes.status, 200);
      const putJson = (await putRes.json()) as { host: string; contentType: string; rawBody: string };
      assert.equal(putJson.host, `127.0.0.1:${gwAddr.port}`);
      assert.equal(putJson.contentType, 'text/plain');
      assert.equal(putJson.rawBody, 'raw-payload-123');

      // 4. SSE streamed cleanly
      const sseRes = await fetch(`${gwAddr.url}/pi/stream`);
      assert.equal(sseRes.status, 200);
      assert.match(String(sseRes.headers.get('cache-control')), /no-cache/);
      assert.equal(sseRes.headers.get('x-accel-buffering'), 'no');
      const sseBody = await sseRes.text();
      assert.match(sseBody, /event: pi_event/);
      assert.match(sseBody, /event: done/);

      // 5. Dead upstream returns 502 JSON
      const badRes = await fetch(`${gwAddr.url}/Hana-ame/health`);
      assert.equal(badRes.status, 502);
      const badJson = (await badRes.json()) as { ok: boolean; error: string };
      assert.equal(badJson.ok, false);
      assert.match(badJson.error, /git-gateway unavailable/);
    } finally {
      await close(gw);
      await close(upstream);
    }
  });

  it('rejects dot-dot / encoded traversal segments while allowing normal encoded names', async () => {
    assert.equal(hasTraversalSegment('/pi/../api/health'), true);
    assert.equal(hasTraversalSegment('/pi/%2e%2e/api/health'), true);
    assert.equal(hasTraversalSegment('/pi/%252e%252e/api/health'), true);
    assert.equal(hasTraversalSegment('/pi/a\\b'), true);
    assert.equal(hasTraversalSegment('/atlas/hello%20world.txt'), false);
    assert.equal(hasTraversalSegment('/atlas/100%25.txt'), false);
    // 原始请求畸形百分号编码必须 fail-closed 拒绝（不能被静默放行到上游）
    assert.equal(hasTraversalSegment('/pi/%E0%A4%A'), true);
    assert.equal(hasTraversalSegment('/pi/%'), true);
    assert.equal(hasTraversalSegment('/pi/health'), false);

    let hits = 0;
    const upstream = http.createServer((req, res) => {
      hits += 1;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(String(req.url));
    });
    const upAddr = await listen(upstream);
    const routes = resolveUpstreamProxyRoutes({
      ATLAS_PI_UPSTREAM: upAddr.url,
      ATLAS_S3_PROXY_ENABLED: 'true',
      ATLAS_S3_ENDPOINT: upAddr.url,
      ATLAS_S3_BUCKET: 'atlas',
    });

    const app = express();
    app.use(createUpstreamProxyMiddleware(routes));
    const gw = http.createServer(app);
    const gwAddr = await listen(gw);

    try {
      // Raw http.request preserves unnormalized `..` / `%2e%2e` segments that fetch() collapses client-side
      for (const p of ['/pi/../api/health', '/pi/%2e%2e/api/health', '/pi/%252e%252e/api/health']) {
        const rawStatus = await new Promise<number>((resolve, reject) => {
          const req = http.request(
            { hostname: '127.0.0.1', port: gwAddr.port, path: p, method: 'GET' },
            (res) => { res.resume(); resolve(res.statusCode || 0); }
          );
          req.on('error', reject);
          req.end();
        });
        assert.equal(rawStatus, 400, `expected 400 for ${p}, got ${rawStatus}`);
      }
      assert.equal(hits, 0);

      const okRes = await fetch(`${gwAddr.url}/atlas/hello%20world.txt`);
      assert.equal(okRes.status, 200);
      assert.equal(await okRes.text(), '/atlas/hello%20world.txt');
      assert.equal(hits, 1);
    } finally {
      await close(gw);
      await close(upstream);
    }
  });

  it('times out stalled non-SSE upstream with 504 while letting SSE streams outlive timeout', async () => {
    assert.equal(resolveUpstreamTimeoutMs({}), 60_000);
    assert.equal(resolveUpstreamTimeoutMs({ ATLAS_UPSTREAM_TIMEOUT_MS: '0' }), 0);
    assert.equal(resolveUpstreamTimeoutMs({ ATLAS_UPSTREAM_TIMEOUT_MS: '2500' }), 2500);
    assert.equal(resolveUpstreamTimeoutMs({ ATLAS_UPSTREAM_TIMEOUT_MS: 'bad' }), 60_000);

    const upstream = http.createServer((req, res) => {
      if (req.url === '/pi/slow') {
        const t = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200);
            res.end('too-late');
          }
        }, 400);
        res.on('close', () => clearTimeout(t));
        return;
      }
      if (req.url === '/pi/long-sse') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.flushHeaders();
        res.write('data: start\n\n');
        setTimeout(() => {
          res.write('data: end\n\n');
          res.end();
        }, 200);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const upAddr = await listen(upstream);
    const routes = resolveUpstreamProxyRoutes({ ATLAS_PI_UPSTREAM: upAddr.url });

    const app = express();
    app.use(createUpstreamProxyMiddleware(routes, { timeoutMs: 80 }));
    const gw = http.createServer(app);
    const gwAddr = await listen(gw);

    try {
      const slowRes = await fetch(`${gwAddr.url}/pi/slow`);
      assert.equal(slowRes.status, 504);
      const slowJson = (await slowRes.json()) as { ok: boolean; error: string };
      assert.equal(slowJson.ok, false);
      assert.match(slowJson.error, /timed out/);

      const sseRes = await fetch(`${gwAddr.url}/pi/long-sse`);
      assert.equal(sseRes.status, 200);
      const sseBody = await sseRes.text();
      assert.match(sseBody, /data: start/);
      assert.match(sseBody, /data: end/);
    } finally {
      await close(gw);
      await close(upstream);
    }
  });
});
