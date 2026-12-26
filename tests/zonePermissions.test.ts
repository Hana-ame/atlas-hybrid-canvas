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
import { validateScriptSyntax } from '../src/core/scriptSandbox.ts';
import { attachRoomServer } from '../server/roomServer.ts';
import type { CanvasAnnotation } from '../src/core/types.ts';

async function runTemplateScript(
  code: string,
  initialVars: Record<string, unknown>,
  edges: Array<{ id: string; source: string; target: string; sourceHandle: string; targetHandle: string; name?: string }> = [],
  trigger: Record<string, unknown> = { kind: 'render' }
): Promise<Record<string, any>> {
  const src = fs.readFileSync(new URL('../src/core/scriptSandbox.ts', import.meta.url), 'utf8');
  const m = src.match(/export function buildWidgetScriptBootstrapCode\(\): string \{\r?\n  return `([\s\S]*?)`;\r?\n\}/);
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
  const nodeInside = { x: 100, y: 100, width: 200, height: 120, parentZoneId: 'zone-a' };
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

  const wsAlice = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/acl-zone?cid=alice`);
  const wsBob = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/acl-zone?cid=bob`);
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
          parentZoneId: 'zone-locked',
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

    // Alice（分区写权限用户）在锁定区内创建节点、区外创建节点并建立连线
    const waitForWsError = (ws: WebSocket, keyword: string) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting error: ${keyword}`)), 3000);
        const onMsg = (buf: WebSocket.RawData) => {
          const m = JSON.parse(buf.toString('utf8'));
          if (m.t === 'error' && String(m.error).includes(keyword)) {
            clearTimeout(timer);
            ws.off('message', onMsg);
            resolve(m);
          }
        };
        ws.on('message', onMsg);
      });

    wsAlice.send(JSON.stringify({
      t: 'upsert_node',
      node: { id: 'node-in-zone-alice', parentZoneId: 'zone-locked', x: 60, y: 60, width: 120, height: 80, title: '区内节点', body: '', defaultVars: {}, rev: 1, cid: 'alice' },
    }));
    wsAlice.send(JSON.stringify({
      t: 'upsert_node',
      node: { id: 'node-outside', x: 900, y: 900, width: 120, height: 80, title: '区外节点', body: '', defaultVars: {}, rev: 1, cid: 'alice' },
    }));
    await new Promise((r) => setTimeout(r, 80));

    // Bob 尝试新建一条连接到锁定区节点的连线 -> 必须被拒
    const edgeUpsertErr = waitForWsError(wsBob, '连线端点');
    wsBob.send(JSON.stringify({
      t: 'upsert_edge',
      edge: { id: 'edge-bob-bypass', source: 'node-in-zone-alice', target: 'node-outside', sourceHandle: 'out', targetHandle: 'in', rev: 1, cid: 'bob' },
    }));
    assert.match((await edgeUpsertErr).error, /写锁保护的分区/);

    // Alice 建立合法连线后，Bob 尝试删除它 -> 同样必须被拒
    wsAlice.send(JSON.stringify({
      t: 'upsert_edge',
      edge: { id: 'edge-locked-zone', source: 'node-in-zone-alice', target: 'node-outside', sourceHandle: 'out', targetHandle: 'in', rev: 1, cid: 'alice' },
    }));
    await new Promise((r) => setTimeout(r, 80));
    const edgeDeleteErr = waitForWsError(wsBob, '无权删除此连线');
    wsBob.send(JSON.stringify({ t: 'delete_edge', id: 'edge-locked-zone', rev: 2, cid: 'bob' }));
    assert.match((await edgeDeleteErr).error, /连线端点位于受写锁保护的分区/);
  } finally {
    wsAlice.terminate();
    wsBob.terminate();
  }
});

test('JS / Fetch / Git 统一合并为零脚本纯组件 tpl-js-node 执行卡，移除独立冗余模板', () => {
  for (const removedId of ['tpl-elyfn-runner', 'tpl-fetch', 'tpl-git-gateway', 'tpl-api-poller', 'tpl-watch-ci-dispatch', 'tpl-mail-hub', 'tpl-mail-filter', 'tpl-watch-canvas-tasks']) {
    assert.equal(BUILTIN_TEMPLATES.some((t) => t.id === removedId), false, `${removedId} 应已移除`);
  }
  const execTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-js-node');
  assert.ok(execTpl, '应存在统一执行卡 tpl-js-node');
  assert.equal(execTpl.nodePreset?.script, undefined, 'tpl-js-node 应零脚本，完全由纯组件 + fnPath 驱动');
});

test('2D Pad 作为卡片内组件（非独立模板），且 seed 示例在 press / release 时写入 out 边通道', async () => {
  assert.equal(BUILTIN_TEMPLATES.some((t) => t.id === 'tpl-pad2d-node'), false);
  const { createSeedBlueprint } = await import('../src/core/templates/seedBlueprint.ts');
  const padNode = createSeedBlueprint().nodes['demo-pad2d-node'];
  assert.ok(padNode?.script);
  const edges = [{ id: 'e-pad-out', source: 'n1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1', name: 'xy' }];

  const pressRes = await runTemplateScript(
    padNode.script,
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
    padNode.script,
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

test('函数执行卡由纯输入框+按钮组件拼装，零脚本、零内置轮询，执行按钮统一走 fnPath + autoRunOnChange', () => {
  for (const removedId of ['tpl-semantic-source', 'tpl-edge-channel-demo', 'tpl-fan-out', 'tpl-fan-in', 'tpl-api-poller', 'tpl-fetch', 'tpl-git-gateway']) {
    assert.equal(BUILTIN_TEMPLATES.some((t) => t.id === removedId), false, `${removedId} 应已移除`);
  }
  const execTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-js-node');
  assert.ok(execTpl?.nodePreset, '应存在函数执行卡 tpl-js-node');
  assert.equal(execTpl.nodePreset.script, undefined, '函数执行卡不应挂 node.script');
  const defaultContents = (execTpl.nodePreset.defaultVars as any)?.contents ?? [];
  const flatBlocks = defaultContents.flat();
  assert.ok(flatBlocks.some((b: any) => b.type === 'textarea' && b.bind === 'input'), '应由 textarea 拼装输入');
  assert.ok(
    flatBlocks.some(
      (b: any) =>
        b.type === 'button' &&
        b.fnPath === '/fn/atlas-canvas/smoke' &&
        b.autoRunOnChange === true
    ),
    '执行按钮应统一走 fnPath 且开启 autoRunOnChange'
  );
  assert.equal(flatBlocks.some((b: any) => b.type === 'api_poller' || b.type === 'git_gateway'), false, '不应内嵌轮询器或黑盒控件');
});

test('全部 11 张内置模板 100% 零脚本，定时触发器卡内置 timer 组件与 trigger 输出口', () => {
  assert.equal(BUILTIN_TEMPLATES.length, 11);
  for (const tpl of BUILTIN_TEMPLATES) {
    assert.equal(tpl.nodePreset?.script, undefined, `${tpl.id} 不应携带 node.script`);
  }
  const timerTpl = BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-timer-trigger');
  assert.ok(timerTpl?.nodePreset, '应存在定时触发器卡 tpl-timer-trigger');
  const contents = (timerTpl.nodePreset.defaultVars as any)?.contents ?? [];
  assert.ok(contents.some((b: any) => b.type === 'timer'), '应包含 timer 定时组件');
  assert.equal(timerTpl.nodePreset.outputPorts?.[0]?.label, 'trigger');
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
