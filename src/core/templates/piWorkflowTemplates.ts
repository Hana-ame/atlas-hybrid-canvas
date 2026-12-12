/**
 * @file src/core/piWorkflowTemplates.ts
 * @description 原 atlas-workshop/elyfn-functions/pi/* 的 3 个编排脚本迁移至前端声明式卡片模板：
 *   1. Pi 会话触发器卡（替代 trigger-session.js）
 *   2. 画布待办任务巡检派发卡（替代 watch-canvas-tasks.js）
 *   3. Git PR CI 失败巡检派发卡（替代 watch-ci-and-dispatch.js）
 * 全部运行在 Web Worker + 声明式 vars.contents 沙箱内，编排逻辑留在前端，/fn 保持纯工具箱零主密钥。
 */

import type { BlueprintTemplate } from '../types';

export const PI_FRONTEND_WORKFLOW_TEMPLATES: BlueprintTemplate[] = [
  {
    id: 'tpl-pi-trigger-session',
    name: 'Pi 会话触发器（前端版）',
    group: '工程与运维',
    color: '#4F46E5',
    description: '替代原 /fn/pi/trigger-session.js：在画布前端组装提示词并直连下游 PiAgent 节点，无需后端 /fn 持有密钥。',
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
    name: '画布待办任务巡检派发（前端版）',
    group: '工程与运维',
    color: '#4F46E5',
    description: '替代原 /fn/pi/watch-canvas-tasks.js：在前端解析上游未完成 Markdown 待办项并去重派发给 PiAgent 节点。',
    kind: 'node',
    nodePreset: {
      width: 400,
      height: 340,
      title: '待办任务巡检派发',
      body: '',
      category: 'Agent 编排',
      color: '#0F766E',
      inputPorts: [{ id: 'in-1', label: 'todo_md' }],
      outputPorts: [{ id: 'out-1', label: 'pending_task' }],
      defaultVars: {
        rawTodo: '- [ ] 修复 s3proxy 非预检 CORS\n- [x] 拆分 tier.go',
        dispatchedSig: '',
        pendingCount: 0,
      },
      script: `const up = (vars.input || [])[0];
const md = typeof up?.msg === 'string' && up.msg.trim() ? up.msg : String(vars.rawTodo || '');
const pending = md.split(/\\r?\\n/).map(s => s.trim()).filter(s => /^[-*]\\s*\\[\\s\\]/.test(s));
vars.pendingCount = pending.length;
const sig = pending.join('|');
const out = (vars.output || [])[0];
if (out) {
  out.tag = pending.length > 0 ? ('待办:' + pending.length) : '已清空';
  out.msg = pending.length > 0 ? ('请按顺序处理以下待办任务：\\n' + pending.join('\\n')) : '';
}
vars.contents = [
  { type: 'text', text: pending.length > 0 ? ('检测到 ' + pending.length + ' 条未完成待办') : '当前无未完成待办', bold: true, color: pending.length > 0 ? '#0F766E' : '#4B5563' },
  { type: 'textarea', id: 'todoBox', bind: 'rawTodo', placeholder: '粘贴或由上游传入 Markdown 待办列表…', width: 366, height: 120 },
  [{ type: 'button', id: 'dispatchBtn', label: '派发待办给 Pi', variant: 'primary', disabled: pending.length === 0 }]
];
on('dispatchBtn', () => {
  if (pending.length === 0) return;
  vars.dispatchedSig = sig;
  emit('out-1', '请按顺序处理以下待办任务：\\n' + pending.join('\\n'));
  log('已派发未完成待办数:', pending.length);
});`,
    },
  },
  {
    id: 'tpl-watch-ci-dispatch',
    name: 'Git PR CI 失败巡检派发（前端版）',
    group: '工程与运维',
    color: '#4F46E5',
    description: '替代原 /fn/pi/watch-ci-and-dispatch.js：连接 GitGatewayBlock 输出，捕获失败 CI 日志并一键转交 PiAgent 修复。',
    kind: 'node',
    nodePreset: {
      width: 400,
      height: 320,
      title: 'Git PR CI 失败巡检',
      body: '',
      category: 'Agent 编排',
      color: '#B45309',
      inputPorts: [{ id: 'in-1', label: 'ci_status' }],
      outputPorts: [{ id: 'out-1', label: 'fix_prompt' }],
      defaultVars: {
        repo: 'Hana-ame/atlas-workshop',
        lastFailure: '',
        statusNote: '等待上游 GitGatewayBlock 输入 CI 状态',
      },
      script: `const up = (vars.input || [])[0];
const raw = typeof up?.msg === 'string' ? up.msg : String(vars.lastFailure || '');
const hasFail = /fail|error|not ok/i.test(raw);
vars.statusNote = hasFail ? '检测到 CI 失败日志，可派发修复' : '暂无失败 CI 记录';
const out = (vars.output || [])[0];
if (out) {
  out.color = hasFail ? '#DC2626' : '#0F766E';
  out.tag = hasFail ? 'CI 失败' : '正常';
  out.msg = hasFail ? ('仓库 ' + vars.repo + ' CI 失败，请分析并提交补丁：\\n' + raw.slice(0, 2000)) : '';
}
vars.contents = [
  { type: 'text', text: String(vars.statusNote), bold: true, color: hasFail ? '#B91C1C' : '#0F766E' },
  { type: 'input', id: 'repoIn', bind: 'repo', placeholder: 'owner/repo' },
  { type: 'textarea', id: 'failBox', bind: 'lastFailure', placeholder: '上游传入或手动粘贴失败 CI 日志片段…', width: 366, height: 110 },
  [{ type: 'button', id: 'fixBtn', label: '派发给 Pi 修复', variant: hasFail ? 'danger' : 'secondary', disabled: !hasFail }]
];
on('fixBtn', () => {
  if (!hasFail) return;
  emit('out-1', '仓库 ' + vars.repo + ' CI 失败，请分析并提交补丁：\\n' + raw.slice(0, 2000));
  log('已向 Pi 派发 CI 修复指令:', vars.repo);
});`,
    },
  },
];
