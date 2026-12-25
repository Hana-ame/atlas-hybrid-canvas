import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { markDraggingNodeClasses } from '../src/hooks/canvas/useCanvasRfNodesSync.ts';

const makeNode = (id: string, className?: string) => ({ id, position: { x: 0, y: 0 }, data: {}, className }) as any;

test('markDraggingNodeClasses: 拖动节点与卡组兄弟节点加类，结束后移除并保留已有类名', () => {
  const nodes = [makeNode('a'), makeNode('b', 'foo'), makeNode('c')];
  const dragging = markDraggingNodeClasses(nodes, new Set(['a', 'b']));
  assert.equal(dragging[0].className, 'atlas-node-dragging');
  assert.equal(dragging[1].className, 'foo atlas-node-dragging');
  assert.equal(dragging[2].className, undefined);
  assert.equal(dragging[2], nodes[2]);

  const stopped = markDraggingNodeClasses(dragging, new Set());
  assert.equal(stopped[0].className, undefined);
  assert.equal(stopped[1].className, 'foo');
  assert.equal(stopped[2].className, undefined);
});

test('拖动样式：拖动中禁用 transform 过渡，非拖动保留 260ms 程序化平滑过渡', () => {
  const css = fs.readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  const syncSrc = fs.readFileSync(new URL('../src/hooks/canvas/useCanvasRfNodesSync.ts', import.meta.url), 'utf8');
  assert.match(css, /\.react-flow__node-widget:not\(\.dragging\):not\(\.atlas-node-dragging\)\s*\{[^}]*transition:\s*transform 260ms/);
  assert.match(css, /\.react-flow__node-widget\.atlas-node-dragging\s*\{\s*transition:\s*none !important;/);
  assert.match(syncSrc, /markDraggingNodeClasses\(applyNodeChanges\(safeChanges, prev\), draggingIdsSnapshot\)/);
});
