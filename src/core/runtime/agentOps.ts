/**
 * @file agentOps.ts
 * @description 面向外部 AI Agent / MCP / 自动化工作流的声明式画布操作引擎（纯函数、原子批处理）。
 *
 * 支持 9 类高层语义操作（无需 Agent 手动维护全量蓝图 JSON 或 CRDT rev/fieldRevs）：
 * - 模板实例化：create_from_template（直接复用 BUILTIN_TEMPLATES 的内置控件/背景模板）
 * - 控件节点：create_widget（支持 blocks 结构化积木）/ update_widget / delete_widget
 * - 背景注释/插图层：create_annotation / update_annotation / delete_annotation
 * - 连线拓扑：connect_edge / delete_edge
 *
 * 特性：
 * 1. 自动防重叠布局（缺省 x/y 时调用 findNonOverlappingPosition）；
 * 2. 写入前保留拓扑与图片 URL 校验（信任所有自定义 JS，不再拦截脚本内容）；
 * 3. 批处理全有或全无（任一操作失败则整批回滚，不产生半截状态）；
 * 4. 提供面向 LLM 低 Token 消耗的状态摘要 summarizeBlueprintForAgent()。
 */

import type {
  AnnotationKind,
  BaseBlueprint,
  BlueprintEdge,
  BlueprintNode,
  CanvasAnnotation,
  ContentFlowItem,
  EdgePathType,
  EdgeStrokeStyle,
  NodePortSpec,
  WidgetButtonSpec,
} from '../types';
import {
  parseAgentOperation,
  type AgentOperation,
  type ConnectEdgeOp,
  type CreateAnnotationOp,
  type CreateDeclarativeCardOp,
  type CreateFromTemplateOp,
  type CreateWidgetOp,
  type DeleteAnnotationOp,
  type DeleteEdgeOp,
  type DeleteWidgetOp,
  type UpdateAnnotationOp,
  type UpdateWidgetOp,
} from '../boundarySchemas';
import { isSafeImageUrl } from '../net/blockUrlSafety';
import { listRegisteredControlContractTypes, validateControlBlocks } from './controlContractRegistry';
import { compileDeclarativeCardSpec, getDeclarativeCardPreset } from './declarativeCardSchema';
import { sanitizeControlPoints } from '../graph/edgePrimitives';
import { BUILTIN_TEMPLATES, findNonOverlappingPosition, validateSingleEdgePerPort, type RectBox } from './agentOpsSupport';

export type {
  AgentOperation,
  ConnectEdgeOp,
  CreateAnnotationOp,
  CreateDeclarativeCardOp,
  CreateFromTemplateOp,
  CreateWidgetOp,
  DeleteAnnotationOp,
  DeleteEdgeOp,
  DeleteWidgetOp,
  UpdateAnnotationOp,
  UpdateWidgetOp,
};

export interface AgentOpItemResult {
  index: number;
  op: AgentOperation['op'];
  id: string;
  bounds?: { x: number; y: number; width: number; height: number };
}

export type ApplyAgentOpsResult =
  | {
      ok: true;
      blueprint: BaseBlueprint;
      results: AgentOpItemResult[];
      summary: string;
    }
  | {
      ok: false;
      error: string;
      failedIndex: number;
    };

export interface AgentBlueprintSummary {
  version: number;
  nodeCount: number;
  annotationCount: number;
  edgeCount: number;
  nodes: Array<{
    id: string;
    title: string;
    category?: string;
    x: number;
    y: number;
    width: number;
    height: number;
    color: string;
    rev: number;
    hasScript: boolean;
    varKeys: string[];
  }>;
  annotations: Array<{
    id: string;
    kind: AnnotationKind;
    text: string;
    imageUrl?: string;
    x: number;
    y: number;
    width: number;
    height: number;
    bgColor?: string;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle?: string;
    targetHandle?: string;
    name?: string;
    label?: string;
    strokeStyle?: EdgeStrokeStyle;
    strokeWidth?: number;
    pathType?: EdgePathType;
    animated?: boolean;
    bidirectional?: boolean;
    controlPoints?: Array<{ x: number; y: number }>;
  }>;
}

const MAX_OPS_PER_BATCH = 50;

function validateBlocksSafety(blocks: unknown[]): string | null {
  return validateControlBlocks(blocks);
}

function validateButtonsSafety(_buttons: unknown[]): string | null {
  return null;
}

function clampDim(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeId(raw: unknown, prefix: string, existing: Record<string, unknown>): string {
  const cleaned =
    typeof raw === 'string'
      ? raw
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 64)
      : '';
  if (cleaned && !(cleaned in existing)) return cleaned;
  let seq = 1;
  while (true) {
    const candidate = `${prefix}-${Date.now().toString(36)}-${seq}`;
    if (!(candidate in existing)) return candidate;
    seq += 1;
  }
}

export function normalizeAgentBlueprint(raw: unknown): BaseBlueprint {
  if (raw && typeof raw === 'object') {
    const bp = raw as Partial<BaseBlueprint>;
    return {
      version: typeof bp.version === 'number' && Number.isFinite(bp.version) ? bp.version : 1,
      chunkSize: typeof bp.chunkSize === 'number' && Number.isFinite(bp.chunkSize) ? bp.chunkSize : 512,
      nodes: bp.nodes && typeof bp.nodes === 'object' ? JSON.parse(JSON.stringify(bp.nodes)) : {},
      annotations:
        bp.annotations && typeof bp.annotations === 'object' ? JSON.parse(JSON.stringify(bp.annotations)) : {},
      edges: bp.edges && typeof bp.edges === 'object' ? JSON.parse(JSON.stringify(bp.edges)) : {},
    };
  }
  return { version: 1, chunkSize: 512, nodes: {}, annotations: {}, edges: {} };
}

function collectBoxes(bp: BaseBlueprint): RectBox[] {
  const boxes: RectBox[] = [];
  for (const n of Object.values(bp.nodes)) {
    boxes.push({ x: n.x, y: n.y, width: n.width, height: n.height });
  }
  return boxes;
}

/** 面向 LLM 的紧凑房间状态摘要（避免将冗长脚本/内容块全量塞进上下文）。 */
export function summarizeBlueprintForAgent(raw: unknown): AgentBlueprintSummary {
  const bp = normalizeAgentBlueprint(raw);
  const nodes = Object.values(bp.nodes).map((n) => ({
    id: n.id,
    title: n.title,
    category: n.category,
    x: n.x,
    y: n.y,
    width: n.width,
    height: n.height,
    color: n.color,
    rev: n.rev,
    hasScript: Boolean(n.script && n.script.trim()),
    varKeys: Object.keys(n.defaultVars || {}),
  }));
  const annotations = Object.values(bp.annotations).map((a) => ({
    id: a.id,
    kind: a.kind,
    text: a.text,
    imageUrl: a.imageUrl,
    x: a.x,
    y: a.y,
    width: a.width,
    height: a.height,
    bgColor: a.bgColor,
  }));
  const edges = Object.values(bp.edges).map((e) => {
    const cleanCps = sanitizeControlPoints(e.controlPoints);
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
      ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
      ...(e.name ? { name: e.name } : {}),
      label: e.label,
      ...(e.strokeStyle ? { strokeStyle: e.strokeStyle } : {}),
      ...(typeof e.strokeWidth === 'number' ? { strokeWidth: e.strokeWidth } : {}),
      ...(e.pathType ? { pathType: e.pathType } : {}),
      ...(e.animated !== undefined ? { animated: e.animated } : {}),
      bidirectional: e.bidirectional,
      ...(cleanCps.length > 0 ? { controlPoints: cleanCps } : {}),
    };
  });
  return {
    version: bp.version,
    nodeCount: nodes.length,
    annotationCount: annotations.length,
    edgeCount: edges.length,
    nodes,
    annotations,
    edges,
  };
}

/** 列出所有可供 Agent 通过 create_from_template 直接实例化的内置模板。 */
export function listAgentTemplates() {
  return BUILTIN_TEMPLATES.map((t) => ({
    id: t.id,
    name: t.name,
    group: t.group,
    kind: t.kind,
    description: t.description,
  }));
}

export function applyAgentOperations(
  base: unknown,
  ops: unknown,
  opts?: { actor?: string; maxOps?: number }
): ApplyAgentOpsResult {
  if (!Array.isArray(ops) || ops.length === 0) {
    return { ok: false, error: 'ops 必须是非空数组', failedIndex: 0 };
  }
  const maxOps = Math.max(1, Math.min(200, opts?.maxOps ?? MAX_OPS_PER_BATCH));
  if (ops.length > maxOps) {
    return { ok: false, error: `单次批量操作不能超过 ${maxOps} 条`, failedIndex: maxOps };
  }

  const actor = (opts?.actor || 'agent').trim().slice(0, 48) || 'agent';
  const next = normalizeAgentBlueprint(base);
  const results: AgentOpItemResult[] = [];

  for (let i = 0; i < ops.length; i++) {
    const parsedOp = parseAgentOperation(ops[i], i);
    if (!parsedOp.ok) {
      return { ok: false, error: parsedOp.error, failedIndex: i };
    }
    const item = parsedOp.op;

    switch (item.op) {
      case 'create_from_template': {
        const tpl = BUILTIN_TEMPLATES.find((t) => t.id === item.templateId);
        if (!tpl) {
          return {
            ok: false,
            error: `未找到内置模板：${String(item.templateId || '')}`,
            failedIndex: i,
          };
        }
        if (tpl.kind === 'node' && tpl.nodePreset) {
          const preset = JSON.parse(JSON.stringify(tpl.nodePreset)) as typeof tpl.nodePreset;
          const width = clampDim(item.width, preset.width || 320, 140, 1600);
          const height = clampDim(item.height, preset.height || 220, 80, 1400);
          let x = Number(item.x);
          let y = Number(item.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) {
            const placed = findNonOverlappingPosition({ x: 120, y: 120, width, height }, collectBoxes(next));
            x = placed.x;
            y = placed.y;
          }
          const id = sanitizeId(item.id, tpl.id, next.nodes);
          const mergedVars = {
            ...(preset.defaultVars || {}),
            ...(item.defaultVars && typeof item.defaultVars === 'object'
              ? JSON.parse(JSON.stringify(item.defaultVars))
              : {}),
          };
          if (Array.isArray(mergedVars.contents)) {
            const contentsErr = validateBlocksSafety(mergedVars.contents);
            if (contentsErr) return { ok: false, error: contentsErr, failedIndex: i };
          }
          const node: BlueprintNode = {
            ...preset,
            id,
            x: Math.round(x),
            y: Math.round(y),
            width,
            height,
            title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 120) : preset.title,
            body: typeof item.body === 'string' ? item.body : preset.body,
            color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : preset.color,
            defaultVars: mergedVars,
            rev: 1,
            cid: actor,
          };
          next.nodes[id] = node;
          results.push({ index: i, op: item.op, id, bounds: { x: node.x, y: node.y, width: node.width, height: node.height } });
        } else if (tpl.kind === 'annotation' && tpl.annotationPreset) {
          const preset = JSON.parse(JSON.stringify(tpl.annotationPreset)) as typeof tpl.annotationPreset;
          const finalImageUrl = item.imageUrl !== undefined ? item.imageUrl : preset.imageUrl;
          if (preset.kind === 'image' && finalImageUrl && !isSafeImageUrl(finalImageUrl)) {
            return { ok: false, error: 'create_from_template(annotation/image) 提供的 imageUrl 不安全', failedIndex: i };
          }
          const width = clampDim(item.width, preset.width || 420, 80, 3200);
          const height = clampDim(item.height, preset.height || 140, 40, 2400);
          let x = Number(item.x);
          let y = Number(item.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) {
            const placed = findNonOverlappingPosition({ x: 80, y: 80, width, height }, collectBoxes(next));
            x = placed.x;
            y = placed.y;
          }
          const id = sanitizeId(item.id, tpl.id, next.annotations);
          const ann: CanvasAnnotation = {
            ...preset,
            id,
            x: Math.round(x),
            y: Math.round(y),
            width,
            height,
            text: typeof item.text === 'string' ? item.text : preset.text,
            color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : preset.color,
            bgColor: typeof item.bgColor === 'string' && item.bgColor.trim() ? item.bgColor.trim() : preset.bgColor,
            bgOpacity:
              typeof item.bgOpacity === 'number' && Number.isFinite(item.bgOpacity)
                ? Math.max(0, Math.min(1, item.bgOpacity))
                : preset.bgOpacity,
            shape: item.shape ?? preset.shape,
            imageUrl: finalImageUrl,
            rev: 1,
            cid: actor,
          };
          next.annotations[id] = ann;
          results.push({ index: i, op: item.op, id, bounds: { x: ann.x, y: ann.y, width: ann.width, height: ann.height } });
        } else {
          return { ok: false, error: `模板 ${tpl.id} 缺少预设配置`, failedIndex: i };
        }
        break;
      }

      case 'create_declarative_card': {
        const preset = item.presetId ? getDeclarativeCardPreset(item.presetId) : undefined;
        if (item.presetId && !preset) {
          return { ok: false, error: `未找到声明式卡片预设：${item.presetId}`, failedIndex: i };
        }
        const mergedSpec = preset
          ? { ...preset.spec, ...(item.spec || {}) }
          : item.spec;
        const compiled = compileDeclarativeCardSpec(mergedSpec, {
          id: item.id,
          x: item.x,
          y: item.y,
        });
        if (!compiled.ok) {
          return { ok: false, error: compiled.error, failedIndex: i };
        }
        const id = (item.id && item.id.trim()) || `decl-${Date.now().toString(36)}-${i}`;
        if (next.nodes[id]) {
          return { ok: false, error: `控件节点 ID 已存在：${id}`, failedIndex: i };
        }
        const width = compiled.node.width;
        const height = compiled.node.height;
        const pos =
          typeof item.x === 'number' && Number.isFinite(item.x) && typeof item.y === 'number' && Number.isFinite(item.y)
            ? { x: Math.round(item.x), y: Math.round(item.y) }
            : findNonOverlappingPosition({ x: 160, y: 120, width, height }, collectBoxes(next));
        const node: BlueprintNode = {
          ...compiled.node,
          id,
          x: pos.x,
          y: pos.y,
          rev: 1,
          cid: actor,
        };
        next.nodes[id] = node;
        results.push({
          index: i,
          op: 'create_declarative_card',
          id,
          bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
        });
        break;
      }

      case 'create_widget': {
        if (typeof item.title !== 'string' || !item.title.trim()) {
          return { ok: false, error: 'create_widget 需要非空 title', failedIndex: i };
        }
        const width = clampDim(item.width, 320, 140, 1600);
        const height = clampDim(item.height, 220, 80, 1400);
        let x = Number(item.x);
        let y = Number(item.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          const placed = findNonOverlappingPosition({ x: 120, y: 120, width, height }, collectBoxes(next));
          x = placed.x;
          y = placed.y;
        }
        const id = sanitizeId(item.id, 'agent-node', next.nodes);
        const defaultVars: Record<string, unknown> =
          item.defaultVars && typeof item.defaultVars === 'object'
            ? JSON.parse(JSON.stringify(item.defaultVars))
            : {};
        if (Array.isArray(defaultVars.contents)) {
          const contentsErr = validateBlocksSafety(defaultVars.contents);
          if (contentsErr) return { ok: false, error: contentsErr, failedIndex: i };
        }
        if (Array.isArray(item.blocks)) {
          const blockErr = validateBlocksSafety(item.blocks);
          if (blockErr) return { ok: false, error: blockErr, failedIndex: i };
          defaultVars.contents = JSON.parse(JSON.stringify(item.blocks));
        }
        if (Array.isArray(item.buttons)) {
          const btnErr = validateButtonsSafety(item.buttons);
          if (btnErr) return { ok: false, error: btnErr, failedIndex: i };
        }
        const node: BlueprintNode = {
          id,
          x: Math.round(x),
          y: Math.round(y),
          width,
          height,
          title: item.title.trim().slice(0, 120),
          body: typeof item.body === 'string' ? item.body : '',
          category: typeof item.category === 'string' ? item.category.trim().slice(0, 40) : 'Agent',
          color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : '#2563EB',
          script: typeof item.script === 'string' ? item.script : undefined,
          locked: Boolean(item.locked),
          ...(item.dataLocked !== undefined ? { dataLocked: Boolean(item.dataLocked) } : {}),
          ...(item.computeMode === 'task' || item.computeMode === 'reactive' ? { computeMode: item.computeMode } : {}),
          ...(typeof item.parentZoneId === 'string' && item.parentZoneId.trim() ? { parentZoneId: item.parentZoneId.trim() } : {}),
          ...(item.pinnedOutputs && typeof item.pinnedOutputs === 'object' ? { pinnedOutputs: JSON.parse(JSON.stringify(item.pinnedOutputs)) } : {}),
          ...(item.singleEdgePerPort !== undefined ? { singleEdgePerPort: Boolean(item.singleEdgePerPort) } : {}),
          defaultVars,
          buttons: Array.isArray(item.buttons) ? item.buttons : undefined,
          inputPorts: Array.isArray(item.inputPorts) ? item.inputPorts : undefined,
          outputPorts: Array.isArray(item.outputPorts) ? item.outputPorts : undefined,
          rev: 1,
          cid: actor,
        };
        next.nodes[id] = node;
        results.push({ index: i, op: item.op, id, bounds: { x: node.x, y: node.y, width: node.width, height: node.height } });
        break;
      }

      case 'update_widget': {
        const target = typeof item.id === 'string' ? next.nodes[item.id] : undefined;
        if (!target) {
          return { ok: false, error: `未找到控件节点：${String(item.id || '')}`, failedIndex: i };
        }
        const nextVars: Record<string, unknown> =
          item.defaultVars && typeof item.defaultVars === 'object'
            ? item.mergeVars === false
              ? JSON.parse(JSON.stringify(item.defaultVars))
              : { ...(target.defaultVars || {}), ...JSON.parse(JSON.stringify(item.defaultVars)) }
            : { ...(target.defaultVars || {}) };
        if (Array.isArray(nextVars.contents)) {
          const contentsErr = validateBlocksSafety(nextVars.contents);
          if (contentsErr) return { ok: false, error: contentsErr, failedIndex: i };
        }
        if (Array.isArray(item.blocks)) {
          const blockErr = validateBlocksSafety(item.blocks);
          if (blockErr) return { ok: false, error: blockErr, failedIndex: i };
          nextVars.contents = JSON.parse(JSON.stringify(item.blocks));
        }
        if (Array.isArray(item.buttons)) {
          const btnErr = validateButtonsSafety(item.buttons);
          if (btnErr) return { ok: false, error: btnErr, failedIndex: i };
        }
        const updated: BlueprintNode = {
          ...target,
          title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 120) : target.title,
          body: typeof item.body === 'string' ? item.body : target.body,
          category: typeof item.category === 'string' ? item.category.trim().slice(0, 40) : target.category,
          color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : target.color,
          x: Number.isFinite(Number(item.x)) ? Math.round(Number(item.x)) : target.x,
          y: Number.isFinite(Number(item.y)) ? Math.round(Number(item.y)) : target.y,
          width: item.width !== undefined ? clampDim(item.width, target.width, 140, 1600) : target.width,
          height: item.height !== undefined ? clampDim(item.height, target.height, 80, 1400) : target.height,
          script: item.script !== undefined ? item.script : target.script,
          locked: item.locked !== undefined ? Boolean(item.locked) : target.locked,
          dataLocked: item.dataLocked !== undefined ? Boolean(item.dataLocked) : target.dataLocked,
          computeMode: item.computeMode === 'task' || item.computeMode === 'reactive' ? item.computeMode : target.computeMode,
          parentZoneId: item.parentZoneId !== undefined ? (item.parentZoneId.trim() || undefined) : target.parentZoneId,
          pinnedOutputs: item.pinnedOutputs !== undefined ? JSON.parse(JSON.stringify(item.pinnedOutputs)) : target.pinnedOutputs,
          singleEdgePerPort: item.singleEdgePerPort !== undefined ? Boolean(item.singleEdgePerPort) : target.singleEdgePerPort,
          defaultVars: nextVars,
          buttons: Array.isArray(item.buttons) ? item.buttons : target.buttons,
          inputPorts: Array.isArray(item.inputPorts) ? item.inputPorts : target.inputPorts,
          outputPorts: Array.isArray(item.outputPorts) ? item.outputPorts : target.outputPorts,
          rev: (target.rev || 0) + 1,
          cid: actor,
        };
        next.nodes[target.id] = updated;
        results.push({ index: i, op: item.op, id: target.id, bounds: { x: updated.x, y: updated.y, width: updated.width, height: updated.height } });
        break;
      }

      case 'delete_widget': {
        if (typeof item.id !== 'string' || !next.nodes[item.id]) {
          return { ok: false, error: `未找到待删除控件节点：${String(item.id || '')}`, failedIndex: i };
        }
        delete next.nodes[item.id];
        for (const [eid, edge] of Object.entries(next.edges)) {
          if (edge.source === item.id || edge.target === item.id) {
            delete next.edges[eid];
          }
        }
        results.push({ index: i, op: item.op, id: item.id });
        break;
      }

      case 'create_annotation': {
        const kind: AnnotationKind = item.kind === 'image' ? 'image' : 'text';
        if (kind === 'image') {
          if (typeof item.imageUrl !== 'string' || !isSafeImageUrl(item.imageUrl)) {
            return { ok: false, error: 'create_annotation(image) 需要合法安全的 imageUrl', failedIndex: i };
          }
        }
        const width = clampDim(item.width, kind === 'image' ? 480 : 420, 80, 3200);
        const height = clampDim(item.height, kind === 'image' ? 320 : 120, 40, 2400);
        let x = Number(item.x);
        let y = Number(item.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          const placed = findNonOverlappingPosition({ x: 80, y: 80, width, height }, collectBoxes(next));
          x = placed.x;
          y = placed.y;
        }
        const id = sanitizeId(item.id, 'agent-ann', next.annotations);
        const ann: CanvasAnnotation = {
          id,
          kind,
          x: Math.round(x),
          y: Math.round(y),
          width,
          height,
          text: typeof item.text === 'string' ? item.text : '',
          fontSize: clampDim(item.fontSize, 20, 12, 96),
          color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : '#1E293B',
          bgColor: typeof item.bgColor === 'string' && item.bgColor.trim() ? item.bgColor.trim() : '#EFF6FF',
          bgOpacity:
            typeof item.bgOpacity === 'number' && Number.isFinite(item.bgOpacity)
              ? Math.max(0, Math.min(1, item.bgOpacity))
              : 0.45,
          ...(item.shape ? { shape: item.shape } : {}),
          imageUrl: kind === 'image' ? item.imageUrl : undefined,
          weight: item.weight === 'bold' ? 'bold' : 'normal',
          nonInteractive: item.nonInteractive !== false,
          ...(item.collapsed !== undefined ? { collapsed: Boolean(item.collapsed) } : {}),
          rev: 1,
          cid: actor,
        };
        next.annotations[id] = ann;
        results.push({ index: i, op: item.op, id, bounds: { x: ann.x, y: ann.y, width: ann.width, height: ann.height } });
        break;
      }

      case 'update_annotation': {
        const target = typeof item.id === 'string' ? next.annotations[item.id] : undefined;
        if (!target) {
          return { ok: false, error: `未找到背景注释层：${String(item.id || '')}`, failedIndex: i };
        }
        if (item.imageUrl !== undefined && item.imageUrl !== '' && !isSafeImageUrl(item.imageUrl)) {
          return { ok: false, error: 'update_annotation 提供的 imageUrl 不安全', failedIndex: i };
        }
        const updatedAnn: CanvasAnnotation = {
          ...target,
          text: typeof item.text === 'string' ? item.text : target.text,
          imageUrl: item.imageUrl !== undefined ? item.imageUrl : target.imageUrl,
          x: Number.isFinite(Number(item.x)) ? Math.round(Number(item.x)) : target.x,
          y: Number.isFinite(Number(item.y)) ? Math.round(Number(item.y)) : target.y,
          width: item.width !== undefined ? clampDim(item.width, target.width, 80, 3200) : target.width,
          height: item.height !== undefined ? clampDim(item.height, target.height, 40, 2400) : target.height,
          fontSize: item.fontSize !== undefined ? clampDim(item.fontSize, target.fontSize, 12, 96) : target.fontSize,
          color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : target.color,
          bgColor: typeof item.bgColor === 'string' && item.bgColor.trim() ? item.bgColor.trim() : target.bgColor,
          bgOpacity:
            typeof item.bgOpacity === 'number' && Number.isFinite(item.bgOpacity)
              ? Math.max(0, Math.min(1, item.bgOpacity))
              : target.bgOpacity,
          shape: item.shape !== undefined ? item.shape : target.shape,
          weight: item.weight !== undefined ? (item.weight === 'bold' ? 'bold' : 'normal') : target.weight,
          nonInteractive: item.nonInteractive !== undefined ? Boolean(item.nonInteractive) : target.nonInteractive,
          ...(item.collapsed !== undefined ? { collapsed: Boolean(item.collapsed) } : target.collapsed !== undefined ? { collapsed: target.collapsed } : {}),
          rev: (target.rev || 0) + 1,
          cid: actor,
        };
        next.annotations[target.id] = updatedAnn;
        results.push({ index: i, op: item.op, id: target.id, bounds: { x: updatedAnn.x, y: updatedAnn.y, width: updatedAnn.width, height: updatedAnn.height } });
        break;
      }

      case 'delete_annotation': {
        if (typeof item.id !== 'string' || !next.annotations[item.id]) {
          return { ok: false, error: `未找到待删除背景注释层：${String(item.id || '')}`, failedIndex: i };
        }
        delete next.annotations[item.id];
        results.push({ index: i, op: item.op, id: item.id });
        break;
      }

      case 'connect_edge': {
        if (!item.source || !next.nodes[item.source]) {
          return { ok: false, error: `连线起点节点不存在：${String(item.source || '')}`, failedIndex: i };
        }
        if (!item.target || !next.nodes[item.target]) {
          return { ok: false, error: `连线终点节点不存在：${String(item.target || '')}`, failedIndex: i };
        }
        const fromPort = typeof item.sourceHandle === 'string' && item.sourceHandle ? item.sourceHandle : 'out-1';
        const toPort = typeof item.targetHandle === 'string' && item.targetHandle ? item.targetHandle : 'in-1';
        const portCheck = validateSingleEdgePerPort(
          Object.values(next.edges),
          item.source,
          item.target,
          fromPort,
          toPort,
          next.nodes
        );
        if (!portCheck.ok) {
          return { ok: false, error: portCheck.reason || '控件端口已连接其他边', failedIndex: i };
        }
        const id = sanitizeId(item.id, 'agent-edge', next.edges);
        const validStrokeStyle =
          item.strokeStyle === 'solid' || item.strokeStyle === 'dashed' || item.strokeStyle === 'dotted'
            ? item.strokeStyle
            : undefined;
        const validPathType =
          item.pathType === 'smooth' || item.pathType === 'straight' || item.pathType === 'step'
            ? item.pathType
            : undefined;
        const validStrokeWidth =
          typeof item.strokeWidth === 'number' && Number.isFinite(item.strokeWidth)
            ? Math.max(1, Math.min(8, item.strokeWidth))
            : undefined;
        const edge: BlueprintEdge = {
          id,
          source: item.source,
          target: item.target,
          sourceHandle: typeof item.sourceHandle === 'string' ? item.sourceHandle : undefined,
          targetHandle: typeof item.targetHandle === 'string' ? item.targetHandle : undefined,
          name: typeof item.name === 'string' ? item.name.slice(0, 60) : undefined,
          label: typeof item.label === 'string' ? item.label.slice(0, 60) : undefined,
          color: typeof item.color === 'string' && item.color.trim() ? item.color.trim() : undefined,
          dashed: validStrokeStyle ? validStrokeStyle !== 'solid' : Boolean(item.dashed),
          ...(validStrokeStyle ? { strokeStyle: validStrokeStyle } : {}),
          ...(validStrokeWidth !== undefined ? { strokeWidth: validStrokeWidth } : {}),
          ...(validPathType ? { pathType: validPathType } : {}),
          ...(typeof item.animated === 'boolean' ? { animated: item.animated } : {}),
          bidirectional: Boolean(item.bidirectional),
          controlPoints: (() => {
            const cps = item.controlPoints ? sanitizeControlPoints(item.controlPoints) : [];
            return cps.length > 0 ? cps : undefined;
          })(),
          rev: 1,
          cid: actor,
        };
        next.edges[id] = edge;
        results.push({ index: i, op: item.op, id });
        break;
      }

      case 'delete_edge': {
        if (typeof item.id !== 'string' || !next.edges[item.id]) {
          return { ok: false, error: `未找到待删除连线：${String(item.id || '')}`, failedIndex: i };
        }
        delete next.edges[item.id];
        results.push({ index: i, op: item.op, id: item.id });
        break;
      }

      default:
        return {
          ok: false,
          error: `不支持的操作类型：${String((item as { op?: unknown }).op)}`,
          failedIndex: i,
        };
    }
  }

  next.version = (next.version || 0) + 1;
  const counts = results.reduce<Record<string, number>>((acc, r) => {
    acc[r.op] = (acc[r.op] || 0) + 1;
    return acc;
  }, {});
  const summary =
    `Agent(${actor}) 执行 ${results.length} 项操作：` +
    Object.entries(counts)
      .map(([k, v]) => `${k}×${v}`)
      .join(', ');

  return { ok: true, blueprint: next, results, summary };
}

/**
 * 供 OpenAI / Gemini / MCP Agent 直接注册的标准工具描述（JSON Schema）。
 */
export function getAgentToolSchema() {
  const portItemSchema = {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string', description: '端口唯一 ID，如 "in-1" / "out-1"' },
      label: { type: 'string', description: '可选端口显示名' },
    },
  };

  return [
    {
      name: 'atlas_inspect_room',
      description:
        `读取 Atlas Hybrid Canvas 指定房间的实时 revision、全部控件/背景/连线摘要以及 ${BUILTIN_TEMPLATES.length} 套可用模板清单（先同步 WS 内存态，避免读到陈旧快照）。`,
      parameters: {
        type: 'object',
        properties: {
          room: { type: 'string', description: '房间路径，如 "team/design"，默认 "atlas-main"' },
          full: { type: 'boolean', description: '为 true 时同时返回完整 blueprint JSON' },
        },
      },
    },
    {
      name: 'atlas_canvas_ops',
      description: [
        `在 Atlas Hybrid Canvas 指定房间内原子批量创建、修改或删除控件（支持 ${BUILTIN_TEMPLATES.length} 套内置模板与结构化 blocks 积木）、背景注释/插图与连线，支持 expectedRevision 乐观锁与 dryRun 预演。`,
        '【布局与避让】缺省 x/y 时自动调用 findNonOverlappingPosition 防重叠；显式排布请保持卡片间距 >= 40px，跨卡片连线请用 controlPoints: [{x, y}] 绕开障碍卡片。',
        '【夜间对比度】Studio Dark 夜间模式下避免深灰文字 (#1E293B) 配深色背景或纯白高反差填充；控件主题色推荐 #2563EB / #0EA5E9 / #10B981 / #F59E0B / #8B5CF6，背景注释建议浅/中色文字配合 bgOpacity: 0.15~0.35。',
        '【统一脚本契约】界面统一用 blocks 声明（自动写入 defaultVars.contents），组件通过 name/bind 读 defaultVars 参数对象。script 只处理变量与事件：on(btnId, fn) / onSubmit(inputId, fn) / emit(port, val) / broadcast(msg) / widgets.create(...) / canvas；不要再写 vars.contents。按钮放 blocks 中（type:"button"），有后端时可设 fnPath 直连 /fn，否则由统一脚本 on(id) 处理。',
      ].join('\n'),
      parameters: {
        type: 'object',
        required: ['ops'],
        properties: {
          room: { type: 'string', description: '房间路径，如 "team/design"' },
          actor: { type: 'string', description: 'Agent 标识，写入修改日志便于审计与回档' },
          summary: { type: 'string', description: '可选的人类可读变更摘要' },
          expectedRevision: {
            type: 'number',
            description: '可选乐观锁：若房间当前 revision 与此值不符则返回 409 Conflict',
          },
          dryRun: {
            type: 'boolean',
            description: '为 true 时仅校验并计算自动布局坐标，不落盘、不广播',
          },
          ops: {
            type: 'array',
            minItems: 1,
            maxItems: 50,
            items: {
              type: 'object',
              required: ['op'],
              properties: {
                op: {
                  type: 'string',
                  enum: [
                    'create_from_template',
                    'create_declarative_card',
                    'create_widget',
                    'update_widget',
                    'delete_widget',
                    'create_annotation',
                    'update_annotation',
                    'delete_annotation',
                    'connect_edge',
                    'delete_edge',
                  ],
                },
                templateId: { type: 'string', description: `create_from_template 必填：${BUILTIN_TEMPLATES.length} 套内置模板 ID（可通过 atlas_list_templates 查询）` },
                id: { type: 'string', description: '可选自定义 ID（update_*/delete_* 必填）' },
                title: { type: 'string', description: '控件标题（create_widget 必填）' },
                body: { type: 'string', description: '控件正文说明（支持换行）' },
                category: { type: 'string', description: '控件分类标签（默认 "Agent"，最长 40 字符）' },
                locked: { type: 'boolean', description: 'UI 锁：true 时禁止拖拽/缩放/删除，内部交互仍可用' },
                dataLocked: { type: 'boolean', description: '数据锁（Pin Data）：true 时冻结节点数据不被上游/轮询覆写' },
                computeMode: { type: 'string', enum: ['reactive', 'task'], description: '计算模式：reactive 即时反应传播；task 显式任务模式（上游变动仅标 stale 不自动重跑）' },
                parentZoneId: { type: 'string', description: '显式归属父容器分区 ID（绑定后即使拖动坐标也强制受该分区 ACL 约束；传空串解除绑定）' },
                pinnedOutputs: { type: 'object', description: '端口输出快照字典：配置后阻断上游穿透覆写' },
                singleEdgePerPort: {
                  type: 'boolean',
                  description: '控件单端口限连开关：默认 true（每端口最多连 1 条边）；显式设为 false 才允许单端口多连（扇出/扇入）',
                },
                inputPorts: {
                  type: 'array',
                  description: '控件输入端口定义 [{id, label?}]，默认 ["in-1"]；connect_edge 的 targetHandle 需与之匹配',
                  items: portItemSchema,
                },
                outputPorts: {
                  type: 'array',
                  description: '控件输出端口定义 [{id, label?}]，默认 ["out-1"]；connect_edge 的 sourceHandle 需与之匹配',
                  items: portItemSchema,
                },
                kind: { type: 'string', enum: ['text', 'image'], description: '背景注释类型：text（文本框/分组框）或 image（等比插图）' },
                shape: { type: 'string', enum: ['rect', 'circle'], description: '背景注释形状：rect（默认矩形）或 circle（圆形/椭圆）' },
                text: { type: 'string', description: '背景注释文本内容' },
                imageUrl: { type: 'string', description: '背景插图 URL（仅允许安全 http/https/同源路径）' },
                fontSize: { type: 'number', description: '背景注释字号（12~96，默认 20）' },
                weight: { type: 'string', enum: ['normal', 'bold'], description: '背景注释字重' },
                nonInteractive: { type: 'boolean', description: '背景注释是否点击穿透（默认 true）' },
                x: { type: 'number', description: '世界坐标 X；省略时自动防重叠避让放置' },
                y: { type: 'number', description: '世界坐标 Y；省略时自动防重叠避让放置' },
                width: { type: 'number', description: '宽度（px）：控件 140~1600，注释 80~3200' },
                height: { type: 'number', description: '高度（px）：控件 80~1400，注释 40~2400' },
                color: { type: 'string', description: '主题色/文字色（建议兼顾 Studio Dark 夜间对比度）' },
                bgColor: { type: 'string', description: '背景注释填充色' },
                bgOpacity: { type: 'number', description: '背景注释不透明度（0~1；夜间模式推荐 0.15~0.35）' },
                script: {
                  type: 'string',
                  description: '控件统一 JS 脚本：只处理变量与事件，支持 vars / on(btnId, fn) / onSubmit(inputId, fn) / emit(port, val) / broadcast(msg) / widgets.create(...) / canvas；请勿再写 vars.contents，界面用 blocks 声明 defaultVars.contents',
                },
                blocks: {
                  type: 'array',
                  description:
                    `结构化内容积木（自动写入 defaultVars.contents，无需手写 script）。每项可为单个积木对象或水平并排数组 [blockA, blockB]；当前已注册的 Cordis 控件 type: ${listRegisteredControlContractTypes().join(' | ')}（同时放行房间级自定义 Cordis 控件）。`,
                  items: {
                    description: '单个 ContentLeafBlock 对象或同一行的 ContentLeafBlock[] 数组',
                  },
                },
                buttons: {
                  type: 'array',
                  description: '已废弃的旧按钮入口（仅兼容读取）；新卡片请把按钮放进 blocks（type:"button"），配置 fnPath 直连 /fn，或在统一脚本中写 on(id) 处理点击',
                },
                defaultVars: { type: 'object', description: '控件默认变量键值表（供 blocks 绑定与 script 访问）' },
                mergeVars: { type: 'boolean', description: 'update_widget 专用：默认 true 浅合并 defaultVars，设为 false 整体替换' },
                source: { type: 'string', description: 'connect_edge 必填：起点控件节点 ID' },
                target: { type: 'string', description: 'connect_edge 必填：终点控件节点 ID' },
                sourceHandle: { type: 'string', description: 'connect_edge 起点端口 ID（默认 "out-1"）' },
                targetHandle: { type: 'string', description: 'connect_edge 终点端口 ID（默认 "in-1"）' },
                label: { type: 'string', description: 'connect_edge 连线显示标签（最长 60 字符）' },
                name: { type: 'string', description: 'connect_edge 语义数据通道短变量名（最长 60 字符，如上游 emit/set 同步给下游端口）' },
                dashed: { type: 'boolean', description: 'connect_edge 是否虚线（当未指定 strokeStyle 时生效）' },
                strokeStyle: { type: 'string', enum: ['solid', 'dashed', 'dotted'], description: 'connect_edge 线型（优先级高于 dashed）' },
                strokeWidth: { type: 'number', description: 'connect_edge 线宽（1~8 px）' },
                pathType: { type: 'string', enum: ['smooth', 'straight', 'step'], description: 'connect_edge 路径类型' },
                animated: { type: 'boolean', description: 'connect_edge 是否开启流动动画' },
                bidirectional: { type: 'boolean', description: 'connect_edge 是否单线双向连线（双头箭头）' },
                controlPoints: {
                  type: 'array',
                  description: 'connect_edge 可选连线控制点数组 [{x, y}]，按顺序平滑绕过卡片实现避让（最多 12 个）',
                  items: {
                    type: 'object',
                    required: ['x', 'y'],
                    properties: {
                      x: { type: 'number' },
                      y: { type: 'number' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  ];
}
