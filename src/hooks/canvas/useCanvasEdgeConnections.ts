/**
 * @file useCanvasEdgeConnections.ts
 * @description 连线校验（onValidateConnect）、新建连线、端点重连/悬空插头（danglingPlug）与边选中/删除同步 Hook。
 * 按 `CanvasEdgeConnectionsCtx` 强类型契约接收依赖，零 `any`。
 */

import { useCallback, useRef, type MouseEvent as ReactMouseEvent } from 'react';
import type { Connection, Edge, EdgeChange } from '@xyflow/react';
import { computeSemanticPropagation, recomputeTargetSemanticInputs } from '../../core/graph/semanticFlow';
import { runInIsolatedWorker, validateDagConnection, validateSingleEdgePerPort } from '../../core/scriptSandbox';
import type { BlueprintEdge, BlueprintNode } from '../../core/types';
import type { CanvasEdgeConnectionsCtx } from './canvasCtx';

export function useCanvasEdgeConnections(ctx: CanvasEdgeConnectionsCtx) {
  const {
    SELF_CID,
    buildEdgeSnapshots,
    buildPeerSnapshots,
    edgesRef,
    effectiveNodesRef,
    executeUnifiedWidgetScript,
    handleRemoveDanglingPlug,
    overlayRef,
    pushHistory,
    rf,
    setBase,
    setChunkSyncTick,
    setEditingEdgeLabelId,
    setOverlay,
    setSelectedEdgeIds,
    setStatusLog,
    untrustedScriptKeys,
    untrustedScriptKeysRef,
    validateConnectionByWidgetsRef,
  } = ctx;

  // 由起点/终点控件自带脚本（onValidateConnect）决定是否放行连线；未注册钩子时默认允许自由拓扑（含环路）
  const validateConnectionByWidgets = useCallback(
    async (
      source: string,
      target: string,
      fromPort: string,
      toPort: string,
      activeEdgeMap: Record<string, BlueprintEdge>
    ): Promise<{ ok: boolean; reason?: string }> => {
      const portCheck = validateSingleEdgePerPort(
        Object.values(activeEdgeMap),
        source,
        target,
        fromPort,
        toPort,
        effectiveNodesRef.current
      );
      if (!portCheck.ok) return portCheck;
      const dagInfo = validateDagConnection(Object.values(activeEdgeMap), source, target);
      const peers = buildPeerSnapshots(effectiveNodesRef.current);
      const edgesSnap = buildEdgeSnapshots(activeEdgeMap);
      const payload = {
        source,
        target,
        fromPort,
        toPort,
        fromNode: peers[source] ?? null,
        toNode: peers[target] ?? null,
        wouldCycle: !dagInfo.ok,
        cyclePath: dagInfo.cyclePath ?? [],
      };
      const candidates = Array.from(new Set([source, target])).filter((id) => {
        const node = effectiveNodesRef.current[id];
        return Boolean(node?.script) && !untrustedScriptKeysRef.current.has(`${id}:__script__`);
      });
      if (candidates.length === 0) return { ok: true };
      const results = await Promise.all(
        candidates.map((id) => {
          const node = effectiveNodesRef.current[id]!;
          return runInIsolatedWorker(node.script!, node.effectiveVars, {
            selfEntity: peers[id],
            peers,
            edges: edgesSnap,
            trigger: { kind: 'validateConnect', conn: payload },
          });
        })
      );
      for (const r of results) {
        // 校验直通：任一控件脚本判定拒绝即拦截
        if (r.ok && r.connectValidation && !r.connectValidation.ok) {
          return { ok: false, reason: r.connectValidation.reason };
        }
        // 校验脚本自身跑挂了（语法/超时/异常）不能当作「放行」——否则给校验脚本写个错就能静默绕过
        if (!r.ok) {
          return { ok: false, reason: `连线校验脚本执行失败，已阻止连线：${r.error || '未知错误'}` };
        }
      }
      return { ok: true };
    },
    [buildEdgeSnapshots, buildPeerSnapshots, untrustedScriptKeys]
  );

  validateConnectionByWidgetsRef.current = validateConnectionByWidgets;

  const onConnect = useCallback((conn: Connection) => {
    if (!conn.source || !conn.target) return;
    const source = conn.source;
    const target = conn.target;
    const fromPort = conn.sourceHandle ?? 'out-1';
    const toPort = conn.targetHandle ?? 'in-1';
    void (async () => {
      const check = await validateConnectionByWidgets(source, target, fromPort, toPort, edgesRef.current);
      if (!check.ok) {
        setStatusLog(check.reason || '控件自定义校验拒绝了此连线');
        return;
      }
      pushHistory();
      const id = `edge-${source}-${target}-${Date.now()}`;
      const nextEdge: BlueprintEdge = {
        id,
        source,
        target,
        sourceHandle: conn.sourceHandle ?? undefined,
        targetHandle: conn.targetHandle ?? undefined,
        color: '#2563EB',
        rev: 1,
        cid: SELF_CID,
      };
      const nextEdges = { ...edgesRef.current, [id]: nextEdge };
      edgesRef.current = nextEdges;
      setBase((prev) => ({
        ...prev,
        version: prev.version + 1,
        edges: {
          ...prev.edges,
          [id]: nextEdge,
        },
      }));
      const srcNode = effectiveNodesRef.current[source];
      let nextTargetVars: Record<string, unknown> | undefined;
      if (srcNode && !srcNode.danglingPlug) {
        const srcVars = overlayRef.current.runtimeVars[source] ?? srcNode.effectiveVars ?? {};
        const sem = computeSemanticPropagation(source, srcVars, effectiveNodesRef.current, nextEdges);
        if (sem.edgeNames[id] !== undefined) {
          nextEdge.name = sem.edgeNames[id];
          nextEdges[id] = nextEdge;
          setBase((prev) => (prev.edges[id] ? { ...prev, edges: { ...prev.edges, [id]: { ...prev.edges[id], name: sem.edgeNames[id] } } } : prev));
        }
        // 数据锁（Pin Data）：目标节点已冻结数据时不得因新建连线覆写其运行时变量。
        if (sem.targetVarPatches[target] && !effectiveNodesRef.current[target]?.dataLocked) {
          const curTVars = overlayRef.current.runtimeVars[target] ?? effectiveNodesRef.current[target]?.effectiveVars ?? {};
          nextTargetVars = { ...curTVars, ...sem.targetVarPatches[target] };
          setOverlay((prev) => ({ ...prev, runtimeVars: { ...prev.runtimeVars, [target]: nextTargetVars! } }));
        }
      }
      if (effectiveNodesRef.current[target]?.script) {
        void executeUnifiedWidgetScript(target, { kind: 'render' }, nextTargetVars, 1, undefined, nextEdges);
      }
      setStatusLog('已建立节点连线并同步下游数据通路（可拖拽连线端点拔出/改连，或选中按 Delete 删除）');
    })();
  }, [executeUnifiedWidgetScript, pushHistory, validateConnectionByWidgets]);

  const edgeReconnectSuccessfulRef = useRef(true);
  const edgeReconnectHandleTypeRef = useRef<'source' | 'target'>('target');

  const onReconnectStart = useCallback((_ev: ReactMouseEvent, _edge: Edge, handleType: 'source' | 'target') => {
    edgeReconnectSuccessfulRef.current = false;
    edgeReconnectHandleTypeRef.current = handleType;
  }, []);

  const onReconnect = useCallback((oldEdge: Edge, newConn: Connection) => {
    edgeReconnectSuccessfulRef.current = true;
    if (!newConn.source || !newConn.target) return;
    const prevEdge = edgesRef.current[oldEdge.id];
    if (!prevEdge) return;

    const nextSource = newConn.source;
    const nextTarget = newConn.target;
    const nextSourceHandle = newConn.sourceHandle ?? undefined;
    const nextTargetHandle = newConn.targetHandle ?? undefined;

    if (
      prevEdge.source === nextSource &&
      prevEdge.target === nextTarget &&
      (prevEdge.sourceHandle ?? undefined) === nextSourceHandle &&
      (prevEdge.targetHandle ?? undefined) === nextTargetHandle &&
      !prevEdge.dangling
    ) {
      return;
    }

    const fromPort = nextSourceHandle ?? 'out-1';
    const toPort = nextTargetHandle ?? 'in-1';
    void (async () => {
      const edgesWithoutOld = { ...edgesRef.current };
      delete edgesWithoutOld[oldEdge.id];
      const check = await validateConnectionByWidgets(nextSource, nextTarget, fromPort, toPort, edgesWithoutOld);
      if (!check.ok) {
        setStatusLog(check.reason || '控件自定义校验拒绝了此重连');
        return;
      }

      pushHistory();
      const stalePlugIds: string[] = [];
      if (effectiveNodesRef.current[prevEdge.source]?.danglingPlug && prevEdge.source !== nextSource) {
        stalePlugIds.push(prevEdge.source);
      }
      if (effectiveNodesRef.current[prevEdge.target]?.danglingPlug && prevEdge.target !== nextTarget) {
        stalePlugIds.push(prevEdge.target);
      }

      const stillDangling = Boolean(
        effectiveNodesRef.current[nextSource]?.danglingPlug || effectiveNodesRef.current[nextTarget]?.danglingPlug
      );

      const updatedEdge: BlueprintEdge = {
        ...prevEdge,
        source: nextSource,
        target: nextTarget,
        sourceHandle: nextSourceHandle,
        targetHandle: nextTargetHandle,
        dangling: stillDangling ? true : undefined,
        danglingEnd: stillDangling ? prevEdge.danglingEnd : undefined,
        rev: prevEdge.rev + 1,
        cid: SELF_CID,
      };
      const nextEdges: Record<string, BlueprintEdge> = { ...edgesRef.current, [oldEdge.id]: updatedEdge };

      // 立即执行语义传播：如果插回真实端口，刷新 edge.name 与新旧目标的语义入口变量
      const srcNode = effectiveNodesRef.current[nextSource];
      if (!stillDangling && srcNode) {
        const srcVars = overlayRef.current.runtimeVars[nextSource] ?? srcNode.effectiveVars ?? {};
        const sem = computeSemanticPropagation(nextSource, srcVars, effectiveNodesRef.current, nextEdges);
        if (sem.edgeNames[oldEdge.id] !== undefined) {
          updatedEdge.name = sem.edgeNames[oldEdge.id];
          nextEdges[oldEdge.id] = updatedEdge;
        }
      }
      edgesRef.current = nextEdges;

      setBase((prev) => {
        if (!prev.edges[oldEdge.id]) return prev;
        const nextNodes = { ...prev.nodes };
        for (const pid of stalePlugIds) delete nextNodes[pid];
        return {
          ...prev,
          version: prev.version + 1,
          nodes: nextNodes,
          edges: {
            ...prev.edges,
            [oldEdge.id]: updatedEdge,
          },
        };
      });

      const affectedTargets = new Set<string>([prevEdge.target, nextTarget]);
      const targetPatches: Record<string, Record<string, unknown>> = {};
      for (const tid of affectedTargets) {
        const tNode = effectiveNodesRef.current[tid];
        if (!tNode || tNode.danglingPlug) continue;
        // 数据锁（Pin Data）：改连不得覆写已冻结目标的运行时变量。
        if (tNode.dataLocked) continue;
        const semPatch = recomputeTargetSemanticInputs(tid, effectiveNodesRef.current, nextEdges);
        if (Object.keys(semPatch).length > 0) {
          const curVars = overlayRef.current.runtimeVars[tid] ?? tNode.effectiveVars ?? {};
          targetPatches[tid] = { ...curVars, ...semPatch };
        }
      }
      if (Object.keys(targetPatches).length > 0) {
        setOverlay((prev) => ({ ...prev, runtimeVars: { ...prev.runtimeVars, ...targetPatches } }));
      }
      for (const tid of affectedTargets) {
        if (effectiveNodesRef.current[tid]?.script) {
          void executeUnifiedWidgetScript(tid, { kind: 'render' }, targetPatches[tid], 1, undefined, nextEdges);
        }
      }
      setChunkSyncTick((t) => t + 1);
      setStatusLog(stillDangling ? '已移动悬空插头' : '已将插头接入端口并立即同步语义数据流');
    })();
  }, [executeUnifiedWidgetScript, pushHistory, validateConnectionByWidgets]);

  const onReconnectEnd = useCallback((event: MouseEvent | TouchEvent, edge: Edge, handleType: 'source' | 'target') => {
    if (!edgeReconnectSuccessfulRef.current) {
      const existing = edgesRef.current[edge.id];
      if (existing) {
        const clientPt =
          'changedTouches' in event && event.changedTouches.length > 0
            ? { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY }
            : { x: (event as MouseEvent).clientX, y: (event as MouseEvent).clientY };
        const worldPos = rf.screenToFlowPosition(clientPt);
        const end = handleType || edgeReconnectHandleTypeRef.current || 'target';

        // 如果另一端本来就是悬空插头，两边都悬空则直接清理该边
        const otherId = end === 'target' ? existing.source : existing.target;
        if (effectiveNodesRef.current[otherId]?.danglingPlug) {
          handleRemoveDanglingPlug(otherId, edge.id);
          edgeReconnectSuccessfulRef.current = true;
          return;
        }

        pushHistory();
        const prevTargetId = existing.target;
        const currentEndNodeId = end === 'target' ? existing.target : existing.source;
        const reusePlug = Boolean(effectiveNodesRef.current[currentEndNodeId]?.danglingPlug);
        const plugId = reusePlug ? currentEndNodeId : `plug-${edge.id}-${end}-${Date.now().toString(36).slice(-4)}`;

        const plugNode: BlueprintNode = {
          id: plugId,
          x: Math.round(worldPos.x - 16),
          y: Math.round(worldPos.y - 16),
          width: 32,
          height: 32,
          title: '悬空插头',
          body: '',
          category: 'PLUG',
          color: existing.color || '#F59E0B',
          danglingPlug: true,
          defaultVars: {},
          inputPorts: [{ id: 'plug-in', label: '插头' }],
          outputPorts: [{ id: 'plug-out', label: '插头' }],
          rev: 1,
          cid: SELF_CID,
        };

        const updatedEdge: BlueprintEdge = {
          ...existing,
          source: end === 'source' ? plugId : existing.source,
          target: end === 'target' ? plugId : existing.target,
          sourceHandle: end === 'source' ? 'plug-out' : existing.sourceHandle,
          targetHandle: end === 'target' ? 'plug-in' : existing.targetHandle,
          dangling: true,
          danglingEnd: end,
          name: undefined,
          rev: existing.rev + 1,
          cid: SELF_CID,
        };

        const nextEdges: Record<string, BlueprintEdge> = { ...edgesRef.current, [edge.id]: updatedEdge };
        edgesRef.current = nextEdges;

        setBase((prev) => ({
          ...prev,
          version: prev.version + 1,
          nodes: { ...prev.nodes, [plugId]: plugNode },
          edges: { ...prev.edges, [edge.id]: updatedEdge },
        }));

        // 悬空边立即退出原目标计算：重算目标的语义入口并触发脚本刷新
        if (
          prevTargetId &&
          prevTargetId !== plugId &&
          effectiveNodesRef.current[prevTargetId] &&
          // 数据锁（Pin Data）：拔出插头同样不得覆写已冻结目标。
          !effectiveNodesRef.current[prevTargetId]?.dataLocked
        ) {
          const semPatch = recomputeTargetSemanticInputs(prevTargetId, effectiveNodesRef.current, nextEdges);
          const curVars = overlayRef.current.runtimeVars[prevTargetId] ?? effectiveNodesRef.current[prevTargetId]?.effectiveVars ?? {};
          const mergedVars = { ...curVars, ...semPatch };
          setOverlay((prev) => ({
            ...prev,
            runtimeVars: { ...prev.runtimeVars, [prevTargetId]: mergedVars },
          }));
          if (effectiveNodesRef.current[prevTargetId]?.script) {
            void executeUnifiedWidgetScript(prevTargetId, { kind: 'render' }, mergedVars, 1, undefined, nextEdges);
          }
        }
        setChunkSyncTick((t) => t + 1);
        setStatusLog('插头已拔出并悬空（不参与计算 · 随时可拖回任意端口重新插入）');
      }
    }
    edgeReconnectSuccessfulRef.current = true;
  }, [executeUnifiedWidgetScript, handleRemoveDanglingPlug, pushHistory, rf]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const selectChanges = changes.filter(
      (c): c is Extract<EdgeChange, { type: 'select' }> => c.type === 'select'
    );
    if (selectChanges.length > 0) {
      setSelectedEdgeIds((prev) => {
        let next: Set<string> | null = null;
        for (const sc of selectChanges) {
          const has = (next ?? prev).has(sc.id);
          if (sc.selected && !has) {
            if (!next) next = new Set(prev);
            next.add(sc.id);
          } else if (!sc.selected && has) {
            if (!next) next = new Set(prev);
            next.delete(sc.id);
          }
        }
        return next ?? prev;
      });
    }

    const removed = changes.filter((c) => c.type === 'remove').map((c) => c.id);
    if (removed.length === 0) return;
    setSelectedEdgeIds((prev) => {
      if (prev.size === 0) return prev;
      let next: Set<string> | null = null;
      for (const id of removed) {
        if ((next ?? prev).has(id)) {
          if (!next) next = new Set(prev);
          next.delete(id);
        }
      }
      return next ?? prev;
    });
    setEditingEdgeLabelId((cur) => (cur && removed.includes(cur) ? null : cur));
    pushHistory();
    const affectedTargets = new Set<string>();
    const nextEdges = { ...edgesRef.current };
    for (const id of removed) {
      if (nextEdges[id]?.target) affectedTargets.add(nextEdges[id].target);
      delete nextEdges[id];
    }
    edgesRef.current = nextEdges;
    setBase((prev) => {
      const updated = { ...prev.edges };
      for (const id of removed) delete updated[id];
      return { ...prev, version: prev.version + 1, edges: updated };
    });
    for (const tid of affectedTargets) {
      if (effectiveNodesRef.current[tid]?.script) {
        void executeUnifiedWidgetScript(tid, { kind: 'render' }, undefined, 1, undefined, nextEdges);
      }
    }
    setStatusLog('已删除连线并刷新下游汇总');
  }, [executeUnifiedWidgetScript, pushHistory]);

  return {
    validateConnectionByWidgets,
    onConnect,
    onReconnectStart,
    onReconnect,
    onReconnectEnd,
    onEdgesChange,
  };
}
