import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { handleMcpJsonRpcRequest, MCP_SERVER_INSTRUCTIONS } from '../server/mcpServer.ts';
import { registerAgentRoutes } from '../server/routes/agentRoutes.ts';
import { registerRoomRoutes } from '../server/routes/roomRoutes.ts';
import { applyAgentOperations, getAgentToolSchema, listAgentTemplates, summarizeBlueprintForAgent } from '../src/core/runtime/agentOps.ts';

test('MCP server handles initialize, tools/list, and tools/call (list_rooms, list_templates, inspect_room, apply_ops, get_history, rollback_room)', async () => {
  const calls: Array<{ url: string; method: string; key: string | null }> = [];
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method || 'GET', key: headers.get('X-Agent-Api-Key') });
    if (url.endsWith('/api/agent/rooms')) {
      return new Response(JSON.stringify({ ok: true, active: { rooms: 1, members: 2 }, activeRooms: ['team/mcp'], persisted: ['atlas-main', 'team/mcp'] }), { status: 200 });
    }
    if (url.endsWith('/agent/state')) {
      return new Response(JSON.stringify({ ok: true, room: 'team/mcp', revision: 3, summary: { nodeCount: 1 } }), { status: 200 });
    }
    if (url.endsWith('/ops')) {
      return new Response(JSON.stringify({ ok: true, revision: 4, results: [{ index: 0, op: 'create_widget', id: 'w-mcp' }] }), { status: 200 });
    }
    if (url.includes('/agent/history')) {
      return new Response(JSON.stringify({ ok: true, room: 'team/mcp', entries: [{ version: 2, ts: 1700000000000, action: 'agent', actor: 'mcp-agent', summary: 'test' }] }), { status: 200 });
    }
    if (url.endsWith('/rollback')) {
      return new Response(JSON.stringify({ ok: true, revision: 5 }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  }) as typeof fetch;

  const cfg = {
    baseUrl: 'http://127.0.0.1:8787',
    apiKey: 'mcp-secret-key',
    defaultRoom: 'team/mcp',
    fetcher: fakeFetch,
  };

  const initResp = await handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }, cfg);
  const initRes = initResp?.result as any;
  assert.equal(initRes.serverInfo.name, 'atlas-hybrid-canvas-mcp');
  assert.equal(initRes.serverInfo.version, '0.144.0');
  assert.equal(typeof initRes.instructions, 'string');
  assert.ok(initRes.instructions.includes('37'));

  const notifResp = await handleMcpJsonRpcRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, cfg);
  assert.equal(notifResp, null);

  const listResp = await handleMcpJsonRpcRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, cfg);
  const tools = (listResp?.result as any).tools as Array<{ name: string; description: string }>;
  assert.deepEqual(
    tools.map((t) => t.name),
    [
      'atlas_list_rooms',
      'atlas_list_templates',
      'atlas_inspect_room',
      'atlas_apply_ops',
      'atlas_get_history',
      'atlas_rollback_room',
    ]
  );

  const roomsResp = await handleMcpJsonRpcRequest(
    { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'atlas_list_rooms', arguments: {} } },
    cfg
  );
  const roomsParsed = JSON.parse((roomsResp?.result as any).content[0].text);
  assert.equal(roomsParsed.ok, true);
  assert.deepEqual(roomsParsed.persisted, ['atlas-main', 'team/mcp']);

  const tplResp = await handleMcpJsonRpcRequest(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'atlas_list_templates', arguments: {} } },
    cfg
  );
  const tplParsed = JSON.parse((tplResp?.result as any).content[0].text);
  assert.equal(tplParsed.ok, true);
  assert.equal(tplParsed.templates.length, 37);

  const inspectResp = await handleMcpJsonRpcRequest(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'atlas_inspect_room', arguments: { room: 'team/mcp' } } },
    cfg
  );
  assert.equal((inspectResp?.result as any).isError, false);
  assert.equal(JSON.parse((inspectResp?.result as any).content[0].text).revision, 3);

  const opsResp = await handleMcpJsonRpcRequest(
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'atlas_apply_ops', arguments: { expectedRevision: 3, ops: [{ op: 'create_widget', title: 'From MCP' }] } },
    },
    cfg
  );
  assert.equal(JSON.parse((opsResp?.result as any).content[0].text).revision, 4);

  const histResp = await handleMcpJsonRpcRequest(
    { jsonrpc: '2.0', id: 51, method: 'tools/call', params: { name: 'atlas_get_history', arguments: { room: 'team/mcp', nodeId: 'w-mcp' } } },
    cfg
  );
  const histParsed = JSON.parse((histResp?.result as any).content[0].text);
  assert.equal(histParsed.ok, true);
  assert.equal(histParsed.entries[0].version, 2);
  assert.ok(calls.some((c) => c.url.endsWith('/api/agent/history?room=team%2Fmcp&nodeId=w-mcp')));

  const rbResp = await handleMcpJsonRpcRequest(
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'atlas_rollback_room', arguments: { version: 1 } } },
    cfg
  );
  assert.equal(JSON.parse((rbResp?.result as any).content[0].text).revision, 5);
  assert.ok(calls.every((c) => c.key === 'mcp-secret-key'));
});

test('agentOps schema and runtime support extended widget, annotation shape, and edge fields', () => {
  const schema = getAgentToolSchema();
  const opProps = (schema[1].parameters.properties.ops.items.properties) as Record<string, unknown>;
  for (const key of [
    'sourceHandle', 'targetHandle', 'label', 'name', 'dashed', 'singleEdgePerPort',
    'inputPorts', 'outputPorts', 'category', 'locked', 'dataLocked', 'shape', 'blocks',
  ]) {
    assert.ok(key in opProps, `schema missing ${key}`);
  }

  const res = applyAgentOperations(null, [
    {
      op: 'create_widget',
      id: 'w-a',
      title: 'A',
      category: 'Flow',
      locked: true,
      dataLocked: true,
      singleEdgePerPort: false,
      outputPorts: [{ id: 'out-1', label: 'Out' }],
    },
    {
      op: 'create_widget',
      id: 'w-b',
      title: 'B',
      inputPorts: [{ id: 'in-1', label: 'In' }],
    },
    {
      op: 'create_annotation',
      id: 'ann-c',
      kind: 'text',
      text: 'Circle Zone',
      shape: 'circle',
    },
    {
      op: 'connect_edge',
      id: 'e-ab',
      source: 'w-a',
      target: 'w-b',
      sourceHandle: 'out-1',
      targetHandle: 'in-1',
      name: 'payload',
      label: 'A->B',
      dashed: true,
    },
  ]);

  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.blueprint.nodes['w-a'].dataLocked, true);
    assert.equal(res.blueprint.nodes['w-a'].singleEdgePerPort, false);
    assert.equal(res.blueprint.annotations['ann-c'].shape, 'circle');
    assert.equal(res.blueprint.edges['e-ab'].name, 'payload');
    assert.equal(res.blueprint.edges['e-ab'].dashed, true);
  }
});

test('Express /api/agent/history avoids collision with room team/agent and /api/agent/rooms returns activeRooms', async () => {
  assert.ok(MCP_SERVER_INSTRUCTIONS.includes('textarea'));

  const app = express();
  app.use(express.json());
  const requestedHistoryRooms: Array<{ source: string; room: string; nodeId?: string }> = [];
  const fakeRegistry = {
    getStore: (room: string) => ({
      listHistory: async (opts?: { nodeId?: string }) => {
        requestedHistoryRooms.push({ source: 'store', room, nodeId: opts?.nodeId });
        return [{ version: 7, ts: 1700000000000, action: 'agent', actor: 'test', summary: `hist:${room}` }];
      },
      readBlueprint: async () => null,
      readRevision: async () => 1,
      recordHistory: async () => null,
      writeBlueprint: async () => {},
    }),
  } as any;
  const fakeRoomServer = {
    stats: () => ({ rooms: 2, members: 3 }),
    listActiveRooms: () => ['atlas-main', 'team/agent'],
    close: async () => {},
    syncPublishedBlueprint: () => {},
    flushRoomSnapshot: async () => null,
  };
  const asyncHandler = (fn: express.RequestHandler): express.RequestHandler => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
  const requireAgentAuth: express.RequestHandler = (req, res, next) => {
    if (req.header('x-agent-api-key') !== 'secret-agent') {
      res.status(401).json({ ok: false, error: 'unauthorized' });
      return;
    }
    next();
  };
  const allowAll: express.RequestHandler = (_req, _res, next) => next();

  registerRoomRoutes({
    app,
    DATA_DIR: '/tmp/unused',
    getRoomServer: () => fakeRoomServer,
    requireClientAuth: allowAll,
    verifyAdminAuth: () => true,
    asyncHandler,
    safeDecodeRoomParam: (raw) => raw.replace(/^\/+|\/+$/g, ''),
    toApiRequest: () => ({} as any),
    resolveRoomApiDeps: () => ({} as any),
    runSerializedForRoom: async (_room, fn) => fn(),
    writeApiResult: () => {},
    roomBlueprintRegistry: fakeRegistry,
    listPersistedRooms: async () => ['atlas-main', 'team/agent'],
    getRealClientIp: () => '127.0.0.1',
  });
  registerAgentRoutes({
    app,
    DATA_DIR: '/tmp/unused',
    listPersistedRooms: async () => ['atlas-main', 'team/agent'],
    getRoomServer: () => fakeRoomServer,
    roomBlueprintRegistry: fakeRegistry,
    getRealClientIp: () => '127.0.0.1',
    asyncHandler,
    safeDecodeRoomParam: (raw) => raw.replace(/^\/+|\/+$/g, ''),
    runSerializedForRoom: async (_room, fn) => fn(),
    requireAgentAuth,
    requireRollbackAuth: requireAgentAuth,
    requireSessionOrAgentKey: requireAgentAuth,
    agentOps: { applyAgentOperations, getAgentToolSchema, listAgentTemplates, summarizeBlueprintForAgent },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // /api/agent/history requires agent auth and works unambiguously for team/agent and normal rooms
    const unauth = await fetch(`${baseUrl}/api/agent/history?room=team%2Fagent&nodeId=w-1`);
    assert.equal(unauth.status, 401);

    const agentHist = await fetch(`${baseUrl}/api/agent/history?room=team%2Fagent&nodeId=w-1`, {
      headers: { 'X-Agent-Api-Key': 'secret-agent' },
    });
    assert.equal(agentHist.status, 200);
    const agentHistJson = await agentHist.json() as any;
    assert.equal(agentHistJson.room, 'team/agent');
    assert.equal(agentHistJson.entries[0].summary, 'hist:team/agent');
    assert.equal(requestedHistoryRooms[0].nodeId, 'w-1');

    // Room named literally "team/agent" still resolves cleanly through roomRoutes
    const roomHist = await fetch(`${baseUrl}/api/rooms/team/agent/history`);
    assert.equal(roomHist.status, 200);
    const roomHistJson = await roomHist.json() as any;
    assert.equal(roomHistJson.room, 'team/agent');

    const agentRooms = await fetch(`${baseUrl}/api/agent/rooms`, {
      headers: { 'X-Agent-Api-Key': 'secret-agent' },
    });
    assert.equal(agentRooms.status, 200);
    const agentRoomsJson = await agentRooms.json() as any;
    assert.deepEqual(agentRoomsJson.active, { rooms: 2, members: 3 });
    assert.deepEqual(agentRoomsJson.activeRooms, ['atlas-main', 'team/agent']);
    assert.deepEqual(agentRoomsJson.persisted, ['atlas-main', 'team/agent']);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
