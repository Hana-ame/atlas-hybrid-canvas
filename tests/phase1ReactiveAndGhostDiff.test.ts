import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import {
  isNodeOutputPinned,
  markTaskNodesStale,
  planReactivePropagation,
  resolveNodeComputeMode,
  resolvePinnedOutputValue,
} from '../src/core/graph/reactiveGraph.ts';
import {
  canMutateZoneAnnotation,
  evaluateZoneAccess,
  findAclZonesForNode,
  getZoneChildNodeIds,
} from '../src/core/graph/zonePermissions.ts';
import { computeBlueprintGhostDiff } from '../src/core/runtime/ghostDiff.ts';
import { buildGhostOverlayEdges, buildGhostOverlayNodes } from '../src/core/runtime/ghostDiffOverlayBuilder.ts';
import { applyAgentOperations, getAgentToolSchema, listAgentTemplates, summarizeBlueprintForAgent } from '../src/core/runtime/agentOps.ts';
import { createCanvasStore } from '../src/store/canvasStore.ts';
import { registerAgentRoutes } from '../server/routes/agentRoutes.ts';
import { createRoomBlueprintStoreRegistry } from '../server/storage/fileStore.ts';
import type { BlueprintEdge, BlueprintNode, CanvasAnnotation } from '../src/core/types.ts';

function makeNode(id: string, overrides: Partial<BlueprintNode> = {}): BlueprintNode {
  return {
    id,
    x: 0,
    y: 0,
    width: 240,
    height: 160,
    title: id,
    body: '',
    color: '#ffffff',
    defaultVars: {},
    rev: 1,
    cid: 'test',
    ...overrides,
  };
}

function makeEdge(id: string, source: string, target: string): BlueprintEdge {
  return {
    id,
    source,
    target,
    rev: 1,
    cid: 'test',
  };
}

test('planReactivePropagation separates reactive recomputes, task stale markers, and pinned snapshots', () => {
  const nodes: Record<string, BlueprintNode> = {
    src: makeNode('src', { computeMode: 'reactive' }),
    calc: makeNode('calc', { computeMode: 'reactive' }),
    heavyTask: makeNode('heavyTask', { computeMode: 'task' }),
    afterTask: makeNode('afterTask', { computeMode: 'reactive' }),
    frozen: makeNode('frozen', { dataLocked: true, defaultVars: { out: 42 } }),
    pinned: makeNode('pinned', { pinnedOutputs: { result: 'snap-v1' } }),
    afterFrozen: makeNode('afterFrozen', { computeMode: 'reactive' }),
  };
  const edges: Record<string, BlueprintEdge> = {
    e1: makeEdge('e1', 'src', 'calc'),
    e2: makeEdge('e2', 'calc', 'heavyTask'),
    e3: makeEdge('e3', 'heavyTask', 'afterTask'),
    e4: makeEdge('e4', 'src', 'frozen'),
    e5: makeEdge('e5', 'frozen', 'afterFrozen'),
    e6: makeEdge('e6', 'calc', 'pinned'),
  };

  const plan = planReactivePropagation(nodes, edges, 'src');
  assert.equal(plan.cycleDetected, false);
  assert.deepEqual(plan.recomputeNodeIds, ['calc']);
  assert.deepEqual(plan.staleNodeIds, ['heavyTask']);
  assert.deepEqual(plan.blockedByPinIds.sort(), ['frozen', 'pinned']);
  assert.equal(plan.recomputeNodeIds.includes('afterTask'), false, 'task node stops auto downstream propagation');
  assert.equal(plan.recomputeNodeIds.includes('afterFrozen'), false, 'pinned/locked node stops propagation');

  assert.equal(isNodeOutputPinned(nodes.frozen), true);
  assert.deepEqual(resolvePinnedOutputValue(nodes.frozen, 'out'), { pinned: true, value: 42 });
  assert.deepEqual(resolvePinnedOutputValue(nodes.pinned, 'result'), { pinned: true, value: 'snap-v1' });
  assert.equal(resolveNodeComputeMode(makeNode('wf', { workflow: { status: 'IDLE' } })), 'task');

  const updated = markTaskNodesStale(nodes, plan.staleNodeIds);
  assert.equal(updated.heavyTask.stale, true);
  assert.equal(updated.calc.stale, undefined);
});

test('planReactivePropagation detects cycles and aborts cleanly', () => {
  const nodes: Record<string, BlueprintNode> = {
    a: makeNode('a'),
    b: makeNode('b'),
    c: makeNode('c'),
  };
  const edges: Record<string, BlueprintEdge> = {
    e1: makeEdge('e1', 'a', 'b'),
    e2: makeEdge('e2', 'b', 'c'),
    e3: makeEdge('e3', 'c', 'a'),
  };
  const plan = planReactivePropagation(nodes, edges, 'a');
  assert.equal(plan.cycleDetected, true);
  assert.deepEqual(plan.recomputeNodeIds, []);
  assert.deepEqual(plan.staleNodeIds, []);
});

test('explicit parentZoneId enforces container ACL even when node coordinates are outside zone rect', () => {
  const zone: CanvasAnnotation = {
    id: 'zone-sec',
    kind: 'text',
    x: 0,
    y: 0,
    width: 300,
    height: 300,
    text: '核心审批区',
    acl: {
      default: { read: true, write: false, run: false },
      users: {
        alice: { read: true, write: true, run: true },
      },
    },
    rev: 1,
    cid: 'admin',
  };

  // 节点坐标已移到 (2000, 2000) 远离分区矩形，但 parentZoneId 仍指向 zone-sec
  const explicitChild = makeNode('n-explicit', { x: 2000, y: 2000, parentZoneId: 'zone-sec' });
  const legacyInside = makeNode('n-legacy', { x: 50, y: 50 });
  const outsideUnbound = makeNode('n-free', { x: 2000, y: 2000 });

  assert.equal(findAclZonesForNode(explicitChild, { [zone.id]: zone }).length, 1);
  assert.deepEqual(getZoneChildNodeIds('zone-sec', { a: explicitChild, b: legacyInside, c: outsideUnbound }), ['n-explicit']);

  const guestOnExplicit = evaluateZoneAccess(explicitChild, { [zone.id]: zone }, { actor: 'bob', role: 'member' });
  assert.equal(guestOnExplicit.canWrite, false);
  assert.equal(guestOnExplicit.canRun, false);
  assert.equal(guestOnExplicit.canRead, true);

  const aliceOnExplicit = evaluateZoneAccess(explicitChild, { [zone.id]: zone }, { actor: 'alice', role: 'member' });
  assert.equal(aliceOnExplicit.canWrite, true);
  assert.equal(aliceOnExplicit.canRun, true);

  const guestOnLegacy = evaluateZoneAccess(legacyInside, { [zone.id]: zone }, { actor: 'bob', role: 'member' });
  assert.equal(guestOnLegacy.canWrite, false);

  assert.equal(canMutateZoneAnnotation(zone, { actor: 'bob', role: 'member' }), false);
  assert.equal(canMutateZoneAnnotation(zone, { actor: 'alice', role: 'member' }), true);
  assert.equal(canMutateZoneAnnotation(zone, { actor: 'root', role: 'admin' }), true);
});

test('computeBlueprintGhostDiff calculates added, updated, removed nodes and edges accurately', () => {
  const initRes = applyAgentOperations(null, [
    { op: 'create_widget', id: 'w1', title: '原始卡片', defaultVars: { count: 1 } },
    { op: 'create_widget', id: 'w2', title: '待删卡片' },
  ]);
  assert.equal(initRes.ok, true);
  if (!initRes.ok) return;

  const ops = [
    { op: 'update_widget', id: 'w1', title: '更新后卡片', defaultVars: { count: 2 } },
    { op: 'delete_widget', id: 'w2' },
    { op: 'create_widget', id: 'w3', title: '新增卡片' },
    { op: 'connect_edge', id: 'e1', source: 'w1', target: 'w3', label: '触发' },
  ];
  const nextRes = applyAgentOperations(initRes.blueprint, ops);
  assert.equal(nextRes.ok, true);
  if (!nextRes.ok) return;

  const diff = computeBlueprintGhostDiff(initRes.blueprint, nextRes.blueprint, 5, '智能体提案', ops);
  assert.equal(diff.baseRevision, 5);
  assert.equal(diff.addedNodes.length, 1);
  assert.equal(diff.addedNodes[0].id, 'w3');
  assert.equal(diff.updatedNodes.length, 1);
  assert.equal(diff.updatedNodes[0].id, 'w1');
  assert.ok(diff.updatedNodes[0].changedFields?.includes('title'));
  assert.ok(diff.updatedNodes[0].changedFields?.includes('defaultVars'));
  assert.deepEqual(diff.removedNodeIds, ['w2']);
  assert.equal(diff.addedEdges.length, 1);
  assert.equal(diff.addedEdges[0].id, 'e1');
  assert.equal(diff.totalChanges, 4);
  assert.equal(diff.pendingOps?.length, 4);
});

test('canvasStore manages workspaceView and ghostDiff transitions cleanly', () => {
  const store = createCanvasStore();
  assert.equal(store.getState().workspaceView, 'canvas');
  assert.equal(store.getState().ghostDiff, null);

  store.setState({ workspaceView: 'kanban' });
  assert.equal(store.getState().workspaceView, 'kanban');

  store.setState({
    ghostDiff: {
      baseRevision: 1,
      summary: 'test',
      addedNodes: [],
      updatedNodes: [],
      removedNodeIds: [],
      addedEdges: [],
      removedEdgeIds: [],
      totalChanges: 0,
    },
  });
  assert.equal(store.getState().ghostDiff?.baseRevision, 1);
  store.resetForRoom('team/alpha');
  assert.equal(store.getState().roomName, 'team/alpha');
});

test('POST /api/rooms/:room/commands supports dryRun ghostDiff, revision commit, and 409 conflict', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-cmd-test-'));
  const registry = createRoomBlueprintStoreRegistry(tmpDir);
  const app = express();
  app.use(express.json());

  const passThrough: express.RequestHandler = (_req, _res, next) => next();
  registerAgentRoutes({
    app,
    roomBlueprintRegistry: registry,
    getRoomServer: () => null,
    requireAgentAuth: passThrough,
    requireSessionOrAgentKey: passThrough,
    requireRollbackAuth: passThrough,
    getRealClientIp: () => '127.0.0.1',
    asyncHandler: (fn) => (req, res, next) => { void fn(req, res, next).catch(next); },
    runSerializedForRoom: async (_room, fn) => fn(),
    safeDecodeRoomParam: (raw) => decodeURIComponent(raw),
    agentOps: {
      applyAgentOperations,
      getAgentToolSchema,
      listAgentTemplates,
      summarizeBlueprintForAgent,
    },
  });

  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. dryRun 返回 ghostDiff 且不推进 revision
    const dryResp = await fetch(`${baseUrl}/api/rooms/demo/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dryRun: true,
        commands: [{ op: 'create_widget', id: 'cmd-w1', title: '命令创建卡片' }],
      }),
    });
    assert.equal(dryResp.status, 200);
    const dryData = (await dryResp.json()) as any;
    assert.equal(dryData.ok, true);
    assert.equal(dryData.dryRun, true);
    assert.equal(dryData.ghostDiff.addedNodes.length, 1);
    assert.equal(dryData.ghostDiff.addedNodes[0].id, 'cmd-w1');
    const baseRev = dryData.currentRevision;

    // 2. 携带正确 expectedRevision 正式落盘
    const commitResp = await fetch(`${baseUrl}/api/rooms/demo/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dryRun: false,
        expectedRevision: baseRev,
        commands: [{ op: 'create_widget', id: 'cmd-w1', title: '命令创建卡片' }],
      }),
    });
    assert.equal(commitResp.status, 200);
    const commitData = (await commitResp.json()) as any;
    assert.equal(commitData.ok, true);
    assert.equal(commitData.revision, baseRev + 1);

    // 3. 携带过期的 expectedRevision 返回 409 冲突
    const conflictResp = await fetch(`${baseUrl}/api/rooms/demo/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dryRun: false,
        expectedRevision: baseRev,
        commands: [{ op: 'create_widget', id: 'cmd-w2', title: '冲突卡片' }],
      }),
    });
    assert.equal(conflictResp.status, 409);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('v159: agentOps supports computeMode, parentZoneId (set & clear), and pinnedOutputs with prototype sanitization', () => {
  const res = applyAgentOperations(null, [
    {
      op: 'create_widget',
      id: 'w-task',
      title: '任务节点',
      computeMode: 'task',
      parentZoneId: 'zone-sec',
      pinnedOutputs: { out: 123, ['__proto__']: { polluted: true } } as Record<string, unknown>,
    },
  ]);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const w = res.blueprint.nodes['w-task'];
  assert.equal(w.computeMode, 'task');
  assert.equal(w.parentZoneId, 'zone-sec');
  assert.equal(w.pinnedOutputs?.out, 123);
  assert.equal(Object.prototype.hasOwnProperty.call(w.pinnedOutputs || {}, '__proto__'), false);

  const upd = applyAgentOperations(res.blueprint, [
    { op: 'update_widget', id: 'w-task', computeMode: 'reactive', parentZoneId: '' },
  ]);
  assert.equal(upd.ok, true);
  if (!upd.ok) return;
  assert.equal(upd.blueprint.nodes['w-task'].computeMode, 'reactive');
  assert.equal(upd.blueprint.nodes['w-task'].parentZoneId, undefined);
});

test('v159: buildGhostOverlayNodes & buildGhostOverlayEdges produce non-interactive translucent canvas overlays', () => {
  const curNodes: Record<string, BlueprintNode> = {
    'w-old': makeNode('w-old', { x: 100, y: 200, title: '旧卡片' }),
  };
  const ghost = {
    baseRevision: 3,
    summary: '幽灵叠加测试',
    addedNodes: [{ id: 'w-new', title: '新卡片', x: 400, y: 200, width: 240, height: 160 }],
    updatedNodes: [{ id: 'w-upd', title: '改卡片', x: 100, y: 400, width: 240, height: 160, changedFields: ['title'] }],
    removedNodeIds: ['w-old'],
    addedEdges: [{ id: 'e-new', source: 'w-upd', target: 'w-new', label: '触发' }],
    removedEdgeIds: [],
    totalChanges: 4,
  };
  const overlayNodes = buildGhostOverlayNodes(ghost, curNodes);
  assert.equal(overlayNodes.length, 3);
  assert.equal(overlayNodes[0].id, 'ghost:add:w-new');
  assert.equal(overlayNodes[0].selectable, false);
  assert.equal(overlayNodes[0].style.pointerEvents, 'none');
  assert.equal(overlayNodes[2].id, 'ghost:rem:w-old');

  const overlayEdges = buildGhostOverlayEdges(ghost);
  assert.equal(overlayEdges.length, 1);
  assert.equal(overlayEdges[0].target, 'ghost:add:w-new');
  assert.equal(overlayEdges[0].animated, true);
});
