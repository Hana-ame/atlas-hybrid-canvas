/**
 * @file useRoomCollaboration.ts
 * @description 多人实时协同房间 Hook（WebSocket 连接管理、CRDT 增量收发）。
 * 从 App.tsx 抽离以降低顶层组件复杂度。
 */

import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { beats, computeRecordDiff, mergeRecordFieldsLWW } from '../../core/sync/crdt';
import { CollaborativeRoomClient, mergeRemoteBlueprintCRDT, type RoomStatus } from '../../core/sync/roomClient';
import { detectOfflineReconnectConflicts, resolveOfflineReconcilePlan, type OfflineReconcileChoice } from '../../core/sync/offlineDraftReconciler';
import type { BaseBlueprint, LocalOverlayState } from '../../core/types';
import type { ScriptConsoleEntry } from '../../core/types';
import { canvasStore } from '../../store/canvasStore';

export interface UseRoomCollaborationOptions {
  selfCid: string;
  base: BaseBlueprint;
  baseRef: MutableRefObject<BaseBlueprint>;
  roomWsUrl: string;
  roomName: string;
  roomNameRef: MutableRefObject<string>;
  /** 为 true 时在打开页面或切换房间后自动连接 /ws/<roomPath> */
  autoConnect?: boolean;
  roomStatus: RoomStatus;
  setRoomStatus: Dispatch<SetStateAction<RoomStatus>>;
  setRoomModalOpen: Dispatch<SetStateAction<boolean>>;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setOverlay: Dispatch<SetStateAction<LocalOverlayState>>;
  setStatusLog: Dispatch<SetStateAction<string>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  setScriptLogsByNode: Dispatch<SetStateAction<Record<string, ScriptConsoleEntry[]>>>;
  setInspectingNodeId: Dispatch<SetStateAction<string | null>>;
  renderedScriptsRef: MutableRefObject<Set<string>>;
}

export function useRoomCollaboration({
  selfCid,
  base,
  baseRef,
  roomWsUrl,
  roomName,
  roomNameRef,
  autoConnect = false,
  roomStatus,
  setRoomStatus,
  setRoomModalOpen,
  setBase,
  setOverlay,
  setStatusLog,
  setChunkSyncTick,
  setScriptLogsByNode,
  setInspectingNodeId,
  renderedScriptsRef,
}: UseRoomCollaborationOptions) {
  const roomClientRef = useRef<CollaborativeRoomClient | null>(null);
  const prevSyncedBaseRef = useRef<BaseBlueprint | null>(null);
  const maxSyncedMetaRef = useRef<Map<string, { id: string; rev: number; cid: string }>>(new Map());
  const manualDisconnectRef = useRef(false);
  const wasDisconnectedRef = useRef(false);
  const connectedRoomKeyRef = useRef('');
  const loadedRoomNameRef = useRef('');
  const activeCollabRoomRef = useRef(roomName);

  const ensureRoomClient = useCallback(() => {
    if (!roomClientRef.current) {
      roomClientRef.current = new CollaborativeRoomClient(
        selfCid,
        (st, info) => {
          if (st === 'disconnected' || st === 'error') {
            wasDisconnectedRef.current = true;
          }
          setRoomStatus(st);
          if (info) setStatusLog(info);
        },
        (msg) => {
          const recordSyncedMeta = (kind: string, rec: { id: string; rev: number; cid: string }) => {
            const k = `${kind}:${rec.id}`;
            const cur = maxSyncedMetaRef.current.get(k);
            if (!cur || beats(rec, cur)) {
              maxSyncedMetaRef.current.set(k, { id: rec.id, rev: Number(rec.rev) || 0, cid: String(rec.cid || '') });
            }
          };
          const beatsLocalAndSynced = (
            kind: string,
            incoming: { id: string; rev: number; cid: string },
            cur: { id: string; rev: number; cid: string } | undefined
          ) => {
            if (cur && !beats(incoming, cur)) return false;
            const synced = maxSyncedMetaRef.current.get(`${kind}:${incoming.id}`);
            if (synced && !beats(incoming, synced)) return false;
            return true;
          };

          if (msg.t === 'state' && msg.blueprint) {
            if (wasDisconnectedRef.current && prevSyncedBaseRef.current) {
              wasDisconnectedRef.current = false;
              const conflictPlan = detectOfflineReconnectConflicts({
                roomName: roomNameRef.current || roomName,
                lastSyncedBase: prevSyncedBaseRef.current,
                localDraftBase: baseRef.current,
                remoteBlueprint: msg.blueprint,
                identity: { actor: selfCid },
              });
              if (conflictPlan) {
                canvasStore.setState({ offlineConflictPlan: conflictPlan });
                setStatusLog(`重连检测到 ${conflictPlan.conflicts.length} 处离线草稿冲突，请在弹窗确认处理方式`);
                return;
              }
            }
            if (msg.replace) {
              maxSyncedMetaRef.current.clear();
              renderedScriptsRef.current.clear();
            }
            for (const n of Object.values(msg.blueprint.nodes ?? {})) recordSyncedMeta('node', n);
            for (const a of Object.values(msg.blueprint.annotations ?? {})) recordSyncedMeta('ann', a);
            for (const e of Object.values(msg.blueprint.edges ?? {})) recordSyncedMeta('edge', e);
            setBase((prev) => {
              if (msg.replace) {
                const replaced: BaseBlueprint = {
                  version: (prev.version || 0) + 1,
                  chunkSize: msg.blueprint.chunkSize ?? prev.chunkSize,
                  nodes: msg.blueprint.nodes ?? {},
                  annotations: msg.blueprint.annotations ?? {},
                  edges: msg.blueprint.edges ?? {},
                };
                prevSyncedBaseRef.current = replaced;
                return replaced;
              }
              const merged = mergeRemoteBlueprintCRDT(prev, msg.blueprint);
              if (prevSyncedBaseRef.current) {
                prevSyncedBaseRef.current = mergeRemoteBlueprintCRDT(prevSyncedBaseRef.current, msg.blueprint);
              }
              return merged;
            });
            setChunkSyncTick((t) => t + 1);
            return;
          }

          if (msg.t === 'upsert_node' && msg.node) {
            const remoteNode = msg.node;
            const curLocal = baseRef.current.nodes[remoteNode.id];
            const probe = mergeRecordFieldsLWW(curLocal, remoteNode);
            if (probe.changed || beatsLocalAndSynced('node', remoteNode, curLocal)) {
              recordSyncedMeta('node', remoteNode);
              setBase((prev) => {
                const cur = prev.nodes[remoteNode.id];
                const res = mergeRecordFieldsLWW(cur, remoteNode);
                if (!res.changed) return prev;
                if (prevSyncedBaseRef.current) {
                  prevSyncedBaseRef.current = {
                    ...prevSyncedBaseRef.current,
                    nodes: { ...prevSyncedBaseRef.current.nodes, [remoteNode.id]: res.merged },
                  };
                }
                return {
                  ...prev,
                  version: prev.version + 1,
                  nodes: { ...prev.nodes, [remoteNode.id]: res.merged },
                };
              });
              setChunkSyncTick((t) => t + 1);
            }
            return;
          }

          if (msg.t === 'delete_node' && msg.id) {
            const delId = msg.id;
            setBase((prev) => {
              if (!prev.nodes[delId]) return prev;
              const nextNodes = { ...prev.nodes };
              delete nextNodes[delId];
              const nextEdges: typeof prev.edges = {};
              for (const [eid, e] of Object.entries(prev.edges)) {
                if (e.source !== delId && e.target !== delId) nextEdges[eid] = e;
              }
              if (prevSyncedBaseRef.current) {
                const sn = { ...prevSyncedBaseRef.current.nodes };
                delete sn[delId];
                const se: typeof prev.edges = {};
                for (const [eid, e] of Object.entries(prevSyncedBaseRef.current.edges)) {
                  if (e.source !== delId && e.target !== delId) se[eid] = e;
                }
                prevSyncedBaseRef.current = { ...prevSyncedBaseRef.current, nodes: sn, edges: se };
              }
              return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
            });
            setOverlay((prev) => {
              if (!prev.runtimeVars[delId] && !prev.nodePatches[delId]) return prev;
              const nextRv = { ...prev.runtimeVars };
              const nextPatches = { ...prev.nodePatches };
              delete nextRv[delId];
              delete nextPatches[delId];
              return { ...prev, runtimeVars: nextRv, nodePatches: nextPatches };
            });
            renderedScriptsRef.current.delete(delId);
            setScriptLogsByNode((prev) => {
              if (!prev[delId]) return prev;
              const next = { ...prev };
              delete next[delId];
              return next;
            });
            setInspectingNodeId((cur) => (cur === delId ? null : cur));
            setChunkSyncTick((t) => t + 1);
            return;
          }

          if (msg.t === 'upsert_ann' && msg.annotation) {
            const remoteAnn = msg.annotation;
            const probe = mergeRecordFieldsLWW(baseRef.current.annotations[remoteAnn.id], remoteAnn);
            if (!probe.changed && !beatsLocalAndSynced('ann', remoteAnn, baseRef.current.annotations[remoteAnn.id])) return;
            recordSyncedMeta('ann', remoteAnn);
            setBase((prev) => {
              const cur = prev.annotations[remoteAnn.id];
              const res = mergeRecordFieldsLWW(cur, remoteAnn);
              if (!res.changed) return prev;
              if (prevSyncedBaseRef.current) {
                prevSyncedBaseRef.current = {
                  ...prevSyncedBaseRef.current,
                  annotations: { ...prevSyncedBaseRef.current.annotations, [remoteAnn.id]: res.merged },
                };
              }
              return { ...prev, version: prev.version + 1, annotations: { ...prev.annotations, [remoteAnn.id]: res.merged } };
            });
            setChunkSyncTick((t) => t + 1);
            return;
          }

          if (msg.t === 'delete_ann' && msg.id) {
            const delId = msg.id;
            setBase((prev) => {
              if (!prev.annotations[delId]) return prev;
              const nextAnns = { ...prev.annotations };
              delete nextAnns[delId];
              if (prevSyncedBaseRef.current) {
                const sa = { ...prevSyncedBaseRef.current.annotations };
                delete sa[delId];
                prevSyncedBaseRef.current = { ...prevSyncedBaseRef.current, annotations: sa };
              }
              return { ...prev, version: prev.version + 1, annotations: nextAnns };
            });
            setChunkSyncTick((t) => t + 1);
            return;
          }

          if (msg.t === 'upsert_edge' && msg.edge) {
            const remoteEdge = msg.edge;
            const probe = mergeRecordFieldsLWW(baseRef.current.edges[remoteEdge.id], remoteEdge);
            if (!probe.changed && !beatsLocalAndSynced('edge', remoteEdge, baseRef.current.edges[remoteEdge.id])) return;
            recordSyncedMeta('edge', remoteEdge);
            setBase((prev) => {
              const cur = prev.edges[remoteEdge.id];
              const res = mergeRecordFieldsLWW(cur, remoteEdge);
              if (!res.changed) return prev;
              if (prevSyncedBaseRef.current) {
                prevSyncedBaseRef.current = {
                  ...prevSyncedBaseRef.current,
                  edges: { ...prevSyncedBaseRef.current.edges, [remoteEdge.id]: res.merged },
                };
              }
              return { ...prev, version: prev.version + 1, edges: { ...prev.edges, [remoteEdge.id]: res.merged } };
            });
            setChunkSyncTick((t) => t + 1);
            return;
          }

          if (msg.t === 'delete_edge' && msg.id) {
            const delId = msg.id;
            setBase((prev) => {
              if (!prev.edges[delId]) return prev;
              const nextEdges = { ...prev.edges };
              delete nextEdges[delId];
              if (prevSyncedBaseRef.current) {
                const se = { ...prevSyncedBaseRef.current.edges };
                delete se[delId];
                prevSyncedBaseRef.current = { ...prevSyncedBaseRef.current, edges: se };
              }
              return { ...prev, version: prev.version + 1, edges: nextEdges };
            });
            setChunkSyncTick((t) => t + 1);
          }

          if (msg.t === 'ghost_diff') {
            const payload = msg.ghostDiff ?? null;
            canvasStore.setState({
              ghostDiff: payload,
              ...(payload ? { statusLog: `收到智能体幽灵预览（${payload.totalChanges} 处变更）` } : {}),
            });
            return;
          }

          if (msg.t === 'peer_focus') {
            const focusCid = msg.cid ? String(msg.cid) : '';
            if (!focusCid || focusCid === selfCid) return;
            const focusNodeId = msg.nodeId ? String(msg.nodeId) : null;
            canvasStore.setState((prev) => {
              const nextFocus = { ...prev.peerFocusByCid };
              if (focusNodeId) nextFocus[focusCid] = focusNodeId;
              else delete nextFocus[focusCid];
              return { peerFocusByCid: nextFocus };
            });
          }
        }
      );
    }
    return roomClientRef.current;
  }, [
    selfCid,
    baseRef,
    renderedScriptsRef,
    setRoomStatus,
    setStatusLog,
    setBase,
    setChunkSyncTick,
    setOverlay,
    setScriptLogsByNode,
    setInspectingNodeId,
  ]);

  const handleConnectRoom = useCallback(() => {
    const trimmedUrl = roomWsUrl.trim();
    if (!trimmedUrl) {
      setStatusLog('协同不可用：当前是纯静态演示模式，未配置 VITE_BACKEND_WS_URL');
      return;
    }
    manualDisconnectRef.current = false;
    const client = ensureRoomClient();
    maxSyncedMetaRef.current.clear();
    loadedRoomNameRef.current = roomName;
    connectedRoomKeyRef.current = `${trimmedUrl}::${roomName}`;
    client.connect(trimmedUrl, roomName);
    setRoomModalOpen(false);
  }, [ensureRoomClient, roomWsUrl, roomName, setStatusLog, setRoomModalOpen]);

  const handleDisconnectRoom = useCallback(() => {
    manualDisconnectRef.current = true;
    connectedRoomKeyRef.current = '';
    loadedRoomNameRef.current = '';
    roomClientRef.current?.disconnect();
  }, []);

  // 切换房间时解除手动断开标记，并清空旧房间的同步基线和已加载房间标记，避免把 A 房基线同步到 B 房。
  useEffect(() => {
    manualDisconnectRef.current = false;
    if (activeCollabRoomRef.current === roomName) return;
    activeCollabRoomRef.current = roomName;
    loadedRoomNameRef.current = '';
    prevSyncedBaseRef.current = null;
    maxSyncedMetaRef.current.clear();
    wasDisconnectedRef.current = false;
  }, [roomName]);

  // hasBackend() 且当前房间蓝图加载完成后自动连接 WS，切房自动切换
  useEffect(() => {
    const trimmedUrl = roomWsUrl.trim();
    const targetKey = trimmedUrl ? `${trimmedUrl}::${roomName}` : '';
    if (!autoConnect || !trimmedUrl) {
      if (connectedRoomKeyRef.current && connectedRoomKeyRef.current !== targetKey) {
        connectedRoomKeyRef.current = '';
        roomClientRef.current?.disconnect();
      }
      return;
    }
    if (manualDisconnectRef.current) return;
    if (connectedRoomKeyRef.current === targetKey) return;
    const client = ensureRoomClient();
    maxSyncedMetaRef.current.clear();
    prevSyncedBaseRef.current = null;
    loadedRoomNameRef.current = roomName;
    connectedRoomKeyRef.current = targetKey;
    client.connect(trimmedUrl, roomName);
  }, [autoConnect, roomWsUrl, roomName, ensureRoomClient]);

  useEffect(() => {
    return () => {
      roomClientRef.current?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (roomStatus !== 'connected' || !roomClientRef.current || loadedRoomNameRef.current !== roomName) {
      if (roomStatus === 'disconnected') maxSyncedMetaRef.current.clear();
      if (loadedRoomNameRef.current === roomName) prevSyncedBaseRef.current = base;
      return;
    }
    const prev = prevSyncedBaseRef.current;
    prevSyncedBaseRef.current = base;
    if (!prev) {
      roomClientRef.current.send({ t: 'state', blueprint: base });
      return;
    }
    const getMinRev = (kind: string) => (id: string) => maxSyncedMetaRef.current.get(`${kind}:${id}`)?.rev ?? 0;
    const trackSent = <T extends { id: string; rev: number; cid: string }>(kind: string, rec: T): T => {
      maxSyncedMetaRef.current.set(`${kind}:${rec.id}`, { id: rec.id, rev: Number(rec.rev) || 0, cid: selfCid });
      return rec;
    };
    const nodeDiff = computeRecordDiff(prev.nodes, base.nodes, selfCid, getMinRev('node'));
    for (const node of nodeDiff.upserts) roomClientRef.current.send({ t: 'upsert_node', node: trackSent('node', node) });
    for (const id of nodeDiff.deletes) roomClientRef.current.send({ t: 'delete_node', id });
    const annDiff = computeRecordDiff(prev.annotations, base.annotations, selfCid, getMinRev('ann'));
    for (const annotation of annDiff.upserts) roomClientRef.current.send({ t: 'upsert_ann', annotation: trackSent('ann', annotation) });
    for (const id of annDiff.deletes) roomClientRef.current.send({ t: 'delete_ann', id });
    const edgeDiff = computeRecordDiff(prev.edges, base.edges, selfCid, getMinRev('edge'));
    for (const edge of edgeDiff.upserts) roomClientRef.current.send({ t: 'upsert_edge', edge: trackSent('edge', edge) });
    for (const id of edgeDiff.deletes) roomClientRef.current.send({ t: 'delete_edge', id });
  }, [base, roomStatus, roomName, selfCid]);

  // 本端「正在编辑哪个节点」广播给房间其他成员：先补发当前值（覆盖重连期间的变化），
  // 再订阅本地选中态变化。断线时清掉远端焦点，避免显示一堆已离线的 "正在编辑"。
  useEffect(() => {
    if (roomStatus !== 'connected') {
      canvasStore.setState({ peerFocusByCid: {} });
      return;
    }
    const currentEditing = canvasStore.getState().activeEditingNodeId;
    roomClientRef.current?.sendFocusNode(currentEditing);
    return canvasStore.subscribeSelector(
      (s) => s.activeEditingNodeId,
      (nextNodeId) => {
        roomClientRef.current?.sendFocusNode(nextNodeId);
      }
    );
  }, [roomStatus]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onReconcile = (ev: Event) => {
      const choice = (ev as CustomEvent<{ choice?: OfflineReconcileChoice }>).detail?.choice;
      const plan = canvasStore.getState().offlineConflictPlan;
      if (!choice || !plan) return;
      canvasStore.setState({ offlineConflictPlan: null });
      const resolved = resolveOfflineReconcilePlan(plan, choice, { actor: selfCid });
      if (choice === 'save_as_clone' && resolved.cloneRoomTarget) {
        const srcEncoded = encodeURIComponent(plan.roomName);
        const dstEncoded = encodeURIComponent(resolved.cloneRoomTarget);
        const expectedRoom = plan.roomName;
        void (async () => {
          try {
            const cloneResp = await fetch(`/api/rooms/${srcEncoded}/clone`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ targetRoom: resolved.cloneRoomTarget }),
            });
            if (!cloneResp.ok) throw new Error(`克隆副本失败 HTTP ${cloneResp.status}`);
            const pubResp = await fetch(`/api/rooms/${dstEncoded}/blueprint/publish`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ blueprint: resolved.blueprint, summary: '离线草稿另存为副本房间' }),
            });
            if (!pubResp.ok) throw new Error(`发布副本失败 HTTP ${pubResp.status}`);
            if (roomNameRef.current !== expectedRoom) return;
            setStatusLog(`离线草稿已另存为副本房间：${resolved.cloneRoomTarget}`);
            prevSyncedBaseRef.current = plan.remoteBlueprint;
            setBase(plan.remoteBlueprint);
            setChunkSyncTick((t) => t + 1);
          } catch (err) {
            if (roomNameRef.current === expectedRoom) {
              setStatusLog(
                `副本房间保存失败，已保留当前离线草稿：${err instanceof Error ? err.message : String(err)}`
              );
            }
          }
        })();
        return;
      }
      prevSyncedBaseRef.current = resolved.blueprint;
      setBase(resolved.blueprint);
      setChunkSyncTick((t) => t + 1);
      if (choice === 'apply_overwrite') {
        setStatusLog(
          resolved.skippedRevokedIds.length > 0
            ? `已覆盖提交离线草稿（自动跳过 ${resolved.skippedRevokedIds.length} 张无写权限卡片）`
            : '已覆盖提交离线草稿'
        );
      } else {
        setStatusLog('已放弃离线草稿并采纳远端最新状态');
      }
    };
    window.addEventListener('atlas:offline-reconcile', onReconcile);
    return () => window.removeEventListener('atlas:offline-reconcile', onReconcile);
  }, [selfCid, setBase, setChunkSyncTick, setStatusLog]);

  return { roomClientRef, handleConnectRoom, handleDisconnectRoom };
}
