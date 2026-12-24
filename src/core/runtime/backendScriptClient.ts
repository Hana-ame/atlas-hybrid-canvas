/**
 * @file src/core/runtime/backendScriptClient.ts
 * @description 前端直调 `pi-runner` 原生 `/fn/:folder/:fn` 代理入口的薄客户端。
 *
 * 架构决议（v160）：
 * - 只有「控件脚本」一种脚本形态：有后端时一律经 `pi-runner` 原生 `/fn` 执行（POST）
 *   （自动部署到 `/fn/atlas-canvas/<fn>` 后 `POST /fn/:folder/:fn`），严禁另造 `/run-script` 特化接口；
 * - 仅在无后端服务的 GitHub Pages 静态演示模式下静默回退到浏览器 Worker，界面不暴露 Worker 概念。
 */

import { buildWidgetScriptBootstrapCode, runInIsolatedWorker } from '../scriptSandbox';
import { hasBackend } from './runtimeConfig';
import type {
  EdgeSnapshot,
  PeerWidgetSnapshot,
  SandboxExecutionResult,
  ScriptTriggerEvent,
} from './scriptSandboxTypes';

const FN_SEG_RE = /^[a-zA-Z0-9_-]+$/;
const UNIFIED_FN_FOLDER = 'atlas-canvas';

/** 已部署函数缓存：key 为 `/fn/<folder>/<name>`，value 为函数源码哈希 */
const deployedUnifiedFnHashes = new Map<string, string>();

function fnv1a32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(7, '0');
}

function emptyResult(vars: Record<string, unknown>, error: string): SandboxExecutionResult {
  return {
    ok: false,
    updatedVars: vars,
    annotationOps: [],
    widgetOps: [],
    emitOps: [],
    edgeOps: [],
    logs: [],
    error,
  };
}

export function resolveNativeFnEndpoint(fnPath: unknown): string | null {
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

function normalizeFnResponse(
  resp: Response,
  data: unknown,
  fallbackVars: Record<string, unknown>
): SandboxExecutionResult {
  const payload = (data && typeof data === 'object' ? data : null) as
    | (Partial<SandboxExecutionResult> & { error?: string; result?: unknown })
    | null;
  if (!payload) {
    return emptyResult(fallbackVars, `/fn 接口返回非法响应 (HTTP ${resp.status})`);
  }
  const safeUpdatedVars =
    payload.updatedVars && typeof payload.updatedVars === 'object' && !Array.isArray(payload.updatedVars)
      ? (payload.updatedVars as Record<string, unknown>)
      : null;
  const nextVars = safeUpdatedVars
    ? { ...fallbackVars, ...safeUpdatedVars }
    : payload.result !== undefined
      ? { ...fallbackVars, fnResult: payload.result }
      : fallbackVars;
  return {
    ok: Boolean(resp.ok && payload.ok !== false),
    updatedVars: nextVars,
    annotationOps: Array.isArray(payload.annotationOps) ? payload.annotationOps : [],
    widgetOps: Array.isArray(payload.widgetOps) ? payload.widgetOps : [],
    emitOps: Array.isArray(payload.emitOps) ? payload.emitOps : [],
    edgeOps: Array.isArray(payload.edgeOps) ? payload.edgeOps : [],
    logs: Array.isArray(payload.logs) ? payload.logs : [],
    connectValidation: payload.connectValidation,
    error: payload.error || (!resp.ok ? `/fn 执行被拒绝 (HTTP ${resp.status})` : undefined),
  };
}

async function postToFnEndpoint(
  endpoint: string,
  body: Record<string, unknown>,
  fallbackVars: Record<string, unknown>
): Promise<{ result: SandboxExecutionResult | null; status: number }> {
  if (typeof fetch !== 'function') return { result: null, status: 0 };
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (resp.status === 404 || resp.status === 502 || resp.status === 503) {
      return { result: null, status: resp.status };
    }
    const data = await resp.json().catch(() => null);
    return { result: normalizeFnResponse(resp, data, fallbackVars), status: resp.status };
  } catch {
    return { result: null, status: 0 };
  }
}

/**
 * 单卡负载：发给某张卡片自己的 /fn 函数时，只带这张卡片自己的数据与直接相连的连线，
 * 绝不附带整张画布其他卡片的快照（peers 里只有自己）。
 */
function buildSingleCardPayload(params: {
  nodeId: string;
  vars: Record<string, unknown>;
  selfEntity?: PeerWidgetSnapshot;
  edges: EdgeSnapshot[];
  trigger?: ScriptTriggerEvent;
}): {
  selfEntity: PeerWidgetSnapshot | undefined;
  peers: Record<string, PeerWidgetSnapshot>;
  edges: EdgeSnapshot[];
} {
  const selfEntity = params.selfEntity;
  const selfId = selfEntity?.id ?? params.nodeId;
  const peers: Record<string, PeerWidgetSnapshot> = selfEntity ? { [selfId]: selfEntity } : {};
  const edges = params.edges.filter((e) => e.source === selfId || e.target === selfId);
  return { selfEntity, peers, edges };
}

export async function runWidgetFnOnPiRunner(params: {
  fnPath: unknown;
  nodeId: string;
  vars: Record<string, unknown>;
  selfEntity?: PeerWidgetSnapshot;
  peers: Record<string, PeerWidgetSnapshot>;
  edges: EdgeSnapshot[];
  trigger?: ScriptTriggerEvent;
}): Promise<SandboxExecutionResult | null> {
  const endpoint = resolveNativeFnEndpoint(params.fnPath);
  if (!endpoint) return null;
  const single = buildSingleCardPayload(params);
  const { result } = await postToFnEndpoint(
    endpoint,
    {
      nodeId: params.nodeId,
      trigger: params.trigger,
      vars: params.vars,
      selfEntity: single.selfEntity,
      peers: single.peers,
      edges: single.edges,
    },
    params.vars
  );
  return result;
}

/** 构造可直接 PUT 到 pi-runner `/fn/:folder/:name.js` 的函数源码。 */
export function buildUnifiedFnSource(bootstrapCode: string, userCode: string): string {
  return `module.exports = {
  testCases: [],
  main: async (payload) => {
    let __atlasResult = null;
    const self = {
      postMessage: (msg) => { __atlasResult = msg; },
      onmessage: null,
    };
${bootstrapCode}
    await self.onmessage({ data: payload });
    return __atlasResult;
  },
};
`;
}

async function deployUnifiedFnSource(endpointBase: string, source: string): Promise<{ ok: boolean; error?: string }> {
  if (typeof fetch !== 'function') return { ok: false, error: '当前环境不支持 fetch' };
  try {
    const resp = await fetch(`${endpointBase}.js`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
      body: source,
    });
    if (!resp.ok) {
      const data = (await resp.json().catch(() => null)) as { error?: string } | null;
      return { ok: false, error: data?.error || `控件脚本部署到 /fn 失败 (HTTP ${resp.status})` };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: '控件脚本部署到 /fn 失败（网络不可达）' };
  }
}

/**
 * 控件脚本执行入口（一律 POST /fn）：
 * - 有后端（非 gh-pages 静态演示）→ 必须经 pi-runner 原生 `/fn` 执行，不回退浏览器 Worker；
 *   卡片显式配置了 `fnPath` 时直接调用该函数，否则把控件脚本自动部署成 `/fn/atlas-canvas/<hash>` 后调用；
 * - 无后端（GitHub Pages）→ 静默回退浏览器 Worker。
 */
export async function runUnifiedScript(params: {
  code: string;
  nodeId: string;
  vars: Record<string, unknown>;
  selfEntity?: PeerWidgetSnapshot;
  peers: Record<string, PeerWidgetSnapshot>;
  edges: EdgeSnapshot[];
  trigger?: ScriptTriggerEvent;
  fnPath?: unknown;
  scopeKey?: string;
}): Promise<SandboxExecutionResult> {
  if (!hasBackend()) {
    return runInIsolatedWorker(params.code, params.vars, {
      selfEntity: params.selfEntity,
      peers: params.peers,
      edges: params.edges,
      trigger: params.trigger ?? { kind: 'render' },
    });
  }

  if (params.fnPath) {
    const explicit = await runWidgetFnOnPiRunner({
      fnPath: params.fnPath,
      nodeId: params.nodeId,
      vars: params.vars,
      selfEntity: params.selfEntity,
      peers: params.peers,
      edges: params.edges,
      trigger: params.trigger,
    });
    return explicit ?? emptyResult(params.vars, '外部函数 /fn 执行失败或不可达');
  }

  const scope =
    params.scopeKey ??
    (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : 'default');
  const fnName = `u_${fnv1a32(`${scope}|${params.nodeId}`)}`;
  const endpointBase = `/fn/${UNIFIED_FN_FOLDER}/${fnName}`;
  const source = buildUnifiedFnSource(buildWidgetScriptBootstrapCode(), params.code);
  const sourceHash = fnv1a32(source);
  // 只把这一个卡片自己的数据发给它自己的 /fn 函数，不发送整张画布
  const single = buildSingleCardPayload(params);
  const payload = {
    nodeId: params.nodeId,
    code: params.code,
    initialVars: params.vars,
    selfEntity: single.selfEntity,
    peers: single.peers,
    edges: single.edges,
    trigger: params.trigger,
  };

  if (deployedUnifiedFnHashes.get(endpointBase) !== sourceHash) {
    const deployed = await deployUnifiedFnSource(endpointBase, source);
    if (!deployed.ok) return emptyResult(params.vars, deployed.error || '控件脚本部署失败');
    deployedUnifiedFnHashes.set(endpointBase, sourceHash);
  }

  let { result, status } = await postToFnEndpoint(endpointBase, payload, params.vars);
  if (!result && status === 404) {
    // pi-runner 重启或函数被清理：重新部署后重试一次
    deployedUnifiedFnHashes.delete(endpointBase);
    const redeployed = await deployUnifiedFnSource(endpointBase, source);
    if (!redeployed.ok) return emptyResult(params.vars, redeployed.error || '控件脚本部署失败');
    deployedUnifiedFnHashes.set(endpointBase, sourceHash);
    ({ result } = await postToFnEndpoint(endpointBase, payload, params.vars));
  }
  return result ?? emptyResult(params.vars, 'pi-runner /fn 执行失败或不可达');
}