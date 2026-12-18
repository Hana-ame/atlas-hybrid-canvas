import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  createUpstreamProxyMiddleware,
  matchUpstreamRoute,
  resolveUpstreamProxyRoutes,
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
});
