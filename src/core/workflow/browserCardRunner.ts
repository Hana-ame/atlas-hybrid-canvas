/**
 * @file src/core/workflow/browserCardRunner.ts
 * @description 浏览器端 Mock 降级执行器（用于 GitHub Pages 等无后端环境）。
 *
 * 与 Node 端 `cardHeadlessRunner.ts` 复用同一份 `cardStateMachine.ts` 与 `controlContractRegistry.ts`：
 * - 直接读写房间 Blueprint 中 Card 顶层 `workflow` 字段，支持多级房间路径；
 * - 遵守环路保护、v140 `dataLocked` 语义与契约执行器分发。
 */

import {
  approveCard,
  cancelCard,
  collectUpstreamOutputs,
  completeCard,
  findRunnableCardIds,
  markCardRunning,
  readCardWorkflowState,
  triggerCard,
  triggerReadyDownstreamCards,
  type CardEdgeRecord,
  type CardRecord,
} from './cardStateMachine';
import { getControlExecutor } from '../runtime/controlContractRegistry';
import { normalizeRoomPath } from '../sync/roomPath';
import type { BlueprintStore } from '../net/apiCore';

export const BROWSER_MOCK_PEER_CID = 'atlas-browser-mock-runner';

type MockBlueprintListener = (roomName: string, blueprint: unknown) => void;
const mockBlueprintListeners = new Set<MockBlueprintListener>();

/** 订阅浏览器 Mock 执行器写回房间蓝图事件（用于静态演示模式实时刷新画布状态）。 */
export function subscribeMockRoomBlueprint(listener: MockBlueprintListener): () => void {
  mockBlueprintListeners.add(listener);
  return () => {
    mockBlueprintListeners.delete(listener);
  };
}

function emitMockRoomBlueprint(roomName: string, blueprint: unknown): void {
  const normalized = normalizeRoomPath(roomName);
  for (const listener of mockBlueprintListeners) {
    try {
      listener(normalized, blueprint);
    } catch {
      /* ignore */
    }
  }
}

interface BlueprintDoc {
  nodes?: Record<string, CardRecord>;
  edges?: Record<string, CardEdgeRecord>;
  [key: string]: unknown;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function loadRoomBlueprint(store: BlueprintStore): Promise<BlueprintDoc> {
  const raw = await store.readBlueprint();
  if (raw && typeof raw === 'object') {
    return raw as BlueprintDoc;
  }
  return { nodes: {}, edges: {} };
}

async function executeCardInBrowser(
  roomName: string,
  card: CardRecord,
  upstreamOutputs: Record<string, unknown>
) {
  const contents = card.defaultVars?.contents;
  const blockTypes: string[] = [];
  if (Array.isArray(contents)) {
    for (const item of contents) {
      const list = Array.isArray(item) ? item : [item];
      for (const b of list) {
        if (b && typeof b === 'object' && typeof (b as Record<string, unknown>).type === 'string') {
          const type = String((b as Record<string, unknown>).type);
          blockTypes.push(type);
          const exec = getControlExecutor(type);
          if (exec) {
            return await exec({
              roomName,
              nodeId: card.id,
              title: typeof card.title === 'string' ? card.title : card.id,
              block: b as Record<string, unknown>,
              defaultVars: card.defaultVars ?? {},
              upstreamOutputs,
            });
          }
        }
      }
    }
  }
  return {
    ok: true,
    output: {
      executedBy: BROWSER_MOCK_PEER_CID,
      room: roomName,
      nodeId: card.id,
      title: card.title ?? card.id,
      blockTypes,
      upstreamKeys: Object.keys(upstreamOutputs),
      finishedAt: Date.now(),
    },
  };
}

async function drainBrowserRoom(roomName: string, store: BlueprintStore): Promise<void> {
  const bp = await loadRoomBlueprint(store);
  const nodes: Record<string, CardRecord> = { ...(bp.nodes ?? {}) };
  const edges: Record<string, CardEdgeRecord> = { ...(bp.edges ?? {}) };

  let guard = 0;
  while (guard < 64) {
    guard += 1;
    const runnableIds = findRunnableCardIds(nodes, edges);
    if (runnableIds.length === 0) break;

    for (const nodeId of runnableIds) {
      const target = nodes[nodeId];
      if (!target) continue;
      const runningCard = markCardRunning(target, BROWSER_MOCK_PEER_CID);
      nodes[nodeId] = runningCard;

      const upstreamOutputs = collectUpstreamOutputs(nodeId, nodes, edges);
      let outcome;
      try {
        outcome = await executeCardInBrowser(roomName, runningCard, upstreamOutputs);
      } catch (err) {
        outcome = { ok: false as const, error: err instanceof Error ? err.message : String(err) };
      }
      const finishedCard = completeCard(runningCard, outcome, BROWSER_MOCK_PEER_CID);
      nodes[nodeId] = finishedCard;

      if (outcome.ok) {
        const nextDownstreams = triggerReadyDownstreamCards(nodeId, nodes, edges, BROWSER_MOCK_PEER_CID);
        for (const down of nextDownstreams) {
          nodes[down.id] = down;
        }
      }
    }
  }

  const nextBp = { ...bp, nodes, edges };
  await store.writeBlueprint(nextBp);
  emitMockRoomBlueprint(roomName, nextBp);
}

/** 拦截并处理 /api/rooms/:room/cards/* 请求（支持多级房间路径）；不匹配返回 null。 */
function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export async function handleMockCardWorkflowRequest(
  method: string,
  pathname: string,
  getRoomStore: (roomPath?: string | null) => BlueprintStore
): Promise<Response | null> {
  const listMatch = pathname.match(/^\/api\/rooms\/(.+)\/cards\/workflow$/);
  if (listMatch && method === 'GET') {
    const decodedRoom = safeDecodeSegment(listMatch[1]);
    if (!decodedRoom) {
      return jsonResponse(400, { ok: false, error: '非法的房间路径编码' });
    }
    const roomName = normalizeRoomPath(decodedRoom);
    const bp = await loadRoomBlueprint(getRoomStore(roomName));
    const cards = Object.values(bp.nodes ?? {})
      .filter((n) => n && !n.danglingPlug)
      .map((n) => ({
        id: n.id,
        title: typeof n.title === 'string' ? n.title : n.id,
        workflow: readCardWorkflowState(n),
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return jsonResponse(200, { ok: true, mode: 'browser-mock-peer', room: roomName, cards });
  }

  const actionMatch = pathname.match(/^\/api\/rooms\/(.+)\/cards\/([^/]+)\/(trigger|approve|cancel)$/);
  if (!actionMatch || method !== 'POST') return null;

  const decodedRoom = safeDecodeSegment(actionMatch[1]);
  const decodedNodeId = safeDecodeSegment(actionMatch[2]);
  if (!decodedRoom || !decodedNodeId || !decodedNodeId.trim()) {
    return jsonResponse(400, { ok: false, error: '非法的房间路径或卡片编码' });
  }
  const roomName = normalizeRoomPath(decodedRoom);
  const nodeId = decodedNodeId.trim();
  const action = actionMatch[3] as 'trigger' | 'approve' | 'cancel';
  const store = getRoomStore(roomName);
  const bp = await loadRoomBlueprint(store);
  const nodes: Record<string, CardRecord> = { ...(bp.nodes ?? {}) };
  const card = nodes[nodeId];
  if (!card || card.danglingPlug) {
    return jsonResponse(404, { ok: false, error: `房间 ${roomName} 中未找到卡片 ${nodeId}` });
  }

  if (action === 'trigger') {
    if (readCardWorkflowState(card).status === 'RUNNING') {
      return jsonResponse(409, { ok: false, error: '卡片正在执行中，请先取消或等待完成' });
    }
    const nextCard = triggerCard(card, BROWSER_MOCK_PEER_CID, Date.now(), {
      resetAttempts: true,
      manual: true,
    });
    nodes[nodeId] = nextCard;
    const triggeredBp = { ...bp, nodes };
    await store.writeBlueprint(triggeredBp);
    emitMockRoomBlueprint(roomName, triggeredBp);
    await drainBrowserRoom(roomName, store);
    const updatedBp = await loadRoomBlueprint(store);
    const finalCard = updatedBp.nodes?.[nodeId] ?? nextCard;
    return jsonResponse(202, {
      ok: true,
      mode: 'browser-mock-peer',
      room: roomName,
      nodeId,
      workflow: readCardWorkflowState(finalCard),
    });
  }

  if (action === 'approve') {
    const res = approveCard(card, BROWSER_MOCK_PEER_CID);
    if (res.changed) {
      nodes[nodeId] = res.card;
      const approvedBp = { ...bp, nodes };
      await store.writeBlueprint(approvedBp);
      emitMockRoomBlueprint(roomName, approvedBp);
      await drainBrowserRoom(roomName, store);
    }
    const updatedBp = await loadRoomBlueprint(store);
    const finalCard = updatedBp.nodes?.[nodeId] ?? res.card;
    return jsonResponse(200, {
      ok: true,
      mode: 'browser-mock-peer',
      changed: res.changed,
      room: roomName,
      nodeId,
      workflow: readCardWorkflowState(finalCard),
    });
  }

  const res = cancelCard(card, BROWSER_MOCK_PEER_CID);
  if (res.changed) {
    nodes[nodeId] = res.card;
    const cancelledBp = { ...bp, nodes };
    await store.writeBlueprint(cancelledBp);
    emitMockRoomBlueprint(roomName, cancelledBp);
  }
  return jsonResponse(200, {
    ok: true,
    mode: 'browser-mock-peer',
    changed: res.changed,
    room: roomName,
    nodeId,
    workflow: readCardWorkflowState(res.card),
  });
}
