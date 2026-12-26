import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLegacyNodeModel,
  replaceFlowBlockById,
  resolveNodeContents,
} from '../src/core/nodeContents.ts';
import { formatTextBlock } from '../src/core/textBlockBinding.ts';
import { createSeedBlueprint } from '../src/core/templates/seedBlueprint.ts';
import type { EffectiveBlueprintNode } from '../src/core/types.ts';

function makeNode(overrides: Partial<EffectiveBlueprintNode>): EffectiveBlueprintNode {
  return {
    id: 'node-x',
    x: 0,
    y: 0,
    width: 300,
    height: 180,
    title: '测试卡',
    body: '',
    category: '测试',
    color: '#2563EB',
    rev: 1,
    cid: 'test',
    defaultVars: {},
    effectiveVars: {},
    ...overrides,
  } as EffectiveBlueprintNode;
}

test('resolveNodeContents 唯一真相：声明式 defaultVars.contents 优先于旧 effectiveVars.contents', () => {
  const declared = [{ type: 'text', text: '声明的界面' }];
  const runtime = [{ type: 'text', text: '脚本旧输出' }];
  const node = makeNode({
    defaultVars: { contents: declared },
    effectiveVars: { contents: runtime },
  });
  assert.deepEqual(resolveNodeContents(node), declared);
});

test('resolveNodeContents 兼容旧房间：未声明 contents 时只读回退脚本运行时输出', () => {
  const runtime = [{ type: 'text', text: '旧脚本输出' }];
  const node = makeNode({ defaultVars: {}, effectiveVars: { contents: runtime } });
  assert.deepEqual(resolveNodeContents(node), runtime);
});

test('normalizeLegacyNodeModel 归一化旧 body/node.buttons/内联 code 为声明式组件 + 统一脚本 on(id)', () => {
  const legacy = makeNode({
    body: '- [x] 旧正文',
    buttons: [
      {
        id: 'go',
        label: '执行',
        variant: 'primary',
        actionType: 'script',
        code: "vars.count = (vars.count || 0) + 1;",
      },
    ],
  });
  const normalized = normalizeLegacyNodeModel(legacy);
  assert.equal(normalized.body, '');
  assert.equal(normalized.buttons, undefined);
  assert.ok(Array.isArray(normalized.defaultVars?.contents));
  const blocks = normalized.defaultVars?.contents as Array<Record<string, unknown>>;
  assert.equal(blocks.some((b) => b.type === 'text' && String(b.text).includes('旧正文')), true);
  assert.equal(blocks.some((b) => b.type === 'button' && b.id === 'go'), true);
  assert.match(String(normalized.script), /on\("go", async \(\) =>/);
  assert.equal(Array.isArray(normalized.effectiveVars?.contents), true);
});

test('旧脚本仍写 vars.contents 时不做错误升格，保留只读兼容直到脚本迁移', () => {
  const legacy = makeNode({
    body: 'intro',
    script: "vars.contents = [{ type: 'text', text: 'dynamic' }];",
  });
  const normalized = normalizeLegacyNodeModel(legacy);
  assert.equal(Array.isArray(normalized.defaultVars?.contents), false);
  assert.equal(normalized.body, 'intro');
});

test('formatTextBlock 支持 bind 变量与 {{路径}} 模板插值', () => {
  const vars = { count: 3, user: { name: 'Ada' }, empty: null };
  assert.equal(formatTextBlock({ bind: 'user.name', text: 'ignored' }, vars), 'Ada');
  assert.equal(formatTextBlock({ bind: 'missing', text: 'ignored' }, vars), '');
  assert.equal(formatTextBlock({ text: '计数={{ count }}，用户={{user.name}}，空={{empty}}' }, vars), '计数=3，用户=Ada，空=');
  assert.equal(formatTextBlock({ text: '转义 {{__proto__.x}}' }, vars), '转义 ');
});

test('replaceFlowBlockById 支持横向行内组件替换并保持原数组结构', () => {
  const flow = [
    { type: 'text', id: 'a', text: 'A' },
    [
      { type: 'button', id: 'b', label: 'B', variant: 'primary' },
      { type: 'text', id: 'c', text: 'C' },
    ],
  ] as any;
  const next = replaceFlowBlockById(flow, 'c', (block) => ({ ...block, text: 'C2' } as any));
  assert.equal(next === flow, false);
  assert.equal((next[1] as any[])[1].text, 'C2');
  assert.equal((flow[1] as any[])[1].text, 'C');
  const unchanged = replaceFlowBlockById(next, 'missing', (block) => block);
  assert.equal(unchanged, next);
});

test('示例画板所有节点都使用声明式 defaultVars.contents（不再依赖脚本生成界面）', () => {
  const bp = createSeedBlueprint();
  const missing: string[] = [];
  for (const node of Object.values(bp.nodes)) {
    const contents = node.defaultVars?.contents;
    if (!Array.isArray(contents) || contents.length === 0) missing.push(node.id);
    assert.equal(/vars\.contents\s*=/.test(node.script || ''), false, `${node.id} 脚本仍写 vars.contents`);
    assert.equal(Boolean(node.buttons && node.buttons.length), false, `${node.id} 仍使用旧 node.buttons`);
    assert.equal(node.body, '', `${node.id} 仍使用旧 body 正文`);
  }
  assert.deepEqual(missing, [], `以下节点缺少声明式组件：${missing.join(', ')}`);
});