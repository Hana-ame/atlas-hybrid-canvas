import test from 'node:test';
import assert from 'node:assert/strict';
import { runWidgetFnOnPiRunner } from '../src/core/runtime/backendScriptClient.ts';
import type { PeerWidgetSnapshot } from '../src/core/runtime/scriptSandboxTypes.ts';

function makeEntity(id: string, vars: Record<string, unknown>): PeerWidgetSnapshot {
  return { id, title: '测试卡片', label: '测试', body: '', x: 0, y: 0, width: 200, height: 120, color: '#000', vars };
}

test('回声类 /fn 连续点击时请求体不因旧 fnResult 递归嵌套而膨胀', async () => {
  const originalFetch = globalThis.fetch;
  const bodySizes: number[] = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const raw = String(init?.body ?? '');
    bodySizes.push(raw.length);
    const parsed = JSON.parse(raw);
    // 与 atlas-canvas/smoke.js 相同：把整个入参原样作为 result 返回
    return new Response(JSON.stringify({ ok: true, result: parsed }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    let vars: Record<string, unknown> = {
      value: 1,
      contents: [{ type: 'text', text: '卡片内容' }],
    };
    let entity = makeEntity('node-test', vars);

    for (let i = 0; i < 8; i++) {
      const res = await runWidgetFnOnPiRunner({
        fnPath: '/fn/atlas-canvas/smoke',
        nodeId: 'node-test',
        vars,
        selfEntity: entity,
        peers: { 'node-test': entity },
        edges: [],
      });
      assert.equal(res?.ok, true);
      vars = res!.updatedVars;
      entity = makeEntity('node-test', vars);
    }

    assert.equal(bodySizes.length, 8);
    const firstSize = bodySizes[0];
    for (const size of bodySizes) {
      assert.ok(
        size < firstSize * 2,
        `请求体应保持稳定，首份 ${firstSize} 字节，实际出现 ${size} 字节`
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('发送前剔除旧 fnResult，返回结果再次回显也不会把它带回本地变量', async () => {
  const originalFetch = globalThis.fetch;
  const capturedBodies: Array<Record<string, any>> = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? '{}'));
    capturedBodies.push(parsed);
    return new Response(JSON.stringify({ ok: true, result: parsed }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const staleLike = { nested: 'x'.repeat(400_000) };
    const vars = { value: 1, fnResult: staleLike };
    const entity = makeEntity('node-test', vars);
    const res = await runWidgetFnOnPiRunner({
      fnPath: '/fn/atlas-canvas/smoke',
      nodeId: 'node-test',
      vars,
      selfEntity: entity,
      peers: { 'node-test': entity },
      edges: [],
    });

    assert.equal(res?.ok, true);
    const body = capturedBodies[0];
    assert.equal('fnResult' in body.vars, false);
    assert.equal('fnResult' in body.selfEntity.vars, false);
    assert.equal('fnResult' in body.peers['node-test'].vars, false);
    assert.ok(JSON.stringify(body).length < 2000, '旧 fnResult 不应进入请求体');
    assert.ok(JSON.stringify(res!.updatedVars).length < 2000, '旧 fnResult 不应被回声带回新变量');
    assert.equal(res!.updatedVars.value, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('单卡负载仅携带直接邻居快照，剔除无关卡片与邻居旧 fnResult', async () => {
  const originalFetch = globalThis.fetch;
  const capturedBodies: Array<Record<string, any>> = [];
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
    return new Response(JSON.stringify({ ok: true, updatedVars: {} }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const self = makeEntity('node-self', { value: 1 });
    const upstream = makeEntity('node-up', { value: 60, scale: 1.5, fnResult: { huge: 'x'.repeat(400_000) } });
    const unrelated = makeEntity('node-far', { secret: 'must-not-be-sent' });
    const res = await runWidgetFnOnPiRunner({
      fnPath: '/fn/atlas-canvas/neighbor',
      nodeId: 'node-self',
      vars: { value: 1 },
      selfEntity: self,
      peers: { 'node-self': self, 'node-up': upstream, 'node-far': unrelated },
      edges: [
        { id: 'e1', source: 'node-up', target: 'node-self', targetHandle: 'in-1' },
        { id: 'e2', source: 'node-far', target: 'node-far2', targetHandle: 'in-1' },
      ] as any,
    });
    assert.equal(res?.ok, true);
    const body = capturedBodies[0];
    assert.equal(body.peers['node-up'].vars.value, 60);
    assert.equal('fnResult' in body.peers['node-up'].vars, false);
    assert.equal('node-far' in body.peers, false);
    assert.equal(body.edges.length, 1);
    assert.ok(JSON.stringify(body).length < 3000, '直接邻居方案不应重新带入大负载');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('varsComplete=true 的控件脚本响应整体替换旧 vars，允许 delete 重置字段', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        ok: true,
        varsComplete: true,
        updatedVars: { modeIdx: 0, expanded: false, titleDraft: '', contents: [{ type: 'text', text: '已重置' }] },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  try {
    const vars = {
      modeIdx: 2,
      expanded: true,
      title: '终端模式',
      type: 'TERM',
      color: '#1E293B',
      width: 480,
      height: 270,
      pos: { x: 1040, y: 1005 },
      contents: [],
    };
    const entity = makeEntity('node-reset', vars);
    const res = await runWidgetFnOnPiRunner({
      fnPath: '/fn/atlas-canvas/reset-check',
      nodeId: 'node-reset',
      vars,
      selfEntity: entity,
      peers: { 'node-reset': entity },
      edges: [],
    });
    assert.equal(res?.ok, true);
    assert.equal('title' in res!.updatedVars, false, '旧 title 不应被 fallback 合并回来');
    assert.equal('type' in res!.updatedVars, false);
    assert.equal('color' in res!.updatedVars, false);
    assert.equal('width' in res!.updatedVars, false);
    assert.equal('height' in res!.updatedVars, false);
    assert.equal('pos' in res!.updatedVars, false);
    assert.equal((res!.updatedVars.contents as Array<{ text?: string }>)[0]?.text, '已重置');
  } finally {
    globalThis.fetch = originalFetch;
  }
});