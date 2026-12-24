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
import { evaluateZoneAccess } from '../../core/graph/zonePermissions';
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

  const handleRunButton = useCallback(async (nodeId: string, btn: WidgetButtonSpec, cascadeDepth = 0) => {
    if (cascadeDepth > 4) return;
    const entity = effectiveNodesRef.current[nodeId];
    if (!entity) return;
    const caps = getClientAuthCapabilities();
    const zoneAccess = evaluateZoneAccess(entity, ctx.baseRef.current.annotations, {
      role: caps.probed && !caps.canPublish ? 'guest' : 'member',
    });
    if (!zoneAccess.canRun) {
      setStatusLog('该分区已对你加运行锁（run lock），无权运行此节点');
      return;
    }
    const key = `${nodeId}:${btn.id}`;
    if (runningButtonKeysRef.current.has(key)) return;
    runningButtonKeysRef.current.add(key);
    setBusyButtonKey(key);

    try {
      if (btn.actionType === 'script' && !getClientAuthCapabilities().canRunScripts) {
        setStatusLog('当前为只读游客模式，无法运行卡片脚本（请前往 /auth 兑换成员凭证，或直接使用 Git Proxy 互动）');
        return;
      }
      if (btn.actionType === 'script' && btn.fnPath) {
        const peers = buildPeerSnapshots(effectiveNodesRef.current);
        const edgesSnap = buildEdgeSnapshots(edgesRef.current);
        const res = await runUnifiedScript({
          code: '',
          fnPath: btn.fnPath,
          nodeId,
          vars: entity.effectiveVars,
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
          return;
        }
        if (res.logs.length > 0) {
          appendNodeLogs(
            nodeId,
            `btn:${btn.label}`,
            res.logs.map((m) => ({ level: 'log' as const, message: m }))
          );
        }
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
              [nodeId]: res.updatedVars,
            },
            annotationOverrides: nextAnnOverrides,
          };
        });
        const touchedLayoutOrStyle = ['x', 'y', 'pos', 'width', 'height', 'title', 'color', 'type', 'category'].some(
          (k) => k in res.updatedVars
        );
        if (res.annotationOps.length > 0 || touchedLayoutOrStyle) {
          setChunkSyncTick((t) => t + 1);
        }
        // 唯一级联路径：按出站连线触发下游开启了 autoRunOnChange 的按钮
        const fanoutTasks: Array<Promise<void>> = [];
        if (cascadeDepth < 4) {
          const outgoingByTarget = groupOutgoingEdgesByTarget(edgesRef.current, nodeId);
          for (const [dstId, incomingEdges] of outgoingByTarget.entries()) {
            const dstNode = effectiveNodesRef.current[dstId];
            const autoButtons = findAutoRunButtonsForIncomingEdges(dstNode, incomingEdges);
            for (const autoBtn of autoButtons) {
              fanoutTasks.push(handleRunButton(dstId, autoBtn, cascadeDepth + 1));
            }
          }
        }
        if (fanoutTasks.length > 0) {
          await Promise.all(fanoutTasks);
        }
        setStatusLog(res.logs.length > 0 ? `输出：${res.logs.join(' | ')}` : `已更新本地 vars (${entity.title})`);
      }
    } finally {
      runningButtonKeysRef.current.delete(key);
      setBusyButtonKey(null);
    }
  }, []);

  const triggerDownstreamAutoRunButtons = useCallback(
    async (sourceNodeId: string, cascadeDepth = 0) => {
      if (cascadeDepth >= 4) return;
      const outgoingByTarget = groupOutgoingEdgesByTarget(edgesRef.current, sourceNodeId);
      const tasks: Promise<void>[] = [];
      for (const [dstId, incomingEdges] of outgoingByTarget.entries()) {
        const dstNode = effectiveNodesRef.current[dstId];
        const autoButtons = findAutoRunButtonsForIncomingEdges(dstNode, incomingEdges);
        for (const autoBtn of autoButtons) {
          tasks.push(handleRunButton(dstId, autoBtn, cascadeDepth + 1));
        }
      }
      if (tasks.length > 0) {
        await Promise.all(tasks);
      }
    },
    [edgesRef, effectiveNodesRef, handleRunButton]
  );

  const triggerAutoRunButtonsForNode = useCallback(
    async (nodeId: string, cascadeDepth = 0) => {
      if (cascadeDepth >= 4) return;
      const node = effectiveNodesRef.current[nodeId];
      const autoButtons = findAutoRunButtonsForNode(node);
      if (autoButtons.length === 0) return;
      await Promise.all(autoButtons.map((autoBtn) => handleRunButton(nodeId, autoBtn, cascadeDepth + 1)));
    },
    [effectiveNodesRef, handleRunButton]
  );

  return { handleRunButton, triggerAutoRunButtonsForNode, triggerDownstreamAutoRunButtons };
}
