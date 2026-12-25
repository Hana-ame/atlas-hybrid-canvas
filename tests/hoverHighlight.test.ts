import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReactFlowEdges,
  computeNodeHoverHighlight,
  getNodeHoverRole,
} from '../src/canvas-engine/spatial/rfEdgeBuilder';
import type { BaseBlueprint, BlueprintEdge } from '../src/core/types';

function makeEdge(id: string, source: string, target: string, extra: Partial<BlueprintEdge> = {}): BlueprintEdge {
  return {
    id,
    source,
    target,
    sourceHandle: 'out-1',
    targetHandle: 'in-1',
    rev: 1,
    cid: 'test',
    ...extra,
  };
}

test('computeNodeHoverHighlight returns null when hoveredNodeId is null or isolated', () => {
  const edges = { e1: makeEdge('e1', 'a', 'b') };
  assert.equal(computeNodeHoverHighlight(null, edges), null);
  assert.equal(computeNodeHoverHighlight('isolated', edges), null);
});

test('computeNodeHoverHighlight classifies self, upstream, downstream, both, and dimmed accurately', () => {
  const edges: Record<string, BlueprintEdge> = {
    e1: makeEdge('e1', 'up', 'center'),
    e2: makeEdge('e2', 'center', 'down'),
    e3: makeEdge('e3', 'center', 'bi', { bidirectional: true }),
    e4: makeEdge('e4', 'other1', 'other2'),
  };
  const hl = computeNodeHoverHighlight('center', edges);
  assert.ok(hl);
  assert.equal(getNodeHoverRole('center', hl), 'self');
  assert.equal(getNodeHoverRole('up', hl), 'upstream');
  assert.equal(getNodeHoverRole('down', hl), 'downstream');
  assert.equal(getNodeHoverRole('bi', hl), 'both');
  assert.equal(getNodeHoverRole('other1', hl), 'dimmed');
  assert.equal(hl.connectedEdgeIds.has('e1'), true);
  assert.equal(hl.connectedEdgeIds.has('e2'), true);
  assert.equal(hl.connectedEdgeIds.has('e3'), true);
  assert.equal(hl.connectedEdgeIds.has('e4'), false);
});

test('buildReactFlowEdges marks connected edges hoverHighlighted and dims unrelated edges', () => {
  const edges: Record<string, BlueprintEdge> = {
    e1: makeEdge('e1', 'a', 'b'),
    e2: makeEdge('e2', 'c', 'd'),
  };
  const nodes = {
    a: { id: 'a', title: 'A', inputPorts: [], outputPorts: [{ id: 'out-1', label: '输出' }] },
    b: { id: 'b', title: 'B', inputPorts: [{ id: 'in-1', label: '输入' }], outputPorts: [] },
    c: { id: 'c', title: 'C', inputPorts: [], outputPorts: [{ id: 'out-1', label: '输出' }] },
    d: { id: 'd', title: 'D', inputPorts: [{ id: 'in-1', label: '输入' }], outputPorts: [] },
  } as unknown as BaseBlueprint['nodes'];
  const mounted = new Set(['a', 'b', 'c', 'd']);
  const hl = computeNodeHoverHighlight('a', edges);
  const noop = () => {};
  const built = buildReactFlowEdges({
    lod: 'detail',
    edges,
    nodes,
    mountedWidgetIdSet: mounted,
    selectedEdgeIds: new Set(),
    editingEdgeLabelId: null,
    hoverHighlight: hl,
    onUpdateControlPoints: noop,
    onEditLabel: noop,
    onCommitLabel: noop,
    onCancelEditLabel: noop,
    onOpenSettings: noop,
  });

  const e1 = built.find((e) => e.id === 'e1');
  const e2 = built.find((e) => e.id === 'e2');
  assert.ok(e1 && e2);
  assert.equal((e1.data as Record<string, unknown>).hoverHighlighted, true);
  assert.equal((e1.data as Record<string, unknown>).hoverDimmed, false);
  assert.equal(e1.animated, true);
  assert.equal(e1.zIndex, 20);
  assert.equal((e2.data as Record<string, unknown>).hoverHighlighted, false);
  assert.equal((e2.data as Record<string, unknown>).hoverDimmed, true);
  assert.equal((e2.style as Record<string, unknown>).opacity, 0.2);
});
