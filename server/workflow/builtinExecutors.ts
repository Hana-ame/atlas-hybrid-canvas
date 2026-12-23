/**
 * @file server/workflow/builtinExecutors.ts
 * @description 服务端内置执行型控件的真实 `execute` 注册模块（纯 TS，零 React）。
 *
 * 为 `controlContractRegistry` 注册四大核心执行型控件：
 * - `api_poller`：经 `validateProxyTargetUrl` + `pinnedOutboundRequest`（完整 SSRF / DNS rebinding / 白名单 / 3xx / 体积限制防护）发起真实 HTTP 请求；
 * - `mailbox`：将上游 `upstreamOutputs` 与卡片内容投递到后端共享 `MailboxStore`；
 * - `pi_agent`：桥接 `v139` `pi-runner` 上游（或未配置上游时返回标准结构化派发摘要，绝不引用已退役的 `elyfn`）；
 * - `fn`：复用 `pi-runner` 原生 `/fn/:folder/:name` 通用 JS 函数引擎执行并返回结果。
 */
import {
  registerControlContract,
  type ControlExecutionContext,
  type ControlExecutionResult,
} from '../../src/core/runtime/controlContractRegistry';
import type { MailboxStore } from '../storage/mailboxStore';
import { validateProxyTargetUrl } from '../security/proxySecurity';
import { pinnedOutboundRequest } from '../net/pinnedOutbound';
import { invokePiRunnerFn, parseFnTarget } from './backendScriptExecutor';

export interface BuiltinCardExecutorDeps {
  mailboxStore?: MailboxStore | null;
  allowedHosts: string[];
  upstreamBaseUrl?: string;
  piUpstreamBaseUrl?: string;
  fnUpstreamBaseUrl?: string;
  fnExecKey?: string;
  maxResponseBytes?: number;
  timeoutMs?: number;
}

const DEFAULT_MAX_POLL_BYTES = 1024 * 1024;
const DEFAULT_POLL_TIMEOUT_MS = 10_000;

async function executeApiPoller(
  ctx: ControlExecutionContext,
  deps: BuiltinCardExecutorDeps
): Promise<ControlExecutionResult> {
  const rawUrl = String(ctx.block.url ?? ctx.defaultVars.url ?? '').trim();
  if (!rawUrl) {
    return { ok: false, error: 'api_poller 缺少目标 url 配置' };
  }
  const target = validateProxyTargetUrl(rawUrl, {
    upstreamBaseUrl: deps.upstreamBaseUrl || '',
    allowedHosts: deps.allowedHosts,
  });
  if (!target.ok) {
    return { ok: false, error: target.error || `目标地址被安全策略拒绝 (HTTP ${target.status})` };
  }
  const rawMethod = String(ctx.block.method ?? 'GET').trim().toUpperCase();
  const method = rawMethod === 'POST' || rawMethod === 'PUT' || rawMethod === 'PATCH' ? rawMethod : 'GET';
  const headers: Record<string, string> = { Accept: 'application/json, text/plain;q=0.9, */*;q=0.8' };
  let body: Buffer | undefined;
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    body = Buffer.from(
      JSON.stringify({
        nodeId: ctx.nodeId,
        room: ctx.roomName,
        upstreamOutputs: ctx.upstreamOutputs,
      }),
      'utf8'
    );
  }
  const out = await pinnedOutboundRequest(target.url, {
    method,
    headers,
    body,
    maxBytes: deps.maxResponseBytes ?? DEFAULT_MAX_POLL_BYTES,
    timeoutMs: deps.timeoutMs ?? DEFAULT_POLL_TIMEOUT_MS,
  });
  if (!out.ok) {
    return { ok: false, error: out.error || 'api_poller 出站请求失败' };
  }
  if (out.status >= 300 && out.status < 400) {
    return { ok: false, error: '安全限制：已拦截上游 3xx 重定向' };
  }
  const text = out.buffer.toString('utf8');
  let data: unknown = text;
  const ct = String(out.headers['content-type'] ?? '');
  if (ct.includes('application/json')) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (out.status >= 400) {
    return { ok: false, error: `上游返回 HTTP ${out.status}` };
  }
  return {
    ok: true,
    output: {
      status: out.status,
      url: target.url.toString(),
      data,
      fetchedAt: Date.now(),
    },
  };
}

async function executeMailbox(
  ctx: ControlExecutionContext,
  deps: BuiltinCardExecutorDeps
): Promise<ControlExecutionResult> {
  if (!deps.mailboxStore) {
    return { ok: false, error: '服务端未初始化 MailboxStore' };
  }
  const boxId = String(ctx.block.boxId ?? ctx.block.box ?? ctx.defaultVars.boxId ?? ctx.roomName).trim();
  const subject = String(ctx.block.subject ?? ctx.title ?? `Card ${ctx.nodeId}`).trim();
  const rawBody =
    typeof ctx.block.body === 'string' && ctx.block.body.trim()
      ? ctx.block.body
      : JSON.stringify(ctx.upstreamOutputs, null, 2);
  const mail = await deps.mailboxStore.appendMail(boxId, {
    from: `card:${ctx.nodeId}@${ctx.roomName}`,
    to: typeof ctx.block.to === 'string' || Array.isArray(ctx.block.to) ? (ctx.block.to as string | string[]) : [boxId],
    subject,
    body: rawBody,
  });
  return {
    ok: true,
    output: {
      seq: mail.seq,
      id: mail.id,
      box: mail.box,
      subject: mail.subject,
      ts: mail.ts,
    },
  };
}

async function executePiAgent(
  ctx: ControlExecutionContext,
  deps: BuiltinCardExecutorDeps
): Promise<ControlExecutionResult> {
  const prompt = String(ctx.block.prompt ?? ctx.defaultVars.prompt ?? ctx.title ?? '').trim();
  const piBase = String(deps.piUpstreamBaseUrl ?? '').trim();
  if (!piBase) {
    return {
      ok: true,
      output: {
        runner: 'pi-runner',
        dispatched: false,
        reason: '未配置 ATLAS_PI_UPSTREAM，已记录结构化任务载荷',
        room: ctx.roomName,
        nodeId: ctx.nodeId,
        prompt,
        upstreamOutputs: ctx.upstreamOutputs,
        ts: Date.now(),
      },
    };
  }
  let targetUrl: URL;
  try {
    targetUrl = new URL('/api/run', piBase);
  } catch {
    return { ok: false, error: `无效的 pi-runner 上游地址: ${piBase}` };
  }
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    return { ok: false, error: `安全限制：pi-runner 上游协议仅允许 http/https，拒绝 ${targetUrl.protocol}` };
  }
  const out = await pinnedOutboundRequest(targetUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: Buffer.from(
      JSON.stringify({
        room: ctx.roomName,
        nodeId: ctx.nodeId,
        title: ctx.title,
        prompt,
        upstreamOutputs: ctx.upstreamOutputs,
      }),
      'utf8'
    ),
    maxBytes: deps.maxResponseBytes ?? DEFAULT_MAX_POLL_BYTES,
    timeoutMs: deps.timeoutMs ?? 30_000,
    allowPrivateNetwork: true,
  });
  if (!out.ok) {
    return { ok: false, error: out.error || 'pi-runner 调度失败' };
  }
  if (out.status >= 300 && out.status < 400) {
    return { ok: false, error: '安全限制：已拦截 pi-runner 上游 3xx 重定向' };
  }
  const text = out.buffer.toString('utf8');
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // keep text
  }
  if (out.status >= 400) {
    return { ok: false, error: `pi-runner 返回 HTTP ${out.status}` };
  }
  return {
    ok: true,
    output: {
      runner: 'pi-runner',
      dispatched: true,
      status: out.status,
      result: parsed,
    },
  };
}

async function executeFn(
  ctx: ControlExecutionContext,
  deps: BuiltinCardExecutorDeps
): Promise<ControlExecutionResult> {
  const rawFnPath = String(ctx.block.fnPath ?? ctx.block.endpoint ?? ctx.defaultVars.fnPath ?? '').trim();
  const target = parseFnTarget(rawFnPath);
  if (!target) {
    return { ok: false, error: `fn 控件缺少合法的 fnPath（需为 folder/name）：${rawFnPath || '(空)'}` };
  }
  const fnBase = String(deps.fnUpstreamBaseUrl ?? deps.piUpstreamBaseUrl ?? '').trim();
  if (!fnBase) {
    return { ok: false, error: '未配置 ATLAS_FN_UPSTREAM / ATLAS_PI_UPSTREAM，无法调用 pi-runner /fn' };
  }
  const res = await invokePiRunnerFn(
    {
      upstreamBaseUrl: fnBase,
      execKey: deps.fnExecKey || undefined,
      timeoutMs: deps.timeoutMs ?? 15_000,
    },
    target,
    {
      room: ctx.roomName,
      nodeId: ctx.nodeId,
      title: ctx.title,
      vars: ctx.defaultVars,
      upstreamOutputs: ctx.upstreamOutputs,
    }
  );
  if (!res.ok) {
    return { ok: false, error: res.error || 'pi-runner /fn 执行失败' };
  }
  return {
    ok: true,
    output: {
      runner: 'pi-runner-fn',
      endpoint: `/fn/${target.folder}/${target.name}`,
      status: res.status,
      result: res.data,
      updatedVars: res.updatedVars,
    },
  };
}

/**
 * 在服务端启动时注册内置执行型控件（api_poller / mailbox / pi_agent / fn），
 * 返回统一的注销函数便于测试清理。
 */
export function registerBuiltinCardExecutors(deps: BuiltinCardExecutorDeps): () => void {
  const disposers = [
    registerControlContract('api_poller', {
      execute: (ctx) => executeApiPoller(ctx, deps),
    }),
    registerControlContract('mailbox', {
      execute: (ctx) => executeMailbox(ctx, deps),
    }),
    registerControlContract('pi_agent', {
      execute: (ctx) => executePiAgent(ctx, deps),
    }),
    registerControlContract('fn', {
      execute: (ctx) => executeFn(ctx, deps),
    }),
  ];
  return () => {
    for (const d of disposers) d();
  };
}
