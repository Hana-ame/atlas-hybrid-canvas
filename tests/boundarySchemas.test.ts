import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isVersionedRecord,
  parseAgentOperation,
  parseBinaryRpcMeta,
  parseClientId,
  parseEdgeId,
  parseNodeId,
  parsePersistedBlueprintFile,
  parsePersistedHistoryList,
  parseRemoteBlueprintEnvelope,
  parseWireMessage,
} from '../src/core/boundarySchemas.ts';
import { DEFAULT_ROOM_PATH, normalizeRoomPath } from '../src/core/sync/roomPath.ts';
import { roomPathToFileKey } from '../server/storage/fileStore.ts';

test('Branded ID parsers reject empty, oversized, non-string, and prototype-pollution keys', () => {
  assert.equal(parseNodeId('node-1'), 'node-1');
  assert.equal(parseNodeId('  node-2  '), 'node-2');
  assert.equal(parseNodeId(''), null);
  assert.equal(parseNodeId('   '), null);
  assert.equal(parseNodeId(123), null);
  assert.equal(parseNodeId('__proto__'), null);
  assert.equal(parseNodeId('constructor'), null);
  assert.equal(parseNodeId('x'.repeat(201)), null);

  assert.equal(parseEdgeId('edge-1'), 'edge-1');
  assert.equal(parseEdgeId('prototype'), null);

  assert.equal(parseClientId('cid-abc'), 'cid-abc');
  assert.equal(parseClientId('c'.repeat(101)), null);
  assert.equal(parseClientId(null), null);

  // RoomPath branded boundary flow: normalizeRoomPath -> roomPathToFileKey
  assert.equal(roomPathToFileKey(DEFAULT_ROOM_PATH), 'atlas-main');
  const safeRoom = normalizeRoomPath('/../../team/alpha/');
  assert.equal(safeRoom, 'team/alpha');
  assert.notEqual(roomPathToFileKey(safeRoom), roomPathToFileKey(normalizeRoomPath('team_alpha')));
});

test('parseWireMessage() validates WS wire frames and rejects malformed/unknown payloads', () => {
  const missingT = parseWireMessage({ foo: 1 });
  assert.equal(missingT.ok, false);

  const badState = parseWireMessage({ t: 'state', blueprint: 'not-an-object' });
  assert.equal(badState.ok, false);

  const okState = parseWireMessage({ t: 'state', blueprint: { nodes: {} } });
  assert.equal(okState.ok, true);

  const okUpsert = parseWireMessage({
    t: 'upsert_node',
    node: { id: 'n1', rev: 2, cid: 'c1', title: 'Widget' },
  });
  assert.equal(okUpsert.ok, true);
  if (okUpsert.ok && okUpsert.message.t === 'upsert_node') {
    assert.equal(okUpsert.message.node.id, 'n1');
  }

  const badUpsert = parseWireMessage({ t: 'upsert_node', node: { id: '', rev: 'bad', cid: 'c1' } });
  assert.equal(badUpsert.ok, false);

  const badDel = parseWireMessage({ t: 'delete_node', id: '' });
  assert.equal(badDel.ok, false);

  const okRpc = parseWireMessage({
    t: 'rpc_req',
    id: 'req-1',
    method: 'POST',
    path: '/api/blueprint',
    headers: { 'content-type': 'application/json', ignored: 123 },
    clientIp: '1.2.3.4', // must not be trusted from client frame
  });
  assert.equal(okRpc.ok, true);
  if (okRpc.ok && okRpc.message.t === 'rpc_req') {
    assert.deepEqual(okRpc.message.headers, { 'content-type': 'application/json' });
    assert.equal(okRpc.message.clientIp, undefined);
  }

  const unknownType = parseWireMessage({ t: 'evil_op' });
  assert.equal(unknownType.ok, false);
});

test('parseBinaryRpcMeta() and isVersionedRecord() enforce strict boundary invariants', () => {
  const payload = new Uint8Array([1, 2, 3]);
  const okBin = parseBinaryRpcMeta(
    { t: 'rpc_req', id: 'bin-1', method: 'PUT', path: '/api/upload', headers: { 'x-k': 'v' } },
    payload,
    '127.0.0.1'
  );
  assert.equal(okBin.ok, true);
  if (okBin.ok) {
    assert.equal(okBin.frame.clientIp, '127.0.0.1');
    assert.equal(okBin.frame.bodyEncoding, 'binary');
    assert.equal(okBin.frame.rawBody, payload);
  }

  assert.equal(parseBinaryRpcMeta({ t: 'other', id: 'x' }, payload, '127.0.0.1').ok, false);
  assert.equal(parseBinaryRpcMeta({ t: 'rpc_req', id: '' }, payload, '127.0.0.1').ok, false);

  assert.equal(isVersionedRecord({ id: 'n1', rev: 1, cid: 'c1' }), true);
  assert.equal(isVersionedRecord({ id: 'n1', rev: Number.NaN, cid: 'c1' }), false);
  assert.equal(isVersionedRecord({ id: 'n1', rev: 1, cid: 'c1', huge: 'a'.repeat(600 * 1024) }), false);
});

test('parsePersistedBlueprintFile() and parsePersistedHistoryList() safely hydrate disk JSON', () => {
  assert.equal(parsePersistedBlueprintFile(null), null);
  assert.equal(parsePersistedBlueprintFile([1, 2, 3]), null);

  const snap = parsePersistedBlueprintFile({
    roomPath: ' team/design ',
    revision: 7.9,
    blueprint: { nodes: {} },
    updatedAt: 1700000000000,
  });
  assert.ok(snap);
  assert.equal(snap.roomPath, 'team/design');
  assert.equal(snap.revision, 7);
  assert.equal(snap.updatedAt, 1700000000000);

  const history = parsePersistedHistoryList(
    [
      null,
      { version: 'bad', ts: 1 },
      { version: 1, ts: 100, action: 'publish', actor: 'admin', summary: 'init', blueprint: {} },
      { version: 2, ts: 200, action: 'unknown_action', actor: 123, summary: 456, blueprint: {} },
    ],
    50
  );
  assert.equal(history.length, 2);
  assert.equal(history[0].action, 'publish');
  assert.equal(history[1].action, 'collab');
  assert.equal(history[1].actor, 'system');
});

test('parseAgentOperation() validates op discriminant and strips prototype-pollution keys in defaultVars', () => {
  assert.equal(parseAgentOperation(null, 0).ok, false);
  assert.equal(parseAgentOperation({ op: 'drop_database' }, 0).ok, false);

  const maliciousVars = JSON.parse('{"safe":1,"__proto__":{"polluted":true},"constructor":"bad"}');
  const parsed = parseAgentOperation(
    {
      op: 'create_widget',
      title: 'Metrics',
      x: 100,
      y: 200,
      defaultVars: maliciousVars,
    },
    0
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok && parsed.op.op === 'create_widget') {
    assert.equal(parsed.op.title, 'Metrics');
    assert.equal(parsed.op.defaultVars?.safe, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.op.defaultVars, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.op.defaultVars, 'constructor'), false);
  }
});

test('parseRemoteBlueprintEnvelope() rejects invalid roots and strips prototype-pollution keys', () => {
  assert.equal(parseRemoteBlueprintEnvelope(null).ok, false);
  assert.equal(parseRemoteBlueprintEnvelope({ version: 1 }).ok, false);

  const raw = JSON.parse(
    '{"version":2,"chunkSize":512,"nodes":{"__proto__":{"id":"bad"},"n1":{"id":"n1","constructor":"x","title":"ok"}},"annotations":{},"edges":{}}'
  );
  const res = parseRemoteBlueprintEnvelope(raw);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.envelope.version, 2);
    assert.equal(Object.prototype.hasOwnProperty.call(res.envelope.nodes, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(res.envelope.nodes.n1, 'constructor'), false);
    assert.equal(res.envelope.nodes.n1.title, 'ok');
  }
});

test('isVersionedRecord() and delete_* reject prototype pollution keys (__proto__, prototype, constructor)', () => {
  for (const badId of ['__proto__', 'prototype', 'constructor']) {
    assert.equal(isVersionedRecord({ id: badId, rev: 1, cid: 'c1' }), false);
    assert.equal(parseWireMessage({ t: 'upsert_node', node: { id: badId, rev: 1, cid: 'c1' } }).ok, false);
    assert.equal(parseWireMessage({ t: 'delete_node', id: badId }).ok, false);
    assert.equal(parseWireMessage({ t: 'delete_ann', id: badId }).ok, false);
    assert.equal(parseWireMessage({ t: 'delete_edge', id: badId }).ok, false);
  }
  assert.equal(parseWireMessage({ t: 'delete_node', id: 'x'.repeat(300) }).ok, false);
});
