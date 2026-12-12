/**
 * @file tests/roomTransport.test.ts
 * @description Phase 4 RoomTransport 契约测试：HttpRoomTransport 与 LocalRoomTransport 通过同一套测试套件验证。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultRoomTransport,
  createHttpRoomTransport,
  createLocalRoomTransport,
  type RoomTransport,
} from '../src/core/sync/roomTransport';

async function runTransportContractSuite(transport: RoomTransport): Promise<void> {
  const room = 'team-a/roadmap';
  const bp1 = { version: 1, nodes: { n1: { id: 'n1', title: 'Alpha' } }, edges: {} };
  const bp2 = { version: 1, nodes: { n1: { id: 'n1', title: 'Alpha' }, n2: { id: 'n2', title: 'Beta' } }, edges: {} };

  const pub1 = await transport.publishBlueprint(room, bp1, { actor: 'alice', summary: 'first' });
  assert.equal(pub1.ok, true);
  assert.equal(pub1.revision, 1);

  const pub2 = await transport.publishBlueprint(room, bp2, { actor: 'bob', summary: 'second' });
  assert.equal(pub2.ok, true);
  assert.equal(pub2.revision, 2);

  const loaded = await transport.loadBlueprint(room);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.revision, 2);
  assert.deepEqual(loaded.blueprint, bp2);

  const allHistory = await transport.loadHistory(room);
  assert.equal(allHistory.length, 2);
  assert.equal(allHistory[0].version, 2);

  const n2History = await transport.loadHistory(room, { nodeId: 'n2' });
  assert.equal(n2History.length, 1);
  assert.equal(n2History[0].version, 2);

  const rb = await transport.rollback(room, 1, { actor: 'admin' });
  assert.equal(rb.ok, true);
  assert.equal(rb.revision, 3);
  assert.deepEqual(rb.blueprint, bp1);

  const afterRb = await transport.loadBlueprint(room);
  assert.deepEqual(afterRb.blueprint, bp1);

  const missingRb = await transport.rollback(room, 999);
  assert.equal(missingRb.ok, false);
  assert.equal(missingRb.status, 404);
}

test('Phase 4: LocalRoomTransport 完整满足 RoomTransport 契约（无需 monkey-patch fetch）', async () => {
  const transport = createDefaultRoomTransport({ hasBackend: false });
  assert.equal(transport.kind, 'local');
  await runTransportContractSuite(transport);
});

test('Phase 4: HttpRoomTransport 完整满足 RoomTransport 契约并正确路由 REST 接口', async () => {
  // 用 LocalRoomTransport 充当内存服务端处理器，驱动 HttpRoomTransport 的 fetchImpl，验证端到端协议一致
  const backing = createLocalRoomTransport();
  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(urlStr, 'http://localhost');
    const match = /^\/api\/rooms\/(.+?)\/(blueprint\/publish|blueprint|history|rollback)$/.exec(u.pathname);
    if (!match) {
      return new Response(JSON.stringify({ ok: false, error: 'not found' }), { status: 404 });
    }
    const roomPath = decodeURIComponent(match[1]);
    const action = match[2];
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

    if (action === 'blueprint') {
      const r = await backing.loadBlueprint(roomPath);
      return new Response(JSON.stringify({ ok: r.ok, blueprint: r.blueprint, revision: r.revision }), {
        status: r.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (action === 'blueprint/publish') {
      const r = await backing.publishBlueprint(roomPath, body.blueprint, { summary: typeof body.summary === 'string' ? body.summary : undefined });
      return new Response(JSON.stringify({ ok: r.ok, revision: r.revision, error: r.error }), {
        status: r.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (action === 'history') {
      const entries = await backing.loadHistory(roomPath, { nodeId: u.searchParams.get('nodeId') || undefined });
      return new Response(JSON.stringify({ ok: true, entries }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (action === 'rollback') {
      const r = await backing.rollback(roomPath, Number(body.version));
      return new Response(JSON.stringify({ ok: r.ok, revision: r.revision, blueprint: r.blueprint, error: r.error }), {
        status: r.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  }) as typeof fetch;

  const httpTransport = createHttpRoomTransport({ baseUrl: 'http://localhost', fetchImpl: mockFetch });
  assert.equal(httpTransport.kind, 'http');
  await runTransportContractSuite(httpTransport);
});

test('Phase 7: createIndexedDbRoomStorage 适配器在 Node/无 IDB 环境下安全降级并通过契约测试', async () => {
  const { createIndexedDbRoomStorage } = await import('../src/core/sync/roomTransport');
  const storage = createIndexedDbRoomStorage('test-phase7');
  const transport = createLocalRoomTransport({ storage });
  assert.equal(transport.kind, 'local');
  await runTransportContractSuite(transport);
});
