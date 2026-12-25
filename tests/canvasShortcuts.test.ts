import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dispatchCanvasShortcutKey } from '../src/hooks/canvas/useCanvasShortcuts.ts';
import type { CanvasShortcutsOptions } from '../src/hooks/canvas/useCanvasShortcuts.ts';

function makeKeyEvent(
  key: string,
  opts: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; tagName?: string; isContentEditable?: boolean } = {}
) {
  let prevented = false;
  const event = {
    key,
    ctrlKey: !!opts.ctrlKey,
    metaKey: !!opts.metaKey,
    shiftKey: !!opts.shiftKey,
    target: { tagName: opts.tagName ?? 'DIV', isContentEditable: !!opts.isContentEditable },
    preventDefault() { prevented = true; },
  } as unknown as KeyboardEvent;
  return { event, wasPrevented: () => prevented };
}

function makeOptions() {
  const calls: string[] = [];
  const options: CanvasShortcutsOptions = {
    onToggleSearch: () => calls.push('search'),
    onUndo: () => calls.push('undo'),
    onRedo: () => calls.push('redo'),
    onDuplicateSelected: () => calls.push('duplicate'),
    onDeleteSelected: () => calls.push('delete'),
    onFitView: () => calls.push('fit'),
    onEscape: () => calls.push('escape'),
  };
  return { calls, options };
}

test('dispatchCanvasShortcutKey: Ctrl/Cmd+D 复制、F/0 适配视图、删除/撤销/搜索/退出均真实分派', () => {
  const { calls, options } = makeOptions();

  const d = makeKeyEvent('d', { ctrlKey: true });
  dispatchCanvasShortcutKey(d.event, options);
  assert.deepEqual(calls, ['duplicate']);
  assert.equal(d.wasPrevented(), true);

  const f = makeKeyEvent('F');
  dispatchCanvasShortcutKey(f.event, options);
  assert.equal(f.wasPrevented(), true);

  const zero = makeKeyEvent('0');
  dispatchCanvasShortcutKey(zero.event, options);
  assert.equal(zero.wasPrevented(), true);
  assert.deepEqual(calls, ['duplicate', 'fit', 'fit']);

  const del = makeKeyEvent('Delete');
  dispatchCanvasShortcutKey(del.event, options);
  const backspace = makeKeyEvent('Backspace');
  dispatchCanvasShortcutKey(backspace.event, options);
  assert.deepEqual(calls.slice(-2), ['delete', 'delete']);

  const undo = makeKeyEvent('z', { ctrlKey: true });
  dispatchCanvasShortcutKey(undo.event, options);
  const redo = makeKeyEvent('z', { ctrlKey: true, shiftKey: true });
  dispatchCanvasShortcutKey(redo.event, options);
  const redoY = makeKeyEvent('y', { metaKey: true });
  dispatchCanvasShortcutKey(redoY.event, options);
  assert.deepEqual(calls.slice(-3), ['undo', 'redo', 'redo']);

  const kEdit = makeKeyEvent('k', { ctrlKey: true, tagName: 'INPUT' });
  dispatchCanvasShortcutKey(kEdit.event, options);
  assert.equal(calls.at(-1), 'search');
  assert.equal(kEdit.wasPrevented(), true);

  const esc = makeKeyEvent('Escape');
  dispatchCanvasShortcutKey(esc.event, options);
  assert.equal(calls.at(-1), 'escape');
});

test('dispatchCanvasShortcutKey: 输入框/可编辑区域内不触发 Ctrl+D、F/0、Delete', () => {
  for (const target of [
    { tagName: 'INPUT', isContentEditable: false },
    { tagName: 'TEXTAREA', isContentEditable: false },
    { tagName: 'DIV', isContentEditable: true },
  ]) {
    const { calls, options } = makeOptions();
    for (const ev of [
      makeKeyEvent('d', { ctrlKey: true, ...target }),
      makeKeyEvent('f', target),
      makeKeyEvent('0', target),
      makeKeyEvent('Delete', target),
    ]) {
      dispatchCanvasShortcutKey(ev.event, options);
      assert.equal(ev.wasPrevented(), false);
    }
    assert.deepEqual(calls, []);
  }
});

test('App.tsx 真实绑定 Ctrl+D 复制与 F/0 适配视图回调', () => {
  const appSrc = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const block = appSrc.match(/useCanvasShortcuts\(\{[\s\S]*?\n  \}\);/);
  assert.ok(block, 'App.tsx 应包含 useCanvasShortcuts 调用块');
  assert.match(block[0], /onDuplicateSelected:\s*groupOps\.handleDuplicateSelectedGroup/);
  assert.match(block[0], /onFitView:\s*\(\)\s*=>\s*void rf\.fitView\(/);
  assert.match(block[0], /onDeleteSelected:\s*groupOps\.deleteSelected/);
  assert.match(block[0], /onToggleSearch:\s*toggleSearchOpen/);
});
