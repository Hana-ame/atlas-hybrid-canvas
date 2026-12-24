import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { canDeliverMessageToCard } from '../src/core/graph/messageScope.ts';

const srcNode = { id: 'src', inputPorts: [] as Array<{ id: string; label?: string }> };
const midNode = { id: 'mid', inputPorts: [{ id: 'in-1', label: '输入' }] };
const customNode = { id: 'custom', inputPorts: [{ id: 'inA', label: '入口 A' }] };
const defaultPortNode = { id: 'defaults' };

test('messageScope: 自身始终允许，目标卡片不存在时拒绝', () => {
  assert.equal(canDeliverMessageToCard({ fromId: 'a', targetId: 'a', edges: [], targetNode: { id: 'a' } }), true);
  assert.equal(canDeliverMessageToCard({ fromId: 'a', targetId: 'b', edges: [], targetNode: null }), false);
});

test('messageScope: 上游卡片没有对应输入连线，不能收到下游回信', () => {
  const edges = [{ id: 'e1', source: 'parent', target: 'child', targetHandle: 'in-1' }];
  // child 想 emit 给 parent：连线方向是 parent → child，不存在 child → parent 的输入连线
  assert.equal(
    canDeliverMessageToCard({
      fromId: 'child',
      targetId: 'parent',
      edges,
      targetNode: { id: 'parent', inputPorts: [{ id: 'in-1', label: '输入' }] },
    }),
    false
  );
  // parent 沿连线发给 child：child 有对应输入连线，允许
  assert.equal(canDeliverMessageToCard({ fromId: 'parent', targetId: 'child', edges, targetNode: midNode }), true);
});

test('messageScope: 目标卡片 inputPorts 为空数组（没有输入端口）时一律拒绝', () => {
  const edges = [{ id: 'e1', source: 'a', target: 'b', targetHandle: 'in-1' }];
  assert.equal(
    canDeliverMessageToCard({
      fromId: 'a',
      targetId: 'b',
      edges,
      targetNode: { id: 'b', inputPorts: [] },
    }),
    false
  );
  assert.equal(canDeliverMessageToCard({ fromId: 'a', targetId: 'other', edges, targetNode: srcNode }), false);
});

test('messageScope: 连线必须接到目标卡片实际存在的输入端口', () => {
  const okEdges = [{ id: 'e1', source: 'a', target: 'b', targetHandle: 'inA' }];
  const wrongHandleEdges = [{ id: 'e2', source: 'a', target: 'b', targetHandle: 'in-1' }];
  assert.equal(canDeliverMessageToCard({ fromId: 'a', targetId: 'b', edges: okEdges, targetNode: customNode }), true);
  assert.equal(canDeliverMessageToCard({ fromId: 'a', targetId: 'b', edges: wrongHandleEdges, targetNode: customNode }), false);
  // 未声明 inputPorts 的卡片默认 0 个入点，无法直接接收外部消息
  assert.equal(
    canDeliverMessageToCard({
      fromId: 'a',
      targetId: 'defaults',
      edges: [{ id: 'e3', source: 'a', target: 'defaults' }],
      targetNode: defaultPortNode,
    }),
    false
  );
});

async function runWorkerBootstrapInNode(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
  const src = fs.readFileSync(new URL('../src/core/scriptSandbox.ts', import.meta.url), 'utf8');
  const m = src.match(/export function buildWidgetScriptBootstrapCode\(\): string \{\r?\n  return `([\s\S]*?)`;\r?\n\}/);
  assert.ok(m, 'workerBootstrap template must exist in scriptSandbox.ts');
  let posted: Record<string, unknown> | null = null;
  const mockSelf = {
    onmessage: undefined as undefined | ((ev: { data: unknown }) => Promise<void>),
    postMessage: (msg: Record<string, unknown>) => {
      posted = msg;
    },
  };
  const boot = new Function('self', m[1]);
  boot(mockSelf);
  await mockSelf.onmessage!({ data: payload });
  return posted as unknown as Record<string, unknown>;
}

test('scriptSandbox emit(): 只允许向自身或已连线的下游控件发消息，禁止向上游/无关卡片回信', async () => {
  const childEntity = { id: 'child', title: '孩子', label: '孩子', body: '', x: 0, y: 0, width: 200, height: 120, color: '#000', vars: {} };
  const parentEntity = { id: 'parent', title: '主卡', label: '主卡', body: '', x: 0, y: 0, width: 200, height: 120, color: '#000', vars: {} };
  const res = await runWorkerBootstrapInNode({
    code: `
      on('up', async () => { vars.upRes = await emit('parent', 'childReply', { text: 'hi' }); });
      on('down', async () => { vars.downRes = await emit('grand', 'ping', { text: 'ok' }); });
    `,
    initialVars: {},
    selfEntity: childEntity,
    peers: { child: childEntity },
    edges: [
      { id: 'e1', source: 'parent', target: 'child', sourceHandle: 'out-1', targetHandle: 'in-1' },
      { id: 'e2', source: 'child', target: 'grand', sourceHandle: 'out-1', targetHandle: 'in-1' },
    ],
    trigger: { kind: 'click', buttonId: 'up' },
  });
  assert.equal(res.ok, true);
  assert.equal((res.emitOps as unknown[]).length, 0, '向上游 parent 回信必须被拦截');
  assert.equal(((res.updatedVars as Record<string, unknown>).upRes as { ok: boolean }).ok, false);

  const res2 = await runWorkerBootstrapInNode({
    code: `on('down', async () => { vars.downRes = await emit('grand', 'ping', { text: 'ok' }); });`,
    initialVars: {},
    selfEntity: childEntity,
    peers: { child: childEntity, parent: parentEntity },
    edges: [
      { id: 'e1', source: 'parent', target: 'child', sourceHandle: 'out-1', targetHandle: 'in-1' },
      { id: 'e2', source: 'child', target: 'grand', sourceHandle: 'out-1', targetHandle: 'in-1' },
    ],
    trigger: { kind: 'click', buttonId: 'down' },
  });
  assert.equal(res2.ok, true);
  assert.equal((res2.emitOps as unknown[]).length, 1, '沿出口连线发给下游 grand 应放行');
  assert.equal(((res2.updatedVars as Record<string, unknown>).downRes as { ok: boolean }).ok, true);
});