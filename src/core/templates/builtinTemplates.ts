/**
 * @file builtinTemplates.ts
 * @description 内置蓝图控件/注释模板集合。
 */
import { PI_FRONTEND_WORKFLOW_TEMPLATES } from './piWorkflowTemplates';
import { forceBackendProxy } from '../runtime/runtimeConfig';
import type { BlueprintTemplate } from '../types';
import {
  REACTIVE_ONCHANGE_DEFAULT_VARS,
  REACTIVE_ONCHANGE_SCRIPT,
  USAGE_CHEATSHEET_DEFAULT_VARS,
  USAGE_CHEATSHEET_SCRIPT,
} from './cheatsheetScript';

export const BUILTIN_TEMPLATES: BlueprintTemplate[] = [
  {
    id: 'tpl-js-node',
    name: '通用 JS 节点卡 (支持 1→N / N→1 / 自定义逻辑)',
    description: '通用可编程 JS 处理卡：支持多入口（自动忽略悬空边）与多出口，通过自定义 JS 代码实现 1→N 分发、N→1 汇聚或任意数据变换，快捷按钮仅填入代码模板',
    group: '核心',
    kind: 'node',
    color: '#0EA5E9',
    nodePreset: {
      width: 360,
      height: 320,
      title: '通用 JS 处理卡',
      body: '',
      category: 'JS',
      color: '#0EA5E9',
      inputPorts: [
        { id: 'in-1', label: '入口1' },
        { id: 'in-2', label: '入口2' },
        { id: 'in-3', label: '入口3' },
      ],
      outputPorts: [
        { id: 'out-1', label: '出口1' },
        { id: 'out-2', label: '出口2' },
        { id: 'out-3', label: '出口3' },
      ],
      defaultVars: {
        '入口1': null,
        '入口2': null,
        '入口3': null,
        '出口1': null,
        '出口2': null,
        '出口3': null,
        code: 'return [first, isNum ? num * 2 : first, isNum ? num * 10 : first];',
        lastError: '',
      },
      script: String.raw`const inEdges = Array.isArray(vars.input) ? vars.input : [];
const inputs = [];
for (const e of inEdges) {
  const v = e && e.msg !== undefined ? e.msg : (e ? e.name : undefined);
  if (v !== undefined && v !== null && String(v).trim() !== '') inputs.push(v);
}
if (inputs.length === 0) {
  for (const k of ['入口1', '入口2', '入口3']) {
    const v = vars[k];
    if (v !== undefined && v !== null && String(v).trim() !== '') inputs.push(v);
  }
}
const nums = inputs.map((v) => Number(v)).filter((n) => Number.isFinite(n));
const first = inputs.length > 0 ? inputs[0] : (vars['入口1'] ?? '');
const num = Number(first);
const isNum = first !== '' && first !== null && Number.isFinite(num);
const outEdges = Array.isArray(vars.output) ? vars.output : [];

on('tpl_fanout', () => { vars.code = 'return [first, isNum ? num * 2 : first, isNum ? num * 10 : first];'; });
on('tpl_sum', () => { vars.code = 'return nums.reduce((a, b) => a + b, 0);'; });
on('tpl_avg', () => { vars.code = 'return nums.length ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100 : 0;'; });
on('tpl_list', () => { vars.code = 'return inputs.join(", ");'; });

let result = null;
let errMsg = '';
try {
  result = lib.evalJs(String(vars.code || ''), { inputs, nums, first, num, isNum, vars, outEdges });
} catch (err) {
  errMsg = err && err.message ? String(err.message) : String(err);
}
vars.lastError = errMsg;

const outs = Array.isArray(result) ? result : [result, null, null];
const outKeys = ['出口1', '出口2', '出口3'];
for (let i = 0; i < outKeys.length; i++) {
  const val = outs[i] !== undefined ? outs[i] : null;
  vars[outKeys[i]] = val;
  const edge = outEdges[i];
  if (edge && val !== null && val !== undefined) {
    edge.msg = val;
    edge.name = String(val);
    edge.tag = outKeys[i] + '=' + String(val);
  }
}

vars.contents = [
  { type: 'text', text: errMsg ? ('JS 错误: ' + errMsg) : ('入参(' + inputs.length + ') → 出口1=' + String(vars['出口1'] ?? '')), mono: true, fontSize: 11, color: errMsg ? '#DC2626' : '#0369A1' },
  { type: 'textarea', id: 'jsCodeBox', bind: 'code', placeholder: '可用变量: inputs, nums, first, num, isNum, vars, outEdges；返回单值写出口1，返回数组写出口1/2/3', width: 326, height: 112 },
  [
    { type: 'button', id: 'tpl_fanout', label: '1→N 模板', variant: 'secondary' },
    { type: 'button', id: 'tpl_sum', label: 'N→1 求和', variant: 'secondary' },
    { type: 'button', id: 'tpl_avg', label: 'N→1 均值', variant: 'secondary' },
    { type: 'button', id: 'tpl_list', label: '列表模板', variant: 'secondary' },
  ],
];`,
    },
  },
  {
    id: 'tpl-pi-agent',
    name: 'Pi Agent 运行卡',
    description: '连接 pi-runner 桥接服务，支持公开受限输入口模式与管理员完全权限（多轮/插话/中断/审批）模式',
    group: '核心',
    kind: 'node',
    color: '#2563EB',
    nodePreset: {
      width: 410,
      height: 410,
      title: 'Pi Agent 运行卡',
      body: '',
      category: 'Agent',
      color: '#2563EB',
      inputPorts: [{ id: 'prompt', label: '指定输入口 (prompt)' }],
      outputPorts: [{ id: 'out-1', label: 'Agent 输出' }],
      defaultVars: {
        piBaseUrl: '',
        piPublicEnabled: false,
        piAllowedInputPorts: ['prompt'],
        piPromptTemplate: '{{prompt}}',
        piToolProfile: 'readonly',
        piProvider: '',
        piModel: '',
        piLastStatus: 'idle',
        piLastOutput: '',
        piUpdatedAt: '',
      },
      script: String.raw`vars.contents = [
  {
    type: 'pi_agent',
    id: 'piAgent',
    bindBaseUrl: 'piBaseUrl'
  }
];`,
    },
  },
  {
    id: 'tpl-fetch',
    name: 'Fetch HTTP 调用 / 轮询卡',
    group: '其他',
    color: '#0284C7',
    description: '统一 HTTP Fetch 与定时轮询抓取卡：支持手动调用 /fn/* 或任意接口，也支持开启定时轮询、JSON Path 提取、指数退避与离屏自动暂停',
    kind: 'node',
    nodePreset: {
      width: 420,
      height: 410,
      title: 'Fetch / 轮询调用卡',
      body: '',
      category: 'Fetch',
      color: '#0284C7',
      inputPorts: [{ id: 'in-1', label: 'payload' }],
      outputPorts: [{ id: 'out-1', label: 'response' }],
      defaultVars: {
        fetchUrl: '/api/health',
        fetchMethod: 'GET',
        fetchBody: '',
        fetchPath: 'ok',
        pollIntervalSec: 15,
        pollUseProxy: forceBackendProxy(),
        pollEnabled: false,
        pollLastValue: '',
        pollStatus: '',
        pollUpdatedAt: '',
        fetchStatus: '就绪',
        fetchResult: '',
      },
      buttons: [
        {
          id: 'btn-fetch-run',
          label: 'Fetch 发送',
          variant: 'primary',
          actionType: 'proxy_http',
          proxyMethod: 'GET',
          proxyUrl: '/api/health',
          proxyBody: '',
        },
      ],
      script: `const up = (vars.input || [])[0];
if (up && up.msg !== undefined && String(up.msg).trim()) {
  vars.fetchBody = typeof up.msg === 'string' ? up.msg : JSON.stringify(up.msg);
}
const polled = String(vars.pollLastValue ?? '');
const manual = String(vars.fetchResult ?? '');
const resText = polled || manual;
vars['out-1'] = resText;
const out = (vars.output || [])[0];
if (out) {
  out.msg = resText;
  out.tag = vars.pollEnabled ? ('轮询中 ' + (vars.pollStatus || 'OK')) : (resText ? '已响应' : '待调用');
}
vars.contents = [
  { type: 'text', text: 'Fetch / 轮询卡 · 手动调用 /api/health / /fn/* 或开启定时轮询 + JSON Path 提取', bold: true, color: '#38BDF8' },
  {
    type: 'api_poller',
    id: 'fetchPoller',
    bindUrl: 'fetchUrl',
    bindMethod: 'fetchMethod',
    bindInterval: 'pollIntervalSec',
    bindJsonPath: 'fetchPath',
    bindProxy: 'pollUseProxy',
    bindEnabled: 'pollEnabled',
  },
  { type: 'textarea', id: 'bIn', bind: 'fetchBody', placeholder: '可选 JSON 请求体（POST/PUT）…', width: 386, height: 60 },
];`,
    },
  },
  {
    id: 'tpl-git-gateway',
    name: 'git-gateway 仓库看板 & CI 失败巡检',
    description: '合并仓库看板与 PR CI 失败巡检：查看 Open PR、CI 状态日志与 TODO，留空地址保持静默；识别到 CI 失败时一键组装修复指令派发给下游 Agent',
    group: '核心',
    kind: 'node',
    color: '#059669',
    nodePreset: {
      width: 420,
      height: 490,
      title: 'git-gateway 看板 + CI 巡检',
      body: '',
      category: 'Git',
      color: '#059669',
      inputPorts: [{ id: 'in-1', label: 'ci_log' }],
      outputPorts: [{ id: 'out-1', label: 'fix_prompt' }],
      defaultVars: {
        gitBaseUrl: '',
        gitRepo: '',
        gitTab: 'prs',
        gitAutoRefreshSec: 30,
        gitOpenPrCount: 0,
        gitTodoPreview: '',
        gitUpdatedAt: '',
        gitCiStatus: '',
        gitCiFailureLog: '',
      },
      script: String.raw`const up = (vars.input || [])[0];
const rawLog = (up && typeof up.msg === 'string' && up.msg.trim())
  ? up.msg
  : String(vars.gitCiFailureLog || '');
const hasFail = /fail|error|not ok/i.test(rawLog) || /failed/i.test(String(vars.gitCiStatus || ''));
const repoName = String(vars.gitRepo || '当前仓库');
const fixPrompt = hasFail
  ? ('仓库 ' + repoName + ' CI 失败，请分析并提交补丁：\n' + rawLog.slice(0, 2000))
  : '';
vars['out-1'] = fixPrompt;
const out = (vars.output || [])[0];
if (out) {
  out.color = hasFail ? '#DC2626' : '#059669';
  out.tag = hasFail ? 'CI 失败' : (vars.gitOpenPrCount ? ('PR:' + vars.gitOpenPrCount) : '正常');
  out.msg = fixPrompt;
}
vars.contents = [
  {
    type: 'git_gateway',
    id: 'gitGatewayBoard',
    bindBaseUrl: 'gitBaseUrl',
    bindSelectedRepo: 'gitRepo',
    bindTab: 'gitTab',
    bindAutoRefresh: 'gitAutoRefreshSec'
  },
  {
    type: 'text',
    text: hasFail ? ('检测到 CI 失败（' + repoName + '），可直接派发给下游 Agent 修复') : 'CI 巡检正常 · 暂无失败日志',
    bold: true,
    fontSize: 11,
    color: hasFail ? '#B91C1C' : '#0F766E'
  },
  {
    type: 'textarea',
    id: 'ciFailBox',
    bind: 'gitCiFailureLog',
    placeholder: '自动同步或粘贴失败 CI 日志片段…',
    width: 386,
    height: 76
  },
  [
    { type: 'button', id: 'fixBtn', label: '派发 CI 修复给 Agent', variant: hasFail ? 'danger' : 'secondary', disabled: !hasFail }
  ]
];
on('fixBtn', () => {
  if (!hasFail) return;
  emit('out-1', fixPrompt);
  log('已向 Agent 派发 CI 修复指令:', repoName);
});`,
    },
  },
  {
    id: 'tpl-button-node',
    name: '按钮控件',
    description: '独立触发按钮：点击累加计数并向下游 out-1 发射事件脉冲，可连到 Pi / JS / Git 等节点',
    group: '核心',
    kind: 'node',
    color: '#2563EB',
    nodePreset: {
      width: 240,
      height: 150,
      title: '按钮',
      body: '',
      category: '按钮',
      color: '#2563EB',
      outputPorts: [{ id: 'out-1', label: '触发输出' }],
      defaultVars: { label: '触发', count: 0, payload: 'click' },
      script: `const count = Number(vars.count || 0);
const label = String(vars.label || '触发');
const out = (vars.output || [])[0];
if (out) {
  out.tag = '#' + count;
}
vars.contents = [
  [
    { type: 'button', id: 'fire', label: label + ' (' + count + ')', variant: 'primary' }
  ]
];
on('fire', () => {
  const next = Number(vars.count || 0) + 1;
  vars.count = next;
  emit('out-1', vars.payload ?? next);
  log('按钮触发 #' + next);
});`,
    },
  },
  {
    id: 'tpl-input-node',
    name: '输入框控件',
    description: '独立文本输入框：输入后按回车或点发送，将内容推入下游 out-1（可直连 Pi / JS / Git）',
    group: '核心',
    kind: 'node',
    color: '#0D9488',
    nodePreset: {
      width: 320,
      height: 165,
      title: '输入框',
      body: '',
      category: '输入',
      color: '#0D9488',
      outputPorts: [{ id: 'out-1', label: '文本输出' }],
      defaultVars: { draft: '', lastValue: '', placeholder: '输入内容后回车或点发送…' },
      script: `const last = String(vars.lastValue || '');
const out = (vars.output || [])[0];
if (out && last) {
  out.msg = last;
  out.tag = last.slice(0, 12);
}
vars.contents = [
  [
    { type: 'input', id: 'inp', bind: 'draft', placeholder: String(vars.placeholder || '输入内容后回车或点发送…') },
    { type: 'button', id: 'send', label: '发送', width: 64, variant: 'primary' }
  ],
  { type: 'text', text: last ? ('最近发送：' + last) : '尚未发送内容', fontSize: 11, color: '#94A3B8', mono: true }
];
const submit = (val) => {
  const text = String(val !== undefined ? val : (vars.draft || '')).trim();
  if (!text) return;
  vars.lastValue = text;
  vars.draft = '';
  emit('out-1', text);
  log('已发送:', text);
};
onSubmit('inp', submit);
on('send', () => submit());`,
    },
  },
  {
    id: 'tpl-textarea-node',
    name: '多行输入框（自适应高度）',
    description: '跟随输入内容自动增高（含卡片本体），支持 Ctrl+Enter 发送，所有样式/行为属性均可直接设置',
    group: '核心',
    kind: 'node',
    color: '#0284C7',
    nodePreset: {
      width: 360,
      height: 210,
      title: '多行输入框',
      body: '',
      category: '多行输入',
      color: '#0284C7',
      outputPorts: [{ id: 'out-1', label: '文本输出' }],
      defaultVars: {
        draft: '',
        lastValue: '',
        placeholder: '输入多行文本（Ctrl+Enter 发送）…',
        rows: 3,
        maxHeight: 420,
        autoGrow: true,
        autoGrowCard: true,
        fontSize: 13,
        mono: false,
        textColor: '',
        bgColor: '',
        borderColor: '',
        maxLength: 0,
        readOnly: false,
        disabled: false,
        submitOnCtrlEnter: true,
        clearOnSend: false,
        sendLabel: '发送',
        showSendBtn: true,
        showCount: true,
        showConfig: false,
        resize: 'none',
      },
      script: `const draft = String(vars.draft ?? '');
const last = String(vars.lastValue ?? '');
const rows = Math.max(1, Math.min(24, Number(vars.rows) || 3));
const maxHeight = Math.max(60, Number(vars.maxHeight) || 420);
const fontSize = Math.max(10, Math.min(32, Number(vars.fontSize) || 13));
const autoGrow = vars.autoGrow !== false;
const autoGrowCard = vars.autoGrowCard !== false;
const mono = Boolean(vars.mono);
const readOnly = Boolean(vars.readOnly);
const disabled = Boolean(vars.disabled);
const maxLength = Math.max(0, Math.floor(Number(vars.maxLength) || 0));
const submitOnCtrlEnter = vars.submitOnCtrlEnter !== false;
const showSendBtn = vars.showSendBtn !== false;
const showCount = vars.showCount !== false;
const showConfig = Boolean(vars.showConfig);
const sendLabel = String(vars.sendLabel || '发送');
const resize = (vars.resize === 'vertical' || vars.resize === 'both') ? vars.resize : 'none';

const out = (vars.output || [])[0];
if (out && last) {
  out.msg = last;
  out.tag = last.slice(0, 14);
}

// 估算换行行数并同步卡片高度，让卡片本身也跟随文字流畅变大/变小
if (autoGrow && autoGrowCard) {
  const cardW = Math.max(220, Number(ctx.entity.width) || 360);
  const availPx = Math.max(120, cardW - 56);
  const avgCharPx = mono ? fontSize * 0.62 : fontSize * 0.92;
  const maxCols = Math.max(8, Math.floor(availPx / Math.max(6, avgCharPx)));
  let visualLines = 0;
  for (const seg of draft.split('\\n')) {
    let w = 0;
    for (const ch of seg) w += ch.charCodeAt(0) > 127 ? 1.05 : 0.6;
    visualLines += Math.max(1, Math.ceil(Math.max(0.1, w) / maxCols));
  }
  const effLines = Math.max(rows, visualLines);
  const linePx = fontSize * 1.625;
  const estTaH = Math.min(maxHeight, Math.max(rows * linePx + 14, effLines * linePx + 14));
  const chromeH = 128 + (showConfig ? 196 : 0);
  const targetH = Math.round(Math.max(170, estTaH + chromeH));
  if (Math.abs((Number(ctx.entity.height) || 0) - targetH) >= 8) {
    vars.height = targetH;
  }
}

const contents = [
  {
    type: 'textarea',
    id: 'area',
    bind: 'draft',
    placeholder: String(vars.placeholder || '输入多行文本（Ctrl+Enter 发送）…'),
    rows,
    maxHeight,
    autoGrow,
    fontSize,
    mono,
    textColor: vars.textColor ? String(vars.textColor) : undefined,
    bgColor: vars.bgColor ? String(vars.bgColor) : undefined,
    borderColor: vars.borderColor ? String(vars.borderColor) : undefined,
    maxLength: maxLength > 0 ? maxLength : undefined,
    readOnly,
    disabled,
    submitOnCtrlEnter,
    resize,
  },
];

const footRow = [];
if (showCount) {
  const limitStr = maxLength > 0 ? (' / ' + maxLength) : '';
  footRow.push({
    type: 'text',
    text: draft.length + limitStr + ' 字 · ' + draft.split('\\n').length + ' 行',
    fontSize: 11,
    color: '#94A3B8',
    mono: true,
  });
}
footRow.push({
  type: 'button',
  id: 'toggleCfg',
  label: showConfig ? '收起属性' : '属性',
  width: 70,
  variant: 'secondary',
});
if (showSendBtn) {
  footRow.push({
    type: 'button',
    id: 'send',
    label: sendLabel,
    width: 68,
    variant: 'primary',
    disabled,
  });
}
contents.push(footRow);

if (showConfig) {
  contents.push([
    { type: 'text', text: '占位符', fontSize: 10.5, color: '#94A3B8', width: 46 },
    { type: 'input', id: 'cfgPlaceholder', bind: 'placeholder', placeholder: 'placeholder' },
  ]);
  contents.push([
    { type: 'text', text: '字号 ' + fontSize, fontSize: 10.5, color: '#94A3B8', width: 52 },
    { type: 'button', id: 'fsDec', label: 'A-', width: 40, variant: 'secondary' },
    { type: 'button', id: 'fsInc', label: 'A+', width: 40, variant: 'secondary' },
    { type: 'button', id: 'toggleMono', label: mono ? '等宽:开' : '等宽:关', variant: mono ? 'primary' : 'secondary' },
  ]);
  contents.push([
    { type: 'button', id: 'rowDec', label: '行数-', variant: 'secondary' },
    { type: 'button', id: 'rowInc', label: '行数+', variant: 'secondary' },
    { type: 'button', id: 'toggleGrow', label: autoGrow ? '框自增:开' : '框自增:关', variant: autoGrow ? 'primary' : 'secondary' },
    { type: 'button', id: 'toggleCardGrow', label: autoGrowCard ? '卡自增:开' : '卡自增:关', variant: autoGrowCard ? 'primary' : 'secondary' },
  ]);
  contents.push([
    { type: 'button', id: 'toggleRO', label: readOnly ? '只读:开' : '只读:关', variant: readOnly ? 'danger' : 'secondary' },
    { type: 'button', id: 'toggleClear', label: vars.clearOnSend ? '发完清空' : '发完保留', variant: 'secondary' },
    { type: 'button', id: 'toggleCtrl', label: submitOnCtrlEnter ? 'Ctrl+↵:开' : 'Ctrl+↵:关', variant: 'secondary' },
  ]);
  contents.push([
    { type: 'input', id: 'cfgTextColor', bind: 'textColor', placeholder: '字色 #hex' },
    { type: 'input', id: 'cfgBgColor', bind: 'bgColor', placeholder: '底色 #hex' },
    { type: 'input', id: 'cfgBorderColor', bind: 'borderColor', placeholder: '框色 #hex' },
  ]);
}

vars.contents = contents;

const submit = (val) => {
  const text = String(val !== undefined ? val : (vars.draft ?? ''));
  if (!text.trim()) return;
  vars.lastValue = text;
  if (vars.clearOnSend) vars.draft = '';
  emit('out-1', text);
  log('已发送 ' + text.length + ' 字');
};
onSubmit('area', submit);
on('send', () => submit());
on('toggleCfg', () => { vars.showConfig = !vars.showConfig; });
on('fsDec', () => { vars.fontSize = Math.max(10, (Number(vars.fontSize) || 13) - 1); });
on('fsInc', () => { vars.fontSize = Math.min(32, (Number(vars.fontSize) || 13) + 1); });
on('toggleMono', () => { vars.mono = !vars.mono; });
on('rowDec', () => { vars.rows = Math.max(1, (Number(vars.rows) || 3) - 1); });
on('rowInc', () => { vars.rows = Math.min(24, (Number(vars.rows) || 3) + 1); });
on('toggleGrow', () => { vars.autoGrow = vars.autoGrow === false; });
on('toggleCardGrow', () => { vars.autoGrowCard = vars.autoGrowCard === false; });
on('toggleRO', () => { vars.readOnly = !vars.readOnly; });
on('toggleClear', () => { vars.clearOnSend = !vars.clearOnSend; });
on('toggleCtrl', () => { vars.submitOnCtrlEnter = vars.submitOnCtrlEnter === false; });`,
    },
  },
  {
    id: 'tpl-rooms-list',
    name: '全部房间列表',
    description: '在画布上实时拉取 GET /api/rooms，列出全部房间并一键跳转',
    group: '其他',
    kind: 'node',
    color: '#0D9488',
    nodePreset: {
      width: 360,
      height: 320,
      title: '全部 Canvas 房间',
      body: '',
      category: 'Rooms',
      color: '#0D9488',
      defaultVars: {
        loaded: false,
        rooms: ['atlas-main', 'architecture', 'native-mvp', 'zero-nginx', 'rooms'],
        activeRooms: 0,
        activeMembers: 0,
        updatedAt: '',
        err: '',
      },
      script: `async function pullRooms() {
  try {
    const res = await fetch('/api/rooms');
    const data = await res.json();
    if (res.ok && data && data.ok !== false) {
      const list = Array.from(new Set(['atlas-main', ...(Array.isArray(data.persisted) ? data.persisted : [])]));
      vars.rooms = list;
      vars.activeRooms = Number((data.active && data.active.rooms) || 0);
      vars.activeMembers = Number((data.active && data.active.members) || 0);
      vars.updatedAt = new Date().toLocaleTimeString();
      vars.err = '';
    } else {
      vars.err = (data && data.error) || ('HTTP ' + res.status);
    }
  } catch (e) {
    vars.err = String(e && e.message ? e.message : e);
  }
  vars.loaded = true;
}

function renderList() {
  const rooms = Array.isArray(vars.rooms) && vars.rooms.length ? vars.rooms : ['atlas-main'];
  const items = [
    [
      { type: 'text', text: '共 ' + rooms.length + ' 房 · 在线 ' + (vars.activeRooms || 0) + ' 房 / ' + (vars.activeMembers || 0) + ' 人' + (vars.updatedAt ? (' · ' + vars.updatedAt) : ''), fontSize: 11.5, color: '#94A3B8', mono: true },
      { type: 'button', id: 'refresh', label: '刷新', width: 58, variant: 'secondary' }
    ]
  ];
  if (vars.err) {
    items.push({ type: 'text', text: '拉取失败：' + vars.err, fontSize: 11, color: '#F87171', mono: true });
  }
  rooms.forEach((r, idx) => {
    const btnId = 'open_' + idx;
    const isDefault = r === 'atlas-main';
    items.push([
      { type: 'text', text: isDefault ? (r + ' (默认)') : r, fontSize: 12, color: '#E2E8F0', mono: true, box: true },
      { type: 'button', id: btnId, label: '打开', width: 60, variant: isDefault ? 'primary' : 'secondary' }
    ]);
    on(btnId, () => {
      if (typeof window !== 'undefined') {
        window.location.href = isDefault ? '/' : ('/room/' + encodeURIComponent(r));
      }
    });
  });
  vars.contents = items;
}

if (!vars.loaded) {
  await pullRooms();
}
renderList();

on('refresh', async () => {
  await pullRooms();
  renderList();
});`,
    },
  },
  {
    id: 'tpl-pdf-reader',
    name: 'PDF 阅读器',
    description: '解包 PDF 为逐页图片，仿 Windows 图片查看器左右翻页与页码直达（fit 控件大小 · 一次性输入）',
    group: '其他',
    kind: 'node',
    color: '#DC2626',
    nodePreset: {
      width: 440,
      height: 455,
      title: 'PDF 阅读器',
      body: '',
      category: 'PDF',
      color: '#DC2626',
      defaultVars: { pdfUrl: '', pdfPage: 1, pdfUseProxy: false },
      script: String.raw`const page = Math.max(1, Math.floor(Number(vars.pdfPage) || 1));
vars.contents = [
  {
    type: 'pdf',
    id: 'pdfView',
    bindUrl: 'pdfUrl',
    bindPage: 'pdfPage',
    bindProxy: 'pdfUseProxy',
    height: 300
  }
];`,
    },
  },
  {
    id: 'tpl-var-morph',
    name: 'vars 控形示例',
    description: '脚本用 vars.type / title / width / height / pos 实时变形与位移',
    group: '其他',
    kind: 'node',
    color: '#0D9488',
    nodePreset: {
      title: 'vars 驱动形态示例',
      body: '',
      width: 380,
      height: 205,
      category: '形态',
      color: '#0D9488',
      defaultVars: { modeIdx: 0, expanded: false, titleDraft: '' },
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

vars.contents = [
  { type: 'text', text: '当前：' + w + '×' + h + ' · 坐标 (' + x + ', ' + y + ')', align: 'center', color: '#0F766E', fontSize: 12, bold: true },
  [
    { type: 'input', id: 'titleInp', bind: 'titleDraft', placeholder: '输入新标题按回车直接改 vars.title…' },
    { type: 'button', id: 'applyTitle', label: '改标题', width: 68, variant: 'primary' }
  ],
  [
    { type: 'button', id: 'cycleMode', label: '切 type/色', variant: 'primary' },
    { type: 'button', id: 'toggleSize', label: expanded ? '还原宽高' : '放大宽高', variant: 'secondary' },
    { type: 'button', id: 'nudgeRight', label: 'pos.x +80', variant: 'success' },
    { type: 'button', id: 'resetAll', label: '重置', variant: 'secondary' }
  ]
];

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
  vars.modeIdx = 0;
  vars.expanded = false;
  vars.titleDraft = '';
  delete vars.type;
  delete vars.title;
  delete vars.color;
  delete vars.width;
  delete vars.height;
  delete vars.pos;
  delete vars.x;
  delete vars.y;
});`,
    },
  },
  // 一、知识地图
  {
    id: 'tpl-knowledge-card',
    name: '知识概念卡',
    description: '记录核心概念、参考要点与复习熟练度计数',
    group: '其他',
    kind: 'node',
    color: '#2563EB',
    nodePreset: {
      width: 280,
      height: 175,
      title: '新知识概念',
      body: '核心定义：\n关键要点：\n关联主题：',
      category: '知识',
      color: '#2563EB',
      defaultVars: { reviewCount: 0, mastery: '学习中' },
      buttons: [
        {
          id: 'btn-review',
          label: '复习 +1',
          variant: 'primary',
          actionType: 'script',
          code: `const n = lib.inc('reviewCount', 1);\nvars.mastery = n >= 3 ? '已掌握' : '巩固中';\nvars.lastReview = lib.now();`,
        },
      ],
    },
  },
  {
    id: 'tpl-milestone',
    name: '任务 / 里程碑卡',
    description: '带完成进度与状态一键切换的计划节点',
    group: '其他',
    kind: 'node',
    color: '#059669',
    nodePreset: {
      width: 280,
      height: 175,
      title: '阶段里程碑',
      body: '- [ ] 目标拆解\n- [ ] 关键交付物\n- [ ] 验收标准',
      category: '任务',
      color: '#059669',
      defaultVars: { progress: 0, state: '待开始' },
      buttons: [
        {
          id: 'btn-step',
          label: '进度 +25%',
          variant: 'success',
          actionType: 'script',
          code: `const p = Math.min(100, lib.inc('progress', 25));\nvars.progress = p;\nvars.state = p >= 100 ? '已完成' : '进行中';`,
        },
        {
          id: 'btn-reset-p',
          label: '清零',
          variant: 'secondary',
          actionType: 'script',
          code: `vars.progress = 0;\nvars.state = '待开始';`,
        },
      ],
    },
  },
  {
    id: 'tpl-decision',
    name: '对比决策卡',
    description: '用于方案取舍、利弊记录与团队投票计数',
    group: '其他',
    kind: 'node',
    color: '#7C3AED',
    nodePreset: {
      width: 290,
      height: 180,
      title: '方案对比与结论',
      body: '优点：\n缺点 / 风险：\n当前结论：',
      category: '决策',
      color: '#7C3AED',
      defaultVars: { agree: 0, reject: 0 },
      buttons: [
        {
          id: 'btn-agree',
          label: '赞成 +1',
          variant: 'success',
          actionType: 'script',
          code: `lib.inc('agree', 1);`,
        },
        {
          id: 'btn-reject',
          label: '反对 +1',
          variant: 'danger',
          actionType: 'script',
          code: `lib.inc('reject', 1);`,
        },
      ],
    },
  },

  // 二、策划与世界观
  {
    id: 'tpl-world-zone',
    name: '世界观 / 区域设定',
    description: '大地图策划区域、势力分布与审阅状态',
    group: '其他',
    kind: 'node',
    color: '#0F766E',
    nodePreset: {
      width: 290,
      height: 185,
      title: '未命名区域设定',
      body: '地貌与氛围：\n主导势力：\n核心冲突 / 探索奖励：',
      category: '世界观',
      color: '#0F766E',
      defaultVars: { dangerLv: 1, review: '草稿' },
      buttons: [
        {
          id: 'btn-lv',
          label: '危险等级 +1',
          variant: 'secondary',
          actionType: 'script',
          code: `lib.inc('dangerLv', 1);`,
        },
        {
          id: 'btn-pass',
          label: '标记终稿',
          variant: 'success',
          actionType: 'script',
          code: `vars.review = '终稿';\nvars.approvedAt = lib.now();`,
        },
      ],
    },
  },
  {
    id: 'tpl-quest-node',
    name: '剧情 / 关卡节点',
    description: '串联主线支线、触发条件与通关奖励',
    group: '其他',
    kind: 'node',
    color: '#D97706',
    nodePreset: {
      width: 280,
      height: 180,
      title: '第 X 章 · 关卡事件',
      body: '触发条件：\n核心玩法 / 剧情转折：\n分支走向：',
      category: '剧情',
      color: '#D97706',
      defaultVars: { exp: 500, tested: false },
      buttons: [
        {
          id: 'btn-test',
          label: '标记已白盒测试',
          variant: 'primary',
          actionType: 'script',
          code: `vars.tested = true;\nvars.testedAt = lib.now();`,
        },
      ],
    },
  },
  {
    id: 'tpl-character',
    name: '角色 / NPC 档案',
    description: '含基础属性变量与一键模拟升级计算',
    group: '其他',
    kind: 'node',
    color: '#BE123C',
    nodePreset: {
      width: 280,
      height: 185,
      title: '角色名 · 阵营',
      body: '性格标签：\n核心动机：\n与其他角色关系：',
      category: '角色',
      color: '#BE123C',
      defaultVars: { lv: 1, hp: 100, atk: 18 },
      buttons: [
        {
          id: 'btn-levelup',
          label: '模拟升级 +1',
          variant: 'primary',
          actionType: 'script',
          code: `const lv = lib.inc('lv', 1);\nvars.hp = 100 + (lv - 1) * 25;\nvars.atk = 18 + (lv - 1) * 5;`,
        },
      ],
    },
  },

  // 三、工程与运维
  {
    id: 'tpl-api-service',
    name: '微服务 / API 节点',
    description: '带服务端代理探活按钮与响应状态记录',
    group: '其他',
    kind: 'node',
    color: '#1D4ED8',
    nodePreset: {
      width: 300,
      height: 185,
      title: 'API 服务节点',
      body: '职责说明：\n上游依赖 / 下游调用：\nSLA 目标：99.9%',
      category: 'SERVICE',
      color: '#1D4ED8',
      defaultVars: { env: 'prod', healthy: true },
      buttons: [
        {
          id: 'btn-ping',
          label: '代理探活 GET',
          variant: 'primary',
          actionType: 'proxy_http',
          proxyUrl: 'https://httpbin.org/get?service=ping',
          proxyMethod: 'GET',
        },
      ],
    },
  },
  {
    id: 'tpl-metric-card',
    name: '监控指标卡',
    description: '模拟负载采样、延迟告警阈值演示',
    group: '其他',
    kind: 'node',
    color: '#B45309',
    nodePreset: {
      width: 270,
      height: 170,
      title: '集群负载监控',
      body: '关注指标：P99 延迟、错误率与 CPU 负载',
      category: 'OPS',
      color: '#B45309',
      defaultVars: { cpu: 0.35, alert: '正常' },
      buttons: [
        {
          id: 'btn-sample',
          label: '负载 +0.15',
          variant: 'danger',
          actionType: 'script',
          code: `const c = Math.min(1, lib.inc('cpu', 0.15));\nvars.cpu = c;\nvars.alert = c >= 0.8 ? '告警' : '正常';`,
        },
      ],
    },
  },
  {
    id: 'tpl-gateway',
    name: '条件分支 / 路由网关',
    description: '用于架构蓝图中的流量或逻辑分流说明',
    group: '其他',
    kind: 'node',
    color: '#0369A1',
    nodePreset: {
      width: 260,
      height: 165,
      title: '路由网关节点',
      body: '路由规则：按区域 / 灰度比例分发',
      category: 'GATEWAY',
      color: '#0369A1',
      defaultVars: { canaryRatio: 10 },
      buttons: [
        {
          id: 'btn-canary',
          label: '灰度 +10%',
          variant: 'secondary',
          actionType: 'script',
          code: `vars.canaryRatio = ((Number(vars.canaryRatio) || 0) + 10) % 110;`,
        },
      ],
    },
  },

  {
    id: 'tpl-script-spawner',
    name: '统一组件声明示例',
    description: '在右侧「统一组件声明」中直接配置文字、输入框与按钮',
    group: '其他',
    kind: 'node',
    color: '#2563EB',
    nodePreset: {
      width: 380,
      height: 210,
      title: '组件声明示例',
      body: '',
      category: '组件',
      color: '#2563EB',
      defaultVars: {
        draft: '',
        contents: [
          { type: 'text', text: '在右侧「统一组件声明」中增删文字、按钮和输入框', align: 'center', color: '#1E40AF', fontSize: 12, bold: true },
          { type: 'input', id: 'declInput', bind: 'draft', placeholder: '输入内容...' },
          { type: 'text', text: '组件直接声明，无需额外配置', fontSize: 11, color: '#475569' }
        ]
      }
    },
  },
  {
    id: 'tpl-usage-cheatsheet',
    name: '全能控件用法示例卡 (e.g.)',
    description: '一卡切换速查所有 14 种 vars.contents 声明块、沙箱事件 API、跨控件通信与 Agent/MCP 用法',
    group: '其他',
    kind: 'node',
    color: '#1D4ED8',
    nodePreset: {
      width: 470,
      height: 520,
      title: 'e.g. 全能控件用法百科',
      body: '',
      category: 'e.g.',
      color: '#1D4ED8',
      defaultVars: { ...USAGE_CHEATSHEET_DEFAULT_VARS },
      script: USAGE_CHEATSHEET_SCRIPT,
    },
  },
  {
    id: 'tpl-reactive-onchange',
    name: '响应式与校验示例 (onChange / onValidateConnect)',
    description: '演示 textarea 多行输入、onChange 多键派生、broadcast 沿连线广播与 onValidateConnect 连线拦截',
    group: '其他',
    kind: 'node',
    color: '#4338CA',
    nodePreset: {
      width: 410,
      height: 285,
      title: '响应式与连线校验示例',
      body: '',
      category: '脚本API',
      color: '#4338CA',
      inputPorts: [{ id: 'in-1', label: '校验入口' }],
      outputPorts: [{ id: 'out-1', label: '派生出口' }],
      defaultVars: { ...REACTIVE_ONCHANGE_DEFAULT_VARS },
      script: REACTIVE_ONCHANGE_SCRIPT,
    },
  },

  // 四、注释与基础
  {
    id: 'tpl-blank-widget',
    name: '空白自由控件',
    description: '无预设按钮的干净节点，随时点击编辑扩展',
    group: '其他',
    kind: 'node',
    color: '#334155',
    nodePreset: {
      width: 260,
      height: 150,
      title: '新控件',
      body: '点击卡片在右侧面板编辑正文内容…',
      category: '通用',
      color: '#334155',
      defaultVars: {},
      buttons: [],
    },
  },
  {
    id: 'tpl-ann-textbox',
    name: '背景文本框（色块）',
    description: '支持设文字颜色与色块底色，也能被控件脚本动态变色',
    group: '其他',
    kind: 'annotation',
    color: '#B45309',
    annotationPreset: {
      kind: 'text',
      width: 360,
      height: 110,
      text: '色块文本框\n支持多行自动换行不拉伸，开启注释编辑可随时调色',
      fontSize: 16,
      color: '#78350F',
      bgColor: '#FEF3C7',
      bgOpacity: 0.9,
      weight: 'bold',
      nonInteractive: true,
    },
  },
  {
    id: 'tpl-ann-circle-text',
    name: '圆形背景文字',
    description: '居中圆形底色文字标记，可在注释编辑栏随时切换圆形/矩形',
    group: '其他',
    kind: 'annotation',
    color: '#2563EB',
    annotationPreset: {
      kind: 'text',
      shape: 'circle',
      width: 180,
      height: 180,
      text: '圆形标记\n双击改字',
      fontSize: 18,
      color: '#1E3A8A',
      bgColor: '#DBEAFE',
      bgOpacity: 0.92,
      weight: 'bold',
      nonInteractive: true,
    },
  },
  {
    id: 'tpl-ann-header',
    name: '区域大标题（透明穿透）',
    description: '30px 粗体地图分区标牌，缩远全景依然清晰',
    group: '其他',
    kind: 'annotation',
    color: '#0F766E',
    annotationPreset: {
      kind: 'text',
      width: 480,
      height: 68,
      text: '新区域大标题 · 拖动定位',
      fontSize: 28,
      color: '#0F766E',
      bgColor: 'transparent',
      bgOpacity: 0,
      weight: 'bold',
      nonInteractive: true,
    },
  },
  {
    id: 'tpl-image-node',
    name: '图片节点',
    description: '纯外链图片节点，支持等比/裁切切换、Portal 大图灯箱预览与视口裁剪',
    group: '其他',
    kind: 'node',
    color: '#4F46E5',
    nodePreset: {
      title: '图片画板',
      body: '',
      width: 360,
      height: 270,
      category: '图片',
      color: '#4F46E5',
      defaultVars: {
        imageUrl: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 360 220'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0%25' stop-color='%23EEF2FF'/%3E%3Cstop offset='100%25' stop-color='%23E0E7FF'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='360' height='220' fill='url(%23g)'/%3E%3Ccircle cx='118' cy='86' r='30' fill='%234F46E5' fill-opacity='0.22'/%3E%3Cpath d='M52 174 L142 104 L212 152 L262 118 L314 174 Z' fill='%234F46E5' fill-opacity='0.3'/%3E%3Ctext x='180' y='198' text-anchor='middle' font-family='sans-serif' font-size='13' fill='%23312E81'%3E悬停右上角可更换图片 · 支持本地上传与大图预览%3C/text%3E%3C/svg%3E",
        imageFit: 'contain',
        imageCaption: '示例图片（悬停右上角可换图或全屏预览）',
      },
      script: String.raw`vars.contents = [
  { type: 'image', id: 'imgMain', bindUrl: 'imageUrl', bindFit: 'imageFit', bindCaption: 'imageCaption' }
];`,
      inputPorts: [{ id: 'in-1', label: '输入' }],
      outputPorts: [{ id: 'out-1', label: '输出' }],
    },
  },
  {
    id: 'tpl-video-node',
    name: '视频节点',
    description: '纯外链 MP4/WebM 视频节点，带倍速/循环/静音与移出视口自动暂停',
    group: '其他',
    kind: 'node',
    color: '#E11D48',
    nodePreset: {
      title: '视频播放器',
      body: '',
      width: 420,
      height: 300,
      category: '视频',
      color: '#E11D48',
      defaultVars: {
        videoUrl: '',
        videoLoop: false,
        videoMuted: false,
      },
      script: String.raw`vars.contents = [
  { type: 'video', id: 'vidMain', bindUrl: 'videoUrl', bindLoop: 'videoLoop', bindMuted: 'videoMuted' }
];`,
      inputPorts: [{ id: 'in-1', label: '输入' }],
      outputPorts: [{ id: 'out-1', label: '输出' }],
    },
  },
  {
    id: 'tpl-slider-node',
    name: '拖动条控件',
    description: '实时拖动调节数值并触发脚本 onChange，可连线驱动下游节点参数',
    group: '其他',
    kind: 'node',
    color: '#2563EB',
    nodePreset: {
      title: '参数拖动条',
      body: '',
      width: 320,
      height: 200,
      category: '滑块',
      color: '#2563EB',
      defaultVars: {
        value: 50,
        scale: 1.0,
      },
      script: String.raw`const v = Number(vars.value ?? 50);
const s = Number(vars.scale ?? 1.0);
const result = Math.round(v * s * 10) / 10;

vars.contents = [
  { type: 'slider', id: 'sVal', bind: 'value', label: '主参数', min: 0, max: 100, step: 1, unit: '%', accentColor: '#2563EB' },
  { type: 'slider', id: 'sScale', bind: 'scale', label: '倍率系数', min: 0.5, max: 3, step: 0.1, unit: '×', accentColor: '#0D9488' },
  { type: 'text', text: '综合输出：' + result, align: 'center', color: '#1E293B', fontSize: 12, bold: true }
];

onChange(['value', 'scale'], () => {
  const nextVal = Number(vars.value ?? 50);
  const nextScale = Number(vars.scale ?? 1.0);
  vars.output = Math.round(nextVal * nextScale * 10) / 10;
});`,
      inputPorts: [],
      outputPorts: [{ id: 'out-1', label: '数值输出' }],
    },
  },
  {
    id: 'tpl-pad2d-node',
    name: '2D Pad 拖动板',
    description: '二维触控板：拖动时实时输出 X/Y 到下游，press / release 时触发事件并写入 out 边通道',
    group: '其他',
    kind: 'node',
    color: '#D97706',
    nodePreset: {
      title: '2D Pad 控制器',
      body: '',
      width: 316,
      height: 332,
      category: '2D Pad',
      color: '#D97706',
      outputPorts: [{ id: 'out-1', label: 'xy' }],
      defaultVars: {
        padX: 0,
        padY: 0,
        padEvent: 'idle',
        padPressed: false,
      },
      script: String.raw`const x = Number(vars.padX ?? 0);
const y = Number(vars.padY ?? 0);
const pressed = Boolean(vars.padPressed);
const ev = String(vars.padEvent || (pressed ? 'move' : 'idle'));
const out = (vars.output || [])[0];

const writeEdge = (eventName, isPress) => {
  const payload = { event: eventName, x, y, pressed: isPress };
  vars['out-1'] = x + ',' + y;
  vars.xy = x + ',' + y;
  if (out) {
    out.msg = payload;
    out.flag = isPress;
    out.tag = eventName + ': ' + x + ',' + y;
    out.color = eventName === 'press' ? '#F59E0B' : (eventName === 'release' ? '#0EA5E9' : '#D97706');
  }
};

writeEdge(ev, pressed);

on('xyPad:press', () => {
  vars.padEvent = 'press';
  vars.padPressed = true;
  writeEdge('press', true);
  log('2D Pad press:', x, y);
});

on('xyPad:release', () => {
  vars.padEvent = 'release';
  vars.padPressed = false;
  writeEdge('release', false);
  log('2D Pad release:', x, y);
});

vars.contents = [
  {
    type: 'pad2d',
    id: 'xyPad',
    label: '二维坐标触控板 (' + ev + ')',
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
    accent: '#D97706',
    showReadout: true,
    showAxisInputs: true,
    showResetButton: true,
  },
  {
    type: 'text',
    text: 'X=' + x + ' · Y=' + y + ' · 状态=' + ev,
    fontSize: 11,
    mono: true,
  },
];`,
    },
  },
  {
    id: 'tpl-image-button-node',
    name: '图片按钮 (4态)',
    description: '用图片替代按钮，支持 on / off / hover / click 四种状态贴图与悬停快捷换图',
    group: '其他',
    kind: 'node',
    color: '#059669',
    nodePreset: {
      title: '四态图片按钮',
      body: '',
      width: 300,
      height: 215,
      category: '图钮',
      color: '#059669',
      defaultVars: {
        powerOn: false,
        clicks: 0,
        btnOffImage: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 88'%3E%3Crect x='4' y='6' width='232' height='76' rx='18' fill='%23334155' stroke='%2364748B' stroke-width='3'/%3E%3Ccircle cx='46' cy='44' r='12' fill='%2394A3B8'/%3E%3Ctext x='136' y='50' text-anchor='middle' font-family='sans-serif' font-size='18' font-weight='700' fill='%23E2E8F0'%3EOFF · 待机%3C/text%3E%3C/svg%3E",
        btnOnImage: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 88'%3E%3Crect x='4' y='6' width='232' height='76' rx='18' fill='%23059669' stroke='%2334D399' stroke-width='3'/%3E%3Ccircle cx='46' cy='44' r='12' fill='%23A7F3D0'/%3E%3Ctext x='136' y='50' text-anchor='middle' font-family='sans-serif' font-size='18' font-weight='700' fill='%23FFFFFF'%3EON · 已开启%3C/text%3E%3C/svg%3E",
        btnHoverImage: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 88'%3E%3Crect x='4' y='6' width='232' height='76' rx='18' fill='%234F46E5' stroke='%23A5B4FC' stroke-width='3'/%3E%3Ccircle cx='46' cy='44' r='12' fill='%23E0E7FF'/%3E%3Ctext x='136' y='50' text-anchor='middle' font-family='sans-serif' font-size='18' font-weight='700' fill='%23FFFFFF'%3EHOVER · 悬停%3C/text%3E%3C/svg%3E",
        btnClickImage: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 240 88'%3E%3Crect x='6' y='10' width='228' height='70' rx='16' fill='%23D97706' stroke='%23FDE68A' stroke-width='3'/%3E%3Ccircle cx='46' cy='45' r='12' fill='%23FEF3C7'/%3E%3Ctext x='136' y='51' text-anchor='middle' font-family='sans-serif' font-size='18' font-weight='700' fill='%23FFFFFF'%3ECLICK · 按下%3C/text%3E%3C/svg%3E",
      },
      script: String.raw`const isOn = Boolean(vars.powerOn);
const clicks = Number(vars.clicks ?? 0);

vars.contents = [
  {
    type: 'image_button',
    id: 'imgToggleBtn',
    bind: 'powerOn',
    label: isOn ? '已开启' : '未开启',
    toggle: true,
    bindOffImage: 'btnOffImage',
    bindOnImage: 'btnOnImage',
    bindHoverImage: 'btnHoverImage',
    bindClickImage: 'btnClickImage',
    height: 92,
    showStateBadge: true
  },
  {
    type: 'text',
    text: '状态：' + (isOn ? 'ON' : 'OFF') + ' · 累计点击 ' + clicks + ' 次',
    align: 'center',
    color: isOn ? '#047857' : '#475569',
    fontSize: 12,
    bold: true
  }
];

on('imgToggleBtn', () => {
  vars.clicks = Number(vars.clicks ?? 0) + 1;
});`,
      inputPorts: [{ id: 'in-1', label: '输入' }],
      outputPorts: [{ id: 'out-1', label: '状态输出' }],
    },
  },
  {
    id: 'tpl-ann-image',
    name: '背景插图（等比不拉伸）',
    description: '所见即所得插图组件，支持换本地图与设背景色块',
    group: '其他',
    kind: 'annotation',
    color: '#2563EB',
    annotationPreset: {
      kind: 'image',
      width: 320,
      height: 200,
      text: '示例背景插图',
      fontSize: 14,
      color: '#1E293B',
      bgColor: '#FFFFFF',
      bgOpacity: 0.9,
      imageUrl: "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 320 200'%3E%3Crect width='320' height='200' rx='14' fill='%23EFF6FF'/%3E%3Ccircle cx='90' cy='78' r='28' fill='%232563EB' fill-opacity='0.2' stroke='%232563EB' stroke-width='3'/%3E%3Crect x='170' y='52' width='104' height='52' rx='8' fill='%230F766E' fill-opacity='0.18' stroke='%230F766E' stroke-width='3'/%3E%3Cpath d='M118 78 L168 78' stroke='%23475569' stroke-width='3' stroke-dasharray='6 4'/%3E%3Ctext x='160' y='156' text-anchor='middle' font-family='sans-serif' font-size='16' font-weight='700' fill='%231E293B'%3E示例背景插图（等比缩放不拉伸）%3C/text%3E%3C/svg%3E",
      weight: 'normal',
      nonInteractive: true,
    },
  },
  {
    id: 'tpl-timer-trigger',
    name: '定时触发器（out 输出当前时间）',
    description: '纯触发器卡片：点击或按周期向 out 端口写入当前时间与计数，驱动下游按钮自动运行 onchange 级联',
    group: '其他',
    kind: 'node',
    color: '#0284C7',
    nodePreset: {
      title: '定时触发器',
      category: 'TIMER',
      color: '#0284C7',
      width: 280,
      height: 190,
      body: '',
      defaultVars: {
        tick: 0,
        now: '-',
        contents: [
          { type: 'text', name: 'status_text', text: '通过连线接到下游卡片的输入端口，下游按钮开启「自动运行 onchange」即可级联触发。', fontSize: 11 },
          {
            type: 'button',
            id: 'btn-tick-now',
            name: 'trigger_btn',
            label: '触发一次（写入当前时间）',
            variant: 'primary',
            code: 'vars.tick = Number(vars.tick ?? 0) + 1; vars.now = new Date().toISOString();',
          },
        ],
      },
      buttons: [],
      inputPorts: [],
      outputPorts: [{ id: 'out-1', label: '触发输出' }],
    },
  },
  ...PI_FRONTEND_WORKFLOW_TEMPLATES,
];
