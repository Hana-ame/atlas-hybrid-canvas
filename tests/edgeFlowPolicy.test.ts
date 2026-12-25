import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReactFlowEdges, computeNodeHoverHighlight } from '../src/canvas-engine/spatial/rfEdgeBuilder.ts';
import { createSeedBlueprint } from '../src/core/templates/seedBlueprint.ts';
import { USAGE_CHEATSHEET_SCRIPT } from '../src/core/templates/cheatsheetScript.ts';

const noop = () => {};

function buildEdges(
  edges: Record<string, Record<string, unknown>>,
  edgeRuntimeMap: Record<string, Record<string, unknown>> = {},
  hoverHighlight: ReturnType<typeof computeNodeHoverHighlight> = null
) {
  return buildReactFlowEdges({
    lod: 'detail',
    edges: edges as never,
    nodes: {
      n1: { id: 'n1', x: 0, y: 0, width: 100, height: 60, inputPorts: [], outputPorts: [{ id: 'out-1', label: '输出' }] },
      n2: { id: 'n2', x: 200, y: 0, width: 100, height: 60, inputPorts: [{ id: 'in-1', label: '输入' }], outputPorts: [] },
    } as never,
    mountedWidgetIdSet: new Set(['n1']),
    selectedEdgeIds: new Set(),
    editingEdgeLabelId: null,
    hoverHighlight,
    edgeRuntimeMap: edgeRuntimeMap as never,
    onUpdateControlPoints: noop,
    onEditLabel: noop,
    onCommitLabel: noop,
    onCancelEditLabel: noop,
    onOpenSettings: noop,
  });
}

const baseEdge = { id: 'e1', source: 'n1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1' };

test('dashed / strokeStyle edges are static by default (no implicit animated)', () => {
  const [dashed] = buildEdges({ e1: { ...baseEdge, dashed: true } });
  assert.equal(dashed.animated, false, 'dashed edge must not default to animated');
  assert.equal((dashed.style as Record<string, unknown>).strokeDasharray, '7 4');

  const [styled] = buildEdges({ e1: { ...baseEdge, strokeStyle: 'dashed' } });
  assert.equal(styled.animated, false, 'strokeStyle=dashed must not default to animated');
  assert.equal((styled.style as Record<string, unknown>).strokeDasharray, '7 4');

  const [dotted] = buildEdges({ e1: { ...baseEdge, strokeStyle: 'dotted' } });
  assert.equal(dotted.animated, false);
  assert.equal((dotted.style as Record<string, unknown>).strokeDasharray, '2 4');

  const [solid] = buildEdges({ e1: { ...baseEdge } });
  assert.equal(solid.animated, false);
  assert.equal((solid.style as Record<string, unknown>).strokeDasharray, undefined);
});

test('runtime dashed alone does not animate; runtime flag (待签收) does', () => {
  const [dashedOnly] = buildEdges({ e1: { ...baseEdge } }, { e1: { dashed: true } });
  assert.equal(dashedOnly.animated, false, 'runtime dashed without flag must stay static');
  assert.equal((dashedOnly.style as Record<string, unknown>).strokeDasharray, '7 4');

  const [flagged] = buildEdges({ e1: { ...baseEdge, dashed: true } }, { e1: { flag: true, dashed: true } });
  assert.equal(flagged.animated, true, 'pending flag must animate');
  assert.equal((flagged.data as Record<string, unknown>).edgeFlag, true);

  const [cleared] = buildEdges({ e1: { ...baseEdge } }, { e1: { flag: false, dashed: false } });
  assert.equal(cleared.animated, false, 'cleared flag must stop animating');
});

test('only explicit animated:true or hover highlight opts an edge into animation', () => {
  const [explicit] = buildEdges({ e1: { ...baseEdge, animated: true } });
  assert.equal(explicit.animated, true);

  const [explicitFalse] = buildEdges({ e1: { ...baseEdge, animated: false, dashed: true } });
  assert.equal(explicitFalse.animated, false);

  const [explicitFalseFlag] = buildEdges({ e1: { ...baseEdge, animated: false } }, { e1: { flag: true } });
  assert.equal(explicitFalseFlag.animated, true, 'pending flag still flows even when edge.animated is false');

  // v141 悬停高亮：悬停节点时相连边仍会亮起流动（属于「选中/悬停时才流动」）
  const highlight = computeNodeHoverHighlight('n1', {
    e1: { ...baseEdge, rev: 1, cid: 'test' },
  } as never);
  const [hovered] = buildEdges({ e1: { ...baseEdge } }, {}, highlight);
  assert.equal(hovered.animated, true, 'hover highlight keeps connected edge flowing');
  const [notHovered] = buildEdges({ e1: { ...baseEdge } });
  assert.equal(notHovered.animated, false);
});

test('seed blueprint contains no always-animated edge', () => {
  const bp = createSeedBlueprint();
  const animatedEdges = Object.values(bp.edges).filter((e) => e.animated === true);
  assert.equal(animatedEdges.length, 0, `seed must not ship animated edges: ${animatedEdges.map((e) => e.id).join(', ')}`);
  // 虚线边仍保留（静态虚线，不再流动）
  assert.ok(Object.values(bp.edges).some((e) => e.dashed === true || e.strokeStyle === 'dashed'));
});

test('edge-channel cheatsheet still raises pending flag paired with dashed (待签收流动依赖 flag)', () => {
  assert.ok(USAGE_CHEATSHEET_SCRIPT.includes('out.flag = true'), 'cheatsheet should raise the pending flag');
  assert.ok(USAGE_CHEATSHEET_SCRIPT.includes('out.dashed = true'), 'cheatsheet pairs flag with dashed');
});