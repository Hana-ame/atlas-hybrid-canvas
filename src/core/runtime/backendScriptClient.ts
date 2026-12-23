/**
 * @file src/core/runtime/backendScriptClient.ts
 * @description 前端直调 `pi-runner` 原生 `/fn/:folder/:fn` 代理入口的薄客户端。
 *
 * v160 架构决议：
 * - 通用 JS 直接复用 `pi-runner` 原生 `/fn` 功能（经 Canvas 内置反代 `/fn/:folder/:fn`），严禁另造 `/run-script` 特化接口；
 * - 仅在无后端服务的 GitHub Pages 静态演示模式下保留一次浏览器 Web Worker 回退。
 */

import type {
  EdgeSnapshot,
  PeerWidgetSnapshot,
  SandboxExecutionResult,
  ScriptTriggerEvent,
} from './scriptSandboxTypes';

const FN_SEG_RE = /^[a-zA-Z0-9_-]+$/;

function resolveNativeFnEndpoint(fnPath: unknown): string | null {
  const cleaned = String(fnPath || '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/^fn\//, '')
    .replace(/\.(js|ts)$/, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  if (!FN_SEG_RE.test(parts[0]) || !FN_SEG_RE.test(parts[1])) return null;
  return `/fn/${parts[0]}/${parts[1]}`;
}

export async function runWidgetFnOnPiRunner(params: {
  fnPath: unknown;
  nodeId: string;
  vars: Record<string, unknown>;
  peers: Record<string, PeerWidgetSnapshot>;
  edges: EdgeSnapshot[];
  trigger: ScriptTriggerEvent;
}): Promise<SandboxExecutionResult | null> {
  if (typeof fetch !== 'function') return null;
  const endpoint = resolveNativeFnEndpoint(params.fnPath);
  if (!endpoint) return null;
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeId: params.nodeId,
        trigger: params.trigger,
        vars: params.vars,
        peers: params.peers,
        edges: params.edges,
      }),
    });
    if (resp.status === 404 || resp.status === 502 || resp.status === 503) {
      return null;
    }
    const data = (await resp.json().catch(() => null)) as
      | (Partial<SandboxExecutionResult> & { error?: string; result?: unknown })
      | null;
    if (!data || typeof data !== 'object') {
      return {
        ok: false,
        updatedVars: params.vars,
        annotationOps: [],
        widgetOps: [],
        emitOps: [],
        edgeOps: [],
        logs: [],
        error: `/fn 接口返回非法响应 (HTTP ${resp.status})`,
      };
    }
    const nextVars =
      data.updatedVars && typeof data.updatedVars === 'object'
        ? { ...params.vars, ...data.updatedVars }
        : { ...params.vars, ...(data.result !== undefined ? { fnResult: data.result } : {}) };
    return {
      ok: Boolean(resp.ok && data.ok !== false),
      updatedVars: nextVars,
      annotationOps: Array.isArray(data.annotationOps) ? data.annotationOps : [],
      widgetOps: Array.isArray(data.widgetOps) ? data.widgetOps : [],
      emitOps: Array.isArray(data.emitOps) ? data.emitOps : [],
      edgeOps: Array.isArray(data.edgeOps) ? data.edgeOps : [],
      logs: Array.isArray(data.logs) ? data.logs : [],
      connectValidation: data.connectValidation,
      error: data.error || (!resp.ok ? `/fn 执行被拒绝 (HTTP ${resp.status})` : undefined),
    };
  } catch {
    return null;
  }
}
