/**
 * @file src/core/piWorkflowTemplates.ts
 * @description 前端声明式 Agent 编排卡片模板：
 *   1. Pi 会话触发器卡
 *   2. 画布待办外置记忆卡（tpl-watch-canvas-tasks）：作为 Agent 外置 mem，in 接 Agent 输出，out 连回 Agent 输入
 * 注：原 Git PR CI 失败巡检已合并进 tpl-git-gateway。
 */

import type { BlueprintTemplate } from '../types';
import { MAILBOX_WORKFLOW_TEMPLATES } from './mailboxTemplate';

export const PI_FRONTEND_WORKFLOW_TEMPLATES: BlueprintTemplate[] = [
  ...MAILBOX_WORKFLOW_TEMPLATES,
  {
    id: 'tpl-pi-trigger-session',
    name: 'Pi 会话触发器（前端版）',
    group: '工程与运维',
    color: '#4F46E5',
    description: '在画布前端组装提示词并直连下游 PiAgent 节点，无需后端 /fn 持有密钥。',
    kind: 'node',
    nodePreset: {
      width: 380,
      height: 300,
      title: 'Pi 会话触发器',
      body: '',
      category: 'Agent 编排',
      color: '#4F46E5',
      inputPorts: [{ id: 'in-1', label: '触发信号' }],
      outputPorts: [{ id: 'out-1', label: 'prompt' }],
      defaultVars: {
        targetNode: 'pi-worker-1',
        promptMsg: '请检查当前工作区状态并汇报待办进度。',
        triggerCount: 0,
      },
      script: `const count = Number(vars.triggerCount || 0);
const msg = String(vars.promptMsg || '').trim();
const out = (vars.output || [])[0];
if (out) {
  out.msg = msg;
  out.tag = count > 0 ? ('已派发 #' + count) : '就绪';
}
vars.contents = [
  { type: 'text', text: '前端编排触发器 · 下游直连 PiAgentBlock（不经 /fn 转发）', fontSize: 11.5, color: '#4B5563' },
  { type: 'input', id: 'nodeIn', bind: 'targetNode', placeholder: '目标会话节点名…' },
  { type: 'textarea', id: 'msgBox', bind: 'promptMsg', placeholder: '输入要派发给 Pi 的任务指令…', width: 346, height: 110 },
  [{ type: 'button', id: 'fireBtn', label: '立即派发给下游 Pi', variant: 'primary' }]
];
on('fireBtn', () => {
  vars.triggerCount = Number(vars.triggerCount || 0) + 1;
  emit('out-1', String(vars.promptMsg || ''));
  log('已触发下游 Pi 节点:', vars.targetNode, '#', vars.triggerCount);
});`,
    },
  },
  {
    id: 'tpl-watch-canvas-tasks',
    name: '待办外置记忆卡（Agent Mem Loop）',
    group: '工程与运维',
    color: '#0F766E',
    description: '作为 Agent 外置 mem 的一部分：in 接收 Agent 输出并解析/合并 Markdown 待办（[ ] / [x]），去重维护待办记忆，out 连回 Agent 输入回灌下一批任务。',
    kind: 'node',
    nodePreset: {
      width: 410,
      height: 360,
      title: '待办外置记忆 (Agent Mem)',
      body: '',
      category: '外置 Mem',
      color: '#0F766E',
      inputPorts: [{ id: 'in-1', label: 'agent_out' }],
      outputPorts: [{ id: 'out-1', label: 'agent_in' }],
      defaultVars: {
        memTodo: '- [ ] 修复 s3proxy 非预检 CORS\n- [x] 拆分 tier.go',
        lastAgentSig: '',
        dispatchedSig: '',
        pendingCount: 1,
        doneCount: 1,
      },
      script: String.raw`const parseItems = (text) => {
  const list = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = line.match(/^[-*]\s*\[([ xX])\]\s*(.+)$/);
    if (m) list.push({ done: m[1].toLowerCase() === 'x', text: m[2].trim() });
  }
  return list;
};

let memItems = parseItems(vars.memTodo);
const up = (vars.input || [])[0];
const agentOut = up && typeof up.msg === 'string' ? up.msg.trim() : '';
if (agentOut && agentOut !== String(vars.lastAgentSig || '')) {
  const incoming = parseItems(agentOut);
  if (incoming.length > 0) {
    const byText = new Map(memItems.map((it) => [it.text, it]));
    for (const item of incoming) {
      const existing = byText.get(item.text);
      if (existing) {
        if (item.done) existing.done = true;
      } else {
        byText.set(item.text, item);
      }
    }
    memItems = Array.from(byText.values());
    vars.memTodo = memItems.map((it) => (it.done ? '- [x] ' : '- [ ] ') + it.text).join('\n');
  }
  vars.lastAgentSig = agentOut;
}

const pending = memItems.filter((it) => !it.done).map((it) => '- [ ] ' + it.text);
const done = memItems.filter((it) => it.done).map((it) => '- [x] ' + it.text);
vars.pendingCount = pending.length;
vars.doneCount = done.length;
const sig = pending.join('|');
const nextPrompt = pending.length > 0
  ? ('[外置待办记忆] 请继续处理以下未完成项（完成后请在回复中标记 - [x]）：\n' + pending.join('\n'))
  : '';
vars['out-1'] = nextPrompt;

const out = (vars.output || [])[0];
if (out) {
  out.tag = pending.length > 0 ? ('待办:' + pending.length + ' / 完成:' + done.length) : '已清空';
  out.msg = nextPrompt;
}

vars.contents = [
  {
    type: 'text',
    text: '外置 Mem · 未完成 ' + pending.length + ' 条 / 已完成 ' + done.length + ' 条（in=Agent输出 → out=Agent输入）',
    bold: true,
    fontSize: 11.5,
    color: pending.length > 0 ? '#0F766E' : '#4B5563'
  },
  {
    type: 'textarea',
    id: 'todoBox',
    bind: 'memTodo',
    placeholder: '外置待办记忆区（自动吸收 Agent 输出的 - [ ] / - [x]）…',
    width: 376,
    height: 136
  },
  [
    { type: 'button', id: 'dispatchBtn', label: '回灌待办给 Agent', variant: 'primary', disabled: pending.length === 0 },
    { type: 'button', id: 'pruneDoneBtn', label: '清理已完成', variant: 'secondary', disabled: done.length === 0 }
  ]
];

on('dispatchBtn', () => {
  if (pending.length === 0) return;
  vars.dispatchedSig = sig;
  emit('out-1', nextPrompt);
  log('已从外置 Mem 回灌待办给 Agent:', pending.length);
});

on('pruneDoneBtn', () => {
  vars.memTodo = pending.join('\n');
  log('已清理外置 Mem 中已完成项:', done.length);
});`,
    },
  },
];
