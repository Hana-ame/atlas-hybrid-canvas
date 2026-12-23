/**
 * @file src/core/workflow/cardStateMachine.ts
 * @description Atlas Card-Native 状态机（纯函数、零 IO、前后端同构）。
 *
 * 严格遵循仓库演进基线（v139–v145 Last One Wins）：
 * - 状态存储在 Card 独立的顶层 CRDT 字段 `card.workflow`（`fieldRevs.workflow`），
 *   绝不写入 `defaultVars`，与用户并发编辑标题、滑块、输入变量走正交 LWW 合并互不覆盖；
 * - 遵守 v140 `dataLocked`（Pin）语义：数据锁阻止上游自动传播，但不拦截显式手动触发（`manualTrigger`）；
 * - 强制环路保护：下游推进前经 `validateCardGraph` 剔除环路节点，杜绝 `A → B → A` 死循环；
 * - 指数退避重试：`RETRYING` 携带 `nextRetryAt`，避免空转刷光重试额度。
 */

import type { FieldStamp } from '../sync/crdt';

export type CardWorkflowStatus =
  | 'IDLE'
  | 'PENDING'
  | 'RUNNING'
  | 'WAITING_HUMAN'
  | 'RETRYING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED';

export interface CardWorkflowState {
  status: CardWorkflowStatus;
  attempt: number;
  maxRetries: number;
  retryBackoffMs: number;
  nextRetryAt: number;
  requiresApproval: boolean;
  approved: boolean;
  manualTrigger: boolean;
  output: unknown;
  error: string | null;
  updatedAt: number;
  updatedBy: string;
}

export interface CardRecord {
  id: string;
  title?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  script?: string;
  dataLocked?: boolean;
  danglingPlug?: boolean;
  defaultVars?: Record<string, unknown>;
  workflow?: Partial<CardWorkflowState>;
  inputPorts?: Array<{ id: string; label?: string }>;
  outputPorts?: Array<{ id: string; label?: string }>;
  rev: number;
  cid: string;
  fieldRevs?: Record<string, FieldStamp>;
  [key: string]: unknown;
}

export interface CardEdgeRecord {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  bidirectional?: boolean;
  [key: string]: unknown;
}

export interface CardExecutionOutcome {
  ok: boolean;
  output?: unknown;
  error?: string;
}

export interface CardGraphValidation {
  ok: boolean;
  hasCycle: boolean;
  cycleNodeIds: string[];
  topologicalOrder: string[];
}

export const DEFAULT_RETRY_BACKOFF_MS = 500;
export const MAX_RETRY_BACKOFF_MS = 30_000;
export const MAX_CARD_RETRIES = 10;

const FORBIDDEN_OUTPUT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function toSafeInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

const VALID_STATUSES = new Set<CardWorkflowStatus>([
  'IDLE',
  'PENDING',
  'RUNNING',
  'WAITING_HUMAN',
  'RETRYING',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
]);

export function isCardTerminalStatus(status: CardWorkflowStatus): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED' || status === 'CANCELLED';
}

/**
 * 从 Card 顶层 `workflow` 字段读取规范化的状态机视图。
 * 若尚未初始化，兼容读取 `defaultVars` 中的声明式配置提示（`wfMaxRetries` / `wfRequiresApproval` / `wfRetryBackoffMs`），
 * 但所有写回永远只落在顶层 `card.workflow`，绝不污染 `defaultVars`。
 */
export function readCardWorkflowState(card: CardRecord | undefined): CardWorkflowState {
  const wf = card?.workflow && typeof card.workflow === 'object' ? card.workflow : {};
  const vars = card?.defaultVars && typeof card.defaultVars === 'object' ? card.defaultVars : {};
  const rawStatus = String(wf.status ?? 'IDLE').toUpperCase() as CardWorkflowStatus;
  const status: CardWorkflowStatus = VALID_STATUSES.has(rawStatus) ? rawStatus : 'IDLE';
  const attempt = toSafeInt(wf.attempt, 0, 0, MAX_CARD_RETRIES + 100);
  const rawMaxRetries = wf.maxRetries !== undefined ? wf.maxRetries : vars.wfMaxRetries;
  const maxRetries = toSafeInt(rawMaxRetries, 0, 0, MAX_CARD_RETRIES);
  const rawBackoff = wf.retryBackoffMs !== undefined ? wf.retryBackoffMs : vars.wfRetryBackoffMs;
  const retryBackoffMs =
    rawBackoff !== undefined
      ? toSafeInt(rawBackoff, DEFAULT_RETRY_BACKOFF_MS, 0, MAX_RETRY_BACKOFF_MS)
      : DEFAULT_RETRY_BACKOFF_MS;
  const nextRetryAt = toSafeInt(wf.nextRetryAt, 0, 0, Number.MAX_SAFE_INTEGER);
  const requiresApproval = Boolean(
    wf.requiresApproval !== undefined ? wf.requiresApproval : vars.wfRequiresApproval
  );
  const approved = Boolean(wf.approved);
  const manualTrigger = Boolean(wf.manualTrigger);
  const output = 'output' in wf ? wf.output : null;
  const error = typeof wf.error === 'string' && wf.error ? wf.error : null;
  const updatedAt = toSafeInt(wf.updatedAt, 0, 0, Number.MAX_SAFE_INTEGER);
  const updatedBy = typeof wf.updatedBy === 'string' ? wf.updatedBy : '';
  return {
    status,
    attempt,
    maxRetries,
    retryBackoffMs,
    nextRetryAt,
    requiresApproval,
    approved,
    manualTrigger,
    output,
    error,
    updatedAt,
    updatedBy,
  };
}

/**
 * 将状态机变更写回 Card 独立的顶层 CRDT 字段 `workflow`，并仅递增 `fieldRevs.workflow`。
 * 与用户并发编辑 `title`、`defaultVars`、`x/y` 等任意字段完全正交，LWW 合并零覆盖。
 */
export function withCardWorkflowPatch<T extends CardRecord>(
  card: T,
  patch: Partial<CardWorkflowState>,
  actorCid: string,
  now = Date.now()
): T {
  const cur = readCardWorkflowState(card);
  const next: CardWorkflowState = {
    ...cur,
    ...patch,
    updatedAt: patch.updatedAt ?? now,
    updatedBy: patch.updatedBy ?? actorCid,
  };
  const nextRev = (Number(card.rev) || 0) + 1;
  const nextFieldRevs: Record<string, FieldStamp> = {
    ...(card.fieldRevs ?? {}),
    workflow: { rev: nextRev, cid: actorCid },
  };
  return {
    ...card,
    workflow: next,
    rev: nextRev,
    cid: actorCid,
    fieldRevs: nextFieldRevs,
  };
}

/** 校验画布卡片连线的有向依赖图，返回拓扑序与环路节点集合（双向边视为潜在环路）。 */
export function validateCardGraph(
  nodes: Record<string, CardRecord>,
  edges: Record<string, CardEdgeRecord>
): CardGraphValidation {
  const activeIds = Object.keys(nodes).filter((id) => !nodes[id]?.danglingPlug);
  const idSet = new Set(activeIds);
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of activeIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  const addDirected = (src: string, dst: string) => {
    adj.get(src)!.push(dst);
    inDegree.set(dst, (inDegree.get(dst) ?? 0) + 1);
  };
  for (const edge of Object.values(edges)) {
    if (!edge || !idSet.has(edge.source) || !idSet.has(edge.target)) continue;
    if (edge.source === edge.target) {
      addDirected(edge.source, edge.target);
      continue;
    }
    addDirected(edge.source, edge.target);
    if (edge.bidirectional) {
      addDirected(edge.target, edge.source);
    }
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  queue.sort();
  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    topologicalOrder.push(cur);
    for (const next of adj.get(cur) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  const cycleNodeIds = activeIds.filter((id) => (inDegree.get(id) ?? 0) > 0).sort();
  return {
    ok: cycleNodeIds.length === 0,
    hasCycle: cycleNodeIds.length > 0,
    cycleNodeIds,
    topologicalOrder,
  };
}

/** 获取指向目标 Card 的所有上游 Card ID。 */
export function getUpstreamCardIds(
  nodeId: string,
  nodes: Record<string, CardRecord>,
  edges: Record<string, CardEdgeRecord>
): string[] {
  const upstream = new Set<string>();
  for (const edge of Object.values(edges)) {
    if (!edge || edge.target !== nodeId || edge.source === nodeId) continue;
    if (nodes[edge.source] && !nodes[edge.source].danglingPlug) {
      upstream.add(edge.source);
    }
  }
  return [...upstream].sort();
}

/** 获取由某张 Card 连出的所有下游 Card ID。 */
export function getDownstreamCardIds(
  nodeId: string,
  nodes: Record<string, CardRecord>,
  edges: Record<string, CardEdgeRecord>
): string[] {
  const downstream = new Set<string>();
  for (const edge of Object.values(edges)) {
    if (!edge || edge.source !== nodeId || edge.target === nodeId) continue;
    if (nodes[edge.target] && !nodes[edge.target].danglingPlug) {
      downstream.add(edge.target);
    }
  }
  return [...downstream].sort();
}

/** 汇总所有上游 Card 的最新输出，供本 Card 执行时读取。 */
export function collectUpstreamOutputs(
  nodeId: string,
  nodes: Record<string, CardRecord>,
  edges: Record<string, CardEdgeRecord>
): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null);
  for (const edge of Object.values(edges)) {
    if (!edge || edge.target !== nodeId || edge.source === nodeId) continue;
    const src = nodes[edge.source];
    if (!src || src.danglingPlug) continue;
    const wf = readCardWorkflowState(src);
    const val = wf.output !== null && wf.output !== undefined ? wf.output : (src.defaultVars ?? {});
    if (!FORBIDDEN_OUTPUT_KEYS.has(edge.source)) {
      out[edge.source] = val;
    }
    if (edge.targetHandle && !FORBIDDEN_OUTPUT_KEYS.has(edge.targetHandle)) {
      out[edge.targetHandle] = val;
    }
  }
  return out;
}

/**
 * 触发一张 Card 进入待执行态：
 * - 若该 Card 开启了 requiresApproval 且尚未批准，则先进入 WAITING_HUMAN；
 * - 否则进入 PENDING 等待 Node Headless Peer（或前端 Mock）拉起执行；
 * - `manual: true`（默认）表示用户显式触发，遵循 v140 语义不受 `dataLocked` 被动冻结拦截。
 */
export function triggerCard<T extends CardRecord>(
  card: T,
  actorCid: string,
  now = Date.now(),
  options?: { resetAttempts?: boolean; manual?: boolean }
): T {
  const cur = readCardWorkflowState(card);
  const nextStatus: CardWorkflowStatus =
    cur.requiresApproval && !cur.approved ? 'WAITING_HUMAN' : 'PENDING';
  return withCardWorkflowPatch(
    card,
    {
      status: nextStatus,
      attempt: options?.resetAttempts ? 0 : cur.attempt,
      nextRetryAt: 0,
      manualTrigger: options?.manual !== false,
      error: null,
    },
    actorCid,
    now
  );
}

/** 人工批准处于 WAITING_HUMAN 的 Card，使其转为 PENDING 继续执行。 */
export function approveCard<T extends CardRecord>(
  card: T,
  actorCid: string,
  now = Date.now()
): { card: T; changed: boolean } {
  const cur = readCardWorkflowState(card);
  if (cur.status !== 'WAITING_HUMAN') {
    return { card, changed: false };
  }
  return {
    card: withCardWorkflowPatch(
      card,
      {
        status: 'PENDING',
        approved: true,
        nextRetryAt: 0,
        manualTrigger: true,
        error: null,
      },
      actorCid,
      now
    ),
    changed: true,
  };
}

/** 将 PENDING / RETRYING 的 Card 标记为 RUNNING，并递增 attempt。 */
export function markCardRunning<T extends CardRecord>(
  card: T,
  actorCid: string,
  now = Date.now()
): T {
  const cur = readCardWorkflowState(card);
  return withCardWorkflowPatch(
    card,
    {
      status: 'RUNNING',
      attempt: cur.attempt + 1,
      nextRetryAt: 0,
      error: null,
    },
    actorCid,
    now
  );
}

/** 写回单次执行结果：成功则 SUCCEEDED；失败按重试上限进 RETRYING（带指数退避）或 FAILED。 */
export function completeCard<T extends CardRecord>(
  card: T,
  outcome: CardExecutionOutcome,
  actorCid: string,
  now = Date.now()
): T {
  const cur = readCardWorkflowState(card);
  if (outcome.ok) {
    return withCardWorkflowPatch(
      card,
      {
        status: 'SUCCEEDED',
        approved: false,
        manualTrigger: false,
        nextRetryAt: 0,
        output: outcome.output ?? null,
        error: null,
      },
      actorCid,
      now
    );
  }
  const canRetry = cur.attempt <= cur.maxRetries;
  const backoff =
    canRetry && cur.retryBackoffMs > 0
      ? Math.min(MAX_RETRY_BACKOFF_MS, cur.retryBackoffMs * Math.pow(2, Math.max(0, cur.attempt - 1)))
      : 0;
  return withCardWorkflowPatch(
    card,
    {
      status: canRetry ? 'RETRYING' : 'FAILED',
      nextRetryAt: canRetry && backoff > 0 ? now + backoff : 0,
      manualTrigger: canRetry ? cur.manualTrigger : false,
      error: outcome.error || 'Card execution failed',
    },
    actorCid,
    now
  );
}

/** 取消一张非终态 Card。 */
export function cancelCard<T extends CardRecord>(
  card: T,
  actorCid: string,
  now = Date.now()
): { card: T; changed: boolean } {
  const cur = readCardWorkflowState(card);
  if (isCardTerminalStatus(cur.status) || cur.status === 'IDLE') {
    return { card, changed: false };
  }
  return {
    card: withCardWorkflowPatch(
      card,
      {
        status: 'CANCELLED',
        approved: false,
        manualTrigger: false,
        nextRetryAt: 0,
        error: 'Cancelled by user',
      },
      actorCid,
      now
    ),
    changed: true,
  };
}

/**
 * 找出当前房间中所有可立即执行的 Card ID：
 * - 状态为 PENDING，或为 RETRYING 且已过 `nextRetryAt` 退避时间；
 * - 遵守 v140 `dataLocked`：数据锁拦截被动触发，但放行 `manualTrigger === true` 的显式用户触发；
 * - 若存在上游连线且上游处于未完成/失败态，则等待上游完成。
 */
export function findRunnableCardIds(
  nodes: Record<string, CardRecord>,
  edges: Record<string, CardEdgeRecord>,
  now = Date.now()
): string[] {
  const runnable: string[] = [];
  for (const [id, card] of Object.entries(nodes)) {
    if (!card || card.danglingPlug) continue;
    const st = readCardWorkflowState(card);
    if (st.status !== 'PENDING' && st.status !== 'RETRYING') continue;
    if (card.dataLocked && !st.manualTrigger) continue;
    if (st.status === 'RETRYING' && st.nextRetryAt > now) continue;
    const upstreamIds = getUpstreamCardIds(id, nodes, edges);
    const blockedByUpstream = upstreamIds.some((upId) => {
      const upStatus = readCardWorkflowState(nodes[upId]).status;
      return (
        upStatus === 'PENDING' ||
        upStatus === 'RUNNING' ||
        upStatus === 'WAITING_HUMAN' ||
        upStatus === 'RETRYING' ||
        upStatus === 'FAILED' ||
        upStatus === 'CANCELLED'
      );
    });
    if (!blockedByUpstream) {
      runnable.push(id);
    }
  }
  return runnable.sort();
}

/** 计算房间内距离下一次退避重试到期的最短等待毫秒数（无等待重试则返回 null）。 */
export function getNextRetryDelayMs(
  nodes: Record<string, CardRecord>,
  now = Date.now()
): number | null {
  let minDelay: number | null = null;
  for (const card of Object.values(nodes)) {
    if (!card || card.danglingPlug) continue;
    const st = readCardWorkflowState(card);
    if (st.status === 'RETRYING' && st.nextRetryAt > now) {
      const delay = st.nextRetryAt - now;
      if (minDelay === null || delay < minDelay) {
        minDelay = delay;
      }
    }
  }
  return minDelay;
}

/**
 * 当某张 Card 成功完成后，检查其直连下游 Card：
 * - 先经 `validateCardGraph` 剔除环路节点，防止闭环或双向边触发无限循环；
 * - 遵守 v140 `dataLocked`：跳过已 Pin 冻结的下游卡片；
 * - 若下游处于 IDLE / SUCCEEDED 且所有上游均已 SUCCEEDED，则以被动模式（`manual: false`）推进。
 */
export function triggerReadyDownstreamCards<T extends CardRecord>(
  completedNodeId: string,
  nodes: Record<string, T>,
  edges: Record<string, CardEdgeRecord>,
  actorCid: string,
  now = Date.now()
): T[] {
  const graphCheck = validateCardGraph(nodes, edges);
  const cycleSet = new Set(graphCheck.cycleNodeIds);
  if (cycleSet.has(completedNodeId)) {
    return [];
  }
  const updated: T[] = [];
  const downstreamIds = getDownstreamCardIds(completedNodeId, nodes, edges);
  for (const targetId of downstreamIds) {
    if (cycleSet.has(targetId)) continue;
    const target = nodes[targetId];
    if (!target || target.danglingPlug || target.dataLocked) continue;
    const st = readCardWorkflowState(target);
    if (st.status !== 'IDLE' && st.status !== 'SUCCEEDED') continue;
    const allUpstreamsSucceeded = getUpstreamCardIds(targetId, nodes, edges).every(
      (upId) => readCardWorkflowState(nodes[upId]).status === 'SUCCEEDED'
    );
    if (!allUpstreamsSucceeded) continue;
    updated.push(triggerCard(target, actorCid, now, { resetAttempts: true, manual: false }));
  }
  return updated;
}

/**
 * 进程崩溃/重启恢复：将房间里卡在 RUNNING 的 Card 恢复为 PENDING，
 * 以便 Node Headless Peer 从 CRDT Checkpoint 继续执行。
 */
export function recoverInterruptedCards<T extends CardRecord>(
  nodes: Record<string, T>,
  actorCid: string,
  now = Date.now()
): T[] {
  const recovered: T[] = [];
  for (const card of Object.values(nodes)) {
    if (!card || card.danglingPlug) continue;
    const st = readCardWorkflowState(card);
    if (st.status === 'RUNNING') {
      recovered.push(
        withCardWorkflowPatch(
          card,
          {
            status: 'PENDING',
            nextRetryAt: 0,
            error: null,
          },
          actorCid,
          now
        )
      );
    }
  }
  return recovered;
}
