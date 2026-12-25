import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NodeInspectorPanel } from '../src/card-engine/inspector/NodeInspectorPanel.tsx';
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

test('极简组件编辑窗口：整块可拖动、同行水平排列、精简属性框与复制 JSON', () => {
  const html = renderInspector([
    { type: 'text', text: '说明文字' },
    [
      { type: 'button', id: 'btn-a', label: '按钮甲', variant: 'primary' },
      { type: 'button', id: 'btn-b', label: '按钮乙', variant: 'secondary' },
    ],
    { type: 'button', id: 'btn-c', label: '按钮丙', variant: 'success' },
  ]);

  // 顶部标签页与快捷添加栏
  assert.ok(html.includes('组件 (4)'));
  assert.ok(html.includes('端口与变量'));
  assert.ok(html.includes('高级'));
  // 每个组件整块可拖（Pointer Events 拖拽）
  assert.ok(html.includes('data-outline-chip='));
  assert.ok(html.includes('cursor-grab'));
  // 并排行按列水平排列
  assert.match(html, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  // 组件列表标题严格显示组件变量名
  assert.ok(html.includes('text_1'));
  assert.ok(html.includes('button_1'));
  assert.ok(html.includes('button_2'));
  assert.ok(html.includes('button_3'));
  assert.ok(html.includes('复制 JSON'));
});
test('全局 UI 铁律：src/ 下不允许出现任何 <select> 下拉框，必须使用按钮组', () => {
  const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8');
        if (/<select\b/i.test(content)) {
          offenders.push(path.relative(srcRoot, full));
        }
      }
    }
  };
  walk(srcRoot);
  assert.deepEqual(offenders, [], `检测到禁止的 <select> 下拉框: ${offenders.join(', ')}`);
});
