/**
 * @file useWidgetLiveInteractions.ts
 * @description 节点交互控件（输入框、滑块、2D 面板、图片按钮、锁定/重置与实时语义传播），从 useWidgetScriptExecution 拆出。
 */
import { useCallback, useRef } from 'react';
import type { CommitVarsOptions } from '../../core/runtime/canvasNodeActions';
import { planLiveVarPropagation } from '../../core/graph/widgetScriptGraph';
import { getReactiveTargetNodeIds } from '../../core/graph/edgeGraph';
import { applyNodePatchesToBase, applyNodePatchesToOverlay } from '../../core/sync/layeredStore';
import type { LocalNodePatch } from '../../core/types';
import type { CanvasScriptExecutionCtx } from '../canvas/canvasCtx';
import type { ExecuteUnifiedWidgetScriptFn } from './useWidgetButtonRunner';

export function useWidgetLiveInteractions(
  ctx: CanvasScriptExecutionCtx,
  executeUnifiedWidgetScript: ExecuteUnifiedWidgetScriptFn
) {
  const {
    SELF_CID,
    baseRef,
    edgesRef,
    effectiveNodesRef,
    overlayRef,
    pushHistory,
    renderedScriptsRef,
    roomStatusRef,
    setBase,
    setChunkSyncTick,
    setOverlay,
    setStatusLog,
  } = ctx;

  const livePropagateTimersRef = useRef<Record<string, number>>({});
  const pendingLivePropagateRef = useRef<Record<string, () => void>>({});

  // 节点自身保存运行时状态（随节点记录同步/持久化）
  const persistNodeState = useCallback(
    (nodeId: string, state: Record<string, unknown>) => {
      const patches = { [nodeId]: { state } };
      if (roomStatusRef.current === 'connected') {
        setBase((prev) => applyNodePatchesToBase(prev, patches, SELF_CID));
      } else {
        setOverlay((prev) => applyNodePatchesToOverlay(prev, patches, false));
      }
    },
    [SELF_CID, roomStatusRef, setBase, setOverlay]
  );

  const propagateLiveVars = useCallback(
    (nodeId: string, nextVars: Record<string, unknown>, changedKeys: string[], immediate = false) => {
      const runNow = () => {
        const plan = planLiveVarPropagation(
          nodeId,
          nextVars,
          effectiveNodesRef.current,
          edgesRef.current,
          overlayRef.current.runtimeVars
        );
        if (plan.changedEdgeIds.length > 0) {
          edgesRef.current = plan.activeEdges;
          setBase((prev) => {
            const nextEdges = { ...prev.edges };
            for (const eid of plan.changedEdgeIds) {
              if (nextEdges[eid]) nextEdges[eid] = { ...nextEdges[eid], name: plan.edgeNames[eid] };
            }
            return { ...prev, edges: nextEdges };
          });
        }

        if (Object.keys(plan.mergedTargetVars).length > 0) {
          for (const [tid, vars] of Object.entries(plan.mergedTargetVars)) {
            persistNodeState(tid, vars);
          }
          setOverlay((prev) => ({
            ...prev,
            runtimeVars: { ...prev.runtimeVars, ...plan.mergedTargetVars },
          }));
        }

        const prevEntity = effectiveNodesRef.current[nodeId];
        if (prevEntity?.script) {
          void executeUnifiedWidgetScript(
            nodeId,
            { kind: 'varsChanged', prevVars: prevEntity.effectiveVars, changedKeys },
            nextVars,
            0,
            undefined,
            plan.activeEdges
          );
        }

        for (const dstId of plan.downstreamNodeIds) {
          if (effectiveNodesRef.current[dstId]?.script) {
            void executeUnifiedWidgetScript(
              dstId,
              { kind: 'render' },
              plan.mergedTargetVars[dstId],
              1,
              { [nodeId]: { vars: nextVars } },
              plan.activeEdges
            );
          }
        }
      };

      if (immediate) {
        const existingTimer = livePropagateTimersRef.current[nodeId];
        if (existingTimer) {
          window.clearTimeout(existingTimer);
          delete livePropagateTimersRef.current[nodeId];
        }
        delete pendingLivePropagateRef.current[nodeId];
        runNow();
        return;
      }

      if (!livePropagateTimersRef.current[nodeId]) {
        runNow();
        livePropagateTimersRef.current[nodeId] = window.setTimeout(() => {
          delete livePropagateTimersRef.current[nodeId];
          const pending = pendingLivePropagateRef.current[nodeId];
          if (pending) {
            delete pendingLivePropagateRef.current[nodeId];
            pending();
          }
        }, 32);
      } else {
        pendingLivePropagateRef.current[nodeId] = runNow;
      }
    },
    [executeUnifiedWidgetScript, persistNodeState]
  );

  const setVarsLive = useCallback(
    (nodeId: string, patch: Record<string, unknown>) => {
      const keys = Object.keys(patch);
      if (keys.length === 0) return;
      const prevVars = overlayRef.current.runtimeVars[nodeId] ?? effectiveNodesRef.current[nodeId]?.effectiveVars ?? {};
      const nextVars = { ...prevVars, ...patch };
      persistNodeState(nodeId, nextVars);
      setOverlay((prev) => ({
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: nextVars,
        },
      }));
      propagateLiveVars(nodeId, nextVars, keys, false);
    },
    [persistNodeState, propagateLiveVars]
  );

  const commitVars = useCallback(
    (nodeId: string, patch: Record<string, unknown>, opts?: CommitVarsOptions) => {
      const curEntity = effectiveNodesRef.current[nodeId];
      if (opts?.respectDataLock && curEntity?.dataLocked && patch.dataLocked !== false) {
        return;
      }
      pushHistory();
      const keys = Object.keys(patch);
      const baseVars = overlayRef.current.runtimeVars[nodeId] ?? curEntity?.effectiveVars ?? {};
      const nextVars = keys.length > 0 ? { ...baseVars, ...patch } : baseVars;
      if (keys.length > 0) {
        persistNodeState(nodeId, nextVars);
        setOverlay((prev) => ({
          ...prev,
          runtimeVars: {
            ...prev.runtimeVars,
            [nodeId]: {
              ...(prev.runtimeVars[nodeId] ?? curEntity?.effectiveVars ?? {}),
              ...patch,
            },
          },
        }));
      }
      if (opts?.triggerClickId && curEntity?.script) {
        void executeUnifiedWidgetScript(nodeId, { kind: 'click', buttonId: opts.triggerClickId }, nextVars);
      }
      const propagation = opts?.propagation ?? 'render';
      if (propagation === 'live' && keys.length > 0) {
        propagateLiveVars(nodeId, nextVars, keys, true);
      } else if (propagation === 'render' && keys.length > 0) {
        const downstreamIds = getReactiveTargetNodeIds(edgesRef.current, nodeId).filter((dstId) =>
          Boolean(effectiveNodesRef.current[dstId]?.script)
        );
        for (const dstId of downstreamIds) {
          void executeUnifiedWidgetScript(dstId, { kind: 'render' }, undefined, 1, {
            [nodeId]: { vars: nextVars },
          });
        }
      }
    },
    [executeUnifiedWidgetScript, propagateLiveVars, pushHistory, persistNodeState]
  );

  const handleScriptInputSubmit = useCallback(
    async (nodeId: string, inputId: string, value: string) => {
      await executeUnifiedWidgetScript(nodeId, { kind: 'submit', inputId, value });
    },
    [executeUnifiedWidgetScript]
  );

  const commitInteractiveNodePatches = useCallback((patches: Record<string, LocalNodePatch>) => {
    const collaborative = roomStatusRef.current === 'connected';
    if (collaborative) {
      setBase((prev) => applyNodePatchesToBase(prev, patches, SELF_CID));
    }
    setOverlay((prev) => applyNodePatchesToOverlay(prev, patches, collaborative));
  }, []);

  const handleToggleLock = useCallback((nodeId: string) => {
    const cur = effectiveNodesRef.current[nodeId];
    if (!cur) return;
    pushHistory();
    const nextLocked = !cur.locked;
    commitInteractiveNodePatches({ [nodeId]: { locked: nextLocked } });
    setChunkSyncTick((t) => t + 1);
    setStatusLog(nextLocked ? `已锁定「${cur.title}」（防误拖，按钮与输入框仍可操作）` : `已解锁「${cur.title}」`);
  }, [commitInteractiveNodePatches, pushHistory]);

  const handleToggleDataLock = useCallback((nodeId: string) => {
    const cur = effectiveNodesRef.current[nodeId];
    if (!cur) return;
    pushHistory();
    const nextDataLocked = !cur.dataLocked;
    commitInteractiveNodePatches({
      [nodeId]: nextDataLocked
        ? { dataLocked: true, computeMode: 'task' }
        : { dataLocked: false, computeMode: 'reactive', stale: false },
    });
    setChunkSyncTick((t) => t + 1);
    setStatusLog(
      nextDataLocked
        ? `已开启数据锁「${cur.title}」（已停止上游变动时自动重算；点此解除后恢复自动重算）`
        : `已解除数据锁「${cur.title}」（已恢复上游变动时自动重算）`
    );
  }, [commitInteractiveNodePatches, pushHistory]);

  const handleRunScriptRefresh = useCallback(
    (nodeId: string) => {
      void executeUnifiedWidgetScript(nodeId, { kind: 'render' });
      setStatusLog('已重新执行控件统一脚本并刷新 UI');
    },
    [executeUnifiedWidgetScript]
  );

  const handleResetNodeLocal = useCallback((nodeId: string) => {
    setOverlay((prev) => {
      const nextRuntime = { ...prev.runtimeVars };
      const nextPatches = { ...prev.nodePatches };
      delete nextRuntime[nodeId];
      delete nextPatches[nodeId];
      return { ...prev, runtimeVars: nextRuntime, nodePatches: nextPatches };
    });
    renderedScriptsRef.current.delete(nodeId);
    setChunkSyncTick((t) => t + 1);
    const baseNode = baseRef.current.nodes[nodeId];
    const downstreamIds = getReactiveTargetNodeIds(
      edgesRef.current,
      nodeId
    ).filter((dstId) => Boolean(effectiveNodesRef.current[dstId]?.script));
    if (baseNode && downstreamIds.length > 0) {
      void Promise.all(
        downstreamIds.map((dstId) =>
          executeUnifiedWidgetScript(dstId, { kind: 'render' }, undefined, 1, {
            [nodeId]: {
              title: baseNode.title,
              label: baseNode.title,
              body: baseNode.body,
              vars: { ...baseNode.defaultVars },
            },
          })
        )
      );
    }
    setStatusLog('已将该节点重置为后端权威默认值');
  }, [executeUnifiedWidgetScript]);

  return {
    setVarsLive,
    commitVars,
    handleScriptInputSubmit,
    commitInteractiveNodePatches,
    handleToggleLock,
    handleToggleDataLock,
    handleRunScriptRefresh,
    handleResetNodeLocal,
  };
}
