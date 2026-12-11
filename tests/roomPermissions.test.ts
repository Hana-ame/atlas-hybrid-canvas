import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  ATLAS_MEMBER_COOKIE_NAME,
  roomMatchesPatterns,
} from '../server/gate/roomPermissions';
import {
  getClientAuthCapabilities,
  refreshClientAuthCapabilities,
  resetClientAuthCapabilities,
  setClientAuthCapabilities,
} from '../src/core/runtimeConfig';

function extractCookiePairs(setCookieHeaders: string[]): string {
  const map = new Map<string, string>();
  for (const line of setCookieHeaders) {
    const first = line.split(';')[0].trim();
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (!val || /Max-Age=0/i.test(line)) {
      map.delete(name);
    } else {
      map.set(name, val);
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function getCookieValue(setCookieHeaders: string[], name: string): string {
  for (const line of setCookieHeaders) {
    const first = line.split(';')[0].trim();
    if (first.startsWith(`${name}=`)) {
      return first.slice(name.length + 1);
    }
  }
  return '';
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
        headers: { ...(opts.method && opts.method !== 'GET' ? { Origin: `${u.protocol}//${u.host}` } : {}), ...opts.headers },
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

async function waitForServer(baseUrl: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await httpRequest(`${baseUrl}/api/health`);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Server did not become ready at ${baseUrl}`);
}

test('roomMatchesPatterns: supports exact, wildcard, and prefix matching', () => {
  assert.equal(roomMatchesPatterns('team-a/demo', ['*']), true);
  assert.equal(roomMatchesPatterns('team-a/demo', ['team-a/*']), true);
  assert.equal(roomMatchesPatterns('team-a', ['team-a/*']), true);
  assert.equal(roomMatchesPatterns('team-b/demo', ['team-a/*']), false);
  assert.equal(roomMatchesPatterns('team-ab/demo', ['team-a/*']), false);
  assert.equal(roomMatchesPatterns('main', ['main']), true);
  assert.equal(roomMatchesPatterns('other', ['main']), false);
});

test('per-member distinct HttpOnly Cookies, room ACL isolation, revocation & guest readonly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-room-perms-'));
  const port = 18800 + Math.floor(Math.random() * 1000);
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminSaveKey = 'atlas-admin-master-key-2026-secure';
  const aliceKey = 'alice-team-a-secret-key-2026-ok';
  const bobKey = 'bob-team-b-secret-key-2026-ok';

  const initialMembers = [
    { memberId: 'alice', name: 'Alice', key: aliceKey, role: 'member', rooms: ['team-a/*'] },
    { memberId: 'bob', name: 'Bob', key: bobKey, role: 'member', rooms: ['team-b/*'] },
  ];

  const child = spawn(process.execPath, [path.resolve('dist-server/server.mjs')], {
    env: {
      ...process.env,
      ATLAS_HOST: '127.0.0.1',
      ATLAS_PORT: String(port),
      ATLAS_DATA_DIR: tmpDir,
      ATLAS_ENABLE_S3: 'false',
      ATLAS_PUBLIC_READONLY: 'true',
      ATLAS_SAVE_KEY: adminSaveKey,
      ATLAS_AGENT_API_KEY: 'atlas-agent-key-2026-room-perms-ok',
      ATLAS_SESSION_SECRET: 'atlas-session-secret-2026-room-perms',
      ATLAS_ROOM_MEMBERS_JSON: JSON.stringify(initialMembers),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(baseUrl);

    // 1. 游客只读模式：匿名可看蓝图，/api/auth/status 返回 canRunScripts=false, canPublish=false, gitProxyInteractive=true
    const guestStatusRes = await httpRequest(`${baseUrl}/api/auth/status?room=team-a/demo`);
    assert.equal(guestStatusRes.status, 200);
    const guestStatus = JSON.parse(guestStatusRes.text);
    assert.equal(guestStatus.role, 'guest');
    assert.equal(guestStatus.publicReadOnly, true);
    assert.equal(guestStatus.canReadRoom, true);
    assert.equal(guestStatus.canRunScripts, false);
    assert.equal(guestStatus.canPublish, false);
    assert.equal(guestStatus.gitProxyInteractive, true);

    const guestReadRes = await httpRequest(`${baseUrl}/api/rooms/team-a/blueprint`);
    assert.equal(guestReadRes.status, 200);

    const sampleBlueprint = {
      version: 1,
      updatedAt: new Date().toISOString(),
      nodes: { n1: { id: 'n1', title: 'Team A Card', x: 0, y: 0, width: 200, height: 120 } },
      edges: {},
    };
    const guestPublishRes = await httpRequest(`${baseUrl}/api/rooms/team-a/blueprint/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ blueprint: sampleBlueprint }),
    });
    assert.equal(guestPublishRes.status, 401);

    // 2. Alice 与 Bob 分别用各自密钥兑换独立 HttpOnly Cookie，两人的 Cookie 值完全不同，且二次登录也会生成新 jti
    const aliceLogin1 = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: aliceKey }),
    });
    assert.equal(aliceLogin1.status, 200);
    const aliceCookieVal1 = getCookieValue(aliceLogin1.setCookies, ATLAS_MEMBER_COOKIE_NAME);
    assert.ok(aliceCookieVal1.length > 20);
    assert.ok(
      aliceLogin1.setCookies.some((c) => c.startsWith(`${ATLAS_MEMBER_COOKIE_NAME}=`) && /HttpOnly/i.test(c))
    );

    const aliceLogin2 = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: aliceKey }),
    });
    const aliceCookieVal2 = getCookieValue(aliceLogin2.setCookies, ATLAS_MEMBER_COOKIE_NAME);
    assert.notEqual(aliceCookieVal1, aliceCookieVal2, '同一成员二次登录应签发带独立 jti 的不同 Cookie');

    const bobLogin = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: bobKey }),
    });
    assert.equal(bobLogin.status, 200);
    const bobCookieVal = getCookieValue(bobLogin.setCookies, ATLAS_MEMBER_COOKIE_NAME);
    assert.ok(bobCookieVal.length > 20);
    assert.notEqual(aliceCookieVal1, bobCookieVal, '不同成员的 Cookie 必须彼此独立不同');

    const aliceCookieHeader = extractCookiePairs(aliceLogin1.setCookies);
    const bobCookieHeader = extractCookiePairs(bobLogin.setCookies);

    // 3. 房间隔离校验：Alice 在 team-a 可运行脚本/发布，在 team-b 不可运行/不可发布
    const aliceStatusA = JSON.parse(
      (await httpRequest(`${baseUrl}/api/auth/status?room=team-a/demo`, { headers: { Cookie: aliceCookieHeader } })).text
    );
    assert.equal(aliceStatusA.memberId, 'alice');
    assert.equal(aliceStatusA.role, 'member');
    assert.equal(aliceStatusA.canRunScripts, true);
    assert.equal(aliceStatusA.canPublish, true);

    const aliceStatusB = JSON.parse(
      (await httpRequest(`${baseUrl}/api/auth/status?room=team-b/demo`, { headers: { Cookie: aliceCookieHeader } })).text
    );
    assert.equal(aliceStatusB.memberId, 'alice');
    assert.equal(aliceStatusB.canRunScripts, false);
    assert.equal(aliceStatusB.canPublish, false);

    // Alice 发布到 team-a 成功，发布到 team-b 返回 403
    const alicePubA = await httpRequest(`${baseUrl}/api/rooms/team-a/blueprint/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookieHeader },
      body: JSON.stringify({ blueprint: sampleBlueprint }),
    });
    assert.equal(alicePubA.status, 200);

    const alicePubB = await httpRequest(`${baseUrl}/api/rooms/team-b/blueprint/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookieHeader },
      body: JSON.stringify({ blueprint: sampleBlueprint }),
    });
    assert.equal(alicePubB.status, 403);

    // Bob 发布到 team-b 成功，发布到 team-a 返回 403
    const bobPubB = await httpRequest(`${baseUrl}/api/rooms/team-b/blueprint/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: bobCookieHeader },
      body: JSON.stringify({ blueprint: sampleBlueprint }),
    });
    assert.equal(bobPubB.status, 200);

    const bobPubA = await httpRequest(`${baseUrl}/api/rooms/team-a/blueprint/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: bobCookieHeader },
      body: JSON.stringify({ blueprint: sampleBlueprint }),
    });
    assert.equal(bobPubA.status, 403);

    // 4. 普通成员无权调用管理员成员管理接口
    const aliceListMembers = await httpRequest(`${baseUrl}/api/admin/room-members`, {
      headers: { Cookie: aliceCookieHeader },
    });
    assert.equal(aliceListMembers.status, 401);

    // 5. 管理员接口：列出成员不泄露密钥、创建新成员自动生成 key + authPath
    const adminLogin = await httpRequest(`${baseUrl}/api/auth/key-exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: adminSaveKey }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookieHeader = extractCookiePairs(adminLogin.setCookies);

    const listRes = await httpRequest(`${baseUrl}/api/admin/room-members`, {
      headers: { Cookie: adminCookieHeader },
    });
    assert.equal(listRes.status, 200);
    assert.ok(!listRes.text.includes(aliceKey), '成员列表绝不能泄露原始密钥');
    assert.ok(!listRes.text.includes('keyHash'), '成员列表不应暴露 keyHash');

    const createRes = await httpRequest(`${baseUrl}/api/admin/room-members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookieHeader },
      body: JSON.stringify({ memberId: 'carol', name: 'Carol', role: 'member', rooms: ['team-c/*'] }),
    });
    assert.equal(createRes.status, 200);
    const created = JSON.parse(createRes.text);
    assert.equal(created.ok, true);
    assert.ok(typeof created.generatedKey === 'string' && created.generatedKey.length >= 24);
    assert.ok(String(created.authPath).startsWith(`/auth#key=${created.generatedKey}`));

    // 6. 单成员吊销：吊销 Alice 后，Alice 的 Cookie 立即失效，但 Bob 的 Cookie 完全不受影响
    const revokeRes = await httpRequest(`${baseUrl}/api/admin/room-members/alice/revoke`, {
      method: 'POST',
      headers: { Cookie: adminCookieHeader },
    });
    assert.equal(revokeRes.status, 200);

    const aliceStatusAfterRevoke = JSON.parse(
      (await httpRequest(`${baseUrl}/api/auth/status?room=team-a/demo`, { headers: { Cookie: aliceCookieHeader } })).text
    );
    assert.equal(aliceStatusAfterRevoke.role, 'guest');
    assert.equal(aliceStatusAfterRevoke.canRunScripts, false);
    assert.equal(aliceStatusAfterRevoke.canPublish, false);

    const alicePubAfterRevoke = await httpRequest(`${baseUrl}/api/rooms/team-a/blueprint/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookieHeader },
      body: JSON.stringify({ blueprint: sampleBlueprint }),
    });
    assert.equal(alicePubAfterRevoke.status, 401);

    // Bob 依然有效
    const bobStatusAfterAliceRevoke = JSON.parse(
      (await httpRequest(`${baseUrl}/api/auth/status?room=team-b/demo`, { headers: { Cookie: bobCookieHeader } })).text
    );
    assert.equal(bobStatusAfterAliceRevoke.memberId, 'bob');
    assert.equal(bobStatusAfterAliceRevoke.canRunScripts, true);
    assert.equal(bobStatusAfterAliceRevoke.canPublish, true);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('frontend clientAuthCapabilities state helper defaults and guest readonly toggling', async () => {
  resetClientAuthCapabilities();
  assert.equal(getClientAuthCapabilities().canRunScripts, true);
  assert.equal(getClientAuthCapabilities().gitProxyInteractive, true);

  setClientAuthCapabilities({
    role: 'guest',
    canReadRoom: true,
    canRunScripts: false,
    canPublish: false,
    gitProxyInteractive: true,
    probed: true,
  });
  const caps = getClientAuthCapabilities();
  assert.equal(caps.role, 'guest');
  assert.equal(caps.canRunScripts, false);
  assert.equal(caps.gitProxyInteractive, true);

  // Restore default
  resetClientAuthCapabilities();
  assert.equal(getClientAuthCapabilities().canRunScripts, true);
  assert.equal(typeof refreshClientAuthCapabilities, 'function');
});
