import assert from 'node:assert/strict';
import test from 'node:test';
import { AssistantBus } from '../src/core/assistant';
import { CanvasStore } from '../src/core/store';
import { createAtlasCordisContext, createInitialCardsFromCordis } from '../src/plugins/bootstrap';

test('core/assistant：纯转发请求、统一反馈、回写单份 state+vars 并通知下游自动重算', async () => {
  const cordis = createAtlasCordisContext();
  const store = new CanvasStore({
    roomId: 'r-ast',
    title: 'assistant-test',
    cards: createInitialCardsFromCordis(cordis),
    edges: [{ id: 'e1', source: 'card-approval', target: 'card-pi' }],
    updatedAt: new Date().toISOString(),
  });

  const seenRequests: string[] = [];
  const assistant = new AssistantBus(store, {
    transports: {
      fn: async (req) => {
        seenRequests.push(`${req.target}:${req.action}:${req.varsSnapshot.threshold}`);
        return {
          ok: true,
          varsPatch: { status: 'approved', approvedBy: 'alice' },
          statePatch: { color: '#059669' },
          message: '审批已通过',
        };
      },
      git: async () => {
        throw new Error('git-gateway timeout');
      },
    },
  });

  const fb = await assistant.dispatch({
    cardId: 'card-approval',
    target: 'fn',
    action: '/fn/canvas/approval-gate',
  });
  assert.equal(fb.ok, true);
  assert.equal(fb.message, '审批已通过');
  assert.deepEqual(seenRequests, ['fn:/fn/canvas/approval-gate:50']);

  const updated = store.getCard('card-approval')!;
  assert.equal(updated.vars.status, 'approved');
  assert.equal(updated.vars.approvedBy, 'alice');
  assert.equal(updated.state.color, '#059669');

  const downstream = store.getCard('card-pi')!;
  assert.deepEqual(downstream.vars._upstream, {
    from: 'card-approval',
    vars: { status: 'approved', approvedBy: 'alice' },
  });

  const errFb = await assistant.dispatch({
    cardId: 'card-git',
    target: 'git',
    action: '/repos/sync',
  });
  assert.equal(errFb.ok, false);
  assert.match(errFb.error || '', /timeout/);

  assert.equal(assistant.getLogs().length, 2);
  assert.equal(assistant.getLogs()[0].status, 'error');
  assert.equal(assistant.getLogs()[1].status, 'ok');
});
