import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createAtlasGate, loadAtlasGateConfig } from '../server/gate/index.ts';
import { registerCardWorkflowRoutes } from '../server/routes/cardWorkflowRoutes.ts';
import { createCardHeadlessRunner } from '../server/workflow/cardHeadlessRunner.ts';
import { registerBuiltinCardExecutors } from '../server/workflow/builtinExecutors.ts';
import { getControlContract } from '../src/core/runtime/controlContractRegistry.ts';
import { pinnedOutboundRequest } from '../server/net/pinnedOutbound.ts';
import { createSeedBlueprint } from '../src/core/templates/seedBlueprint.ts';

function startTestServer(app: express.Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

test('v148 Gate: cardWorkflowRoutes enforces room-level member ACL, blocks publicReadOnly guests, and rate-limits writes', async () => {
  const { config } = loadAtlasGateConfig(
    {
      ATLAS_SAVE_KEY: 'test-save-key-1234567890',
      ATLAS_AGENT_API_KEY: 'test-agent-key-1234567890',
      ATLAS_SESSION_SECRET: 'test-session-secret-1234567890',
      ATLAS_PUBLIC_READ_ONLY: 'true',
      ATLAS_PROXY_RATE_LIMIT_PER_MIN: '8',
    },
    { enableS3: false }
  );
  const gate = createAtlasGate(config);

  const bp = createSeedBlueprint();
  const firstId = Object.keys(bp.nodes)[0];
  const rooms = new Map<string, Record<string, unknown>>([
    ['team/alpha', { nodes: bp.nodes, edges: bp.edges, annotations: bp.annotations }],
    ['team/secret', { nodes: createSeedBlueprint().nodes, edges: {}, annotations: {} }],
  ]);
  const runner = createCardHeadlessRunner(() => ({
    getRoomSnapshot: async (room) => rooms.get(room) ?? null,
    applySystemNodePatch: (room, node) => {
      const snap = rooms.get(room) as { nodes?: Record<string, unknown> } | undefined;
      if (!snap?.nodes) return false;
      snap.nodes[node.id] = node;
      return true;
    },
  }));

  const app = express();
  app.use(express.json());
  registerCardWorkflowRoutes(app, {
    runner,
    requireClientAuth: gate.requireClientAuth,
    requireSessionOrAgentKey: gate.requireSessionOrAgentKey,
    requireRoomReadAuth: gate.requireRoomReadAuth,
    requireRoomWriteAuth: gate.requireRoomWriteAuth,
    safeDecodeRoomParam: (raw) => decodeURIComponent(raw),
    resolveRequestIdentity: (req) => {
      const id = gate.resolveRequestIdentity(req);
      return { actor: id.memberId || id.name || id.source || 'anonymous', role: id.role || 'member' };
    },
  });

  const { baseUrl, close } = await startTestServer(app);
  try {
    // 1. Public read-only guest can read workflow states
    const guestRead = await fetch(`${baseUrl}/api/rooms/team%2Falpha/cards/workflow`);
    assert.equal(guestRead.status, 200);

    // 2. Public read-only guest is strictly blocked from triggering/canceling (403)
    const guestTrigger = await fetch(
      `${baseUrl}/api/rooms/team%2Falpha/cards/${encodeURIComponent(firstId)}/trigger`,
      { method: 'POST' }
    );
    assert.equal(guestTrigger.status, 403);

    const guestCancel = await fetch(
      `${baseUrl}/api/rooms/team%2Falpha/cards/${encodeURIComponent(firstId)}/cancel`,
      { method: 'POST' }
    );
    assert.equal(guestCancel.status, 403);

    // 3. Valid X-Agent-Api-Key can read and trigger/cancel
    const agentRead = await fetch(`${baseUrl}/api/rooms/team%2Fsecret/cards/workflow`, {
      headers: { 'X-Agent-Api-Key': 'test-agent-key-1234567890' },
    });
    assert.equal(agentRead.status, 200);

    const agentCancel = await fetch(
      `${baseUrl}/api/rooms/team%2Falpha/cards/${encodeURIComponent(firstId)}/cancel`,
      {
        method: 'POST',
        headers: { 'X-Agent-Api-Key': 'test-agent-key-1234567890' },
      }
    );
    assert.equal(agentCancel.status, 200);

    // 4. Rate limit kicks in (429 + Retry-After) after exceeding ATLAS_PROXY_RATE_LIMIT=12
    let saw429 = false;
    for (let i = 0; i < 15; i += 1) {
      const r = await fetch(
        `${baseUrl}/api/rooms/team%2Falpha/cards/${encodeURIComponent(firstId)}/cancel`,
        {
          method: 'POST',
          headers: { 'X-Agent-Api-Key': 'test-agent-key-1234567890' },
        }
      );
      if (r.status === 429) {
        saw429 = true;
        assert.ok(Number(r.headers.get('retry-after')) >= 1);
        break;
      }
    }
    assert.equal(saw429, true, 'expected 429 rate-limit response on repeated write requests');
  } finally {
    await close();
  }
});

test('v148 Gate: executePiAgent rejects non-http protocols, rejects 3xx redirects, and allows loopback operator upstream', async () => {
  // 1. Non-http protocol rejected
  const disposeBadProto = registerBuiltinCardExecutors({
    allowedHosts: [],
    piUpstreamBaseUrl: 'ftp://127.0.0.1:4000',
  });
  try {
    const contract = getControlContract('pi_agent');
    assert.ok(contract?.execute);
    const res = await contract.execute({
      roomName: 'demo',
      nodeId: 'n1',
      title: 'Test',
      block: { type: 'pi_agent', prompt: 'hi' },
      defaultVars: {},
      upstreamOutputs: {},
    });
    assert.equal(res.ok, false);
    assert.match(res.error || '', /http\/https/);
  } finally {
    disposeBadProto();
  }

  // 2. Local loopback server testing both 3xx redirect rejection and 200 JSON dispatch
  let mode: 'redirect' | 'ok' = 'redirect';
  const upstream = http.createServer((_req, res) => {
    if (mode === 'redirect') {
      res.statusCode = 302;
      res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
      res.end();
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ accepted: true, runner: 'local-pi' }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
  const addr = upstream.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const disposeUp = registerBuiltinCardExecutors({
    allowedHosts: [],
    piUpstreamBaseUrl: `http://127.0.0.1:${port}`,
  });

  try {
    const contract = getControlContract('pi_agent');
    assert.ok(contract?.execute);

    // 3xx must be blocked
    const redirRes = await contract.execute({
      roomName: 'demo',
      nodeId: 'n1',
      title: 'Test',
      block: { type: 'pi_agent', prompt: 'hi' },
      defaultVars: {},
      upstreamOutputs: {},
    });
    assert.equal(redirRes.ok, false);
    assert.match(redirRes.error || '', /3xx/);

    // 200 on loopback operator upstream must succeed
    mode = 'ok';
    const okRes = await contract.execute({
      roomName: 'demo',
      nodeId: 'n1',
      title: 'Test',
      block: { type: 'pi_agent', prompt: 'hi' },
      defaultVars: {},
      upstreamOutputs: {},
    });
    assert.equal(okRes.ok, true);
    assert.equal((okRes.output as { dispatched?: boolean })?.dispatched, true);
  } finally {
    disposeUp();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }

  // 3. pinnedOutboundRequest still blocks metadata IP even with allowPrivateNetwork: true,
  //    and still blocks 127.0.0.1 by default (without allowPrivateNetwork)
  const metaRes = await pinnedOutboundRequest(new URL('http://169.254.169.254/latest/meta-data/'), {
    method: 'GET',
    headers: {},
    maxBytes: 1024,
    timeoutMs: 1000,
    allowPrivateNetwork: true,
  });
  assert.equal(metaRes.ok, false);
  assert.equal(metaRes.kind, 'dns_blocked');

  const defaultLoopbackRes = await pinnedOutboundRequest(new URL('http://127.0.0.1:9/'), {
    method: 'GET',
    headers: {},
    maxBytes: 1024,
    timeoutMs: 1000,
  });
  assert.equal(defaultLoopbackRes.ok, false);
  assert.equal(defaultLoopbackRes.kind, 'dns_blocked');
});
