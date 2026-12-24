/**
 * @file useWidgetButtonRunner.ts
 * @description 节点旧版/声明式按钮执行器（HTTP 按钮与独立脚本按钮），从 useWidgetScriptExecution 拆出。
 */
import { useCallback, type MutableRefObject } from 'react';
import { isSafeImageUrl } from '../../core/media/mediaHelper';
import { getReactiveTargetNodeIds } from '../../core/graph/edgeGraph';
import { findAutoRunButtonsForIncomingEdges, groupOutgoingEdgesByTarget } from '../../core/graph/autoRunButtons';
import type {
  EdgeSnapshot,
  PeerWidgetSnapshot,
  ScriptTriggerEvent,
} from '../../core/scriptSandbox';
import { executeHttpButtonAction } from '../../core/net/httpButton';
import { getClientAuthCapabilities } from '../../core/runtime/runtimeConfig';
import { runUnifiedScript } from '../../core/runtime/backendScriptClient';
import { evaluateZoneAccess } from '../../core/graph/zonePermissions';
import { canDeliverMessageToCard } from '../../core/graph/messageScope';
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
    setBusyButtonKey(key);

    try {
      if (btn.actionType === 'script' && !getClientAuthCapabilities().canRunScripts) {
        setStatusLog('当前为只读游客模式，无法运行卡片脚本（请前往 /auth 兑换成员凭证，或直接使用 Git Proxy 互动）');
        return;
      }
      if (btn.actionType === 'script' && (btn.code || btn.fnPath)) {
        const peers = buildPeerSnapshots(effectiveNodesRef.current);
        const edgesSnap = buildEdgeSnapshots(edgesRef.current);
        const res = await runUnifiedScript({
          code: btn.code ?? '',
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
        const freshOverrides = { [nodeId]: { vars: res.updatedVars } };
        const notifiedIds = new Set<string>();
        const fanoutTasks: Array<Promise<void>> = [];
        // 与控件脚本路径一致：按 targetId + event 归并，避免同一脚本被并发执行后覆盖彼此结果
        const mergedEmits = new Map<string, { targetId: string; event: string; payloads: unknown[] }>();
        for (const em of res.emitOps) {
          // 作用域过滤：显式目标必须是自身或「有对应输入连线」的卡片；广播只送达已连线的下游脚本卡片
          const targets =
            em.targetId === '*'
              ? Object.values(effectiveNodesRef.current)
                  .filter(
                    (n) =>
                      n.id !== nodeId &&
                      Boolean(n.script) &&
                      canDeliverMessageToCard({
                        fromId: nodeId,
                        targetId: n.id,
                        edges: Object.values(edgesRef.current),
                        targetNode: n,
                      })
                  )
                  .map((n) => n.id)
              : canDeliverMessageToCard({
                    fromId: nodeId,
                    targetId: em.targetId,
                    edges: Object.values(edgesRef.current),
                    targetNode: effectiveNodesRef.current[em.targetId],
                  })
                ? [em.targetId]
                : [];
          for (const tid of targets) {
            notifiedIds.add(tid);
            const key = `${tid}\u0000${em.event}`;
            const bucket = mergedEmits.get(key);
            if (bucket) {
              bucket.payloads.push(em.payload);
            } else {
              mergedEmits.set(key, { targetId: tid, event: em.event, payloads: [em.payload] });
            }
          }
        }
        for (const { targetId: tid, event, payloads } of mergedEmits.values()) {
          const payload = payloads.length === 1 ? payloads[0] : payloads;
          fanoutTasks.push(
            executeUnifiedWidgetScriptRef.current(
              tid,
              { kind: 'message', event, payload, fromId: nodeId, fromTitle: entity.title },
              undefined,
              1,
              freshOverrides
            )
          );
        }
        const downstreamIds = getReactiveTargetNodeIds(
          edgesRef.current,
          nodeId,
          notifiedIds
        ).filter((dstId) => Boolean(effectiveNodesRef.current[dstId]?.script));
        for (const dstId of downstreamIds) {
          fanoutTasks.push(
            executeUnifiedWidgetScriptRef.current(dstId, { kind: 'render' }, undefined, 1, freshOverrides)
          );
        }
        // 按钮级自动运行 onchange：按出站连线端口级联触发下游订阅了对应入点的按钮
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
        setStatusLog(res.logs.length > 0 ? `脚本输出：${res.logs.join(' | ')}` : `已更新本地 vars (${entity.title})`);
      } else if (btn.actionType === 'proxy_http' && btn.proxyUrl) {
        const data = await executeHttpButtonAction(btn);
        setOverlay((prev) => ({
          ...prev,
          runtimeVars: {
            ...prev.runtimeVars,
            [nodeId]: {
              ...(prev.runtimeVars[nodeId] ?? {}),
              lastHttpStatus: data.ok ? data.status ?? 200 : data.error ?? 'error',
              ...(data.responseBody !== undefined ? { lastHttpResponse: data.responseBody } : {}),
            },
          },
        }));
        setStatusLog(
          data.ok
            ? `${data.usedProxy ? '服务端代理' : '直连'}请求成功 (HTTP ${data.status})`
            : `${data.usedProxy ? '代理' : '直连'}请求失败：${data.error}`
        );
      }
    } finally {
      setBusyButtonKey(null);
    }
  }, []);

  return { handleRunButton };
}
