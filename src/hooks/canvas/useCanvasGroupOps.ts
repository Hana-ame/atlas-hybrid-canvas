/**
 * @file src/hooks/canvas/useCanvasGroupOps.ts
 * @description 框选模式（右键长按退出）、多选批量操作（复制/删除/快捷键删除）与组合大模板管理（v155 从 App.tsx 拆离）。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { Node, ReactFlowInstance } from '@xyflow/react';
import {
  buildGroupTemplateFromSelection,
  instantiateGroupTemplate,
  loadGroupTemplates,
  saveGroupTemplates,
  type GroupTemplate,
} from '../../core/templates/groupTemplates';
import { groupCardsInMap, ungroupCardsInMap } from '../../core/graph/cardGroupOps';
import type { BaseBlueprint, EffectiveBlueprintNode } from '../../core/types';
import { canvasStore, canvasStoreActions, useCanvasStore } from '../../store/canvasStore';

export interface UseCanvasGroupOpsParams {
  selfCid: string;
  rf: ReactFlowInstance;
  rfNodes: Node[];
  rfNodesRef: MutableRefObject<Node[]>;
  baseRef: MutableRefObject<BaseBlueprint>;
  effectiveNodesRef: MutableRefObject<Record<string, EffectiveBlueprintNode>>;
  selectedEdgeIds: Set<string>;
  setSelectedEdgeIds: Dispatch<SetStateAction<Set<string>>>;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setRfNodes: Dispatch<SetStateAction<Node[]>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  pushHistory: () => void;
  pendingSelectNodeIdsRef: MutableRefObject<Set<string> | null>;
  onCancelNodeDrag?: () => void;
}

export function useCanvasGroupOps(p: UseCanvasGroupOpsParams) {
  const {
    selfCid,
    rf,
    rfNodes,
    rfNodesRef,
    baseRef,
    effectiveNodesRef,
    selectedEdgeIds,
    setSelectedEdgeIds,
    setBase,
    setRfNodes,
    setChunkSyncTick,
    pushHistory,
    pendingSelectNodeIdsRef,
    onCancelNodeDrag,
  } = p;

  const multiSelectMode = useCanvasStore((s) => s.multiSelectMode);
  const [groupTemplates, setGroupTemplates] = useState<GroupTemplate[]>(() => loadGroupTemplates());
  const suppressNextContextMenuRef = useRef(false);
  const rightPanMovedRef = useRef(false);

  useEffect(() => {
    if (!multiSelectMode || typeof window === 'undefined') return;
    let holdTimer: number | null = null;
    let downX = 0;
    let downY = 0;
    let tracking = false;

    const clearHold = () => {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 2) return;
      tracking = true;
      rightPanMovedRef.current = false;
      downX = ev.clientX;
      downY = ev.clientY;
      clearHold();
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        if (!rightPanMovedRef.current) {
          suppressNextContextMenuRef.current = true;
          canvasStoreActions.setMultiSelectMode(false);
          canvasStoreActions.setStatusLog('已退出框选模式');
        }
      }, 380);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!tracking) return;
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 6) {
        rightPanMovedRef.current = true;
        clearHold();
      }
    };

    const onPointerEnd = () => {
      tracking = false;
      clearHold();
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerEnd, true);
    window.addEventListener('pointercancel', onPointerEnd, true);
    return () => {
      clearHold();
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerEnd, true);
      window.removeEventListener('pointercancel', onPointerEnd, true);
    };
  }, [multiSelectMode]);

  const selectedWidgetIds = useMemo(
    () => rfNodes.filter((n) => n.selected && n.type === 'widget').map((n) => n.id),
    [rfNodes]
  );

  const handleSaveGroupTemplate = useCallback(() => {
    if (selectedWidgetIds.length === 0) return;
    const defaultName = `组合模板 (${selectedWidgetIds.length} 组件)`;
    const input = typeof window !== 'undefined' ? window.prompt('请输入大模板名称：', defaultName) : defaultName;
    if (input === null) return;
    const tpl = buildGroupTemplateFromSelection(input, selectedWidgetIds, effectiveNodesRef.current, baseRef.current.edges);
    if (!tpl) {
      canvasStoreActions.setStatusLog('未能创建大模板：所选节点无效');
      return;
    }
    const nextTemplates = [tpl, ...groupTemplates];
    setGroupTemplates(nextTemplates);
    saveGroupTemplates(nextTemplates);
    canvasStoreActions.setTemplateDrawerOpen(true);
    canvasStoreActions.setStatusLog(`已保存大模板「${tpl.name}」（${tpl.nodes.length} 组件 / ${tpl.edges.length} 连线）`);
  }, [baseRef, effectiveNodesRef, groupTemplates, selectedWidgetIds]);

  const handleInstantiateGroupTemplate = useCallback(
    (tpl: GroupTemplate) => {
      const center = rf.screenToFlowPosition({
        x: typeof window !== 'undefined' ? window.innerWidth * 0.5 : 640,
        y: typeof window !== 'undefined' ? window.innerHeight * 0.5 : 360,
      });
      const created = instantiateGroupTemplate(
        tpl,
        center.x - tpl.width * 0.5,
        center.y - tpl.height * 0.5,
        selfCid
      );
      if (created.nodes.length === 0) return;
      pushHistory();
      setBase((prev) => {
        const nextNodes = { ...prev.nodes };
        const nextEdges = { ...prev.edges };
        for (const n of created.nodes) nextNodes[n.id] = n;
        for (const e of created.edges) nextEdges[e.id] = e;
        return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
      });
      setChunkSyncTick((t) => t + 1);
      canvasStoreActions.setStatusLog(`已插入大模板「${tpl.name}」（${created.nodes.length} 组件 / ${created.edges.length} 连线）`);
    },
    [pushHistory, rf, selfCid, setBase, setChunkSyncTick]
  );

  const handleDeleteGroupTemplate = useCallback((id: string) => {
    const nextTemplates = groupTemplates.filter((g) => g.id !== id);
    setGroupTemplates(nextTemplates);
    saveGroupTemplates(nextTemplates);
    canvasStoreActions.setStatusLog('已删除组合大模板');
  }, [groupTemplates]);

  const handleDuplicateSelectedGroup = useCallback(() => {
    if (selectedWidgetIds.length === 0) return;
    const tpl = buildGroupTemplateFromSelection('__dup__', selectedWidgetIds, effectiveNodesRef.current, baseRef.current.edges);
    if (!tpl) return;
    let minX = Infinity;
    let minY = Infinity;
    for (const id of selectedWidgetIds) {
      const node = effectiveNodesRef.current[id];
      if (!node || node.danglingPlug) continue;
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
    const created = instantiateGroupTemplate(tpl, minX + 80, minY + 80, selfCid);
    const createdIdSet = new Set(created.nodes.map((n) => n.id));
    pushHistory();
    setBase((prev) => {
      const nextNodes = { ...prev.nodes };
      const nextEdges = { ...prev.edges };
      for (const n of created.nodes) nextNodes[n.id] = n;
      for (const e of created.edges) nextEdges[e.id] = e;
      return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
    });
    pendingSelectNodeIdsRef.current = createdIdSet;
    setRfNodes((prev) =>
      prev.some((n) => n.selected) ? prev.map((n) => (n.selected ? { ...n, selected: false } : n)) : prev
    );
    setChunkSyncTick((t) => t + 1);
    canvasStoreActions.setStatusLog(`已整体复制 ${created.nodes.length} 个组件与 ${created.edges.length} 条内部连线`);
  }, [baseRef, effectiveNodesRef, pendingSelectNodeIdsRef, pushHistory, selectedWidgetIds, selfCid, setBase, setChunkSyncTick, setRfNodes]);

  const handleDeleteSelectedGroup = useCallback(() => {
    if (selectedWidgetIds.length === 0) return;
    const targetSet = new Set(selectedWidgetIds.filter((id) => !effectiveNodesRef.current[id]?.locked));
    if (targetSet.size === 0) {
      canvasStoreActions.setStatusLog('所选组件均已锁定，请先解锁后再删除');
      return;
    }
    onCancelNodeDrag?.();
    pushHistory();
    setBase((prev) => {
      const nextNodes = { ...prev.nodes };
      const nextEdges = { ...prev.edges };
      for (const id of targetSet) delete nextNodes[id];
      for (const [eid, e] of Object.entries(nextEdges)) {
        if (targetSet.has(e.source) || targetSet.has(e.target)) delete nextEdges[eid];
      }
      return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
    });
    const curInspecting = canvasStore.getState().selectedNodeId;
    if (curInspecting && targetSet.has(curInspecting)) canvasStoreActions.setInspectingNodeId(null);
    setChunkSyncTick((t) => t + 1);
    canvasStoreActions.setStatusLog(`已整体删除 ${targetSet.size} 个组件及关联连线`);
  }, [effectiveNodesRef, onCancelNodeDrag, pushHistory, selectedWidgetIds, setBase, setChunkSyncTick]);

  const deleteSelected = useCallback(() => {
    const selectedNodes = rfNodesRef.current.filter((n) => n.selected);
    const widgetIds = selectedNodes
      .filter((n) => n.type === 'widget' && !effectiveNodesRef.current[n.id]?.locked)
      .map((n) => n.id);
    const lockedWidgetCount = selectedNodes.filter(
      (n) => n.type === 'widget' && effectiveNodesRef.current[n.id]?.locked
    ).length;
    const annIds = selectedNodes
      .filter((n) => n.id.startsWith('ann-node:'))
      .map((n) => n.id.slice('ann-node:'.length));
    const edgeIds = Array.from(selectedEdgeIds).filter((eid) => Boolean(baseRef.current.edges[eid]));

    if (widgetIds.length === 0 && annIds.length === 0 && edgeIds.length === 0) {
      if (lockedWidgetCount > 0) canvasStoreActions.setStatusLog('所选组件已锁定，请先解锁后再删除');
      return;
    }

    const wSet = new Set(widgetIds);
    const aSet = new Set(annIds);
    const eSet = new Set(edgeIds);
    onCancelNodeDrag?.();
    pushHistory();
    setBase((prev) => {
      const nextNodes = { ...prev.nodes };
      const nextAnns = { ...prev.annotations };
      const nextEdges = { ...prev.edges };
      for (const wid of wSet) delete nextNodes[wid];
      for (const aid of aSet) delete nextAnns[aid];
      for (const eid of eSet) delete nextEdges[eid];
      for (const [eid, e] of Object.entries(nextEdges)) {
        if (wSet.has(e.source) || wSet.has(e.target)) delete nextEdges[eid];
      }
      return {
        ...prev,
        version: prev.version + 1,
        nodes: nextNodes,
        annotations: nextAnns,
        edges: nextEdges,
      };
    });
    const st = canvasStore.getState();
    if (st.selectedNodeId && wSet.has(st.selectedNodeId)) canvasStoreActions.setInspectingNodeId(null);
    if (st.selectedEdgeId && eSet.has(st.selectedEdgeId)) canvasStoreActions.setInspectingEdgeId(null);
    if (eSet.size > 0) setSelectedEdgeIds(new Set());
    setChunkSyncTick((t) => t + 1);
    const parts: string[] = [];
    if (wSet.size > 0) parts.push(`${wSet.size} 个组件`);
    if (aSet.size > 0) parts.push(`${aSet.size} 个注释`);
    if (eSet.size > 0) parts.push(`${eSet.size} 条连线`);
    canvasStoreActions.setStatusLog(`已删除 ${parts.join('、')}`);
  }, [baseRef, effectiveNodesRef, onCancelNodeDrag, pushHistory, rfNodesRef, selectedEdgeIds, setBase, setChunkSyncTick, setSelectedEdgeIds]);



  const hasGroupedSelection = useMemo(
    () =>
      selectedWidgetIds.some((id) => {
        const gid = effectiveNodesRef.current[id]?.groupId;
        return typeof gid === 'string' && gid.trim().length > 0;
      }),
    [effectiveNodesRef, selectedWidgetIds]
  );

  const handleGroupSelectedCards = useCallback(() => {
    const res = groupCardsInMap(baseRef.current.nodes, selectedWidgetIds, selfCid);
    if (!res) return;
    pushHistory();
    setBase((prev) => ({
      ...prev,
      version: prev.version + 1,
      nodes: res.nextNodes,
    }));
    canvasStoreActions.setMultiSelectMode(false);
    setChunkSyncTick((t) => t + 1);
    canvasStoreActions.setStatusLog(`已将 ${res.count} 张卡片编为卡组（拖动任意成员即可整组移动）`);
  }, [baseRef, pushHistory, selectedWidgetIds, selfCid, setBase, setChunkSyncTick]);

  const handleUngroupSelectedCards = useCallback(() => {
    const res = ungroupCardsInMap(baseRef.current.nodes, selectedWidgetIds, selfCid);
    if (!res) return;
    pushHistory();
    setBase((prev) => ({
      ...prev,
      version: prev.version + 1,
      nodes: res.nextNodes,
    }));
    setChunkSyncTick((t) => t + 1);
    canvasStoreActions.setStatusLog(`已解除 ${res.count} 张卡片的卡组关联`);
  }, [baseRef, pushHistory, selectedWidgetIds, selfCid, setBase, setChunkSyncTick]);


  return {
    groupTemplates,
    selectedWidgetIds,
    suppressNextContextMenuRef,
    rightPanMovedRef,
    handleSaveGroupTemplate,
    handleInstantiateGroupTemplate,
    handleDeleteGroupTemplate,
    handleDuplicateSelectedGroup,
    hasGroupedSelection,
    handleGroupSelectedCards,
    handleUngroupSelectedCards,
    handleDeleteSelectedGroup,
    deleteSelected,
  };
}
