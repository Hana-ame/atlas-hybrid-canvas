/**
 * @file tests/cardStateMachine.test.ts
 * @description 验证 v146 Card-Native 状态机与 Node Headless CRDT Peer：
 * 1. 独立顶层 `card.workflow` CRDT 字段与并发 `defaultVars` / `title` 编辑正交 LWW 合并（零互相覆盖）；
 * 2. `WAITING_HUMAN` 人工审批、`approveCard` 与 `cancelCard`；
 * 3. 环路保护（闭环与双向边均阻止无限循环）；
 * 4. 指数退避重试（`nextRetryAt` + `getNextRetryDelayMs` + 定时唤醒）；
 * 5. v140 `dataLocked`（Pin）语义：阻止上游被动推进，但放行显式手动触发；
 * 6. v139 Zone ACL：分区 `run: false` 拦截非 admin 触发/审批/取消，放行 admin；
 * 7. `CardHeadlessRunner` 并发调度、契约注册表 `execute` 分发与重启恢复。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  approveCard,
  cancelCard,
  completeCard,
  findRunnableCardIds,
  getNextRetryDelayMs,
  markCardRunning,
  readCardWorkflowState,
  recoverInterruptedCards,
  triggerCard,
  triggerReadyDownstreamCards,
  validateCardGraph,
  type CardEdgeRecord,
  type CardRecord,
} from '../src/core/workflow/cardStateMachine';
import type { RoomBridgeForRunner } from '../server/workflow/cardHeadlessRunner';
import { mergeRecordFieldsLWW } from '../src/core/sync/crdt';
import { registerControlContract } from '../src/core/runtime/controlContractRegistry';
import type { VersionedRecord } from '../src/core/boundarySchemas';

function makeCard(
  id: string,
  extraVars: Record<string, unknown> = {},
  extra: Partial<CardRecord> = {}
): CardRecord {
  return {
    id,
    title: `Card ${id}`,
    x: 100,
    y: 100,
    width: 240,
    height: 160,
    defaultVars: { ...extraVars },
    rev: 1,
    cid: 'user-a',
    ...extra,
  };
}

test('顶层 workflow CRDT 字段与并发 defaultVars / title 编辑正交 LWW 合并（互不覆盖）', () => {
  const base = makeCard('c1', { prompt: 'hello', sliderVal: 10 });
  const triggered = triggerCard(base, 'atlas-node-runner', 1000);
  assert.equal(readCardWorkflowState(triggered).status, 'PENDING');
  assert.deepEqual(triggered.fieldRevs?.workflow, { rev: 2, cid: 'atlas-node-runner' });
  assert.equal(triggered.fieldRevs?.defaultVars, undefined);

  // 用户在浏览器并发修改了 defaultVars（滑块/提示词）与 title
  const userEdited: CardRecord = {
    ...base,
    title: 'Renamed Card',
    defaultVars: { prompt: 'updated-by-user', sliderVal: 99 },
    rev: 2,
    cid: 'user-b',
    fieldRevs: {
      title: { rev: 2, cid: 'user-b' },
      defaultVars: { rev: 2, cid: 'user-b' },
    },
  };

  const { merged } = mergeRecordFieldsLWW(userEdited, triggered);
  assert.equal(merged.title, 'Renamed Card');
  assert.equal((merged.defaultVars as Record<string, unknown>).prompt, 'updated-by-user');
  assert.equal((merged.defaultVars as Record<string, unknown>).sliderVal, 99);
  assert.equal(readCardWorkflowState(merged).status, 'PENDING');
});

test('WAITING_HUMAN 人工审批与 cancelCard 状态转移', () => {
  const gated = makeCard('gate', { wfRequiresApproval: true });
  const paused = triggerCard(gated, 'atlas-node-runner', 100);
  assert.equal(readCardWorkflowState(paused).status, 'WAITING_HUMAN');

  const { card: approved, changed } = approveCard(paused, 'human-reviewer', 200);
  assert.equal(changed, true);
  assert.equal(readCardWorkflowState(approved).status, 'PENDING');
  assert.equal(readCardWorkflowState(approved).approved, true);

  const cancelled = cancelCard(approved, 'human-reviewer', 300);
  assert.equal(cancelled.changed, true);
  assert.equal(readCardWorkflowState(cancelled.card).status, 'CANCELLED');
});

test('环路保护（A ↔ B 闭环与双向边）杜绝下游无限触发死循环', () => {
  const a = completeCard(markCardRunning(triggerCard(makeCard('a'), 'runner', 1), 'runner', 2), { ok: true, output: 1 }, 'runner', 3);
  const b = makeCard('b');
  const cycleEdges: Record<string, CardEdgeRecord> = {
    e1: { id: 'e1', source: 'a', target: 'b' },
    e2: { id: 'e2', source: 'b', target: 'a' },
  };
  const check = validateCardGraph({ a, b }, cycleEdges);
  assert.equal(check.hasCycle, true);
  assert.deepEqual(check.cycleNodeIds, ['a', 'b']);
  assert.deepEqual(triggerReadyDownstreamCards('a', { a, b }, cycleEdges, 'runner', 4), []);

  const biEdges: Record<string, CardEdgeRecord> = {
    e1: { id: 'e1', source: 'a', target: 'b', bidirectional: true },
  };
  assert.equal(validateCardGraph({ a, b }, biEdges).hasCycle, true);
  assert.deepEqual(triggerReadyDownstreamCards('a', { a, b }, biEdges, 'runner', 4), []);
});

test('指数退避重试（nextRetryAt）与 v140 dataLocked 语义（拦被动、放手动）', () => {
  const c1 = makeCard('c1', { wfMaxRetries: 2, wfRetryBackoffMs: 200 });
  const r1 = markCardRunning(triggerCard(c1, 'runner', 1000), 'runner', 1000);
  const retrying = completeCard(r1, { ok: false, error: 'timeout' }, 'runner', 1000);
  const st = readCardWorkflowState(retrying);
  assert.equal(st.status, 'RETRYING');
  assert.equal(st.nextRetryAt, 1200);

  // 未到退避时间前不可运行，且 getNextRetryDelayMs 返回剩余时间
  assert.deepEqual(findRunnableCardIds({ c1: retrying }, {}, 1050), []);
  assert.equal(getNextRetryDelayMs({ c1: retrying }, 1050), 150);
  // 到达退避时间后恢复可执行
  assert.deepEqual(findRunnableCardIds({ c1: retrying }, {}, 1200), ['c1']);

  // v140 dataLocked：阻止上游自动推进，但放行显式手动触发
  const up = completeCard(markCardRunning(triggerCard(makeCard('up'), 'runner', 1), 'runner', 2), { ok: true, output: 'ok' }, 'runner', 3);
  const pinned = makeCard('pinned', {}, { dataLocked: true });
  const edges: Record<string, CardEdgeRecord> = { e1: { id: 'e1', source: 'up', target: 'pinned' } };
  assert.deepEqual(triggerReadyDownstreamCards('up', { up, pinned }, edges, 'runner', 4), []);

  const manualTriggered = triggerCard(pinned, 'user', 5, { manual: true });
  assert.deepEqual(findRunnableCardIds({ pinned: manualTriggered }, {}, 5), ['pinned']);
});

test('Node CardHeadlessRunner：Zone ACL 鉴权、契约 execute 分发、并发执行与崩溃恢复', async () => {
  const { createCardHeadlessRunner } = await import('../server/workflow/cardHeadlessRunner');

  const store = new Map<string, { nodes: Record<string, CardRecord>; edges: Record<string, CardEdgeRecord>; annotations: Record<string, unknown> }>();
  const room = 'team/workflow-test';
  store.set(room, {
    nodes: {
      lockedZoneCard: makeCard('lockedZoneCard', {}, { x: 20, y: 20, width: 100, height: 100, parentZoneId: 'z1' }),
      customExecCard: makeCard('customExecCard', {
        contents: [{ type: 'custom_calc', factor: 7 }],
      }, { x: 400, y: 400 }),
      slowA: makeCard('slowA', {}, { x: 400, y: 100 }),
      fastB: makeCard('fastB', {}, { x: 700, y: 100 }),
      crashed: markCardRunning(triggerCard(makeCard('crashed', {}, { x: 400, y: 700 }), 'runner', 1), 'runner', 2),
    },
    edges: {},
    annotations: {
      z1: {
        id: 'z1',
        kind: 'rect',
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        acl: { default: { read: true, write: true, run: false } },
      },
    },
  });

  const bridge: RoomBridgeForRunner = {
    getRoomSnapshot: async (r) => (store.get(r) as unknown as Record<string, unknown>) ?? null,
    applySystemNodePatch: (r, node: VersionedRecord) => {
      const doc = store.get(r);
      if (!doc) return false;
      doc.nodes[node.id] = node as unknown as CardRecord;
      return true;
    },
  };

  // 1) 注册纯 TS 控件契约执行器，验证 contractBackedCardExecutor 零 React 自动分发
  const disposeContract = registerControlContract('custom_calc', {
    description: '测试用后台计算控件',
    execute: ({ block }) => ({ ok: true, output: { computed: Number(block.factor) * 6 } }),
  });

  const runner = createCardHeadlessRunner(() => bridge);

  // 2) v139 Zone ACL：非 admin 在 run:false 分区被拒，admin 放行
  const denied = await runner.triggerCardInRoom(room, 'lockedZoneCard', { actor: 'alice', role: 'member' });
  assert.equal(denied.forbidden, true);
  assert.equal(denied.changed, false);

  const allowed = await runner.triggerCardInRoom(room, 'lockedZoneCard', { actor: 'boss', role: 'admin' });
  assert.equal(allowed.forbidden, undefined);
  assert.equal(allowed.changed, true);

  // 3) 触发自定义契约控件
  await runner.triggerCardInRoom(room, 'customExecCard');
  await new Promise((r) => setTimeout(r, 40));
  const customWf = readCardWorkflowState(store.get(room)!.nodes.customExecCard);
  assert.equal(customWf.status, 'SUCCEEDED');
  assert.deepEqual(customWf.output, { computed: 42 });

  // 4) 崩溃恢复：RUNNING 卡片被恢复为 PENDING 并完成执行
  const rec = await runner.recoverOnStartup(async () => [room]);
  assert.equal(rec.cardsRecovered, 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(readCardWorkflowState(store.get(room)!.nodes.crashed).status, 'SUCCEEDED');

  runner.close();
  disposeContract();

  // 5) 并发验证：slowA（50ms）不会串行阻塞 fastB（5ms）
  const order: string[] = [];
  const concurrentRunner = createCardHeadlessRunner(
    () => bridge,
    async ({ card }) => {
      if (card.id === 'slowA') {
        await new Promise((r) => setTimeout(r, 50));
      } else {
        await new Promise((r) => setTimeout(r, 5));
      }
      order.push(card.id);
      return { ok: true, output: card.id };
    },
    { maxConcurrency: 4 }
  );

  // 同时置为 PENDING 后触发一次房间扫描
  store.get(room)!.nodes.slowA = triggerCard(store.get(room)!.nodes.slowA, 'user', Date.now());
  store.get(room)!.nodes.fastB = triggerCard(store.get(room)!.nodes.fastB, 'user', Date.now());
  concurrentRunner.notifyRoomChanged(room);
  await new Promise((r) => setTimeout(r, 90));
  assert.deepEqual(order, ['fastB', 'slowA']);
  concurrentRunner.close();
});

test('v146-review-02: RUNNING 重入触发返回 conflict 且浏览器 Mock 拦截非法百分号编码', async () => {
  const { handleMockCardWorkflowRequest } = await import('../src/core/workflow/browserCardRunner');
  const { createCardHeadlessRunner } = await import('../server/workflow/cardHeadlessRunner');
  const room = 'team/audit-check';
  const runningCard = markCardRunning(triggerCard(makeCard('busy'), 'u1', 100), 'runner', 101);
  const store = new Map<string, { nodes: Record<string, CardRecord>; edges: Record<string, CardEdgeRecord> }>([
    [room, { nodes: { busy: runningCard }, edges: {} }],
  ]);
  const bridge: RoomBridgeForRunner = {
    async getRoomSnapshot(r) {
      return (store.get(r) as unknown as Record<string, unknown>) ?? null;
    },
    applySystemNodePatch(r, node) {
      const snap = store.get(r);
      if (!snap) return false;
      snap.nodes[node.id] = node as unknown as CardRecord;
      return true;
    },
  };

  // 1) Node Headless Peer：RUNNING 状态下再次 trigger 返回 conflict: true，不覆盖原状态
  const runner = createCardHeadlessRunner(() => bridge);
  const conflictRes = await runner.triggerCardInRoom(room, 'busy');
  assert.equal(conflictRes.conflict, true);
  assert.equal(conflictRes.changed, false);
  assert.equal(readCardWorkflowState(store.get(room)!.nodes.busy).status, 'RUNNING');
  runner.close();

  // 2) 浏览器 Mock 路由：非法百分号编码返回 400，RUNNING 重入返回 409
  const memBlueprintStore = () => ({
    async readRevision() { return 1; },
    async writeRevision() {},
    async readBlueprint() { return store.get(room); },
    async writeBlueprint(bp: unknown) {
      store.set(room, bp as { nodes: Record<string, CardRecord>; edges: Record<string, CardEdgeRecord> });
    },
  });

  const badRoomRes = await handleMockCardWorkflowRequest('GET', '/api/rooms/%E0%A4%A/cards/workflow', memBlueprintStore);
  assert.ok(badRoomRes);
  assert.equal(badRoomRes.status, 400);

  const badNodeRes = await handleMockCardWorkflowRequest('POST', '/api/rooms/team/audit-check/cards/%E0%A4%A/trigger', memBlueprintStore);
  assert.ok(badNodeRes);
  assert.equal(badNodeRes.status, 400);

  const conflictHttpRes = await handleMockCardWorkflowRequest('POST', '/api/rooms/team/audit-check/cards/busy/trigger', memBlueprintStore);
  assert.ok(conflictHttpRes);
  assert.equal(conflictHttpRes.status, 409);
});

test('v146-review-03: 数值越界防 NaN/DoS、上游输出原型污染防护、Zone ACL canRead 过滤与 CRDT 落败中止执行', async () => {
  const { createCardHeadlessRunner } = await import('../server/workflow/cardHeadlessRunner');
  const { collectUpstreamOutputs, MAX_CARD_RETRIES, DEFAULT_RETRY_BACKOFF_MS } = await import(
    '../src/core/workflow/cardStateMachine'
  );

  // 1) 畸形数值（NaN / Infinity / 极大值）必须被安全夹紧
  const malformedCard = makeCard(
    'malformed',
    { wfMaxRetries: Infinity, wfRetryBackoffMs: 'not-a-number' },
    { workflow: { attempt: -5 as number, maxRetries: 9999999, retryBackoffMs: Number.NaN, nextRetryAt: Number.NaN } }
  );
  const norm = readCardWorkflowState(malformedCard);
  assert.equal(norm.attempt, 0);
  assert.equal(norm.maxRetries, MAX_CARD_RETRIES);
  assert.equal(norm.retryBackoffMs, DEFAULT_RETRY_BACKOFF_MS);
  assert.equal(norm.nextRetryAt, 0);

  // 2) collectUpstreamOutputs 防御 __proto__ / constructor / prototype 注入
  const up = makeCard('safeUp', {}, { workflow: { status: 'SUCCEEDED', output: { secret: 1 } } });
  const down = makeCard('down');
  const outputs = collectUpstreamOutputs(
    'down',
    { safeUp: up, down },
    {
      e1: { id: 'e1', source: 'safeUp', target: 'down', targetHandle: '__proto__' },
      e2: { id: 'e2', source: 'safeUp', target: 'down', targetHandle: 'constructor' },
      e3: { id: 'e3', source: 'safeUp', target: 'down', targetHandle: 'validPort' },
    }
  );
  assert.equal(Object.getPrototypeOf(outputs), null);
  assert.equal('__proto__' in outputs, false);
  assert.equal('constructor' in outputs, false);
  assert.deepEqual(outputs.validPort, { secret: 1 });

  // 3) listRoomCardStates 强制执行 v139 Zone ACL canRead 过滤
  const room = 'team/acl-read-test';
  const secretCard = makeCard('secret', {}, { x: 100, y: 100, width: 200, height: 120, parentZoneId: 'z-priv', workflow: { status: 'SUCCEEDED', output: 'TOP_SECRET' } });
  const publicCard = makeCard('pub', {}, { x: 900, y: 900, width: 200, height: 120, workflow: { status: 'SUCCEEDED', output: 'PUBLIC' } });
  const privateZone = {
    id: 'z-priv',
    kind: 'text',
    x: 0,
    y: 0,
    width: 400,
    height: 400,
    acl: {
      default: { read: false, write: false, run: false },
      users: { bob: { read: true, write: false, run: false } },
    },
  };
  const snapStore = {
    nodes: { secret: secretCard, pub: publicCard } as Record<string, CardRecord>,
    edges: {} as Record<string, CardEdgeRecord>,
    annotations: { 'z-priv': privateZone },
  };
  const bridge: RoomBridgeForRunner = {
    async getRoomSnapshot() {
      return snapStore as unknown as Record<string, unknown>;
    },
    applySystemNodePatch(_r, node) {
      snapStore.nodes[node.id] = node as unknown as CardRecord;
      return true;
    },
  };
  const runner = createCardHeadlessRunner(() => bridge);
  const aliceList = await runner.listRoomCardStates(room, { actor: 'alice', role: 'member' });
  assert.deepEqual(aliceList.map((c) => c.id), ['pub']);
  const bobList = await runner.listRoomCardStates(room, { actor: 'bob', role: 'member' });
  assert.deepEqual(bobList.map((c) => c.id), ['pub', 'secret']);
  const adminList = await runner.listRoomCardStates(room, { actor: 'root', role: 'admin' });
  assert.deepEqual(adminList.map((c) => c.id), ['pub', 'secret']);
  runner.close();

  // 4) applySystemNodePatch 返回 false（CRDT 竞争落败）时必须中止执行，绝不调用 executor
  let executedCount = 0;
  const pendingCard = triggerCard(makeCard('raceCard'), 'u1', 100);
  const rejectingBridge: RoomBridgeForRunner = {
    async getRoomSnapshot() {
      return { nodes: { raceCard: pendingCard }, edges: {}, annotations: {} };
    },
    applySystemNodePatch() {
      return false;
    },
  };
  const raceRunner = createCardHeadlessRunner(
    () => rejectingBridge,
    async () => {
      executedCount += 1;
      return { ok: true, output: 'should-not-run' };
    }
  );
  raceRunner.notifyRoomChanged(room);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(executedCount, 0);
  raceRunner.close();
});

test('v146-review-04: LIFO 仅注册 execute 不屏蔽内置安全 validate，且执行中删除卡片绝不复活幽灵节点', async () => {
  const { createCardHeadlessRunner } = await import('../server/workflow/cardHeadlessRunner');
  const { validateControlBlock, getControlExecutor } = await import('../src/core/runtime/controlContractRegistry');

  // 1) 为内置 image 块叠加仅含 execute 的契约，内置 javascript: URL 安全校验仍必须生效
  const disposeExec = registerControlContract('image', {
    execute: () => ({ ok: true, output: 'img-processed' }),
  });
  try {
    assert.ok(getControlExecutor('image'));
    const err = validateControlBlock({ type: 'image', url: 'javascript:alert(1)' });
    assert.ok(err && err.includes('不安全'), `期望拦截不安全 image URL，实际返回: ${err}`);
  } finally {
    disposeExec();
  }

  // 2) 执行中删除卡片：executor 返回后绝不复活已删卡片，也不触发下游
  const room = 'team/delete-mid-flight';
  const aCard = triggerCard(makeCard('delA'), 'u1', 100);
  const bCard = makeCard('downB');
  const snapStore: {
    nodes: Record<string, CardRecord>;
    edges: Record<string, CardEdgeRecord>;
    annotations: Record<string, unknown>;
  } = {
    nodes: { delA: aCard, downB: bCard },
    edges: { e1: { id: 'e1', source: 'delA', target: 'downB' } },
    annotations: {},
  };
  let resurrected = false;
  const bridge: RoomBridgeForRunner = {
    async getRoomSnapshot() {
      return snapStore as unknown as Record<string, unknown>;
    },
    applySystemNodePatch(_r, node) {
      if (node.id === 'delA' && !snapStore.nodes.delA) {
        resurrected = true;
      }
      snapStore.nodes[node.id] = node as unknown as CardRecord;
      return true;
    },
  };
  const runner = createCardHeadlessRunner(
    () => bridge,
    async () => {
      // 模拟用户在卡片执行期间将其从画布删除
      delete snapStore.nodes.delA;
      await new Promise((r) => setTimeout(r, 10));
      return { ok: true, output: 'late-result' };
    }
  );
  runner.notifyRoomChanged(room);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(resurrected, false);
  assert.equal(snapStore.nodes.delA, undefined);
  assert.equal(readCardWorkflowState(snapStore.nodes.downB).status, 'IDLE');
  runner.close();
});

test('v147: 滑动并发槽位池消除队头阻塞、内置执行器（mailbox/api_poller SSRF/pi_agent）与静态模式实时订阅', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { createCardHeadlessRunner } = await import('../server/workflow/cardHeadlessRunner');
  const { registerBuiltinCardExecutors } = await import('../server/workflow/builtinExecutors');
  const { createMailboxStore } = await import('../server/storage/mailboxStore');
  const { handleMockCardWorkflowRequest, subscribeMockRoomBlueprint } = await import('../src/core/workflow/browserCardRunner');
  const { shouldShowCardWorkflowBar, formatWorkflowStatusMeta, buildCardWorkflowEndpoint } = await import('../src/card-engine/CardWorkflowBar');

  // 1) 滑动槽位并发验证：slowA 已在 RUNNING（120ms）期间再触发 fastB（10ms），fastB 必须先于 slowA 完成
  const room = 'team/sliding-pool';
  const slowA = makeCard('slowA');
  const fastB = makeCard('fastB');
  const snapStore: { nodes: Record<string, CardRecord>; edges: Record<string, CardEdgeRecord>; annotations: Record<string, unknown> } = {
    nodes: { slowA, fastB },
    edges: {},
    annotations: {},
  };
  const bridge: RoomBridgeForRunner = {
    async getRoomSnapshot() {
      return snapStore as unknown as Record<string, unknown>;
    },
    applySystemNodePatch(_r, node) {
      snapStore.nodes[node.id] = node as unknown as CardRecord;
      return true;
    },
  };
  const finishOrder: string[] = [];
  const poolRunner = createCardHeadlessRunner(
    () => bridge,
    async ({ card }) => {
      await new Promise((r) => setTimeout(r, card.id === 'slowA' ? 120 : 10));
      finishOrder.push(card.id);
      return { ok: true, output: card.id };
    },
    { maxConcurrency: 4 }
  );
  await poolRunner.triggerCardInRoom(room, 'slowA');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(readCardWorkflowState(snapStore.nodes.slowA).status, 'RUNNING');
  await poolRunner.triggerCardInRoom(room, 'fastB');
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(finishOrder, ['fastB', 'slowA']);
  poolRunner.close();

  // 2) 内置服务端执行器：mailbox 真实落盘、api_poller 拦截内网 SSRF、pi_agent 产出结构化载荷
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-v147-exec-'));
  const mailboxStore = createMailboxStore(tmpDir);
  const disposeBuiltins = registerBuiltinCardExecutors({
    mailboxStore,
    allowedHosts: ['api.github.com'],
  });
  try {
    const execRoom = 'team/builtin-exec';
    const mailCard = makeCard('mail1', { contents: [{ type: 'mailbox', boxId: 'ops-box', subject: 'Alert' }] });
    const ssrfCard = makeCard('ssrf1', { contents: [{ type: 'api_poller', url: 'http://127.0.0.1:8080/secret' }] });
    const piCard = makeCard('pi1', { contents: [{ type: 'pi_agent', prompt: 'summarize' }] });
    const execSnap = {
      nodes: { mail1: mailCard, ssrf1: ssrfCard, pi1: piCard } as Record<string, CardRecord>,
      edges: {} as Record<string, CardEdgeRecord>,
      annotations: {},
    };
    const execBridge: RoomBridgeForRunner = {
      async getRoomSnapshot() { return execSnap as unknown as Record<string, unknown>; },
      applySystemNodePatch(_r, node) {
        execSnap.nodes[node.id] = node as unknown as CardRecord;
        return true;
      },
    };
    const execRunner = createCardHeadlessRunner(() => execBridge);
    await execRunner.triggerCardInRoom(execRoom, 'mail1');
    await execRunner.triggerCardInRoom(execRoom, 'ssrf1');
    await execRunner.triggerCardInRoom(execRoom, 'pi1');
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(readCardWorkflowState(execSnap.nodes.mail1).status, 'SUCCEEDED');
    const mails = await mailboxStore.listMails('ops-box');
    assert.equal(mails.length, 1);
    assert.equal(mails[0].subject, 'Alert');

    assert.equal(readCardWorkflowState(execSnap.nodes.ssrf1).status, 'FAILED');
    assert.ok(readCardWorkflowState(execSnap.nodes.ssrf1).error);

    const piState = readCardWorkflowState(execSnap.nodes.pi1);
    assert.equal(piState.status, 'SUCCEEDED');
    assert.equal((piState.output as { runner?: string })?.runner, 'pi-runner');
    execRunner.close();
  } finally {
    disposeBuiltins();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3) CardWorkflowBar 纯逻辑与 browserCardRunner 静态模式实时订阅
  assert.equal(shouldShowCardWorkflowBar({ defaultVars: {}, effectiveVars: {} }), false);
  assert.equal(
    shouldShowCardWorkflowBar({ defaultVars: {}, effectiveVars: { contents: [{ type: 'pi_agent' }] } }),
    true
  );
  assert.equal(
    buildCardWorkflowEndpoint('team/sub room', 'node#1', 'trigger'),
    '/api/rooms/team/sub-room/cards/node%231/trigger'
  );
  assert.match(
    formatWorkflowStatusMeta({ ...readCardWorkflowState(makeCard('x')), status: 'RETRYING', nextRetryAt: 5000 }, 2000).label,
    /3s/
  );

  let pushedRoom = '';
  const unsub = subscribeMockRoomBlueprint((r) => {
    pushedRoom = r;
  });
  try {
    let memBp: unknown = { nodes: { m1: makeCard('m1') }, edges: {} };
    const res = await handleMockCardWorkflowRequest('POST', '/api/rooms/team/static-demo/cards/m1/trigger', () => ({
      async readRevision() { return 1; },
      async writeRevision() {},
      async readBlueprint() { return memBp; },
      async writeBlueprint(bp: unknown) { memBp = bp; },
    }));
    assert.ok(res && res.status === 202);
    assert.equal(pushedRoom, 'team/static-demo');
  } finally {
    unsub();
  }
});
