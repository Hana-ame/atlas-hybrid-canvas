import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { dispatchCanvasShortcutKey } from '../src/hooks/canvas/useCanvasShortcuts.ts';
import type { CanvasShortcutsOptions } from '../src/hooks/canvas/useCanvasShortcuts.ts';

function makeKeyEvent(
  key: string,
  opts: {
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    tagName?: string;
    isContentEditable?: boolean;
    repeat?: boolean;
    isComposing?: boolean;
    defaultPrevented?: boolean;
  } = {}
) {
  let prevented = !!opts.defaultPrevented;
  const event = {
    key,
    ctrlKey: !!opts.ctrlKey,
    metaKey: !!opts.metaKey,
    shiftKey: !!opts.shiftKey,
    altKey: !!opts.altKey,
    repeat: !!opts.repeat,
    isComposing: !!opts.isComposing,
    get defaultPrevented() { return prevented; },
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

test('dispatchCanvasShortcutKey: 输入框/可编辑区域/select 内不触发 Ctrl+D、F/0、Delete', () => {
  for (const target of [
    { tagName: 'INPUT', isContentEditable: false },
    { tagName: 'TEXTAREA', isContentEditable: false },
    { tagName: 'SELECT', isContentEditable: false },
    { tagName: 'OPTION', isContentEditable: false },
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

test('dispatchCanvasShortcutKey: 长按 repeat 不重复触发 Ctrl+D 与 F/0', () => {
  const { calls, options } = makeOptions();
  const dRepeat = makeKeyEvent('d', { ctrlKey: true, repeat: true });
  dispatchCanvasShortcutKey(dRepeat.event, options);
  const fRepeat = makeKeyEvent('f', { repeat: true });
  dispatchCanvasShortcutKey(fRepeat.event, options);
  const zeroRepeat = makeKeyEvent('0', { repeat: true });
  dispatchCanvasShortcutKey(zeroRepeat.event, options);
  assert.deepEqual(calls, []);
  assert.equal(dRepeat.wasPrevented(), true);
  assert.equal(fRepeat.wasPrevented(), true);
  assert.equal(zeroRepeat.wasPrevented(), true);
});

test('dispatchCanvasShortcutKey: 输入法 composition 期间不触发 Escape 与 Ctrl+K', () => {
  const { calls, options } = makeOptions();
  const esc = makeKeyEvent('Escape', { tagName: 'INPUT', isComposing: true });
  dispatchCanvasShortcutKey(esc.event, options);
  const k = makeKeyEvent('k', { ctrlKey: true, tagName: 'INPUT', isComposing: true });
  dispatchCanvasShortcutKey(k.event, options);
  assert.deepEqual(calls, []);
  assert.equal(esc.wasPrevented(), false);
  assert.equal(k.wasPrevented(), false);
});

test('dispatchCanvasShortcutKey: 忽略 Alt/Shift 多余修饰键组合、重复 Ctrl+K/Delete 与已 preventDefault 事件', () => {
  const { calls, options } = makeOptions();
  const shouldIgnore = [
    makeKeyEvent('f', { altKey: true }),
    makeKeyEvent('0', { altKey: true }),
    makeKeyEvent('f', { shiftKey: true }),
    makeKeyEvent('d', { ctrlKey: true, altKey: true }),
    makeKeyEvent('d', { ctrlKey: true, shiftKey: true }),
    makeKeyEvent('Delete', { altKey: true }),
    makeKeyEvent('z', { ctrlKey: true, altKey: true }),
    makeKeyEvent('y', { metaKey: true, altKey: true }),
    makeKeyEvent('z', { ctrlKey: true, shiftKey: true, altKey: true }),
  ];
  for (const ev of shouldIgnore) {
    dispatchCanvasShortcutKey(ev.event, options);
    assert.equal(ev.wasPrevented(), false);
  }
  for (const ev of [
    makeKeyEvent('Escape', { defaultPrevented: true }),
    makeKeyEvent('d', { ctrlKey: true, defaultPrevented: true }),
  ]) {
    dispatchCanvasShortcutKey(ev.event, options);
  }
  assert.deepEqual(calls, []);

  const kRepeat = makeKeyEvent('k', { ctrlKey: true, repeat: true });
  dispatchCanvasShortcutKey(kRepeat.event, options);
  const delRepeat = makeKeyEvent('Delete', { repeat: true });
  dispatchCanvasShortcutKey(delRepeat.event, options);
  assert.deepEqual(calls, []);
  assert.equal(kRepeat.wasPrevented(), true);
  assert.equal(delRepeat.wasPrevented(), true);
});

test('App.tsx 真实绑定 Ctrl+D 复制与 F/0 适配视图回调，且 onFitView 使用稳定 useCallback 引用', () => {
  const appSrc = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const block = appSrc.match(/useCanvasShortcuts\(\{[\s\S]*?\n  \}\);/);
  assert.ok(block, 'App.tsx 应包含 useCanvasShortcuts 调用块');
  assert.match(block[0], /onDuplicateSelected:\s*groupOps\.handleDuplicateSelectedGroup/);
  assert.match(block[0], /onFitView:\s*handleFitViewShortcut/);
  assert.match(block[0], /onDeleteSelected:\s*groupOps\.deleteSelected/);
  assert.match(block[0], /onToggleSearch:\s*toggleSearchOpen/);
  assert.match(appSrc, /const handleFitViewShortcut = useCallback\(\(\) => void rf\.fitView\(\{ padding: 0\.16, duration: 240 \}\), \[rf\]\)/);
});
