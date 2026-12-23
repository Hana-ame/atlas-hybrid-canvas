import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {
  parseFnTarget,
  deployFnToPiRunner,
  invokePiRunnerFn,
  executeRoomNodeViaPiRunnerFn,
} from '../server/workflow/backendScriptExecutor';
import { registerBuiltinCardExecutors } from '../server/workflow/builtinExecutors';
import { getControlContract } from '../src/core/runtime/controlContractRegistry';
import {
  compileDeclarativeCardSpec,
  listDeclarativeCardPresets,
} from '../src/core/runtime/declarativeCardSchema';
import { applyAgentOperations } from '../src/core/runtime/agentOps';
import { createUnifiedRoomBlueprintRegistry } from '../server/storage/unifiedStore';
import { openSqliteDatabase } from './helpers/pySqliteDriver.mjs';
import type { BaseBlueprint } from '../src/core/types';

function makeBaseBlueprint(): BaseBlueprint {
  return {
    version: 1,
    nodes: {
      'n-calc': {
        id: 'n-calc',
        x: 100,
        y: 100,
        width: 280,
        height: 180,
        title: '计算卡',
        body: 'initial body',
        color: '#2563EB',
        defaultVars: { count: 2, fnPath: 'canvas/calc' },
        rev: 1,
        cid: 'test',
      },
      'n-locked-zone': {
        id: 'n-locked-zone',
        x: 500,
        y: 500,
        width: 260,
        height: 160,
        title: '受限区脚本卡',
        body: '',
        color: '#DC2626',
        parentZoneId: 'zone-norun',
        defaultVars: { count: 1, fnPath: 'canvas/calc' },
        rev: 1,
        cid: 'test',
      },
      'n-pinned': {
        id: 'n-pinned',
        x: 200,
        y: 400,
        width: 260,
        height: 160,
        title: '冻结输出卡',
        body: '',
        color: '#7C3AED',
        pinnedOutputs: { result: 99 },
        defaultVars: { result: 99, fnPath: 'canvas/calc' },
        rev: 1,
        cid: 'test',
      },
      'n-other': {
        id: 'n-other',
        x: 800,
        y: 100,
        width: 240,
        height: 140,
        title: '同房其他卡片',
        body: 'untouched',
        color: '#059669',
        defaultVars: { keep: 'v2-value' },
        rev: 2,
        cid: 'test',
      },
    },
    annotations: {
      'zone-norun': {
        id: 'zone-norun',
        kind: 'text',
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        text: '禁止运行区',
        color: '#EF4444',
        acl: { default: { read: true, write: true, run: false } },
        rev: 1,
        cid: 'admin',
      },
    },
    edges: {},
  };
}

test('v160: parseFnTarget validates native pi-runner /fn/:folder/:name paths', () => {
  assert.deepEqual(parseFnTarget('canvas/calc'), { folder: 'canvas', name: 'calc' });
  assert.deepEqual(parseFnTarget('/fn/demo/sum.js'), { folder: 'demo', name: 'sum' });
  assert.equal(parseFnTarget('../etc/passwd'), null);
  assert.equal(parseFnTarget('single'), null);
});

test('v160: deployFnToPiRunner & invokePiRunnerFn call native PUT /fn/:folder/:name.js and POST /fn/:folder/:name', async () => {
  const requests: Array<{ method: string; url: string; auth: string; body: string }> = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method || '',
        url: req.url || '',
        auth: String(req.headers.authorization || ''),
        body,
      });
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'PUT' && req.url === '/fn/canvas/calc.js') {
        res.statusCode = 201;
        res.end(JSON.stringify({ success: true, function: 'canvas/calc', endpoint: '/fn/canvas/calc' }));
        return;
      }
      if (req.method === 'POST' && req.url === '/fn/canvas/calc') {
        const parsed = JSON.parse(body) as { vars?: { count?: number } };
        const result = Number(parsed.vars?.count || 0) * 10;
        res.end(
          JSON.stringify({
            updatedVars: { result, __proto__: { hacked: true } },
            ok: true,
          })
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'Not found' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const deployed = await deployFnToPiRunner(
      { upstreamBaseUrl: baseUrl, adminKey: 'adm-secret' },
      { folder: 'canvas', name: 'calc' },
      'export default async (req) => ({ updatedVars: { result: 20 } });'
    );
    assert.equal(deployed.ok, true);
    assert.equal(deployed.status, 201);
    assert.equal(deployed.endpoint, '/fn/canvas/calc');

    const invoked = await invokePiRunnerFn(
      { upstreamBaseUrl: baseUrl, execKey: 'exec-secret' },
      { folder: 'canvas', name: 'calc' },
      { vars: { count: 3 } }
    );
    assert.equal(invoked.ok, true);
    assert.equal(invoked.updatedVars?.result, 30);
    assert.equal(Object.prototype.hasOwnProperty.call(invoked.updatedVars || {}, '__proto__'), false);

    assert.equal(requests[0].method, 'PUT');
    assert.equal(requests[0].url, '/fn/canvas/calc.js');
    assert.equal(requests[0].auth, 'Bearer adm-secret');
    assert.equal(requests[1].method, 'POST');
    assert.equal(requests[1].url, '/fn/canvas/calc');
    assert.equal(requests[1].auth, 'Bearer exec-secret');

    // Also verify builtin `fn` card executor delegates to native POST /fn/:folder/:name
    const dispose = registerBuiltinCardExecutors({
      allowedHosts: [],
      fnUpstreamBaseUrl: baseUrl,
      fnExecKey: 'exec-secret',
    });
    try {
      const fnContract = getControlContract('fn');
      assert.ok(fnContract?.execute);
      const execOut = await fnContract.execute({
        roomName: 'team/demo',
        nodeId: 'n-calc',
        title: '计算卡',
        block: { type: 'fn', fnPath: 'canvas/calc' },
        defaultVars: { count: 5 },
        upstreamOutputs: {},
      });
      assert.equal(execOut.ok, true);
      assert.equal((execOut.output as { updatedVars?: { result?: number } }).updatedVars?.result, 50);
    } finally {
      dispose();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('v160: executeRoomNodeViaPiRunnerFn enforces Zone ACL canRun and pinnedOutputs freeze lock', async () => {
  const bp = makeBaseBlueprint();
  const denied = await executeRoomNodeViaPiRunnerFn({
    blueprint: bp,
    nodeId: 'n-locked-zone',
    fnPath: 'canvas/calc',
    identity: { actor: 'alice', role: 'member' },
    piRunner: { upstreamBaseUrl: 'http://127.0.0.1:4000' },
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.match(String(denied.error || ''), /禁止运行区/);

  const pinned = await executeRoomNodeViaPiRunnerFn({
    blueprint: bp,
    nodeId: 'n-pinned',
    fnPath: 'canvas/calc',
    identity: { actor: 'alice', role: 'member' },
    piRunner: { upstreamBaseUrl: 'http://127.0.0.1:4000' },
    passive: true,
  });
  assert.equal(pinned.ok, true);
  assert.equal(pinned.pinnedSkipped, true);
  assert.equal(pinned.updatedVars?.result, 99);
});

test('v160: declarativeCardSchema compiles JSON specs, blocks unsafe URLs, and works via agentOps create_declarative_card', () => {
  const presets = listDeclarativeCardPresets();
  assert.ok(presets.length >= 3);

  const bad = compileDeclarativeCardSpec({
    title: '恶意图片卡',
    fields: [{ kind: 'image', url: 'javascript:alert(1)' }],
  });
  assert.equal(bad.ok, false);

  const bp = makeBaseBlueprint();
  const applied = applyAgentOperations(
    bp,
    [
      {
        op: 'create_declarative_card',
        id: 'decl-card-1',
        presetId: 'decl-approval-gate',
        spec: {
          title: '发布前人工审批',
          parentZoneId: 'zone-norun',
        },
        x: 320,
        y: 260,
      },
    ],
    { actor: 'agent-test' }
  );
  assert.equal(applied.ok, true);
  if (applied.ok) {
    const created = applied.blueprint.nodes['decl-card-1'];
    assert.ok(created);
    assert.equal(created.title, '发布前人工审批');
    assert.equal(created.computeMode, 'task');
    assert.equal(created.parentZoneId, 'zone-norun');
    assert.ok(Array.isArray(created.defaultVars.contents));
    assert.ok((created.defaultVars.contents as unknown[]).length >= 3);
  }
});

test('v160: rollbackNodeToVersion restores only targeted card fields without touching sibling cards', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-v160-'));
  const registry = createUnifiedRoomBlueprintRegistry(tmpDir, {
    sqliteDbOpener: openSqliteDatabase,
  });
  try {
    await registry.ready();
    const store = registry.getStore('team/rollback-test');
    const bpV1 = makeBaseBlueprint();
    await store.writeBlueprint(bpV1);
    await store.recordHistory('publish', { actor: 'alice', summary: 'v1', blueprint: bpV1 });

    const bpV2: BaseBlueprint = JSON.parse(JSON.stringify(bpV1));
    bpV2.nodes['n-calc'].title = '被改坏的标题';
    bpV2.nodes['n-calc'].body = 'broken body';
    bpV2.nodes['n-calc'].defaultVars = { count: 999 };
    bpV2.nodes['n-other'].body = 'v2-new-sibling-content';
    await store.writeBlueprint(bpV2);
    await store.recordHistory('publish', { actor: 'bob', summary: 'v2', blueprint: bpV2 });

    const rb = await store.rollbackNodeToVersion!('n-calc', 1, {
      fields: ['title', 'defaultVars'],
      actor: 'alice',
    });
    assert.equal(rb.ok, true);
    const after = (await store.readBlueprint()) as BaseBlueprint;
    assert.equal(after.nodes['n-calc'].title, '计算卡');
    assert.deepEqual(after.nodes['n-calc'].defaultVars, { count: 2, fnPath: 'canvas/calc' });
    assert.equal(after.nodes['n-calc'].body, 'broken body');
    assert.equal(after.nodes['n-other'].body, 'v2-new-sibling-content');
  } finally {
    await registry.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
