/**
 * @file cheatsheetScript.ts
 * @description 内置使用速查卡与响应式 onChange 演示脚本。
 */

export const USAGE_CHEATSHEET_SCRIPT = String.raw`const tab = String(vars.tab || 'blocks');
const count = Number(vars.demoCount || 0);
const sliderVal = Number(vars.demoSlider ?? 60);
const tabs = [
  { id: 'blocks', label: 'UI 块' },
  { id: 'script', label: '脚本 API' },
  { id: 'graph', label: '联动/边' },
  { id: 'agent', label: '正文/MCP' }
];

const sections = {
  blocks: [
    {
      title: '1) 文本 / 按钮 / 输入框 / 横向行 [...]',
      code: [
        "{ type: 'text', text: '标题', bold: true, color: '#3B82F6' }",
        "[",
        "  { type: 'input', id: 'inp', bind: 'draft', placeholder: '回车提交' },",
        "  { type: 'button', id: 'go', label: '确定', variant: 'primary' }",
        "]",
        "{ type: 'textarea', id: 'memo', bind: 'memoText' }"
      ].join('\n')
    },
    {
      title: '2) 滑块 / 2D面板 / 四态图片按钮',
      code: [
        "{ type: 'slider', id: 's1', bind: 'val', min: 0, max: 100, step: 5, unit: '%' }",
        "{ type: 'pad2d', id: 'p1', bindX: 'px', bindY: 'py', minX: -10, maxX: 10 }",
        "{ type: 'image_button', id: 'ib', bind: 'on', toggle: true, offImage: '...', onImage: '...' }"
      ].join('\n')
    },
    {
      title: '3) 媒体块：图片 / 视频 / PDF',
      code: [
        "{ type: 'image', id: 'im', bindUrl: 'imgUrl', fit: 'contain' }",
        "{ type: 'video', id: 'vd', bindUrl: 'vidUrl', loop: true, muted: true }",
        "{ type: 'pdf', id: 'pf', bindUrl: 'pdfUrl', bindPage: 'pdfPage', height: 300 }"
      ].join('\n')
    },
    {
      title: '4) 工程服务块：Fetch / 轮询 / Git / Pi Agent',
      code: [
        "{ type: 'pi_agent', id: 'pi', bindBaseUrl: 'piBaseUrl' }"
      ].join('\n')
    }
  ],
  script: [
    {
      title: '1) 上下文 & 实时改卡外观（保留 vars 字段）',
      code: [
        "const { id, title, x, y, width, height } = ctx.entity;",
        "vars.title = '新标题';  vars.type = 'TAG';  vars.color = '#DC2626';",
        "vars.width = 460;      vars.height = 320;  vars.pos = { x: 100, y: 200 };"
      ].join('\n')
    },
    {
      title: '2) 内置工具 & 按钮 / 回车事件',
      code: [
        "const n = lib.inc('demoCount', 1);",
        "log('更新时间:', lib.now(), 'count=', n);",
        "on('btnId', async () => { vars.demoStatus = 'clicked'; });",
        "onSubmit('inpId', (val) => { vars.draft = ''; log('提交:', val); });"
      ].join('\n')
    },
    {
      title: '3) 响应式监听 & 自定义连线校验',
      code: [
        "onChange(['valA', 'valB'], () => {",
        "  vars.sum = (Number(vars.valA) || 0) + (Number(vars.valB) || 0);",
        "});",
        "onValidateConnect((info) => (",
        "  info.source === info.target ? { ok: false, reason: '禁止自环' } : { ok: true }",
        "));"
      ].join('\n')
    }
  ],
  graph: [
    {
      title: '1) 读取周围控件 & 端口连线',
      code: [
        "const peer = widgets.get('target-id');",
        "const ins  = widgets.inputs('in-1');   // 上游列表",
        "const outs = widgets.outputs('out-1'); // 下游列表",
        "widgets.checkDag(fromId, toId);        // 判环检测"
      ].join('\n')
    },
    {
      title: '2) 动态创建子卡 & 跨控件发消息',
      code: [
        "await widgets.create({ title: '子卡', dx: 480, dy: 0, connect: '连线标签', vars: {} });",
        "await emit('target-id', 'evt', { x: 1 });",
        "await emitDownstream('ping', { text: 'hi' }, 'out-1');",
        "await broadcast('sync', { at: lib.now() });"
      ].join('\n')
    },
    {
      title: '3) 边通道状态流 (vars.output / vars.input) & 背景注释',
      code: [
        "const out = (vars.output || [])[0];",
        "if (out) { out.msg = { ok: true }; out.flag = true; out.dashed = true; out.color = '#F59E0B'; out.tag = '待签收'; }",
        "const ack = (vars.input || []).find((e) => e.flag);",
        "if (ack) { ack.flag = false; ack.dashed = false; ack.color = ''; }",
        "canvas.setAnnotationBg('ann-zone-0', '#DBEAFE', 0.9);"
      ].join('\n')
    }
  ],
  agent: [
    {
      title: '1) 纯内容 Markdown 卡（blocks 声明待办清单）',
      code: [
        "blocks: [{ type: 'text', text: '- [ ] 未完成任务（画布可直接点击勾选并实时同步）\\n- [x] 已完成任务' }]"
      ].join('\n')
    },
    {
      title: '2) blocks 按钮：统一脚本 on(id) / fnPath',
      code: [
        "blocks: [{ type: 'button', id: 'b1', label: '+1', variant: 'primary' }, { type: 'button', id: 'b2', label: 'GET', fnPath: '/fn/...' }]",
        "// 统一脚本只处理事件，不写 vars.contents",
        "on('b1', async () => { lib.inc('c', 1); });"
      ].join('\n')
    },
    {
      title: '3) 外部 Agent REST API & 内置 stdio MCP',
      code: [
        "GET  /api/agent/schema",
        "GET  /api/agent/state?room=default   (Header: X-Agent-Api-Key)",
        "POST /api/ops  { dryRun, expectedRevision, ops: [create_from_template | patch_vars | connect_edge] }",
        "MCP: server/mcpServer.ts -> list_templates / get_state / apply_ops"
      ].join('\n')
    }
  ]
};

const activeSections = sections[tab] || sections.blocks;

for (let i = 1; i <= 4; i++) {
  const sec = activeSections[i - 1];
  vars['docTitle' + i] = { text: sec ? sec.title : '' };
  vars['docCode' + i] = { text: sec ? sec.code : '' };
}
vars.tabBlocksBtn = { variant: tab === 'blocks' ? 'primary' : 'secondary' };
vars.tabScriptBtn = { variant: tab === 'script' ? 'primary' : 'secondary' };
vars.tabGraphBtn = { variant: tab === 'graph' ? 'primary' : 'secondary' };
vars.tabAgentBtn = { variant: tab === 'agent' ? 'primary' : 'secondary' };
vars.egIncBtn = { label: '测试 +1 (' + count + ')' };
vars.demoStatusText = { text: vars.demoStatus || '就绪 · 滑动/输入/点按钮都会在右侧「脚本日志」打印 trace' };

for (const t of tabs) {
  on('tab_' + t.id, () => {
    vars.tab = t.id;
    vars.demoStatus = '已切换速查页签：' + t.label;
  });
}
on('egInc', () => {
  const next = lib.inc('demoCount', 1);
  vars.demoStatus = 'on("egInc") 触发 -> demoCount=' + next + ' @ ' + lib.now();
  log('egInc triggered', { count: next });
});
onSubmit('egInput', (val) => {
  const txt = String(val || '').trim();
  if (!txt) return;
  vars.demoDraft = '';
  vars.demoStatus = 'onSubmit("egInput") 收到：' + txt + ' @ ' + lib.now();
  log('egInput submit:', txt);
});
onChange('demoSlider', (nextVal) => {
  vars.demoStatus = 'onChange("demoSlider") -> ' + nextVal + '%';
});`;

export const USAGE_CHEATSHEET_DEFAULT_VARS: Record<string, unknown> = {
  tab: 'blocks',
  demoCount: 0,
  demoDraft: '',
  demoSlider: 60,
  demoStatus: '',
  docTitle1: {},
  docCode1: {},
  docTitle2: {},
  docCode2: {},
  docTitle3: {},
  docCode3: {},
  docTitle4: {},
  docCode4: {},
  tabBlocksBtn: {},
  tabScriptBtn: {},
  tabGraphBtn: {},
  tabAgentBtn: {},
  egIncBtn: {},
  demoStatusText: {},
  contents: [
    {
      type: 'text',
      id: 'cheat-intro',
      text: '点页签切换速查 · 点右上角 ⚙ 可看本卡完整脚本 · 代码框可直接划选复制',
      align: 'center',
      color: '#3B82F6',
      fontSize: 11,
      bold: true,
    },
    [
      { type: 'button', id: 'tab_blocks', name: 'tabBlocksBtn', label: 'UI 块', variant: 'primary' },
      { type: 'button', id: 'tab_script', name: 'tabScriptBtn', label: '脚本 API', variant: 'secondary' },
      { type: 'button', id: 'tab_graph', name: 'tabGraphBtn', label: '联动/边', variant: 'secondary' },
      { type: 'button', id: 'tab_agent', name: 'tabAgentBtn', label: '正文/MCP', variant: 'secondary' },
    ],
    { type: 'text', id: 'cheat-title-1', name: 'docTitle1', text: '1) 组件声明 / 按钮 / 输入框 / 横向行 [...]', fontSize: 11.5, bold: true, color: '#3B82F6' },
    { type: 'text', id: 'cheat-code-1', name: 'docCode1', text: "{ type: 'text', text: '内容', bold: true, color: '#3B82F6' }", box: true, mono: true, fontSize: 10.5 },
    { type: 'text', id: 'cheat-title-2', name: 'docTitle2', text: '2) 滑块 / 2D面板 / 四态图片按钮', fontSize: 11.5, bold: true, color: '#3B82F6' },
    { type: 'text', id: 'cheat-code-2', name: 'docCode2', text: "{ type: 'slider', id: 's1', bind: 'val', min: 0, max: 100, step: 5, unit: '%' }", box: true, mono: true, fontSize: 10.5 },
    { type: 'text', id: 'cheat-title-3', name: 'docTitle3', text: '', fontSize: 11.5, bold: true, color: '#3B82F6' },
    { type: 'text', id: 'cheat-code-3', name: 'docCode3', text: '', box: true, mono: true, fontSize: 10.5 },
    { type: 'text', id: 'cheat-title-4', name: 'docTitle4', text: '', fontSize: 11.5, bold: true, color: '#3B82F6' },
    { type: 'text', id: 'cheat-code-4', name: 'docCode4', text: '', box: true, mono: true, fontSize: 10.5 },
    [
      { type: 'input', id: 'egInput', bind: 'demoDraft', placeholder: '试一下 onSubmit：输入后按回车…' },
      { type: 'button', id: 'egInc', name: 'egIncBtn', label: '测试 +1 (0)', width: 108, variant: 'success' },
    ],
    { type: 'slider', id: 'egSlider', bind: 'demoSlider', label: 'onChange 滑动试跑', min: 0, max: 100, step: 5, unit: '%' },
    { type: 'text', id: 'cheat-status', name: 'demoStatusText', text: '就绪 · 滑动/输入/点按钮都会在右侧「脚本日志」打印 trace', fontSize: 10.5 },
  ],
};

export const REACTIVE_ONCHANGE_SCRIPT = String.raw`const valA = Number(vars.valA ?? 12);
const valB = Number(vars.valB ?? 8);
const sum = Number(vars.sum ?? (valA + valB));
const wireCheck = vars.allowConnect !== false;

vars.reactiveResult = { text: '自动派生结果：A + B = ' + sum + ' · ' + (wireCheck ? '连线放行中' : '拒绝新入线') };
vars.toggleWireBtn = { label: wireCheck ? '切为拒接连线' : '恢复允许连线' };
vars.reactiveStatus = { text: vars.statusLine || '拖动 A/B 实时触发 onChange 派生求和；点右侧按钮测连线校验与沿连线广播' };

onChange(['valA', 'valB'], () => {
  const nextSum = (Number(vars.valA) || 0) + (Number(vars.valB) || 0);
  vars.sum = nextSum;
  vars.statusLine = 'onChange(["valA","valB"]) 自动算出 sum=' + nextSum;
});

on('toggleWire', () => {
  vars.allowConnect = !Boolean(vars.allowConnect !== false);
  vars.statusLine = vars.allowConnect ? 'onValidateConnect 已切换为放行' : 'onValidateConnect 将拦截新连线';
});

on('bcMemo', async () => {
  const text = String(vars.memo || ('A+B=' + sum)).trim();
  await broadcast('ping', { text });
  vars.statusLine = 'broadcast("ping") 已广播：' + text;
  log('broadcast:', text);
});

onValidateConnect((info) => {
  if (vars.allowConnect === false) {
    return { ok: false, reason: '该控件已通过 onValidateConnect 开关拦截连线' };
  }
  const dag = widgets.checkDag(info.source, info.target);
  if (!dag.ok) {
    return { ok: false, reason: '检测到有向环：' + dag.cyclePath.join(' → ') };
  }
  return { ok: true };
});`;

export const REACTIVE_ONCHANGE_DEFAULT_VARS: Record<string, unknown> = {
  valA: 12,
  valB: 8,
  sum: 20,
  memo: '多行 textarea 示例内容',
  allowConnect: true,
  statusLine: '',
  reactiveResult: {},
  toggleWireBtn: {},
  reactiveStatus: {},
  contents: [
    { type: 'text', id: 'reactive-intro', text: 'e.g. textarea + onChange(["valA","valB"]) + onValidateConnect + broadcast', align: 'center', color: '#6366F1', fontSize: 11.5, bold: true },
    { type: 'slider', id: 'sA', bind: 'valA', label: '变量 A', min: 0, max: 50, step: 1 },
    { type: 'slider', id: 'sB', bind: 'valB', label: '变量 B', min: 0, max: 50, step: 1 },
    { type: 'text', id: 'reactive-result', name: 'reactiveResult', text: '自动派生结果：A + B = 20 · 连线放行中', fontSize: 11.5, color: '#10B981', bold: true },
    { type: 'textarea', id: 'noteArea', bind: 'memo', placeholder: 'textarea 多行输入绑定 vars.memo…' },
    [
      { type: 'button', id: 'toggleWire', name: 'toggleWireBtn', label: '切为拒接连线', variant: 'secondary' },
      { type: 'button', id: 'bcMemo', label: 'broadcast 广播', variant: 'primary' },
    ],
    { type: 'text', id: 'reactive-status', name: 'reactiveStatus', text: '拖动 A/B 实时触发 onChange 派生求和；点右侧按钮测连线校验与沿连线广播', fontSize: 10.5 },
  ],
};
