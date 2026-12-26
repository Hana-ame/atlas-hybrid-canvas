/**
 * @file src/core/templates/mailboxTemplate.ts
 * @description 可组合的 Mailbox 邮件总线三件套：
 * 1. `tpl-mail-hub`（邮件拼装集线器）：接收「输入文本 + 输入身份 + to/cc」三个框并合并为结构化邮件 JSON
 * 2. `tpl-mailbox`（Mailbox 共享邮件库中继卡）：对接后端 `/api/mailbox`，收到即入库，可在画布任意位置拖出复用
 * 3. `tpl-mail-filter`（邮件筛选器）：接收「mailbox 邮件流 + 过滤规则」，筛选命中的邮件并输出纯文本 `text` 给 Agent / 拼接器 / 记录器
 */

import type { BlueprintTemplate } from '../types';

export const MAIL_HUB_SCRIPT = String.raw`const pickInput = (portName, portId, fallbackKey) => {
  const ch = (vars.input || []).find((e) => e.name === portName || e.port === portId);
  if (ch && ch.msg !== undefined && ch.msg !== null && String(ch.msg).trim() !== '') {
    return String(ch.msg);
  }
  if (vars[portName] !== undefined && String(vars[portName]).trim() !== '') {
    return String(vars[portName]);
  }
  if (vars[portId] !== undefined && String(vars[portId]).trim() !== '') {
    return String(vars[portId]);
  }
  return String(vars[fallbackKey] ?? '');
};

const parseToCc = (raw) => {
  const text = String(raw || '').trim();
  if (!text) return { to: [], cc: [] };
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const obj = JSON.parse(text);
      const norm = (v) => Array.isArray(v) ? v.map(String).map(s => s.trim()).filter(Boolean) : String(v || '').split(/[,;，；\s]+/).map(s => s.trim()).filter(Boolean);
      return { to: norm(obj.to), cc: norm(obj.cc) };
    } catch {}
  }
  const to = [];
  const cc = [];
  const parts = text.split(/[;\n；]+/).map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    const mTo = /^to\s*[:=：]\s*(.+)$/i.exec(part);
    if (mTo) {
      to.push(...mTo[1].split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean));
      continue;
    }
    const mCc = /^cc\s*[:=：]\s*(.+)$/i.exec(part);
    if (mCc) {
      cc.push(...mCc[1].split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean));
      continue;
    }
    to.push(...part.split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean));
  }
  return { to, cc };
};

const bodyText = pickInput('text', 'in-1', 'draftText').trim();
const fromIdentity = pickInput('from', 'in-2', 'draftFrom').trim() || 'anonymous';
const toCcRaw = pickInput('to_cc', 'in-3', 'draftToCc').trim();
const { to, cc } = parseToCc(toCcRaw);

const buildPacket = () => {
  if (!bodyText) return '';
  return JSON.stringify({
    from: fromIdentity,
    to,
    cc,
    subject: String(vars.draftSubject || '').trim(),
    body: bodyText,
  });
};

const pushToMailbox = () => {
  const pkt = buildPacket();
  if (!pkt) return;
  vars['out-1'] = pkt;
  vars.mail = pkt;
  const out = (vars.output || [])[0];
  if (out) {
    out.msg = pkt;
    out.flag = true;
    out.tag = fromIdentity + ' → ' + (to.join(',') || '*');
    out.color = '#2563EB';
  }
};

// 自动模式：任一输入变化时即时拼装并推给下游 mailbox
if (vars.autoPush !== false && bodyText) {
  const sig = fromIdentity + '|' + toCcRaw + '|' + bodyText;
  if (vars.lastPushedSig !== sig) {
    vars.lastPushedSig = sig;
    pushToMailbox();
  }
}

onChange(['text', 'in-1', 'from', 'in-2', 'to_cc', 'in-3'], () => {
  if (vars.autoPush !== false && bodyText) {
    const sig = fromIdentity + '|' + toCcRaw + '|' + bodyText;
    if (vars.lastPushedSig !== sig) {
      vars.lastPushedSig = sig;
      pushToMailbox();
    }
  }
});

on('sendHubBtn', () => {
  pushToMailbox();
  log('集线器已合并并发送邮件:', fromIdentity, '->', to.join(',') || '*');
});

vars.mailHubSendBtn = { disabled: !bodyText };`;

export const MAILBOX_SCRIPT = String.raw`const inCh = (vars.input || [])[0];
const incoming =
  inCh && inCh.msg !== undefined && inCh.msg !== null && String(inCh.msg).trim() !== ''
    ? String(inCh.msg)
    : String(vars.mail_in ?? vars['in-1'] ?? vars.mailIn ?? '');

if (incoming && incoming !== vars.mailIn) {
  vars.mailIn = incoming;
}

const mailsJson = String(vars['out-1'] ?? vars.mailsJson ?? '[]');
const out = (vars.output || [])[0];
if (out) {
  out.msg = mailsJson;
  out.tag = '库:' + String(vars.boxId || 'default') + ' (' + Number(vars.mailCount || 0) + ')';
}`;

export const MAIL_FILTER_SCRIPT = String.raw`const readChannelOrVar = (portName, portId, fallbackKey) => {
  const ch = (vars.input || []).find((e) => e.name === portName || e.port === portId);
  if (ch && ch.msg !== undefined && ch.msg !== null && String(ch.msg).trim() !== '') {
    return ch.msg;
  }
  if (vars[portName] !== undefined && String(vars[portName]).trim() !== '') {
    return vars[portName];
  }
  if (vars[portId] !== undefined && String(vars[portId]).trim() !== '') {
    return vars[portId];
  }
  return vars[fallbackKey] ?? '';
};

const parseMails = (raw) => {
  if (Array.isArray(raw)) return raw;
  const text = String(raw || '').trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.mails)) return parsed.mails;
    if (parsed && typeof parsed === 'object') return [parsed];
  } catch {}
  return [{ seq: 1, from: 'unknown', to: [], cc: [], subject: '', body: text }];
};

const parseRule = (raw) => {
  const rule = { to: [], cc: [], anyRecipient: [], from: [], keyword: '', limit: 20 };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const norm = (v) => Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : String(v || '').split(/[,，\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    rule.to = norm(raw.to);
    rule.cc = norm(raw.cc);
    rule.anyRecipient = norm(raw.for || raw.recipient);
    rule.from = norm(raw.from);
    rule.keyword = String(raw.keyword || raw.contains || '').trim().toLowerCase();
    if (Number(raw.limit) > 0) rule.limit = Number(raw.limit);
    return rule;
  }
  const text = String(raw || '').trim();
  if (!text) return rule;
  if (text.startsWith('{') && text.endsWith('}')) {
    try { return parseRule(JSON.parse(text)); } catch {}
  }
  const tokens = text.split(/[;\n|；]+/).map((s) => s.trim()).filter(Boolean);
  for (const tok of tokens) {
    const m = /^([a-zA-Z_]+)\s*[:=：]\s*(.+)$/.exec(tok);
    if (!m) {
      rule.anyRecipient.push(tok.toLowerCase());
      continue;
    }
    const k = m[1].toLowerCase();
    const vals = m[2].split(/[,，\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (k === 'to') rule.to.push(...vals);
    else if (k === 'cc') rule.cc.push(...vals);
    else if (k === 'for' || k === 'recipient' || k === 'to_or_cc') rule.anyRecipient.push(...vals);
    else if (k === 'from') rule.from.push(...vals);
    else if (k === 'keyword' || k === 'q' || k === 'contains') rule.keyword = m[2].trim().toLowerCase();
    else if (k === 'limit' || k === 'last') {
      const n = Number(m[2].trim());
      if (Number.isFinite(n) && n > 0) rule.limit = n;
    }
  }
  return rule;
};

const rawMails = readChannelOrVar('mails', 'in-1', 'mailsInput');
const rawRule = readChannelOrVar('rule', 'in-2', 'filterRule');
const mails = parseMails(rawMails);
const rule = parseRule(rawRule);

const matched = mails.filter((m) => {
  const mTo = (Array.isArray(m.to) ? m.to : []).map((x) => String(x).toLowerCase());
  const mCc = (Array.isArray(m.cc) ? m.cc : []).map((x) => String(x).toLowerCase());
  const mFrom = String(m.from || '').toLowerCase();
  const isBroadcast = mTo.includes('*') || mTo.includes('all') || mCc.includes('*') || mCc.includes('all');

  if (rule.anyRecipient.length > 0) {
    const hit = isBroadcast || rule.anyRecipient.some((r) => mTo.includes(r) || mCc.includes(r));
    if (!hit) return false;
  }
  if (rule.to.length > 0 && rule.cc.length > 0) {
    const hit = isBroadcast || rule.to.some((r) => mTo.includes(r)) || rule.cc.some((r) => mCc.includes(r));
    if (!hit) return false;
  } else if (rule.to.length > 0) {
    if (!isBroadcast && !rule.to.some((r) => mTo.includes(r))) return false;
  } else if (rule.cc.length > 0) {
    if (!isBroadcast && !rule.cc.some((r) => mCc.includes(r))) return false;
  }
  if (rule.from.length > 0 && !rule.from.includes(mFrom)) return false;
  if (rule.keyword) {
    const hay = (String(m.subject || '') + '\n' + String(m.body || '')).toLowerCase();
    if (!hay.includes(rule.keyword)) return false;
  }
  return true;
}).slice(-rule.limit);

const outText = matched
  .map((m) => {
    const head = '[#' + (m.seq ?? '?') + ' From: ' + (m.from || 'unknown') + ' | To: ' + ((m.to || []).join(', ') || '*') + ((m.cc && m.cc.length) ? (' | Cc: ' + m.cc.join(', ')) : '') + ']';
    const sub = m.subject ? ('\nSubject: ' + m.subject) : '';
    return head + sub + '\n' + String(m.body || '');
  })
  .join('\n\n---\n\n');

vars.matchedCount = matched.length;
vars.text = outText;
vars['out-1'] = outText;
const out = (vars.output || [])[0];
if (out) {
  out.msg = outText;
  out.flag = matched.length > 0;
  out.tag = '命中 ' + matched.length + '/' + mails.length;
  out.color = matched.length > 0 ? '#0F766E' : '#64748B';
}

vars.mailFilterSummary = { text: '邮件筛选器 · 命中 ' + matched.length + ' / ' + mails.length + ' 封' };
vars.mailFilterPreview = { text: outText ? outText.slice(0, 320) : '暂无命中邮件（out 输出纯文本 text 给下游 Agent/拼接器）' };`;

export const MAIL_HUB_TEMPLATE: BlueprintTemplate = {
  id: 'tpl-mail-hub',
  experimental: true,
  name: '邮件拼装集线器 (Mail Hub)',
  group: '其他',
  color: '#2563EB',
  description: '合并「输入文本 + 输入身份 + to/cc」三个输入为标准邮件包，接入 Mailbox 存入后端邮件库。',
  kind: 'node',
  nodePreset: {
    width: 390,
    height: 270,
    title: '邮件拼装集线器',
    body: '',
    category: 'mailbox',
    color: '#2563EB',
    inputPorts: [
      { id: 'in-1', label: 'text' },
      { id: 'in-2', label: 'from' },
      { id: 'in-3', label: 'to_cc' },
    ],
    outputPorts: [{ id: 'out-1', label: 'mail' }],
    defaultVars: {
      card: 'mail-hub',
      autoPush: true,
      draftFrom: 'alice',
      draftToCc: 'to:bob; cc:reviewer',
      draftSubject: '',
      draftText: '',
      lastPushedSig: '',
      mailHubSendBtn: {},
      contents: [
        { type: 'text', id: 'mail-hub-title', text: '邮件拼装集线器 · 内容 + 身份 + to/cc → Mailbox', bold: true, color: '#2563EB' },
        [
          { type: 'input', id: 'fromBox', bind: 'draftFrom', placeholder: '发件身份 (from)' },
          { type: 'input', id: 'toCcBox', bind: 'draftToCc', placeholder: 'to:bob; cc:reviewer' },
        ],
        { type: 'textarea', id: 'textBox', bind: 'draftText', placeholder: '输入内容（或由上游三个输入框分别接入 in-1/in-2/in-3）…', width: 356, height: 84 },
        [{ type: 'button', id: 'sendHubBtn', name: 'mailHubSendBtn', label: '合并并推入 Mailbox', variant: 'primary', disabled: true }],
      ],
    },
    script: MAIL_HUB_SCRIPT,
  },
};

export const MAILBOX_TEMPLATE: BlueprintTemplate = {
  id: 'tpl-mailbox',
  experimental: true,
  name: 'Mailbox 共享邮件库',
  group: '核心',
  color: '#2563EB',
  description: '单卡集成发件、持久化共享存储与规则筛选（基于 /fn 与状态持久化），同 boxId 在画布任意位置共享读写。',
  kind: 'node',
  nodePreset: {
    width: 400,
    height: 330,
    title: 'Mailbox 共享邮件库',
    body: '',
    category: 'mailbox',
    color: '#2563EB',
    inputPorts: [
      { id: 'in-1', label: 'mail_in' },
      { id: 'in-2', label: 'rule' },
    ],
    outputPorts: [{ id: 'out-1', label: 'text' }],
    defaultVars: {
      card: 'mailbox',
      boxId: 'default',
      mailIn: '',
      filterRule: '',
      mailCount: 0,
      mailsJson: '[]',
      text: '',
      contents: [
        { type: 'input', id: 'boxIn', name: 'box_id', bind: 'boxId', placeholder: '共享邮箱 ID（如 default）' },
        { type: 'input', id: 'ruleIn', name: 'filter_rule', bind: 'filterRule', placeholder: '筛选规则（如 to=bob | from=alice | keyword=PR）' },
        { type: 'mailbox', id: 'mb1', name: 'mailbox_1', bindBox: 'boxId', bindIncoming: 'mailIn', bindOutput: 'mailsJson' },
        {
          type: 'button',
          id: 'btn_mail_sync',
          name: 'mail_fn_btn',
          label: '同步 / 筛选（/fn）',
          variant: 'primary',
          fnPath: '/fn/atlas-canvas/smoke',
          autoRunOnChange: true,
        },
      ],
    },
  },
};

export const MAIL_FILTER_TEMPLATE: BlueprintTemplate = {
  id: 'tpl-mail-filter',
  experimental: true,
  name: '邮件筛选器 (Mail Filter)',
  group: '其他',
  color: '#0F766E',
  description: 'in-1 接入 Mailbox 输出、in-2 接入过滤规则（to/cc/from/keyword/limit），筛选后输出纯文本 text 给 Agent 或上下文拼接器。',
  kind: 'node',
  nodePreset: {
    width: 380,
    height: 220,
    title: '邮件筛选器',
    body: '',
    category: 'mailbox',
    color: '#0F766E',
    inputPorts: [
      { id: 'in-1', label: 'mails' },
      { id: 'in-2', label: 'rule' },
    ],
    outputPorts: [{ id: 'out-1', label: 'text' }],
    defaultVars: {
      card: 'mail-filter',
      filterRule: 'for=bob',
      matchedCount: 0,
      text: '',
      mailFilterSummary: {},
      mailFilterPreview: {},
      contents: [
        { type: 'text', id: 'mail-filter-summary', name: 'mailFilterSummary', text: '邮件筛选器 · 命中 0 / 0 封', bold: true, color: '#0F766E' },
        { type: 'input', id: 'ruleIn', bind: 'filterRule', placeholder: '规则如: to=bob | cc=bob | from=alice | keyword=PR' },
        { type: 'text', id: 'mail-filter-preview', name: 'mailFilterPreview', text: '暂无命中邮件（out 输出纯文本给下游 Agent/拼接器）', fontSize: 11, color: '#475569' },
      ],
    },
    script: MAIL_FILTER_SCRIPT,
  },
};

export const MAILBOX_WORKFLOW_TEMPLATES: BlueprintTemplate[] = [
  MAIL_HUB_TEMPLATE,
  MAILBOX_TEMPLATE,
  MAIL_FILTER_TEMPLATE,
];
