import test from 'node:test';
import assert from 'node:assert/strict';
import { isEdgeRenderable } from '../src/core/graph/edgePrimitives.ts';
import { buildReactFlowEdges } from '../src/canvas-engine/spatial/rfEdgeBuilder.ts';
import type { BaseBlueprint, BlueprintEdge, BlueprintNode } from '../src/core/types.ts';

const nodes = {
  source: {
    id: 'source',
    inputPorts: [],
    outputPorts: [{ id: 'out-1', label: '输出' }],
  },
  target: {
    id: 'target',
    inputPorts: [{ id: 'in-1', label: '输入' }],
    outputPorts: [],
  },
} as unknown as Record<string, Pick<BlueprintNode, 'inputPorts' | 'outputPorts'>>;

test('isEdgeRenderable() 只接受两端节点与端口声明都存在的连线', () => {
  assert.equal(
    isEdgeRenderable({ source: 'source', target: 'target', sourceHandle: 'out-1', targetHandle: 'in-1' }, nodes),
    true
  );
  assert.equal(
    isEdgeRenderable({ source: 'source', target: 'target', sourceHandle: 'out-9', targetHandle: 'in-1' }, nodes),
    false
  );
  assert.equal(
    isEdgeRenderable({ source: 'source', target: 'target', sourceHandle: 'out-1', targetHandle: 'in-9' }, nodes),
    false
  );
  assert.equal(
    isEdgeRenderable({ source: 'source', target: 'missing', sourceHandle: 'out-1', targetHandle: 'in-1' }, nodes),
    false
  );
  assert.equal(
    isEdgeRenderable({ source: 'source', target: 'target', sourceHandle: undefined, targetHandle: 'in-1' }, nodes),
    false
  );
});

test('buildReactFlowEdges() 不把悬空边交给 React Flow 渲染', () => {
  const baseEdge = {
    rev: 1,
    cid: 'test',
  };
  const edges: Record<string, BlueprintEdge> = {
    valid: {
      ...baseEdge,
      id: 'valid',
      source: 'source',
      target: 'target',
      sourceHandle: 'out-1',
      targetHandle: 'in-1',
    },
    danglingPort: {
      ...baseEdge,
      id: 'danglingPort',
      source: 'source',
      target: 'target',
      sourceHandle: 'out-1',
      targetHandle: 'in-9',
    },
  };
  const built = buildReactFlowEdges({
    lod: 'detail',
    edges,
    nodes: {
      source: {
        id: 'source',
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        inputPorts: [],
        outputPorts: [{ id: 'out-1', label: '输出' }],
      },
      target: {
        id: 'target',
        x: 200,
        y: 0,
        width: 100,
        height: 80,
        inputPorts: [{ id: 'in-1', label: '输入' }],
        outputPorts: [],
      },
    } as unknown as BaseBlueprint['nodes'],
    mountedWidgetIdSet: new Set(['source', 'target']),
    selectedEdgeIds: new Set(),
    editingEdgeLabelId: null,
    onUpdateControlPoints: () => {},
    onEditLabel: () => {},
    onCommitLabel: () => {},
    onCancelEditLabel: () => {},
    onOpenSettings: () => {},
  });
  assert.deepEqual(
    built.map((e) => e.id),
    ['valid']
  );
});