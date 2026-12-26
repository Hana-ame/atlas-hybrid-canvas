/**
 * @file useWidgetButtonRunner.ts
 * @description 节点旧版/声明式按钮执行器（HTTP 按钮与独立脚本按钮），从 useWidgetScriptExecution 拆出。
 */
import { useCallback, useRef, type MutableRefObject } from 'react';
import { isSafeImageUrl } from '../../core/media/mediaHelper';
import { findAutoRunButtonsForIncomingEdges, findAutoRunButtonsForNode, groupOutgoingEdgesByTarget } from '../../core/graph/autoRunButtons';
import type {
  EdgeSnapshot,
  PeerWidgetSnapshot,
  ScriptTriggerEvent,
} from '../../core/scriptSandbox';
import { getClientAuthCapabilities } from '../../core/runtime/runtimeConfig';
import { runUnifiedScript } from '../../core/runtime/backendScriptClient';
import { executeHttpButtonAction } from '../../core/net/httpButton';
import { evaluateZoneAccess } from '../../core/graph/zonePermissions';
import { hasDeclaredContents } from '../../core/nodeContents';
import type { BlueprintEdge, EffectiveBlueprintNode, WidgetButtonSpec } from '../../core/types';
import type { CanvasScriptExecutionCtx } from '../canvas/canvasCtx';

export type ExecuteUnifiedWidgetScriptFn = (
  nodeId: string,
  trigger: ScriptTriggerEvent,
  overrideVars?: Record<string, unknown>,
  depth?: number,
  peerOverrides?: Record<string, Partial<PeerWidgetSnapshot>>,
  edgesOverride?: Record<string, BlueprintEdge>
) => Promise<void>;

type PendingButtonRun = {
  nodeId: string;
  btn: WidgetButtonSpec;
  cascadeDepth: number;
  varsOverride?: Record<string, unknown>;
  skipCascade: boolean;
  waiters: Array<(ok: boolean) => void>;
};

function stringifyLogValue(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

/** 按钮没有自行输出日志时，用真实返回值或相对运行前的变量变更作为日志内容。 */
function buildButtonOutcomeLog(
  beforeVars: Record<string, unknown> | undefined,
  updatedVars: Record<string, unknown> | undefined
): string {
  if (updatedVars && Object.prototype.hasOwnProperty.call(updatedVars, 'fnResult')) {
    return `返回：${stringifyLogValue(updatedVars.fnResult)}`;
  }
  const changed: Record<string, unknown> = {};
  const keys = new Set([
    ...Object.keys(beforeVars ?? {}),
    ...Object.keys(updatedVars ?? {}),
  ]);
  for (const key of keys) {
    if (key === 'fnResult') continue;
    const beforeText = stringifyLogValue(beforeVars?.[key]);
    const afterText = stringifyLogValue(updatedVars?.[key]);
    if (beforeText !== afterText) changed[key] = updatedVars?.[key];
  }
  if (Object.keys(changed).length > 0) return `变更：${stringifyLogValue(changed)}`;
  return `变量：${stringifyLogValue(updatedVars ?? {})}`;
}

export function useWidgetButtonRunner(
  ctx: CanvasScriptExecutionCtx,
  executeUnifiedWidgetScriptRef: MutableRefObject<ExecuteUnifiedWidgetScriptFn>,
  buildPeerSnapshots: (sourceNodes: Record<string, EffectiveBlueprintNode>, overrides?: Record<string, Partial<PeerWidgetSnapshot>>) => Record<string, PeerWidgetSnapshot>,
  buildEdgeSnapshots: (edgeMap: Record<string, BlueprintEdge>) => EdgeSnapshot[]
) {
  const {
    SELF_CID,
    appendNodeLogs,
    edgesRef,
    effectiveNodesRef,
    overlayRef,
    roomStatusRef,
    setBase,
    setBusyButtonKey,
    setChunkSyncTick,
    setOverlay,
    setStatusLog,
  } = ctx;

  const runningButtonKeysRef = useRef<Set<string>>(new Set());
  const pendingButtonRunsRef = useRef<Map<string, PendingButtonRun>>(new Map());
  const handleRunButtonRef = useRef<
    (nodeId: string, btn: WidgetButtonSpec, cascadeDepth?: number, varsOverride?: Record<string, unknown>, skipCascade?: boolean) => Promise<boolean>
  >(async () => false);
  const triggerAutoRunButtonsForNodeRef = useRef<
    (nodeId: string, cascadeDepth?: number, varsOverride?: Record<string, unknown>) => Promise<void>
  >(async () => {});
  const triggerDownstreamAutoRunButtonsRef = useRef<
    (sourceNodeId: string, cascadeDepth?: number, varsOverridesByNode?: Record<string, Record<string, unknown>>) => Promise<void>
  >(async () => {});

  const handleRunButton = useCallback(async (nodeId: string, btn: WidgetButtonSpec, cascadeDepth = 0, varsOverride?: Record<string, unknown>, skipCascade = false): Promise<boolean> => {
    if (cascadeDepth > 4) return false;
    const entity = effectiveNodesRef.current[nodeId];
    if (!entity) return false;
    const caps = getClientAuthCapabilities();
    const zoneAccess = evaluateZoneAccess(entity, ctx.baseRef.current.annotations, {
      role: caps.probed && !caps.canPublish ? 'guest' : 'member',
    });
    if (!zoneAccess.canRun) {
      setStatusLog('该分区已对你加运行锁（run lock），无权运行此节点');
      return false;
    }
    const key = `${nodeId}:${btn.id}`;
    if (runningButtonKeysRef.current.has(key)) {
      // 同一自动运行按钮在途时保留最后一次输入触发，等本次结束立刻用最新 vars 重跑，
      // 避免快速输入只跑中间值；等待该重跑完成的调用方拿到同一个最终结果，级联不会丢。
      const existing = pendingButtonRunsRef.current.get(key);
      if (existing) {
        existing.varsOverride = varsOverride;
        existing.cascadeDepth = cascadeDepth;
        existing.skipCascade = skipCascade;
        return new Promise<boolean>((resolve) => existing.waiters.push(resolve));
      }
      return new Promise<boolean>((resolve) => {
        pendingButtonRunsRef.current.set(key, {
          nodeId,
          btn,
          cascadeDepth,
          varsOverride,
          skipCascade,
          waiters: [resolve],
        });
      });
    }
    runningButtonKeysRef.current.add(key);
    setBusyButtonKey(key);

    try {
      if (btn.actionType === 'script' && !getClientAuthCapabilities().canRunScripts) {
        setStatusLog('当前为只读游客模式，无法运行卡片脚本（请前往 /auth 兑换成员凭证，或直接使用 Git Proxy 互动）');
        return false;
      }
      if (btn.actionType === 'script' && btn.fnPath) {
        const liveVars = varsOverride ?? overlayRef.current.runtimeVars[nodeId] ?? entity.effectiveVars;
        const peers = buildPeerSnapshots(effectiveNodesRef.current, { [nodeId]: { vars: liveVars } });
        const edgesSnap = buildEdgeSnapshots(edgesRef.current);
        const res = await runUnifiedScript({
          code: '',
          fnPath: btn.fnPath,
          nodeId,
          vars: liveVars,
          selfEntity: peers[nodeId],
          peers,
          edges: edgesSnap,
        });
        if (!res.ok) {
          appendNodeLogs(nodeId, `btn:${btn.label}`, [
            ...res.logs.map((m) => ({ level: 'log' as const, message: m })),
            { level: 'error', message: res.error || '脚本运行失败' },
          ]);
          setStatusLog(`沙箱拦截/报错：${res.error}`);
          return false;
        }
        const updatedVars = hasDeclaredContents(entity) && 'contents' in res.updatedVars
          ? (() => { const next = { ...res.updatedVars }; delete next.contents; return next; })()
          : res.updatedVars;
        const outcomeLog = buildButtonOutcomeLog(liveVars, updatedVars);
        if (res.logs.length > 0) {
          appendNodeLogs(
            nodeId,
            `btn:${btn.label}`,
            res.logs.map((m) => ({ level: 'log' as const, message: m }))
          );
        } else {
          appendNodeLogs(nodeId, `btn:${btn.label}`, [
            { level: 'log', message: outcomeLog },
          ]);
        }
        // 同步刷新 overlayRef.current：随后 handleRunButton 沿出站连线级联下游 autoRun 时，
        // 下游读到的是本次 /fn 返回的最新 vars，而不是 React 尚未渲染的旧叠加层。
        overlayRef.current = {
          ...overlayRef.current,
          runtimeVars: {
            ...overlayRef.current.runtimeVars,
            [nodeId]: updatedVars,
          },
        };
        setOverlay((prev) => {
          const nextAnnOverrides = { ...(prev.annotationOverrides ?? {}) };
          for (const op of res.annotationOps) {
            const safePatch = { ...op.patch };
            if (typeof safePatch.imageUrl === 'string' && safePatch.imageUrl.trim() && !isSafeImageUrl(safePatch.imageUrl)) {
              delete safePatch.imageUrl;
            }
            nextAnnOverrides[op.id] = {
              ...(nextAnnOverrides[op.id] ?? {}),
              ...safePatch,
            };
          }
          return {
            ...prev,
            runtimeVars: {
              ...prev.runtimeVars,
              [nodeId]: updatedVars,
            },
            annotationOverrides: nextAnnOverrides,
          };
        });
        const touchedLayoutOrStyle = ['x', 'y', 'pos', 'width', 'height', 'title', 'color', 'type', 'category'].some(
          (k) => k in updatedVars
        );
        if (res.annotationOps.length > 0 || touchedLayoutOrStyle) {
          setChunkSyncTick((t) => t + 1);
        }
        // 唯一级联路径：按出站连线触发下游开启了 autoRunOnChange 的卡片。
        // 同一目标卡的全部 autoRun 按钮由 triggerAutoRunButtonsForNode 并发跑完后统一级联一次，
        // 避免本卡多个自动按钮各自向下游扇出，导致下游被重复执行。
        const fanoutTasks: Array<Promise<void>> = [];
        if (!skipCascade && cascadeDepth < 4) {
          const outgoingByTarget = groupOutgoingEdgesByTarget(edgesRef.current, nodeId);
          for (const [dstId, incomingEdges] of outgoingByTarget.entries()) {
            const dstNode = effectiveNodesRef.current[dstId];
            if (findAutoRunButtonsForIncomingEdges(dstNode, incomingEdges).length === 0) continue;
            fanoutTasks.push(triggerAutoRunButtonsForNodeRef.current(dstId, cascadeDepth));
          }
        }
        if (fanoutTasks.length > 0) {
          await Promise.all(fanoutTasks);
        }
        const compactOutcome = outcomeLog.length > 180 ? `${outcomeLog.slice(0, 180)}…` : outcomeLog;
        setStatusLog(res.logs.length > 0 ? `输出：${res.logs.join(' | ')}` : compactOutcome);
        return true;
      } else if (btn.actionType === 'proxy_http' && btn.proxyUrl) {
        const data = await executeHttpButtonAction(btn);
        const outcome = data.ok
          ? {
              lastHttpStatus: data.status ?? 200,
              ...(data.responseBody !== undefined ? { lastHttpResponse: data.responseBody } : {}),
            }
          : { lastHttpStatus: data.error ?? 'error' };
        setOverlay((prev) => ({
          ...prev,
          runtimeVars: {
            ...prev.runtimeVars,
            [nodeId]: {
              ...(prev.runtimeVars[nodeId] ?? entity.effectiveVars ?? {}),
              ...outcome,
            },
          },
        }));
        const route = data.usedProxy ? '服务端代理' : '直连';
        const message = data.ok
          ? `${route}请求成功 (HTTP ${data.status})，返回：${stringifyLogValue(data.responseBody)}`
          : `${route}请求失败：${data.error}`;
        appendNodeLogs(nodeId, `btn:${btn.label}`, [{ level: data.ok ? 'log' : 'error', message }]);
        setStatusLog(message);
        return data.ok;
      }
      return false;
    } finally {
      runningButtonKeysRef.current.delete(key);
      const remainingKeys = Array.from(runningButtonKeysRef.current);
      setBusyButtonKey(remainingKeys.length > 0 ? remainingKeys[remainingKeys.length - 1] : null);
      const pending = pendingButtonRunsRef.current.get(key);
      if (pending) {
        pendingButtonRunsRef.current.delete(key);
        void handleRunButtonRef.current(pending.nodeId, pending.btn, pending.cascadeDepth, pending.varsOverride, pending.skipCascade)
          .then((ok) => {
            for (const resolve of pending.waiters) resolve(ok);
          })
          .catch(() => {
            for (const resolve of pending.waiters) resolve(false);
          });
      }
    }
  }, []);
  handleRunButtonRef.current = handleRunButton;

  const triggerAutoRunButtonsForNode = useCallback(
    async (nodeId: string, cascadeDepth = 0, varsOverride?: Record<string, unknown>) => {
      if (cascadeDepth >= 4) return;
      const node = effectiveNodesRef.current[nodeId];
      const autoButtons = findAutoRunButtonsForNode(node);
      if (autoButtons.length === 0) return;
      // 同卡自动按钮串行执行并传递最新 vars，避免并发任务各自基于旧快照整对象覆盖 runtimeVars（Lost Update）。
      let currentVarsOverride = varsOverride;
      let anySucceeded = false;
      for (const autoBtn of autoButtons) {
        const ok = await handleRunButton(nodeId, autoBtn, cascadeDepth + 1, currentVarsOverride, true);
        if (ok) anySucceeded = true;
        const latestVars = overlayRef.current.runtimeVars[nodeId];
        if (latestVars) currentVarsOverride = latestVars;
      }
      if (!anySucceeded) return;
      await triggerDownstreamAutoRunButtonsRef.current(nodeId, cascadeDepth + 1);
    },
    [effectiveNodesRef, handleRunButton, overlayRef]
  );
  triggerAutoRunButtonsForNodeRef.current = triggerAutoRunButtonsForNode;

  const triggerDownstreamAutoRunButtons = useCallback(
    async (
      sourceNodeId: string,
      cascadeDepth = 0,
      varsOverridesByNode?: Record<string, Record<string, unknown>>
    ) => {
      if (cascadeDepth >= 4) return;
      const outgoingByTarget = groupOutgoingEdgesByTarget(edgesRef.current, sourceNodeId);
      const tasks: Promise<void>[] = [];
      for (const [dstId, incomingEdges] of outgoingByTarget.entries()) {
        const dstNode = effectiveNodesRef.current[dstId];
        if (findAutoRunButtonsForIncomingEdges(dstNode, incomingEdges).length === 0) continue;
        tasks.push(triggerAutoRunButtonsForNode(dstId, cascadeDepth, varsOverridesByNode?.[dstId]));
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
    },
    [edgesRef, effectiveNodesRef, triggerAutoRunButtonsForNode]
  );
  triggerDownstreamAutoRunButtonsRef.current = triggerDownstreamAutoRunButtons;

  return { handleRunButton, triggerAutoRunButtonsForNode, triggerDownstreamAutoRunButtons };
}
