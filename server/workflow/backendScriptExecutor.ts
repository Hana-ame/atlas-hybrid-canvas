/**
 * @file server/workflow/backendScriptExecutor.ts
 * @description 基于 `pi-runner` 原生 `/fn` 功能（`PUT /fn/:folder/:file.js` + `POST /fn/:folder/:fn`）的通用 JS 后端执行适配层。
 *
 * 架构决议（v160）：
 * - 前端只保留画布渲染、组件控制与状态显示；
 * - 所有 JS 与 `pi-agent` 控制均在后端运行；
 * - 通用 JS 直接复用 `pi-runner` 原生 `/fn/:folder/:fn` 能力执行并返回结果，严禁另造 `/run-script` 等特化接口；
 * - 房间级调用强制校验 `v139`/`v158` Zone ACL（`canRun`）与 `v140`/`v158` 输出冻结锁。
 */

import { pinnedOutboundRequest } from '../net/pinnedOutbound';
import { isSafeVarKey } from '../../src/core/scriptSandbox';
import { evaluateZoneAccess, type ZoneUserIdentity } from '../../src/core/graph/zonePermissions';
import { isNodeOutputPinned } from '../../src/core/graph/reactiveGraph';
import type { BaseBlueprint, BlueprintNode } from '../../src/core/types';

const FN_FOLDER_RE = /^[a-zA-Z0-9_-]+$/;
const FN_NAME_RE = /^[a-zA-Z0-9_-]+$/;

export interface PiRunnerFnConfig {
  /** pi-runner `/fn` 上游基址（如 `ATLAS_FN_UPSTREAM` 或 `ATLAS_PI_UPSTREAM`） */
  readonly upstreamBaseUrl: string;
  /** 执行密钥（对应 pi-runner 的 `PI_FN_EXEC_KEY`） */
  readonly execKey?: string;
  /** 管理密钥（对应 pi-runner 的 `PI_FN_ADMIN_KEY`，仅用于 PUT 上传函数源码） */
  readonly adminKey?: string;
  readonly timeoutMs?: number;
}

export interface PiRunnerFnInvokeResult {
  readonly ok: boolean;
  readonly status: number;
  readonly data?: unknown;
  readonly updatedVars?: Record<string, unknown>;
  readonly error?: string;
}

export function parseFnTarget(raw: string): { folder: string; name: string } | null {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/^fn\//, '')
    .replace(/\.(js|ts)$/, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [folder, name] = parts;
  if (!FN_FOLDER_RE.test(folder) || !FN_NAME_RE.test(name)) return null;
  return { folder, name };
}

function sanitizeVarsMap(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isSafeVarKey(k)) out[k] = v;
  }
  return out;
}

/**
 * 调用 `pi-runner` 原生 `PUT /fn/:folder/:name.js` 上传/更新通用 JS 函数。
 */
export async function deployFnToPiRunner(
  config: PiRunnerFnConfig,
  target: { folder: string; name: string },
  sourceCode: string
): Promise<{ ok: boolean; status: number; endpoint?: string; error?: string }> {
  if (!FN_FOLDER_RE.test(target.folder) || !FN_NAME_RE.test(target.name)) {
    return { ok: false, status: 400, error: '非法的 /fn 目录或函数名' };
  }
  let targetUrl: URL;
  try {
    targetUrl = new URL(`/fn/${target.folder}/${target.name}.js`, config.upstreamBaseUrl);
  } catch {
    return { ok: false, status: 502, error: `无效的 pi-runner 上游地址：${config.upstreamBaseUrl}` };
  }
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    return { ok: false, status: 502, error: 'pi-runner 上游仅允许 http/https 协议' };
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/javascript; charset=utf-8',
    Accept: 'application/json',
  };
  if (config.adminKey) {
    headers['Authorization'] = `Bearer ${config.adminKey}`;
  }
  const out = await pinnedOutboundRequest(targetUrl, {
    method: 'PUT',
    headers,
    body: Buffer.from(sourceCode, 'utf8'),
    timeoutMs: config.timeoutMs ?? 15_000,
    maxBytes: 1024 * 1024,
    allowPrivateNetwork: true,
  });
  if (!out.ok) {
    return { ok: false, status: 502, error: out.error || 'pi-runner /fn 上传失败' };
  }
  if (out.status >= 300 && out.status < 400) {
    return { ok: false, status: 502, error: '安全限制：已拦截 pi-runner 3xx 重定向' };
  }
  type DeployFnResp = { success?: boolean; endpoint?: string; error?: string };
  let parsed: DeployFnResp | null = null;
  try {
    parsed = JSON.parse(out.buffer.toString('utf8')) as DeployFnResp;
  } catch {
    parsed = null;
  }
  if (out.status >= 400) {
    return { ok: false, status: out.status, error: parsed?.error || `pi-runner 返回 HTTP ${out.status}` };
  }
  return {
    ok: true,
    status: out.status,
    endpoint: parsed?.endpoint || `/fn/${target.folder}/${target.name}`,
  };
}

/**
 * 调用 `pi-runner` 原生 `POST /fn/:folder/:name` 执行通用 JS 函数并返回结果。
 */
export async function invokePiRunnerFn(
  config: PiRunnerFnConfig,
  target: { folder: string; name: string },
  payload: Record<string, unknown>
): Promise<PiRunnerFnInvokeResult> {
  if (!FN_FOLDER_RE.test(target.folder) || !FN_NAME_RE.test(target.name)) {
    return { ok: false, status: 400, error: '非法的 /fn 目录或函数名' };
  }
  let targetUrl: URL;
  try {
    targetUrl = new URL(`/fn/${target.folder}/${target.name}`, config.upstreamBaseUrl);
  } catch {
    return { ok: false, status: 502, error: `无效的 pi-runner 上游地址：${config.upstreamBaseUrl}` };
  }
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    return { ok: false, status: 502, error: 'pi-runner 上游仅允许 http/https 协议' };
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (config.execKey) {
    headers['Authorization'] = `Bearer ${config.execKey}`;
  }
  const out = await pinnedOutboundRequest(targetUrl, {
    method: 'POST',
    headers,
    body: Buffer.from(JSON.stringify(payload), 'utf8'),
    timeoutMs: config.timeoutMs ?? 15_000,
    maxBytes: 2 * 1024 * 1024,
    allowPrivateNetwork: true,
  });
  if (!out.ok) {
    return { ok: false, status: 502, error: out.error || 'pi-runner /fn 执行请求失败' };
  }
  if (out.status >= 300 && out.status < 400) {
    return { ok: false, status: 502, error: '安全限制：已拦截 pi-runner 3xx 重定向' };
  }
  let parsed: unknown = null;
  const text = out.buffer.toString('utf8');
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  if (out.status >= 400) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed
        ? String((parsed as { error?: unknown }).error || '')
        : '';
    return { ok: false, status: out.status, error: errMsg || `pi-runner /fn 返回 HTTP ${out.status}` };
  }
  const updatedVars =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'updatedVars' in parsed
      ? sanitizeVarsMap((parsed as { updatedVars?: unknown }).updatedVars)
      : sanitizeVarsMap(parsed);
  return {
    ok: true,
    status: out.status,
    data: parsed,
    updatedVars,
  };
}

/**
 * 房间上下文下经由 `pi-runner` 原生 `/fn/:folder/:name` 执行卡片 JS：强制校验 Zone ACL `canRun` 与输出冻结锁。
 */
export async function executeRoomNodeViaPiRunnerFn(params: {
  readonly blueprint: BaseBlueprint;
  readonly nodeId: string;
  readonly fnPath: string;
  readonly identity: ZoneUserIdentity;
  readonly piRunner: PiRunnerFnConfig;
  readonly payload?: Record<string, unknown>;
  readonly passive?: boolean;
}): Promise<PiRunnerFnInvokeResult & { readonly pinnedSkipped?: boolean }> {
  const node: BlueprintNode | undefined = params.blueprint.nodes?.[params.nodeId];
  if (!node) {
    return { ok: false, status: 404, error: `未找到卡片 ${params.nodeId}` };
  }
  const access = evaluateZoneAccess(node, params.blueprint.annotations || {}, params.identity);
  if (!access.canRun) {
    const firstDeniedId = access.deniedBy.run[0];
    const zoneText = firstDeniedId ? params.blueprint.annotations?.[firstDeniedId]?.text : undefined;
    return {
      ok: false,
      status: 403,
      error: zoneText
        ? `分区「${zoneText}」权限拒绝执行卡片 /fn 函数`
        : '当前分区权限拒绝执行卡片 /fn 函数',
    };
  }
  if (params.passive && isNodeOutputPinned(node)) {
    return {
      ok: true,
      status: 200,
      pinnedSkipped: true,
      updatedVars: { ...(node.defaultVars || {}) },
    };
  }
  const target = parseFnTarget(params.fnPath);
  if (!target) {
    return { ok: false, status: 400, error: `非法的 /fn 路径（需为 folder/name）：${params.fnPath}` };
  }
  return invokePiRunnerFn(params.piRunner, target, {
    nodeId: params.nodeId,
    vars: { ...(node.defaultVars || {}) },
    ...(params.payload || {}),
  });
}
