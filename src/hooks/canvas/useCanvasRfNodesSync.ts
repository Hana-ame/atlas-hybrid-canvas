/**
 * @file src/hooks/useCanvasRfNodesSync.ts
 * @description 从 App.tsx 抽离的 React Flow 可见节点投影与防闪烁拖拽提交 Hook。
 */

import { useCallback, useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { applyNodeChanges, type Node, type NodeChange } from '@xyflow/react';
import { getGroupSiblingIds } from '../../core/graph/cardGroupOps';
import type { AnnotationNodeData } from '../../canvas-engine/AnnotationNode';
import type { DanglingPlugNodeData } from '../../canvas-engine/DanglingPlugNode';
import type { WidgetNodeData } from '../../core/widgetNodeTypes';
import type { ChunkManager } from '../../canvas-engine/spatial/chunkManager';
import { isBoxIntersecting, type ThreeRingBounds } from '../../canvas-engine/spatial/viewportCulling';
import { evaluateZoneAccess } from '../../core/graph/zonePermissions';
import { projectCollapsedSubcanvases } from '../../core/graph/subcanvasProjection';
import { isEdgeRenderable } from '../../core/graph/edgePrimitives';
import type {
  CanvasAnnotation,
  BaseBlueprint,
  BlueprintEdge,
  EffectiveBlueprintNode,
  LocalNodePatch,
  LODLevel,
  RoomHistoryEntryItem,
} from '../../core/types';

const DRAGGING_NODE_CLASS = 'atlas-node-dragging';

/** 为手动拖动中的节点（含卡组兄弟节点）维护独立类名，避免依赖 React Flow 内部 dragging 类失效时仍套用 transform 过渡。 */
export function markDraggingNodeClasses(nodes: Node[], draggingIds: Set<string>): Node[] {
  return nodes.map((node) => {
    const existing = node.className ?? '';
    const base = existing.split(/\s+/).filter((c) => c && c !== DRAGGING_NODE_CLASS).join(' ');
    const wanted = draggingIds.has(node.id) ? (base ? `${base} ${DRAGGING_NODE_CLASS}` : DRAGGING_NODE_CLASS) : base;
    if (wanted === existing) return node;
    return { ...node, className: wanted || undefined };
  });
}

/**
 * 卡组主节点拖拽结束时，为所有未显式拖动的兄弟节点生成 dragging:false 清理变更，
 * 同时从 draggingNodeIdsRef 中移除它们，避免 React Flow 的 node.dragging 永久残留。
 */
export function buildGroupSiblingDragEndChanges(params: {
  siblings: string[];
  explicitPosIds: Set<string>;
  curNodes: Node[];
  draggingNodeIds: Set<string>;
  handledSiblingIds?: Set<string>;
}): NodeChange[] {
  const { siblings, explicitPosIds, curNodes, draggingNodeIds, handledSiblingIds } = params;
  const changes: NodeChange[] = [];
  for (const sibId of siblings) {
    if (explicitPosIds.has(sibId)) continue;
    if (handledSiblingIds?.has(sibId)) continue;
    const wasInRef = draggingNodeIds.delete(sibId);
    const sibNode = curNodes.find((n) => n.id === sibId);
    if (!wasInRef && !sibNode?.dragging) continue;
    handledSiblingIds?.add(sibId);
    changes.push({
      id: sibId,
      type: 'position',
      ...(sibNode ? { position: sibNode.position } : {}),
      dragging: false,
    });
  }
  return changes;
}

/** 拖拽结束时仅在取整坐标与当前生效节点不同步时才写入历史/补丁，避免无位移拖动污染撤销栈。 */
export function shouldCommitDragFinal(
  effectiveNode: Pick<EffectiveBlueprintNode, 'x' | 'y'> | undefined,
  x: number,
  y: number
): boolean {
  return !effectiveNode || effectiveNode.x !== x || effectiveNode.y !== y;
}

/** 注释节点拖拽结束同样只在真实位移时提交，避免无位移点击污染历史。 */
export function buildAnnotationDragFinal(
  annotations: Record<string, Pick<CanvasAnnotation, 'id' | 'x' | 'y'>>,
  annId: string,
  x: number,
  y: number
): { id: string; x: number; y: number } | null {
  const ann = annotations[annId];
  if (!ann) return null;
  if (ann.x === x && ann.y === y) return null;
  return { id: annId, x, y };
}

function isDraggingTargetAlive(
  id: string,
  nodes: Record<string, unknown>,
  annotations: Record<string, unknown>
): boolean {
  if (id.startsWith('ann-node:')) return Boolean(annotations[id.slice('ann-node:'.length)]);
  return Boolean(nodes[id]);
}

/** 清理已从生效数据中消失的拖拽 ID，防止删除/导入后拖拽状态永久泄漏。 */
export function pruneStaleDraggingNodeIds(
  draggingIds: Set<string>,
  nodes: Record<string, unknown>,
  annotations: Record<string, unknown>
): string[] {
  const removed: string[] = [];
  for (const id of Array.from(draggingIds)) {
    if (isDraggingTargetAlive(id, nodes, annotations)) continue;
    draggingIds.delete(id);
    removed.push(id);
  }
  return removed;
}

/**
 * 远端删除卡组主卡时，存活兄弟节点可能仍被标记为拖拽中（主卡的 dragging:false 不会再到达）。
 * 依据上一轮投影中已消失节点残留的 entity.groupId，找出同组仍存活的拖拽节点一并清理，避免永久卡死拖拽态。
 */
export function collectStaleGroupSiblingIds(
  staleIds: readonly string[],
  prevRfNodes: readonly Node[],
  effectiveNodes: Record<string, EffectiveBlueprintNode>,
  draggingIds: ReadonlySet<string>
): string[] {
  if (staleIds.length === 0 || draggingIds.size === 0) return [];
  const groupIds = new Set<string>();
  for (const staleId of staleIds) {
    const prev = prevRfNodes.find((n) => n.id === staleId);
    const gid = (prev?.data as { entity?: { groupId?: unknown } } | undefined)?.entity?.groupId;
    if (typeof gid === 'string' && gid.trim()) groupIds.add(gid.trim());
  }
  if (groupIds.size === 0) return [];
  const out: string[] = [];
  for (const [id, node] of Object.entries(effectiveNodes)) {
    if (!draggingIds.has(id)) continue;
    const gid = typeof node.groupId === 'string' ? node.groupId.trim() : '';
    if (gid && groupIds.has(gid)) out.push(id);
  }
  return out;
}

/** 是否存在仍然对应生效节点的拖拽 ID；只有陈旧 ID 时不应继续阻塞 chunk 重建。 */
export function hasLiveDraggingNode(
  draggingIds: ReadonlySet<string>,
  nodes: Record<string, unknown>,
  annotations: Record<string, unknown>
): boolean {
  for (const id of draggingIds) {
    if (isDraggingTargetAlive(id, nodes, annotations)) return true;
  }
  return false;
}

/** 取消拖拽会话：清掉节点上的 dragging 标志与拖拽类名。 */
export function clearDraggingNodeState(nodes: Node[]): Node[] {
  const cleaned = nodes.map((n) => (n.dragging ? { ...n, dragging: false } : n));
  return markDraggingNodeClasses(cleaned, new Set());
}

/** 将新创建节点（复制/模板）标记为选中；其余节点选中态由调用方先清理。 */
export function applyPendingNodeSelection(nodes: Node[], pendingIds: ReadonlySet<string>): Node[] {
  if (pendingIds.size === 0) return nodes;
  let changed = false;
  const next = nodes.map((n) => {
    if (!pendingIds.has(n.id) || n.selected) return n;
    changed = true;
    return { ...n, selected: true };
  });
  return changed ? next : nodes;
}

export interface UseCanvasRfNodesSyncOptions {
  SELF_CID: string;
  lod: LODLevel;
  viewportBucketKey: string;
  renderVersion: number;
  threeRingBounds: ThreeRingBounds;
  chunkManagerRef: MutableRefObject<ChunkManager | null>;
  draggingNodeIdsRef: MutableRefObject<Set<string>>;
  edgesRef: MutableRefObject<Record<string, BlueprintEdge>>;
  rfNodesRef: MutableRefObject<Node[]>;
  effectiveNodesRef: MutableRefObject<Record<string, EffectiveBlueprintNode>>;
  effectiveNodes: Record<string, EffectiveBlueprintNode>;
  effectiveAnnotations: Record<string, CanvasAnnotation>;
  effectiveAnnotationsRef: MutableRefObject<Record<string, CanvasAnnotation>>;
  pendingSelectNodeIdsRef: MutableRefObject<Set<string> | null>;
  annotationEditMode: boolean;
  widgetHistoryNodeId: string | null;
  widgetHistory: RoomHistoryEntryItem[];
  widgetHistoryLoading: boolean;
  busyButtonKey: string | null;
  setRfNodes: Dispatch<SetStateAction<Node[]>>;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  pushHistory: () => void;
  commitInteractiveNodePatches: (patches: Record<string, LocalNodePatch>) => void;
  handleRunButton: WidgetNodeData['onRunButton'];
  nodeActions: NonNullable<WidgetNodeData['nodeActions']>;
  handleToggleLock: WidgetNodeData['onToggleLock'];
  handleToggleDataLock?: WidgetNodeData['onToggleDataLock'];
  handleResetNodeLocal: WidgetNodeData['onResetLocal'];
  handleEditTitle: WidgetNodeData['onEditTitle'];
  handleEditBody: WidgetNodeData['onEditBody'];
  handleResizeNode: WidgetNodeData['onResizeNode'];
  handleOpenInspector: WidgetNodeData['onOpenInspector'];
  handleDuplicateNode: WidgetNodeData['onDuplicateNode'];
  handleDeleteNode: WidgetNodeData['onDeleteNode'];
  handleRemoveDanglingPlug: DanglingPlugNodeData['onRemovePlug'];
  handleOpenWidgetHistory: WidgetNodeData['onOpenWidgetHistory'];
  handleUpdateAnnotation: AnnotationNodeData['onUpdateAnnotation'];
  handleDeleteAnnotation: AnnotationNodeData['onDeleteAnnotation'];
}

export function useCanvasRfNodesSync(opts: UseCanvasRfNodesSyncOptions) {
  const {
    SELF_CID,
    lod,
    viewportBucketKey,
    renderVersion,
    threeRingBounds,
    chunkManagerRef,
    draggingNodeIdsRef,
    edgesRef,
    rfNodesRef,
    effectiveNodesRef,
    effectiveNodes,
    effectiveAnnotations,
    effectiveAnnotationsRef,
    pendingSelectNodeIdsRef,
    annotationEditMode,
    widgetHistoryNodeId,
    widgetHistory,
    widgetHistoryLoading,
    busyButtonKey,
    setRfNodes,
    setBase,
    setChunkSyncTick,
    pushHistory,
    commitInteractiveNodePatches,
    handleRunButton,
    nodeActions,
    handleToggleLock,
    handleToggleDataLock,
    handleResetNodeLocal,
    handleEditTitle,
    handleEditBody,
    handleResizeNode,
    handleOpenInspector,
    handleDuplicateNode,
    handleDeleteNode,
    handleRemoveDanglingPlug,
    handleOpenWidgetHistory,
    handleUpdateAnnotation,
    handleDeleteAnnotation,
  } = opts;

  useEffect(() => {
    if (lod === 'macro' || !chunkManagerRef.current) {
      draggingNodeIdsRef.current.clear();
      setRfNodes((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const staleDraggingIds = pruneStaleDraggingNodeIds(
      draggingNodeIdsRef.current,
      effectiveNodes,
      effectiveAnnotations
    );
    const staleDraggingIdSet = new Set(staleDraggingIds);
    const staleGroupSiblingIds = collectStaleGroupSiblingIds(
      staleDraggingIds,
      rfNodesRef.current,
      effectiveNodes,
      draggingNodeIdsRef.current
    );
    for (const sibId of staleGroupSiblingIds) {
      draggingNodeIdsRef.current.delete(sibId);
      staleDraggingIdSet.add(sibId);
    }
    const droppedDraggingState = staleDraggingIdSet.size > 0;

    const visibleChunks = chunkManagerRef.current.queryVisibleChunks(threeRingBounds.domPreloadBounds);
    const visibleIds = new Set<string>();
    const visibleAnnIds = new Set<string>();
    for (const c of visibleChunks) {
      for (const id of c.nodeIds) visibleIds.add(id);
      if (annotationEditMode) {
        for (const aid of c.annotationIds) visibleAnnIds.add(aid);
      }
    }
    for (const id of draggingNodeIdsRef.current) {
      if (id.startsWith('ann-node:')) {
        visibleAnnIds.add(id.slice('ann-node:'.length));
      } else {
        visibleIds.add(id);
      }
    }

    const subcanvasProj = projectCollapsedSubcanvases(effectiveNodes, edgesRef.current, effectiveAnnotations);
    for (const cid of subcanvasProj.collapsedZoneIds) {
      visibleAnnIds.add(cid);
    }

    // 保底挂载与当前可见节点相连的跨分区对端节点，防止长距离/跨 Chunk 连线因单端裁剪而消失
    const initialVisible = new Set(visibleIds);
    for (const edge of Object.values(edgesRef.current)) {
      const srcIn = initialVisible.has(edge.source);
      const tgtIn = initialVisible.has(edge.target);
      if (srcIn && !tgtIn && effectiveNodes[edge.target] && !subcanvasProj.hiddenNodeIds.has(edge.target)) {
        visibleIds.add(edge.target);
      } else if (tgtIn && !srcIn && effectiveNodes[edge.source] && !subcanvasProj.hiddenNodeIds.has(edge.source)) {
        visibleIds.add(edge.source);
      }
    }

    // 在 setRfNodes updater 外读取并消费待选中集合：StrictMode 开发态会双调 updater，不能在 updater 内改 ref
    const rawPendingSelect = pendingSelectNodeIdsRef.current;
    const pendingSelect =
      rawPendingSelect && Array.from(rawPendingSelect).some((id) => visibleIds.has(id))
        ? rawPendingSelect
        : null;
    if (pendingSelect) pendingSelectNodeIdsRef.current = null;

    // 统计每个节点上真正落在有效端口上的连线，节点壳据此默认只显示已连接的输入/输出端口
    const connectedPortsByNode = new Map<string, { input: Set<string>; output: Set<string> }>();
    for (const edge of Object.values(edgesRef.current)) {
      if (!isEdgeRenderable(edge, effectiveNodes)) continue;
      if (edge.sourceHandle) {
        const slot = connectedPortsByNode.get(edge.source) ?? { input: new Set<string>(), output: new Set<string>() };
        slot.output.add(edge.sourceHandle);
        connectedPortsByNode.set(edge.source, slot);
      }
      if (edge.targetHandle) {
        const slot = connectedPortsByNode.get(edge.target) ?? { input: new Set<string>(), output: new Set<string>() };
        slot.input.add(edge.targetHandle);
        connectedPortsByNode.set(edge.target, slot);
      }
    }

    setRfNodes((prev) => {
      const prevMap = new Map<string, Node>();
      for (const n of prev) prevMap.set(n.id, n);
      const next: Node[] = [];

      if (annotationEditMode || subcanvasProj.collapsedZoneIds.size > 0) {
        for (const aid of visibleAnnIds) {
          const ann = effectiveAnnotations[aid];
          if (!ann) continue;
          if (!annotationEditMode && !ann.collapsed) continue;
          const rfId = `ann-node:${ann.id}`;
          const existing = prevMap.get(rfId);
          const isDragging = existing?.dragging || draggingNodeIdsRef.current.has(rfId);
          const zStat = subcanvasProj.zoneStats[ann.id];
          next.push({
            ...(existing ?? {}),
            id: rfId,
            type: 'annotation',
            position: isDragging && existing ? existing.position : { x: ann.x, y: ann.y },
            zIndex: ann.collapsed ? 8 : 0,
            data: {
              annotation: ann,
              childCount: zStat?.childCount ?? 0,
              staleChildCount: zStat?.staleCount ?? 0,
              onUpdateAnnotation: handleUpdateAnnotation,
              onDeleteAnnotation: handleDeleteAnnotation,
            } satisfies AnnotationNodeData,
          });
        }
      }

      for (const id of visibleIds) {
        if (subcanvasProj.hiddenNodeIds.has(id)) continue;
        const entity = effectiveNodes[id];
        if (!entity) continue;
        const existing = prevMap.get(entity.id);
        if (entity.danglingPlug) {
          const isDragging = existing?.dragging || draggingNodeIdsRef.current.has(entity.id);
          const linkedEdge = Object.values(edgesRef.current).find(
            (e) => e.source === entity.id || e.target === entity.id
          );
          next.push({
            ...(existing ?? {}),
            id: entity.id,
            type: 'plug',
            position: isDragging && existing ? existing.position : { x: entity.x, y: entity.y },
            width: 32,
            height: 32,
            zIndex: 25,
            data: {
              plugId: entity.id,
              edgeId: linkedEdge?.id || '',
              end: linkedEdge?.danglingEnd || 'target',
              color: linkedEdge?.color || '#F59E0B',
              onRemovePlug: handleRemoveDanglingPlug,
            } satisfies DanglingPlugNodeData,
          });
          continue;
        }
        const isDragging = existing?.dragging || draggingNodeIdsRef.current.has(entity.id);
        const zoneAccess = evaluateZoneAccess(entity, effectiveAnnotations, { actor: SELF_CID });
        next.push({
          ...(existing ?? {}),
          id: entity.id,
          type: 'widget',
          draggable: !entity.locked && zoneAccess.canWrite,
          position: isDragging && existing ? existing.position : { x: entity.x, y: entity.y },
          zIndex: widgetHistoryNodeId === entity.id ? 60 : 10,
          data: {
            entity,
            zoneAccess,
            onRunButton: handleRunButton,
            nodeActions,
            onToggleLock: handleToggleLock,
            onToggleDataLock: handleToggleDataLock,
            onResetLocal: handleResetNodeLocal,
            onEditTitle: handleEditTitle,
            onEditBody: handleEditBody,
            onResizeNode: handleResizeNode,
            onOpenInspector: handleOpenInspector,
            onDuplicateNode: handleDuplicateNode,
            onDeleteNode: handleDeleteNode,
            onOpenWidgetHistory: handleOpenWidgetHistory,
            widgetHistoryOpen: widgetHistoryNodeId === entity.id,
            widgetHistoryEntries: widgetHistoryNodeId === entity.id ? widgetHistory : [],
            widgetHistoryLoading: widgetHistoryNodeId === entity.id ? widgetHistoryLoading : false,
            busyButtonKey,
            mediaActive: isBoxIntersecting(
              { minX: entity.x, minY: entity.y, maxX: entity.x + entity.width, maxY: entity.y + entity.height },
              threeRingBounds.mediaActiveBounds
            ),
            connectedInputPortIds: Array.from(connectedPortsByNode.get(entity.id)?.input ?? []),
            connectedOutputPortIds: Array.from(connectedPortsByNode.get(entity.id)?.output ?? []),
          } satisfies WidgetNodeData,
        });
      }

      let projected = pendingSelect ? applyPendingNodeSelection(next, pendingSelect) : next;
      if (droppedDraggingState) {
        // 仅清理被远端删除的陈旧拖拽节点，保留仍在拖动中的其他存活节点状态。
        projected = projected.map((n) => (staleDraggingIdSet.has(n.id) && n.dragging ? { ...n, dragging: false } : n));
      }
      return markDraggingNodeClasses(projected, draggingNodeIdsRef.current);
    });
    if (droppedDraggingState) setChunkSyncTick((t) => t + 1);
  }, [
    lod,
    viewportBucketKey,
    effectiveNodes,
    effectiveAnnotations,
    effectiveAnnotationsRef,
    pendingSelectNodeIdsRef,
    setChunkSyncTick,
    annotationEditMode,
    handleRunButton,
    nodeActions,
    handleToggleLock,
    handleToggleDataLock,
    handleResetNodeLocal,
    handleEditTitle,
    handleEditBody,
    handleResizeNode,
    handleDuplicateNode,
    handleDeleteNode,
    handleRemoveDanglingPlug,
    handleOpenInspector,
    handleOpenWidgetHistory,
    widgetHistoryNodeId,
    widgetHistory,
    widgetHistoryLoading,
    handleUpdateAnnotation,
    handleDeleteAnnotation,
    busyButtonKey,
    renderVersion,
    chunkManagerRef,
    draggingNodeIdsRef,
    edgesRef,
    setRfNodes,
    threeRingBounds,
  ]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const widgetFinals: Array<{ id: string; x: number; y: number }> = [];
      const annFinals: Array<{ id: string; x: number; y: number }> = [];
      const widgetRemovals: string[] = [];
      const annRemovals: string[] = [];
      const safeChanges: NodeChange[] = [];
      const curNodes = rfNodesRef.current;
      const handledSiblingEndIds = new Set<string>();

      for (const ch of changes) {
        if (ch.type === 'remove') {
          draggingNodeIdsRef.current.delete(ch.id);
          if (ch.id.startsWith('ann-node:')) {
            annRemovals.push(ch.id.slice('ann-node:'.length));
            safeChanges.push(ch);
          } else if (!effectiveNodesRef.current[ch.id]?.locked) {
            widgetRemovals.push(ch.id);
            safeChanges.push(ch);
          }
          continue;
        }
        safeChanges.push(ch);
        if (ch.type === 'position') {
          const explicitPosIds = new Set(
            changes.filter((c) => c.type === 'position').map((c) => c.id)
          );
          if (ch.dragging === true) {
            draggingNodeIdsRef.current.add(ch.id);
            if (!ch.id.startsWith('ann-node:') && ch.position) {
              const prevNode = curNodes.find((n) => n.id === ch.id);
              if (prevNode) {
                const dx = ch.position.x - prevNode.position.x;
                const dy = ch.position.y - prevNode.position.y;
                if (dx !== 0 || dy !== 0) {
                  const siblings = getGroupSiblingIds(effectiveNodesRef.current, ch.id);
                  for (const sibId of siblings) {
                    if (explicitPosIds.has(sibId)) continue;
                    const sibNode = curNodes.find((n) => n.id === sibId);
                    if (!sibNode) continue;
                    draggingNodeIdsRef.current.add(sibId);
                    safeChanges.push({
                      id: sibId,
                      type: 'position',
                      position: { x: sibNode.position.x + dx, y: sibNode.position.y + dy },
                      dragging: true,
                    });
                  }
                }
              }
            }
          } else if (ch.dragging === false) {
            draggingNodeIdsRef.current.delete(ch.id);
            const node = curNodes.find((n) => n.id === ch.id);
            const pos = ch.position ?? node?.position;
            if (ch.id.startsWith('ann-node:')) {
              if (pos) {
                const annFinal = buildAnnotationDragFinal(
                  effectiveAnnotationsRef.current,
                  ch.id.slice('ann-node:'.length),
                  Math.round(pos.x),
                  Math.round(pos.y)
                );
                if (annFinal) annFinals.push(annFinal);
              }
            } else {
              const siblings = getGroupSiblingIds(effectiveNodesRef.current, ch.id);
              safeChanges.push(
                ...buildGroupSiblingDragEndChanges({
                  siblings,
                  explicitPosIds,
                  curNodes,
                  draggingNodeIds: draggingNodeIdsRef.current,
                  handledSiblingIds: handledSiblingEndIds,
                })
              );
              if (pos) {
                const nx = Math.round(pos.x);
                const ny = Math.round(pos.y);
                if (shouldCommitDragFinal(effectiveNodesRef.current[ch.id], nx, ny)) {
                  widgetFinals.push({ id: ch.id, x: nx, y: ny });
                }
                for (const sibId of siblings) {
                  if (explicitPosIds.has(sibId)) continue;
                  const sibNode = curNodes.find((n) => n.id === sibId);
                  if (sibNode) {
                    const sx = Math.round(sibNode.position.x);
                    const sy = Math.round(sibNode.position.y);
                    if (shouldCommitDragFinal(effectiveNodesRef.current[sibId], sx, sy)) {
                      widgetFinals.push({ id: sibId, x: sx, y: sy });
                    }
                  }
                }
              }
            }
          }
        }
      }

      const draggingIdsSnapshot = new Set(draggingNodeIdsRef.current);
      setRfNodes((prev) => markDraggingNodeClasses(applyNodeChanges(safeChanges, prev), draggingIdsSnapshot));

      for (const wid of widgetRemovals) handleDeleteNode(wid);
      for (const aid of annRemovals) handleDeleteAnnotation(aid);

      if (widgetFinals.length > 0 || annFinals.length > 0) pushHistory();

      if (widgetFinals.length > 0) {
        const dragPatches: Record<string, LocalNodePatch> = {};
        for (const u of widgetFinals) dragPatches[u.id] = { x: u.x, y: u.y };
        commitInteractiveNodePatches(dragPatches);
        setChunkSyncTick((t) => t + 1);
      }

      if (annFinals.length > 0) {
        setBase((b) => {
          const nextAnns = { ...b.annotations };
          for (const u of annFinals) {
            const cur = nextAnns[u.id];
            if (cur) nextAnns[u.id] = { ...cur, x: u.x, y: u.y, rev: cur.rev + 1, cid: SELF_CID };
          }
          return { ...b, version: b.version + 1, annotations: nextAnns };
        });
        setChunkSyncTick((t) => t + 1);
      }
    },
    [
      SELF_CID,
      commitInteractiveNodePatches,
      draggingNodeIdsRef,
      effectiveNodesRef,
      effectiveAnnotationsRef,
      handleDeleteAnnotation,
      handleDeleteNode,
      pushHistory,
      rfNodesRef,
      setBase,
      setChunkSyncTick,
      setRfNodes,
    ]
  );

  const cancelDraggingNodeState = useCallback(() => {
    draggingNodeIdsRef.current.clear();
    setRfNodes((prev) => {
      const cleaned = clearDraggingNodeState(prev);
      return cleaned.length === prev.length && cleaned.every((n, i) => n === prev[i]) ? prev : cleaned;
    });
  }, [draggingNodeIdsRef, setRfNodes]);

  return { onNodesChange, cancelDraggingNodeState };
}
