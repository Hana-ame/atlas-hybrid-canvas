import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBlockParamSnapshot,
  generateUniqueBlockName,
  parseDotPath,
  parseVarInputValue,
  resolveBlockWithNodeVars,
  setNestedVarPath,
  syncBlockPatchToDefaultVars,
  syncVarChangeToContents,
} from '../src/core/editor/blockVarSync';
import {
  getGroupSiblingIds,
  groupCardsInMap,
  ungroupCardsInMap,
} from '../src/core/graph/cardGroupOps';
import {
  findAutoRunButtonsForIncomingEdges,
  groupOutgoingEdgesByTarget,
} from '../src/core/graph/autoRunButtons';
import { DEFAULT_INPUT_PORTS, DEFAULT_OUTPUT_PORTS } from '../src/core/graph/edgePrimitives';
import type { BlueprintEdge, BlueprintNode, ContentFlowItem } from '../src/core/types';

test('默认卡片出入口数量为 0', () => {
  assert.equal(DEFAULT_INPUT_PORTS.length, 0);
  assert.equal(DEFAULT_OUTPUT_PORTS.length, 0);
});

test('组件变量名与层级节点变量双向同步并支持覆写任意参数', () => {
  const contents: ContentFlowItem[] = [
    { type: 'text', name: 'hero_title', text: '初始标题', fontSize: 12, bold: false },
    { type: 'button', id: 'b1', name: 'run_btn', label: '执行', variant: 'primary' },
  ];

  assert.equal(generateUniqueBlockName(contents, 'text'), 'text_1');

  const nested = setNestedVarPath({}, parseDotPath('hero_title.fontSize'), parseVarInputValue('20'));
  const nested2 = setNestedVarPath(nested, ['hero_title', 'bold'], parseVarInputValue('true'));
  const syncedContents = syncVarChangeToContents(contents, nested2, 'hero_title');
  const updatedText = syncedContents[0] as Record<string, unknown>;
  assert.equal(updatedText.fontSize, 20);
  assert.equal(updatedText.bold, true);
  assert.equal(updatedText.text, '初始标题');

  const resolved = resolveBlockWithNodeVars(contents[0] as never, {
    hero_title: { text: '来自变量', align: 'center' },
    'hero_title.fontSize': 24,
  }) as unknown as Record<string, unknown>;
  assert.equal(resolved.text, '来自变量');
  assert.equal(resolved.align, 'center');
  assert.equal(resolved.fontSize, 24);

  const migrated = syncBlockPatchToDefaultVars(
    { hero_title: extractBlockParamSnapshot(contents[0] as unknown as Record<string, unknown>) },
    contents[0] as unknown as Record<string, unknown>,
    { ...(contents[0] as unknown as Record<string, unknown>), name: 'main_title' }
  );
  assert.equal('hero_title' in migrated, false);
  assert.ok('main_title' in migrated);
});

test('卡组编组/解组：多张卡片共享 groupId 共同拖动，保持各自独立 card/edge 关系，跳过锁定卡', () => {
  const mk = (id: string, locked = false): BlueprintNode => ({
    id,
    x: 0,
    y: 0,
    width: 240,
    height: 160,
    title: id,
    body: '',
    color: '#2563EB',
    locked,
    defaultVars: {},
    buttons: [],
    rev: 1,
    cid: 'c1',
  });

  const nodes: Record<string, BlueprintNode> = {
    a: mk('a'),
    b: mk('b'),
    c: mk('c', true),
    d: mk('d'),
  };

  const grouped = groupCardsInMap(nodes, ['a', 'b', 'c'], 'c1', 'demo');
  assert.ok(grouped);
  assert.equal(grouped.groupId, 'grp-demo');
  assert.equal(grouped.count, 3);
  assert.equal(grouped.nextNodes.a.groupId, 'grp-demo');
  assert.equal(grouped.nextNodes.b.groupId, 'grp-demo');
  assert.equal(grouped.nextNodes.d.groupId, undefined);

  // 拖动 a 时，联动未锁定的 b，跳过已锁定的 c 与无关的 d
  assert.deepEqual(getGroupSiblingIds(grouped.nextNodes, 'a'), ['b']);

  // 选中任意一名成员解除卡组时，整组成员一并解除
  const ungrouped = ungroupCardsInMap(grouped.nextNodes, ['b'], 'c1');
  assert.ok(ungrouped);
  assert.equal(ungrouped.count, 3);
  assert.equal(ungrouped.nextNodes.a.groupId, undefined);
  assert.equal(ungrouped.nextNodes.b.groupId, undefined);
  assert.equal(ungrouped.nextNodes.c.groupId, undefined);
});

test('groupCardsInMap: 同一毫秒 stamp 不产生 groupId 碰撞，两个独立卡组互不联动', () => {
  const mk = (id: string): BlueprintNode => ({
    id, x: 0, y: 0, width: 240, height: 160, title: id, body: '', color: '#2563EB',
    defaultVars: {}, buttons: [], rev: 1, cid: 'c1',
  });
  const nodes: Record<string, BlueprintNode> = { a: mk('a'), b: mk('b'), c: mk('c'), d: mk('d') };
  const first = groupCardsInMap(nodes, ['a', 'b'], 'c1', 'same-stamp');
  assert.ok(first);
  assert.equal(first.groupId, 'grp-same-stamp');
  const second = groupCardsInMap(first.nextNodes, ['c', 'd'], 'c1', 'same-stamp');
  assert.ok(second);
  assert.equal(second.groupId, 'grp-same-stamp-1');
  assert.notEqual(first.groupId, second.groupId);
  assert.deepEqual(getGroupSiblingIds(second.nextNodes, 'a'), ['b']);
  assert.deepEqual(getGroupSiblingIds(second.nextNodes, 'c'), ['d']);
  // 解除第一组不影响第二组
  const ungrouped = ungroupCardsInMap(second.nextNodes, ['a'], 'c1');
  assert.ok(ungrouped);
  assert.equal(ungrouped.nextNodes.a.groupId, undefined);
  assert.equal(ungrouped.nextNodes.c.groupId, 'grp-same-stamp-1');
  assert.equal(ungrouped.nextNodes.d.groupId, 'grp-same-stamp-1');
});

test('groupCardsInMap/ungroupCardsInMap: 重复选中 ID 去重，非字符串或空白 groupId 不崩溃并按未分组处理', () => {
  const mk = (id: string, groupId?: unknown): BlueprintNode => ({
    id, x: 0, y: 0, width: 240, height: 160, title: id, body: '', color: '#2563EB',
    groupId, defaultVars: {}, buttons: [], rev: 1, cid: 'c1',
  } as BlueprintNode);
  const nodes: Record<string, BlueprintNode> = { a: mk('a'), b: mk('b'), c: mk('c', 123), w: mk('w', '   ') };
  assert.equal(groupCardsInMap(nodes, ['a', 'a'], 'c1', 'stamp'), null);
  assert.doesNotThrow(() => getGroupSiblingIds(nodes, 'c'));
  assert.deepEqual(getGroupSiblingIds(nodes, 'c'), []);
  assert.deepEqual(getGroupSiblingIds(nodes, 'w'), []);
  assert.equal(ungroupCardsInMap(nodes, ['c', 'w'], 'c1'), null);
  const fresh = groupCardsInMap(nodes, ['a', 'b'], 'c1', 'stamp');
  assert.ok(fresh);
  assert.equal(fresh.groupId, 'grp-stamp');
  assert.equal(fresh.count, 2);
});

test('按钮级自动运行 onchange：只要输入有变化即触发级联（不区分端口过滤）', () => {
  const targetNode = {
    dataLocked: false,
    defaultVars: {
      contents: [
        {
          type: 'button' as const,
          id: 'btn-sync',
          label: '同步到 fn',
          fnPath: '/fn/demo/sync',
          autoRunOnChange: true,
        },
        {
          type: 'button' as const,
          id: 'btn-manual',
          label: '手动按钮',
          fnPath: '/fn/demo/manual',
          autoRunOnChange: false,
        },
      ],
    },
    effectiveVars: {},
  };

  const edges: Record<string, BlueprintEdge> = {
    e1: { id: 'e1', source: 'timer', sourceHandle: 'out-1', target: 'worker', targetHandle: 'in-1' },
    e2: { id: 'e2', source: 'timer', sourceHandle: 'out-1', target: 'worker', targetHandle: 'in-2' },
  };

  const onlyIn1 = findAutoRunButtonsForIncomingEdges(targetNode, [edges.e1]);
  assert.equal(onlyIn1.length, 1);
  assert.equal(onlyIn1[0].id, 'btn-sync');

  const grouped = groupOutgoingEdgesByTarget(edges, 'timer');
  const matched = findAutoRunButtonsForIncomingEdges(targetNode, grouped.get('worker') ?? []);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'btn-sync');
  assert.equal(matched[0].fnPath, '/fn/demo/sync');
});

test('按钮级自动运行 onchange 统一走 fnPath（不再支持内联 code 或独立脚本点击分支）', () => {
  const node = {
    defaultVars: {
      contents: [
        {
          type: 'button',
          id: 'btn_fn_only',
          label: 'Fetch 执行',
          fnPath: '/fn/atlas-canvas/smoke',
          autoRunOnChange: true,
        },
        {
          type: 'button',
          id: 'btn_no_fn',
          label: '无 fn 按钮',
          autoRunOnChange: true,
        },
      ],
    },
    effectiveVars: {
      contents: [
        {
          type: 'button',
          id: 'btn_fn_only',
          label: 'Fetch 执行',
          fnPath: '/fn/atlas-canvas/smoke',
          autoRunOnChange: true,
        },
        {
          type: 'button',
          id: 'btn_no_fn',
          label: '无 fn 按钮',
          autoRunOnChange: true,
        },
      ],
    },
  };
  const edge = { id: 'e-trig', source: 'timer-card', target: 'fetch-card', sourceHandle: 'out-1', targetHandle: 'in-1' };
  const matched = findAutoRunButtonsForIncomingEdges(node, [edge]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'btn_fn_only');
  assert.equal(matched[0].fnPath, '/fn/atlas-canvas/smoke');
});
