import { DEFAULT_ROOM_PATH, buildBrowserRoomUrl, buildRoomBlueprintPublishUrl, buildRoomBlueprintUrl, buildRoomHistoryUrl, buildRoomRollbackUrl, extractRoomPathFromBrowserLocation } from '../core/roomPath';
import { isSafeImageUrl } from '../core/mediaHelper';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import {
  ReactFlow,
  MarkerType,
  applyNodeChanges,
  useReactFlow,
  useStore,
  useStoreApi,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import {
  Download,
  History,
  KeyRound,
  LayoutGrid,
  Layers,
  Link2,
  Moon,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sun,
  Undo2,
  Upload,
  Users,
  Zap,
import { computeSemanticPropagation, recomputeTargetSemanticInputs } from '../core/semanticFlow';
import { areControlPointsEqual, resolveEdgeStrokeDasharray, sanitizeControlPoints } from '../core/edgePath';
import { NodeInspectorPanel, type ScriptConsoleEntry } from '../components/NodeInspectorPanel';
import { auditBlueprintScripts, type ScriptAuditEntry } from '../core/scriptAudit';
import { getReactiveTargetNodeIds } from '../core/edgeGraph';

// 弹窗与右侧属性面板按需分包，降低首屏主包体积
// NodeInspectorPanel 已改为同步直载，确保点击设置按钮零延迟响应
import type { RoomStatus } from '../core/roomClient';
import { TEMPLATE_DRAG_MIME, TemplateDrawer } from '../components/TemplateDrawer';
import { ConnectedFloatingToolbar, LOD_LABELS, ZoomBadge, toFiniteNum } from '../components/CanvasChrome';
import { ChunkManager } from '../core/chunkManager';
import { findNonOverlappingPosition, type RectBox } from '../core/placement';
import { ChunkTileCache } from '../core/chunkTileCache';
import { computeThreeRingBounds, filterVisibleEdges, isBoxIntersecting } from '../core/viewportCulling';
import {
  applyNodePatchesToBase,
  applyNodePatchesToOverlay,
  applyOverlayToBase,
  createEmptyOverlay,
  flushLocalOverlaySave,
  loadLocalOverlay,
  pickLocalNodePatch,
  resolveEffectiveAnnotations,
  resolveEffectiveNodes,
} from '../core/layeredStore';
import {
  runInIsolatedWorker,
  validateDagConnection,
  type EdgeSnapshot,
  type PeerWidgetSnapshot,
  type ScriptTriggerEvent,
} from '../core/scriptSandbox';
import { proxyHeaders, waitForAuthSessionReady } from '../core/apiClient';
import { executeHttpButtonAction } from '../core/httpButton';
import { defaultRoomWsUrl, hasBackend } from '../core/runtimeConfig';
import { createSeedBlueprint, spawnStressChunks } from '../core/seedBlueprint';
import {
  BUILTIN_TEMPLATES,
  loadCustomTemplates,
  nodeToCustomTemplate,
  saveCustomTemplates,
} from '../core/widgetTemplates';
import type {
  BaseBlueprint,
  BlueprintEdge,
  EdgeControlPoint,
  BlueprintNode,
  BlueprintTemplate,
  CanvasAnnotation,
  EffectiveBlueprintNode,
  LocalNodePatch,
  LocalOverlayState,
  LODLevel,
  WidgetButtonSpec,
} from '../core/types';

export function useCanvasNodeOps(ctx: Record<string, any>) {
  const { SELF_CID, baseRef, edgesRef, effectiveNodesRef, pushHistory, renderedScriptsRef, setBase, setChunkSyncTick, setCustomTemplates, setInspectingNodeId, setOverlay, setScriptLogsByNode, setStatusLog, setTemplateDrawerOpen, setTrustModalState, setUntrustedScriptKeys, textEditHistoryTimerRef, untrustedScriptKeysRef } = ctx;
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
    let parsed: unknown = rawVal;
    if (rawVal === 'true') parsed = true;
    else if (rawVal === 'false') parsed = false;
    else if (rawVal !== '' && Number.isFinite(Number(rawVal))) parsed = Number(rawVal);

    const prevEntity = effectiveNodesRef.current[nodeId];
    const prevVars = prevEntity ? { ...prevEntity.effectiveVars } : {};
    const nextEffectiveVars = { ...prevVars, [key]: parsed };

    setBase((prev) => {
      const cur = prev.nodes[nodeId];
      if (!cur) return prev;
      return {
        ...prev,
        version: prev.version + 1,
        nodes: {
          ...prev.nodes,
          [nodeId]: {
            ...cur,
            defaultVars: { ...cur.defaultVars, [key]: parsed },
            rev: cur.rev + 1,
            cid: SELF_CID,
          },
        },
      };
    });
    setOverlay((prev) => {
      const curRv = prev.runtimeVars[nodeId];
      if (!curRv) return prev;
      return {
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: { ...curRv, [key]: parsed },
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
    // 若原节点存在未信任脚本或按钮，副本同步继承锁定态，防止通过复制绕过审计门禁
    const inheritedUntrusted: string[] = [];
    if (untrustedScriptKeysRef.current.has(`${nodeId}:__script__`)) {
      inheritedUntrusted.push(`${newId}:__script__`);
    }
    for (const b of copy.buttons ?? []) {
      if (untrustedScriptKeysRef.current.has(`${nodeId}:${b.id}`)) {
        inheritedUntrusted.push(`${newId}:${b.id}`);
      }
    }
    if (inheritedUntrusted.length > 0) {
      const dupEntries = auditBlueprintScripts({
        version: baseRef.current.version,
        chunkSize: baseRef.current.chunkSize,
        nodes: { [newId]: copy },
        annotations: {},
        edges: {},
      }).filter((e) => inheritedUntrusted.includes(e.key));
      setUntrustedScriptKeys((prev) => {
        const next = new Set(prev);
        for (const k of inheritedUntrusted) next.add(k);
        return next;
      });
      if (dupEntries.length > 0) {
        setTrustModalState((prev) => {
          const byKey = new Map(prev.entries.map((e) => [e.key, e]));
          for (const e of dupEntries) byKey.set(e.key, e);
          return { ...prev, sourceLabel: prev.sourceLabel || `复制节点 (${copy.title})`, entries: Array.from(byKey.values()) };
        });
      }
    }
    setBase((prev) => ({
      ...prev,
      version: prev.version + 1,
      nodes: { ...prev.nodes, [newId]: copy },
    }));
    setInspectingNodeId(newId);
    setStatusLog(`已复制控件「${src.title}」至 (${placed.x}, ${placed.y})`);
  }, [pushHistory]);

  const handleDeleteNode = useCallback((nodeId: string) => {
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
  }, [pushHistory, executeUnifiedWidgetScript]);

  const handleSaveAsTemplate = useCallback((node: EffectiveBlueprintNode) => {
    const hasUntrusted =
      untrustedScriptKeysRef.current.has(`${node.id}:__script__`) ||
      (node.buttons ?? []).some((b) => untrustedScriptKeysRef.current.has(`${node.id}:${b.id}`));
    if (hasUntrusted) {
      setTrustModalState((s) => ({ ...s, open: true }));
      setStatusLog('该节点包含尚未信任的外部脚本，请先在审计弹窗中审阅后再存为模板');
      return;
    }
    const name = window.prompt('为这个自定义模板起个名字：', node.title);
    if (!name) return;
    const tpl = nodeToCustomTemplate(node, name);
    setCustomTemplates((prev) => {
      const next = [tpl, ...prev];
      void saveCustomTemplates(next);
      return next;
    });
    setTemplateDrawerOpen(true);
    setStatusLog(`已保存到「我的模板」并写入 IndexedDB：${tpl.name}`);
  }, []);

  const handleDeleteCustomTemplate = useCallback((tplId: string) => {
    setCustomTemplates((prev) => {
      const next = prev.filter((t) => t.id !== tplId);
      void saveCustomTemplates(next);
      return next;
    });
  }, []);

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
