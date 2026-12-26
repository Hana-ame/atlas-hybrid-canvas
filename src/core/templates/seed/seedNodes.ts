/**
 * @file seedNodes.ts
 * @description 默认种子蓝图的节点集合。
 */
import type { BlueprintNode } from '../../types';
import { BUILTIN_TEMPLATES } from '../widgetTemplates';
import {
  REACTIVE_ONCHANGE_DEFAULT_VARS,
  REACTIVE_ONCHANGE_SCRIPT,
  USAGE_CHEATSHEET_DEFAULT_VARS,
  USAGE_CHEATSHEET_SCRIPT,
} from '../cheatsheetScript';

function nodeFromBuiltinTemplate(
  templateId: string,
  id: string,
  x: number,
  y: number,
  overrides: Partial<BlueprintNode> & { defaultVarsPatch?: Record<string, unknown> } = {}
): BlueprintNode {
  const tpl = BUILTIN_TEMPLATES.find((t) => t.id === templateId);
  if (!tpl || tpl.kind !== 'node' || !tpl.nodePreset) {
    throw new Error(`Missing built-in node template: ${templateId}`);
  }
  const p = tpl.nodePreset;
  const { defaultVarsPatch, ...restOverrides } = overrides;
  return {
    id,
    x,
    y,
    width: p.width,
    height: p.height,
    title: p.title,
    body: p.body,
    category: p.category,
    color: p.color,
    script: p.script,
    inputPorts: p.inputPorts ? p.inputPorts.map((port) => ({ ...port })) : undefined,
    outputPorts: p.outputPorts ? p.outputPorts.map((port) => ({ ...port })) : undefined,
    defaultVars: { ...p.defaultVars, ...(defaultVarsPatch ?? {}) },
    rev: 1,
    cid: 'server-base',
    ...restOverrides,
  };
}

export function createSeedNodes(): Record<string, BlueprintNode> {
  const nodes: Record<string, BlueprintNode> = {
    'sem-source': {
      id: 'sem-source',
      x: 80,
      y: -270,
      width: 266,
      height: 176,
      title: '语义信号源 (出口1)',
      body: '',
      category: 'SRC',
      color: '#10B981',
      inputPorts: [],
      outputPorts: [{ id: 'out-1', label: '出口1' }],
      defaultVars: {
        '出口1': 1,
        semSourceText: {},
        contents: [
          { type: 'text', id: 'sem-source-text', name: 'semSourceText', text: 'set 出口1 = 1 → edge.name="1"', mono: true, box: true },
          [
            { type: 'button', id: 'dec', label: '-1', variant: 'secondary' },
            { type: 'button', id: 'inc', label: '出口1 +1', variant: 'primary' },
          ],
        ],
      },
      script: `
on('inc', () => { vars['出口1'] = (Number(vars['出口1'] ?? 0) + 1); });
on('dec', () => { vars['出口1'] = (Number(vars['出口1'] ?? 0) - 1); });
const cur = Number(vars['出口1'] ?? 1);
vars.semSourceText = { text: 'set 出口1 = ' + cur + ' → edge.name="' + cur + '"' };
`.trim(),
      rev: 1,
      cid: 'seed',
    },
    'sem-fanout': {
      id: 'sem-fanout',
      x: 420,
      y: -275,
      width: 268,
      height: 186,
      title: '1→N 分发器 (Fan-Out)',
      body: '',
      category: '1→N',
      color: '#0EA5E9',
      inputPorts: [{ id: 'in-1', label: '入口1' }],
      outputPorts: [
        { id: 'out-1', label: '出口1' },
        { id: 'out-2', label: '出口2' },
        { id: 'out-3', label: '出口3' },
      ],
      defaultVars: {
        '入口1': 1,
        '出口1': 1,
        '出口2': 2,
        '出口3': 10,
        fanoutHead: {},
        fanoutDetail: {},
        contents: [
          { type: 'text', id: 'sem-fanout-head', name: 'fanoutHead', text: '入口1 = 1（拖出连线可悬空）', mono: true, box: true },
          { type: 'text', id: 'sem-fanout-detail', name: 'fanoutDetail', text: '出1=1 · 出2(×2)=2 · 出3(×10)=10', fontSize: 11, mono: true },
        ],
      },
      script: `
const raw = vars['入口1'];
const hasVal = raw !== null && raw !== undefined && raw !== '';
const num = Number(raw);
const isNum = hasVal && Number.isFinite(num);
const o1 = hasVal ? raw : null;
const o2 = isNum ? num * 2 : o1;
const o3 = isNum ? num * 10 : o1;
vars['出口1'] = (o1);
vars['出口2'] = (o2);
vars['出口3'] = (o3);
vars.fanoutHead = { text: hasVal ? ('入口1 = ' + raw + '（拖出连线可悬空）') : '入口1 已悬空（不参与计算）' };
vars.fanoutDetail = { text: '出1=' + (o1 ?? '—') + ' · 出2(×2)=' + (o2 ?? '—') + ' · 出3(×10)=' + (o3 ?? '—') };
`.trim(),
      rev: 1,
      cid: 'seed',
    },
    'sem-fanin': {
      id: 'sem-fanin',
      x: 770,
      y: -280,
      width: 294,
      height: 196,
      title: 'N→1 汇聚器 (Fan-In)',
      body: '',
      category: 'N→1',
      color: '#8B5CF6',
      inputPorts: [
        { id: 'in-1', label: '入口1' },
        { id: 'in-2', label: '入口2' },
        { id: 'in-3', label: '入口3' },
      ],
      outputPorts: [{ id: 'out-1', label: '汇总' }],
      defaultVars: {
        mode: 'sum',
        '入口1': 1,
        '入口2': 2,
        '入口3': 10,
        '汇总': 13,
        faninStatus: {},
        faninSumBtn: {},
        faninAvgBtn: {},
        faninListBtn: {},
        contents: [
          { type: 'text', id: 'sem-fanin-status', name: 'faninStatus', text: '有效 3 路 [1, 2, 10] → 汇总=13', mono: true, box: true },
          [
            { type: 'button', id: 'm_sum', name: 'faninSumBtn', label: '求和', variant: 'primary' },
            { type: 'button', id: 'm_avg', name: 'faninAvgBtn', label: '均值', variant: 'secondary' },
            { type: 'button', id: 'm_list', name: 'faninListBtn', label: '拼接', variant: 'secondary' },
          ],
        ],
      },
      script: `
on('m_sum', () => { vars.mode = ('sum'); });
on('m_avg', () => { vars.mode = ('avg'); });
on('m_list', () => { vars.mode = ('list'); });
const mode = String(vars.mode || 'sum');
const vals = [];
for (const key of ['入口1', '入口2', '入口3']) {
  const arr = vars[key + '__fanin'];
  if (Array.isArray(arr) && arr.length > 0) {
    for (const x of arr) if (x !== null && x !== undefined) vals.push(x);
  } else if (vars[key] !== null && vars[key] !== undefined) {
    vals.push(vars[key]);
  }
}
const nums = vals.map(Number).filter((n) => Number.isFinite(n));
let outVal = 0;
if (mode === 'avg') outVal = nums.length ? Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2)) : 0;
else if (mode === 'list') outVal = vals.length ? vals.join(',') : '空';
else outVal = nums.reduce((a, b) => a + b, 0);
vars['汇总'] = (outVal);
vars.faninStatus = { text: '有效 ' + vals.length + ' 路 [' + (vals.join(', ') || '无') + '] → 汇总=' + outVal };
vars.faninSumBtn = { variant: mode === 'sum' ? 'primary' : 'secondary' };
vars.faninAvgBtn = { variant: mode === 'avg' ? 'primary' : 'secondary' };
vars.faninListBtn = { variant: mode === 'list' ? 'primary' : 'secondary' };
`.trim(),
      rev: 1,
      cid: 'seed',
    },
    'node-world-hub': {
      id: 'node-world-hub',
      x: 80,
      y: 120,
      width: 300,
      height: 190,
      title: '核心架构枢纽（Chunk 0,0）',
      body: '',
      category: 'CORE',
      color: '#1D4ED8',
      outputPorts: [
        { id: 'out-1', label: '引用设定' },
        { id: 'out-2', label: '跨 Chunk 联动' },
      ],
      defaultVars: {
        visits: 1,
        stage: 'alpha',
        contents: [
          { type: 'text', id: 'world-hub-intro', text: '点下方按钮即可运行本地动作；产生的 vars 只存在你的本地叠加层，不会污染后端默认值。' },
          [
            { type: 'button', id: 'btn-inc', label: '本地计数 +1', variant: 'primary' },
            { type: 'button', id: 'btn-bg-cycle', label: '切换 ZONE A 背景色', variant: 'success' },
            { type: 'button', id: 'btn-proxy', label: '经服务端代理测试 GET', variant: 'secondary', proxyUrl: 'https://httpbin.org/get?source=atlas-hybrid', proxyMethod: 'GET' },
          ],
        ],
      },
      script: `
on('btn-inc', () => {
  lib.inc('visits', 1);
  vars.lastRun = lib.now();
  log('本地计数已更新为', vars.visits);
});
on('btn-bg-cycle', () => {
  const colors = ['#DBEAFE', '#CCFBF1', '#FEF3C7', '#FCE7F3', '#EDE9FE'];
  const idx = (lib.inc('bgIdx', 1) - 1) % colors.length;
  canvas.setAnnotationBg('ann-zone-0', colors[idx], 0.9);
  log('已切换 ZONE A 背景色块为', colors[idx]);
});
`.trim(),
      rev: 1,
      cid: 'server-base',
    },
    'node-lore-north': {
      id: 'node-lore-north',
      x: 560,
      y: 120,
      width: 280,
      height: 175,
      title: '世界观设定模块（Chunk 1,0）',
      body: '',
      category: 'LORE',
      color: '#0F766E',
      inputPorts: [{ id: 'in-1', label: '输入' }],
      defaultVars: {
        chapters: 12,
        status: 'reviewing',
        contents: [
          { type: 'text', id: 'lore-intro', text: '在近景下这是完整的 React DOM 节点；把滚轮缩远到 32% 以下，会自动无缝切给底层 512×512 离屏瓦片绘制。' },
          { type: 'button', id: 'btn-approve', label: '本地标记审阅通过', variant: 'success' },
        ],
      },
      script: `
on('btn-approve', () => {
  vars.status = 'approved';
  vars.checkedAt = lib.now();
});
`.trim(),
      rev: 1,
      cid: 'server-base',
    },
    'node-ops-south': {
      id: 'node-ops-south',
      x: 240,
      y: 580,
      width: 290,
      height: 170,
      title: '跨分区节点（Chunk 0,1）',
      body: '',
      category: 'OPS',
      color: '#B45309',
      inputPorts: [{ id: 'in-1', label: '输入' }],
      defaultVars: {
        load: 0.42,
        contents: [
          { type: 'text', id: 'ops-intro', text: '拖拽修改位置或文字只会写入你的个人本地补丁；点击顶栏「重置本地状态」可随时恢复后端默认蓝图。' },
          { type: 'button', id: 'btn-spike', label: '模拟负载 +0.1', variant: 'danger' },
        ],
      },
      script: `
on('btn-spike', () => {
  lib.inc('load', 0.1);
});
`.trim(),
      rev: 1,
      cid: 'server-base',
    },
    'demo-flow-checklist': {
      id: 'demo-flow-checklist',
      x: 560,
      y: 675,
      width: 310,
      height: 185,
      title: '① 上游数据源：任务清单',
      body: '',
      category: '数据流',
      color: '#0284C7',
      inputPorts: [],
      outputPorts: [{ id: 'out-1', label: '正文输出' }],
      defaultVars: {
        contents: [
          {
            type: 'text',
            id: 'body-demo-flow-checklist',
            text: '- [x] 连接上下游端口\n- [ ] 勾选任意待办测试实时同步\n- [ ] 在右侧面板编辑正文可新增 - [] 待办行\n- [ ] 选中连线按 Delete 测试断开',
          },
        ],
      },
      rev: 1,
      cid: 'server-base',
    },
    'demo-flow-source': {
      id: 'demo-flow-source',
      x: 560,
      y: 890,
      width: 310,
      height: 175,
      title: '② 上游数据源：数值发生器',
      body: '',
      category: '数据流',
      color: '#7C3AED',
      inputPorts: [],
      outputPorts: [{ id: 'out-1', label: '数值与事件输出' }],
      defaultVars: {
        score: 40,
        lastPush: '',
        flowSourceStatus: {},
        flowSourceHint: {},
        contents: [
          { type: 'text', id: 'flow-source-status', name: 'flowSourceStatus', text: '当前输出数值：40', align: 'center', color: '#A78BFA', fontSize: 13, bold: true },
          [
            { type: 'button', id: 'minus', label: '-10', variant: 'secondary' },
            { type: 'button', id: 'plus', label: '+10', variant: 'primary' },
          ],
          { type: 'button', id: 'push', label: '沿连线推送事件 (emitDownstream)', variant: 'success' },
          { type: 'text', id: 'flow-source-hint', name: 'flowSourceHint', text: '修改数值或点击推送，右侧下游汇总会实时更新', fontSize: 11, color: '#64748B' },
        ],
      },
      script: `const score = Number(vars.score) || 0;
vars.flowSourceStatus = { text: '当前输出数值：' + score };
vars.flowSourceHint = { text: vars.lastPush || '修改数值或点击推送，右侧下游汇总会实时更新' };
on('minus', () => { vars.score = score - 10; });
on('plus', () => { vars.score = score + 10; });
on('push', async () => {
  const res = await emitDownstream('boost', { delta: 5, score, at: lib.now() });
  vars.lastPush = res.ok ? '已沿连线推送到 ' + res.count + ' 个下游控件 (' + lib.now() + ')' : (res.error || '无下游连线');
});`,
      rev: 1,
      cid: 'server-base',
    },
    'demo-pdf-reader': {
      id: 'demo-pdf-reader',
      x: 1390,
      y: 675,
      width: 440,
      height: 455,
      title: '⑤ PDF 图片查看器（逐页解包 · 一次性加载）',
      body: '',
      category: 'PDF',
      color: '#DC2626',
      inputPorts: [{ id: 'in-1', label: '页码/URL入口' }],
      outputPorts: [{ id: 'out-1', label: '阅读状态输出' }],
      defaultVars: {
        pdfUrl: '',
        pdfPage: 1,
        pdfUseProxy: false,
        contents: [
          {
            type: 'pdf',
            id: 'pdfView',
            name: 'pdf_1',
            bindUrl: 'pdfUrl',
            bindPage: 'pdfPage',
            bindProxy: 'pdfUseProxy',
            height: 300,
          },
        ],
      },
      rev: 1,
      cid: 'server-base',
    },
    'demo-var-morph': {
      id: 'demo-var-morph',
      x: 960,
      y: 1005,
      width: 380,
      height: 205,
      title: '④ vars 驱动形态演示',
      body: '',
      category: '形态',
      color: '#0D9488',
      inputPorts: [{ id: 'in-1', label: '触发入口' }],
      outputPorts: [{ id: 'out-1', label: '状态输出' }],
      defaultVars: {
        modeIdx: 0,
        expanded: false,
        titleDraft: '',
        morphStatus: {},
        toggleSizeBtn: {},
        contents: [
          { type: 'text', id: 'morph-status', name: 'morphStatus', text: '当前：380×205 · 坐标 (960, 1005)', align: 'center', color: '#2DD4BF', fontSize: 12, bold: true },
          [
            { type: 'input', id: 'titleInp', bind: 'titleDraft', placeholder: '输入新名称按回车直接改 vars.title…' },
            { type: 'button', id: 'applyTitle', label: '改名称', width: 68, variant: 'primary' },
          ],
          [
            { type: 'button', id: 'cycleMode', label: '切 type/色', variant: 'primary' },
            { type: 'button', id: 'toggleSize', name: 'toggleSizeBtn', label: '放大宽高', variant: 'secondary' },
            { type: 'button', id: 'nudgeRight', label: 'pos.x +80', variant: 'success' },
            { type: 'button', id: 'resetAll', label: '重置', variant: 'secondary' },
          ],
        ],
      },
      script: String.raw`const modes = [
  { type: '形态', title: '④ vars 驱动形态演示', color: '#0D9488' },
  { type: 'ALERT', title: '告警模式（vars.type / title）', color: '#DC2626' },
  { type: 'TERM', title: '终端模式（vars.color 变色）', color: '#1E293B' }
];
const idx = Number(vars.modeIdx) || 0;
const expanded = Boolean(vars.expanded);
const w = ctx.entity.width;
const h = ctx.entity.height;
const x = ctx.entity.x;
const y = ctx.entity.y;

vars.morphStatus = { text: '当前：' + w + '×' + h + ' · 坐标 (' + x + ', ' + y + ')' };
vars.toggleSizeBtn = { label: expanded ? '还原宽高' : '放大宽高' };

onSubmit('titleInp', (val) => {
  const t = String(val || '').trim();
  if (t) { vars.title = t; vars.titleDraft = ''; }
});
on('applyTitle', () => {
  const t = String(vars.titleDraft || '').trim();
  if (t) { vars.title = t; vars.titleDraft = ''; }
});
on('cycleMode', () => {
  const next = (idx + 1) % modes.length;
  vars.modeIdx = next;
  vars.type = modes[next].type;
  vars.title = modes[next].title;
  vars.color = modes[next].color;
});
on('toggleSize', () => {
  const nextExp = !expanded;
  vars.expanded = nextExp;
  vars.width = nextExp ? 480 : 380;
  vars.height = nextExp ? 270 : 205;
});
on('nudgeRight', () => {
  vars.pos = { x: (ctx.entity.x ?? 960) + 80, y: ctx.entity.y ?? 1005 };
});
on('resetAll', () => {
  // 显式写回基础值而不是 delete：worker 拿不到 blueprint 原始默认值，delete 后无法在本次重跑里恢复 ctx.entity。
  vars.modeIdx = 0;
  vars.expanded = false;
  vars.titleDraft = '';
  vars.type = '形态';
  vars.title = '④ vars 驱动形态演示';
  vars.color = '#0D9488';
  vars.width = 380;
  vars.height = 205;
  vars.pos = { x: 960, y: 1005 };
  delete vars.x;
  delete vars.y;
});`,
      rev: 1,
      cid: 'server-base',
    },
    'demo-flow-aggregator': {
      id: 'demo-flow-aggregator',
      x: 960,
      y: 745,
      width: 380,
      height: 235,
      title: '③ 下游消费者：连线数据汇总',
      body: '',
      category: '数据流',
      color: '#059669',
      inputPorts: [
        { id: 'in-1', label: '清单入口' },
        { id: 'in-2', label: '数值入口' },
      ],
      outputPorts: [{ id: 'out-1', label: '汇总输出' }],
      defaultVars: {
        bonus: 0,
        lastEvent: '尚未收到上游推送事件',
        aggHead: {},
        aggChecklist: {},
        aggNumbers: {},
        aggLast: {},
        contents: [
          { type: 'text', id: 'agg-head', name: 'aggHead', text: '已接入上游：0 个（删线或连入新卡片立即生效）', color: '#34D399', fontSize: 12, bold: true },
          { type: 'text', id: 'agg-checklist', name: 'aggChecklist', text: 'in-1 清单入口：未接入清单', fontSize: 12 },
          { type: 'text', id: 'agg-numbers', name: 'aggNumbers', text: 'in-2 数值入口：未接入数值源', fontSize: 12 },
          { type: 'text', id: 'agg-last', name: 'aggLast', text: '最近推送：-', color: '#94A3B8', fontSize: 11 },
          [
            { type: 'button', id: 'refresh', label: '手动刷新上游', variant: 'secondary' },
            { type: 'button', id: 'resetBonus', label: '清零推送加成', variant: 'secondary' },
          ],
        ],
      },
      script: String.raw`const allIn = widgets.inputs();
const checklistIn = widgets.inputs('in-1');
const numIn = widgets.inputs('in-2');

// 解析 in-1 连入的所有上游清单正文里的 - [] / - [ ] / - [x]
let done = 0;
let total = 0;
for (const src of checklistIn) {
  const lines = String(src.body || '').split('\n');
  for (const line of lines) {
    const m = /^\s*[-*+]\s*\[([ xX]?)\]/.exec(line);
    if (m) {
      total += 1;
      if (m[1].toLowerCase() === 'x') done += 1;
    }
  }
}
const pct = total > 0 ? Math.round((done / total) * 100) : 0;

// 汇总 in-2 连入的所有上游数值变量（兼容 score / visits / count）
let sum = 0;
const numNames = [];
for (const src of numIn) {
  const v = Number(src.vars && (src.vars.score ?? src.vars.visits ?? src.vars.count));
  if (Number.isFinite(v)) {
    sum += v;
    numNames.push(src.title + '=' + v);
  }
}
const totalWithBonus = sum + (Number(vars.bonus) || 0);

vars.aggHead = { text: '已接入上游：' + allIn.length + ' 个（删线或连入新卡片立即生效）' };
vars.aggChecklist = { text: total > 0 ? ('in-1 清单进度：' + done + ' / ' + total + '（' + pct + '%）') : 'in-1 清单入口：未接入清单' };
vars.aggNumbers = { text: numIn.length > 0 ? ('in-2 数值汇总：' + sum + ' + 推送加成 ' + (Number(vars.bonus) || 0) + ' = ' + totalWithBonus) : 'in-2 数值入口：未接入数值源' };
vars.aggLast = { text: '最近推送：' + (vars.lastEvent || '-') };

on('boost', (payload, meta) => {
  const delta = Number(payload && payload.delta) || 1;
  vars.bonus = (Number(vars.bonus) || 0) + delta;
  vars.lastEvent = '收到[' + meta.fromTitle + '] +' + delta + '（源值=' + (payload && payload.score) + '，' + (payload && payload.at || lib.now()) + '）';
});
on('refresh', () => {
  vars.lastEvent = '已手动重新拉取 ' + allIn.length + ' 个上游 (' + lib.now() + ')';
});
on('resetBonus', () => {
  vars.bonus = 0;
  vars.lastEvent = '已清零推送加成';
});
// 控件自带连线校验：由本控件脚本自主禁止成环连线，画布其余控件仍可自由连环
onValidateConnect((conn) => {
  if (conn.wouldCycle) {
    return { ok: false, reason: '「汇总控件」自带脚本拦截了成环连线：' + conn.cyclePath.join(' → ') };
  }
  return { ok: true };
});`,
      rev: 1,
      cid: 'server-base',
    },
    'demo-image-node': {
      id: 'demo-image-node',
      x: 560,
      y: 1335,
      width: 340,
      height: 260,
      title: '⑥ 图片节点示例',
      body: '',
      category: '图片',
      color: '#4F46E5',
      inputPorts: [{ id: 'in-1', label: '输入' }],
      outputPorts: [{ id: 'out-1', label: '输出' }],
      defaultVars: {
        imageUrl: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 360 220'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%23EEF2FF'/%3E%3Cstop offset='100%25' stop-color='%23E0E7FF'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='360' height='220' fill='url(%23g)'/%3E%3Ccircle cx='118' cy='86' r='30' fill='%234F46E5' fill-opacity='0.22'/%3E%3Cpath d='M52 174 L142 104 L212 152 L262 118 L314 174 Z' fill='%234F46E5' fill-opacity='0.3'/%3E%3Ctext x='180' y='198' text-anchor='middle' font-family='sans-serif' font-size='13' fill='%23312E81'%3E悬停右上角：切铺满/等比 · 灯箱全屏 · 换图%3C/text%3E%3C/svg%3E",
        imageFit: 'contain',
        imageCaption: '纯外链图片（悬停右上角切铺满/灯箱/换外链）',
        contents: [
          {
            type: 'image',
            id: 'imgMain',
            name: 'image_1',
            bindUrl: 'imageUrl',
            bindFit: 'imageFit',
            bindCaption: 'imageCaption',
          },
        ],
      },
      rev: 1,
      cid: 'server-base',
    },
    'demo-video-node': {
      id: 'demo-video-node',
      x: 930,
      y: 1335,
      width: 380,
      height: 260,
      title: '⑦ 视频节点示例',
      body: '',
      category: '视频',
      color: '#E11D48',
      inputPorts: [{ id: 'in-1', label: '输入' }],
      outputPorts: [{ id: 'out-1', label: '输出' }],
      defaultVars: {
        videoUrl: '',
        videoLoop: false,
        videoMuted: false,
        contents: [
          {
            type: 'video',
            id: 'vidMain',
            name: 'video_1',
            bindUrl: 'videoUrl',
            bindLoop: 'videoLoop',
            bindMuted: 'videoMuted',
          },
        ],
      },
      rev: 1,
      cid: 'server-base',
    },
    'demo-slider-node': {
      id: 'demo-slider-node',
      x: 1340,
      y: 1335,
      width: 310,
      height: 215,
      title: '⑧ 拖动条控件示例',
      body: '',
      category: '滑块',
      color: '#2563EB',
      inputPorts: [],
      outputPorts: [{ id: 'out-1', label: '数值输出' }],
      defaultVars: {
        value: 60,
        scale: 1.5,
        sliderOutput: {},
        contents: [
          { type: 'slider', id: 'sVal', bind: 'value', label: '强度', min: 0, max: 100, step: 1, unit: '%', accentColor: '#2563EB' },
          { type: 'slider', id: 'sScale', bind: 'scale', label: '倍率', min: 0.5, max: 3, step: 0.1, unit: '×', accentColor: '#0D9488' },
          { type: 'text', id: 'slider-output', name: 'sliderOutput', text: '输出：90（拖完自动同步下方汇总）', align: 'center', fontSize: 11.5, bold: true },
        ],
      },
      script: String.raw`const v = Number(vars.value ?? 60);
const s = Number(vars.scale ?? 1.5);
const outVal = Math.round(v * s * 10) / 10;

vars.sliderOutput = { text: '输出：' + outVal + '（拖完自动同步下方汇总）' };

onChange(['value', 'scale'], () => {
  vars.output = Math.round(Number(vars.value ?? 60) * Number(vars.scale ?? 1.5) * 10) / 10;
});`,
      rev: 1,
      cid: 'server-base',
    },
    'demo-pad2d-node': {
      id: 'demo-pad2d-node',
      x: 560,
      y: 1625,
      width: 310,
      height: 315,
      title: '⑨ 2D Pad 拖动板示例',
      body: '',
      category: '2D Pad',
      color: '#D97706',
      inputPorts: [],
      outputPorts: [{ id: 'out-1', label: 'XY 输出' }],
      defaultVars: {
        padX: 25,
        padY: -15,
        padStatus: {},
        contents: [
          {
            type: 'pad2d',
            id: 'xyPad',
            label: '二维坐标触控板',
            labelX: 'X',
            labelY: 'Y',
            bindX: 'padX',
            bindY: 'padY',
            minX: -100,
            maxX: 100,
            stepX: 1,
            minY: -100,
            maxY: 100,
            stepY: 1,
            height: 176,
            accentColor: '#F59E0B',
          },
          { type: 'text', id: 'pad-status', name: 'padStatus', text: '向量：(25, -15)', align: 'center', fontSize: 12, bold: true },
        ],
      },
      script: String.raw`const px = Number(vars.padX ?? 0);
const py = Number(vars.padY ?? 0);

vars.padStatus = { text: '向量：(' + px + ', ' + py + ')' };

const emitPadEdge = (ev, pressed) => {
  vars.padEvent = ev;
  vars.padPressed = pressed;
  const x = Number(vars.padX ?? 0);
  const y = Number(vars.padY ?? 0);
  const out = (vars.output || [])[0];
  if (out) {
    out.flag = pressed;
    out.msg = { event: ev, x, y, pressed };
  }
};
on('xyPad:press', () => emitPadEdge('press', true));
on('xyPad:release', () => emitPadEdge('release', false));
onChange(['padX', 'padY'], () => {
  vars.magnitude = Math.round(Math.hypot(Number(vars.padX ?? 0), Number(vars.padY ?? 0)) * 10) / 10;
});`,
      rev: 1,
      cid: 'server-base',
    },
    'demo-image-button-node': {
      id: 'demo-image-button-node',
      x: 900,
      y: 1625,
      width: 300,
      height: 215,
      title: '⑩ 四态图片按钮示例',
      body: '',
      category: '图钮',
      color: '#059669',
      inputPorts: [{ id: 'in-1', label: '输入' }],
      outputPorts: [{ id: 'out-1', label: '状态输出' }],
      defaultVars: {
        powerOn: false,
        clicks: 0,
        btnOffImage: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 88'%3E%3Crect x='4' y='6' width='232' height='76' rx='18' fill='%23334155' stroke='%2364748B' stroke-width='3'/%3E%3Ccircle cx='46' cy='44' r='12' fill='%2394A3B8'/%3E%3Ctext x='136' y='50' text-anchor='middle' font-family='sans-serif' font-size='18' font-weight='700' fill='%23E2E8F0'%3EOFF · 待机%3C/text%3E%3C/svg%3E",
        btnOnImage: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 88'%3E%3Crect x='4' y='6' width='232' height='76' rx='18' fill='%23059669' stroke='%2334D399' stroke-width='3'/%3E%3Ccircle cx='46' cy='44' r='12' fill='%23A7F3D0'/%3E%3Ctext x='136' y='50' text-anchor='middle' font-family='sans-serif' font-size='18' font-weight='700' fill='%23FFFFFF'%3EON · 已开启%3C/text%3E%3C/svg%3E",
        btnHoverImage: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 88'%3E%3Crect x='4' y='6' width='232' height='76' rx='18' fill='%234F46E5' stroke='%23A5B4FC' stroke-width='3'/%3E%3Ccircle cx='46' cy='44' r='12' fill='%23E0E7FF'/%3E%3Ctext x='136' y='50' text-anchor='middle' font-family='sans-serif' font-size='18' font-weight='700' fill='%23FFFFFF'%3EHOVER · 悬停%3C/text%3E%3C/svg%3E",
        btnClickImage: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 88'%3E%3Crect x='6' y='10' width='228' height='70' rx='16' fill='%23D97706' stroke='%23FDE68A' stroke-width='3'/%3E%3Ccircle cx='46' cy='45' r='12' fill='%23FEF3C7'/%3E%3Ctext x='136' y='51' text-anchor='middle' font-family='sans-serif' font-size='18' font-weight='700' fill='%23FFFFFF'%3ECLICK · 按下%3C/text%3E%3C/svg%3E",
        imgToggleBtnBlock: {},
        imgbtnStatus: {},
        contents: [
          {
            type: 'image_button',
            id: 'imgToggleBtn',
            name: 'imgToggleBtnBlock',
            bind: 'powerOn',
            label: '未开启',
            toggle: true,
            bindOffImage: 'btnOffImage',
            bindOnImage: 'btnOnImage',
            bindHoverImage: 'btnHoverImage',
            bindClickImage: 'btnClickImage',
            height: 92,
            showStateBadge: true,
          },
          {
            type: 'text',
            id: 'imgbtn-status',
            name: 'imgbtnStatus',
            text: '状态：OFF · 点击 0 次（悬停右上角换图）',
            align: 'center',
            color: '#475569',
            fontSize: 11.5,
            bold: true,
          },
        ],
      },
      script: String.raw`const isOn = Boolean(vars.powerOn);
const clicks = Number(vars.clicks ?? 0);

vars.imgToggleBtnBlock = { label: isOn ? '已开启' : '未开启' };
vars.imgbtnStatus = {
  text: '状态：' + (isOn ? 'ON' : 'OFF') + ' · 点击 ' + clicks + ' 次（悬停右上角换图）',
  color: isOn ? '#047857' : '#475569',
};

on('imgToggleBtn', () => {
  vars.clicks = Number(vars.clicks ?? 0) + 1;
});`,
      rev: 1,
      cid: 'server-base',
    },
    'demo-controls-monitor': {
      id: 'demo-controls-monitor',
      x: 1260,
      y: 1625,
      width: 390,
      height: 220,
      title: '⑪ 交互控件下游实时监视器',
      body: '',
      category: '联动',
      color: '#0F766E',
      inputPorts: [
        { id: 'in-1', label: '滑块数值' },
        { id: 'in-2', label: '2D 坐标' },
        { id: 'in-3', label: '开关状态' },
      ],
      outputPorts: [{ id: 'out-1', label: '汇总输出' }],
      defaultVars: {
        monHead: {},
        monLines: {},
        monSwitch: {},
        contents: [
          { type: 'text', id: 'mon-head', name: 'monHead', text: '已接入交互源：0 个', color: '#14B8A6', fontSize: 12, bold: true },
          { type: 'text', id: 'mon-lines', name: 'monLines', text: '拖动左侧滑块或 2D Pad 实时查看变化', color: '#94A3B8', fontSize: 12 },
          { type: 'text', id: 'mon-switch', name: 'monSwitch', text: '图片按钮：未接入', color: '#94A3B8', fontSize: 12 },
          { type: 'text', id: 'mon-tip', text: '提示：拖动滑块/2D Pad 松手或点击图片按钮后，本卡片自动同步刷新', color: '#64748B', fontSize: 11 },
        ],
      },
      script: String.raw`const sliderPeers = widgets.inputs('in-1');
const padPeers = widgets.inputs('in-2');
const switchPeers = widgets.inputs('in-3');
const lines = [];

for (const p of sliderPeers) {
  const pv = p.vars || {};
  if (pv.value !== undefined) {
    const out = Math.round(Number(pv.value ?? 0) * Number(pv.scale ?? 1) * 10) / 10;
    lines.push('拖动条：' + Number(pv.value ?? 0) + '% × ' + Number(pv.scale ?? 1) + ' = ' + out);
  }
}
for (const p of padPeers) {
  const pv = p.vars || {};
  if (pv.padX !== undefined || pv.padY !== undefined) {
    lines.push('2D Pad：(' + Number(pv.padX ?? 0) + ', ' + Number(pv.padY ?? 0) + ')');
  }
}

let swText = '图片按钮：未接入';
for (const p of switchPeers) {
  const pv = p.vars || {};
  swText = '图片按钮：' + (pv.powerOn ? 'ON（已开启）' : 'OFF（待机）');
}

vars.monHead = { text: '已接入交互源：' + (sliderPeers.length + padPeers.length + switchPeers.length) + ' 个' };
vars.monLines = { text: lines.length > 0 ? lines.join('  |  ') : '拖动左侧滑块或 2D Pad 实时查看变化' };
vars.monSwitch = { text: swText };`,
      rev: 1,
      cid: 'server-base',
    },
    'fsm-idle': {
      id: 'fsm-idle',
      x: 560,
      y: 2060,
      width: 280,
      height: 195,
      title: '状态 A：IDLE 待机',
      body: '',
      category: '● ACTIVE',
      color: '#2563EB',
      inputPorts: [
        { id: 'in-1', label: 'cancel 入口' },
        { id: 'in-2', label: 'reset 入口' },
        { id: 'in-3', label: 'restart 入口' },
      ],
      outputPorts: [
        { id: 'out-1', label: 'start' },
        { id: 'out-monitor', label: 'monitor' },
      ],
      defaultVars: {
        active: true,
        visits: 1,
        lastFrom: '初始态',
        fsmStatus: {},
        fsmMeta: {},
        fsmIdleStartBtn: {},
        contents: [
          { type: 'text', id: 'fsm-idle-status', name: 'fsmStatus', text: '当前激活 · 可触发 start 进入运行态', align: 'center', color: '#1D4ED8', fontSize: 12, bold: true },
          { type: 'text', id: 'fsm-idle-meta', name: 'fsmMeta', text: '进入次数：1 · 来源：初始态', align: 'center', color: '#94A3B8', fontSize: 11 },
          { type: 'button', id: 'start', name: 'fsmIdleStartBtn', label: '▶ 启动 (start → RUNNING)', variant: 'primary' },
        ],
      },
      script: String.raw`const isActive = Boolean(vars.active);
const visits = Number(vars.visits ?? 1);
vars.color = isActive ? '#2563EB' : '#94A3B8';
vars.type = isActive ? '● ACTIVE' : 'IDLE';

vars.fsmStatus = {
  text: isActive ? '当前激活 · 可触发 start 进入运行态' : '未激活（等待 cancel / reset / restart 回到本态）',
  color: isActive ? '#1D4ED8' : '#64748B',
  bold: isActive,
};
vars.fsmMeta = { text: '进入次数：' + visits + ' · 来源：' + (vars.lastFrom || '-') };
vars.fsmIdleStartBtn = { disabled: !isActive };

on('start', async () => {
  if (!Boolean(vars.active)) return;
  vars.active = false;
  await emit('fsm-running', 'enter', { from: 'IDLE', event: 'start' });
  await emit('fsm-monitor', 'transition', { from: 'IDLE', to: 'RUNNING', event: 'start', at: lib.now() });
});

on('enter', (msg) => {
  vars.active = true;
  vars.visits = Number(vars.visits ?? 0) + 1;
  vars.lastFrom = (msg && msg.from ? msg.from : '外部') + ' (' + (msg && msg.event ? msg.event : 'enter') + ')';
});`,
      rev: 1,
      cid: 'server-base',
    },
    'fsm-running': {
      id: 'fsm-running',
      x: 920,
      y: 2060,
      width: 310,
      height: 205,
      title: '状态 B：RUNNING 运行中',
      body: '',
      category: 'RUNNING',
      color: '#94A3B8',
      inputPorts: [
        { id: 'in-1', label: 'start 入口' },
        { id: 'in-2', label: 'resume 入口' },
      ],
      outputPorts: [
        { id: 'out-1', label: 'finish 出口' },
        { id: 'out-2', label: 'pause 出口' },
        { id: 'out-3', label: 'cancel 出口' },
        { id: 'out-monitor', label: 'monitor' },
      ],
      defaultVars: {
        active: false,
        visits: 0,
        lastFrom: '-',
        fsmStatus: {},
        fsmMeta: {},
        fsmRunningPauseBtn: {},
        fsmRunningFinishBtn: {},
        fsmRunningCancelBtn: {},
        contents: [
          { type: 'text', id: 'fsm-running-status', name: 'fsmStatus', text: '未激活（从 IDLE 或 PAUSED 转移进入）', align: 'center', color: '#64748B', fontSize: 12 },
          { type: 'text', id: 'fsm-running-meta', name: 'fsmMeta', text: '进入次数：0 · 来源：-', align: 'center', color: '#94A3B8', fontSize: 11 },
          [
            { type: 'button', id: 'pause', name: 'fsmRunningPauseBtn', label: '⏸ 暂停', variant: 'secondary' },
            { type: 'button', id: 'finish', name: 'fsmRunningFinishBtn', label: '✓ 完成', variant: 'success' },
            { type: 'button', id: 'cancel', name: 'fsmRunningCancelBtn', label: '↩ 取消', variant: 'danger' },
          ],
        ],
      },
      script: String.raw`const isActive = Boolean(vars.active);
const visits = Number(vars.visits ?? 0);
vars.color = isActive ? '#059669' : '#94A3B8';
vars.type = isActive ? '● ACTIVE' : 'RUNNING';

vars.fsmStatus = {
  text: isActive ? '当前激活 · 支持多分支转移（暂停 / 完成 / 取消）' : '未激活（从 IDLE 或 PAUSED 转移进入）',
  color: isActive ? '#047857' : '#64748B',
  bold: isActive,
};
vars.fsmMeta = { text: '进入次数：' + visits + ' · 来源：' + (vars.lastFrom || '-') };
vars.fsmRunningPauseBtn = { disabled: !isActive };
vars.fsmRunningFinishBtn = { disabled: !isActive };
vars.fsmRunningCancelBtn = { disabled: !isActive };

on('pause', async () => {
  if (!Boolean(vars.active)) return;
  vars.active = false;
  await emit('fsm-paused', 'enter', { from: 'RUNNING', event: 'pause' });
  await emit('fsm-monitor', 'transition', { from: 'RUNNING', to: 'PAUSED', event: 'pause', at: lib.now() });
});

on('finish', async () => {
  if (!Boolean(vars.active)) return;
  vars.active = false;
  await emit('fsm-done', 'enter', { from: 'RUNNING', event: 'finish' });
  await emit('fsm-monitor', 'transition', { from: 'RUNNING', to: 'DONE', event: 'finish', at: lib.now() });
});

on('cancel', async () => {
  if (!Boolean(vars.active)) return;
  vars.active = false;
  await emit('fsm-idle', 'enter', { from: 'RUNNING', event: 'cancel' });
  await emit('fsm-monitor', 'transition', { from: 'RUNNING', to: 'IDLE', event: 'cancel', at: lib.now() });
});

on('enter', (msg) => {
  vars.active = true;
  vars.visits = Number(vars.visits ?? 0) + 1;
  vars.lastFrom = (msg && msg.from ? msg.from : '外部') + ' (' + (msg && msg.event ? msg.event : 'enter') + ')';
});`,
      rev: 1,
      cid: 'server-base',
    },
    'fsm-paused': {
      id: 'fsm-paused',
      x: 920,
      y: 2355,
      width: 310,
      height: 195,
      title: '状态 C：PAUSED 已暂停',
      body: '',
      category: 'PAUSED',
      color: '#94A3B8',
      inputPorts: [{ id: 'in-1', label: 'pause 入口' }],
      outputPorts: [
        { id: 'out-1', label: 'resume 出口' },
        { id: 'out-2', label: 'reset 出口' },
        { id: 'out-monitor', label: 'monitor' },
      ],
      defaultVars: {
        active: false,
        visits: 0,
        lastFrom: '-',
        fsmStatus: {},
        fsmMeta: {},
        fsmPausedResumeBtn: {},
        fsmPausedResetBtn: {},
        contents: [
          { type: 'text', id: 'fsm-paused-status', name: 'fsmStatus', text: '未激活（从 RUNNING 暂停进入）', align: 'center', color: '#64748B', fontSize: 12 },
          { type: 'text', id: 'fsm-paused-meta', name: 'fsmMeta', text: '进入次数：0 · 来源：-', align: 'center', color: '#94A3B8', fontSize: 11 },
          [
            { type: 'button', id: 'resume', name: 'fsmPausedResumeBtn', label: '▶ 恢复 (→ RUNNING)', variant: 'primary' },
            { type: 'button', id: 'reset', name: 'fsmPausedResetBtn', label: '⏹ 重置 (→ IDLE)', variant: 'secondary' },
          ],
        ],
      },
      script: String.raw`const isActive = Boolean(vars.active);
const visits = Number(vars.visits ?? 0);
vars.color = isActive ? '#D97706' : '#94A3B8';
vars.type = isActive ? '● ACTIVE' : 'PAUSED';

vars.fsmStatus = {
  text: isActive ? '当前激活 · 可双向恢复 RUNNING 或重置回 IDLE' : '未激活（从 RUNNING 暂停进入）',
  color: isActive ? '#B45309' : '#64748B',
  bold: isActive,
};
vars.fsmMeta = { text: '进入次数：' + visits + ' · 来源：' + (vars.lastFrom || '-') };
vars.fsmPausedResumeBtn = { disabled: !isActive };
vars.fsmPausedResetBtn = { disabled: !isActive };

on('resume', async () => {
  if (!Boolean(vars.active)) return;
  vars.active = false;
  await emit('fsm-running', 'enter', { from: 'PAUSED', event: 'resume' });
  await emit('fsm-monitor', 'transition', { from: 'PAUSED', to: 'RUNNING', event: 'resume', at: lib.now() });
});

on('reset', async () => {
  if (!Boolean(vars.active)) return;
  vars.active = false;
  await emit('fsm-idle', 'enter', { from: 'PAUSED', event: 'reset' });
  await emit('fsm-monitor', 'transition', { from: 'PAUSED', to: 'IDLE', event: 'reset', at: lib.now() });
});

on('enter', (msg) => {
  vars.active = true;
  vars.visits = Number(vars.visits ?? 0) + 1;
  vars.lastFrom = (msg && msg.from ? msg.from : '外部') + ' (' + (msg && msg.event ? msg.event : 'enter') + ')';
});`,
      rev: 1,
      cid: 'server-base',
    },
    'fsm-done': {
      id: 'fsm-done',
      x: 1310,
      y: 2060,
      width: 290,
      height: 195,
      title: '状态 D：DONE 已完成',
      body: '',
      category: 'DONE',
      color: '#94A3B8',
      inputPorts: [{ id: 'in-1', label: 'finish 入口' }],
      outputPorts: [
        { id: 'out-1', label: 'restart' },
        { id: 'out-monitor', label: 'monitor' },
      ],
      defaultVars: {
        active: false,
        visits: 0,
        lastFrom: '-',
        fsmStatus: {},
        fsmMeta: {},
        fsmDoneRestartBtn: {},
        contents: [
          { type: 'text', id: 'fsm-done-status', name: 'fsmStatus', text: '未激活（从 RUNNING 完成进入）', align: 'center', color: '#64748B', fontSize: 12 },
          { type: 'text', id: 'fsm-done-meta', name: 'fsmMeta', text: '完成次数：0 · 来源：-', align: 'center', color: '#94A3B8', fontSize: 11 },
          { type: 'button', id: 'restart', name: 'fsmDoneRestartBtn', label: '↻ 重新开始 (restart → IDLE)', variant: 'primary' },
        ],
      },
      script: String.raw`const isActive = Boolean(vars.active);
const visits = Number(vars.visits ?? 0);
vars.color = isActive ? '#7C3AED' : '#94A3B8';
vars.type = isActive ? '● ACTIVE' : 'DONE';

vars.fsmStatus = {
  text: isActive ? '当前激活 · 流程已完成，可闭环重启回 IDLE' : '未激活（从 RUNNING 完成进入）',
  color: isActive ? '#6D28D9' : '#64748B',
  bold: isActive,
};
vars.fsmMeta = { text: '完成次数：' + visits + ' · 来源：' + (vars.lastFrom || '-') };
vars.fsmDoneRestartBtn = { disabled: !isActive };

on('restart', async () => {
  if (!Boolean(vars.active)) return;
  vars.active = false;
  await emit('fsm-idle', 'enter', { from: 'DONE', event: 'restart' });
  await emit('fsm-monitor', 'transition', { from: 'DONE', to: 'IDLE', event: 'restart', at: lib.now() });
});

on('enter', (msg) => {
  vars.active = true;
  vars.visits = Number(vars.visits ?? 0) + 1;
  vars.lastFrom = (msg && msg.from ? msg.from : '外部') + ' (' + (msg && msg.event ? msg.event : 'enter') + ')';
});`,
      rev: 1,
      cid: 'server-base',
    },
    // ==================== ZONE G：Edge 通道版状态机（不改原 ZONE F，连线即共享消息槽 + flag 视觉反馈） ====================
    'efsm-idle': {
      id: 'efsm-idle',
      x: 560,
      y: 2800,
      width: 300,
      height: 215,
      title: 'Edge 状态 A：IDLE 待机',
      body: '',
      category: '● ACTIVE',
      color: '#2563EB',
      inputPorts: [
        { id: 'in-1', label: 'cancel 入口' },
        { id: 'in-2', label: 'reset 入口' },
        { id: 'in-3', label: 'restart 入口' },
      ],
      outputPorts: [{ id: 'out-1', label: 'start 出口' }],
      defaultVars: {
        active: true,
        visits: 1,
        lastFrom: '初始态',
        efsmIdleStatus: {},
        efsmMeta: {},
        efsmSendStartBtn: {},
        efsmAcceptBtn: {},
        contents: [
          { type: 'text', id: 'efsm-idle-status', name: 'efsmIdleStatus', text: '当前激活 · 尚未连出 start 边', align: 'center', color: '#1D4ED8', fontSize: 12, bold: true },
          { type: 'text', id: 'efsm-idle-meta', name: 'efsmMeta', text: '进入次数：1 · 来源：初始态', align: 'center', color: '#94A3B8', fontSize: 11 },
          [
            { type: 'button', id: 'sendStart', name: 'efsmSendStartBtn', label: '▶ 写入 start 连线', variant: 'primary' },
            { type: 'button', id: 'accept', name: 'efsmAcceptBtn', label: '✓ 签收连线', variant: 'success' },
          ],
        ],
      },
      script: String.raw`const isActive = Boolean(vars.active);
const visits = Number(vars.visits ?? 1);
const pendingIn = (vars.input || []).find((e) => e.flag);
// 连线 tag 在「待签收」期间会带后缀，比对时只取事件名前缀
const tagOf = (e) => String((e && e.tag) || '').split(' · ')[0];
const outStart = (vars.output || []).find((e) => tagOf(e) === 'start') || (vars.output || [])[0];
vars.color = isActive ? '#2563EB' : (pendingIn ? '#F59E0B' : '#94A3B8');
// 徽标同时交代「状态名」与「运行态」，避免未激活时写成 IDLE/RUNNING 被误读成当前状态
const runtime = isActive ? '激活' : (pendingIn ? '待签收' : '待机');
vars.type = 'IDLE · ' + runtime;

vars.efsmIdleStatus = {
  text: isActive
    ? (outStart ? '当前激活 · 点击将令牌写入 [' + (outStart.tag || outStart.name) + '] 连线' : '当前激活 · 尚未连出 start 边')
    : ('未激活 · 上游写入后连线会亮起流动，点下方「签收连线」读取'),
  color: isActive ? '#1D4ED8' : (pendingIn ? '#B45309' : '#64748B'),
  bold: isActive || Boolean(pendingIn),
};
vars.efsmMeta = { text: '进入次数：' + visits + ' · 来源：' + (vars.lastFrom || '-') };
vars.efsmSendStartBtn = { disabled: !isActive || !outStart };
vars.efsmAcceptBtn = { disabled: isActive };

on('sendStart', () => {
  if (!Boolean(vars.active)) return;
  const edge = (vars.output || []).find((e) => tagOf(e) === 'start') || (vars.output || [])[0];
  if (!edge) return;
  vars.active = false;
  edge.msg = { from: 'IDLE', event: 'start', at: lib.now() };
  edge.flag = true;
  edge.dashed = true;      // 发送时切为流动虚线
  edge.color = '#F59E0B';  // 亮琥珀色提示有待签收令牌
  edge.tag = 'start · 待签收';
});

on('accept', () => {
  const edge = (vars.input || []).find((e) => e.flag);
  if (!edge) return;
  const msg = edge.msg || {};
  edge.flag = false;
  edge.dashed = false;     // 签收后切回静态实线
  edge.color = '';         // 清空覆盖，恢复默认线色
  edge.tag = msg.event || 'done';
  vars.active = true;
  vars.visits = Number(vars.visits ?? 0) + 1;
  vars.lastFrom = (msg.from || '上游') + ' (' + (msg.event || edge.tag || 'edge') + ')';
});`,
      rev: 1,
      cid: 'server-base',
    },
    'efsm-running': {
      id: 'efsm-running',
      x: 940,
      y: 2800,
      width: 320,
      height: 225,
      title: 'Edge 状态 B：RUNNING 运行中',
      body: '',
      category: 'RUNNING',
      color: '#94A3B8',
      inputPorts: [
        { id: 'in-1', label: 'start 入口' },
        { id: 'in-2', label: 'resume 入口' },
      ],
      outputPorts: [
        { id: 'out-1', label: 'finish 出口' },
        { id: 'out-2', label: 'pause 出口' },
        { id: 'out-3', label: 'cancel 出口' },
      ],
      defaultVars: {
        active: false,
        visits: 0,
        lastFrom: '-',
        efsmRunningStatus: {},
        efsmMeta: {},
        efsmAcceptBtn: {},
        efsmPauseBtn: {},
        efsmFinishBtn: {},
        efsmCancelBtn: {},
        contents: [
          { type: 'text', id: 'efsm-running-status', name: 'efsmRunningStatus', text: '未激活 · 连线亮起流动时点下方「签收连线」读取', align: 'center', color: '#64748B', fontSize: 12 },
          { type: 'text', id: 'efsm-running-meta', name: 'efsmMeta', text: '进入次数：0 · 来源：-', align: 'center', color: '#94A3B8', fontSize: 11 },
          { type: 'button', id: 'accept', name: 'efsmAcceptBtn', label: '✓ 签收连线进入 RUNNING', variant: 'success' },
          [
            { type: 'button', id: 'pause', name: 'efsmPauseBtn', label: '⏸ 暂停', variant: 'secondary' },
            { type: 'button', id: 'finish', name: 'efsmFinishBtn', label: '✓ 完成', variant: 'primary' },
            { type: 'button', id: 'cancel', name: 'efsmCancelBtn', label: '✕ 取消', variant: 'danger' },
          ],
        ],
      },
      script: String.raw`const isActive = Boolean(vars.active);
const visits = Number(vars.visits ?? 0);
const pendingIn = (vars.input || []).find((e) => e.flag);
// 连线 tag 在「待签收」期间会带后缀，比对时只取事件名前缀
const tagOf = (e) => String((e && e.tag) || '').split(' · ')[0];
const pickOut = (tag, idx) => (vars.output || []).find((e) => tagOf(e) === tag) || (vars.output || [])[idx];
vars.color = isActive ? '#059669' : (pendingIn ? '#F59E0B' : '#94A3B8');
const runtime = isActive ? '激活' : (pendingIn ? '待签收' : '待机');
vars.type = 'RUNNING · ' + runtime;

vars.efsmRunningStatus = {
  text: isActive ? '运行中 · 选择一条出边写入令牌' : ('未激活 · 连线亮起流动时点下方「签收连线」读取'),
  color: isActive ? '#047857' : (pendingIn ? '#B45309' : '#64748B'),
  bold: isActive || Boolean(pendingIn),
};
vars.efsmMeta = { text: '进入次数：' + visits + ' · 来源：' + (vars.lastFrom || '-') };
vars.efsmAcceptBtn = { disabled: isActive };
vars.efsmPauseBtn = { disabled: !isActive || !pickOut('pause', 1) };
vars.efsmFinishBtn = { disabled: !isActive || !pickOut('finish', 0) };
vars.efsmCancelBtn = { disabled: !isActive || !pickOut('cancel', 2) };

on('accept', () => {
  const edge = (vars.input || []).find((e) => e.flag);
  if (!edge) return;
  const msg = edge.msg || {};
  edge.flag = false;
  edge.dashed = false;     // 签收后切回静态实线，别把「待签收」样式留在线
  edge.color = '';         // 清空覆盖，恢复默认线色
  edge.tag = msg.event || edge.tag || 'edge';
  vars.active = true;
  vars.visits = Number(vars.visits ?? 0) + 1;
  vars.lastFrom = (msg.from || '上游') + ' (' + (msg.event || edge.tag || 'edge') + ')';
});

const sendVia = (tag, idx) => {
  if (!Boolean(vars.active)) return;
  const edge = pickOut(tag, idx);
  if (!edge) return;
  vars.active = false;
  edge.msg = { from: 'RUNNING', event: tag, at: lib.now() };
  edge.flag = true;
  edge.dashed = true;      // 下游连线亮起流动，提示有待签收令牌
  edge.color = '#F59E0B';
  edge.tag = tag + ' · 待签收';
};
on('finish', () => sendVia('finish', 0));
on('pause', () => sendVia('pause', 1));
on('cancel', () => sendVia('cancel', 2));`,
      rev: 1,
      cid: 'server-base',
    },
    'efsm-paused': {
      id: 'efsm-paused',
      x: 940,
      y: 3090,
      width: 320,
      height: 215,
      title: 'Edge 状态 C：PAUSED 已暂停',
      body: '',
      category: 'PAUSED',
      color: '#94A3B8',
      inputPorts: [{ id: 'in-1', label: 'pause 入口' }],
      outputPorts: [
        { id: 'out-1', label: 'resume 出口' },
        { id: 'out-2', label: 'reset 出口' },
      ],
      defaultVars: {
        active: false,
        visits: 0,
        lastFrom: '-',
        efsmPausedStatus: {},
        efsmMeta: {},
        efsmAcceptBtn: {},
        efsmResumeBtn: {},
        efsmPausedResetBtn: {},
        contents: [
          { type: 'text', id: 'efsm-paused-status', name: 'efsmPausedStatus', text: '未激活 · 连线亮起流动时点下方「签收连线」读取', align: 'center', color: '#64748B', fontSize: 12 },
          { type: 'text', id: 'efsm-paused-meta', name: 'efsmMeta', text: '暂停次数：0 · 来源：-', align: 'center', color: '#94A3B8', fontSize: 11 },
          { type: 'button', id: 'accept', name: 'efsmAcceptBtn', label: '✓ 签收连线进入 PAUSED', variant: 'success' },
          [
            { type: 'button', id: 'resume', name: 'efsmResumeBtn', label: '▶ 恢复', variant: 'primary' },
            { type: 'button', id: 'reset', name: 'efsmPausedResetBtn', label: '↺ 重置', variant: 'secondary' },
          ],
        ],
      },
      script: String.raw`const isActive = Boolean(vars.active);
const visits = Number(vars.visits ?? 0);
const pendingIn = (vars.input || []).find((e) => e.flag);
// 连线 tag 在「待签收」期间会带后缀，比对时只取事件名前缀
const tagOf = (e) => String((e && e.tag) || '').split(' · ')[0];
const pickOut = (tag, idx) => (vars.output || []).find((e) => tagOf(e) === tag) || (vars.output || [])[idx];
vars.color = isActive ? '#D97706' : (pendingIn ? '#F59E0B' : '#94A3B8');
const runtime = isActive ? '激活' : (pendingIn ? '待签收' : '待机');
vars.type = 'PAUSED · ' + runtime;

vars.efsmPausedStatus = {
  text: isActive ? '已暂停 · 可写入 resume 或 reset 连线' : ('未激活 · 连线亮起流动时点下方「签收连线」读取'),
  color: isActive ? '#B45309' : '#64748B',
  bold: isActive || Boolean(pendingIn),
};
vars.efsmMeta = { text: '暂停次数：' + visits + ' · 来源：' + (vars.lastFrom || '-') };
vars.efsmAcceptBtn = { disabled: isActive };
vars.efsmResumeBtn = { disabled: !isActive || !pickOut('resume', 0) };
vars.efsmPausedResetBtn = { disabled: !isActive || !pickOut('reset', 1) };

on('accept', () => {
  const edge = (vars.input || []).find((e) => e.flag);
  if (!edge) return;
  const msg = edge.msg || {};
  edge.flag = false;
  edge.dashed = false;     // 签收后切回静态实线，别把「待签收」样式留在线
  edge.color = '';         // 清空覆盖，恢复默认线色
  edge.tag = msg.event || edge.tag || 'edge';
  vars.active = true;
  vars.visits = Number(vars.visits ?? 0) + 1;
  vars.lastFrom = (msg.from || '上游') + ' (' + (msg.event || edge.tag || 'edge') + ')';
});

const sendVia = (tag, idx) => {
  if (!Boolean(vars.active)) return;
  const edge = pickOut(tag, idx);
  if (!edge) return;
  vars.active = false;
  edge.msg = { from: 'PAUSED', event: tag, at: lib.now() };
  edge.flag = true;
  edge.dashed = true;      // 下游连线亮起流动，提示有待签收令牌
  edge.color = '#F59E0B';
  edge.tag = tag + ' · 待签收';
};
on('resume', () => sendVia('resume', 0));
on('reset', () => sendVia('reset', 1));`,
      rev: 1,
      cid: 'server-base',
    },
    'efsm-done': {
      id: 'efsm-done',
      x: 1340,
      y: 2800,
      width: 300,
      height: 215,
      title: 'Edge 状态 D：DONE 已完成',
      body: '',
      category: 'DONE',
      color: '#94A3B8',
      inputPorts: [{ id: 'in-1', label: 'finish 入口' }],
      outputPorts: [{ id: 'out-1', label: 'restart 出口' }],
      defaultVars: {
        active: false,
        visits: 0,
        lastFrom: '-',
        efsmDoneStatus: {},
        efsmMeta: {},
        efsmDoneAcceptBtn: {},
        efsmRestartBtn: {},
        contents: [
          { type: 'text', id: 'efsm-done-status', name: 'efsmDoneStatus', text: '未激活 · 连线亮起流动时点下方「签收连线」读取', align: 'center', color: '#64748B', fontSize: 12 },
          { type: 'text', id: 'efsm-done-meta', name: 'efsmMeta', text: '完成次数：0 · 来源：-', align: 'center', color: '#94A3B8', fontSize: 11 },
          [
            { type: 'button', id: 'accept', name: 'efsmDoneAcceptBtn', label: '✓ 签收完成', variant: 'success' },
            { type: 'button', id: 'restart', name: 'efsmRestartBtn', label: '↻ 写入 restart', variant: 'primary' },
          ],
        ],
      },
      script: String.raw`const isActive = Boolean(vars.active);
const visits = Number(vars.visits ?? 0);
const pendingIn = (vars.input || []).find((e) => e.flag);
const outRestart = (vars.output || []).find((e) => String((e && e.tag) || '').split(' · ')[0] === 'restart') || (vars.output || [])[0];
vars.color = isActive ? '#7C3AED' : (pendingIn ? '#F59E0B' : '#94A3B8');
const runtime = isActive ? '激活' : (pendingIn ? '待签收' : '待机');
vars.type = 'DONE · ' + runtime;

vars.efsmDoneStatus = {
  text: isActive ? '已完成 · 点击写入 restart 连线闭环回 IDLE' : ('未激活 · 连线亮起流动时点下方「签收连线」读取'),
  color: isActive ? '#6D28D9' : (pendingIn ? '#B45309' : '#64748B'),
  bold: isActive || Boolean(pendingIn),
};
vars.efsmMeta = { text: '完成次数：' + visits + ' · 来源：' + (vars.lastFrom || '-') };
vars.efsmDoneAcceptBtn = { disabled: isActive };
vars.efsmRestartBtn = { disabled: !isActive || !outRestart };

on('accept', () => {
  const edge = (vars.input || []).find((e) => e.flag);
  if (!edge) return;
  const msg = edge.msg || {};
  edge.flag = false;
  edge.dashed = false;     // 签收后切回静态实线，别把「待签收」样式留在线
  edge.color = '';         // 清空覆盖，恢复默认线色
  edge.tag = msg.event || edge.tag || 'edge';
  vars.active = true;
  vars.visits = Number(vars.visits ?? 0) + 1;
  vars.lastFrom = (msg.from || '上游') + ' (' + (msg.event || edge.tag || 'edge') + ')';
});

on('restart', () => {
  if (!Boolean(vars.active)) return;
  const edge = (vars.output || []).find((e) => String((e && e.tag) || '').split(' · ')[0] === 'restart') || (vars.output || [])[0];
  if (!edge) return;
  vars.active = false;
  edge.msg = { from: 'DONE', event: 'restart', at: lib.now() };
  edge.flag = true;
  edge.dashed = true;      // 闭环回 IDLE 时同样点亮 restart 连线
  edge.color = '#F59E0B';
  edge.tag = 'restart · 待签收';
});`,
      rev: 1,
      cid: 'server-base',
    },
    'fsm-monitor': {
      id: 'fsm-monitor',
      x: 1310,
      y: 2355,
      width: 320,
      height: 195,
      title: '状态机监视器 · 转移日志',
      body: '',
      category: 'FSM',
      color: '#0F172A',
      inputPorts: [{ id: 'in-monitor', label: 'transition' }],
      outputPorts: [],
      defaultVars: {
        currentState: 'IDLE',
        stepCount: 0,
        logText: '尚未发生状态转移（点左侧「▶ 启动」开始体验）',
        contents: [
          { type: 'text', id: 'fsm-monitor-summary', text: '当前状态：{{currentState}}  ·  累计转移 {{stepCount}} 次', align: 'center', fontSize: 12.5, bold: true },
          { type: 'text', id: 'fsm-monitor-log', bind: 'logText', color: '#94A3B8', fontSize: 11.5 },
          { type: 'button', id: 'clearLog', label: '清空日志', variant: 'secondary' },
        ],
      },
      script: String.raw`on('transition', (msg) => {
  const from = msg && msg.from ? msg.from : '?';
  const to = msg && msg.to ? msg.to : '?';
  const ev = msg && msg.event ? msg.event : 'go';
  const nextStep = Number(vars.stepCount ?? 0) + 1;
  vars.currentState = to;
  vars.stepCount = nextStep;
  const line = '#' + nextStep + ' ' + from + ' --(' + ev + ')--> ' + to;
  const prevLines = String(vars.logText || '').startsWith('#') ? String(vars.logText).split(' | ') : [];
  vars.logText = [line, ...prevLines].slice(0, 3).join(' | ');
});

on('clearLog', () => {
  vars.stepCount = 0;
  vars.logText = '日志已清空 · 当前状态：' + String(vars.currentState || 'IDLE');
});`,
      rev: 1,
      cid: 'server-base',
    },
    // ==================== ZONE H：全量控件用法 e.g. 百科与工程卡 ====================
    'eg-all-in-one': {
      id: 'eg-all-in-one',
      x: 40,
      y: 865,
      width: 470,
      height: 540,
      title: 'e.g. 全能控件用法百科（点页签切换）',
      body: '',
      category: '百科',
      color: '#4F46E5',
      inputPorts: [{ id: 'in-1', label: '输入' }],
      outputPorts: [{ id: 'out-1', label: '输出' }],
      defaultVars: { ...USAGE_CHEATSHEET_DEFAULT_VARS },
      script: USAGE_CHEATSHEET_SCRIPT,
      rev: 1,
      cid: 'server-base',
    },
    'eg-markdown-buttons': {
      id: 'eg-markdown-buttons',
      x: 40,
      y: 1430,
      width: 435,
      height: 315,
      title: 'e.g. 纯内容 Markdown + 声明式按钮卡',
      body: '',
      category: '内容/按钮',
      color: '#0369A1',
      defaultVars: {
        egClicks: 0,
        lastClick: '-',
        contents: [
          {
            type: 'text',
            id: 'eg-markdown-body',
            text: [
              '界面统一由 defaultVars.contents 声明：',
              '- [x] 支持点击勾选任务行（- [ ] / - [x]）实时同步',
              '- [ ] 按钮点击交给统一脚本 on(id) 处理',
              '- [ ] 需要直连后端时给按钮配置 /fn 路径',
              '- [ ] 点右上角 ⚙ 可直接编辑组件声明',
            ].join('\n'),
          },
          [
            { type: 'button', id: 'eg-btn-script', label: '运行统一脚本 (+1 & 改区色)', variant: 'primary' },
            { type: 'button', id: 'eg-btn-http', label: '经服务端代理 GET 测试', variant: 'secondary', proxyUrl: 'https://httpbin.org/get?source=atlas-eg', proxyMethod: 'GET' },
          ],
        ],
      },
      script: `
on('eg-btn-script', () => {
  lib.inc('egClicks', 1);
  vars.lastClick = lib.now();
  canvas.setAnnotationBg('ann-zone-examples', '#FEF3C7', 0.9);
  log('Markdown+Buttons clicked', vars.egClicks);
});
`.trim(),
      rev: 1,
      cid: 'server-base',
    },
    'eg-reactive-onchange': {
      id: 'eg-reactive-onchange',
      x: 40,
      y: 1770,
      width: 435,
      height: 410,
      title: 'e.g. textarea + onChange + onValidateConnect + broadcast',
      body: '',
      category: '脚本API',
      color: '#7C3AED',
      inputPorts: [{ id: 'in-1', label: '输入' }],
      outputPorts: [{ id: 'out-1', label: '输出' }],
      defaultVars: { ...REACTIVE_ONCHANGE_DEFAULT_VARS },
      script: REACTIVE_ONCHANGE_SCRIPT,
      rev: 1,
      cid: 'server-base',
    },
    'eg-git-gateway': nodeFromBuiltinTemplate('tpl-js-node', 'eg-git-gateway', 40, 2685, {
      width: 435,
      height: 360,
      title: 'e.g. Fetch 执行卡 · GitProxy（/<owner>/<repo>/pulls）',
      category: 'Git',
      color: '#059669',
      defaultVarsPatch: { input: '/owner/repo/pulls' },
    }),
    'eg-fetch-card': nodeFromBuiltinTemplate('tpl-js-node', 'eg-fetch-card', 40, 3090, {
      width: 435,
      height: 360,
      title: 'e.g. Fetch 执行卡 · /fn 或 HTTP（/api/health）',
      category: 'Fetch',
      color: '#0284C7',
      defaultVarsPatch: { input: '/api/health' },
    }),
    'eg-pi-agent': nodeFromBuiltinTemplate('tpl-pi-agent', 'eg-pi-agent', 40, 3515, {
      width: 435,
      height: 400,
      title: 'e.g. Pi Agent 运行卡（pi_agent）',
    }),
  };
  return nodes;
}
