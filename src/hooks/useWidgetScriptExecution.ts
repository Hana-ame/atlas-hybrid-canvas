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

export function useWidgetScriptExecution(ctx: Record<string, any>) {
  const { SELF_CID, appendNodeLogs, baseRef, edgesRef, effectiveNodes, effectiveNodesRef, overlayHydrated, overlayRef, pushHistory, renderedScriptsRef, roomStatusRef, setBase, setBusyButtonKey, setChunkSyncTick, setOverlay, setStatusLog, setTrustModalState, threeRingBounds, untrustedScriptKeys, untrustedScriptKeysRef, validateConnectionByWidgetsRef } = ctx;
  const handleRunButton = useCallback(async (nodeId: string, btn: WidgetButtonSpec) => {
    const entity = effectiveNodesRef.current[nodeId];
    if (!entity) return;
    const key = `${nodeId}:${btn.id}`;
    setBusyButtonKey(key);

    try {
      if (untrustedScriptKeysRef.current.has(`${nodeId}:${btn.id}`)) {
        setTrustModalState((s) => ({ ...s, open: true }));
        setStatusLog('该外部按钮脚本尚未获得信任授权，请先在审计弹窗中审阅');
        return;
      }
      if (btn.actionType === 'script' && btn.code) {
        const peers = buildPeerSnapshots(effectiveNodesRef.current);
        const edgesSnap = buildEdgeSnapshots(edgesRef.current);
        const res = await runInIsolatedWorker(btn.code, entity.effectiveVars, {
          selfEntity: peers[nodeId],
          peers,
          edges: edgesSnap,
        });
        if (!res.ok) {
          appendNodeLogs(nodeId, `btn:${btn.label}`, [
            ...res.logs.map((m) => ({ level: 'log' as const, message: m })),
            { level: 'error', message: res.error || '脚本运行失败' },
          ]);
          setStatusLog(`沙箱拦截/报错：${res.error}`);
          return;
        }
        if (res.logs.length > 0) {
          appendNodeLogs(
            nodeId,
            `btn:${btn.label}`,
            res.logs.map((m) => ({ level: 'log' as const, message: m }))
          );
        }
        setOverlay((prev) => {
          const nextAnnOverrides = { ...(prev.annotationOverrides ?? {}) };
          for (const op of res.annotationOps) {
            const safePatch = { ...op.patch };
            if (typeof safePatch.imageUrl === 'string' && safePatch.imageUrl.trim() && !isSafeImageUrl(safePatch.imageUrl)) {
              delete safePatch.imageUrl;
            }
            nextAnnOverrides[op.id] = {
              ...(nextAnnOverrides[op.id] ?? {}),
              ...safePatch,
            };
          }
          return {
            ...prev,
            runtimeVars: {
              ...prev.runtimeVars,
              [nodeId]: res.updatedVars,
            },
            annotationOverrides: nextAnnOverrides,
          };
        });
        const touchedLayoutOrStyle = ['x', 'y', 'pos', 'width', 'height', 'title', 'color', 'type', 'category'].some(
          (k) => k in res.updatedVars
        );
        if (res.annotationOps.length > 0 || touchedLayoutOrStyle) {
          setChunkSyncTick((t) => t + 1);
        }
        const freshOverrides = { [nodeId]: { vars: res.updatedVars } };
        const notifiedIds = new Set<string>();
        const fanoutTasks: Array<Promise<void>> = [];
        // 与统一脚本路径一致：按 targetId + event 归并，避免同一脚本被并发执行后覆盖彼此结果
        const mergedEmits = new Map<string, { targetId: string; event: string; payloads: unknown[] }>();
        for (const em of res.emitOps) {
          const targets =
            em.targetId === '*'
              ? Object.values(effectiveNodesRef.current)
                  .filter((n) => n.id !== nodeId && Boolean(n.script))
                  .map((n) => n.id)
              : [em.targetId];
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
          const payload = payloads.length === 1 ? payloads[0] : payloads;
          fanoutTasks.push(
            executeUnifiedWidgetScriptRef.current(
              tid,
              { kind: 'message', event, payload, fromId: nodeId, fromTitle: entity.title },
              undefined,
              1,
              freshOverrides
            )
          );
        }
        const downstreamIds = getReactiveTargetNodeIds(
          edgesRef.current,
          nodeId,
          notifiedIds
        ).filter((dstId) => Boolean(effectiveNodesRef.current[dstId]?.script));
        for (const dstId of downstreamIds) {
          fanoutTasks.push(
            executeUnifiedWidgetScriptRef.current(dstId, { kind: 'render' }, undefined, 1, freshOverrides)
          );
        }
        if (fanoutTasks.length > 0) {
          await Promise.all(fanoutTasks);
        }
        setStatusLog(res.logs.length > 0 ? `Worker 输出：${res.logs.join(' | ')}` : `已更新本地 vars (${entity.title})`);
      } else if (btn.actionType === 'proxy_http' && btn.proxyUrl) {
        const data = await executeHttpButtonAction(btn);
        setOverlay((prev) => ({
          ...prev,
          runtimeVars: {
            ...prev.runtimeVars,
            [nodeId]: {
              ...(prev.runtimeVars[nodeId] ?? {}),
              lastHttpStatus: data.ok ? data.status ?? 200 : data.error ?? 'error',
              ...(data.responseBody !== undefined ? { lastHttpResponse: data.responseBody } : {}),
            },
          },
        }));
        setStatusLog(
          data.ok
            ? `${data.usedProxy ? '服务端代理' : '直连'}请求成功 (HTTP ${data.status})`
            : `${data.usedProxy ? '代理' : '直连'}请求失败：${data.error}`
        );
      }
    } finally {
      setBusyButtonKey(null);
    }
  }, []);


  const buildPeerSnapshots = useCallback(
    (
      sourceNodes: Record<string, EffectiveBlueprintNode>,
      overrides?: Record<string, Partial<PeerWidgetSnapshot>>
    ): Record<string, PeerWidgetSnapshot> => {
      const peers: Record<string, PeerWidgetSnapshot> = {};
      for (const n of Object.values(sourceNodes)) {
        const ov = overrides?.[n.id];
        peers[n.id] = {
          id: n.id,
          title: ov?.title ?? n.title,
          label: ov?.label ?? ov?.title ?? n.title,
          body: ov?.body ?? n.body ?? '',
          x: ov?.x ?? n.x,
          y: ov?.y ?? n.y,
          width: ov?.width ?? n.width,
          height: ov?.height ?? n.height,
          color: ov?.color ?? n.color,
          vars: ov?.vars ? { ...ov.vars } : { ...n.effectiveVars },
        };
      }
      return peers;
    },
    []
  );

  const buildEdgeSnapshots = useCallback(
    (edgeMap: Record<string, BlueprintEdge>): EdgeSnapshot[] => {
      const rtMap = overlayRef.current.edgeRuntime ?? {};
      return Object.values(edgeMap).map((e) => {
        const rt = rtMap[e.id];
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: e.sourceHandle,
          targetHandle: e.targetHandle,
          label: rt?.tag !== undefined ? rt.tag : e.label,
          color: rt?.color !== undefined && rt.color !== '' ? rt.color : e.color,
          dashed: rt?.dashed !== undefined ? rt.dashed : e.dashed,
          name: rt?.name,
          width: rt?.width,
          msg: rt?.msg,
          flag: rt?.flag,
          seq: rt?.seq,
        };
      });
    },
    []
  );

  // 统一脚本调度器：支持 render / click / submit / message，递归处理 widgets.create/connect/remove 与 emit/broadcast/emitDownstream，并自动刷新下游连线控件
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
      if (untrustedScriptKeysRef.current.has(`${nodeId}:__script__`)) {
        if (trigger.kind !== 'render') {
          setTrustModalState((s) => ({ ...s, open: true }));
          setStatusLog('该外部控件脚本处于安全只读锁定态，请先审阅信任');
        }
        return;
      }

      const activeEdges = edgesOverride ?? edgesRef.current;
      const peers = buildPeerSnapshots(effectiveNodesRef.current, peerOverrides);
      const edgesSnap = buildEdgeSnapshots(activeEdges);
      const selfEntity = peers[nodeId];
      const inputVars = overrideVars ?? entity.effectiveVars;
      const res = await runInIsolatedWorker(entity.script, inputVars, {
        selfEntity,
        peers,
        edges: edgesSnap,
        trigger,
      });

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

      // 1) 更新自身 runtimeVars、画板背景注释覆盖与边通道寄存器（edgeRuntime）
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
            [nodeId]: res.updatedVars,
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

      const touchedLayout = ['x', 'y', 'pos', 'width', 'height'].some((k) => k in res.updatedVars);
      if (res.annotationOps.length > 0 || res.widgetOps.length > 0 || touchedLayout) {
        setChunkSyncTick((t) => t + 1);
      }

      // 新建的带脚本子控件并发跑一次 render，注入真实标题/坐标/尺寸与最新连线快照
      if (newlyCreatedScripts.length > 0) {
        const freshEdgesSnap = buildEdgeSnapshots(createdEdges);
        await Promise.all(
          newlyCreatedScripts.map(async (child) => {
            const childRes = await runInIsolatedWorker(child.script, child.vars, {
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
        [nodeId]: { ...(peerOverrides?.[nodeId] ?? {}), vars: res.updatedVars },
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
        const targets =
          em.targetId === '*'
            ? Object.values(effectiveNodesRef.current)
                .filter((n) => n.id !== nodeId && Boolean(n.script))
                .map((n) => n.id)
            : [em.targetId];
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
      const semProp = computeSemanticPropagation(nodeId, res.updatedVars, effectiveNodesRef.current, createdEdges);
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
        setOverlay((prev) => ({
          ...prev,
          runtimeVars: {
            ...prev.runtimeVars,
            ...changedTargetVars,
          },
        }));
      }

      // 4) 下游联动刷新（含语义端口变更引发的多跳传播，depth < 6 防环路）
      const reactiveCandidates = new Set<string>(semanticDownstreamIds);
      if (trigger.kind !== 'render' && res.edgeOps.length === 0) {
        for (const dstId of getReactiveTargetNodeIds(createdEdges, nodeId, notifiedIds)) {
          reactiveCandidates.add(dstId);
        }
      }
      const downstreamIds = Array.from(reactiveCandidates).filter(
        (dstId) => dstId !== nodeId && !notifiedIds.has(dstId) && Boolean(effectiveNodesRef.current[dstId]?.script)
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
  executeUnifiedWidgetScriptRef.current = executeUnifiedWidgetScript;

  // 初始化所有带 script 的控件：严格等待 IndexedDB 恢复完成后再首次渲染，避免恢复覆盖冲掉首帧 vars.contents
  useEffect(() => {
    if (!overlayHydrated) return;
    const preloadBox = threeRingBounds.domPreloadBounds;
    for (const node of Object.values(effectiveNodes)) {
      if (!node.script || Array.isArray(node.effectiveVars?.contents) || renderedScriptsRef.current.has(node.id)) {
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
  }, [overlayHydrated, effectiveNodes, threeRingBounds, executeUnifiedWidgetScript, untrustedScriptKeys]);

  const handleRunScriptClick = useCallback(
    async (nodeId: string, buttonId: string) => {
      const key = `${nodeId}:script:${buttonId}`;
      setBusyButtonKey(key);
      try {
        await executeUnifiedWidgetScript(nodeId, { kind: 'click', buttonId });
      } finally {
        setBusyButtonKey(null);
      }
    },
    [executeUnifiedWidgetScript]
  );

  const livePropagateTimersRef = useRef<Record<string, number>>({});

  const propagateLiveVars = useCallback(
    (nodeId: string, nextVars: Record<string, unknown>, changedKeys: string[], immediate = false) => {
      const runNow = () => {
        const activeEdges = { ...edgesRef.current };
        const sem = computeSemanticPropagation(nodeId, nextVars, effectiveNodesRef.current, activeEdges);
        const changedEdgeIds = Object.keys(sem.edgeNames).filter(
          (eid) => activeEdges[eid] && activeEdges[eid].name !== sem.edgeNames[eid]
        );
        if (changedEdgeIds.length > 0) {
          for (const eid of changedEdgeIds) {
            activeEdges[eid] = { ...activeEdges[eid], name: sem.edgeNames[eid] };
          }
          edgesRef.current = activeEdges;
          setBase((prev) => {
            const nextEdges = { ...prev.edges };
            for (const eid of changedEdgeIds) {
              if (nextEdges[eid]) nextEdges[eid] = { ...nextEdges[eid], name: sem.edgeNames[eid] };
            }
            return { ...prev, edges: nextEdges };
          });
        }

        const mergedTargetVars: Record<string, Record<string, unknown>> = {};
        for (const [tid, patch] of Object.entries(sem.targetVarPatches)) {
          const cur = overlayRef.current.runtimeVars[tid] ?? effectiveNodesRef.current[tid]?.effectiveVars ?? {};
          mergedTargetVars[tid] = { ...cur, ...patch };
        }
        if (Object.keys(mergedTargetVars).length > 0) {
          setOverlay((prev) => ({
            ...prev,
            runtimeVars: { ...prev.runtimeVars, ...mergedTargetVars },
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
            activeEdges
          );
        }

        const downstreamIds = new Set<string>([
          ...Object.keys(mergedTargetVars),
          ...getReactiveTargetNodeIds(activeEdges, nodeId),
        ]);
        for (const dstId of downstreamIds) {
          if (dstId === nodeId) continue;
          if (effectiveNodesRef.current[dstId]?.script) {
            void executeUnifiedWidgetScript(
              dstId,
              { kind: 'render' },
              mergedTargetVars[dstId],
              1,
              { [nodeId]: { vars: nextVars } },
              activeEdges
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
        runNow();
        return;
      }

      if (!livePropagateTimersRef.current[nodeId]) {
        runNow();
        livePropagateTimersRef.current[nodeId] = window.setTimeout(() => {
          delete livePropagateTimersRef.current[nodeId];
        }, 45);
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
      if (prevEntity?.script) {
        void executeUnifiedWidgetScript(
          nodeId,
          { kind: 'varsChanged', prevVars, changedKeys: [bindX, bindY] },
          nextVars
        );
      }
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

  return { handleRunButton, handleRunScriptClick, handleScriptInputChange, handleSliderChange, handleSliderCommit, handlePad2DChange, handlePad2DCommit, handleImageButtonTrigger, handleBatchUpdateRuntimeVars, handleScriptInputSubmit, handleToggleLock, handleRunScriptRefresh, handleResetNodeLocal };
}
