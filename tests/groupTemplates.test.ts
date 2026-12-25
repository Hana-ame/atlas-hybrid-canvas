import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGroupTemplateFromSelection,
  instantiateGroupTemplate,
} from '../src/core/templates/groupTemplates.ts';

function makeNode(id: string, x: number, groupId?: string) {
  return {
    id,
    x,
    y: 0,
    width: 100,
    height: 60,
    groupId,
    defaultVars: {},
    buttons: [],
    inputPorts: [],
    outputPorts: [],
  } as any;
}

test('instantiateGroupTemplate: 复制卡组节点时生成新的 groupId，不与原卡组合并或跨实例串联', () => {
  const nodesById = {
    a: makeNode('a', 0, 'grp-orig'),
    b: makeNode('b', 120, 'grp-orig'),
    c: makeNode('c', 240),
  };
  const tpl = buildGroupTemplateFromSelection('__dup__', ['a', 'b', 'c'], nodesById, {});
  assert.ok(tpl);

  const first = instantiateGroupTemplate(tpl, 80, 80, 'cid-1');
  const second = instantiateGroupTemplate(tpl, 400, 80, 'cid-1');
  const firstA = first.nodes[0] as any;
  const firstB = first.nodes[1] as any;
  const firstC = first.nodes[2] as any;
  const secondA = second.nodes[0] as any;
  const secondB = second.nodes[1] as any;

  assert.ok(firstA.groupId);
  assert.equal(firstA.groupId, firstB.groupId);
  assert.notEqual(firstA.groupId, 'grp-orig');
  assert.equal(firstC.groupId, undefined);

  assert.ok(secondA.groupId);
  assert.equal(secondA.groupId, secondB.groupId);
  assert.notEqual(secondA.groupId, 'grp-orig');
  assert.notEqual(secondA.groupId, firstA.groupId);

  // 模板内节点原始 groupId 不被就地改写
  assert.equal((tpl.nodes[0].node as any).groupId, 'grp-orig');
});

test('instantiateGroupTemplate: 多个不同卡组分别重映射，保持组内关系且跨组隔离', () => {
  const nodesById = {
    a: makeNode('a', 0, 'grp-1'),
    b: makeNode('b', 120, 'grp-1'),
    c: makeNode('c', 240, 'grp-2'),
    d: makeNode('d', 360, 'grp-2'),
  };
  const tpl = buildGroupTemplateFromSelection('__dup__', ['a', 'b', 'c', 'd'], nodesById, {});
  assert.ok(tpl);
  const out = instantiateGroupTemplate(tpl, 0, 0, 'cid-2');
  const ids = out.nodes.map((n) => (n as any).groupId);
  assert.ok(ids[0] && ids[1] && ids[2] && ids[3]);
  assert.equal(ids[0], ids[1]);
  assert.equal(ids[2], ids[3]);
  assert.notEqual(ids[0], ids[2]);
  assert.notEqual(ids[0], 'grp-1');
  assert.notEqual(ids[2], 'grp-2');
});

test('instantiateGroupTemplate: 脏模板中的非字符串/空白 groupId 不抛错并按未分组处理', () => {
  const tpl = {
    id: 'tpl-dirty', name: 'dirty', createdAt: 0, width: 200, height: 100,
    nodes: [
      { key: 'n0', dx: 0, dy: 0, node: makeNode('a', 0, 123 as any) },
      { key: 'n1', dx: 10, dy: 0, node: makeNode('b', 10, '   ') },
      { key: 'n2', dx: 20, dy: 0, node: makeNode('c', 20, ' grp-x ') },
    ],
    edges: [],
  };
  const out = instantiateGroupTemplate(tpl as any, 0, 0, 'cid');
  assert.equal(out.nodes.length, 3);
  assert.equal((out.nodes[0] as any).groupId, undefined);
  assert.equal((out.nodes[1] as any).groupId, undefined);
  assert.ok((out.nodes[2] as any).groupId);
  assert.notEqual((out.nodes[2] as any).groupId, 'grp-x');
});