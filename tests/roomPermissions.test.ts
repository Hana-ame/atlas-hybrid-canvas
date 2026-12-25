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
} from '../src/core/runtime/runtimeConfig';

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
      ...(Number(process.versions.node.split('.')[0]) < 22 ? { ATLAS_SQLITE_DRIVER_MODULE: path.resolve('tests/helpers/pySqliteDriver.mjs') } : {}),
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

    // 3.1 安全回归：跨房间 clone 必须校验目标房间写权限；匿名用户也不能借 clone 写房间
    const aliceCloneCrossRoom = await httpRequest(`${baseUrl}/api/rooms/team-a/blueprint/clone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: aliceCookieHeader },
      body: JSON.stringify({ targetRoom: 'team-b/stolen-copy' }),
    });
    assert.equal(aliceCloneCrossRoom.status, 403, 'Alice 只读 team-a 但无权写 team-b，跨房间 clone 必须被拒');

    const guestClone = await httpRequest(`${baseUrl}/api/rooms/team-a/blueprint/clone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetRoom: 'team-a/guest-copy' }),
    });
    assert.equal(guestClone.status, 401, '游客/匿名用户不得通过 clone 写入任何房间');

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

    // 3.2 /api/commands 必须校验房间写权限：跨房间 403，本人房间可用
    const bobCommandsTeamA = await httpRequest(`${baseUrl}/api/rooms/team-a/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: bobCookieHeader },
      body: JSON.stringify({ ops: [], dryRun: true }),
    });
    assert.equal(bobCommandsTeamA.status, 403, 'Bob 不得向无写权限的 team-a 下发 commands');
    const bobCommandsTeamB = await httpRequest(`${baseUrl}/api/rooms/team-b/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: bobCookieHeader },
      body: JSON.stringify({ ops: [{ op: 'create_from_template', templateId: 'tpl-js-node' }], dryRun: true }),
    });
    assert.equal(bobCommandsTeamB.status, 200, 'Bob 对自身有写权限的 team-b 可执行 commands 预览');

    // 3.3 清空共享信箱与整房回档均为管理员级操作，普通成员 Cookie 不得越权
    const bobClearMailbox = await httpRequest(`${baseUrl}/api/mailbox?box=default`, {
      method: 'DELETE',
      headers: { Cookie: bobCookieHeader },
    });
    assert.equal(bobClearMailbox.status, 403, '普通成员不得清空共享信箱');

    const bobRollback = await httpRequest(`${baseUrl}/api/rooms/team-b/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: bobCookieHeader },
      body: JSON.stringify({ version: 1 }),
    });
    assert.equal(bobRollback.status, 403, '普通成员不得整房回档');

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

test('Phase 1: WS 升级统一校验房间 ACL 与只读访客写帧拦截', async () => {
  const { default: http } = await import('node:http');
  const { WebSocket } = await import('ws');
  const { createAtlasGate } = await import('../server/gate');
  const { attachRoomServer } = await import('../server/roomServer');
  const { deriveMemberCookieSecret, issueMemberCookieToken, ATLAS_MEMBER_COOKIE_NAME } = await import('../server/gate/roomPermissions');

  const aliceKey = 'alice-ws-secret-key-999999';
  const sessionSecret = 'ws-acl-session-secret-999999';
  const saveKey = 'ws-acl-admin-save-key-999999';
  const membersJson = JSON.stringify([
    { id: 'alice', name: 'Alice', key: aliceKey, role: 'member', rooms: ['team-a', 'team-a/*'] },
    { id: 'viewer1', name: 'Viewer', key: 'viewer-ws-secret-key-999999', role: 'guest', rooms: ['team-a'] },
  ]);

  const gate = createAtlasGate({
    noAuth: false,
    trustProxy: false,
    trustedProxies: [],
    corsAllowedOrigins: new Set(),
    authSessionSecret: sessionSecret,
    blueprintSaveKey: saveKey,
    agentApiKey: '',
    proxyAccessKey: 'proxy-ws-key-999999',
    proxyApiKey: '',
    storageFetchKey: saveKey,
    storageAdminKey: saveKey,
    proxyRateLimitPerMin: 60,
    publicReadOnly: true,
    roomMembersJson: membersJson,
  });

  const server = http.createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });
  const roomServer = attachRoomServer(server, '/ws', undefined, undefined, undefined, undefined, gate.authorizeWsUpgrade);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const memberSecret = deriveMemberCookieSecret(sessionSecret);
    const aliceToken = issueMemberCookieToken(memberSecret, { memberId: 'alice', name: 'Alice', role: 'member', rooms: ['team-a', 'team-a/*'], tokenVersion: 1 });
    const viewerToken = issueMemberCookieToken(memberSecret, { memberId: 'viewer1', name: 'Viewer', role: 'guest', rooms: ['team-a'], tokenVersion: 1 });
    // 1. 匿名游客在 publicReadOnly=true 下可以只读连入 team-a，但发送 upsert_node 会被服务端拦截并返回 error
    const guestWs = new WebSocket(`ws://127.0.0.1:${port}/ws/team-a?cid=guest-ro`);
    await new Promise<void>((resolve, reject) => {
      guestWs.once('open', () => resolve());
      guestWs.once('error', reject);
    });

    const guestErrPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for readOnly error')), 3000);
      guestWs.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.t === 'error') {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });

    guestWs.send(
      JSON.stringify({
        t: 'upsert_node',
        node: { id: 'bad-guest-node', title: 'Should Fail', x: 10, y: 10, width: 100, height: 80, rev: 1, cid: 'guest-ro' },
      })
    );
    const guestErr = await guestErrPromise;
    assert.equal(guestErr.t, 'error');
    assert.match(String(guestErr.error || ''), /只读/);

    // 2. publicReadOnly=true 下，Alice 跨房间连接 team-b 会被降级为只读连接，写帧被拒
    const aliceCrossWs = new WebSocket(`ws://127.0.0.1:${port}/ws/team-b?cid=alice-cross`, {
      headers: { Cookie: `${ATLAS_MEMBER_COOKIE_NAME}=${aliceToken}` },
    });
    await new Promise<void>((resolve, reject) => {
      aliceCrossWs.once('open', () => resolve());
      aliceCrossWs.once('error', reject);
    });
    const aliceCrossErr = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for cross-room error')), 3000);
      aliceCrossWs.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.t === 'error') {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    aliceCrossWs.send(
      JSON.stringify({
        t: 'upsert_node',
        node: { id: 'cross-room-node', title: 'Should Fail', x: 0, y: 0, width: 100, height: 80, rev: 1, cid: 'alice-cross' },
      })
    );
    const crossErr = await aliceCrossErr;
    assert.equal(crossErr.t, 'error');
    assert.match(String(crossErr.error || ''), /只读/);
    aliceCrossWs.terminate();

    // 2b. publicReadOnly=false 时，Alice 跨房间 WS 握手直接返回 403，匿名访客返回 401
    const strictGate = createAtlasGate({
      noAuth: false,
      trustProxy: false,
      trustedProxies: [],
      corsAllowedOrigins: new Set(),
      authSessionSecret: sessionSecret,
      blueprintSaveKey: saveKey,
      agentApiKey: '',
      proxyAccessKey: 'proxy-ws-key-999999',
      proxyApiKey: '',
      storageFetchKey: saveKey,
      storageAdminKey: saveKey,
      proxyRateLimitPerMin: 60,
      publicReadOnly: false,
      roomMembersJson: membersJson,
    });
    const strictCross = strictGate.authorizeWsUpgrade({
      url: '/ws/team-b?cid=alice-cross',
      headers: { cookie: `${ATLAS_MEMBER_COOKIE_NAME}=${aliceToken}` },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as import('node:http').IncomingMessage);
    assert.deepEqual(strictCross, { ok: false, status: 403 });
    const strictGuest = strictGate.authorizeWsUpgrade({
      url: '/ws/team-a?cid=guest1',
      headers: {},
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as import('node:http').IncomingMessage);
    assert.deepEqual(strictGuest, { ok: false, status: 401 });

    // 3. viewer1 连接允许的 team-a 同样处于只读态，写帧被拒
    const viewerWs = new WebSocket(`ws://127.0.0.1:${port}/ws/team-a?cid=viewer-ro`, {
      headers: { Cookie: `${ATLAS_MEMBER_COOKIE_NAME}=${viewerToken}` },
    });
    await new Promise<void>((resolve, reject) => {
      viewerWs.once('open', () => resolve());
      viewerWs.once('error', reject);
    });
    const viewerErrPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for viewer error')), 3000);
      viewerWs.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.t === 'error') {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    viewerWs.send(
      JSON.stringify({
        t: 'upsert_node',
        node: { id: 'bad-viewer-node', title: 'Viewer Fail', x: 0, y: 0, width: 100, height: 80, rev: 1, cid: 'viewer-ro' },
      })
    );
    const viewerErr = await viewerErrPromise;
    assert.equal(viewerErr.t, 'error');
    assert.match(String(viewerErr.error || ''), /只读/);

    // 4. Alice 连接自己有权限的 team-a，可以正常写入并广播给在线的 guestWs
    const broadcastToGuest = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for alice broadcast')), 3000);
      guestWs.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.t === 'upsert_node' && msg.node?.id === 'alice-ok-node') {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    const aliceWs = new WebSocket(`ws://127.0.0.1:${port}/ws/team-a?cid=alice-ok`, {
      headers: { Cookie: `${ATLAS_MEMBER_COOKIE_NAME}=${aliceToken}` },
    });
    await new Promise<void>((resolve, reject) => {
      aliceWs.once('open', () => resolve());
      aliceWs.once('error', reject);
    });
    aliceWs.send(
      JSON.stringify({
        t: 'upsert_node',
        node: { id: 'alice-ok-node', title: 'Alice OK', x: 20, y: 30, width: 120, height: 80, rev: 1, cid: 'alice-ok' },
      })
    );
    const got = await broadcastToGuest;
    assert.equal((got.node as Record<string, unknown>).id, 'alice-ok-node');

    guestWs.terminate();
    viewerWs.terminate();
    aliceWs.terminate();
  } finally {
    await roomServer.close();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
