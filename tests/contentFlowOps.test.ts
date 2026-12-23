import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendFlowBlock,
  applyFlowDrop,
  deleteFlowBlock,
  duplicateFlowBlock,
  findPathByBlockKey,
  fromFlowGrid,
  getBlockKey,
  mergeButtonIntoTailRow,
  mergeFlowBlockWithPrevRow,
  patchFlowBlock,
  splitFlowBlockToOwnRow,
  toFlowGrid,
} from '../src/core/editor/contentFlowOps.ts';
import {
  BUILTIN_BLOCK_EDITOR_METAS,
  getBuiltinBlockEditorMeta,
  summarizeBlock,
} from '../src/core/editor/blockEditorMeta.ts';
import type { ContentFlowItem } from '../src/core/types.ts';

test('contentFlowOps: append, patch, duplicate, split, merge, delete work purely without mutating inputs', () => {
  const initial: ContentFlowItem[] = [
    { type: 'text', text: '标题说明' },
    { type: 'button', id: 'btn-1', label: '提交', variant: 'primary' },
  ];
  const snapshot = JSON.stringify(initial);

  const appended = appendFlowBlock(initial, {
    type: 'input',
    id: 'inp-1',
    bind: 'query',
    placeholder: '关键词',
  });
  assert.equal(JSON.stringify(initial), snapshot);
  assert.deepEqual(appended.path, [2, 0]);
  assert.equal(appended.next.length, 3);

  const patched = patchFlowBlock(appended.next, [2, 0], { bind: 'searchTerm', placeholder: undefined });
  const patchedInput = patched[2] as any;
  assert.equal(patchedInput.bind, 'searchTerm');
  assert.equal('placeholder' in patchedInput, false);

  const merged = mergeFlowBlockWithPrevRow(patched, [2, 0]);
  assert.ok(merged);
  assert.equal(merged.next.length, 2);
  assert.ok(Array.isArray(merged.next[1]));
  assert.equal((merged.next[1] as any[]).length, 2);

  const split = splitFlowBlockToOwnRow(merged.next, [1, 1]);
  assert.ok(split);
  assert.equal(split.next.length, 3);
  assert.equal(Array.isArray(split.next[1]), false);

  const dup = duplicateFlowBlock(split.next, [1, 0], 'copy1');
  assert.ok(dup);
  assert.equal(dup.next.length, 4);
  assert.equal((dup.next[2] as any).id, 'button-copy1');

  const deleted = deleteFlowBlock(dup.next, [2, 0]);
  assert.equal(deleted.length, 3);
});

test('contentFlowOps: applyFlowDrop and mergeButtonIntoTailRow reorder and merge rows accurately', () => {
  const items: ContentFlowItem[] = [
    { type: 'text', text: 'A' },
    { type: 'button', id: 'b1', label: '甲', variant: 'primary' },
    { type: 'button', id: 'b2', label: '乙', variant: 'secondary' },
  ];

  const mergedTail = mergeButtonIntoTailRow(items, [2, 0]);
  assert.equal(mergedTail.length, 2);
  assert.ok(Array.isArray(mergedTail[1]));
  assert.deepEqual(
    (mergedTail[1] as any[]).map((b) => b.id),
    ['b1', 'b2']
  );

  const movedBefore = applyFlowDrop(mergedTail, [1, 1], { kind: 'row-before', row: 0 });
  assert.equal(movedBefore.length, 3);
  assert.equal((movedBefore[0] as any).id, 'b2');

  const grid = toFlowGrid(movedBefore);
  assert.deepEqual(fromFlowGrid(grid), movedBefore);
  const key = getBlockKey(grid[0][0] as any, [0, 0]);
  assert.deepEqual(findPathByBlockKey(grid, key), [0, 0]);
});

test('blockEditorMeta: all 15 built-in blocks provide createDefault, fields, and summary', () => {
  assert.equal(BUILTIN_BLOCK_EDITOR_METAS.length, 15);
  for (const meta of BUILTIN_BLOCK_EDITOR_METAS) {
    assert.equal(getBuiltinBlockEditorMeta(meta.type), meta);
    const created = meta.createDefault('test1');
    assert.equal(created.type, meta.type);
    assert.ok(meta.fields.length > 0, `${meta.type} should expose editable fields`);
    assert.ok(summarizeBlock(created as any, meta).length > 0);
  }
  const inputMeta = getBuiltinBlockEditorMeta('input');
  assert.ok(inputMeta?.fields.some((f) => f.key === 'bind'));
});
