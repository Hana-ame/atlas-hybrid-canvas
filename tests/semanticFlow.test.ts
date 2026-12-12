import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSemanticPropagation,
  recomputeTargetSemanticInputs,
  formatShortEdgeValue,
} from '../src/core/graph/semanticFlow';
import { getReactiveTargetNodeIds } from '../src/core/graph/edgeGraph';
import type { BlueprintEdge, BlueprintNode } from '../src/core/types';

function makeNode(id: string, inputPorts: Array<{ id: string; label?: string }>, outputPorts: Array<{ id: string; label?: string }>, vars: Record<string, unknown> = {}): BlueprintNode {
  return {
    id,
    x: 0,
    y: 0,
    width: 240,
    height: 160,
    title: id,
    body: '',
    color: '#38bdf8',
    defaultVars: vars,
    inputPorts,
    outputPorts,
    rev: 1,
    cid: 'test',
  };
}

test('语义端口传输：set 出口1=1 自动驱动 edge.name="1" 并写入下游 入口1=1', () => {
  const n1 = makeNode('n1', [], [{ id: 'out-1', label: '出口1' }], { 出口1: 1 });
  const n2 = makeNode('n2', [{ id: 'in-1', label: '入口1' }], [], {});
  const edges: Record<string, BlueprintEdge> = {
    e1: { id: 'e1', source: 'n1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1', rev: 1, cid: 'test' },
  };
  const res = computeSemanticPropagation('n1', { 出口1: 1 }, { n1, n2 }, edges);
  assert.equal(res.edgeNames.e1, '1');
  assert.equal(res.targetVarPatches.n2['入口1'], 1);
  assert.equal(res.targetVarPatches.n2['in-1'], 1);
});

test('悬空边（dangling: true）不参与下游响应计算与数据传递', () => {
  const n1 = makeNode('n1', [], [{ id: 'out-1', label: '出口1' }], { 出口1: 42 });
  const n2 = makeNode('n2', [{ id: 'in-1', label: '入口1' }], [], {});
  const edges: Record<string, BlueprintEdge> = {
    e1: { id: 'e1', source: 'n1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1', dangling: true, danglingEnd: 'target', rev: 1, cid: 'test' },
  };
  assert.deepEqual(getReactiveTargetNodeIds(edges, 'n1'), []);
  const res = computeSemanticPropagation('n1', { 出口1: 42 }, { n1, n2 }, edges);
  assert.equal(res.edgeNames.e1, undefined);
  assert.equal(res.targetVarPatches.n2, undefined);

  const recomputed = recomputeTargetSemanticInputs('n2', { n1, n2 }, edges);
  assert.equal(recomputed['入口1'], null);
  assert.deepEqual(recomputed['入口1__fanin'], []);
});

test('Fan-Out (1->N) 与 Fan-In (N->1) 聚合自动忽略悬空边', () => {
  const srcA = makeNode('srcA', [], [{ id: 'out-1', label: '出口1' }], { 出口1: 10 });
  const srcB = makeNode('srcB', [], [{ id: 'out-1', label: '出口1' }], { 出口1: 25 });
  const srcC = makeNode('srcC', [], [{ id: 'out-1', label: '出口1' }], { 出口1: 99 });
  const fanIn = makeNode('fanIn', [{ id: 'in-1', label: '汇总入' }], [{ id: 'out-1', label: '汇总出' }], {});
  const edges: Record<string, BlueprintEdge> = {
    eA: { id: 'eA', source: 'srcA', target: 'fanIn', sourceHandle: 'out-1', targetHandle: 'in-1', rev: 1, cid: 'test' },
    eB: { id: 'eB', source: 'srcB', target: 'fanIn', sourceHandle: 'out-1', targetHandle: 'in-1', rev: 1, cid: 'test' },
    eC: { id: 'eC', source: 'srcC', target: 'fanIn', sourceHandle: 'out-1', targetHandle: 'in-1', dangling: true, danglingEnd: 'target', rev: 1, cid: 'test' },
  };
  const patch = recomputeTargetSemanticInputs('fanIn', { srcA, srcB, srcC, fanIn }, edges);
  assert.deepEqual(patch['汇总入__fanin'], [10, 25]);
  assert.equal(formatShortEdgeValue(35), '35');
  assert.equal(formatShortEdgeValue({ a: 1, b: 2 }), undefined);
});

test('Slider 与 2D Pad 实时数值变化自动通过 edge.name 跨卡片更新下游', () => {
  const slider = makeNode('slider-1', [], [{ id: 'out-1', label: '增益' }], { value: 72 });
  const pad = makeNode('pad-1', [], [{ id: 'out-1', label: '坐标' }], { px: 3.5, py: -1.25 });
  const monitor = makeNode('mon-1', [{ id: 'in-1', label: '增益入' }, { id: 'in-2', label: '坐标入' }], [], {});
  const edges: Record<string, BlueprintEdge> = {
    eS: { id: 'eS', source: 'slider-1', target: 'mon-1', sourceHandle: 'out-1', targetHandle: 'in-1', rev: 1, cid: 'test' },
    eP: { id: 'eP', source: 'pad-1', target: 'mon-1', sourceHandle: 'out-1', targetHandle: 'in-2', rev: 1, cid: 'test' },
  };
  const r1 = computeSemanticPropagation('slider-1', { value: 72 }, { 'slider-1': slider, 'pad-1': pad, 'mon-1': monitor }, edges);
  assert.equal(r1.edgeNames.eS, '72');
  assert.equal(r1.targetVarPatches['mon-1']['增益入'], 72);

  const r2 = computeSemanticPropagation('pad-1', { px: 3.5, py: -1.25 }, { 'slider-1': slider, 'pad-1': pad, 'mon-1': monitor }, edges);
  assert.equal(r2.edgeNames.eP, '3.5,-1.25');
  assert.equal(r2.targetVarPatches['mon-1']['坐标入'], '3.5,-1.25');
});
