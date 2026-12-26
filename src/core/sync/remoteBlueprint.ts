/**
 * @file remoteBlueprint.ts
 * @description 远端蓝图 URL 解析、白名单校验、载荷标准化与安全拉取（纯模块，无 DOM / React 依赖）。
 * 用于支持 `?blueprint=https://raw.githubusercontent.com/...` 场景（v143 起直接信任自定义 JS）。
 */

import type { BaseBlueprint, BlueprintEdge, BlueprintNode, CanvasAnnotation } from '../types';
import {
  parseRemoteBlueprintEnvelope,
  sanitizePlainRecord,
  toFiniteNumber,
} from '../boundarySchemas';
import { resolveNodeContents } from '../nodeContents';

export const DEFAULT_BLUEPRINT_ALLOWED_HOSTS: readonly string[] = [
  'raw.githubusercontent.com',
  'gist.githubusercontent.com',
];

export const MAX_REMOTE_BLUEPRINT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_REMOTE_BLUEPRINT_TIMEOUT_MS = 15_000;

export interface BlueprintExecutableScriptSummary {
  nodeScriptCount: number;
  buttonScriptCount: number;
  totalCount: number;
  preview: string;
}

/**
 * 统计外部蓝图里会执行的脚本数量（节点 script 与按钮 actionType=script 且含 code/fnPath）。
 * 用于导入确认窗：外部蓝图脚本在 unrestricted 模式下拥有完整页面权限，必须先经用户确认。
 */
export function summarizeBlueprintExecutableScripts(blueprint: BaseBlueprint): BlueprintExecutableScriptSummary {
  let nodeScriptCount = 0;
  let buttonScriptCount = 0;
  let preview = '';
  for (const node of Object.values(blueprint.nodes ?? {})) {
    if (typeof node.script === 'string' && node.script.trim()) {
      nodeScriptCount += 1;
      if (!preview) preview = node.script.trim().replace(/\s+/g, ' ').slice(0, 160);
    }
    const seenButtonKeys = new Set<string>();
    const scanButtonBlocks = (items: unknown) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (Array.isArray(item)) {
          scanButtonBlocks(item);
          continue;
        }
        if (!item || typeof item !== 'object') continue;
        const block = item as Record<string, unknown>;
        if (block.type === 'button' && (block.fnPath || block.autoRunOnChange)) {
          const key = block.id !== undefined ? `id:${String(block.id)}` : '';
          if (key && seenButtonKeys.has(key)) continue;
          if (key) seenButtonKeys.add(key);
          buttonScriptCount += 1;
        }
      }
    };
    if (Array.isArray(node.defaultVars?.contents) || Array.isArray((node as any).effectiveVars?.contents)) {
      scanButtonBlocks(resolveNodeContents(node as any));
    }
    // 旧 buttons 即使节点已有声明式 contents 也必须在导入前计入，
    // 因为 normalizeLegacyNodeModel 会把其中的内联 code 合并进统一脚本。
    for (const btn of node.buttons ?? []) {
      if (btn.actionType === 'script' && (btn.code?.trim() || btn.fnPath?.trim())) {
        const key = `id:${String(btn.id ?? '')}`;
        if (seenButtonKeys.has(key)) continue;
        seenButtonKeys.add(key);
        buttonScriptCount += 1;
        if (!preview && btn.code?.trim()) preview = btn.code.trim().replace(/\s+/g, ' ').slice(0, 160);
      }
    }
  }
  return {
    nodeScriptCount,
    buttonScriptCount,
    totalCount: nodeScriptCount + buttonScriptCount,
    preview,
  };
}

export function buildBlueprintImportScriptWarning(
  sourceLabel: string,
  summary: BlueprintExecutableScriptSummary
): string {
  const sample = summary.preview ? `\n首段脚本预览：${summary.preview}` : '';
  return (
    `即将导入外部蓝图「${sourceLabel}」。\n` +
    `检测到 ${summary.totalCount} 个可执行脚本（节点脚本 ${summary.nodeScriptCount} 个、按钮脚本 ${summary.buttonScriptCount} 个）。\n` +
    `导入后这些脚本可能以当前站点权限自动执行并访问页面数据。\n` +
    `确认信任并导入吗？${sample}`
  );
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

export type RemoteBlueprintUrlValidation =
  | { ok: true; url: URL }
  | { ok: false; reason: string };

export type NormalizeBlueprintResult =
  | { ok: true; blueprint: BaseBlueprint }
  | { ok: false; reason: string };

export interface FetchRemoteBlueprintOptions {
  allowedHosts?: readonly string[];
  maxBytes?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export type FetchRemoteBlueprintResult =
  | { ok: true; blueprint: BaseBlueprint; sourceUrl: string; sourceLabel: string }
  | { ok: false; reason: string };

/**
 * 从 `window.location.search` 提取 `?blueprint=` 参数。
 */
export function parseRemoteBlueprintQuery(search: string): string | null {
  if (!search || typeof search !== 'string') return null;
  const trimmed = search.startsWith('?') ? search.slice(1) : search;
  if (!trimmed) return null;
  try {
    const params = new URLSearchParams(trimmed);
    const value = params.get('blueprint');
    if (!value) return null;
    const cleaned = value.trim();
    return cleaned.length > 0 ? cleaned : null;
  } catch {
    return null;
  }
}

/**
 * 校验远端蓝图 URL：
 * - 强制 HTTPS
 * - 禁止嵌入用户名/密码
 * - 禁止 localhost 与 IP 字面量
 * - 强制域名命中白名单（默认仅放行 raw.githubusercontent.com / gist.githubusercontent.com）
 * - 禁止路径穿越 `..`
 */
export function validateRemoteBlueprintUrl(
  rawUrl: string,
  allowedHosts: readonly string[] = DEFAULT_BLUEPRINT_ALLOWED_HOSTS
): RemoteBlueprintUrlValidation {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, reason: '远端蓝图 URL 为空' };
  }
  if (trimmed.length > 2048) {
    return { ok: false, reason: '远端蓝图 URL 超过长度上限（2048 字符）' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: '远端蓝图 URL 格式不合法' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: `仅允许 HTTPS 协议加载远端蓝图（当前为 ${parsed.protocol}）` };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: '远端蓝图 URL 不允许包含认证凭据' };
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || IPV4_RE.test(host) || host.includes(':')) {
    return { ok: false, reason: `拒绝从本地或 IP 地址加载远端蓝图（${host || 'empty'}）` };
  }

  const normalizedAllowlist = new Set(
    allowedHosts.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean)
  );
  if (!normalizedAllowlist.has(host)) {
    return { ok: false, reason: `远端蓝图域名未在白名单中：${host}` };
  }

  // Check raw un-normalized path before URL() dot-segment collapsing (e.g. /a/../b.json or %2e%2e)
  const rawAfterScheme = trimmed.replace(/^https:\/\/[^/?#]*/i, '').split(/[?#]/)[0] || '';
  const rawSegments = rawAfterScheme.split('/').map((seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  });
  if (rawSegments.some((seg) => seg === '..' || seg === '.')) {
    return { ok: false, reason: '远端蓝图 URL 包含非法路径穿越段' };
  }

  const rawPath = parsed.pathname || '';
  if (!rawPath || rawPath === '/') {
    return { ok: false, reason: '远端蓝图 URL 缺少文件路径' };
  }

  return { ok: true, url: parsed };
}

/**
 * 校验并标准化任意外部蓝图 JSON（本地文件导入与远端 URL 导入共用），
 * 经 `parseRemoteBlueprintEnvelope` 在边界统一过滤原型污染键并收窄顶层结构。
 */
export function normalizeBlueprintPayload(raw: unknown): NormalizeBlueprintResult {
  const parsed = parseRemoteBlueprintEnvelope(raw);
  if (!parsed.ok) {
    return parsed;
  }
  const { envelope } = parsed;

  const safeNodes: Record<string, BlueprintNode> = {};
  for (const [nid, node] of Object.entries(envelope.nodes)) {
    const revNum = toFiniteNumber(node.rev);
    const normalizedNode: BlueprintNode = {
      ...node,
      id: typeof node.id === 'string' && node.id ? node.id : nid,
      x: toFiniteNumber(node.x) ?? 0,
      y: toFiniteNumber(node.y) ?? 0,
      width: Math.max(180, toFiniteNumber(node.width) ?? 280),
      height: Math.max(100, toFiniteNumber(node.height) ?? 180),
      title: typeof node.title === 'string' ? node.title : '未命名控件',
      body: typeof node.body === 'string' ? node.body : '',
      color: typeof node.color === 'string' ? node.color : '#2563EB',
      defaultVars: sanitizePlainRecord(node.defaultVars),
      rev: revNum !== null ? revNum : 1,
      cid: typeof node.cid === 'string' ? node.cid : 'imported',
    };
    const normalizedGroupId = typeof node.groupId === 'string' ? node.groupId.trim() : '';
    if (normalizedGroupId) normalizedNode.groupId = normalizedGroupId;
    else delete normalizedNode.groupId;
    safeNodes[nid] = normalizedNode;
  }

  const safeAnnotations: Record<string, CanvasAnnotation> = {};
  for (const [aid, ann] of Object.entries(envelope.annotations)) {
    const revNum = toFiniteNumber(ann.rev);
    safeAnnotations[aid] = {
      ...ann,
      id: typeof ann.id === 'string' && ann.id ? ann.id : aid,
      kind: ann.kind === 'image' ? 'image' : 'text',
      x: toFiniteNumber(ann.x) ?? 0,
      y: toFiniteNumber(ann.y) ?? 0,
      width: Math.max(40, toFiniteNumber(ann.width) ?? 240),
      height: Math.max(24, toFiniteNumber(ann.height) ?? 80),
      text: typeof ann.text === 'string' ? ann.text : '',
      fontSize: toFiniteNumber(ann.fontSize) ?? 16,
      color: typeof ann.color === 'string' ? ann.color : '#334155',
      nonInteractive: typeof ann.nonInteractive === 'boolean' ? ann.nonInteractive : true,
      rev: revNum !== null ? revNum : 1,
      cid: typeof ann.cid === 'string' ? ann.cid : 'imported',
    };
  }

  const safeEdges: Record<string, BlueprintEdge> = {};
  for (const [eid, edge] of Object.entries(envelope.edges)) {
    if (typeof edge.source !== 'string' || typeof edge.target !== 'string') continue;
    const revNum = toFiniteNumber(edge.rev);
    safeEdges[eid] = {
      ...edge,
      id: typeof edge.id === 'string' && edge.id ? edge.id : eid,
      source: edge.source,
      target: edge.target,
      rev: revNum !== null ? revNum : 1,
      cid: typeof edge.cid === 'string' ? edge.cid : 'imported',
    };
  }

  const blueprint: BaseBlueprint = {
    version: envelope.version,
    chunkSize: envelope.chunkSize,
    nodes: safeNodes,
    annotations: safeAnnotations,
    edges: safeEdges,
    ...(envelope.cordisPlugins && envelope.cordisPlugins.length > 0
      ? { cordisPlugins: envelope.cordisPlugins }
      : {}),
  };

  return { ok: true, blueprint };
}

function deriveSourceLabel(url: URL): string {
  const segs = url.pathname.split('/').filter(Boolean);
  const tail = segs[segs.length - 1] || 'remote-blueprint.json';
  return `${url.hostname}/${tail}`;
}

/**
 * 安全拉取远端蓝图 JSON：
 * - 白名单 HTTPS 校验
 * - `redirect: 'error'` 防止经开放重定向绕过域名白名单
 * - `credentials: 'omit'` 不携带同源/跨域 Cookie
 * - 响应头与实际字节双重大小上限保护（默认 2MiB）
 * - 超时中止（默认 15s）
 */
export async function fetchRemoteBlueprint(
  rawUrl: string,
  options: FetchRemoteBlueprintOptions = {}
): Promise<FetchRemoteBlueprintResult> {
  const validation = validateRemoteBlueprintUrl(
    rawUrl,
    options.allowedHosts ?? DEFAULT_BLUEPRINT_ALLOWED_HOSTS
  );
  if (!validation.ok) {
    return validation;
  }

  const maxBytes = options.maxBytes ?? MAX_REMOTE_BLUEPRINT_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_BLUEPRINT_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return { ok: false, reason: '当前运行环境不支持 fetch' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(validation.url.toString(), {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: { Accept: 'application/json, text/plain;q=0.9' },
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, reason: `拉取远端蓝图失败（HTTP ${res.status}）` };
    }

    const clHeader = res.headers.get('content-length');
    if (clHeader !== null) {
      const declaredBytes = Number(clHeader);
      if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
        return { ok: false, reason: `远端蓝图超过大小上限（${maxBytes} 字节）` };
      }
    }

    const text = await res.text();
    const byteLen = new TextEncoder().encode(text).byteLength;
    if (byteLen > maxBytes) {
      return { ok: false, reason: `远端蓝图超过大小上限（${maxBytes} 字节）` };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, reason: '远端蓝图不是合法的 JSON 格式' };
    }

    const normalized = normalizeBlueprintPayload(parsed);
    if (!normalized.ok) {
      return normalized;
    }

    return {
      ok: true,
      blueprint: normalized.blueprint,
      sourceUrl: validation.url.toString(),
      sourceLabel: deriveSourceLabel(validation.url),
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, reason: `拉取远端蓝图超时（>${timeoutMs}ms）` };
    }
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `拉取远端蓝图失败（请检查网络、CORS 或 ATLAS_CSP_CONNECT_SRC）：${msg}` };
  } finally {
    clearTimeout(timer);
  }
}
