/**
 * @file remoteBlueprint.ts
 * @description 远端蓝图 URL 解析、白名单校验、载荷标准化与安全拉取（纯模块，无 DOM / React 依赖）。
 * 用于支持 `?blueprint=https://raw.githubusercontent.com/...` 场景；
 * 拉取后的蓝图必须交由 `auditBlueprintScripts` 审计并经 `ScriptTrustModal` 显式放行后才允许执行脚本。
 */

import type { BaseBlueprint, BlueprintEdge, BlueprintNode, CanvasAnnotation } from './types';

export const DEFAULT_BLUEPRINT_ALLOWED_HOSTS: readonly string[] = [
  'raw.githubusercontent.com',
  'gist.githubusercontent.com',
];

export const MAX_REMOTE_BLUEPRINT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_REMOTE_BLUEPRINT_TIMEOUT_MS = 15_000;

const BLOCKED_OBJECT_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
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

function toFiniteNum(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeRecordMap<T>(raw: unknown): Record<string, T> {
  const out: Record<string, T> = Object.create(null) as Record<string, T>;
  if (!isPlainRecord(raw)) return {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k || BLOCKED_OBJECT_KEYS.has(k)) continue;
    if (!isPlainRecord(v)) continue;
    out[k] = v as T;
  }
  return { ...out };
}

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
 * 过滤原型污染键并保证节点坐标、尺寸与版本号均为合法有限值。
 */
export function normalizeBlueprintPayload(raw: unknown): NormalizeBlueprintResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, reason: '蓝图内容不是合法的 JSON 对象' };
  }
  const rawNodes = raw.nodes;
  if (!isPlainRecord(rawNodes)) {
    return { ok: false, reason: '蓝图 JSON 缺少有效的 nodes 对象' };
  }

  const safeNodes: Record<string, BlueprintNode> = {};
  for (const [nid, rawNode] of Object.entries(rawNodes)) {
    if (!nid || BLOCKED_OBJECT_KEYS.has(nid)) continue;
    if (!isPlainRecord(rawNode)) continue;
    const node = rawNode as Partial<BlueprintNode>;
    const safeDefaultVars: Record<string, unknown> = {};
    if (isPlainRecord(node.defaultVars)) {
      for (const [vk, vv] of Object.entries(node.defaultVars)) {
        if (!vk || BLOCKED_OBJECT_KEYS.has(vk)) continue;
        safeDefaultVars[vk] = vv;
      }
    }
    safeNodes[nid] = {
      ...node,
      id: typeof node.id === 'string' && node.id ? node.id : nid,
      x: toFiniteNum(node.x) ?? 0,
      y: toFiniteNum(node.y) ?? 0,
      width: Math.max(180, toFiniteNum(node.width) ?? 280),
      height: Math.max(100, toFiniteNum(node.height) ?? 180),
      title: typeof node.title === 'string' ? node.title : '未命名控件',
      body: typeof node.body === 'string' ? node.body : '',
      color: typeof node.color === 'string' ? node.color : '#2563EB',
      defaultVars: safeDefaultVars,
      rev: Number.isFinite(Number(node.rev)) ? Number(node.rev) : 1,
      cid: typeof node.cid === 'string' ? node.cid : 'imported',
    };
  }

  const versionNum = toFiniteNum(raw.version);
  const chunkSizeNum = toFiniteNum(raw.chunkSize);
  const blueprint: BaseBlueprint = {
    version: versionNum && versionNum > 0 ? Math.floor(versionNum) : 1,
    chunkSize: chunkSizeNum && chunkSizeNum >= 64 ? Math.floor(chunkSizeNum) : 512,
    nodes: safeNodes,
    annotations: sanitizeRecordMap<CanvasAnnotation>(raw.annotations),
    edges: sanitizeRecordMap<BlueprintEdge>(raw.edges),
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
