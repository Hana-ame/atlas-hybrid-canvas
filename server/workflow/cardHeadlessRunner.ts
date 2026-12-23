/**
 * @file server/workflow/cardHeadlessRunner.ts
 * @description Node 端无头 CRDT 协作者（Headless Peer）。
 *
 * 严格遵守仓库演进基线（v139–v145 Last One Wins）：
 * - 不建独立 `workflow_runs` 旁路表，直接读写房间 CRDT 快照中的 Card 顶层 `workflow` 字段；
 * - 默认执行器接入零 React 的 `controlContractRegistry.getControlExecutor(blockType)`（不再出现已移除的 elyfn）；
 * - 支持房间内独立卡片有界并发执行（默认并发 4），避免单张长耗时卡片阻塞无关卡片；
 * - 支持指数退避定时唤醒（`getNextRetryDelayMs`），杜绝失败重试空转；
 * - 显式入口（trigger / approve / cancel）强制执行 v139 Zone ACL（`canRun`）校验。
 */

import {
  approveCard,
  cancelCard,
  collectUpstreamOutputs,
  completeCard,
  findRunnableCardIds,
  getNextRetryDelayMs,
  markCardRunning,
  readCardWorkflowState,
  recoverInterruptedCards,
  triggerCard,
  triggerReadyDownstreamCards,
  type CardEdgeRecord,
  type CardExecutionOutcome,
  type CardRecord,
  type CardWorkflowState,
} from '../../src/core/workflow/cardStateMachine';
import { getControlExecutor } from '../../src/core/runtime/controlContractRegistry';
import { evaluateZoneAccess, type ZoneUserIdentity } from '../../src/core/graph/zonePermissions';
import { normalizeRoomPath } from '../../src/core/sync/roomPath';
import type { VersionedRecord } from '../../src/core/boundarySchemas';
import type { BlueprintNode, CanvasAnnotation } from '../../src/core/types';

export const NODE_HEADLESS_PEER_CID = 'atlas-node-runner';
export const DEFAULT_MAX_CONCURRENCY = 4;

export interface RoomBridgeForRunner {
  getRoomSnapshot: (roomName: string) => Promise<Record<string, unknown> | null>;
  applySystemNodePatch: (roomName: string, node: VersionedRecord) => boolean;
}

export type CardTaskExecutor = (ctx: {
  roomName: string;
  card: CardRecord;
  upstreamOutputs: Record<string, unknown>;
}) => Promise<CardExecutionOutcome>;

export interface CardActionResult {
  card: CardRecord | null;
  changed: boolean;
  forbidden?: boolean;
  conflict?: boolean;
  error?: string;
}

export interface CardHeadlessRunner {
  /** 响应房间 CRDT 变更（由 roomServer 在 upsert_node / state 后触发） */
  notifyRoomChanged: (roomName: string) => void;
  /** 读取房间所有 Card 的当前工作流状态（直接来自 CRDT 快照，受 v139 Zone ACL canRead 约束） */
  listRoomCardStates: (
    roomName: string,
    user?: ZoneUserIdentity
  ) => Promise<Array<{ id: string; title: string; workflow: CardWorkflowState }>>;
  /** 显式触发单张 Card 进入 PENDING（或 WAITING_HUMAN），执行 Zone ACL 校验并唤醒后台调度 */
  triggerCardInRoom: (roomName: string, nodeId: string, user?: ZoneUserIdentity) => Promise<CardActionResult>;
  /** 批准 WAITING_HUMAN 状态的 Card，执行 Zone ACL 校验并唤醒后台调度 */
  approveCardInRoom: (roomName: string, nodeId: string, user?: ZoneUserIdentity) => Promise<CardActionResult>;
  /** 取消非终态 Card，执行 Zone ACL 校验 */
  cancelCardInRoom: (roomName: string, nodeId: string, user?: ZoneUserIdentity) => Promise<CardActionResult>;
  /** 启动恢复：扫描持久化房间，把重启前卡在 RUNNING 的 Card 恢复为 PENDING 并继续执行 */
  recoverOnStartup: (listRooms: () => Promise<string[]>) => Promise<{ roomsScanned: number; cardsRecovered: number }>;
  /** 优雅停机（清理退避定时器） */
  close: () => void;
}

function extractGraph(snapshot: Record<string, unknown> | null): {
  nodes: Record<string, CardRecord>;
  edges: Record<string, CardEdgeRecord>;
  annotations: Record<string, CanvasAnnotation>;
} {
  const rawNodes =
    snapshot?.nodes && typeof snapshot.nodes === 'object'
      ? (snapshot.nodes as Record<string, CardRecord>)
      : {};
  const rawEdges =
    snapshot?.edges && typeof snapshot.edges === 'object'
      ? (snapshot.edges as Record<string, CardEdgeRecord>)
      : {};
  const rawAnns =
    snapshot?.annotations && typeof snapshot.annotations === 'object'
      ? (snapshot.annotations as Record<string, CanvasAnnotation>)
      : {};
  return { nodes: rawNodes, edges: rawEdges, annotations: rawAnns };
}

function flattenCardBlocks(card: CardRecord): Array<Record<string, unknown>> {
  const contents = card.defaultVars?.contents;
  if (!Array.isArray(contents)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const item of contents) {
    if (Array.isArray(item)) {
      for (const sub of item) {
        if (sub && typeof sub === 'object') out.push(sub as Record<string, unknown>);
      }
    } else if (item && typeof item === 'object') {
      out.push(item as Record<string, unknown>);
    }
  }
  return out;
}

/**
 * 默认契约驱动执行器：
 * 优先按 `defaultVars.contents` 中的控件类型查找 `controlContractRegistry` 注册的 `execute` 实现；
 * 未注册专属执行器时返回标准结构化执行摘要（可由自定义 Cordis 控件或外部 pi-runner 桥接扩展）。
 */
export const contractBackedCardExecutor: CardTaskExecutor = async ({ roomName, card, upstreamOutputs }) => {
  const blocks = flattenCardBlocks(card);
  const blockTypes: string[] = [];
  for (const block of blocks) {
    const type = typeof block.type === 'string' ? block.type : '';
    if (!type) continue;
    blockTypes.push(type);
    const executor = getControlExecutor(type);
    if (executor) {
      return await executor({
        roomName,
        nodeId: card.id,
        title: typeof card.title === 'string' ? card.title : card.id,
        block,
        defaultVars: card.defaultVars ?? {},
        upstreamOutputs,
      });
    }
  }
  return {
    ok: true,
    output: {
      executedBy: NODE_HEADLESS_PEER_CID,
      room: roomName,
      nodeId: card.id,
      title: typeof card.title === 'string' ? card.title : card.id,
      blockTypes,
      upstreamKeys: Object.keys(upstreamOutputs),
      finishedAt: Date.now(),
    },
  };
};

function checkZoneRunPermission(
  card: CardRecord,
  annotations: Record<string, CanvasAnnotation>,
  user?: ZoneUserIdentity
): { allowed: true } | { allowed: false; error: string } {
  if (!user) return { allowed: true };
  const access = evaluateZoneAccess(
    card as Pick<BlueprintNode, 'x' | 'y' | 'width' | 'height'>,
    annotations,
    user
  );
  if (!access.canRun) {
    return {
      allowed: false,
      error: `当前身份无权在分区 (${access.deniedBy.run.join(', ')}) 内执行或控制该卡片`,
    };
  }
  return { allowed: true };
}

export function createCardHeadlessRunner(
  getRoomBridge: () => RoomBridgeForRunner | null,
  executor: CardTaskExecutor = contractBackedCardExecutor,
  options?: { maxConcurrency?: number }
): CardHeadlessRunner {
  const maxConcurrency = Math.max(1, Math.trunc(options?.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY));
  let closed = false;
  const scanningRooms = new Set<string>();
  const pendingRescan = new Set<string>();
  const roomInFlight = new Map<string, Set<string>>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function getInFlightSet(roomName: string): Set<string> {
    let set = roomInFlight.get(roomName);
    if (!set) {
      set = new Set<string>();
      roomInFlight.set(roomName, set);
    }
    return set;
  }

  function scheduleRetryTimer(roomName: string, delayMs: number): void {
    if (closed) return;
    const existing = retryTimers.get(roomName);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      retryTimers.delete(roomName);
      scheduleDrain(roomName);
    }, Math.max(10, delayMs));
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    retryTimers.set(roomName, timer);
  }

  async function runSingleCard(
    roomName: string,
    nodeId: string,
    bridge: RoomBridgeForRunner
  ): Promise<boolean> {
    if (closed) return false;
    const latestSnap = await bridge.getRoomSnapshot(roomName);
    if (!latestSnap) return false;
    const latest = extractGraph(latestSnap);
    const target = latest.nodes[nodeId];
    if (!target) return false;
    const st = readCardWorkflowState(target);
    if (st.status !== 'PENDING' && st.status !== 'RETRYING') return false;
    if (st.status === 'RETRYING' && st.nextRetryAt > Date.now()) return false;

    const runningCard = markCardRunning(target, NODE_HEADLESS_PEER_CID);
    if (!bridge.applySystemNodePatch(roomName, runningCard as VersionedRecord)) {
      // 并发写回在 CRDT LWW 竞争中落败（例如节点刚被更高 rev 的取消或编辑覆盖），放弃本次执行
      return false;
    }

    const upstreamOutputs = collectUpstreamOutputs(nodeId, latest.nodes, latest.edges);
    let outcome: CardExecutionOutcome;
    try {
      outcome = await executor({ roomName, card: runningCard, upstreamOutputs });
    } catch (err) {
      outcome = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    // 再次读取最新快照：若执行期间卡片已被删除或被用户取消，放弃写回与下游推进，避免复活幽灵卡片或覆盖 CANCELLED
    const afterSnap = await bridge.getRoomSnapshot(roomName);
    const afterGraph = extractGraph(afterSnap);
    const currentCard = afterGraph.nodes[nodeId];
    if (!currentCard || currentCard.danglingPlug) {
      return true;
    }
    if (readCardWorkflowState(currentCard).status === 'CANCELLED') {
      return true;
    }

    const finishedCard = completeCard(currentCard, outcome, NODE_HEADLESS_PEER_CID);
    bridge.applySystemNodePatch(roomName, finishedCard as VersionedRecord);

    if (outcome.ok) {
      const updatedNodes = { ...afterGraph.nodes, [nodeId]: finishedCard };
      const nextDownstreams = triggerReadyDownstreamCards(
        nodeId,
        updatedNodes,
        afterGraph.edges,
        NODE_HEADLESS_PEER_CID
      );
      for (const downCard of nextDownstreams) {
        bridge.applySystemNodePatch(roomName, downCard as VersionedRecord);
      }
    }
    return true;
  }

  async function scanAndDispatch(roomName: string): Promise<void> {
    if (closed) return;
    const bridge = getRoomBridge();
    if (!bridge) return;

    const snap = await bridge.getRoomSnapshot(roomName);
    if (!snap || closed) return;
    const { nodes, edges } = extractGraph(snap);
    const inFlight = getInFlightSet(roomName);
    const runnableIds = findRunnableCardIds(nodes, edges).filter((id) => !inFlight.has(id));

    const availableSlots = Math.max(0, maxConcurrency - inFlight.size);
    const toLaunch = runnableIds.slice(0, availableSlots);

    for (const nodeId of toLaunch) {
      inFlight.add(nodeId);
      void runSingleCard(roomName, nodeId, bridge)
        .catch((err) => {
          console.warn(`[CardHeadlessRunner] room=${roomName} card=${nodeId} error:`, err);
          return false;
        })
        .then((progressed) => {
          inFlight.delete(nodeId);
          if (inFlight.size === 0) {
            roomInFlight.delete(roomName);
          }
          // 仅当本次执行真实推进了状态才触发下一轮扫描，防止 CRDT 拒绝写入时形成空转死循环
          if (!closed && progressed) {
            scheduleDrain(roomName);
          }
        });
    }

    if (toLaunch.length === 0) {
      const nextDelay = getNextRetryDelayMs(nodes);
      if (nextDelay !== null) {
        scheduleRetryTimer(roomName, nextDelay);
      }
    }
  }

  function scheduleDrain(rawRoomName: string): void {
    if (closed || !rawRoomName || rawRoomName === '__rpc__') return;
    const roomName = normalizeRoomPath(rawRoomName);
    if (scanningRooms.has(roomName)) {
      pendingRescan.add(roomName);
      return;
    }
    scanningRooms.add(roomName);
    void scanAndDispatch(roomName)
      .catch((err) => {
        console.warn(`[CardHeadlessRunner] room=${roomName} dispatch error:`, err);
      })
      .finally(() => {
        scanningRooms.delete(roomName);
        if (!closed && pendingRescan.has(roomName)) {
          pendingRescan.delete(roomName);
          scheduleDrain(roomName);
        }
      });
  }

  return {
    notifyRoomChanged(roomName: string) {
      scheduleDrain(roomName);
    },

    async listRoomCardStates(rawRoomName: string, user?: ZoneUserIdentity) {
      const bridge = getRoomBridge();
      if (!bridge) return [];
      const roomName = normalizeRoomPath(rawRoomName);
      const snap = await bridge.getRoomSnapshot(roomName);
      const { nodes, annotations } = extractGraph(snap);
      return Object.values(nodes)
        .filter((n) => {
          if (!n || n.danglingPlug) return false;
          if (!user) return true;
          return evaluateZoneAccess(
            n as Pick<BlueprintNode, 'x' | 'y' | 'width' | 'height'>,
            annotations,
            user
          ).canRead;
        })
        .map((n) => ({
          id: n.id,
          title: typeof n.title === 'string' ? n.title : n.id,
          workflow: readCardWorkflowState(n),
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
    },

    async triggerCardInRoom(rawRoomName: string, nodeId: string, user?: ZoneUserIdentity) {
      const bridge = getRoomBridge();
      if (!bridge) return { card: null, changed: false };
      const roomName = normalizeRoomPath(rawRoomName);
      const snap = await bridge.getRoomSnapshot(roomName);
      const { nodes, annotations } = extractGraph(snap);
      const card = nodes[nodeId];
      if (!card || card.danglingPlug) return { card: null, changed: false };
      const perm = checkZoneRunPermission(card, annotations, user);
      if (!perm.allowed) {
        return { card, changed: false, forbidden: true, error: perm.error };
      }
      if (readCardWorkflowState(card).status === 'RUNNING') {
        return { card, changed: false, conflict: true, error: '卡片正在执行中，请先取消或等待完成' };
      }
      const triggered = triggerCard(card, NODE_HEADLESS_PEER_CID, Date.now(), {
        resetAttempts: true,
        manual: true,
      });
      bridge.applySystemNodePatch(roomName, triggered as VersionedRecord);
      scheduleDrain(roomName);
      return { card: triggered, changed: true };
    },

    async approveCardInRoom(rawRoomName: string, nodeId: string, user?: ZoneUserIdentity) {
      const bridge = getRoomBridge();
      if (!bridge) return { card: null, changed: false };
      const roomName = normalizeRoomPath(rawRoomName);
      const snap = await bridge.getRoomSnapshot(roomName);
      const { nodes, annotations } = extractGraph(snap);
      const card = nodes[nodeId];
      if (!card || card.danglingPlug) return { card: null, changed: false };
      const perm = checkZoneRunPermission(card, annotations, user);
      if (!perm.allowed) {
        return { card, changed: false, forbidden: true, error: perm.error };
      }
      const res = approveCard(card, NODE_HEADLESS_PEER_CID);
      if (res.changed) {
        bridge.applySystemNodePatch(roomName, res.card as VersionedRecord);
        scheduleDrain(roomName);
      }
      return res;
    },

    async cancelCardInRoom(rawRoomName: string, nodeId: string, user?: ZoneUserIdentity) {
      const bridge = getRoomBridge();
      if (!bridge) return { card: null, changed: false };
      const roomName = normalizeRoomPath(rawRoomName);
      const snap = await bridge.getRoomSnapshot(roomName);
      const { nodes, annotations } = extractGraph(snap);
      const card = nodes[nodeId];
      if (!card || card.danglingPlug) return { card: null, changed: false };
      const perm = checkZoneRunPermission(card, annotations, user);
      if (!perm.allowed) {
        return { card, changed: false, forbidden: true, error: perm.error };
      }
      const res = cancelCard(card, NODE_HEADLESS_PEER_CID);
      if (res.changed) {
        bridge.applySystemNodePatch(roomName, res.card as VersionedRecord);
      }
      return res;
    },

    async recoverOnStartup(listRooms: () => Promise<string[]>) {
      const bridge = getRoomBridge();
      if (!bridge) return { roomsScanned: 0, cardsRecovered: 0 };
      const rooms = await listRooms().catch(() => []);
      let cardsRecovered = 0;
      for (const rawRoom of rooms) {
        if (closed) break;
        const roomName = normalizeRoomPath(rawRoom);
        const snap = await bridge.getRoomSnapshot(roomName);
        if (!snap) continue;
        const { nodes, edges } = extractGraph(snap);
        const recovered = recoverInterruptedCards(nodes, NODE_HEADLESS_PEER_CID);
        for (const card of recovered) {
          bridge.applySystemNodePatch(roomName, card as VersionedRecord);
          cardsRecovered += 1;
        }
        if (recovered.length > 0 || findRunnableCardIds(nodes, edges).length > 0 || getNextRetryDelayMs(nodes) !== null) {
          scheduleDrain(roomName);
        }
      }
      return { roomsScanned: rooms.length, cardsRecovered };
    },

    close() {
      closed = true;
      pendingRescan.clear();
      for (const timer of retryTimers.values()) {
        clearTimeout(timer);
      }
      retryTimers.clear();
    },
  };
}
