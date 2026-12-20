import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { registerAuthRoutes } from '../server/gate/authRoutes.ts';

/**
 * 审计结论的"锁"（v0.121.0）：
 *
 * AUDIT-LOCK-5：`POST /api/auth/session` 的口令校验必须有 IP 渐进式锁定。
 *   3 次免费尝试 → 第 4 次起 60s / 300s / 900s。失败时必须返回 429 + Retry-After，
 *   且锁定期间即使口令正确也不得签发（否则锁定形同虚设）。
 *   回归signature：有人把 createSessionAuthFailureGuard 删掉、或把 checkLocked 放到
 *   口令比对之后，这条立刻红。
 *
 * AUDIT-LOCK-6：Remote-User / X-Forwarded-User 与 X-Forwarded-Proto 只在对端 socket
 *   IP 命中环回或 ATLAS_TRUSTED_PROXIES 时才可信。回归signature：把 isTrustedPeer
 *   换回裸 trustProxy 布尔值（即 v0.120.0 的写法）时，任何直连客户端都能自封身份。
 */

const ACCESS_PASSWORD = 'correct-horse-battery-staple';
const SECRET = 'test-session-secret-0123456789abcdef';

type Harness = {
  origin: string;
  close: () => Promise<void>;
  post: (body: unknown, headers?: Record<string, string>) => Promise<Response>;
};

async function startAuthServer(opts: {
  remoteIp: string;
  trustedPeer: boolean;
}): Promise<Harness> {
  const app = express();
  app.use(express.json());
  registerAuthRoutes({
    app,
    noAuth: false,
    authSessionSecret: SECRET,
    corsAllowedOrigins: new Set<string>(),
    trustProxy: true,
    // 直接注入"对端是否可信"，绕开 socket：本文件只验门控逻辑本身，
    // CIDR 解析归 trustedProxy.test.ts 管。
    isTrustedProxyRequest: () => opts.trustedPeer,
    checkProxyRateLimit: () => ({ ok: true }),
    getRealClientIp: () => opts.remoteIp,
    verifyTimingSafeKey: (expected: string, provided: string) => expected === provided,
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
    post: (body, headers = {}) =>
      fetch(`${origin}/api/auth/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, ...headers },
        body: JSON.stringify(body),
      }),
  };
}

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  return async () => {
    const saved = new Map<string, string | undefined>();
    for (const [k, v] of Object.entries(vars)) {
      saved.set(k, process.env[k]);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      await fn();
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  };
}

test(
  'AUDIT-LOCK-5: 第 4 次错误口令进入 60s 锁定，锁定期间正确口令也不签发',
  withEnv(
    {
      ATLAS_ACCESS_PASSWORD: ACCESS_PASSWORD,
      ATLAS_ALLOW_ANONYMOUS_SESSION: undefined,
      ATLAS_TRUST_REMOTE_USER_HEADER: undefined,
    },
    async () => {
      const h = await startAuthServer({ remoteIp: '203.0.113.7', trustedPeer: false });
      try {
        // 3 次免费尝试：401，且 remainingAttempts 递减到 0
        for (const expectedRemaining of [2, 1, 0]) {
          const res = await h.post({ password: `wrong-${expectedRemaining}` });
          assert.equal(res.status, 401, '免费尝试阶段必须 401');
          const body = (await res.json()) as { remainingAttempts?: number };
          assert.equal(body.remainingAttempts, expectedRemaining);
        }

        // 第 4 次失败：必须锁 60s，而不是继续 401
        const locked = await h.post({ password: 'wrong-4' });
        assert.equal(locked.status, 429, '第 4 次失败必须 429（渐进锁定）');
        assert.equal(locked.headers.get('retry-after'), '60');

        // 锁定期间即使口令正确也不得签发（否则锁定可被正确口令"穿透"）
        const duringLock = await h.post({ password: ACCESS_PASSWORD });
        assert.equal(duringLock.status, 429, '锁定期间正确口令也必须 429');
        assert.equal(duringLock.headers.get('set-cookie'), null, '锁定期间不得下发会话 Cookie');
      } finally {
        await h.close();
      }
    }
  )
);

test(
  'AUDIT-LOCK-5b: 未触发的 IP 用正确口令正常签发（锁定按 IP 隔离、成功清零）',
  withEnv(
    {
      ATLAS_ACCESS_PASSWORD: ACCESS_PASSWORD,
      ATLAS_ALLOW_ANONYMOUS_SESSION: undefined,
      ATLAS_TRUST_REMOTE_USER_HEADER: undefined,
    },
    async () => {
      const h = await startAuthServer({ remoteIp: '203.0.113.8', trustedPeer: false });
      try {
        const res = await h.post({ password: ACCESS_PASSWORD });
        assert.equal(res.status, 200);
        const body = (await res.json()) as { ok?: boolean; mode?: string };
        assert.equal(body.ok, true);
        assert.equal(body.mode, 'signed');
        assert.match(String(res.headers.get('set-cookie')), /atlas_session=/);
      } finally {
        await h.close();
      }
    }
  )
);

test(
  'AUDIT-LOCK-6: 非可信对端发来的 Remote-User 不被采信；可信对端才采信',
  withEnv(
    {
      ATLAS_ACCESS_PASSWORD: undefined,
      ATLAS_ALLOW_ANONYMOUS_SESSION: undefined,
      ATLAS_TRUST_REMOTE_USER_HEADER: 'true',
    },
    async () => {
      const untrusted = await startAuthServer({ remoteIp: '203.0.113.9', trustedPeer: false });
      try {
        const res = await untrusted.post({}, { 'remote-user': 'attacker' });
        assert.equal(res.status, 403, '非可信对端的 Remote-User 必须被忽略（403 而非签发）');
        assert.equal(res.headers.get('set-cookie'), null);
      } finally {
        await untrusted.close();
      }

      const trusted = await startAuthServer({ remoteIp: '10.9.9.9', trustedPeer: true });
      try {
        const res = await trusted.post({}, { 'remote-user': 'alice' });
        assert.equal(res.status, 200, '可信代理注入的 Remote-User 应可签发');
      } finally {
        await trusted.close();
      }
    }
  )
);

test(
  'AUDIT-LOCK-6b: X-Forwarded-Proto 只在对端可信时才影响 Secure Cookie',
  withEnv(
    {
      ATLAS_ACCESS_PASSWORD: ACCESS_PASSWORD,
      ATLAS_ALLOW_ANONYMOUS_SESSION: undefined,
      ATLAS_TRUST_REMOTE_USER_HEADER: undefined,
    },
    async () => {
      const untrusted = await startAuthServer({ remoteIp: '203.0.113.10', trustedPeer: false });
      try {
        const res = await untrusted.post({ password: ACCESS_PASSWORD }, { 'x-forwarded-proto': 'https' });
        assert.equal(res.status, 200);
        const cookie = String(res.headers.get('set-cookie') || '');
        assert.ok(!/;\s*Secure/i.test(cookie), '非可信对端伪造 x-forwarded-proto 不得加上 Secure');
      } finally {
        await untrusted.close();
      }

      const trusted = await startAuthServer({ remoteIp: '10.9.9.10', trustedPeer: true });
      try {
        const res = await trusted.post({ password: ACCESS_PASSWORD }, { 'x-forwarded-proto': 'https' });
        assert.equal(res.status, 200);
        const cookie = String(res.headers.get('set-cookie') || '');
        assert.match(cookie, /;\s*Secure/i, '可信代理声明 https 时应加 Secure');
      } finally {
        await trusted.close();
      }
    }
  )
);

test('WS upgrade origin policy: allows all hosts in no-auth and wildcard CORS, trusts X-Forwarded-Host only from trusted proxy', async () => {
  const { createAtlasGate, loadAtlasGateConfig } = await import('../server/gate/index.ts');
  const makeReq = (headers: Record<string, string>, remoteAddress = '127.0.0.1') =>
    ({ url: '/ws/atlas-main?cid=c1', headers, socket: { remoteAddress } }) as any;

  // 1) Explicit no-auth mode allows any Origin/Host combination (e.g. Cloud Shell preview)
  const noAuthGate = createAtlasGate(
    loadAtlasGateConfig({ ATLAS_NO_AUTH: 'true' }, { enableS3: false }).config
  );
  const noAuthDecision = noAuthGate.authorizeWsUpgrade(
    makeReq({
      origin: 'https://8787-cs-example.cloudshell.dev',
      host: '127.0.0.1:8787',
    })
  );
  assert.equal(noAuthDecision.ok, true);

  // 2) Auth mode with wildcard ATLAS_CORS_ALLOWED_ORIGINS=* allows arbitrary Origin
  const wildcardGate = createAtlasGate(
    loadAtlasGateConfig(
      {
        ATLAS_SAVE_KEY: 'test-save-key-at-least-16',
        ATLAS_AGENT_API_KEY: 'test-agent-key-at-least-16',
        ATLAS_ALLOW_ANONYMOUS_SESSION: 'true',
        ATLAS_SESSION_SECRET: 'ws-wildcard-secret',
        ATLAS_CORS_ALLOWED_ORIGINS: '*',
      },
      { enableS3: false }
    ).config
  );
  const wildcardDecision = wildcardGate.authorizeWsUpgrade(
    makeReq({
      origin: 'https://any-host.example.com',
      host: '127.0.0.1:8787',
    })
  );
  assert.equal(wildcardDecision.ok, true);

  // 3) Auth mode with trusted proxy allows matching X-Forwarded-Host, rejects untrusted peer spoof
  const proxyGate = createAtlasGate(
    loadAtlasGateConfig(
      {
        ATLAS_SAVE_KEY: 'test-save-key-at-least-16',
        ATLAS_AGENT_API_KEY: 'test-agent-key-at-least-16',
        ATLAS_ALLOW_ANONYMOUS_SESSION: 'true',
        ATLAS_SESSION_SECRET: 'ws-proxy-secret',
        ATLAS_TRUST_PROXY: 'true',
        ATLAS_TRUSTED_PROXIES: '127.0.0.1/32',
      },
      { enableS3: false }
    ).config
  );
  assert.equal(
    proxyGate.authorizeWsUpgrade(
      makeReq(
        {
          origin: 'https://8787-cs-example.cloudshell.dev',
          host: '127.0.0.1:8787',
          'x-forwarded-host': '8787-cs-example.cloudshell.dev',
        },
        '127.0.0.1'
      )
    ).ok,
    true
  );
  assert.deepEqual(
    proxyGate.authorizeWsUpgrade(
      makeReq(
        {
          origin: 'https://8787-cs-example.cloudshell.dev',
          host: '127.0.0.1:8787',
          'x-forwarded-host': '8787-cs-example.cloudshell.dev',
        },
        '203.0.113.5'
      )
    ),
    { ok: false, status: 403 }
  );
});
