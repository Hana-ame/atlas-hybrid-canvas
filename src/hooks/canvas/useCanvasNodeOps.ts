import {
  parseDotPath,
  parseVarInputValue,
  setNestedVarPath,
  syncVarChangeToContents,
} from '../../core/editor/blockVarSync';
import { useCallback } from 'react';
import { getReactiveTargetNodeIds } from '../../core/graph/edgeGraph';
import { findNonOverlappingPosition, type RectBox } from '../../core/graph/placement';
import { pickLocalNodePatch } from '../../core/sync/layeredStore';
import { nodeToCustomTemplate, saveCustomTemplates } from '../../core/templates/customTemplatesStore';
import {
  type BlueprintEdge,
  type BlueprintNode,
  type CanvasAnnotation,
  type EffectiveBlueprintNode,
} from '../../core/types';
import type { CanvasNodeOpsCtx } from './canvasCtx';

export function useCanvasNodeOps(ctx: CanvasNodeOpsCtx) {
  const { SELF_CID, baseRef, commitInteractiveNodePatches, customTemplatesRef, edgesRef, effectiveNodesRef, executeUnifiedWidgetScript, onCancelNodeDrag, pushHistory, renderedScriptsRef, setBase, setChunkSyncTick, setCustomTemplates, setInspectingNodeId, setOverlay, setScriptLogsByNode, setStatusLog, setTemplateDrawerOpen, textEditHistoryTimerRef } = ctx;
  const handlePatchNode = useCallback((nodeId: string, patch: Partial<EffectiveBlueprintNode>, options?: { debounceHistory?: boolean }) => {
    const cleanPatch = pickLocalNodePatch(patch);
    if (Object.keys(cleanPatch).length === 0) return;
    if (options?.debounceHistory) {
      if (textEditHistoryTimerRef.current === null) {
        pushHistory();
      } else {
        window.clearTimeout(textEditHistoryTimerRef.current);
      }
      textEditHistoryTimerRef.current = window.setTimeout(() => {
        textEditHistoryTimerRef.current = null;
      }, 500);
    } else {
      pushHistory();
    }
    commitInteractiveNodePatches({ [nodeId]: cleanPatch });
    if (cleanPatch.defaultVars && typeof cleanPatch.defaultVars === 'object') {
      const patchedKeys = Object.keys(cleanPatch.defaultVars);
      if (patchedKeys.length > 0) {
        setOverlay((prev) => {
          const curRv = prev.runtimeVars[nodeId];
          if (!curRv) return prev;
          let changed = false;
          const nextRv = { ...curRv };
          for (const k of patchedKeys) {
            if (k in nextRv) {
              delete nextRv[k];
              changed = true;
            }
          }
          if (!changed) return prev;
          const nextRuntimeVars = { ...prev.runtimeVars };
          if (Object.keys(nextRv).length === 0) {
            delete nextRuntimeVars[nodeId];
          } else {
            nextRuntimeVars[nodeId] = nextRv;
          }
          return { ...prev, runtimeVars: nextRuntimeVars };
        });
      }
    }
    if (
      cleanPatch.x !== undefined ||
      cleanPatch.y !== undefined ||
      cleanPatch.width !== undefined ||
      cleanPatch.height !== undefined ||
      cleanPatch.title !== undefined ||
      cleanPatch.color !== undefined ||
      cleanPatch.category !== undefined ||
      cleanPatch.locked !== undefined
    ) {
      setChunkSyncTick((t) => t + 1);
    }
  }, [commitInteractiveNodePatches, pushHistory]);

  const handleEditTitle = useCallback(
    (nodeId: string, nextTitle: string) => {
      handlePatchNode(nodeId, { title: nextTitle }, { debounceHistory: true });
      const downstreamIds = getReactiveTargetNodeIds(edgesRef.current, nodeId).filter((dstId) =>
        Boolean(effectiveNodesRef.current[dstId]?.script)
      );
      if (downstreamIds.length > 0) {
        void Promise.all(
          downstreamIds.map((dstId) =>
            executeUnifiedWidgetScript(dstId, { kind: 'render' }, undefined, 1, {
              [nodeId]: { title: nextTitle, label: nextTitle },
            })
          )
        );
      }
    },
    [executeUnifiedWidgetScript, handlePatchNode]
  );

  const handleEditBody = useCallback(
    (nodeId: string, nextBody: string) => {
      handlePatchNode(nodeId, { body: nextBody }, { debounceHistory: true });
      const downstreamIds = getReactiveTargetNodeIds(edgesRef.current, nodeId);
      for (const dstId of downstreamIds) {
        if (effectiveNodesRef.current[dstId]?.script) {
          void executeUnifiedWidgetScript(dstId, { kind: 'render' }, undefined, 1, {
            [nodeId]: { body: nextBody },
          });
        }
      }
    },
    [executeUnifiedWidgetScript, handlePatchNode]
  );

  const handleRemoveDanglingPlug = useCallback((plugId: string, edgeId: string) => {
    pushHistory();
    const nextEdges = { ...edgesRef.current };
    if (edgeId) delete nextEdges[edgeId];
    for (const [eid, e] of Object.entries(nextEdges)) {
      if (e.source === plugId || e.target === plugId) delete nextEdges[eid];
    }
    edgesRef.current = nextEdges;
    setBase((prev) => {
      const nextNodes = { ...prev.nodes };
      delete nextNodes[plugId];
      const updatedEdges = { ...prev.edges };
      if (edgeId) delete updatedEdges[edgeId];
      for (const [eid, e] of Object.entries(updatedEdges)) {
        if (e.source === plugId || e.target === plugId) delete updatedEdges[eid];
      }
      return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: updatedEdges };
    });
    setChunkSyncTick((t) => t + 1);
    setStatusLog('已移除悬空连线插头');
  }, [pushHistory]);

  const handleOpenInspector = useCallback((nid: string) => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setTemplateDrawerOpen(false);
    }
    setInspectingNodeId(nid);
  }, []);

  const handleResizeNode = useCallback(
    (nodeId: string, width: number, height: number, x?: number, y?: number) => {
      handlePatchNode(nodeId, {
        width,
        height,
        ...(x !== undefined && Number.isFinite(x) ? { x } : {}),
        ...(y !== undefined && Number.isFinite(y) ? { y } : {}),
      });
      setChunkSyncTick((t) => t + 1);
    },
    [handlePatchNode]
  );

  const handleUpdateDefaultVar = useCallback((nodeId: string, key: string, rawVal: string) => {
    pushHistory();
    const parsed = parseVarInputValue(rawVal);
    const segs = parseDotPath(key);
    const rootKey = segs[0] ?? key;

    const prevEntity = effectiveNodesRef.current[nodeId];
    const prevVars = prevEntity ? { ...prevEntity.effectiveVars } : {};
    const nextEffectiveVars = segs.length > 0 ? setNestedVarPath(prevVars, segs, parsed) : { ...prevVars, [key]: parsed };

    setBase((prev) => {
      const cur = prev.nodes[nodeId];
      if (!cur) return prev;
      const baseVars = cur.defaultVars || {};
      const updatedVars = segs.length > 0 ? setNestedVarPath(baseVars, segs, parsed) : { ...baseVars, [key]: parsed };
      const curContents = Array.isArray(updatedVars.contents) ? updatedVars.contents : null;
      const syncedVars = curContents
        ? { ...updatedVars, contents: syncVarChangeToContents(curContents, updatedVars, rootKey) }
        : updatedVars;
      return {
        ...prev,
        version: prev.version + 1,
        nodes: {
          ...prev.nodes,
          [nodeId]: {
            ...cur,
            defaultVars: syncedVars,
            rev: cur.rev + 1,
            cid: SELF_CID,
          },
        },
      };
    });
    setOverlay((prev) => {
      const curRv = prev.runtimeVars[nodeId];
      if (!curRv) return prev;
      const updatedRv = segs.length > 0 ? setNestedVarPath(curRv, segs, parsed) : { ...curRv, [key]: parsed };
      return {
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: updatedRv,
        },
      };
    });
    if (prevEntity?.script) {
      void executeUnifiedWidgetScript(
        nodeId,
        { kind: 'varsChanged', prevVars, changedKeys: [key] },
        nextEffectiveVars
      );
    }
  }, [executeUnifiedWidgetScript, pushHistory]);

  const handleDeleteDefaultVar = useCallback((nodeId: string, key: string) => {
    pushHistory();
    const prevEntity = effectiveNodesRef.current[nodeId];
    const prevVars = prevEntity ? { ...prevEntity.effectiveVars } : {};
    const nextEffectiveVars = { ...prevVars };
    delete nextEffectiveVars[key];

    setBase((prev) => {
      const cur = prev.nodes[nodeId];
      if (!cur) return prev;
      const nextVars = { ...cur.defaultVars };
      delete nextVars[key];
      return {
        ...prev,
        version: prev.version + 1,
        nodes: {
          ...prev.nodes,
          [nodeId]: { ...cur, defaultVars: nextVars, rev: cur.rev + 1, cid: SELF_CID },
        },
      };
    });
    setOverlay((prev) => {
      const curRv = prev.runtimeVars[nodeId];
      if (!curRv || !(key in curRv)) return prev;
      const nextRv = { ...curRv };
      delete nextRv[key];
      return {
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: nextRv,
        },
      };
    });
    if (prevEntity?.script) {
      void executeUnifiedWidgetScript(
        nodeId,
        { kind: 'varsChanged', prevVars, changedKeys: [key] },
        nextEffectiveVars
      );
    }
  }, [executeUnifiedWidgetScript, pushHistory]);

  const handleDuplicateNode = useCallback((nodeId: string) => {
    const src = effectiveNodesRef.current[nodeId];
    if (!src) return;
    pushHistory();
    const newId = `node-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    const existingBoxes: RectBox[] = Object.values(effectiveNodesRef.current).map((n) => ({
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
    }));
    const placed = findNonOverlappingPosition(
      { x: Math.round(src.x + src.width + 20), y: Math.round(src.y), width: src.width, height: src.height },
      existingBoxes,
      { gap: 20 }
    );
    const copy: BlueprintNode = {
      id: newId,
      x: placed.x,
      y: placed.y,
      width: src.width,
      height: src.height,
      title: `${src.title} (副本)`,
      body: src.body,
      category: src.category,
      color: src.color,
      script: src.script,
      inputPorts: src.inputPorts ? src.inputPorts.map((p) => ({ ...p })) : undefined,
      outputPorts: src.outputPorts ? src.outputPorts.map((p) => ({ ...p })) : undefined,
      defaultVars: (() => {
        const cloned = { ...src.effectiveVars };
        for (const k of ['x', 'y', 'pos', 'width', 'height', 'title', 'locked']) delete cloned[k];
        return cloned;
      })(),
      buttons: src.buttons ? src.buttons.map((b) => ({ ...b })) : [],
      rev: 1,
      cid: SELF_CID,
    };
    setBase((prev) => ({
      ...prev,
      version: prev.version + 1,
      nodes: { ...prev.nodes, [newId]: copy },
    }));
    setInspectingNodeId(newId);
    setStatusLog(`已复制控件「${src.title}」至 (${placed.x}, ${placed.y})`);
  }, [pushHistory]);

  const handleDeleteNode = useCallback((nodeId: string) => {
    const targetNode = effectiveNodesRef.current[nodeId];
    if (!targetNode) return;
    if (targetNode.locked) {
      setStatusLog(`节点「${targetNode.title}」已锁定，请先解锁再删除`);
      return;
    }
    onCancelNodeDrag?.();
    pushHistory();
    const affectedTargets = new Set<string>();
    const nextEdgesSnap: Record<string, BlueprintEdge> = {};
    for (const [eid, edge] of Object.entries(edgesRef.current)) {
      if (edge.source === nodeId && edge.target !== nodeId) {
        affectedTargets.add(edge.target);
      } else if (edge.bidirectional && edge.target === nodeId && edge.source !== nodeId) {
        affectedTargets.add(edge.source);
      }
      if (edge.source !== nodeId && edge.target !== nodeId) {
        nextEdgesSnap[eid] = edge;
      }
    }
    edgesRef.current = nextEdgesSnap;
    setBase((prev) => {
      const nextNodes = { ...prev.nodes };
      delete nextNodes[nodeId];
      const nextEdges: typeof prev.edges = {};
      for (const [eid, edge] of Object.entries(prev.edges)) {
        if (edge.source !== nodeId && edge.target !== nodeId) {
          nextEdges[eid] = edge;
        }
      }
      return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
    });
    const refreshTargets = Array.from(affectedTargets).filter((tid) => Boolean(effectiveNodesRef.current[tid]?.script));
    if (refreshTargets.length > 0) {
      void Promise.all(
        refreshTargets.map((tid) =>
          executeUnifiedWidgetScript(tid, { kind: 'render' }, undefined, 1, undefined, nextEdgesSnap)
        )
      );
    }
    setOverlay((prev) => {
      const nextRuntime = { ...prev.runtimeVars };
      const nextPatches = { ...prev.nodePatches };
      delete nextRuntime[nodeId];
      delete nextPatches[nodeId];
      return { ...prev, runtimeVars: nextRuntime, nodePatches: nextPatches };
    });
    renderedScriptsRef.current.delete(nodeId);
    setScriptLogsByNode((prev) => {
      if (!prev[nodeId]) return prev;
      const next = { ...prev };
      delete next[nodeId];
      return next;
    });
    setInspectingNodeId((cur) => (cur === nodeId ? null : cur));
    setStatusLog('已删除控件及其关联连线');
  }, [pushHistory, executeUnifiedWidgetScript, onCancelNodeDrag]);

  const handleSaveAsTemplate = useCallback((node: EffectiveBlueprintNode) => {
    const name = window.prompt('为这个自定义模板起个名字：', node.title);
    if (!name) return;
    const tpl = nodeToCustomTemplate(node, name);
    // React 19 的 setState(updater) 不在当前事件栈同步执行，不能依赖 updater 内回填变量；
    // 通过 customTemplatesRef 同步计算 next 并分别 set + 持久化（与 useCanvasGroupOps 对齐），StrictMode 下也只写一次 IndexedDB。
    const nextTemplates = [tpl, ...customTemplatesRef.current];
    customTemplatesRef.current = nextTemplates;
    setCustomTemplates(nextTemplates);
    void saveCustomTemplates(nextTemplates);
    setTemplateDrawerOpen(true);
    setStatusLog(`已保存到「我的模板」并写入 IndexedDB：${tpl.name}`);
  }, [customTemplatesRef, setCustomTemplates, setTemplateDrawerOpen, setStatusLog]);

  const handleDeleteCustomTemplate = useCallback((tplId: string) => {
    const nextTemplates = customTemplatesRef.current.filter((t) => t.id !== tplId);
    customTemplatesRef.current = nextTemplates;
    setCustomTemplates(nextTemplates);
    void saveCustomTemplates(nextTemplates);
  }, [customTemplatesRef, setCustomTemplates]);

  const handleUpdateAnnotation = useCallback((id: string, patch: Partial<CanvasAnnotation>) => {
    pushHistory();
    setBase((prev) => {
      const cur = prev.annotations[id];
      if (!cur) return prev;
      return {
        ...prev,
        version: prev.version + 1,
        annotations: {
          ...prev.annotations,
          [id]: { ...cur, ...patch, rev: cur.rev + 1, cid: SELF_CID },
        },
      };
    });
  }, [pushHistory]);

  const handleDeleteAnnotation = useCallback((id: string) => {
    pushHistory();
    setBase((prev) => {
      const nextAnns = { ...prev.annotations };
      delete nextAnns[id];
      return { ...prev, version: prev.version + 1, annotations: nextAnns };
    });
    setStatusLog('已删除背景注释');
  }, [pushHistory]);
  return { handlePatchNode, handleEditTitle, handleEditBody, handleRemoveDanglingPlug, handleOpenInspector, handleResizeNode, handleUpdateDefaultVar, handleDeleteDefaultVar, handleDuplicateNode, handleDeleteNode, handleSaveAsTemplate, handleDeleteCustomTemplate, handleUpdateAnnotation, handleDeleteAnnotation };
}
