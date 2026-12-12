/**
 * @file useWidgetLiveInteractions.ts
 * @description 节点交互控件（输入框、滑块、2D 面板、图片按钮、锁定/重置与实时语义传播），从 useWidgetScriptExecution 拆出。
 */
import { useCallback, useRef } from 'react';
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
    [executeUnifiedWidgetScript]
  );

  const handleScriptInputChange = useCallback(
    (nodeId: string, bindKey: string, value: string) => {
      const prevVars = overlayRef.current.runtimeVars[nodeId] ?? effectiveNodesRef.current[nodeId]?.effectiveVars ?? {};
      const nextVars = { ...prevVars, [bindKey]: value };
      setOverlay((prev) => ({
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: nextVars,
        },
      }));
      propagateLiveVars(nodeId, nextVars, [bindKey], false);
    },
    [propagateLiveVars]
  );

  const handleSliderChange = useCallback(
    (nodeId: string, bindKey: string, value: number) => {
      const prevVars = overlayRef.current.runtimeVars[nodeId] ?? effectiveNodesRef.current[nodeId]?.effectiveVars ?? {};
      const nextVars = { ...prevVars, [bindKey]: value };
      setOverlay((prev) => ({
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: nextVars,
        },
      }));
      propagateLiveVars(nodeId, nextVars, [bindKey], false);
    },
    [propagateLiveVars]
  );

  const handleSliderCommit = useCallback(
    (nodeId: string, bindKey: string, value: number) => {
      pushHistory();
      const prevEntity = effectiveNodesRef.current[nodeId];
      const prevVars = prevEntity ? { ...prevEntity.effectiveVars } : {};
      const nextVars = { ...prevVars, [bindKey]: value };
      setOverlay((prev) => ({
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: {
            ...(prev.runtimeVars[nodeId] ?? prevVars),
            [bindKey]: value,
          },
        },
      }));
      propagateLiveVars(nodeId, nextVars, [bindKey], true);
    },
    [executeUnifiedWidgetScript, pushHistory]
  );

  const handlePad2DChange = useCallback(
    (nodeId: string, bindX: string, x: number, bindY: string, y: number) => {
      const prevVars = overlayRef.current.runtimeVars[nodeId] ?? effectiveNodesRef.current[nodeId]?.effectiveVars ?? {};
      const nextVars = { ...prevVars, [bindX]: x, [bindY]: y };
      setOverlay((prev) => ({
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: nextVars,
        },
      }));
      propagateLiveVars(nodeId, nextVars, [bindX, bindY], false);
    },
    [propagateLiveVars]
  );

  const handlePad2DCommit = useCallback(
    (nodeId: string, bindX: string, x: number, bindY: string, y: number) => {
      pushHistory();
      const prevEntity = effectiveNodesRef.current[nodeId];
      const prevVars = prevEntity ? { ...prevEntity.effectiveVars } : {};
      const nextVars = { ...prevVars, [bindX]: x, [bindY]: y };
      setOverlay((prev) => ({
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: {
            ...(prev.runtimeVars[nodeId] ?? prevVars),
            [bindX]: x,
            [bindY]: y,
          },
        },
      }));
      propagateLiveVars(nodeId, nextVars, [bindX, bindY], true);
    },
    [propagateLiveVars, pushHistory]
  );

  const handleImageButtonTrigger = useCallback(
    (nodeId: string, buttonId: string, bindKey: string, nextIsOn: boolean, toggle: boolean) => {
      pushHistory();
      const prevEntity = effectiveNodesRef.current[nodeId];
      const prevVars = prevEntity ? { ...prevEntity.effectiveVars } : {};
      const nextVars = toggle ? { ...prevVars, [bindKey]: nextIsOn } : prevVars;
      if (toggle) {
        setOverlay((prev) => ({
          ...prev,
          runtimeVars: {
            ...prev.runtimeVars,
            [nodeId]: {
              ...(prev.runtimeVars[nodeId] ?? prevVars),
              [bindKey]: nextIsOn,
            },
          },
        }));
      }
      if (prevEntity?.script) {
        void executeUnifiedWidgetScript(nodeId, { kind: 'click', buttonId }, nextVars);
      }
      if (toggle) {
        const downstreamIds = getReactiveTargetNodeIds(
          edgesRef.current,
          nodeId
        ).filter((dstId) => Boolean(effectiveNodesRef.current[dstId]?.script));
        for (const dstId of downstreamIds) {
          void executeUnifiedWidgetScript(dstId, { kind: 'render' }, undefined, 1, {
            [nodeId]: { vars: nextVars },
          });
        }
      }
    },
    [executeUnifiedWidgetScript, pushHistory]
  );

  const handleBatchUpdateRuntimeVars = useCallback(
    (nodeId: string, patch: Record<string, unknown>, notifyDownstream = true) => {
      const curEntity = effectiveNodesRef.current[nodeId];
      if (curEntity?.dataLocked && patch.dataLocked !== false) {
        return;
      }
      pushHistory();
      const baseVars = overlayRef.current.runtimeVars[nodeId] ?? effectiveNodesRef.current[nodeId]?.effectiveVars ?? {};
      const nextVars = { ...baseVars, ...patch };
      setOverlay((prev) => ({
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: {
            ...(prev.runtimeVars[nodeId] ?? effectiveNodesRef.current[nodeId]?.effectiveVars ?? {}),
            ...patch,
          },
        },
      }));
      if (!notifyDownstream) return;
      const downstreamIds = getReactiveTargetNodeIds(edgesRef.current, nodeId).filter((dstId) =>
        Boolean(effectiveNodesRef.current[dstId]?.script)
      );
      for (const dstId of downstreamIds) {
        void executeUnifiedWidgetScript(dstId, { kind: 'render' }, undefined, 1, {
          [nodeId]: { vars: nextVars },
        });
      }
    },
    [executeUnifiedWidgetScript, pushHistory]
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
    commitInteractiveNodePatches({ [nodeId]: { dataLocked: nextDataLocked } });
    setChunkSyncTick((t) => t + 1);
    setStatusLog(
      nextDataLocked
        ? `已开启数据锁「${cur.title}」（Pin：冻结变量与输出，防上游/轮询覆写；可在脚本用 vars.dataLocked 开关）`
        : `已解除数据锁「${cur.title}」`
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
    handleScriptInputChange,
    handleSliderChange,
    handleSliderCommit,
    handlePad2DChange,
    handlePad2DCommit,
    handleImageButtonTrigger,
    handleBatchUpdateRuntimeVars,
    handleScriptInputSubmit,
    commitInteractiveNodePatches,
    handleToggleLock,
    handleToggleDataLock,
    handleRunScriptRefresh,
    handleResetNodeLocal,
  };
}
