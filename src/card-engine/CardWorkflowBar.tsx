/**
 * @file src/canvas/CardWorkflowBar.tsx
 * @description 画布卡片工作流状态条（Card-Native 顶层 `card.workflow` CRDT 状态的轻量展示与控制栏）。
 *
 * - 展示 8 态徽章（IDLE / PENDING / RUNNING / WAITING_HUMAN / RETRYING / SUCCEEDED / FAILED / CANCELLED）；
 * - 提供一键 Trigger / Approve / Cancel 按钮，调用 `/api/rooms/:room/cards/:nodeId/:action`；
 * - 严格遵守 v139 Zone ACL `canRun`，无执行权限时禁用操作按钮并提示原因；
 * - 对普通静态卡片默认隐藏，避免视觉噪音。
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Check, Loader2, Play, Square, AlertCircle, Clock } from 'lucide-react';
import {
  isCardTerminalStatus,
  readCardWorkflowState,
  type CardRecord,
  type CardWorkflowState,
  type CardWorkflowStatus,
} from '../core/workflow/cardStateMachine';
import { normalizeRoomPath } from '../core/sync/roomPath';
import { canvasStore } from '../store/canvasStore';
import type { EffectiveBlueprintNode } from '../core/types';
import { resolveNodeContents } from '../core/nodeContents';

export interface WorkflowStatusMeta {
  label: string;
  badgeClass: string;
  spinning?: boolean;
}

const EXECUTABLE_BLOCK_TYPES = new Set(['pi_agent', 'mailbox']);

/** 判断某张卡片是否应展示工作流状态条（静态普通便签/文本卡默认隐藏）。 */
export function shouldShowCardWorkflowBar(
  entity: Pick<EffectiveBlueprintNode, 'workflow' | 'defaultVars' | 'effectiveVars'> &
    Partial<Pick<EffectiveBlueprintNode, 'id' | 'body' | 'buttons' | 'script'>>
): boolean {
  const wf = entity.workflow;
  if (wf && typeof wf === 'object') {
    const status = String(wf.status ?? 'IDLE').toUpperCase();
    if (status !== 'IDLE') return true;
    if (wf.requiresApproval || (typeof wf.maxRetries === 'number' && wf.maxRetries > 0)) return true;
  }
  const vars = entity.effectiveVars ?? entity.defaultVars ?? {};
  if (vars.wfEnabled === true || vars.wfRequiresApproval === true || Number(vars.wfMaxRetries) > 0) {
    return true;
  }
  const contents = resolveNodeContents({
    id: entity.id ?? '',
    body: entity.body ?? '',
    buttons: entity.buttons,
    script: entity.script,
    defaultVars: entity.defaultVars,
    effectiveVars: entity.effectiveVars,
  });
  for (const item of contents) {
    const list = Array.isArray(item) ? item : [item];
    for (const b of list) {
      if (b && typeof b === 'object' && EXECUTABLE_BLOCK_TYPES.has(String((b as Record<string, unknown>).type ?? ''))) {
        return true;
      }
    }
  }
  return false;
}

/** 构造多级房间路径安全的 Card Workflow HTTP 控制面地址。 */
export function buildCardWorkflowEndpoint(
  roomName: string,
  nodeId: string,
  action: 'trigger' | 'approve' | 'cancel'
): string {
  const normalizedRoom = normalizeRoomPath(roomName);
  const encodedRoom = normalizedRoom
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `/api/rooms/${encodedRoom}/cards/${encodeURIComponent(nodeId)}/${action}`;
}

/** 将 8 态状态机映射为展示文案与样式元信息。 */
export function formatWorkflowStatusMeta(state: CardWorkflowState, now = Date.now()): WorkflowStatusMeta {
  const status: CardWorkflowStatus = state.status;
  switch (status) {
    case 'PENDING':
      return {
        label: '排队中',
        badgeClass: 'bg-sky-100 text-sky-800 border-sky-300/70 dark:bg-sky-950/70 dark:text-sky-200 dark:border-sky-700/60',
      };
    case 'RUNNING':
      return {
        label: state.attempt > 1 ? `执行中 #${state.attempt}` : '执行中',
        badgeClass: 'bg-blue-100 text-blue-800 border-blue-300/70 dark:bg-blue-950/70 dark:text-blue-200 dark:border-blue-700/60',
        spinning: true,
      };
    case 'WAITING_HUMAN':
      return {
        label: '待人工审批',
        badgeClass: 'bg-amber-100 text-amber-900 border-amber-300/80 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-600/60',
      };
    case 'RETRYING': {
      const remainSec = state.nextRetryAt > now ? Math.ceil((state.nextRetryAt - now) / 1000) : 0;
      return {
        label: remainSec > 0 ? `退避重试 (${remainSec}s)` : '准备重试',
        badgeClass: 'bg-orange-100 text-orange-800 border-orange-300/70 dark:bg-orange-950/70 dark:text-orange-200 dark:border-orange-700/60',
      };
    }
    case 'SUCCEEDED':
      return {
        label: '已完成',
        badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-300/70 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-700/60',
      };
    case 'FAILED':
      return {
        label: '失败',
        badgeClass: 'bg-rose-100 text-rose-800 border-rose-300/70 dark:bg-rose-950/70 dark:text-rose-200 dark:border-rose-700/60',
      };
    case 'CANCELLED':
      return {
        label: '已取消',
        badgeClass: 'bg-slate-200 text-slate-700 border-slate-300/70 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
      };
    case 'IDLE':
    default:
      return {
        label: '就绪',
        badgeClass: 'bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-slate-800/80 dark:text-slate-300 dark:border-slate-700',
      };
  }
}

interface CardWorkflowBarProps {
  entity: EffectiveBlueprintNode;
  canRun: boolean;
}

export function CardWorkflowBar({ entity, canRun }: CardWorkflowBarProps) {
  const roomName = useSyncExternalStore(
    canvasStore.subscribe,
    () => canvasStore.getState().roomName,
    () => 'default'
  );
  const [busyAction, setBusyAction] = useState<'trigger' | 'approve' | 'cancel' | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const visible = shouldShowCardWorkflowBar(entity);
  const wf = readCardWorkflowState(entity as unknown as CardRecord);

  // RETRYING 倒计时每秒刷新一次展示
  useEffect(() => {
    if (!visible || wf.status !== 'RETRYING' || wf.nextRetryAt <= Date.now()) return;
    const timer = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [visible, wf.status, wf.nextRetryAt]);

  if (!visible) return null;

  const meta = formatWorkflowStatusMeta(wf, nowTick);
  const isRunning = wf.status === 'RUNNING';
  const canCancel = wf.status !== 'IDLE' && !isCardTerminalStatus(wf.status);
  const canApprove = wf.status === 'WAITING_HUMAN';

  const invokeAction = async (action: 'trigger' | 'approve' | 'cancel') => {
    if (!canRun || busyAction) return;
    setBusyAction(action);
    setFeedback(null);
    try {
      const endpoint = buildCardWorkflowEndpoint(roomName, entity.id, action);
      const res = await fetch(endpoint, { method: 'POST' });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setFeedback(data?.error || `操作失败 (HTTP ${res.status})`);
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : '网络请求失败');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div
      className="nodrag nopan flex items-center justify-between gap-2 border-t border-slate-200/75 bg-slate-50/80 px-2.5 py-1 text-[10px] dark:border-slate-700/70 dark:bg-slate-900/70"
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 font-medium ${meta.badgeClass}`}>
          {meta.spinning ? (
            <Loader2 className="h-2.5 w-2.5 animate-spin" />
          ) : wf.status === 'RETRYING' ? (
            <Clock className="h-2.5 w-2.5" />
          ) : wf.status === 'FAILED' ? (
            <AlertCircle className="h-2.5 w-2.5" />
          ) : null}
          {meta.label}
        </span>
        {(feedback || wf.error) && (
          <span
            className="truncate text-rose-600 dark:text-rose-400"
            title={feedback || wf.error || undefined}
          >
            {feedback || wf.error}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {canApprove && (
          <button
            type="button"
            disabled={!canRun || busyAction !== null}
            title={canRun ? '批准并继续执行该卡片' : '分区运行锁已开启，无权批准'}
            onClick={() => void invokeAction('approve')}
            className="inline-flex items-center gap-0.5 rounded bg-amber-500 px-1.5 py-0.5 font-medium text-white hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Check className="h-2.5 w-2.5" />
            批准
          </button>
        )}
        {canCancel && (
          <button
            type="button"
            disabled={!canRun || busyAction !== null}
            title={canRun ? '取消当前任务' : '分区运行锁已开启，无权取消'}
            onClick={() => void invokeAction('cancel')}
            className="inline-flex items-center gap-0.5 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <Square className="h-2.5 w-2.5" />
            取消
          </button>
        )}
        {!isRunning && (
          <button
            type="button"
            disabled={!canRun || busyAction !== null}
            title={canRun ? '触发执行该卡片状态机' : '分区运行锁已开启，无权触发执行'}
            onClick={() => void invokeAction('trigger')}
            className="inline-flex items-center gap-0.5 rounded bg-sky-600 px-1.5 py-0.5 font-medium text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <Play className="h-2.5 w-2.5" />
            运行
          </button>
        )}
      </div>
    </div>
  );
}
