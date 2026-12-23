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
  preserveManualContentBlocks,
  resolveFlowDropHint,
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

test('resolveFlowDropHint: 放宽行内落点，支持组件中间与缝隙插入', () => {
  const rows = [
    { top: 0, height: 40, left: 0, width: 300, blocks: [{ left: 0, width: 300 }] },
    {
      top: 48,
      height: 40,
      left: 0,
      width: 300,
      blocks: [
        { left: 0, width: 96 },
        { left: 102, width: 96 },
        { left: 204, width: 96 },
      ],
    },
  ];

  // 单组件行：中间区域按左右半区并入同一行，只有上下极窄边缘才是整行插行
  assert.deepEqual(resolveFlowDropHint(rows, 60, 20), { kind: 'in-row-before', row: 0, col: 0 });
  assert.deepEqual(resolveFlowDropHint(rows, 240, 20), { kind: 'in-row-after', row: 0, col: 0 });
  assert.deepEqual(resolveFlowDropHint(rows, 150, 2), { kind: 'row-before', row: 0 });
  assert.deepEqual(resolveFlowDropHint(rows, 150, 38), { kind: 'row-after', row: 0 });

  // 多组件行：组件中间、组件缝隙都能准确插到中间
  assert.deepEqual(resolveFlowDropHint(rows, 40, 68), { kind: 'in-row-before', row: 1, col: 0 });
  assert.deepEqual(resolveFlowDropHint(rows, 100, 68), { kind: 'in-row-before', row: 1, col: 1 });
  assert.deepEqual(resolveFlowDropHint(rows, 155, 68), { kind: 'in-row-before', row: 1, col: 2 });
  assert.deepEqual(resolveFlowDropHint(rows, 280, 68), { kind: 'in-row-after', row: 1, col: 2 });

  // 上下边缘仍可整行插到前/后；行间隙吸附为下一行前插行
  assert.deepEqual(resolveFlowDropHint(rows, 100, 49), { kind: 'row-before', row: 1 });
  assert.deepEqual(resolveFlowDropHint(rows, 100, 87), { kind: 'row-after', row: 1 });
  assert.deepEqual(resolveFlowDropHint(rows, 100, 44), { kind: 'row-before', row: 1 });
});

test('contentFlowOps: 行内中段插入能正确重排分量', () => {
  const items: ContentFlowItem[] = [
    [
      { type: 'button', id: 'sum', label: '求和', variant: 'primary' },
      { type: 'button', id: 'avg', label: '均值', variant: 'secondary' },
      { type: 'button', id: 'join', label: '拼接', variant: 'secondary' },
    ],
  ];
  const moved = applyFlowDrop(items, [0, 0], { kind: 'in-row-before', row: 0, col: 2 });
  assert.deepEqual(
    (moved[0] as any[]).map((b) => b.id),
    ['avg', 'sum', 'join']
  );
});

test('preserveManualContentBlocks: 脚本重算 contents 时保留手工添加的输入组件', () => {
  const manual = [
    { type: 'text', text: '有效 3 路 [1, 2, 10] → 汇总=13' },
    [
      { type: 'button', id: 'm_sum', label: '求和' },
      { type: 'button', id: 'm_avg', label: '均值' },
      { type: 'button', id: 'm_list', label: '拼接' },
    ],
    { type: 'textarea', id: 'textarea-mx1abcde', bind: 'note_mx1abcde', placeholder: '请输入多行内容' },
  ];
  const generated = [
    { type: 'text', text: '有效 3 路 [1, 2, 10] → 汇总=13' },
    [
      { type: 'button', id: 'm_sum', label: '求和', variant: 'primary' },
      { type: 'button', id: 'm_avg', label: '均值', variant: 'secondary' },
      { type: 'button', id: 'm_list', label: '拼接', variant: 'secondary' },
    ],
  ];
  const merged = preserveManualContentBlocks(manual, generated);
  assert.equal(merged.length, 3);
  assert.equal((merged[2] as any).id, 'textarea-mx1abcde');
  assert.equal(merged[0] as any, generated[0]);

  // 脚本动态移除的普通块（非检查器手工 id）不应被错误保留
  const withDynamic = [
    ...generated,
    { type: 'button', id: 'm_dynamic', label: '动态按钮' },
  ];
  const merged2 = preserveManualContentBlocks([...withDynamic, { type: 'textarea', id: 'textarea-mx1abcde' }], generated);
  assert.equal(merged2.length, 3);
  assert.equal((merged2[2] as any).id, 'textarea-mx1abcde');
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
