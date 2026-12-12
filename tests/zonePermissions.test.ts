import { planLiveVarPropagation } from '../src/core/graph/widgetScriptGraph';
import { resolveEffectiveNodes } from '../src/core/sync/layeredStore';
/**
 * @file tests/zonePermissions.test.ts
 * @description 验证：
 * 1. 画布分区分用户 read / write / run 权限锁评估（含 admin 特权、重叠分区交集）
 * 2. RoomServer WS 端强制拦截无 write 权限用户的 upsert_node / delete_node
 * 3. 删除 elyfn 卡片后，保留 tpl-fetch 通用 HTTP 调用卡
 * 4. 2D Pad press / release 触发事件写 out 边通道
 * 5. Fan-Out / Fan-In 支持自定义 JS 代码，按钮仅作填入代码模板
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import WebSocket from 'ws';
import { evaluateZoneAccess } from '../src/core/graph/zonePermissions.ts';
import { BUILTIN_TEMPLATES } from '../src/core/templates/widgetTemplates.ts';
import { validateScriptSafety, validateScriptSyntax } from '../src/core/scriptSandbox.ts';
import { attachRoomServer } from '../server/roomServer.ts';
import type { CanvasAnnotation } from '../src/core/types.ts';

async function runTemplateScript(
  code: string,
  initialVars: Record<string, unknown>,
  edges: Array<{ id: string; source: string; target: string; sourceHandle: string; targetHandle: string; name?: string }> = [],
  trigger: Record<string, unknown> = { kind: 'render' }
): Promise<Record<string, any>> {
  const src = fs.readFileSync(new URL('../src/core/scriptSandbox.ts', import.meta.url), 'utf8');
  const m = src.match(/const workerBootstrap = `([\s\S]*?)`;\r?\n\r?\n  return executeBootstrapInSandboxedIframe/);
  assert.ok(m);
  let posted: Record<string, any> | null = null;
  const mockSelf: any = { postMessage: (msg: any) => { posted = msg; } };
  new Function('self', m[1])(mockSelf);
  await mockSelf.onmessage({
    data: {
      code,
      initialVars,
      selfEntity: { id: 'n1', title: 'n1', label: 'n1', body: '', x: 0, y: 0, width: 320, height: 240, color: '#0EA5E9', vars: initialVars },
      peers: {},
      edges,
      trigger,
    },
  });
  assert.ok(posted);
  return posted;
}

test('画布分区分 user 加 read / write / run 锁：按用户精准评估且 admin 始终放行', () => {
  const zoneA: CanvasAnnotation = {
    id: 'zone-a',
    kind: 'text',
    x: 0,
    y: 0,
    width: 500,
    height: 400,
    text: '核心算法区',
    fontSize: 16,
    color: '#111',
    nonInteractive: false,
    rev: 1,
    cid: 'admin',
    acl: {
      default: { read: true, write: false, run: false },
      users: {
        alice: { read: true, write: true, run: true },
        bob: { read: true, write: false, run: true },
        guest: { read: false, write: false, run: false },
      },
    },
  };
  const nodeInside = { x: 100, y: 100, width: 200, height: 120 };
  const nodeOutside = { x: 800, y: 800, width: 200, height: 120 };

  const alice = evaluateZoneAccess(nodeInside, { 'zone-a': zoneA }, { actor: 'alice', role: 'member' });
  assert.deepEqual({ r: alice.canRead, w: alice.canWrite, x: alice.canRun }, { r: true, w: true, x: true });

  const bob = evaluateZoneAccess(nodeInside, { 'zone-a': zoneA }, { actor: 'bob', role: 'member' });
  assert.deepEqual({ r: bob.canRead, w: bob.canWrite, x: bob.canRun }, { r: true, w: false, x: true });

  const guest = evaluateZoneAccess(nodeInside, { 'zone-a': zoneA }, { actor: 'guest', role: 'guest' });
  assert.deepEqual({ r: guest.canRead, w: guest.canWrite, x: guest.canRun }, { r: false, w: false, x: false });

  const admin = evaluateZoneAccess(nodeInside, { 'zone-a': zoneA }, { actor: 'root', role: 'admin' });
  assert.deepEqual({ r: admin.canRead, w: admin.canWrite, x: admin.canRun }, { r: true, w: true, x: true });

  // 分区外节点不受限制
  const outside = evaluateZoneAccess(nodeOutside, { 'zone-a': zoneA }, { actor: 'guest', role: 'guest' });
  assert.equal(outside.canRead && outside.canWrite && outside.canRun, true);
});

test('RoomServer WS 强制拦截无分区 write 权限的用户修改节点', async (t) => {
  const server = http.createServer();
  const handle = attachRoomServer(server);
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  t.after(async () => {
    handle.close();
    server.closeAllConnections?.();
    await new Promise<void>((res) => server.close(() => res()));
  });

  const wsAlice = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?room=acl-zone&cid=alice`);
  const wsBob = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?room=acl-zone&cid=bob`);
  try {
    await Promise.all([
      new Promise<void>((res, rej) => { wsAlice.once('open', () => res()); wsAlice.once('error', rej); }),
      new Promise<void>((res, rej) => { wsBob.once('open', () => res()); wsBob.once('error', rej); }),
    ]);

    // Alice 创建一个仅允许 alice 写入的分区
    wsAlice.send(
      JSON.stringify({
        t: 'upsert_ann',
        annotation: {
          id: 'zone-locked',
          kind: 'text',
          x: 0,
          y: 0,
          width: 400,
          height: 400,
          text: '锁定区',
          fontSize: 14,
          color: '#000',
          nonInteractive: false,
          acl: { default: { write: false }, users: { alice: { write: true } } },
          rev: 1,
          cid: 'alice',
        },
      })
    );
    await new Promise((r) => setTimeout(r, 60));

    // Bob 尝试在该分区内写入节点 -> 必须收到写锁拒绝 error
    const errPromise = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting zone write lock error')), 3000);
      wsBob.on('message', (buf) => {
        const msg = JSON.parse(buf.toString('utf8'));
        if (msg.t === 'error' && String(msg.error).includes('write lock')) {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });

    wsBob.send(
      JSON.stringify({
        t: 'upsert_node',
        node: {
          id: 'node-in-zone',
          x: 50,
          y: 50,
          width: 120,
          height: 80,
          title: '非法写入',
          body: '',
          defaultVars: {},
          rev: 1,
          cid: 'bob',
        },
      })
    );
    const errMsg = await errPromise;
    assert.match(errMsg.error, /write lock/);
  } finally {
    wsAlice.terminate();
    wsBob.terminate();
  }
});

test('已彻底移除 tpl-elyfn-runner，保留通用 tpl-fetch 卡片', () => {
  assert.equal(BUILTIN_TEMPLATES.some((t) => t.id === 'tpl-elyfn-runner'), false);
  const fetchTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-fetch');
  assert.ok(fetchTpl, '应存在 tpl-fetch 卡片');
  assert.equal(validateScriptSafety(fetchTpl.nodePreset?.script ?? '').ok, true);
  assert.equal(validateScriptSyntax(fetchTpl.nodePreset?.script ?? '').ok, true);
});

test('2D Pad 卡片在 press / release 时触发事件并写入 out 边通道', async () => {
  const padTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-pad2d-node');
  assert.ok(padTpl?.nodePreset?.script);
  const edges = [{ id: 'e-pad-out', source: 'n1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1', name: 'xy' }];

  const pressRes = await runTemplateScript(
    padTpl.nodePreset.script,
    { padX: 42, padY: -18, padEvent: 'idle', padPressed: false },
    edges,
    { kind: 'click', buttonId: 'xyPad:press' }
  );
  assert.equal(pressRes.ok, true, pressRes.error);
  const pressOp = (pressRes.edgeOps as any[]).find((op) => op.edgeId === 'e-pad-out');
  assert.ok(pressOp);
  assert.equal(pressOp.flag, true);
  assert.deepEqual(pressOp.msg, { event: 'press', x: 42, y: -18, pressed: true });

  const relRes = await runTemplateScript(
    padTpl.nodePreset.script,
    { padX: 42, padY: -18, padEvent: 'press', padPressed: true },
    edges,
    { kind: 'click', buttonId: 'xyPad:release' }
  );
  assert.equal(relRes.ok, true, relRes.error);
  const relOp = (relRes.edgeOps as any[]).find((op) => op.edgeId === 'e-pad-out');
  assert.ok(relOp);
  assert.equal(relOp.flag, false);
  assert.deepEqual(relOp.msg, { event: 'release', x: 42, y: -18, pressed: false });
});

test('移除测试专用卡（semantic-source / edge-channel-demo / fan-out / fan-in），统一由通用 JS 节点卡 tpl-js-node 实现', async () => {
  for (const removedId of ['tpl-semantic-source', 'tpl-edge-channel-demo', 'tpl-fan-out', 'tpl-fan-in']) {
    assert.equal(BUILTIN_TEMPLATES.some((t) => t.id === removedId), false, `${removedId} 应已移除`);
  }
  const jsTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-js-node');
  assert.ok(jsTpl?.nodePreset?.script, '应存在通用 JS 节点卡 tpl-js-node');

  // 1→N 分发自定义 JS
  const foRes = await runTemplateScript(jsTpl.nodePreset.script, {
    '入口1': 5,
    code: 'return [num + 1, num * num, "v=" + num];',
  });
  assert.equal(foRes.ok, true, foRes.error);
  assert.equal(foRes.updatedVars['出口1'], 6);
  assert.equal(foRes.updatedVars['出口2'], 25);
  assert.equal(foRes.updatedVars['出口3'], 'v=5');

  // 点击「N→1 均值」按钮仅修改 vars.code 为模板代码
  const avgClick = await runTemplateScript(
    jsTpl.nodePreset.script,
    { '入口1': 10, '入口2': 20, code: 'return 0;' },
    [],
    { kind: 'click', buttonId: 'tpl_avg' }
  );
  assert.equal(avgClick.ok, true, avgClick.error);
  assert.match(String(avgClick.updatedVars.code), /nums\.length/);

  // N→1 自定义 JS 乘积聚合
  const fiCustom = await runTemplateScript(jsTpl.nodePreset.script, {
    '入口1': 3,
    '入口2': 4,
    '入口3': 5,
    code: 'return nums.reduce((a, b) => a * b, 1);',
  });
  assert.equal(fiCustom.ok, true, fiCustom.error);
  assert.equal(fiCustom.updatedVars['出口1'], 60);
});

test('API 轮询抓取器已整合进 tpl-fetch，移除独立 tpl-api-poller', async () => {
  assert.equal(BUILTIN_TEMPLATES.some((t) => t.id === 'tpl-api-poller'), false);
  const fetchTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-fetch');
  assert.ok(fetchTpl?.nodePreset?.script);
  assert.ok('pollIntervalSec' in (fetchTpl.nodePreset.defaultVars || {}));
  assert.ok('pollEnabled' in (fetchTpl.nodePreset.defaultVars || {}));
  const res = await runTemplateScript(
    fetchTpl.nodePreset.script,
    { ...fetchTpl.nodePreset.defaultVars, pollLastValue: '{"ok":true}', pollEnabled: true, pollStatus: '200' },
    [{ id: 'e-fetch', source: 'n1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1' }]
  );
  assert.equal(res.ok, true, res.error);
  assert.equal(res.updatedVars['out-1'], '{"ok":true}');
});

test('git-gateway 仓库看板已合并 CI 失败巡检，移除独立 tpl-watch-ci-dispatch', async () => {
  assert.equal(BUILTIN_TEMPLATES.some((t) => t.id === 'tpl-watch-ci-dispatch'), false);
  const gitTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-git-gateway');
  assert.ok(gitTpl?.nodePreset?.script);
  const res = await runTemplateScript(
    gitTpl.nodePreset.script,
    { ...gitTpl.nodePreset.defaultVars, gitRepo: 'org/demo', gitCiFailureLog: 'Error: unit test failed on line 42' },
    [{ id: 'e-git', source: 'n1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1' }]
  );
  assert.equal(res.ok, true, res.error);
  assert.match(String(res.updatedVars['out-1']), /org\/demo/);
  assert.match(String(res.updatedVars['out-1']), /CI 失败/);
  const op = (res.edgeOps as any[]).find((o) => o.edgeId === 'e-git');
  assert.equal(op?.color, '#DC2626');
});

test('待办外置记忆卡 (tpl-watch-canvas-tasks)：in 接 Agent 输出合并去重，out 回灌 Agent 输入', async () => {
  const memTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-watch-canvas-tasks');
  assert.ok(memTpl?.nodePreset?.script);
  assert.equal(memTpl.nodePreset.inputPorts?.[0]?.label, 'agent_out');
  assert.equal(memTpl.nodePreset.outputPorts?.[0]?.label, 'agent_in');
  const res = await runTemplateScript(
    memTpl.nodePreset.script,
    {
      memTodo: '- [ ] 任务A\n- [ ] 任务B',
      lastAgentSig: '',
      dispatchedSig: '',
    },
    [
      { id: 'e-in', source: 'agent', target: 'n1', sourceHandle: 'out-1', targetHandle: 'in-1', msg: '已完成：\n- [x] 任务A\n新增：\n- [ ] 任务C' },
      { id: 'e-out', source: 'n1', target: 'agent', sourceHandle: 'out-1', targetHandle: 'in-1' },
    ]
  );
  assert.equal(res.ok, true, res.error);
  assert.equal(res.updatedVars.pendingCount, 2);
  assert.equal(res.updatedVars.doneCount, 1);
  assert.match(String(res.updatedVars.memTodo), /- \[x\] 任务A/);
  assert.match(String(res.updatedVars.memTodo), /- \[ \] 任务B/);
  assert.match(String(res.updatedVars.memTodo), /- \[ \] 任务C/);
  assert.match(String(res.updatedVars['out-1']), /任务B/);
  assert.match(String(res.updatedVars['out-1']), /任务C/);
  assert.doesNotMatch(String(res.updatedVars['out-1']), /任务A/);
});

test('数据锁 dataLocked 与 UI 锁 locked 独立：支持 vars.dataLocked 代码开关且阻止上游传播覆写', () => {
  const base = {
    nodes: {
      src: { id: 'src', title: '源', body: '', x: 0, y: 0, width: 200, height: 120, color: '#000', outputPorts: [{ id: 'out-1', label: '出口1' }], defaultVars: { '出口1': 1 }, rev: 1, cid: 'u' },
      dst: { id: 'dst', title: '目标', body: '', x: 300, y: 0, width: 200, height: 120, color: '#000', inputPorts: [{ id: 'in-1', label: '入口1' }], defaultVars: { '入口1': 99 }, rev: 1, cid: 'u' },
    },
    edges: {
      e1: { id: 'e1', source: 'src', target: 'dst', sourceHandle: 'out-1', targetHandle: 'in-1', rev: 1, cid: 'u' },
    },
    annotations: {},
  };
  const overlay = {
    nodePatches: {},
    runtimeVars: { dst: { '入口1': 99, dataLocked: true } },
    edgeRuntime: {},
    annotationOverrides: {},
  };
  const effective = resolveEffectiveNodes(base as any, overlay as any);
  // 通过 vars.dataLocked = true 开启数据锁，UI 锁 locked 仍为假
  assert.equal(effective.dst.dataLocked, true);
  assert.equal(Boolean(effective.dst.locked), false);

  // 上游源变化时，planLiveVarPropagation 不得覆写 dataLocked 目标节点
  const plan = planLiveVarPropagation('src', { '出口1': 42 }, effective, base.edges as any, overlay.runtimeVars);
  assert.equal(plan.mergedTargetVars.dst, undefined);
  assert.equal(plan.downstreamNodeIds.includes('dst'), false);
});
