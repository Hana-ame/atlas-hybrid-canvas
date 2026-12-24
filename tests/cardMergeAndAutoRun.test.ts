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
import { mergeSelectedCards } from '../src/core/editor/cardMergeOps';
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

  // 生成唯一名称不冲突
  assert.equal(generateUniqueBlockName(contents, 'text'), 'text_1');

  // 嵌套路径写入与解析
  const nested = setNestedVarPath({}, parseDotPath('hero_title.fontSize'), parseVarInputValue('20'));
  const nested2 = setNestedVarPath(nested, ['hero_title', 'bold'], parseVarInputValue('true'));
  const syncedContents = syncVarChangeToContents(contents, nested2, 'hero_title');
  const updatedText = syncedContents[0] as Record<string, unknown>;
  assert.equal(updatedText.fontSize, 20);
  assert.equal(updatedText.bold, true);
  assert.equal(updatedText.text, '初始标题');

  // 运行时通过对象变量和点路径覆写任意参数
  const resolved = resolveBlockWithNodeVars(contents[0] as never, {
    hero_title: { text: '来自变量', align: 'center' },
    'hero_title.fontSize': 24,
  }) as unknown as Record<string, unknown>;
  assert.equal(resolved.text, '来自变量');
  assert.equal(resolved.align, 'center');
  assert.equal(resolved.fontSize, 24);

  // 重命名组件变量时自动迁移 defaultVars
  const migrated = syncBlockPatchToDefaultVars(
    { hero_title: extractBlockParamSnapshot(contents[0] as unknown as Record<string, unknown>) },
    contents[0] as unknown as Record<string, unknown>,
    { ...(contents[0] as unknown as Record<string, unknown>), name: 'main_title' }
  );
  assert.equal('hero_title' in migrated, false);
  assert.ok('main_title' in migrated);
});

test('多卡合并：去重组件变量名、保留外部边界端口、重连外部连线并吸收内部连线', () => {
  const nodes: Record<string, BlueprintNode> = {
    extIn: {
      id: 'extIn',
      x: 0,
      y: 0,
      width: 240,
      height: 160,
      title: '外部上游',
      body: '',
      color: '#2563EB',
      defaultVars: {},
      buttons: [],
      outputPorts: [{ id: 'out-1', label: '出' }],
      rev: 1,
      cid: 'c1',
    },
    cardA: {
      id: 'cardA',
      x: 300,
      y: 0,
      width: 280,
      height: 180,
      title: '卡片 A',
      body: '',
      color: '#2563EB',
      defaultVars: {
        contents: [{ type: 'text', name: 'title_1', text: 'A 文案' }],
        title_1: { text: 'A 文案' },
      },
      buttons: [],
      inputPorts: [{ id: 'in-1', label: '入A' }],
      outputPorts: [{ id: 'out-1', label: '出A' }],
      rev: 1,
      cid: 'c1',
    },
    cardB: {
      id: 'cardB',
      x: 300,
      y: 220,
      width: 300,
      height: 200,
      title: '卡片 B',
      body: '',
      color: '#059669',
      defaultVars: {
        contents: [{ type: 'text', name: 'title_1', text: 'B 文案' }],
        title_1: { text: 'B 文案' },
      },
      buttons: [],
      inputPorts: [{ id: 'in-1', label: '入B' }],
      outputPorts: [{ id: 'out-1', label: '出B' }],
      rev: 1,
      cid: 'c1',
    },
    extOut: {
      id: 'extOut',
      x: 700,
      y: 100,
      width: 240,
      height: 160,
      title: '外部下游',
      body: '',
      color: '#7C3AED',
      defaultVars: {},
      buttons: [],
      inputPorts: [{ id: 'in-1', label: '入' }],
      rev: 1,
      cid: 'c1',
    },
  };

  const edges: Record<string, BlueprintEdge> = {
    eExtIn: { id: 'eExtIn', source: 'extIn', sourceHandle: 'out-1', target: 'cardA', targetHandle: 'in-1' },
    eInternal: { id: 'eInternal', source: 'cardA', sourceHandle: 'out-1', target: 'cardB', targetHandle: 'in-1' },
    eExtOut: { id: 'eExtOut', source: 'cardB', sourceHandle: 'out-1', target: 'extOut', targetHandle: 'in-1' },
  };

  const res = mergeSelectedCards({
    selectedIds: ['cardA', 'cardB'],
    nodes,
    edges,
    selfCid: 'c1',
    stamp: 'test1',
  });
  assert.ok(res);
  assert.equal(res.mergedNode.id, 'merged-test1');
  assert.equal('cardA' in res.nextNodes, false);
  assert.equal('cardB' in res.nextNodes, false);
  assert.ok('merged-test1' in res.nextNodes);

  // 两个同名 title_1 自动去重为 title_1 与 title_1_2
  const mergedContents = res.mergedNode.defaultVars.contents as Array<Record<string, unknown>>;
  assert.equal(mergedContents.length, 2);
  assert.equal(mergedContents[0].name, 'title_1');
  assert.equal(mergedContents[1].name, 'title_1_2');
  assert.ok('title_1' in res.mergedNode.defaultVars);
  assert.ok('title_1_2' in res.mergedNode.defaultVars);

  // 内部连线 eInternal 已吸收，外部连线 eExtIn / eExtOut 已重连至 merged-test1
  assert.equal('eInternal' in res.nextEdges, false);
  assert.equal(res.nextEdges.eExtIn.target, 'merged-test1');
  assert.equal(res.nextEdges.eExtOut.source, 'merged-test1');
  assert.equal(res.rewiredEdgeCount, 2);
});

test('按钮级自动运行 onchange 按指定输入端口精准触发级联', () => {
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
          autoRunPorts: ['in-2'],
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
  assert.equal(onlyIn1.length, 0);

  const grouped = groupOutgoingEdgesByTarget(edges, 'timer');
  const matched = findAutoRunButtonsForIncomingEdges(targetNode, grouped.get('worker') ?? []);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 'btn-sync');
  assert.equal(matched[0].fnPath, '/fn/demo/sync');
});
