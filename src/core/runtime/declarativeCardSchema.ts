/**
 * @file src/core/runtime/declarativeCardSchema.ts
 * @description 声明式卡片配置 Schema、校验器与编译器（纯 TS，零 React / 零 DOM）。
 *
 * 允许内置轻量预设与外部 AI Agent 直接用声明式 JSON 拼装交互卡片，
 * 自动经由 `controlContractRegistry`（URL/安全校验）编译为标准 `BlueprintNode`。
 */

import type { BlueprintNode, ContentFlowItem, NodePortSpec, WidgetButtonSpec } from '../types';
import { validateControlBlocks } from './controlContractRegistry';

const BLOCKED_VAR_KEYS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
]);

function isSafeKey(key: string): boolean {
  return typeof key === 'string' && key.trim().length > 0 && key.length <= 64 && !BLOCKED_VAR_KEYS.has(key);
}

export type DeclarativeFieldKind =
  | 'text'
  | 'input'
  | 'textarea'
  | 'slider'
  | 'pad2d'
  | 'image'
  | 'video'
  | 'pdf'
  | 'api_poller'
  | 'mailbox'
  | 'pi_agent'
  | 'row';

export interface DeclarativeCardField {
  readonly kind: DeclarativeFieldKind;
  readonly id?: string;
  readonly label?: string;
  readonly value?: unknown;
  readonly placeholder?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly url?: string;
  readonly method?: string;
  readonly boxId?: string;
  readonly code?: boolean;
  readonly props?: Record<string, unknown>;
  readonly items?: readonly DeclarativeCardField[];
}

export interface DeclarativeCardAction {
  readonly id: string;
  readonly label: string;
  readonly variant?: 'primary' | 'secondary' | 'danger' | 'success';
  readonly actionType?: 'script' | 'proxy_http';
  readonly code?: string;
}

export interface DeclarativeCardPort {
  readonly id: string;
  readonly label?: string;
  readonly kind?: 'in' | 'out';
}

export interface DeclarativeCardSpec {
  readonly id?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly body?: string;
  readonly category?: string;
  readonly color?: string;
  readonly width?: number;
  readonly height?: number;
  readonly computeMode?: 'reactive' | 'task';
  readonly parentZoneId?: string;
  readonly inputs?: readonly DeclarativeCardPort[];
  readonly outputs?: readonly DeclarativeCardPort[];
  readonly vars?: Record<string, unknown>;
  readonly fields: readonly DeclarativeCardField[];
  readonly actions?: readonly DeclarativeCardAction[];
  readonly script?: string;
}

export interface DeclarativeCardPreset {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly spec: DeclarativeCardSpec;
}

export type CompileDeclarativeCardResult =
  | {
      readonly ok: true;
      readonly node: Omit<BlueprintNode, 'x' | 'y' | 'rev' | 'cid'> & { x?: number; y?: number };
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

function compileSingleField(field: DeclarativeCardField): Record<string, unknown> {
  const base: Record<string, unknown> = { ...(field.props ?? {}), type: field.kind };
  if (field.id) base.id = field.id;
  if (field.label !== undefined) base.label = field.label;
  if (field.placeholder !== undefined) base.placeholder = field.placeholder;
  if (field.kind === 'text') {
    if (field.value !== undefined) base.text = String(field.value);
    if (field.code !== undefined) base.code = Boolean(field.code);
  } else if (field.kind === 'slider') {
    if (field.min !== undefined) base.min = field.min;
    if (field.max !== undefined) base.max = field.max;
    if (field.step !== undefined) base.step = field.step;
    if (field.value !== undefined) base.value = Number(field.value);
  } else {
    if (field.value !== undefined) base.value = field.value;
  }
  if (field.url !== undefined) base.url = field.url;
  if (field.method !== undefined) base.method = field.method;
  if (field.boxId !== undefined) base.boxId = field.boxId;
  return base;
}

function compileFieldsToContents(
  fields: readonly DeclarativeCardField[],
  actions?: readonly DeclarativeCardAction[]
): ContentFlowItem[] {
  const contents: ContentFlowItem[] = [];
  for (const field of fields) {
    if (field.kind === 'row' && Array.isArray(field.items) && field.items.length > 0) {
      contents.push(field.items.map((sub) => compileSingleField(sub)) as unknown as ContentFlowItem);
    } else if (field.kind !== 'row') {
      contents.push(compileSingleField(field) as unknown as ContentFlowItem);
    }
  }
  if (Array.isArray(actions) && actions.length > 0) {
    const actionRow = actions.map((act) => ({
      type: 'button',
      id: act.id,
      label: act.label,
      variant: act.variant ?? 'primary',
    }));
    contents.push(
      (actionRow.length === 1 ? actionRow[0] : actionRow) as unknown as ContentFlowItem
    );
  }
  return contents;
}

/**
 * 校验并编译声明式卡片 JSON 规格为标准 `BlueprintNode` 载荷。
 */
export function compileDeclarativeCardSpec(
  spec: unknown,
  opts?: { id?: string; x?: number; y?: number }
): CompileDeclarativeCardResult {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, error: 'declarativeCard 必须是对象' };
  }
  const s = spec as Partial<DeclarativeCardSpec>;
  const title = typeof s.title === 'string' ? s.title.trim() : '';
  if (!title) {
    return { ok: false, error: 'declarativeCard.title 不能为空' };
  }
  if (!Array.isArray(s.fields)) {
    return { ok: false, error: 'declarativeCard.fields 必须是数组' };
  }

  const contents = compileFieldsToContents(s.fields, s.actions);
  const blockErr = validateControlBlocks(contents);
  if (blockErr) {
    return { ok: false, error: blockErr };
  }

  const defaultVars: Record<string, unknown> = { contents };
  if (s.vars && typeof s.vars === 'object' && !Array.isArray(s.vars)) {
    for (const [k, v] of Object.entries(s.vars)) {
      if (isSafeKey(k) && k !== 'contents') {
        defaultVars[k] = v;
      }
    }
  }
  for (const field of s.fields) {
    const items = field.kind === 'row' && Array.isArray(field.items) ? field.items : [field];
    for (const item of items) {
      if (item.id && item.value !== undefined && isSafeKey(item.id) && !(item.id in defaultVars)) {
        defaultVars[item.id] = item.value;
      }
    }
  }

  const inputPorts: NodePortSpec[] = [];
  for (const inp of s.inputs ?? []) {
    if (inp && typeof inp.id === 'string' && inp.id.trim()) {
      inputPorts.push({ id: inp.id.trim(), label: inp.label });
    }
  }
  const outputPorts: NodePortSpec[] = [];
  for (const out of s.outputs ?? []) {
    if (out && typeof out.id === 'string' && out.id.trim()) {
      outputPorts.push({ id: out.id.trim(), label: out.label });
    }
  }

  const buttons: WidgetButtonSpec[] = [];
  for (const act of s.actions ?? []) {
    if (act && typeof act.id === 'string' && act.id.trim() && act.code) {
      buttons.push({
        id: act.id.trim(),
        label: act.label,
        actionType: act.actionType ?? 'script',
        code: act.code,
      });
    }
  }

  const id = (opts?.id || s.id || `decl-${Date.now().toString(36)}`).trim();
  const width =
    typeof s.width === 'number' && Number.isFinite(s.width)
      ? Math.max(200, Math.min(1200, Math.round(s.width)))
      : 320;
  const height =
    typeof s.height === 'number' && Number.isFinite(s.height)
      ? Math.max(140, Math.min(1000, Math.round(s.height)))
      : Math.max(180, 120 + contents.length * 44);

  const node: Omit<BlueprintNode, 'x' | 'y' | 'rev' | 'cid'> & { x?: number; y?: number } = {
    id,
    title,
    body: typeof s.body === 'string' ? s.body : typeof s.subtitle === 'string' ? s.subtitle : '',
    category: typeof s.category === 'string' && s.category.trim() ? s.category.trim() : 'declarative',
    color: typeof s.color === 'string' && s.color.trim() ? s.color.trim() : '#2563EB',
    width,
    height,
    defaultVars,
    ...(inputPorts.length > 0 ? { inputPorts } : {}),
    ...(outputPorts.length > 0 ? { outputPorts } : {}),
    ...(buttons.length > 0 ? { buttons } : {}),
    ...(typeof s.script === 'string' && s.script.trim() ? { script: s.script } : {}),
    ...(s.computeMode === 'reactive' || s.computeMode === 'task' ? { computeMode: s.computeMode } : {}),
    ...(typeof s.parentZoneId === 'string' && s.parentZoneId.trim()
      ? { parentZoneId: s.parentZoneId.trim() }
      : {}),
    ...(opts?.x !== undefined ? { x: opts.x } : {}),
    ...(opts?.y !== undefined ? { y: opts.y } : {}),
  };

  return { ok: true, node };
}

const DECLARATIVE_PRESETS: readonly DeclarativeCardPreset[] = [
  {
    id: 'decl-form-trigger',
    name: '声明式表单触发卡',
    description: '轻量 JSON 声明的输入表单 + 触发按钮，适合作为工作流上游入口。',
    spec: {
      title: '参数输入卡',
      category: 'declarative',
      color: '#2563EB',
      computeMode: 'reactive',
      outputs: [{ id: 'out-1', label: '参数输出' }],
      fields: [
        { kind: 'input', id: 'query', label: '查询词', placeholder: '输入关键词…', value: '' },
        { kind: 'slider', id: 'limit', label: '条数上限', min: 1, max: 50, step: 1, value: 10 },
      ],
      actions: [{ id: 'submit', label: '派发参数', variant: 'primary' }],
    },
  },
  {
    id: 'decl-approval-gate',
    name: '声明式人工审批卡',
    description: '高成本任务节点前的轻量审批门禁卡片。',
    spec: {
      title: '人工审批门禁',
      category: 'declarative',
      color: '#D97706',
      computeMode: 'task',
      inputs: [{ id: 'in-1', label: '待审内容' }],
      outputs: [{ id: 'out-1', label: '已批准' }],
      fields: [
        { kind: 'text', id: 'summary', value: '等待上游提交审批内容' },
        { kind: 'textarea', id: 'comment', label: '审批意见', placeholder: '填写批准或驳回原因…' },
      ],
      actions: [
        { id: 'approve', label: '批准放行', variant: 'success' },
        { id: 'reject', label: '驳回', variant: 'danger' },
      ],
    },
  },
  {
    id: 'decl-metric-monitor',
    name: '声明式指标监控卡',
    description: '无自定义 React 模板的轻量状态监控卡。',
    spec: {
      title: '服务状态监控',
      category: 'declarative',
      color: '#059669',
      computeMode: 'task',
      outputs: [{ id: 'out-1', label: '响应数据' }],
      fields: [
        { kind: 'api_poller', id: 'health', label: '健康探针', url: '/api/health', method: 'GET' },
      ],
    },
  },
];

export function listDeclarativeCardPresets(): readonly DeclarativeCardPreset[] {
  return DECLARATIVE_PRESETS;
}

export function getDeclarativeCardPreset(presetId: string): DeclarativeCardPreset | undefined {
  return DECLARATIVE_PRESETS.find((p) => p.id === presetId);
}
