import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NodeInspectorPanel } from '../src/components/NodeInspectorPanel.tsx';
import { createSeedBlueprint } from '../src/core/templates/seedBlueprint.ts';

function renderInspector(contents: unknown[]) {
  const seed = createSeedBlueprint();
  const firstNode = Object.values(seed.nodes)[0];
  const node = {
    ...firstNode,
    body: '',
    defaultVars: { ...(firstNode.defaultVars ?? {}), contents },
    effectiveVars: {},
    hasLocalOverride: false,
    hasRuntimeVars: false,
  } as any;
  return renderToStaticMarkup(
    React.createElement(NodeInspectorPanel, {
      node,
      scriptLogs: [],
      onClose: () => {},
      onPatchNode: () => {},
      onRunScriptRefresh: () => {},
      onRunButton: () => {},
      onUpdateDefaultVar: () => {},
      onDeleteDefaultVar: () => {},
      onClearScriptLogs: () => {},
      onResetLocal: () => {},
      onDeleteNode: () => {},
      onDuplicateNode: () => {},
      onSaveAsTemplate: () => {},
    })
  );
}

test('统一组件声明：组件块带拖拽手柄与底部虚线框，行内组件水平排列', () => {
  const html = renderInspector([
    { type: 'text', text: '说明文字' },
    [
      { type: 'button', id: 'btn-a', label: '按钮甲', variant: 'primary' },
      { type: 'button', id: 'btn-b', label: '按钮乙', variant: 'secondary' },
    ],
    { type: 'button', id: 'btn-c', label: '按钮丙', variant: 'success' },
  ]);

  assert.ok(html.includes('统一组件声明'));
  // 每个声明块都渲染可拖动的抓手
  assert.ok(html.includes('aria-label="拖动组件"'));
  assert.ok(html.includes('draggable="true"'));
  // 底部虚线框：把按钮拖入合并成一行
  assert.ok(html.includes('把按钮拖到这里，和按钮并成一行'));
  // 行（数组项）以虚线框水平排列，而不是旧的 grid-cols-2 网格
  assert.ok(html.includes('flex items-stretch gap-1.5 rounded-md border border-dashed'));
  assert.equal(html.includes('grid grid-cols-2 gap-1.5 rounded-md border border-dashed'), false);
  // 行内两个按钮 + 行外一个按钮都在
  assert.ok(html.includes('按钮甲'));
  assert.ok(html.includes('按钮乙'));
  assert.ok(html.includes('按钮丙'));
});