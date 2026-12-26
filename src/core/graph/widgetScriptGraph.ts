/**
 * @file widgetScriptGraph.ts
 * @description Pure, React-free graph snapshot & reactive variable propagation planner
 * extracted from `src/hooks/useWidgetScriptExecution.ts`.
 */
import { getReactiveTargetNodeIds } from './edgeGraph';
import { computeSemanticPropagation } from './semanticFlow';
export { computeSemanticPropagation };
import type { EdgeSnapshot, PeerWidgetSnapshot } from '../scriptSandbox';
import type { BlueprintEdge, EffectiveBlueprintNode, LocalOverlayState } from '../types';
import { contentsToPlainText, resolveNodeContents } from '../nodeContents';

export function buildPeerWidgetSnapshots(
  sourceNodes: Record<string, EffectiveBlueprintNode>,
  overrides?: Record<string, Partial<PeerWidgetSnapshot>>
): Record<string, PeerWidgetSnapshot> {
  const peers: Record<string, PeerWidgetSnapshot> = {};
  for (const n of Object.values(sourceNodes)) {
    const ov = overrides?.[n.id];
    peers[n.id] = {
      id: n.id,
      title: ov?.title ?? n.title,
      label: ov?.label ?? ov?.title ?? n.title,
      body: ov?.body ?? (n.body || contentsToPlainText(resolveNodeContents(n))),
      x: ov?.x ?? n.x,
      y: ov?.y ?? n.y,
      width: ov?.width ?? n.width,
      height: ov?.height ?? n.height,
      color: ov?.color ?? n.color,
      vars: ov?.vars ? { ...ov.vars } : { ...n.effectiveVars },
    };
  }
  return peers;
}

export function buildEdgeRuntimeSnapshots(
  edgeMap: Record<string, BlueprintEdge>,
  edgeRuntimeMap: LocalOverlayState['edgeRuntime'] = {}
): EdgeSnapshot[] {
  const rtMap = edgeRuntimeMap ?? {};
  return Object.values(edgeMap).map((e) => {
    const rt = rtMap[e.id];
    return {
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle,
      targetHandle: e.targetHandle,
      label: rt?.tag !== undefined ? rt.tag : e.label,
      color: rt?.color !== undefined && rt.color !== '' ? rt.color : e.color,
      dashed: rt?.dashed !== undefined ? rt.dashed : e.dashed,
      name: rt?.name,
      width: rt?.width,
      msg: rt?.msg,
      flag: rt?.flag,
      seq: rt?.seq,
    };
  });
}

export interface LiveVarPropagationPlan {
  activeEdges: Record<string, BlueprintEdge>;
  changedEdgeIds: string[];
  edgeNames: Record<string, string>;
  mergedTargetVars: Record<string, Record<string, unknown>>;
  downstreamNodeIds: string[];
}

/**
 * Pure propagation planner for live variable updates:
 * computes updated semantic edge names, merged target runtimeVars patches,
 * and deduplicated downstream reactive node IDs without mutating React state.
 */
export function planLiveVarPropagation(
  nodeId: string,
  nextVars: Record<string, unknown>,
  effectiveNodes: Record<string, EffectiveBlueprintNode>,
  edges: Record<string, BlueprintEdge>,
  runtimeVars: Record<string, Record<string, unknown>>
): LiveVarPropagationPlan {
  const activeEdges: Record<string, BlueprintEdge> = { ...edges };
  const sem = computeSemanticPropagation(nodeId, nextVars, effectiveNodes, activeEdges);
  const changedEdgeIds = Object.keys(sem.edgeNames).filter(
    (eid) => activeEdges[eid] && activeEdges[eid].name !== sem.edgeNames[eid]
  );
  for (const eid of changedEdgeIds) {
    activeEdges[eid] = { ...activeEdges[eid], name: sem.edgeNames[eid] };
  }

  const mergedTargetVars: Record<string, Record<string, unknown>> = {};
  for (const [tid, patch] of Object.entries(sem.targetVarPatches)) {
    if (effectiveNodes[tid]?.dataLocked) continue;
    const cur = runtimeVars[tid] ?? effectiveNodes[tid]?.effectiveVars ?? {};
    mergedTargetVars[tid] = { ...cur, ...patch };
  }

  const downstreamSet = new Set<string>([
    ...Object.keys(mergedTargetVars),
    ...getReactiveTargetNodeIds(activeEdges, nodeId).filter((tid) => !effectiveNodes[tid]?.dataLocked),
  ]);
  downstreamSet.delete(nodeId);

  return {
    activeEdges,
    changedEdgeIds,
    edgeNames: sem.edgeNames,
    mergedTargetVars,
    downstreamNodeIds: Array.from(downstreamSet),
  };
}
