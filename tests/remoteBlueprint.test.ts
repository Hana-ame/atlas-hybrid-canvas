import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BLUEPRINT_ALLOWED_HOSTS,
  fetchRemoteBlueprint,
  normalizeBlueprintPayload,
  parseRemoteBlueprintQuery,
  validateRemoteBlueprintUrl,
} from '../src/core/sync/remoteBlueprint.ts';

test('parseRemoteBlueprintQuery extracts ?blueprint= and ignores missing/empty values', () => {
  assert.equal(
    parseRemoteBlueprintQuery('?room=demo&blueprint=https%3A%2F%2Fraw.githubusercontent.com%2Fa%2Fb%2Fmain%2Fbp.json'),
    'https://raw.githubusercontent.com/a/b/main/bp.json'
  );
  assert.equal(parseRemoteBlueprintQuery('?room=demo'), null);
  assert.equal(parseRemoteBlueprintQuery('?blueprint=   '), null);
  assert.equal(parseRemoteBlueprintQuery(''), null);
});

test('validateRemoteBlueprintUrl accepts allowlisted GitHub raw/gist HTTPS URLs', () => {
  const r1 = validateRemoteBlueprintUrl('https://raw.githubusercontent.com/Hana-ame/demo/main/gongwen-room.blueprint.json');
  assert.equal(r1.ok, true);
  const r2 = validateRemoteBlueprintUrl('https://gist.githubusercontent.com/Hana-ame/1234/raw/bp.json');
  assert.equal(r2.ok, true);
  assert.ok(DEFAULT_BLUEPRINT_ALLOWED_HOSTS.includes('raw.githubusercontent.com'));
});

test('validateRemoteBlueprintUrl rejects non-HTTPS, credentials, localhost, IPs, unlisted hosts, and traversal', () => {
  const badUrls = [
    'http://raw.githubusercontent.com/a/b/main/bp.json',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'data:application/json,{}',
    'https://user:pass@raw.githubusercontent.com/a/b/main/bp.json',
    'https://localhost/bp.json',
    'https://127.0.0.1/bp.json',
    'https://[::1]/bp.json',
    'https://evil.example.com/bp.json',
    'https://raw.githubusercontent.com/a/b/../secret.json',
    'https://raw.githubusercontent.com/',
  ];
  for (const u of badUrls) {
    const res = validateRemoteBlueprintUrl(u);
    assert.equal(res.ok, false, `must reject: ${u}`);
  }
});

test('validateRemoteBlueprintUrl honors custom allowedHosts case-insensitively', () => {
  const res = validateRemoteBlueprintUrl('https://Blueprints.Example.com/team/a.json', ['blueprints.example.com']);
  assert.equal(res.ok, true);
});

test('normalizeBlueprintPayload strips prototype pollution keys and clamps invalid numbers', () => {
  const raw = JSON.parse(
    '{"version":2,"chunkSize":512,"nodes":{"__proto__":{"id":"bad"},"n1":{"x":"NaN","y":40,"width":50,"height":20,"title":"Card","defaultVars":{"constructor":"x","ok":1}}},"edges":{"prototype":{"id":"e"}},"annotations":{}}'
  );
  const res = normalizeBlueprintPayload(raw);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(Object.prototype.hasOwnProperty.call(res.blueprint.nodes, '__proto__'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(res.blueprint.edges, 'prototype'), false);
  assert.equal(res.blueprint.nodes.n1.x, 0);
  assert.equal(res.blueprint.nodes.n1.y, 40);
  assert.equal(res.blueprint.nodes.n1.width, 180);
  assert.equal(res.blueprint.nodes.n1.height, 100);
  assert.equal(Object.prototype.hasOwnProperty.call(res.blueprint.nodes.n1.defaultVars, 'constructor'), false);
  assert.equal(res.blueprint.nodes.n1.defaultVars.ok, 1);
});

test('normalizeBlueprintPayload sanitizes groupId: trims valid strings and drops non-string/blank values', () => {
  const raw = {
    version: 2,
    chunkSize: 512,
    nodes: {
      a: { x: 0, y: 0, groupId: '  grp-a  ' },
      b: { x: 10, y: 0, groupId: 123 },
      c: { x: 20, y: 0, groupId: '   ' },
    },
    edges: {},
    annotations: {},
  };
  const res = normalizeBlueprintPayload(raw);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.blueprint.nodes.a.groupId, 'grp-a');
  assert.equal(res.blueprint.nodes.b.groupId, undefined);
  assert.equal(res.blueprint.nodes.c.groupId, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(res.blueprint.nodes.b, 'groupId'), false);
});

test('fetchRemoteBlueprint enforces redirect:error, credentials:omit, size cap, and returns normalized blueprint', async () => {
  let capturedInit: RequestInit | undefined;
  const sampleBlueprint = {
    version: 1,
    chunkSize: 512,
    nodes: {
      'gw-export': {
        id: 'gw-export',
        x: 10,
        y: 20,
        width: 300,
        height: 200,
        title: 'Export Gate',
        body: '',
        color: '#115E59',
        script: "const verEdge = (vars.input || []).find(e => e.port === 'in-ver'); vars.ok = Boolean(verEdge);",
        defaultVars: {},
        rev: 1,
        cid: 'remote',
      },
    },
    annotations: {},
    edges: {},
  };

  const okFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    capturedInit = init;
    return new Response(JSON.stringify(sampleBlueprint), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const okRes = await fetchRemoteBlueprint(
    'https://raw.githubusercontent.com/Hana-ame/demo/main/gongwen-room.blueprint.json',
    { fetchImpl: okFetch }
  );
  assert.equal(okRes.ok, true);
  assert.equal(capturedInit?.redirect, 'error');
  assert.equal(capturedInit?.credentials, 'omit');
  if (okRes.ok) {
    assert.equal(okRes.sourceLabel, 'raw.githubusercontent.com/gongwen-room.blueprint.json');
    assert.ok(okRes.blueprint.nodes['gw-export']);
  }

  // Oversized Content-Length rejected before parsing
  const bigHeaderFetch = (async () =>
    new Response('{}', { status: 200, headers: { 'Content-Length': String(10 * 1024 * 1024) } })) as typeof fetch;
  const bigRes = await fetchRemoteBlueprint(
    'https://raw.githubusercontent.com/Hana-ame/demo/main/huge.json',
    { fetchImpl: bigHeaderFetch, maxBytes: 1024 }
  );
  assert.equal(bigRes.ok, false);

  // HTTP 404 handled cleanly
  const notFoundFetch = (async () => new Response('not found', { status: 404 })) as typeof fetch;
  const nfRes = await fetchRemoteBlueprint(
    'https://raw.githubusercontent.com/Hana-ame/demo/main/missing.json',
    { fetchImpl: notFoundFetch }
  );
  assert.equal(nfRes.ok, false);
});
