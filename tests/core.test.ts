import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addBlockToContents,
  duplicateBlockInContents,
  moveBlockByDrop,
  removeBlockFromContents,
  toGrid,
  updateBlockInContents,
} from '../src/core/contentFlowOps';
import { CanvasStore } from '../src/core/store';
import { createAtlasCordisContext, createInitialCardsFromCordis } from '../src/plugins/bootstrap';

test('CanvasStore：单份 state + vars 更新与保留外观键映射', () => {
  const cordis = createAtlasCordisContext();
  const store = new CanvasStore({
    roomId: 'r1',
    title: 'test',
    cards: createInitialCardsFromCordis(cordis),
    edges: [],
    updatedAt: new Date().toISOString(),
  });

  store.patchCardVars('card-approval', { threshold: 85, comment: 'ok', color: '#059669' });
  const card = store.getCard('card-approval')!;
  assert.equal(card.vars.threshold, 85);
  assert.equal(card.vars.comment, 'ok');
  assert.equal(card.state.color, '#059669');

  store.patchCardVars('card-approval', {}, ['comment']);
  assert.equal('comment' in store.getCard('card-approval')!.vars, false);
});

test('contentFlowOps：经 Cordis 创建积木并验证添加、修改、复制、删除与直接拖拽并同行/拆行', () => {
  const cordis = createAtlasCordisContext();
  let contents = createInitialCardsFromCordis(cordis)['card-approval'].state.contents;

  const sld = cordis.getBlock('slider')!.createDefault();
  contents = addBlockToContents(contents, sld);
  contents = updateBlockInContents(contents, sld.id, { step: 0.5, min: 0, max: 10 });
  const updated = toGrid(contents).flat().find((b) => b.id === sld.id);
  assert.equal(updated?.type === 'slider' ? updated.step : null, 0.5);

  const dup = duplicateBlockInContents(contents, 't-1');
  assert.ok(dup.newId);
  contents = dup.contents;

  contents = moveBlockByDrop(contents, 'i-1', 't-1', 'right');
  const firstRow = toGrid(contents)[0];
  assert.deepEqual(firstRow.map((b) => b.id), ['t-1', 'i-1']);

  contents = moveBlockByDrop(contents, 'i-1', 't-1', 'after');
  const gridAfterSplit = toGrid(contents);
  assert.deepEqual(gridAfterSplit[0].map((b) => b.id), ['t-1']);
  assert.deepEqual(gridAfterSplit[1].map((b) => b.id), ['i-1']);

  contents = removeBlockFromContents(contents, dup.newId!);
  assert.equal(toGrid(contents).flat().some((b) => b.id === dup.newId), false);
});
