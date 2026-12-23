import type { ZoneAccessFlags, ZoneAclPolicy } from './types';
/**
 * @file boundarySchemas.ts
 * @description 零外部依赖的集中式边界 Schema 解析器（Single Source of Truth）。
 *
 * 覆盖系统四大外部数据边界：
 * 1. WebSocket 协同/RPC 帧（server/roomServer.ts）：parseWireMessage / parseBinaryRpcMeta / isVersionedRecord
 * 2. 磁盘持久化反序列化（server/fileStore.ts）：parsePersistedBlueprintFile / parsePersistedHistoryList
 * 3. Agent Ops HTTP/MCP 声明式操作（src/core/agentOps.ts）：parseAgentOperation
 * 4. 远端/外部蓝图 JSON 载荷（src/core/remoteBlueprint.ts）：parseRemoteBlueprintEnvelope
 *
 * 以及语义 Branded Types 边界构造器：parseNodeId / parseEdgeId / parseClientId。
 * 所有未信任数据在唯一边界一次解析收窄，下游内部逻辑无需重复做 typeof 兜底或 `as` 强转。
 */

import type {
  AnnotationKind,
  ClientId,
  ContentFlowItem,
  EdgeId,
  EdgePathType,
  EdgeStrokeStyle,
  NodeId,
  NodePortSpec,
  WidgetButtonSpec,
} from './types';

// ── 基础运行时守卫与安全原语 ─────────────────────────────────────────────────

export const BLOCKED_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
]);

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function sanitizePlainRecord(raw: unknown): Record<string, unknown> {
  if (!isPlainRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k || BLOCKED_OBJECT_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

function readOptionalString(rec: Record<string, unknown>, key: string): string | undefined {
  const v = rec[key];
  return typeof v === 'string' ? v : undefined;
}

function readOptionalNumber(rec: Record<string, unknown>, key: string): number | undefined {
  const v = rec[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function readOptionalBoolean(rec: Record<string, unknown>, key: string): boolean | undefined {
  const v = rec[key];
  return typeof v === 'boolean' ? v : undefined;
}

function readOptionalStringMap(raw: unknown): Record<string, string> | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k || BLOCKED_OBJECT_KEYS.has(k)) continue;
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

// ── 语义 Branded ID 边界构造器 ───────────────────────────────────────────────

const MAX_ENTITY_ID_LEN = 200;

function parseBoundedId(raw: unknown, maxLen = MAX_ENTITY_ID_LEN): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  if (BLOCKED_OBJECT_KEYS.has(trimmed)) return null;
  return trimmed;
}

/** 边界构造器：仅合法的非空节点 ID 字符串可升级为 NodeId。 */
export function parseNodeId(raw: unknown): NodeId | null {
  const id = parseBoundedId(raw);
  return id !== null ? (id as NodeId) : null;
}

/** 边界构造器：仅合法的非空连线 ID 字符串可升级为 EdgeId。 */
export function parseEdgeId(raw: unknown): EdgeId | null {
  const id = parseBoundedId(raw);
  return id !== null ? (id as EdgeId) : null;
}

/** 边界构造器：仅合法的非空客户端 ID 字符串可升级为 ClientId。 */
export function parseClientId(raw: unknown, maxLen = 100): ClientId | null {
  const id = parseBoundedId(raw, maxLen);
  return id !== null ? (id as ClientId) : null;
}

// ── 边界 1：WebSocket 协同 / RPC 线协议帧 ────────────────────────────────────

export interface VersionedRecord {
  id: string;
  rev: number;
  cid: string;
  fieldRevs?: Record<string, { rev: number; cid: string }>;
  [k: string]: unknown;
}

export type RpcRequestFrame = {
  t: 'rpc_req';
  id: string;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
  rawBody?: Uint8Array;
  bodyEncoding?: 'text' | 'base64' | 'binary';
  clientIp?: string;
};

export type RpcResponseFrame = {
  t: 'rpc_res';
  id: string;
  status: number;
  headers: Record<string, string>;
  body: string;
  rawBody?: Uint8Array;
  bodyEncoding: 'text' | 'base64' | 'binary';
};

export type ParsedWireMessage =
  | { t: 'hello'; room?: string; cid?: string }
  | { t: 'state'; blueprint: Record<string, unknown> }
  | { t: 'upsert_node'; node: VersionedRecord }
  | { t: 'delete_node'; id: string; rev?: number; cid?: string }
  | { t: 'upsert_ann'; annotation: VersionedRecord }
  | { t: 'delete_ann'; id: string; rev?: number; cid?: string }
  | { t: 'upsert_edge'; edge: VersionedRecord }
  | { t: 'delete_edge'; id: string; rev?: number; cid?: string }
  | { t: 'focus_node'; nodeId: string | null }
  | { t: 'rtc_offer'; from?: string; to: string; sdp: unknown }
  | { t: 'rtc_answer'; from?: string; to: string; sdp: unknown }
  | { t: 'rtc_ice'; from?: string; to: string; candidate: unknown }
  | RpcRequestFrame;

export type ParseWireMessageResult =
  | { ok: true; message: ParsedWireMessage }
  | { ok: false; error: string };

const DEFAULT_MAX_STRING_FIELD = 512 * 1024;
const DEFAULT_MAX_RECORD_BYTES = DEFAULT_MAX_STRING_FIELD;

export function isVersionedRecord(
  value: unknown,
  maxStringField = DEFAULT_MAX_STRING_FIELD,
  maxRecordBytes = DEFAULT_MAX_RECORD_BYTES
): value is VersionedRecord {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.id !== 'string' ||
    value.id.length === 0 ||
    value.id.length > MAX_ENTITY_ID_LEN ||
    BLOCKED_OBJECT_KEYS.has(value.id)
  ) {
    return false;
  }
  if (typeof value.rev !== 'number' || !Number.isFinite(value.rev)) return false;
  if (typeof value.cid !== 'string' || value.cid.length > MAX_ENTITY_ID_LEN) return false;
  for (const v of Object.values(value)) {
    if (typeof v === 'string' && v.length > maxStringField) return false;
  }
  try {
    const serialized = JSON.stringify(value);
    if (!serialized || new TextEncoder().encode(serialized).byteLength > maxRecordBytes) return false;
  } catch {
    return false;
  }
  return true;
}

function parseBodyEncoding(raw: unknown): 'text' | 'base64' | 'binary' | undefined {
  if (raw === 'text' || raw === 'base64' || raw === 'binary') return raw;
  return undefined;
}

export function parseWireMessage(raw: unknown): ParseWireMessageResult {
  if (!isPlainRecord(raw) || typeof raw.t !== 'string') {
    return { ok: false, error: '缺少消息类型 t' };
  }

  switch (raw.t) {
    case 'hello':
      return {
        ok: true,
        message: {
          t: 'hello',
          room: readOptionalString(raw, 'room'),
          cid: readOptionalString(raw, 'cid'),
        },
      };

    case 'state': {
      if (!isPlainRecord(raw.blueprint)) {
        return { ok: false, error: 'state 缺少 blueprint' };
      }
      return { ok: true, message: { t: 'state', blueprint: raw.blueprint } };
    }

    case 'upsert_node': {
      if (!isVersionedRecord(raw.node)) {
        return { ok: false, error: 'node 字段不合法' };
      }
      return { ok: true, message: { t: 'upsert_node', node: raw.node } };
    }

    case 'upsert_ann': {
      if (!isVersionedRecord(raw.annotation)) {
        return { ok: false, error: 'annotation 字段不合法' };
      }
      return { ok: true, message: { t: 'upsert_ann', annotation: raw.annotation } };
    }

    case 'upsert_edge': {
      if (!isVersionedRecord(raw.edge)) {
        return { ok: false, error: 'edge 字段不合法' };
      }
      return { ok: true, message: { t: 'upsert_edge', edge: raw.edge } };
    }

    case 'delete_node':
    case 'delete_ann':
    case 'delete_edge': {
      if (
        typeof raw.id !== 'string' ||
        raw.id.length === 0 ||
        raw.id.length > MAX_ENTITY_ID_LEN ||
        BLOCKED_OBJECT_KEYS.has(raw.id)
      ) {
        return { ok: false, error: 'delete id 不合法' };
      }
      return {
        ok: true,
        message: {
          t: raw.t,
          id: raw.id,
          rev: readOptionalNumber(raw, 'rev'),
          cid: readOptionalString(raw, 'cid'),
        },
      };
    }

    case 'rtc_offer':
    case 'rtc_answer': {
      return {
        ok: true,
        message: {
          t: raw.t,
          from: readOptionalString(raw, 'from'),
          to: typeof raw.to === 'string' ? raw.to : '',
          sdp: raw.sdp,
        },
      };
    }

    case 'focus_node': {
      const nodeId =
        raw.nodeId === null || raw.nodeId === undefined || raw.nodeId === ''
          ? null
          : String(raw.nodeId).slice(0, MAX_ENTITY_ID_LEN);
      return { ok: true, message: { t: 'focus_node', nodeId } };
    }

    case 'rtc_ice': {
      return {
        ok: true,
        message: {
          t: 'rtc_ice',
          from: readOptionalString(raw, 'from'),
          to: typeof raw.to === 'string' ? raw.to : '',
          candidate: raw.candidate,
        },
      };
    }

    case 'rpc_req': {
      if (typeof raw.id !== 'string' || !raw.id) {
        return { ok: false, error: 'rpc_req 缺少 id' };
      }
      return {
        ok: true,
        message: {
          t: 'rpc_req',
          id: raw.id,
          method: typeof raw.method === 'string' && raw.method ? raw.method : 'GET',
          path: typeof raw.path === 'string' && raw.path ? raw.path : '/',
          headers: readOptionalStringMap(raw.headers),
          body: readOptionalString(raw, 'body'),
          bodyEncoding: parseBodyEncoding(raw.bodyEncoding),
        },
      };
    }

    default:
      return { ok: false, error: `未知消息类型：${raw.t}` };
  }
}

export function parseBinaryRpcMeta(
  meta: unknown,
  payload: Uint8Array,
  clientIp: string
): { ok: true; frame: RpcRequestFrame } | { ok: false; error: string } {
  if (!isPlainRecord(meta) || meta.t !== 'rpc_req') {
    return { ok: false, error: '二进制 RPC 帧格式无效' };
  }
  const id = typeof meta.id === 'string' ? meta.id : '';
  if (!id) {
    return { ok: false, error: 'rpc_req 缺少 id' };
  }
  return {
    ok: true,
    frame: {
      t: 'rpc_req',
      id,
      method: typeof meta.method === 'string' && meta.method ? meta.method : 'GET',
      path: typeof meta.path === 'string' && meta.path ? meta.path : '/',
      headers: readOptionalStringMap(meta.headers),
      rawBody: payload,
      bodyEncoding: 'binary',
      clientIp,
    },
  };
}

// ── 边界 2：磁盘持久化快照与修改历史 ─────────────────────────────────────────

export type RoomHistoryAction = 'publish' | 'collab' | 'rollback' | 'agent';

export interface RoomHistoryMeta {
  version: number;
  ts: number;
  action: RoomHistoryAction;
  actor: string;
  summary: string;
}

export interface RoomHistoryEntry extends RoomHistoryMeta {
  blueprint: unknown;
}

export interface PersistedBlueprintFile {
  roomPath?: string;
  revision: number;
  blueprint: unknown;
  updatedAt: number;
}

const VALID_HISTORY_ACTIONS: ReadonlySet<string> = new Set([
  'publish',
  'collab',
  'rollback',
  'agent',
]);

function isRoomHistoryAction(raw: unknown): raw is RoomHistoryAction {
  return typeof raw === 'string' && VALID_HISTORY_ACTIONS.has(raw);
}

export function parsePersistedBlueprintFile(raw: unknown): PersistedBlueprintFile | null {
  if (!isPlainRecord(raw)) return null;
  const revNum = toFiniteNumber(raw.revision);
  const revision = revNum !== null && revNum >= 1 ? Math.trunc(revNum) : 1;
  const updatedAtNum = toFiniteNumber(raw.updatedAt);
  const roomPath =
    typeof raw.roomPath === 'string' && raw.roomPath.trim() ? raw.roomPath.trim() : undefined;
  return {
    roomPath,
    revision,
    blueprint: raw.blueprint,
    updatedAt: updatedAtNum !== null && updatedAtNum >= 0 ? updatedAtNum : 0,
  };
}

export function parsePersistedHistoryList(raw: unknown, maxEntries = 50): RoomHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: RoomHistoryEntry[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    if (typeof item.version !== 'number' || !Number.isFinite(item.version)) continue;
    if (typeof item.ts !== 'number' || !Number.isFinite(item.ts)) continue;
    entries.push({
      version: Math.trunc(item.version),
      ts: item.ts,
      action: isRoomHistoryAction(item.action) ? item.action : 'collab',
      actor: typeof item.actor === 'string' ? item.actor.slice(0, 80) : 'system',
      summary: typeof item.summary === 'string' ? item.summary.slice(0, 120) : '',
      blueprint: item.blueprint,
    });
  }
  return entries.length > maxEntries ? entries.slice(-maxEntries) : entries;
}

// ── 边界 3：Agent Ops HTTP/MCP 声明式操作 ────────────────────────────────────

export interface CreateFromTemplateOp {
  op: 'create_from_template';
  templateId: string;
  id?: string;
  title?: string;
  body?: string;
  text?: string;
  imageUrl?: string;
  color?: string;
  bgColor?: string;
  bgOpacity?: number;
  shape?: 'rect' | 'circle';
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  defaultVars?: Record<string, unknown>;
}

export interface CreateWidgetOp {
  op: 'create_widget';
  id?: string;
  title: string;
  body?: string;
  category?: string;
  color?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  script?: string;
  locked?: boolean;
  dataLocked?: boolean;
  computeMode?: 'reactive' | 'task';
  parentZoneId?: string;
  pinnedOutputs?: Record<string, unknown>;
  singleEdgePerPort?: boolean;
  defaultVars?: Record<string, unknown>;
  /** 可选：直接传入结构化内容积木（自动写入 defaultVars.contents，无需手写脚本） */
  blocks?: ContentFlowItem[];
  buttons?: WidgetButtonSpec[];
  inputPorts?: NodePortSpec[];
  outputPorts?: NodePortSpec[];
}

export interface UpdateWidgetOp {
  op: 'update_widget';
  id: string;
  title?: string;
  body?: string;
  category?: string;
  color?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  script?: string;
  locked?: boolean;
  dataLocked?: boolean;
  computeMode?: 'reactive' | 'task';
  parentZoneId?: string;
  pinnedOutputs?: Record<string, unknown>;
  singleEdgePerPort?: boolean;
  defaultVars?: Record<string, unknown>;
  /** 默认 true：浅合并 defaultVars；设为 false 则整体替换 */
  mergeVars?: boolean;
  blocks?: ContentFlowItem[];
  buttons?: WidgetButtonSpec[];
  inputPorts?: NodePortSpec[];
  outputPorts?: NodePortSpec[];
}

export interface DeleteWidgetOp {
  op: 'delete_widget';
  id: string;
}

export interface CreateAnnotationOp {
  op: 'create_annotation';
  id?: string;
  kind?: AnnotationKind;
  text?: string;
  imageUrl?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fontSize?: number;
  color?: string;
  bgColor?: string;
  bgOpacity?: number;
  shape?: 'rect' | 'circle';
  weight?: 'normal' | 'bold';
  nonInteractive?: boolean;
  acl?: ZoneAclPolicy;
  collapsed?: boolean;
}

export interface UpdateAnnotationOp {
  op: 'update_annotation';
  id: string;
  text?: string;
  imageUrl?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  fontSize?: number;
  color?: string;
  bgColor?: string;
  bgOpacity?: number;
  shape?: 'rect' | 'circle';
  weight?: 'normal' | 'bold';
  nonInteractive?: boolean;
  acl?: ZoneAclPolicy;
  collapsed?: boolean;
}

export interface DeleteAnnotationOp {
  op: 'delete_annotation';
  id: string;
}

export interface ConnectEdgeOp {
  op: 'connect_edge';
  id?: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  name?: string;
  label?: string;
  color?: string;
  dashed?: boolean;
  strokeStyle?: EdgeStrokeStyle;
  strokeWidth?: number;
  pathType?: EdgePathType;
  animated?: boolean;
  bidirectional?: boolean;
  controlPoints?: Array<{ x: number; y: number }>;
}

export interface CreateDeclarativeCardOp {
  op: 'create_declarative_card';
  id?: string;
  presetId?: string;
  spec?: Record<string, unknown>;
  x?: number;
  y?: number;
}

export interface DeleteEdgeOp {
  op: 'delete_edge';
  id: string;
}

export type AgentOperation =
  | CreateFromTemplateOp
  | CreateDeclarativeCardOp
  | CreateWidgetOp
  | UpdateWidgetOp
  | DeleteWidgetOp
  | CreateAnnotationOp
  | UpdateAnnotationOp
  | DeleteAnnotationOp
  | ConnectEdgeOp
  | DeleteEdgeOp;

export type ParseAgentOpResult =
  | { ok: true; op: AgentOperation }
  | { ok: false; error: string };

function readOptionalPorts(raw: unknown): NodePortSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NodePortSpec[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || typeof item.id !== 'string') continue;
    out.push({
      id: item.id,
      label: typeof item.label === 'string' ? item.label : undefined,
    });
  }
  return out;
}

function readOptionalButtons(raw: unknown): WidgetButtonSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: WidgetButtonSpec[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || typeof item.id !== 'string' || typeof item.label !== 'string') {
      continue;
    }
    const actionType = item.actionType === 'proxy_http' ? 'proxy_http' : 'script';
    const variant =
      item.variant === 'primary' ||
      item.variant === 'secondary' ||
      item.variant === 'success' ||
      item.variant === 'danger'
        ? item.variant
        : undefined;
    const proxyMethod = item.proxyMethod === 'POST' ? 'POST' : item.proxyMethod === 'GET' ? 'GET' : undefined;
    out.push({
      id: item.id,
      label: item.label,
      variant,
      actionType,
      code: readOptionalString(item, 'code'),
      proxyUrl: readOptionalString(item, 'proxyUrl'),
      proxyMethod,
      proxyBody: readOptionalString(item, 'proxyBody'),
      useProxy: readOptionalBoolean(item, 'useProxy'),
    });
  }
  return out;
}

function readOptionalControlPoints(raw: unknown): Array<{ x: number; y: number }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Array<{ x: number; y: number }> = [];
  for (const pt of raw) {
    if (!isPlainRecord(pt)) continue;
    const x = toFiniteNumber(pt.x);
    const y = toFiniteNumber(pt.y);
    if (x !== null && y !== null) out.push({ x, y });
  }
  return out;
}

function readAnnotationKind(raw: unknown): AnnotationKind | undefined {
  return raw === 'text' || raw === 'image' ? raw : undefined;
}

function readAnnotationShape(raw: unknown): 'rect' | 'circle' | undefined {
  return raw === 'rect' || raw === 'circle' ? raw : undefined;
}

function readOptionalZoneAcl(raw: unknown): ZoneAclPolicy | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const readFlags = (v: unknown): ZoneAccessFlags | undefined => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const f = v as Record<string, unknown>;
    const out: ZoneAccessFlags = {};
    if (typeof f.read === 'boolean') out.read = f.read;
    if (typeof f.write === 'boolean') out.write = f.write;
    if (typeof f.run === 'boolean') out.run = f.run;
    return Object.keys(out).length > 0 ? out : undefined;
  };
  const policy: ZoneAclPolicy = {};
  const def = readFlags(obj.default);
  if (def) policy.default = def;
  if (obj.users && typeof obj.users === 'object' && !Array.isArray(obj.users)) {
    const users: Record<string, ZoneAccessFlags> = {};
    for (const [k, v] of Object.entries(obj.users as Record<string, unknown>)) {
      if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const flags = readFlags(v);
      if (flags) users[k.slice(0, 64)] = flags;
    }
    if (Object.keys(users).length > 0) policy.users = users;
  }
  return policy.default || policy.users ? policy : undefined;
}

function readAnnotationWeight(raw: unknown): 'normal' | 'bold' | undefined {
  return raw === 'normal' || raw === 'bold' ? raw : undefined;
}

function readEdgeStrokeStyle(raw: unknown): EdgeStrokeStyle | undefined {
  return raw === 'solid' || raw === 'dashed' || raw === 'dotted' ? raw : undefined;
}

function readEdgePathType(raw: unknown): EdgePathType | undefined {
  return raw === 'smooth' || raw === 'step' || raw === 'straight' ? raw : undefined;
}

export function parseAgentOperation(raw: unknown, index = 0): ParseAgentOpResult {
  if (!isPlainRecord(raw) || typeof raw.op !== 'string') {
    return { ok: false, error: `第 ${index} 条操作缺少合法的 op 字段` };
  }

  const defaultVars = isPlainRecord(raw.defaultVars) ? sanitizePlainRecord(raw.defaultVars) : undefined;
  const pinnedOutputs = isPlainRecord(raw.pinnedOutputs) ? sanitizePlainRecord(raw.pinnedOutputs) : undefined;
  const computeMode = raw.computeMode === 'task' || raw.computeMode === 'reactive' ? raw.computeMode : undefined;
  const parentZoneId = typeof raw.parentZoneId === 'string' ? raw.parentZoneId.trim().slice(0, 128) : undefined;
  // blocks 保留结构数组，交由 agentOps.ts 内 validateBlocksSafety() 做逐积木 URL/协议安全审计
  const blocks = Array.isArray(raw.blocks) ? (raw.blocks as ContentFlowItem[]) : undefined;

  switch (raw.op) {
    case 'create_from_template':
      return {
        ok: true,
        op: {
          op: 'create_from_template',
          templateId: typeof raw.templateId === 'string' ? raw.templateId : '',
          id: readOptionalString(raw, 'id'),
          title: readOptionalString(raw, 'title'),
          body: readOptionalString(raw, 'body'),
          text: readOptionalString(raw, 'text'),
          imageUrl: readOptionalString(raw, 'imageUrl'),
          color: readOptionalString(raw, 'color'),
          bgColor: readOptionalString(raw, 'bgColor'),
          bgOpacity: readOptionalNumber(raw, 'bgOpacity'),
          shape: readAnnotationShape(raw.shape),
          x: readOptionalNumber(raw, 'x'),
          y: readOptionalNumber(raw, 'y'),
          width: readOptionalNumber(raw, 'width'),
          height: readOptionalNumber(raw, 'height'),
          defaultVars,
        },
      };

    case 'create_declarative_card':
      return {
        ok: true,
        op: {
          op: 'create_declarative_card',
          id: readOptionalString(raw, 'id'),
          presetId: readOptionalString(raw, 'presetId'),
          spec: isPlainRecord(raw.spec) ? raw.spec : undefined,
          x: readOptionalNumber(raw, 'x'),
          y: readOptionalNumber(raw, 'y'),
        },
      };

    case 'create_widget':
      return {
        ok: true,
        op: {
          op: 'create_widget',
          id: readOptionalString(raw, 'id'),
          title: typeof raw.title === 'string' ? raw.title : '',
          body: readOptionalString(raw, 'body'),
          category: readOptionalString(raw, 'category'),
          color: readOptionalString(raw, 'color'),
          x: readOptionalNumber(raw, 'x'),
          y: readOptionalNumber(raw, 'y'),
          width: readOptionalNumber(raw, 'width'),
          height: readOptionalNumber(raw, 'height'),
          script: readOptionalString(raw, 'script'),
          locked: readOptionalBoolean(raw, 'locked'),
          dataLocked: readOptionalBoolean(raw, 'dataLocked'),
          computeMode,
          parentZoneId,
          pinnedOutputs,
          singleEdgePerPort: readOptionalBoolean(raw, 'singleEdgePerPort'),
          defaultVars,
          blocks,
          buttons: readOptionalButtons(raw.buttons),
          inputPorts: readOptionalPorts(raw.inputPorts),
          outputPorts: readOptionalPorts(raw.outputPorts),
        },
      };

    case 'update_widget':
      return {
        ok: true,
        op: {
          op: 'update_widget',
          id: typeof raw.id === 'string' ? raw.id : '',
          title: readOptionalString(raw, 'title'),
          body: readOptionalString(raw, 'body'),
          category: readOptionalString(raw, 'category'),
          color: readOptionalString(raw, 'color'),
          x: readOptionalNumber(raw, 'x'),
          y: readOptionalNumber(raw, 'y'),
          width: readOptionalNumber(raw, 'width'),
          height: readOptionalNumber(raw, 'height'),
          script: readOptionalString(raw, 'script'),
          locked: readOptionalBoolean(raw, 'locked'),
          dataLocked: readOptionalBoolean(raw, 'dataLocked'),
          computeMode,
          parentZoneId,
          pinnedOutputs,
          singleEdgePerPort: readOptionalBoolean(raw, 'singleEdgePerPort'),
          defaultVars,
          mergeVars: readOptionalBoolean(raw, 'mergeVars'),
          blocks,
          buttons: readOptionalButtons(raw.buttons),
          inputPorts: readOptionalPorts(raw.inputPorts),
          outputPorts: readOptionalPorts(raw.outputPorts),
        },
      };

    case 'delete_widget':
      return {
        ok: true,
        op: {
          op: 'delete_widget',
          id: typeof raw.id === 'string' ? raw.id : '',
        },
      };

    case 'create_annotation':
      return {
        ok: true,
        op: {
          op: 'create_annotation',
          id: readOptionalString(raw, 'id'),
          kind: readAnnotationKind(raw.kind),
          text: readOptionalString(raw, 'text'),
          imageUrl: readOptionalString(raw, 'imageUrl'),
          x: readOptionalNumber(raw, 'x'),
          y: readOptionalNumber(raw, 'y'),
          width: readOptionalNumber(raw, 'width'),
          height: readOptionalNumber(raw, 'height'),
          fontSize: readOptionalNumber(raw, 'fontSize'),
          color: readOptionalString(raw, 'color'),
          bgColor: readOptionalString(raw, 'bgColor'),
          bgOpacity: readOptionalNumber(raw, 'bgOpacity'),
          shape: readAnnotationShape(raw.shape),
          weight: readAnnotationWeight(raw.weight),
          nonInteractive: readOptionalBoolean(raw, 'nonInteractive'),
          acl: readOptionalZoneAcl(raw.acl),
          collapsed: readOptionalBoolean(raw, 'collapsed'),
        },
      };

    case 'update_annotation':
      return {
        ok: true,
        op: {
          op: 'update_annotation',
          id: typeof raw.id === 'string' ? raw.id : '',
          text: readOptionalString(raw, 'text'),
          imageUrl: readOptionalString(raw, 'imageUrl'),
          x: readOptionalNumber(raw, 'x'),
          y: readOptionalNumber(raw, 'y'),
          width: readOptionalNumber(raw, 'width'),
          height: readOptionalNumber(raw, 'height'),
          fontSize: readOptionalNumber(raw, 'fontSize'),
          color: readOptionalString(raw, 'color'),
          bgColor: readOptionalString(raw, 'bgColor'),
          bgOpacity: readOptionalNumber(raw, 'bgOpacity'),
          shape: readAnnotationShape(raw.shape),
          weight: readAnnotationWeight(raw.weight),
          nonInteractive: readOptionalBoolean(raw, 'nonInteractive'),
          acl: readOptionalZoneAcl(raw.acl),
          collapsed: readOptionalBoolean(raw, 'collapsed'),
        },
      };

    case 'delete_annotation':
      return {
        ok: true,
        op: {
          op: 'delete_annotation',
          id: typeof raw.id === 'string' ? raw.id : '',
        },
      };

    case 'connect_edge':
      return {
        ok: true,
        op: {
          op: 'connect_edge',
          id: readOptionalString(raw, 'id'),
          source: typeof raw.source === 'string' ? raw.source : '',
          target: typeof raw.target === 'string' ? raw.target : '',
          sourceHandle: readOptionalString(raw, 'sourceHandle'),
          targetHandle: readOptionalString(raw, 'targetHandle'),
          name: readOptionalString(raw, 'name'),
          label: readOptionalString(raw, 'label'),
          color: readOptionalString(raw, 'color'),
          dashed: readOptionalBoolean(raw, 'dashed'),
          strokeStyle: readEdgeStrokeStyle(raw.strokeStyle),
          strokeWidth: readOptionalNumber(raw, 'strokeWidth'),
          pathType: readEdgePathType(raw.pathType),
          animated: readOptionalBoolean(raw, 'animated'),
          bidirectional: readOptionalBoolean(raw, 'bidirectional'),
          controlPoints: readOptionalControlPoints(raw.controlPoints),
        },
      };

    case 'delete_edge':
      return {
        ok: true,
        op: {
          op: 'delete_edge',
          id: typeof raw.id === 'string' ? raw.id : '',
        },
      };

    default:
      return { ok: false, error: `不支持的操作类型：${raw.op}` };
  }
}

// ── 边界 4：远端 / 外部蓝图 JSON 信封 ────────────────────────────────────────

export interface ParsedRoomCordisPluginEntry {
  name: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
}

export interface ParsedBlueprintEnvelope {
  version: number;
  chunkSize: number;
  nodes: Record<string, Record<string, unknown>>;
  annotations: Record<string, Record<string, unknown>>;
  edges: Record<string, Record<string, unknown>>;
  cordisPlugins?: ParsedRoomCordisPluginEntry[];
}

export type ParseBlueprintEnvelopeResult =
  | { ok: true; envelope: ParsedBlueprintEnvelope }
  | { ok: false; reason: string };

function sanitizeEntityRecordMap(raw: unknown): Record<string, Record<string, unknown>> {
  if (!isPlainRecord(raw)) return {};
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k || BLOCKED_OBJECT_KEYS.has(k)) continue;
    if (!isPlainRecord(v)) continue;
    out[k] = sanitizePlainRecord(v);
  }
  return out;
}

export function parseRemoteBlueprintEnvelope(raw: unknown): ParseBlueprintEnvelopeResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, reason: '蓝图内容不是合法的 JSON 对象' };
  }
  if (!isPlainRecord(raw.nodes)) {
    return { ok: false, reason: '蓝图 JSON 缺少有效的 nodes 对象' };
  }
  const versionNum = toFiniteNumber(raw.version);
  const chunkSizeNum = toFiniteNumber(raw.chunkSize);
  const cordisPlugins: ParsedRoomCordisPluginEntry[] = [];
  if (Array.isArray(raw.cordisPlugins)) {
    for (const item of raw.cordisPlugins.slice(0, 64)) {
      if (!isPlainRecord(item)) continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      if (!name) continue;
      const entry: ParsedRoomCordisPluginEntry = { name };
      if (typeof item.enabled === 'boolean') entry.enabled = item.enabled;
      if (isPlainRecord(item.config)) entry.config = sanitizePlainRecord(item.config);
      cordisPlugins.push(entry);
    }
  }
  return {
    ok: true,
    envelope: {
      version: versionNum && versionNum > 0 ? Math.floor(versionNum) : 1,
      chunkSize: chunkSizeNum && chunkSizeNum >= 64 ? Math.floor(chunkSizeNum) : 512,
      nodes: sanitizeEntityRecordMap(raw.nodes),
      annotations: sanitizeEntityRecordMap(raw.annotations),
      edges: sanitizeEntityRecordMap(raw.edges),
      ...(cordisPlugins.length > 0 ? { cordisPlugins } : {}),
    },
  };
}
