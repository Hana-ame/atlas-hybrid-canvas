import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeZoneChildStats,
  projectCollapsedSubcanvases,
  validateSingleLevelNesting,
} from '../src/core/graph/subcanvasProjection';
import {
  detectOfflineReconnectConflicts,
  resolveOfflineReconcilePlan,
} from '../src/core/sync/offlineDraftReconciler';
import { applyAgentOperations } from '../src/core/runtime/agentOps';
import type { BaseBlueprint } from '../src/core/types';

function makeStage3Blueprint(): BaseBlueprint {
  return {
    version: 1,
    chunkSize: 512,
    nodes: {
      'n-a': {
        id: 'n-a',
        x: 100,
        y: 100,
        width: 240,
        height: 140,
        title: '子卡 A',
        body: 'inside zone 1',
        color: '#2563EB',
        parentZoneId: 'zone-1',
        stale: true,
        defaultVars: { v: 1 },
        rev: 1,
        cid: 'alice',
      },
      'n-b': {
        id: 'n-b',
        x: 380,
        y: 100,
        width: 240,
        height: 140,
        title: '子卡 B',
        body: 'inside zone 1',
        color: '#059669',
        parentZoneId: 'zone-1',
        workflow: { status: 'RUNNING' },
        defaultVars: { v: 2 },
        rev: 1,
        cid: 'alice',
      },
      'n-ext': {
        id: 'n-ext',
        x: 800,
        y: 100,
        width: 240,
        height: 140,
        title: '外部卡',
        body: 'outside',
        color: '#7C3AED',
        defaultVars: { v: 3 },
        rev: 1,
        cid: 'alice',
      },
    },
    annotations: {
      'zone-1': {
        id: 'zone-1',
        kind: 'text',
        x: 60,
        y: 60,
        width: 600,
        height: 260,
        text: '核心处理子画布',
        fontSize: 18,
        color: '#1E293B',
        nonInteractive: true,
        collapsed: true,
        rev: 1,
        cid: 'alice',
      },
    },
    edges: {
      'e-internal': {
        id: 'e-internal',
        source: 'n-a',
        target: 'n-b',
        rev: 1,
        cid: 'alice',
      },
      'e-cross-out': {
        id: 'e-cross-out',
        source: 'n-b',
        target: 'n-ext',
        label: '结果输出',
        rev: 1,
        cid: 'alice',
      },
      'e-cross-in': {
        id: 'e-cross-in',
        source: 'n-ext',
        target: 'n-a',
        label: '外部触发',
        rev: 1,
        cid: 'alice',
      },
    },
  };
}

test('v161: projectCollapsedSubcanvases hides direct children & internal edges and redirects cross-boundary edges', () => {
  const bp = makeStage3Blueprint();
  const stats = computeZoneChildStats(bp.nodes, bp.annotations);
  assert.equal(stats['zone-1'].childCount, 2);
  assert.equal(stats['zone-1'].staleCount, 1);
  assert.equal(stats['zone-1'].runningCount, 1);

  const proj = projectCollapsedSubcanvases(bp.nodes, bp.edges, bp.annotations);
  assert.equal(proj.collapsedZoneIds.has('zone-1'), true);
  assert.equal(proj.hiddenNodeIds.has('n-a'), true);
  assert.equal(proj.hiddenNodeIds.has('n-b'), true);
  assert.equal(proj.hiddenNodeIds.has('n-ext'), false);
  assert.equal(proj.hiddenInternalEdgeCount, 1);
  assert.equal(proj.projectedEdges['e-internal'], undefined);

  const outEdge = proj.projectedEdges['e-cross-out'];
  assert.equal(outEdge.source, 'ann-node:zone-1');
  assert.equal(outEdge.target, 'n-ext');
  assert.equal(outEdge.originalSource, 'n-b');
  assert.equal(outEdge.projectedAcrossCollapse, true);

  const inEdge = proj.projectedEdges['e-cross-in'];
  assert.equal(inEdge.source, 'n-ext');
  assert.equal(inEdge.target, 'ann-node:zone-1');
  assert.equal(inEdge.originalTarget, 'n-a');
});

test('v161: validateSingleLevelNesting & agentOps update_annotation collapsed toggle', () => {
  const bp = makeStage3Blueprint();
  assert.equal(validateSingleLevelNesting('n-a', 'zone-1', bp.annotations).ok, true);
  assert.equal(validateSingleLevelNesting('zone-1', 'zone-1', bp.annotations).ok, false);
  assert.equal(validateSingleLevelNesting('n-a', 'missing-zone', bp.annotations).ok, false);

  const expanded = applyAgentOperations(
    bp,
    [{ op: 'update_annotation', id: 'zone-1', collapsed: false }],
    { actor: 'agent-test' }
  );
  assert.equal(expanded.ok, true);
  if (expanded.ok) {
    assert.equal(expanded.blueprint.annotations['zone-1'].collapsed, false);
    const projAfter = projectCollapsedSubcanvases(
      expanded.blueprint.nodes,
      expanded.blueprint.edges,
      expanded.blueprint.annotations
    );
    assert.equal(projAfter.hiddenNodeIds.size, 0);
    assert.equal(projAfter.projectedEdges['e-internal']?.source, 'n-a');
  }
});

test('v161: detectOfflineReconnectConflicts catches deleted_on_server, permission_revoked, and concurrent_edit', () => {
  const baseline = makeStage3Blueprint();
  // Local offline draft modifies n-a, n-b, and n-ext
  const localDraft: BaseBlueprint = JSON.parse(JSON.stringify(baseline));
  localDraft.nodes['n-a'].title = '离线改 A';
  localDraft.nodes['n-a'].rev = 2;
  localDraft.nodes['n-b'].title = '离线改 B';
  localDraft.nodes['n-b'].rev = 2;
  localDraft.nodes['n-ext'].title = '离线改 Ext';
  localDraft.nodes['n-ext'].rev = 2;

  // Remote server meanwhile:
  // - revoked write ACL on zone-1 (affecting n-a)
  // - deleted n-b
  // - advanced n-ext to rev 3 with different title
  const remote: BaseBlueprint = JSON.parse(JSON.stringify(baseline));
  remote.annotations['zone-1'].acl = { default: { read: true, write: false, run: true } };
  delete remote.nodes['n-b'];
  remote.nodes['n-ext'].title = '远端改 Ext';
  remote.nodes['n-ext'].rev = 3;

  const plan = detectOfflineReconnectConflicts({
    roomName: 'team/demo',
    lastSyncedBase: baseline,
    localDraftBase: localDraft,
    remoteBlueprint: remote,
    identity: { actor: 'alice', role: 'member' },
  });
  assert.ok(plan);
  const byId = new Map(plan.conflicts.map((c) => [c.nodeId, c]));
  assert.equal(byId.get('n-a')?.reason, 'permission_revoked');
  assert.equal(byId.get('n-b')?.reason, 'deleted_on_server');
  assert.equal(byId.get('n-ext')?.reason, 'concurrent_edit');

  // Resolution 1: discard_draft
  const discarded = resolveOfflineReconcilePlan(plan, 'discard_draft', { actor: 'alice', role: 'member' });
  assert.equal(discarded.blueprint.nodes['n-ext'].title, '远端改 Ext');

  // Resolution 2: apply_overwrite MUST skip permission_revoked node n-a
  const overwritten = resolveOfflineReconcilePlan(plan, 'apply_overwrite', { actor: 'alice', role: 'member' });
  assert.deepEqual(overwritten.skippedRevokedIds, ['n-a']);
  assert.equal(overwritten.blueprint.nodes['n-a'].title, '子卡 A'); // untouched!
  assert.equal(overwritten.blueprint.nodes['n-ext'].title, '离线改 Ext'); // overwritten!
  assert.equal(overwritten.blueprint.nodes['n-ext'].rev, 4);

  // Resolution 3: save_as_clone
  const cloned = resolveOfflineReconcilePlan(plan, 'save_as_clone', { actor: 'alice', role: 'member' });
  assert.ok(cloned.cloneRoomTarget?.startsWith('team/demo-draft-'));
  assert.equal(cloned.blueprint.nodes['n-a'].title, '离线改 A');
});

test('v161: detectOfflineReconnectConflicts returns null when offline draft has zero conflicts', () => {
  const baseline = makeStage3Blueprint();
  const plan = detectOfflineReconnectConflicts({
    roomName: 'team/demo',
    lastSyncedBase: baseline,
    localDraftBase: JSON.parse(JSON.stringify(baseline)),
    remoteBlueprint: JSON.parse(JSON.stringify(baseline)),
    identity: { actor: 'alice', role: 'member' },
  });
  assert.equal(plan, null);
});
