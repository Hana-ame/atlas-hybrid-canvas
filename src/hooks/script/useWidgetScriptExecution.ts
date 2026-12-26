import { isSafeImageUrl } from '../../core/media/mediaHelper';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { buildEdgeRuntimeSnapshots, buildPeerWidgetSnapshots, computeSemanticPropagation } from '../../core/graph/widgetScriptGraph';
import { getReactiveTargetNodeIds } from '../../core/graph/edgeGraph';
import { isNodeOutputPinned, markTaskNodesStale, planReactivePropagation } from '../../core/graph/reactiveGraph';
import { findNonOverlappingPosition, type RectBox } from '../../core/graph/placement';
import { isBoxIntersecting } from '../../canvas-engine/spatial/viewportCulling';
import type {
  EdgeSnapshot,
  PeerWidgetSnapshot,
  ScriptTriggerEvent,
} from '../../core/scriptSandbox';
import { getClientAuthCapabilities } from '../../core/runtime/runtimeConfig';
import { runUnifiedScript } from '../../core/runtime/backendScriptClient';
import { evaluateZoneAccess } from '../../core/graph/zonePermissions';
import { canDeliverMessageToCard } from '../../core/graph/messageScope';
import { hasDeclaredContents, resolveNodeContents } from '../../core/nodeContents';
import {
  type BlueprintEdge,
  type BlueprintNode,
  type EffectiveBlueprintNode,
  type WidgetButtonSpec,
} from '../../core/types';
import type { CanvasScriptExecutionCtx } from '../canvas/canvasCtx';
import { useWidgetButtonRunner, type ExecuteUnifiedWidgetScriptFn } from './useWidgetButtonRunner';
import { useWidgetLiveInteractions } from './useWidgetLiveInteractions';
import type { CanvasNodeActions } from '../../core/runtime/canvasNodeActions';

/** 在统一组件声明（含同行数组嵌套）里按按钮编号查找按钮块，读取它自带的代码或 /fn 内置函数。 */
function findDeclaredButtonBlock(rawContents: unknown, buttonId: string): Record<string, unknown> | null {
  if (!Array.isArray(rawContents)) return null;
  for (const item of rawContents) {
    if (Array.isArray(item)) {
      const nested = findDeclaredButtonBlock(item, buttonId);
      if (nested) return nested;
      continue;
    }
    if (item && typeof item === 'object') {
      const block = item as Record<string, unknown>;
      if (block.type === 'button' && block.id === buttonId) return block;
    }
  }
  return null;
}

/** 声明式组件是唯一真相：已声明 defaultVars.contents 的节点，脚本返回的 contents 不再落盘覆盖。 */
function stripRuntimeContentsIfDeclared(entity: EffectiveBlueprintNode, vars: Record<string, unknown>): Record<string, unknown> {
  if (!hasDeclaredContents(entity) || !('contents' in vars)) return vars;
  const next = { ...vars };
  delete next.contents;
  return next;
}

export function useWidgetScriptExecution(ctx: CanvasScriptExecutionCtx) {
  const { SELF_CID, appendNodeLogs, baseRef, edgesRef, effectiveNodes, effectiveNodesRef, overlayHydrated, overlayRef, pushHistory, renderedScriptsRef, roomStatusRef, setBase, setBusyButtonKey, setChunkSyncTick, setOverlay, setStatusLog, threeRingBounds, validateConnectionByWidgetsRef } = ctx;
  const executeUnifiedWidgetScriptRef = useRef<ExecuteUnifiedWidgetScriptFn>(async () => {});
  const scriptRunSeqRef = useRef<Record<string, number>>({});

  const buildPeerSnapshots = useCallback(
    (
      sourceNodes: Record<string, EffectiveBlueprintNode>,
      overrides?: Record<string, Partial<PeerWidgetSnapshot>>
    ): Record<string, PeerWidgetSnapshot> => buildPeerWidgetSnapshots(sourceNodes, overrides),
    []
  );

  const buildEdgeSnapshots = useCallback(
    (edgeMap: Record<string, BlueprintEdge>): EdgeSnapshot[] =>
      buildEdgeRuntimeSnapshots(edgeMap, overlayRef.current.edgeRuntime),
    []
  );

  // 控件脚本调度器：支持 render / click / submit / message，递归处理 widgets.create/connect/remove 与 emit/broadcast/emitDownstream，并自动刷新下游连线控件
  const { handleRunButton, triggerAutoRunButtonsForNode, triggerDownstreamAutoRunButtons } = useWidgetButtonRunner(ctx, executeUnifiedWidgetScriptRef, buildPeerSnapshots, buildEdgeSnapshots);

  const executeUnifiedWidgetScript = useCallback(
    async (
      nodeId: string,
      trigger: ScriptTriggerEvent,
      overrideVars?: Record<string, unknown>,
      depth = 0,
      peerOverrides?: Record<string, Partial<PeerWidgetSnapshot>>,
      edgesOverride?: Record<string, BlueprintEdge>
    ) => {
      // 断环器：自由拓扑下允许存在环，递归超过 5 层（depth > 4）时立即中止并在通知位提示，防止无限递归。
      if (depth > 4) {
        setStatusLog(`事件链已连续传导 5 层，为避免环路无限递归已中止（最后一次触发：${effectiveNodesRef.current[nodeId]?.title ?? nodeId}）`);
        return;
      }
      const entity = effectiveNodesRef.current[nodeId];
      if (!entity || !entity.script) return;
      // 跨卡消息作用域兜底：只有自身或存在对应输入连线的目标卡片才能收到 message 触发
      if (
        trigger.kind === 'message' &&
        trigger.fromId &&
        !canDeliverMessageToCard({
          fromId: trigger.fromId,
          targetId: nodeId,
          edges: Object.values(edgesOverride ?? edgesRef.current),
          targetNode: entity,
        })
      ) {
        return;
      }
      if (isNodeOutputPinned(entity) && (trigger.kind === 'render' || trigger.kind === 'message')) return;
      if (entity.stale && trigger.kind !== 'render') {
        setBase((prev) => {
          const cur = prev.nodes[nodeId];
          if (!cur || !cur.stale) return prev;
          return { ...prev, nodes: { ...prev.nodes, [nodeId]: { ...cur, stale: false } } };
        });
      }
      if (!getClientAuthCapabilities().canRunScripts) {
        if (trigger.kind !== 'render') {
          setStatusLog('当前为只读游客模式，无法运行卡片脚本（请前往 /auth 兑换成员凭证，或直接使用 Git Proxy 互动）');
        }
        return;
      }

      const activeEdges = edgesOverride ?? edgesRef.current;
      const peers = buildPeerSnapshots(effectiveNodesRef.current, peerOverrides);
      const edgesSnap = buildEdgeSnapshots(activeEdges);
      const selfEntity = peers[nodeId];
      const inputVars = overrideVars ?? overlayRef.current.runtimeVars[nodeId] ?? entity.effectiveVars;
      const fnPath = inputVars.fnPath ?? entity.effectiveVars?.fnPath;
      const runSeq = (scriptRunSeqRef.current[nodeId] ?? 0) + 1;
      scriptRunSeqRef.current[nodeId] = runSeq;
      const res = await runUnifiedScript({
        code: entity.script,
        nodeId,
        vars: inputVars,
        selfEntity,
        peers,
        edges: edgesSnap,
        trigger,
        fnPath,
      });
      // 实时输入可能连续发出多次 varsChanged；只允许最后一次的结果落盘，避免旧响应覆盖新 vars / onChange 派生值。
      if ((trigger.kind === 'render' || trigger.kind === 'varsChanged') && scriptRunSeqRef.current[nodeId] !== runSeq) {
        return;
      }

      const triggerTag =
        trigger.kind === 'click'
          ? `click:${trigger.buttonId}`
          : trigger.kind === 'submit'
            ? `submit:${trigger.inputId}`
            : trigger.kind === 'message'
              ? `msg:${trigger.event}`
              : trigger.kind === 'varsChanged'
                ? `var:${trigger.changedKeys.join(',')}`
                : trigger.kind;
      if (!res.ok) {
        appendNodeLogs(nodeId, triggerTag, [
          ...res.logs.map((m) => ({ level: 'log' as const, message: m })),
          { level: 'error', message: res.error || '脚本运行失败' },
        ]);
        setStatusLog(`脚本错误 (${entity.title})：${res.error}`);
        return;
      }
      if (res.logs.length > 0) {
        appendNodeLogs(
          nodeId,
          triggerTag,
          res.logs.map((m) => ({ level: 'log' as const, message: m }))
        );
      }
      const updatedVars = stripRuntimeContentsIfDeclared(entity, res.updatedVars);

      // 1) 更新自身 runtimeVars、画板背景注释覆盖与边通道寄存器（edgeRuntime）
      // 同步刷新 overlayRef.current：同一事件循环里紧随其后的读取（如 submit 后的下游 autoRun）必须拿到最新 vars，
      // 不能等 React 异步 setOverlay 渲染提交。
      overlayRef.current = {
        ...overlayRef.current,
        runtimeVars: {
          ...overlayRef.current.runtimeVars,
          [nodeId]: updatedVars,
        },
      };
      setOverlay((prev) => {
        const nextAnnOverrides = { ...(prev.annotationOverrides ?? {}) };
        for (const op of res.annotationOps) {
          const safePatch = { ...op.patch };
          if (typeof safePatch.imageUrl === 'string' && safePatch.imageUrl.trim() && !isSafeImageUrl(safePatch.imageUrl)) {
            delete safePatch.imageUrl;
          }
          nextAnnOverrides[op.id] = { ...(nextAnnOverrides[op.id] ?? {}), ...safePatch };
        }
        const nextEdgeRuntime = { ...(prev.edgeRuntime ?? {}) };
        for (const eop of res.edgeOps) {
          const cur = nextEdgeRuntime[eop.edgeId] ?? {};
          nextEdgeRuntime[eop.edgeId] = {
            ...cur,
            msg: eop.msg,
            flag: eop.flag,
            seq: (cur.seq ?? 0) + (eop.bumpSeq ? 1 : 0),
            updatedAt: Date.now(),
            ...(eop.tag !== undefined ? { tag: eop.tag } : {}),
            ...(eop.name !== undefined ? { name: eop.name } : {}),
            ...(eop.dashed !== undefined ? { dashed: eop.dashed } : {}),
            ...(eop.color !== undefined ? { color: eop.color } : {}),
            ...(eop.width !== undefined ? { width: eop.width } : {}),
          };
        }
        return {
          ...prev,
          runtimeVars: {
            ...prev.runtimeVars,
            [nodeId]: updatedVars,
          },
          annotationOverrides: nextAnnOverrides,
          edgeRuntime: nextEdgeRuntime,
        };
      });

      // 2) 处理 widgets.create / connect / remove 指令（先对脚本发起的 connect 执行控件自主 onValidateConnect 校验）
      const approvedConnectOps = new Set<number>();
      for (let i = 0; i < res.widgetOps.length; i++) {
        const op = res.widgetOps[i];
        if (op.op === 'connect') {
          const check = await validateConnectionByWidgetsRef.current(
            op.fromId,
            op.toId,
            'out-1',
            'in-1',
            activeEdges
          );
          if (check.ok) {
            approvedConnectOps.add(i);
          } else {
            setStatusLog(check.reason || '目标控件拒绝了脚本连线');
          }
        }
      }
      const newlyCreatedScripts: Array<{
        id: string;
        title: string;
        body: string;
        x: number;
        y: number;
        width: number;
        height: number;
        color: string;
        vars: Record<string, unknown>;
        script: string;
      }> = [];
      const createdEdges: Record<string, BlueprintEdge> = { ...activeEdges };
      if (res.widgetOps.length > 0) {
        const occupiedBoxes: RectBox[] = Object.values(effectiveNodesRef.current).map((n) => ({
          x: n.x,
          y: n.y,
          width: n.width,
          height: n.height,
        }));
        const batchNodesToAdd: BlueprintNode[] = [];
        const batchEdgesToAdd: BlueprintEdge[] = [];
        const batchNodeIdsToRemove = new Set<string>();
        const nowTs = Date.now();

        for (let opIdx = 0; opIdx < res.widgetOps.length; opIdx++) {
          const op = res.widgetOps[opIdx];
          if (op.op === 'create') {
            const placed = findNonOverlappingPosition(
              { x: op.x, y: op.y, width: op.width, height: op.height },
              occupiedBoxes,
              { gap: 20 }
            );
            occupiedBoxes.push({ x: placed.x, y: placed.y, width: op.width, height: op.height });
            const newNode: BlueprintNode = {
              id: op.id,
              x: placed.x,
              y: placed.y,
              width: op.width,
              height: op.height,
              title: op.title,
              body: op.body || '',
              category: op.category || '子控件',
              color: op.color,
              script: op.script,
              defaultVars: op.vars || {},
              rev: 1,
              cid: SELF_CID,
            };
            batchNodesToAdd.push(newNode);
            if (op.script) {
              newlyCreatedScripts.push({
                id: op.id,
                title: op.title,
                body: op.body || '',
                x: placed.x,
                y: placed.y,
                width: op.width,
                height: op.height,
                color: op.color,
                vars: op.vars || {},
                script: op.script,
              });
            }
            if (op.connect) {
              const eid = `edge-${nodeId}-${op.id}-${nowTs}-${opIdx}`;
              const createdEdge: BlueprintEdge = {
                id: eid,
                source: nodeId,
                target: op.id,
                sourceHandle: 'out-1',
                targetHandle: 'in-1',
                label: typeof op.connect === 'string' ? op.connect : undefined,
                color: op.color,
                rev: 1,
                cid: SELF_CID,
              };
              batchEdgesToAdd.push(createdEdge);
              createdEdges[eid] = createdEdge;
            }
          } else if (op.op === 'connect') {
            if (!approvedConnectOps.has(opIdx)) continue;
            const eid = `edge-${op.fromId}-${op.toId}-${nowTs}-${opIdx}`;
            const createdEdge: BlueprintEdge = {
              id: eid,
              source: op.fromId,
              target: op.toId,
              sourceHandle: 'out-1',
              targetHandle: 'in-1',
              label: op.label,
              color: '#2563EB',
              rev: 1,
              cid: SELF_CID,
            };
            batchEdgesToAdd.push(createdEdge);
            createdEdges[eid] = createdEdge;
          } else if (op.op === 'remove') {
            batchNodeIdsToRemove.add(op.id);
            for (const [eid, e] of Object.entries(createdEdges)) {
              if (e.source === op.id || e.target === op.id) delete createdEdges[eid];
            }
          }
        }

        for (const child of newlyCreatedScripts) {
          renderedScriptsRef.current.add(child.id);
        }
        setBase((prev) => {
          const nextNodes = { ...prev.nodes };
          const nextEdges = { ...prev.edges };
          for (const n of batchNodesToAdd) nextNodes[n.id] = n;
          for (const e of batchEdgesToAdd) nextEdges[e.id] = e;
          for (const rid of batchNodeIdsToRemove) {
            delete nextNodes[rid];
            for (const [eid, e] of Object.entries(nextEdges)) {
              if (e.source === rid || e.target === rid) delete nextEdges[eid];
            }
          }
          return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
        });
      }

      const touchedLayout = ['x', 'y', 'pos', 'width', 'height'].some((k) => k in updatedVars);
      if (res.annotationOps.length > 0 || res.widgetOps.length > 0 || touchedLayout) {
        setChunkSyncTick((t) => t + 1);
      }

      // 新建的带脚本子控件并发跑一次 render，注入真实标题/坐标/尺寸与最新连线快照
      if (newlyCreatedScripts.length > 0) {
        const freshEdgesSnap = buildEdgeSnapshots(createdEdges);
        await Promise.all(
          newlyCreatedScripts.map(async (child) => {
            const childRes = await runUnifiedScript({
              code: child.script,
              nodeId: child.id,
              vars: child.vars,
              selfEntity: {
                id: child.id,
                title: child.title,
                label: child.title,
                body: child.body,
                x: child.x,
                y: child.y,
                width: child.width,
                height: child.height,
                color: child.color,
                vars: child.vars,
              },
              peers,
              edges: freshEdgesSnap,
              trigger: { kind: 'render' },
            });
            if (childRes.ok) {
              setOverlay((prev) => ({
                ...prev,
                runtimeVars: { ...prev.runtimeVars, [child.id]: childRes.updatedVars },
              }));
            }
          })
        );
      }

      const nextPeerOverrides: Record<string, Partial<PeerWidgetSnapshot>> = {
        ...(peerOverrides ?? {}),
        [nodeId]: { ...(peerOverrides?.[nodeId] ?? {}), vars: updatedVars },
      };

      // 3) 处理跨控件 emit / broadcast / emitDownstream 事件投递（扇出目标通过 Promise.all 并发同时驱动）
      // 注意：同一目标可能被多条 emitOp 命中（脚本 emit 两次、或 broadcast 与 emitDownstream 重叠、
      // 或多条边指向同一 target）。串行版是逐个 await 的独立执行；并发后若不去重，同一脚本会被
      // 多个 Worker 同时跑，各自拿同一份 inputVars，最后由 setOverlay 的后写者覆盖前写者 —— 丢更新。
      // 因此按 targetId + event 归并，同目标同事件的载荷合并成一次投递。
      const notifiedIds = new Set<string>();
      const emitTasks: Array<Promise<void>> = [];
      const mergedEmits = new Map<string, { targetId: string; event: string; payloads: unknown[] }>();
      for (const em of res.emitOps) {
        // 作用域过滤：显式目标必须是自身或「有对应输入连线」的卡片；广播只送达已连线的下游脚本卡片
        const targets =
          em.targetId === '*'
            ? Object.values(effectiveNodesRef.current)
                .filter(
                  (n) =>
                    n.id !== nodeId &&
                    Boolean(n.script) &&
                    canDeliverMessageToCard({
                      fromId: nodeId,
                      targetId: n.id,
                      edges: Object.values(createdEdges),
                      targetNode: n,
                    })
                )
                .map((n) => n.id)
            : canDeliverMessageToCard({
                  fromId: nodeId,
                  targetId: em.targetId,
                  edges: Object.values(createdEdges),
                  targetNode: effectiveNodesRef.current[em.targetId],
                })
              ? [em.targetId]
              : [];
        for (const tid of targets) {
          notifiedIds.add(tid);
          const key = `${tid}\u0000${em.event}`;
          const bucket = mergedEmits.get(key);
          if (bucket) {
            bucket.payloads.push(em.payload);
          } else {
            mergedEmits.set(key, { targetId: tid, event: em.event, payloads: [em.payload] });
          }
        }
      }
      for (const { targetId: tid, event, payloads } of mergedEmits.values()) {
        // 单条载荷保持原样传入，多载荷包成数组，接收方无需区分正常/合并两种情况
        const payload = payloads.length === 1 ? payloads[0] : payloads;
        emitTasks.push(
          executeUnifiedWidgetScript(
            tid,
            {
              kind: 'message',
              event,
              payload,
              fromId: nodeId,
              fromTitle: entity.title,
            },
            undefined,
            depth + 1,
            nextPeerOverrides,
            createdEdges
          )
        );
      }
      if (emitTasks.length > 0) {
        await Promise.all(emitTasks);
      }

      // 3.5) 语义端口数据驱动传播：出口同名变量 -> edge.name -> 下游入口同名变量（支持 Fan-Out / Fan-In 与多跳）
      const semanticDownstreamIds = new Set<string>();
      const semProp = computeSemanticPropagation(nodeId, updatedVars, effectiveNodesRef.current, createdEdges);
      const changedEdgeNameIds = Object.keys(semProp.edgeNames).filter(
        (eid) => createdEdges[eid] && createdEdges[eid].name !== semProp.edgeNames[eid]
      );
      const changedTargetVars: Record<string, Record<string, unknown>> = {};
      for (const [tid, patch] of Object.entries(semProp.targetVarPatches)) {
        const curVars = overlayRef.current.runtimeVars[tid] ?? effectiveNodesRef.current[tid]?.effectiveVars ?? {};
        let diff = false;
        for (const [k, v] of Object.entries(patch)) {
          if (JSON.stringify(curVars[k]) !== JSON.stringify(v)) {
            diff = true;
            break;
          }
        }
        if (diff) {
          changedTargetVars[tid] = { ...curVars, ...patch };
          semanticDownstreamIds.add(tid);
        }
      }

      if (changedEdgeNameIds.length > 0) {
        for (const eid of changedEdgeNameIds) {
          createdEdges[eid] = { ...createdEdges[eid], name: semProp.edgeNames[eid] };
        }
        edgesRef.current = createdEdges;
        setBase((prev) => {
          const nextEdges = { ...prev.edges };
          let mutated = false;
          for (const eid of changedEdgeNameIds) {
            if (nextEdges[eid]) {
              nextEdges[eid] = { ...nextEdges[eid], name: semProp.edgeNames[eid] };
              mutated = true;
            }
          }
          return mutated ? { ...prev, edges: nextEdges } : prev;
        });
      }

      if (Object.keys(changedTargetVars).length > 0) {
        overlayRef.current = {
          ...overlayRef.current,
          runtimeVars: {
            ...overlayRef.current.runtimeVars,
            ...changedTargetVars,
          },
        };
        setOverlay((prev) => ({
          ...prev,
          runtimeVars: {
            ...prev.runtimeVars,
            ...changedTargetVars,
          },
        }));
      }

      // 4) 下游联动刷新（接入 v158/v159 统一反应式计算图：task 节点仅标 stale 不自动重跑，pinned 节点阻断穿透，遇环中止）
      const reactivePlan = planReactivePropagation(effectiveNodesRef.current, createdEdges, nodeId);
      if (reactivePlan.cycleDetected) {
        setStatusLog(`检测到节点 ${entity.title || nodeId} 下游存在环路，已自动中止反应式传播`);
        return;
      }
      if (reactivePlan.staleNodeIds.length > 0) {
        setBase((prev) => {
          const nextNodes = markTaskNodesStale(prev.nodes, reactivePlan.staleNodeIds);
          return nextNodes === prev.nodes ? prev : { ...prev, nodes: nextNodes };
        });
      }
      const blockedSet = new Set<string>([...reactivePlan.staleNodeIds, ...reactivePlan.blockedByPinIds]);
      const reactiveCandidates = new Set<string>(semanticDownstreamIds);
      if (trigger.kind !== 'render' && res.edgeOps.length === 0) {
        for (const dstId of getReactiveTargetNodeIds(createdEdges, nodeId, notifiedIds)) {
          reactiveCandidates.add(dstId);
        }
      }
      const downstreamIds = Array.from(reactiveCandidates).filter(
        (dstId) =>
          dstId !== nodeId &&
          !notifiedIds.has(dstId) &&
          !blockedSet.has(dstId) &&
          Boolean(effectiveNodesRef.current[dstId]?.script)
      );
      if (downstreamIds.length > 0 && depth < 6) {
        await Promise.all(
          downstreamIds.map((dstId) =>
            executeUnifiedWidgetScript(
              dstId,
              { kind: 'render' },
              changedTargetVars[dstId],
              depth + 1,
              nextPeerOverrides,
              createdEdges
            )
          )
        );
      }
    },
    [buildEdgeSnapshots, buildPeerSnapshots, appendNodeLogs]
  );

  // 初始化所有带统一脚本的控件：严格等待本地叠加层恢复完成后再首次渲染，避免恢复覆盖冲掉首帧运行时变量
  useEffect(() => {
    if (!overlayHydrated) return;
    const preloadBox = threeRingBounds.domPreloadBounds;
    for (const node of Object.values(effectiveNodes)) {
      if (!node.script || renderedScriptsRef.current.has(node.id)) {
        continue;
      }
      const nodeBox = {
        minX: node.x,
        minY: node.y,
        maxX: node.x + node.width,
        maxY: node.y + node.height,
      };
      if (!isBoxIntersecting(nodeBox, preloadBox)) continue;
      renderedScriptsRef.current.add(node.id);
      void executeUnifiedWidgetScript(node.id, { kind: 'render' });
    }
  }, [overlayHydrated, effectiveNodes, threeRingBounds, executeUnifiedWidgetScript]);

  const handleRunScriptClick = useCallback(
    async (nodeId: string, buttonId: string) => {
      const entity = effectiveNodesRef.current[nodeId];
      if (!entity) return;
      const block = findDeclaredButtonBlock(resolveNodeContents(entity), buttonId);
      const fnPath = typeof block?.fnPath === 'string' ? block.fnPath.trim() : '';
      const proxyUrl = typeof block?.proxyUrl === 'string' ? block.proxyUrl.trim() : '';
      const label = typeof block?.label === 'string' && block.label ? block.label : buttonId;
      const variant = block?.variant as WidgetButtonSpec['variant'];
      // 1) 声明式按钮直连 /fn
      if (fnPath) {
        await handleRunButton(nodeId, {
          id: buttonId,
          label,
          variant,
          actionType: 'script',
          fnPath,
        });
        return;
      }
      // 2) 旧版 proxy_http 按钮归一化后的兼容动作
      if (proxyUrl) {
        await handleRunButton(nodeId, {
          id: buttonId,
          label,
          variant,
          actionType: 'proxy_http',
          proxyUrl,
          proxyMethod: block?.proxyMethod === 'POST' ? 'POST' : 'GET',
          proxyBody: typeof block?.proxyBody === 'string' ? block.proxyBody : undefined,
          useProxy: block?.useProxy !== false,
        });
        return;
      }
      // 3) 按钮没有单独 /fn 时，统一交给节点脚本的 on(buttonId) 处理
      if (entity.script) {
        const key = `${nodeId}:script:${buttonId}`;
        setBusyButtonKey(key);
        try {
          await executeUnifiedWidgetScript(nodeId, { kind: 'click', buttonId });
        } finally {
          setBusyButtonKey(null);
        }
      }
    },
    [executeUnifiedWidgetScript, handleRunButton]
  );

  executeUnifiedWidgetScriptRef.current = executeUnifiedWidgetScript;

  const {
    setVarsLive,
    commitVars,
    handleScriptInputSubmit,
    commitInteractiveNodePatches,
    handleToggleLock,
    handleToggleDataLock,
    handleRunScriptRefresh,
    handleResetNodeLocal,
  } = useWidgetLiveInteractions(ctx, executeUnifiedWidgetScript, triggerDownstreamAutoRunButtons, triggerAutoRunButtonsForNode);

  const handlePatchContents = useCallback(
    (nodeId: string, nextContents: import('../../core/types').ContentFlowItem[]) => {
      const cur = effectiveNodesRef.current[nodeId];
      if (!cur) return;
      pushHistory();
      commitInteractiveNodePatches({
        [nodeId]: {
          defaultVars: {
            ...(cur.defaultVars ?? {}),
            contents: nextContents,
          },
        },
      });
      setChunkSyncTick((t) => t + 1);
    },
    [commitInteractiveNodePatches, effectiveNodesRef, pushHistory, setChunkSyncTick]
  );

  const nodeActions = useMemo<CanvasNodeActions>(
    () => ({
      setVarsLive,
      commitVars,
      triggerClick: handleRunScriptClick,
      submitInput: handleScriptInputSubmit,
      patchContents: handlePatchContents,
    }),
    [setVarsLive, commitVars, handleRunScriptClick, handleScriptInputSubmit, handlePatchContents]
  );

  return { handleRunButton, nodeActions, handleToggleLock, handleToggleDataLock, handleRunScriptRefresh, handleResetNodeLocal, executeUnifiedWidgetScript, buildPeerSnapshots, buildEdgeSnapshots, commitInteractiveNodePatches };
}
