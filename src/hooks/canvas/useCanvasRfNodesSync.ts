/**
 * @file src/hooks/useCanvasRfNodesSync.ts
 * @description 从 App.tsx 抽离的 React Flow 可见节点投影与防闪烁拖拽提交 Hook。
 */

import { useCallback, useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { applyNodeChanges, type Node, type NodeChange } from '@xyflow/react';
import type { AnnotationNodeData } from '../../canvas/AnnotationNode';
import type { DanglingPlugNodeData } from '../../canvas/DanglingPlugNode';
import type { WidgetNodeData } from '../../canvas/WidgetNode';
import type { ChunkManager } from '../../core/graph/chunkManager';
import { isBoxIntersecting, type ThreeRingBounds } from '../../core/graph/viewportCulling';
import { evaluateZoneAccess } from '../../core/graph/zonePermissions';
import type {
  CanvasAnnotation,
  BaseBlueprint,
  BlueprintEdge,
  EffectiveBlueprintNode,
  LocalNodePatch,
  LODLevel,
  RoomHistoryEntryItem,
} from '../../core/types';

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
  handleRunScriptClick: WidgetNodeData['onRunScriptClick'];
  handleScriptInputChange: WidgetNodeData['onScriptInputChange'];
  handleSliderChange: WidgetNodeData['onSliderChange'];
  handleSliderCommit: WidgetNodeData['onSliderCommit'];
  handlePad2DChange: WidgetNodeData['onPad2DChange'];
  handlePad2DCommit: WidgetNodeData['onPad2DCommit'];
  handleImageButtonTrigger: WidgetNodeData['onImageButtonTrigger'];
  handleBatchUpdateRuntimeVars: WidgetNodeData['onBatchUpdateVars'];
  handleScriptInputSubmit: WidgetNodeData['onScriptInputSubmit'];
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
    handleRunScriptClick,
    handleScriptInputChange,
    handleSliderChange,
    handleSliderCommit,
    handlePad2DChange,
    handlePad2DCommit,
    handleImageButtonTrigger,
    handleBatchUpdateRuntimeVars,
    handleScriptInputSubmit,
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
      setRfNodes((prev) => (prev.length === 0 ? prev : []));
      return;
    }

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

    setRfNodes((prev) => {
      const prevMap = new Map<string, Node>();
      for (const n of prev) prevMap.set(n.id, n);
      const next: Node[] = [];

      if (annotationEditMode) {
        for (const aid of visibleAnnIds) {
          const ann = effectiveAnnotations[aid];
          if (!ann) continue;
          const rfId = `ann-node:${ann.id}`;
          const existing = prevMap.get(rfId);
          const isDragging = existing?.dragging || draggingNodeIdsRef.current.has(rfId);
          next.push({
            ...(existing ?? {}),
            id: rfId,
            type: 'annotation',
            position: isDragging && existing ? existing.position : { x: ann.x, y: ann.y },
            zIndex: 0,
            data: {
              annotation: ann,
              onUpdateAnnotation: handleUpdateAnnotation,
              onDeleteAnnotation: handleDeleteAnnotation,
            } satisfies AnnotationNodeData,
          });
        }
      }

      for (const id of visibleIds) {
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
            onRunScriptClick: handleRunScriptClick,
            onScriptInputChange: handleScriptInputChange,
            onSliderChange: handleSliderChange,
            onSliderCommit: handleSliderCommit,
            onPad2DChange: handlePad2DChange,
            onPad2DCommit: handlePad2DCommit,
            onImageButtonTrigger: handleImageButtonTrigger,
            onBatchUpdateVars: handleBatchUpdateRuntimeVars,
            onScriptInputSubmit: handleScriptInputSubmit,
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
          } satisfies WidgetNodeData,
        });
      }

      return next;
    });
  }, [
    lod,
    viewportBucketKey,
    effectiveNodes,
    effectiveAnnotations,
    annotationEditMode,
    handleRunButton,
    handleRunScriptClick,
    handleScriptInputChange,
    handleSliderChange,
    handleSliderCommit,
    handlePad2DChange,
    handlePad2DCommit,
    handleImageButtonTrigger,
    handleBatchUpdateRuntimeVars,
    handleScriptInputSubmit,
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

      for (const ch of changes) {
        if (ch.type === 'remove') {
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
          if (ch.dragging === true) {
            draggingNodeIdsRef.current.add(ch.id);
          } else if (ch.dragging === false) {
            draggingNodeIdsRef.current.delete(ch.id);
            const node = curNodes.find((n) => n.id === ch.id);
            const pos = ch.position ?? node?.position;
            if (pos) {
              const x = Math.round(pos.x);
              const y = Math.round(pos.y);
              if (ch.id.startsWith('ann-node:')) {
                annFinals.push({ id: ch.id.slice('ann-node:'.length), x, y });
              } else {
                widgetFinals.push({ id: ch.id, x, y });
              }
            }
          }
        }
      }

      setRfNodes((prev) => applyNodeChanges(safeChanges, prev));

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
      handleDeleteAnnotation,
      handleDeleteNode,
      pushHistory,
      rfNodesRef,
      setBase,
      setChunkSyncTick,
      setRfNodes,
    ]
  );

  return { onNodesChange };
}
