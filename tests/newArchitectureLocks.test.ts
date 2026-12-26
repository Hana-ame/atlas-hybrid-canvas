/**
 * @file tests/newArchitectureLocks.test.ts
 * @description CI 架构锁定测试（静态红线 + 真实 HTTP/WS 活体端到端行为锁）。
 *
 * 彻底锁死 v145（Cordis 一等控件解耦）与 v146（Card-Native 顶层 CRDT 状态机）：
 * 1. 调用 `scripts/check-architecture-locks.mjs` 锁定零循环依赖、去壳边界、零 React 与零 `elyfn_runner`；
 * 2. 锁定 `controlContractRegistry` LIFO 栈安全校验不屏蔽与 `card.workflow` 正交 LWW / `v140 dataLocked`；
 * 3. 启动真实 `http` + `express` + `attachRoomServer` + `createCardHeadlessRunner` + `registerCardWorkflowRoutes`，
 *    通过真实 HTTP `fetch` 与真实 WebSocket 客户端端到端锁死：
 *    - 多级房间路径 (`team/ci-lock`) 触发 → 契约执行器自动完成；
 *    - `v139` Zone ACL：`read: false` 私有分区对非 admin 隐藏、`run: false` 返回真实 403；
 *    - 畸形百分号编码 `%E0%A4%A` 返回真实 400（绝不回落 `default` 房间）；
 *    - `RUNNING` 态卡片重入触发返回真实 409 Conflict；
 *    - WebSocket `write: true, run: false` 分区允许改 `title`，但拒绝通过 WS 篡改 `workflow`（防旁路）；
 *    - `syncPublishedBlueprint` 写入 `PENDING` 卡片后自动唤醒 `CardHeadlessRunner` 执行；
 *    - 已构建服务端产物 `dist-server/server.mjs` 与 `dist-server/mcp-server.mjs` 零 React 污染。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocket } from 'ws';
import { attachRoomServer, type RoomServerHandle } from '../server/roomServer';
import { createCardHeadlessRunner } from '../server/workflow/cardHeadlessRunner';
import { registerCardWorkflowRoutes } from '../server/routes/cardWorkflowRoutes';
import { normalizeRoomPath } from '../src/core/sync/roomPath';
import {
  getControlExecutor,
  registerControlContract,
  validateControlBlock,
} from '../src/core/runtime/controlContractRegistry';
import {
  findRunnableCardIds,
  readCardWorkflowState,
  triggerCard,
  triggerReadyDownstreamCards,
  type CardEdgeRecord,
  type CardRecord,
} from '../src/core/workflow/cardStateMachine';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function openWs(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function waitWsMessage(ws: WebSocket, predicate: (msg: Record<string, unknown>) => boolean, timeoutMs = 3000) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`WS 等待消息超时 (${timeoutMs}ms)`));
    }, timeoutMs);
    const onMsg = (raw: WebSocket.RawData) => {
      try {
        const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
        if (predicate(parsed)) {
          clearTimeout(timer);
          ws.off('message', onMsg);
          resolve(parsed);
        }
      } catch {
        // ignore
      }
    };
    ws.on('message', onMsg);
  });
}

test('CI Lock [1]: 静态架构红线门禁脚本 (0 cycles / 去壳 / 零 React / 零 elyfn_runner) 与构建产物零 React 隔离', () => {
  const out = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts/check-architecture-locks.mjs')], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.match(out, /0 violations, 0 runtime cycles/);

  for (const bundleRel of ['dist-server/server.mjs', 'dist-server/mcp-server.mjs']) {
    const full = path.join(REPO_ROOT, bundleRel);
    if (fs.existsSync(full)) {
      const code = fs.readFileSync(full, 'utf8');
      assert.doesNotMatch(
        code,
        /from\s+['"]react(?:-dom)?['"]|require\(['"]react(?:-dom)?['"]\)/,
        `${bundleRel} 必须保持零 React 隔离`
      );
    }
  }
});

test('CI Lock [2]: LIFO 契约栈安全继承 + 顶层 card.workflow 正交性 + v140 dataLocked 语义锁定', () => {
  // 1) 为内置 pdf 块叠加仅含 execute 的契约，内置 URL 安全校验仍必须生效
  const dispose = registerControlContract('pdf', {
    execute: () => ({ ok: true, output: 'pdf-ok' }),
  });
  try {
    assert.ok(getControlExecutor('pdf'));
    const blocked = validateControlBlock({ type: 'pdf', url: 'javascript:alert(1)' });
    assert.ok(blocked, '仅注册 execute 不得屏蔽 pdf 内置 URL 安全校验');
  } finally {
    dispose();
  }

  // 2) card.workflow 与 defaultVars 正交，且 v140 dataLocked 拦被动、放手动
  const card: CardRecord = {
    id: 'c1',
    title: 'Locked Card',
    dataLocked: true,
    defaultVars: { prompt: 'hello' },
    rev: 1,
    cid: 'u1',
  };
  const passive = triggerCard(card, 'runner', 100, { manual: false });
  assert.deepEqual(passive.defaultVars, { prompt: 'hello' });
  assert.equal(passive.fieldRevs?.workflow?.rev, 2);
  assert.deepEqual(findRunnableCardIds({ c1: passive }, {}, 101), []);

  const manual = triggerCard(card, 'u1', 102, { manual: true });
  assert.deepEqual(findRunnableCardIds({ c1: manual }, {}, 103), ['c1']);

  const up: CardRecord = { id: 'up', workflow: { status: 'SUCCEEDED', output: 1 }, rev: 2, cid: 'r' };
  const edges: Record<string, CardEdgeRecord> = { e1: { id: 'e1', source: 'up', target: 'c1' } };
  assert.deepEqual(triggerReadyDownstreamCards('up', { up, c1: card }, edges, 'runner', 104), []);
  assert.equal(readCardWorkflowState(card).status, 'IDLE');
});

test('CI Lock [3]: 真实 HTTP + WebSocket 端到端活体锁定（多级房间、Zone ACL、400/403/409、WS 防旁路、Publish 唤醒）', async () => {
  const disposeExec = registerControlContract('ci_lock_exec', {
    execute: async ({ block }) => {
      if (block.delayMs) {
        await new Promise((r) => setTimeout(r, Number(block.delayMs)));
      }
      return { ok: true, output: { locked: true, tag: block.tag ?? 'ok' } };
    },
  });

  let roomServer: RoomServerHandle | null = null;
  const runner = createCardHeadlessRunner(() => roomServer);
  const app = express();
  app.use(express.json());

  const safeDecodeRoomParam = (raw: string): string | null => {
    try {
      return normalizeRoomPath(decodeURIComponent(raw));
    } catch {
      return null;
    }
  };

  registerCardWorkflowRoutes(app, {
    runner,
    requireClientAuth: (_req, _res, next) => next(),
    requireSessionOrAgentKey: (_req, _res, next) => next(),
    safeDecodeRoomParam,
    resolveRequestIdentity: (req) => ({
      actor: String(req.header('x-test-actor') || 'alice'),
      role: (req.header('x-test-role') === 'admin' ? 'admin' : 'member') as 'admin' | 'member',
    }),
  });

  const httpServer = http.createServer(app);
  roomServer = attachRoomServer(
    httpServer,
    '/ws',
    undefined,
    undefined,
    undefined,
    undefined,
    (req) => {
      const url = new URL(req.url || '/ws', 'http://127.0.0.1');
      const actor = url.searchParams.get('actor') || 'alice';
      return { ok: true, clientIp: '127.0.0.1', actor };
    },
    (roomName) => runner.notifyRoomChanged(roomName)
  );

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;

  const room = 'team/ci-lock';
  try {
    // 预置多级房间快照：含公共卡、长耗时卡、私有只读锁区卡、可写不可运行锁区卡
    roomServer.syncPublishedBlueprint(room, {
      nodes: {
        pubCard: {
          id: 'pubCard',
          title: 'Public Card',
          x: 600,
          y: 600,
          width: 200,
          height: 120,
          defaultVars: { contents: [{ type: 'ci_lock_exec', tag: 'pub' }] },
          rev: 1,
          cid: 'seed',
        },
        slowCard: {
          id: 'slowCard',
          title: 'Slow Card',
          x: 600,
          y: 800,
          width: 200,
          height: 120,
          defaultVars: { contents: [{ type: 'ci_lock_exec', delayMs: 120, tag: 'slow' }] },
          rev: 1,
          cid: 'seed',
        },
        secretCard: {
          id: 'secretCard',
          title: 'Secret Card',
          parentZoneId: 'privateZone',
          x: 100,
          y: 100,
          width: 200,
          height: 120,
          workflow: { status: 'SUCCEEDED', output: 'CLASSIFIED' },
          rev: 1,
          cid: 'seed',
        },
        writeOnlyCard: {
          id: 'writeOnlyCard',
          title: 'Write Only Card',
          parentZoneId: 'writeNoRunZone',
          x: 100,
          y: 500,
          width: 200,
          height: 120,
          rev: 1,
          cid: 'seed',
        },
      },
      edges: {},
      annotations: {
        privateZone: {
          id: 'privateZone',
          kind: 'text',
          x: 0,
          y: 0,
          width: 400,
          height: 300,
          rev: 1,
          cid: 'seed',
          acl: { default: { read: false, write: false, run: false } },
        },
        writeNoRunZone: {
          id: 'writeNoRunZone',
          kind: 'text',
          x: 0,
          y: 400,
          width: 400,
          height: 300,
          rev: 1,
          cid: 'seed',
          acl: { default: { read: true, write: true, run: false } },
        },
      },
    });

    // 1) 非法百分号编码必须返回真实 400 Bad Request
    const badRoom = await fetch(`${baseUrl}/api/rooms/%E0%A4%A/cards/workflow`);
    assert.equal(badRoom.status, 400);
    const badNode = await fetch(`${baseUrl}/api/rooms/${room}/cards/%E0%A4%A/trigger`, { method: 'POST' });
    assert.equal(badNode.status, 400);

    // 2) HTTP Zone ACL: member 看不到 privateZone 里的 secretCard，admin 可见
    const memberList = (await (
      await fetch(`${baseUrl}/api/rooms/${room}/cards/workflow`, {
        headers: { 'x-test-actor': 'alice', 'x-test-role': 'member' },
      })
    ).json()) as { cards: Array<{ id: string }> };
    assert.equal(memberList.cards.some((c) => c.id === 'secretCard'), false);
    assert.equal(memberList.cards.some((c) => c.id === 'pubCard'), true);

    const adminList = (await (
      await fetch(`${baseUrl}/api/rooms/${room}/cards/workflow`, {
        headers: { 'x-test-actor': 'root', 'x-test-role': 'admin' },
      })
    ).json()) as { cards: Array<{ id: string }> };
    assert.equal(adminList.cards.some((c) => c.id === 'secretCard'), true);

    // 3) HTTP Zone ACL: member 触发 run:false 分区卡片返回真实 403
    const forbiddenRes = await fetch(`${baseUrl}/api/rooms/${room}/cards/writeOnlyCard/trigger`, {
      method: 'POST',
      headers: { 'x-test-actor': 'alice', 'x-test-role': 'member' },
    });
    assert.equal(forbiddenRes.status, 403);

    // 4) 多级房间正常触发并自动通过契约执行器完成
    const triggerRes = await fetch(`${baseUrl}/api/rooms/${room}/cards/pubCard/trigger`, {
      method: 'POST',
      headers: { 'x-test-actor': 'alice', 'x-test-role': 'member' },
    });
    assert.equal(triggerRes.status, 202);
    await new Promise((r) => setTimeout(r, 60));
    const afterPub = (await (await fetch(`${baseUrl}/api/rooms/${room}/cards/workflow`)).json()) as {
      cards: Array<{ id: string; workflow: { status: string; output: unknown } }>;
    };
    const pubState = afterPub.cards.find((c) => c.id === 'pubCard');
    assert.equal(pubState?.workflow.status, 'SUCCEEDED');
    assert.deepEqual(pubState?.workflow.output, { locked: true, tag: 'pub' });

    // 5) RUNNING 态重入触发必须返回真实 409 Conflict
    const slowRes1 = await fetch(`${baseUrl}/api/rooms/${room}/cards/slowCard/trigger`, { method: 'POST' });
    assert.equal(slowRes1.status, 202);
    await new Promise((r) => setTimeout(r, 25));
    const slowRes2 = await fetch(`${baseUrl}/api/rooms/${room}/cards/slowCard/trigger`, { method: 'POST' });
    assert.equal(slowRes2.status, 409);

    // 6) 真实 WS 端到端验证：write:true, run:false 分区允许改 title，但拒绝 WS 篡改 workflow
    const ws = new WebSocket(`${wsBaseUrl}/${room.split('/').map(encodeURIComponent).join('/')}?cid=ws-alice&actor=alice`);
    const initStatePromise = waitWsMessage(ws, (m) => m.t === 'state');
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    try {
      await initStatePromise;

      const errPromise = waitWsMessage(ws, (m) => m.t === 'error');
      ws.send(
        JSON.stringify({
          t: 'upsert_node',
          node: {
            id: 'writeOnlyCard',
            title: 'Write Only Card',
            x: 100,
            y: 500,
            width: 200,
            height: 120,
            workflow: { status: 'PENDING', manualTrigger: true },
            rev: 5,
            cid: 'ws-alice',
          },
        })
      );
      const errMsg = await errPromise;
      assert.match(String(errMsg.error || ''), /run lock|运行锁/);
    } finally {
      ws.close();
    }

    // 7) syncPublishedBlueprint 写入 PENDING 卡片后自动唤醒 CardHeadlessRunner
    roomServer.syncPublishedBlueprint('team/publish-wake', {
      nodes: {
        autoWake: {
          id: 'autoWake',
          title: 'Auto Wake',
          x: 100,
          y: 100,
          width: 200,
          height: 120,
          defaultVars: { contents: [{ type: 'ci_lock_exec', tag: 'wake' }] },
          workflow: { status: 'PENDING', manualTrigger: true },
          rev: 2,
          cid: 'agent-publish',
        },
      },
      edges: {},
      annotations: {},
    });
    await new Promise((r) => setTimeout(r, 60));
    const wakeSnap = await roomServer.getRoomSnapshot('team/publish-wake');
    const wakeCard = (wakeSnap?.nodes as Record<string, CardRecord> | undefined)?.autoWake;
    assert.equal(readCardWorkflowState(wakeCard).status, 'SUCCEEDED');
    assert.deepEqual(readCardWorkflowState(wakeCard).output, { locked: true, tag: 'wake' });
  } finally {
    runner.close();
    await roomServer.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    disposeExec();
  }
});
