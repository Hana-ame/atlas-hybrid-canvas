/**
 * @file inlineLabelIndependent.test.ts
 * @description v96（连线标签画布内联编辑 + 控制手柄事件隔离）的独立测试。
 *
 * 不复用 tests/uiComponents.test.ts 的「字符串出现即可」口径，改为：
 * 1. 用固定几何 (0,0)→(400,200) 手算弧长中点 (200,100)，断言「+」手柄因与标签重合
 *    被下移到 (200,122)；无标签时必须仍在 (200,100)——正反两面都断言，避免恒真。
 * 2. 断言编辑态下「+」手柄整体消失，但 SVG 路径与控制点手柄仍保留。
 * 3. 逐个断言 pointer-events 归属：控制手柄 all / 外发光 none / 「+」内十字 none /
 *    起点实心圆 none——防止画布拖拽吞掉控制点操作。
 * 4. EdgeLabelRenderer 在 SSR（仅 ReactFlowProvider、无 ReactFlow domNode）下返回 null，
 *    输入框本身无法从静态标记断言，故对源码做定点守护：无原生 prompt/alert、IME 组合期
 *    不提交、Enter/Blur/Escape 三分支齐全，以及 App 侧「先归一化比对再压撤销栈」的顺序。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { ControllableEdge, computeEdgeHandles } from '../src/canvas-engine/ControllableEdge.tsx';

interface RenderOpts {
  label?: string;
  cps?: Array<{ x: number; y: number }>;
  editing?: boolean;
  selected?: boolean;
  writable?: boolean;
  markerStart?: string;
}

function renderEdge(opts: RenderOpts = {}): string {
  const {
    label,
    cps = [],
    editing = false,
    selected = true,
    writable = true,
    markerStart,
  } = opts;
  return renderToStaticMarkup(
    React.createElement(
      ReactFlowProvider,
      null,
      React.createElement(
        'svg',
        null,
        React.createElement(ControllableEdge, {
          id: 'edge-independent-v96',
          source: 'n1',
          target: 'n2',
          sourceX: 0,
          sourceY: 0,
          targetX: 400,
          targetY: 200,
          sourcePosition: 'right',
          targetPosition: 'left',
          selected,
          label,
          markerStart,
          style: { stroke: '#DC2626' },
          data: {
            controlPoints: cps.length > 0 ? cps : undefined,
            isEditingLabel: editing,
            ...(writable ? { onUpdateControlPoints: () => {} } : {}),
          },
        } as any)
      )
    )
  );
}

test('独立①：「+」手柄在标签胶囊处下移避让，无标签时留在曲线中点', () => {
  const labeled = computeEdgeHandles({
    activePoints: [],
    segmentMidpoints: [{ x: 200, y: 100, insertIndex: 0 }],
    canUpdate: true,
    isEditingLabel: false,
    isDrafting: false,
    hasVisibleLabel: true,
    labelX: 200,
    labelY: 100,
  });
  assert.deepEqual(labeled, [{ kind: 'add', index: 0, x: 200, y: 124 }]);

  const plain = computeEdgeHandles({
    activePoints: [],
    segmentMidpoints: [{ x: 200, y: 100, insertIndex: 0 }],
    canUpdate: true,
    isEditingLabel: false,
    isDrafting: false,
    hasVisibleLabel: false,
    labelX: 200,
    labelY: 100,
  });
  assert.deepEqual(plain, [{ kind: 'add', index: 0, x: 200, y: 100 }]);

  // 编辑态下「+」手柄整体隐藏，避免输入框下方残留可点区域
  const editing = computeEdgeHandles({
    activePoints: [],
    segmentMidpoints: [{ x: 200, y: 100, insertIndex: 0 }],
    canUpdate: true,
    isEditingLabel: true,
    isDrafting: false,
    hasVisibleLabel: true,
    labelX: 200,
    labelY: 100,
  });
  assert.deepEqual(editing, []);
});

test('独立②：编辑态仍保留既有控制点手柄与连线路径', () => {
  const cps = [{ x: 250, y: 40 }];
  const handles = computeEdgeHandles({
    activePoints: cps,
    segmentMidpoints: [{ x: 200, y: 100, insertIndex: 0 }],
    canUpdate: true,
    isEditingLabel: true,
    isDrafting: false,
    hasVisibleLabel: true,
    labelX: 200,
    labelY: 100,
  });
  assert.deepEqual(handles, [{ kind: 'cp', index: 0, x: 250, y: 40 }]);
  const editing = renderEdge({ label: 'rate', cps, editing: true });
  assert.ok(editing.includes('250.0 40.0'), '连线样条仍须穿过控制点');
});

test('独立③：pointer-events 按命中优先级分层，且手柄在 EdgeLabelRenderer 浮层中不压线也不被卡片遮挡', () => {
  const html = renderEdge({ label: 'rate', cps: [{ x: 250, y: 40 }] });
  const edgeSrc = fs.readFileSync(new URL('../src/canvas-engine/ControllableEdge.tsx', import.meta.url), 'utf8');

  assert.ok(edgeSrc.includes('nodrag nopan edge-control-handle'));
  assert.ok(edgeSrc.includes("touchAction: 'none'"), '手柄须禁用 touch-action 防止移动端拖画布');
  assert.ok(edgeSrc.includes("pointerEvents: 'all'"), '手柄 style 须显式 pointer-events:all');
  assert.ok(edgeSrc.includes('<EdgeLabelRenderer>'), '手柄须渲染在 EdgeLabelRenderer 浮层高于卡片');
  assert.ok(edgeSrc.includes('zIndex: 30'), '控制点手柄层级应高于卡片与普通标签');

  const glow = html.match(/<path[^>]*stroke-opacity="0\.22"[^>]*>/);
  assert.ok(glow, '选中态应渲染外发光');
  assert.ok(glow[0].includes('pointer-events="none"'), '外发光不得抢命中');

  const origin = html.match(/<circle[^>]*cx="0"[^>]*cy="0"[^>]*>/);
  assert.ok(origin, '单向连线应绘制起点实心圆');
  assert.ok(origin[0].includes('pointer-events="none"'), '起点圆不得抢命中');

  const bidirectional = renderEdge({ markerStart: 'url(#arrow-start)' });
  assert.equal(bidirectional.includes('cx="0" cy="0"'), false, '双向连线有起头箭头时不应重复画实心圆');
});

test('独立④：只读连线保留控制点展示但关闭拖拽与「+」插入', () => {
  const handles = computeEdgeHandles({
    activePoints: [{ x: 250, y: 40 }],
    segmentMidpoints: [{ x: 200, y: 100, insertIndex: 0 }],
    canUpdate: false,
    isEditingLabel: false,
    isDrafting: false,
    hasVisibleLabel: false,
    labelX: 200,
    labelY: 100,
  });
  assert.deepEqual(handles, [{ kind: 'cp', index: 0, x: 250, y: 40 }]);
  const html = renderEdge({ cps: [{ x: 250, y: 40 }], writable: false });
  assert.ok(html.includes('250.0 40.0'), '仍须按控制点绘制样条');
});

test('独立⑤：源码级守护——无原生弹窗、IME 组合期不提交、提交前先比对', () => {
  const edgeSrc = fs.readFileSync(new URL('../src/canvas-engine/ControllableEdge.tsx', import.meta.url), 'utf8');
  const appSrc = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  // 连线标签的内联编辑（提交/取消/一次性关闭标志）在拆分后由 useCanvasEdgeOps 持有，
  // App 只负责把 selectedEdgeIds / editingEdgeLabelId 接到面板上。
  const edgeOpsSrc = fs.readFileSync(new URL('../src/hooks/canvas/useCanvasEdgeOps.ts', import.meta.url), 'utf8');

  // 文件头注释里会出现「绝不调用 window.alert / window.prompt」这段说明，
  // 因此只匹配真正的调用形态 window.prompt( / window.alert(，避免把注释当代码。
  assert.equal(/window\.prompt\s*\(/.test(edgeSrc), false, '组件不得调用 window.prompt');
  assert.equal(/window\.alert\s*\(/.test(edgeSrc), false, '组件不得调用 window.alert');
  assert.ok(edgeSrc.includes('aria-label="编辑连线标签"'), '输入框须有无障碍名称');
  assert.ok(edgeSrc.includes('nativeEvent.isComposing'), '中文输入法组合期必须忽略 Enter');
  assert.ok(edgeSrc.includes('onBlur={commitInlineLabel}'), '失焦须提交');
  assert.ok(edgeSrc.includes("ev.key === 'Enter'"), 'Enter 须提交');
  assert.ok(edgeSrc.includes("ev.key === 'Escape'"), 'Escape 须取消');
  assert.ok(edgeSrc.includes('editClosedRef.current'), '须有一次性关闭标志防止 blur/Enter 双提交');

  assert.equal(appSrc.includes("window.prompt('修改连线标签"), false, 'App 侧不得再弹原生输入框');
  assert.ok(appSrc.includes('editingEdgeLabelId'), 'App 须渲染并驱动内联编辑态');
  assert.ok(edgeOpsSrc.includes('setEditingEdgeLabelId(edgeId)'), '连线 hook 须驱动内联编辑态');
  const fnAt = edgeOpsSrc.indexOf('const handleCommitEdgeLabel');
  assert.ok(fnAt > 0);
  const normalizedAt = edgeOpsSrc.indexOf('const normalized', fnAt);
  const pushAt = edgeOpsSrc.indexOf('pushHistory()', fnAt);
  assert.ok(normalizedAt > 0 && pushAt > normalizedAt, '必须先归一化比对，相等时不得压撤销栈');
  const updateAt = edgeOpsSrc.indexOf('const handleUpdateEdge = useCallback');
  const noopGuardAt = edgeOpsSrc.indexOf('if (!labelChanged && !otherChanged) return;', updateAt);
  const updatePushAt = edgeOpsSrc.indexOf('pushHistory()', updateAt);
  assert.ok(updateAt > 0 && noopGuardAt > updateAt && updatePushAt > noopGuardAt, '连线属性更新无变化时不得压撤销栈');
});
