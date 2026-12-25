import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyNodeChanges, type Node } from '@xyflow/react';
import {
  applyPendingNodeSelection,
  buildAnnotationDragFinal,
  buildGroupSiblingDragEndChanges,
  clearDraggingNodeState,
  hasLiveDraggingNode,
  markDraggingNodeClasses,
  pruneStaleDraggingNodeIds,
  shouldCommitDragFinal,
} from '../src/hooks/canvas/useCanvasRfNodesSync.ts';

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

test('卡组兄弟节点拖拽结束：生成 dragging:false 并清理 dragging ref 与 atlas-node-dragging 类', () => {
  const n1 = { id: 'n1', type: 'widget', position: { x: 50, y: 20 }, data: {}, className: 'custom-card' } as any;
  const n2 = { id: 'n2', type: 'widget', position: { x: 250, y: 20 }, data: {}, className: 'custom-card' } as any;
  const dragging = new Set(['n1', 'n2']);
  let nodes = applyNodeChanges<Node>(
    [
      { id: 'n1', type: 'position', position: { x: 50, y: 20 }, dragging: true },
      { id: 'n2', type: 'position', position: { x: 250, y: 20 }, dragging: true },
    ],
    [n1, n2]
  );
  nodes = markDraggingNodeClasses(nodes, dragging);
  assert.equal((nodes[1] as any).dragging, true);
  assert.equal(nodes[1].className, 'custom-card atlas-node-dragging');

  const ownerEndChange = { id: 'n1', type: 'position', position: { x: 50, y: 20 }, dragging: false } as const;
  const siblingChanges = buildGroupSiblingDragEndChanges({
    siblings: ['n2'],
    explicitPosIds: new Set(['n1']),
    curNodes: nodes,
    draggingNodeIds: dragging,
  });
  dragging.delete('n1');

  assert.equal(dragging.has('n2'), false);
  assert.equal(siblingChanges.length, 1);
  assert.equal((siblingChanges[0] as any).id, 'n2');
  assert.equal((siblingChanges[0] as any).dragging, false);
  nodes = markDraggingNodeClasses(applyNodeChanges<Node>([ownerEndChange, ...siblingChanges], nodes), dragging);
  assert.equal(dragging.size, 0);
  assert.equal((nodes[0] as any).dragging, false);
  assert.equal((nodes[1] as any).dragging, false);
  assert.equal(nodes[1].className, 'custom-card');

  const explicitRef = new Set(['n2']);
  const explicitChanges = buildGroupSiblingDragEndChanges({
    siblings: ['n2'],
    explicitPosIds: new Set(['n2']),
    curNodes: nodes,
    draggingNodeIds: explicitRef,
  });
  assert.equal(explicitChanges.length, 0);
  assert.equal(explicitRef.has('n2'), true);

  const syncSrc = fs.readFileSync(new URL('../src/hooks/canvas/useCanvasRfNodesSync.ts', import.meta.url), 'utf8');
  assert.match(syncSrc, /lod === 'macro'[\s\S]*?draggingNodeIdsRef\.current\.clear\(\)/);
  assert.match(syncSrc, /ch\.type === 'remove'[\s\S]*?draggingNodeIdsRef\.current\.delete\(ch\.id\)/);
});

test('buildGroupSiblingDragEndChanges: 跳过未 dragging 兄弟、兜底历史残留 dragging 并同帧去重', () => {
  const n1 = { id: 'n1', position: { x: 0, y: 0 }, data: {}, dragging: false } as any;
  const n2 = { id: 'n2', position: { x: 80, y: 0 }, data: {}, dragging: false } as any;
  const n3 = { id: 'n3', position: { x: 160, y: 0 }, data: {}, dragging: true } as any;

  // no-op：兄弟未被标记 dragging，不产生 synthetic change
  const noopDraggingRef = new Set(['n1']);
  const noopHandled = new Set<string>();
  const noopChanges = buildGroupSiblingDragEndChanges({
    siblings: ['n2'],
    explicitPosIds: new Set(['n1']),
    curNodes: [n1, n2],
    draggingNodeIds: noopDraggingRef,
    handledSiblingIds: noopHandled,
  });
  assert.equal(noopChanges.length, 0);
  assert.equal(noopHandled.size, 0);
  assert.equal(noopDraggingRef.has('n2'), false);

  // 历史残留 sibNode.dragging === true：即使不在 ref 里也要生成 dragging:false 兜底
  const staleRef = new Set<string>();
  const staleHandled = new Set<string>();
  const staleChanges = buildGroupSiblingDragEndChanges({
    siblings: ['n3'],
    explicitPosIds: new Set(['n1']),
    curNodes: [n1, n2, n3],
    draggingNodeIds: staleRef,
    handledSiblingIds: staleHandled,
  });
  assert.equal(staleChanges.length, 1);
  assert.equal((staleChanges[0] as any).id, 'n3');
  assert.equal((staleChanges[0] as any).dragging, false);
  assert.equal(staleHandled.has('n3'), true);

  // 同帧多次 dragging:false 事件对同一兄弟只生成一条 change
  const multiRef = new Set(['n2', 'n3']);
  const multiHandled = new Set<string>();
  const first = buildGroupSiblingDragEndChanges({
    siblings: ['n2', 'n3'],
    explicitPosIds: new Set(['n1']),
    curNodes: [n1, n2, n3],
    draggingNodeIds: multiRef,
    handledSiblingIds: multiHandled,
  });
  const second = buildGroupSiblingDragEndChanges({
    siblings: ['n2', 'n3'],
    explicitPosIds: new Set(['n1']),
    curNodes: [n1, n2, n3],
    draggingNodeIds: multiRef,
    handledSiblingIds: multiHandled,
  });
  assert.equal(first.length, 2);
  assert.equal(second.length, 0);
  assert.equal(multiRef.size, 0);
});

test('shouldCommitDragFinal: 无位移拖动不写入历史，坐标变化或节点缺失时写入', () => {
  assert.equal(shouldCommitDragFinal({ x: 10, y: 20 }, 10, 20), false);
  assert.equal(shouldCommitDragFinal({ x: 10, y: 20 }, 11, 20), true);
  assert.equal(shouldCommitDragFinal({ x: 10, y: 20 }, 10, 21), true);
  assert.equal(shouldCommitDragFinal(undefined, 10, 20), true);
});

test('拖拽状态泄漏防护：陈旧 ID 可裁剪/判活，取消拖拽可清标志与类名', () => {
  const ref = new Set(['alive', 'gone', 'ann-node:ann-alive', 'ann-node:ann-gone']);
  const removed = pruneStaleDraggingNodeIds(ref, { alive: {} }, { 'ann-alive': {} });
  assert.deepEqual(removed.sort(), ['ann-node:ann-gone', 'gone'].sort());
  assert.deepEqual([...ref].sort(), ['alive', 'ann-node:ann-alive'].sort());
  assert.equal(hasLiveDraggingNode(ref, { alive: {} }, { 'ann-alive': {} }), true);
  assert.equal(hasLiveDraggingNode(new Set(['gone', 'ann-node:ann-gone']), { alive: {} }, { 'ann-alive': {} }), false);
  assert.equal(hasLiveDraggingNode(new Set(['ann-node:ann-alive']), {}, { 'ann-alive': {} }), true);

  const nodes = [
    { id: 'a', position: { x: 0, y: 0 }, data: {}, dragging: true, className: 'foo atlas-node-dragging' },
    { id: 'b', position: { x: 0, y: 0 }, data: {}, dragging: false, className: 'foo atlas-node-dragging' },
    { id: 'c', position: { x: 0, y: 0 }, data: {}, dragging: false, className: 'foo' },
  ] as any[];
  const cleared = clearDraggingNodeState(nodes);
  assert.equal((cleared[0] as any).dragging, false);
  assert.equal(cleared[0].className, 'foo');
  assert.equal(cleared[1].className, 'foo');
  assert.equal(cleared[2].className, 'foo');
});

test('applyPendingNodeSelection: 仅把待选中新节点标为 selected 并保留其他节点引用', () => {
  const nodes = [
    { id: 'old', position: { x: 0, y: 0 }, data: {}, selected: true },
    { id: 'new1', position: { x: 0, y: 0 }, data: {} },
    { id: 'new2', position: { x: 0, y: 0 }, data: {}, selected: false },
  ] as any[];
  const out = applyPendingNodeSelection(nodes, new Set(['new1', 'new2']));
  assert.equal(out[0], nodes[0]);
  assert.equal((out[1] as any).selected, true);
  assert.equal((out[2] as any).selected, true);
  assert.equal(applyPendingNodeSelection(nodes, new Set()), nodes);
});

test('buildAnnotationDragFinal: 注释无位移拖动不写历史，坐标变化才提交，缺失注释忽略', () => {
  const anns = { a1: { id: 'a1', x: 10, y: 20 } };
  assert.equal(buildAnnotationDragFinal(anns, 'a1', 10, 20), null);
  assert.deepEqual(buildAnnotationDragFinal(anns, 'a1', 11, 20), { id: 'a1', x: 11, y: 20 });
  assert.deepEqual(buildAnnotationDragFinal(anns, 'a1', 10, 25), { id: 'a1', x: 10, y: 25 });
  assert.equal(buildAnnotationDragFinal(anns, 'missing', 0, 0), null);
});

test('拖拽取消/陈旧清理已接入真实调用路径：groupOps 取消拖拽、viewport 判活、注释提交走 no-op 检查', () => {
  const syncSrc = fs.readFileSync(new URL('../src/hooks/canvas/useCanvasRfNodesSync.ts', import.meta.url), 'utf8');
  const viewportSrc = fs.readFileSync(new URL('../src/hooks/canvas/useCanvasViewport.ts', import.meta.url), 'utf8');
  const groupOpsSrc = fs.readFileSync(new URL('../src/hooks/canvas/useCanvasGroupOps.ts', import.meta.url), 'utf8');
  const appSrc = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(syncSrc, /buildAnnotationDragFinal\(/);
  assert.match(syncSrc, /pruneStaleDraggingNodeIds\(/);
  assert.match(viewportSrc, /hasLiveDraggingNode\(draggingNodeIdsRef\.current/);
  assert.match(groupOpsSrc, /onCancelNodeDrag\?\.\(\)/);
  assert.match(groupOpsSrc, /pendingSelectNodeIdsRef\.current = createdIdSet/);
  assert.match(appSrc, /cancelDraggingNodeState/);
  assert.match(appSrc, /effectiveAnnotationsRef, pendingSelectNodeIdsRef/);
  // StrictMode 双调 setState updater 安全：待选中集合必须在 setRfNodes updater 外读取并清空
  const pendingReadAt = syncSrc.indexOf('const rawPendingSelect = pendingSelectNodeIdsRef.current;');
  const pendingClearAt = syncSrc.indexOf('if (pendingSelect) pendingSelectNodeIdsRef.current = null;', pendingReadAt);
  const projectionSetAt = syncSrc.indexOf('setRfNodes((prev) => {', pendingReadAt);
  const pendingApplyAt = syncSrc.indexOf('applyPendingNodeSelection(next, pendingSelect)', projectionSetAt);
  assert.ok(
    pendingReadAt > 0 && pendingClearAt > pendingReadAt && projectionSetAt > pendingClearAt && pendingApplyAt > projectionSetAt,
    'pendingSelectNodeIdsRef 不能在 setRfNodes updater 内读取/清空，否则 StrictMode 双调 updater 会丢失选中'
  );
});
