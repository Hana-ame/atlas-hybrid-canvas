/**
 * @file useWidgetLiveInteractions.ts
 * @description 节点交互控件（输入框、滑块、2D 面板、图片按钮、锁定/重置与实时语义传播），从 useWidgetScriptExecution 拆出。
 */
import { useCallback, useRef } from 'react';
import type { CommitVarsOptions } from '../../core/runtime/canvasNodeActions';
import { getReactiveTargetNodeIds } from '../../core/graph/edgeGraph';
import { findAutoRunButtonsForNode } from '../../core/graph/autoRunButtons';
import { planLiveVarPropagation } from '../../core/graph/widgetScriptGraph';
import { changedPatchKeys } from '../../core/graph/varsDelta';
import { applyNodePatchesToBase, applyNodePatchesToOverlay } from '../../core/sync/layeredStore';
import type { LocalNodePatch } from '../../core/types';
import type { CanvasScriptExecutionCtx } from '../canvas/canvasCtx';
import type { ExecuteUnifiedWidgetScriptFn } from './useWidgetButtonRunner';

export function useWidgetLiveInteractions(
  ctx: CanvasScriptExecutionCtx,
  executeUnifiedWidgetScript: ExecuteUnifiedWidgetScriptFn,
  triggerDownstreamAutoRunButtons?: (sourceNodeId: string, cascadeDepth?: number) => Promise<void>,
  triggerAutoRunButtonsForNode?: (
    nodeId: string,
    cascadeDepth?: number,
    varsOverride?: Record<string, unknown>
  ) => Promise<void>
) {
  const {
    SELF_CID,
    edgesRef,
    effectiveNodesRef,
    overlayRef,
    persistCurrentBlueprint,
    pushHistory,
    roomStatusRef,
    setBase,
    setChunkSyncTick,
    setOverlay,
    setStatusLog,
  } = ctx;

  const livePropagateTimersRef = useRef<Record<string, number>>({});
  const pendingLivePropagateRef = useRef<Record<string, () => void>>({});

  // 节点运行结果只写入本地叠加层的 runtimeVars，不覆写后端权威的 defaultVars（本地运行值由「保存到后端」按钮统一发布）
  const persistNodeVars = useCallback(
    (nodeId: string, vars: Record<string, unknown>) => {
      const merged = { ...(overlayRef.current.runtimeVars[nodeId] ?? {}), ...vars };
      overlayRef.current = {
        ...overlayRef.current,
        runtimeVars: {
          ...overlayRef.current.runtimeVars,
          [nodeId]: merged,
        },
      };
      setOverlay((prev) => ({
        ...prev,
        runtimeVars: {
          ...prev.runtimeVars,
          [nodeId]: { ...(prev.runtimeVars[nodeId] ?? {}), ...vars },
        },
      }));
    },
    [overlayRef, setOverlay]
  );

  const propagateLiveVars = useCallback(
    (
      nodeId: string,
      nextVars: Record<string, unknown>,
      changedKeys: string[],
      immediate = false,
      prevVarsSnapshot?: Record<string, unknown>,
      skipScriptDispatch = false
    ) => {
      const runNow = (): Promise<void> | undefined => {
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
            persistNodeVars(tid, vars);
          }
          setOverlay((prev) => ({
            ...prev,
            runtimeVars: { ...prev.runtimeVars, ...plan.mergedTargetVars },
          }));
        }

        // 实时输入/拖动中让节点自身脚本响应 varsChanged，并刷新下游已连线脚本节点；
        // 若调用方已通过 triggerClickId 派发 click（如 timer onTick），则跳过重复脚本执行，避免自身和下游双跑。
        let selfScriptPromise: Promise<void> | undefined;
        if (!skipScriptDispatch) {
          const prevEntity = effectiveNodesRef.current[nodeId];
          if (prevEntity?.script) {
            selfScriptPromise = executeUnifiedWidgetScript(
              nodeId,
              {
                kind: 'varsChanged',
                prevVars: prevVarsSnapshot ?? prevEntity.effectiveVars,
                changedKeys,
              },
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
        }
        return selfScriptPromise;
      };

      if (immediate) {
        const existingTimer = livePropagateTimersRef.current[nodeId];
        if (existingTimer) {
          window.clearTimeout(existingTimer);
          delete livePropagateTimersRef.current[nodeId];
        }
        delete pendingLivePropagateRef.current[nodeId];
        return runNow();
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
        pendingLivePropagateRef.current[nodeId] = () => { runNow(); };
      }
      return undefined;
    },
    [executeUnifiedWidgetScript, persistNodeVars, triggerAutoRunButtonsForNode, triggerDownstreamAutoRunButtons]
  );

  const setVarsLive = useCallback(
    (nodeId: string, patch: Record<string, unknown>) => {
      const keys = Object.keys(patch);
      if (keys.length === 0) return;
      const prevVars = overlayRef.current.runtimeVars[nodeId] ?? effectiveNodesRef.current[nodeId]?.effectiveVars ?? {};
      const nextVars = { ...prevVars, ...patch };
      const changedKeys = changedPatchKeys(prevVars, nextVars, keys);
      if (changedKeys.length === 0) return;
      persistNodeVars(nodeId, nextVars);
      // 实时输入变化即触发开启 autoRunOnChange 的声明式按钮；传入最新 vars，避免 React 尚未重渲染时读到旧值。
      // 同卡同时含 script（varsChanged）与 autoRun 按钮时，先等自身脚本落盘再以最新 vars 顺序触发按钮，
      // 避免脚本与按钮并发各自基于旧快照整对象覆盖 runtimeVars（H-STATE-1）。
      const curEntity = effectiveNodesRef.current[nodeId];
      const hasOwnScript = Boolean(curEntity?.script);
      const hasOwnAutoRun = findAutoRunButtonsForNode(curEntity).length > 0;
      if (hasOwnScript && hasOwnAutoRun && triggerAutoRunButtonsForNode) {
        const selfScriptPromise = propagateLiveVars(nodeId, nextVars, changedKeys, true, prevVars);
        void (async () => {
          try {
            await selfScriptPromise;
          } catch {
            // 脚本失败不阻断声明式自动按钮，按钮自身会记录错误
          }
          const latestVars = overlayRef.current.runtimeVars[nodeId] ?? nextVars;
          await triggerAutoRunButtonsForNode(nodeId, 0, latestVars);
        })();
        return;
      }
      propagateLiveVars(nodeId, nextVars, changedKeys, false, prevVars);
      // 若本节点自身就有 autoRun 按钮，handleRunButton 成功后会沿出站连线级联下游自动按钮，不再重复直刷下游。
      if (triggerAutoRunButtonsForNode) {
        void triggerAutoRunButtonsForNode(nodeId, 0, nextVars);
      }
      if (!hasOwnAutoRun && triggerDownstreamAutoRunButtons) {
        void triggerDownstreamAutoRunButtons(nodeId, 0);
      }
    },
    [persistNodeVars, propagateLiveVars, triggerAutoRunButtonsForNode, triggerDownstreamAutoRunButtons, effectiveNodesRef, overlayRef]
  );

  const commitVars = useCallback(
    (nodeId: string, patch: Record<string, unknown>, opts?: CommitVarsOptions) => {
      const curEntity = effectiveNodesRef.current[nodeId];
      if (opts?.respectDataLock && curEntity?.dataLocked && patch.dataLocked !== false) {
        return;
      }
      const keys = Object.keys(patch);
      const baseVars = overlayRef.current.runtimeVars[nodeId] ?? curEntity?.effectiveVars ?? {};
      const nextVars = keys.length > 0 ? { ...baseVars, ...patch } : baseVars;
      const changedKeys = changedPatchKeys(baseVars, nextVars, keys);
      if (changedKeys.length === 0 && !opts?.triggerClickId) {
        return;
      }
      pushHistory();
      if (changedKeys.length > 0) {
        persistNodeVars(nodeId, nextVars);
      }
      // 图片按钮 / 定时器等控件的点击回调：把 triggerClickId 交给节点统一脚本的 on(buttonId) 处理
      if (opts?.triggerClickId && curEntity?.script) {
        void executeUnifiedWidgetScript(nodeId, { kind: 'click', buttonId: opts.triggerClickId }, nextVars);
      }
      const propagation = opts?.propagation ?? 'render';
      const clickAlreadyDispatched = Boolean(opts?.triggerClickId && curEntity?.script);
      if (propagation === 'live' && changedKeys.length > 0) {
        propagateLiveVars(nodeId, nextVars, changedKeys, true, baseVars, clickAlreadyDispatched);
      } else if (propagation === 'render' && changedKeys.length > 0) {
        if (curEntity?.script) {
          // 有脚本的控件走统一 varsChanged：自身脚本按最新 vars 重渲染，并由执行器统一做反应式下游传播。
          // triggerClickId 已在上面派发 click，不再重复触发 varsChanged。
          if (!opts?.triggerClickId) {
            void executeUnifiedWidgetScript(
              nodeId,
              { kind: 'varsChanged', prevVars: baseVars, changedKeys },
              nextVars
            );
          }
        } else {
          const downstreamIds = getReactiveTargetNodeIds(edgesRef.current, nodeId).filter((dstId) =>
            Boolean(effectiveNodesRef.current[dstId]?.script)
          );
          for (const dstId of downstreamIds) {
            void executeUnifiedWidgetScript(dstId, { kind: 'render' }, undefined, 1, {
              [nodeId]: { vars: nextVars },
            });
          }
        }
      }
      if (changedKeys.length > 0 && !opts?.skipAutoRun) {
        const hasOwnAutoRun = findAutoRunButtonsForNode(curEntity).length > 0;
        if (triggerAutoRunButtonsForNode) {
          void triggerAutoRunButtonsForNode(nodeId, 0, nextVars);
        }
        if (!hasOwnAutoRun && triggerDownstreamAutoRunButtons) {
          void triggerDownstreamAutoRunButtons(nodeId, 0);
        }
      }
    },
    [executeUnifiedWidgetScript, propagateLiveVars, pushHistory, persistNodeVars, triggerAutoRunButtonsForNode, triggerDownstreamAutoRunButtons]
  );

  const handleScriptInputSubmit = useCallback(
    async (nodeId: string, inputId: string, value: string) => {
      // 无脚本节点没有 submit 回调；输入变动时 setVarsLive 已触发 autoRunOnChange，回车/失焦提交不再重复触发按钮。
      const entity = effectiveNodesRef.current[nodeId];
      if (!entity?.script) return;
      const latestVars = overlayRef.current.runtimeVars[nodeId];
      await executeUnifiedWidgetScript(nodeId, { kind: 'submit', inputId, value }, latestVars);
      // 自身 autoRun 按钮已由输入变动触发；此处只补 submit 脚本执行后的下游级联。
      if (triggerDownstreamAutoRunButtons) {
        await triggerDownstreamAutoRunButtons(nodeId, 0);
      }
    },
    [effectiveNodesRef, executeUnifiedWidgetScript, overlayRef, triggerDownstreamAutoRunButtons]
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
      setStatusLog('已刷新控件组件');
    },
    [executeUnifiedWidgetScript]
  );

  // 将当前画布状态（含本地叠加层）推送并发布到后端权威蓝图；不再只在本地清空/回退
  const handleResetNodeLocal = useCallback(
    (nodeId: string) => {
      persistCurrentBlueprint(nodeId);
    },
    [persistCurrentBlueprint]
  );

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
