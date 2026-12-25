import { evaluateZoneAccess } from '../src/core/graph/zonePermissions';
/**
 * @file roomServer.ts
 * @description 内建 WebSocket 协同房间服务（替代原 room-go/）。
 *
 * 设计取舍：
 * - 与 roomClient.ts 的 RoomWireMessage 协议逐字对齐，前端无需任何改动；
 * - CRDT 裁决规则（rev 优先、平局比 cid）与 src/core/crdt.ts 的 beats() 以及
 *   原 room-go/store.go 完全一致，保证三种实现可以互操作；
 * - 广播时先在锁内拷贝目标列表、解锁后再逐个发送。慢客户端只会拖慢自己那一轮，
 *   不会把整个房间的锁占住（这是原 Go 实现做对的地方，照搬）；
 * - 新成员加入时补发全量 state 快照，缺席期间错过的增量由快照覆盖。
 */

import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { RoomBlueprintStore, RoomEntityOp } from './storage/storageTypes';
import type { ClientId, RoomPath } from '../src/core/types';
import { extractRoomPathFromWsPathname, normalizeRoomPath } from '../src/core/sync/roomPath';
import {
  isPlainRecord,
  isVersionedRecord,
  parseBinaryRpcMeta,
  parseClientId,
  parseWireMessage,
  type RpcRequestFrame,
  type RpcResponseFrame,
  type VersionedRecord,
} from '../src/core/boundarySchemas';
import { MAX_RECORDS_PER_COLLECTION, ROOM_COLLECTIONS, RoomState, type RoomCollection } from './roomState';
import { createDefaultWsUpgradeAuthorizer, type WsUpgradeDecision } from './gate';
import { decodeBinaryRpcFrame, encodeBinaryRpcFrame } from '../src/core/net/rpcBinaryFrame';

export type { RpcRequestFrame, RpcResponseFrame };

const COLLECTIONS = ROOM_COLLECTIONS;
type Collection = RoomCollection;

interface Member {
  socket: WebSocket;
  cid: ClientId;
  alive: boolean;
  readOnly: boolean;
  actor?: string;
  /** 分区权限（zone ACL）评估用的角色；admin 来自 save key / save cookie / noAuth 模式。 */
  role: 'admin' | 'member' | 'guest';
}

interface Room {
  name: RoomPath;
  members: Map<WebSocket, Member>;
}

// ── 容量上限：全部显式设限，避免无界增长（原 Go 实现缺这一层） ────────────
const MAX_ROOMS = 64;
const MAX_MEMBERS_PER_ROOM = 32;
const MAX_FRAME_BYTES = 4 * 1024 * 1024; // 协同房间单帧 4MB，够放下整份 blueprint
const HEARTBEAT_MS = 30_000;
/** 空房间保留时长：最后一人离开后 30 分钟无人回来才回收，避免"人都走了数据就没了"。 */
const ROOM_IDLE_TTL_MS = 30 * 60_000;
export interface RoomServerHandle {
  close: () => Promise<void>;
  stats: () => { rooms: number; members: number };
  syncPublishedBlueprint: (roomName: string, blueprint: unknown) => void;
  broadcastGhostDiff: (roomName: string, ghostDiff: unknown) => void;
  flushRoomSnapshot: (roomName: string) => Promise<Record<string, unknown> | null>;
  getRoomSnapshot: (roomName: string) => Promise<Record<string, unknown> | null>;
  applySystemNodePatch: (roomName: string, node: VersionedRecord) => boolean;
}

/**
 * RPC 处理器：把一帧 rpc_req 交给真正的后端处理，返回结果帧。
 *
 * 由调用方注入（server.ts 里接到 Express 上），这样 roomServer.ts 不依赖 Express，
 * 也便于单测里塞一个假处理器。
 */
export type RpcHandler = (frame: RpcRequestFrame) => Promise<RpcResponseFrame>;

/**
 * 把 WebSocket 房间服务挂到已有的 http.Server 上（与 Express 共用端口）。
 * 默认路径 /ws，正好是前端 App.tsx 里 ws://localhost:8787/ws 的默认值。
 *
 * rpcHandler 可选：不传则 rpc_req 一律回 501，房间功能不受影响。
 */
export function attachRoomServer(
  httpServer: HttpServer,
  wsPath = '/ws',
  rpcHandler?: RpcHandler,
  _persistDir?: string,
  verifyToken?: (token: string) => boolean,
  getRoomStore?: (roomName: string) => RoomBlueprintStore,
  authorizeWsUpgrade?: (req: IncomingMessage) => WsUpgradeDecision,
  onRoomMutation?: (roomName: string) => void
): RoomServerHandle {
  const rooms = new Map<RoomPath, Room>();
  const states = new Map<RoomPath, RoomState>();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    handleProtocols: (protocols) => (protocols.has('atlas-v1') ? 'atlas-v1' : false),
  });

  function send(socket: WebSocket, msg: unknown): boolean {
    if (socket.readyState !== socket.OPEN) return false;
    try {
      socket.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** 广播：锁内只拷目标列表，解锁后逐个发送。慢客户端只影响自己。 */
  function broadcast(room: Room, msg: unknown, except?: WebSocket): void {
    const targets: WebSocket[] = [];
    for (const member of room.members.values()) {
      if (member.socket !== except) targets.push(member.socket);
    }
    for (const socket of targets) {
      if (!send(socket, msg)) {
        // 发送失败即视为死连接，走 leave 广播 peer_left 并记录空闲时间后再终结连接。
        leave(room, socket);
        try {
          socket.terminate();
        } catch {
          /* ignore */
        }
      }
    }
  }

  // 房间状态比连接活得久：最后一个人离开时不立刻销毁，否则房间里已积累的数据全丢，
  // 下一个人进来是空的。改为记一个空闲时间戳，由清扫任务在超过 ROOM_IDLE_TTL_MS 后回收。
  const idleSince = new Map<RoomPath, number>();
  const hydratedRooms = new Set<RoomPath>();
  const hydrationPromises = new Map<RoomPath, Promise<void>>();
  const persistTimers = new Map<RoomPath, ReturnType<typeof setTimeout>>();
  const persistLocks = new Map<RoomPath, Promise<void>>();
  const pendingEntityOps = new Map<RoomPath, Map<string, RoomEntityOp>>();
  const pendingFullSync = new Set<RoomPath>();

  const queueEntityOp = (roomName: RoomPath, op: RoomEntityOp): void => {
    let bucket = pendingEntityOps.get(roomName);
    if (!bucket) {
      bucket = new Map();
      pendingEntityOps.set(roomName, bucket);
    }
    bucket.set(`${op.kind}:${op.id}`, op);
  };

  const runRoomPersistSerialized = (roomName: RoomPath, task: () => Promise<void>): Promise<void> => {
    const prev = persistLocks.get(roomName) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(task)
      .finally(() => {
        if (persistLocks.get(roomName) === next) {
          persistLocks.delete(roomName);
        }
      });
    persistLocks.set(roomName, next);
    return next;
  };

  const persistRoomChanges = async (roomName: RoomPath, recordHistory: boolean): Promise<void> => {
    if (!getRoomStore || roomName === '__rpc__') return;
    const st = states.get(roomName);
    if (!st) return;
    const store = getRoomStore(roomName);
    const needFull = pendingFullSync.delete(roomName);
    const opsMap = pendingEntityOps.get(roomName);
    pendingEntityOps.delete(roomName);
    const ops = opsMap ? Array.from(opsMap.values()) : [];

    if (!needFull && ops.length > 0 && typeof store.applyEntityOps === 'function') {
      await store.applyEntityOps(ops);
      if (recordHistory) {
        await store.recordHistory('collab', { summary: '协同增量自动保存' });
      }
      return;
    }
    const snap = st.snapshot();
    await store.writeBlueprint(snap);
    if (recordHistory) {
      await store.recordHistory('collab', { summary: '协同增量自动保存', blueprint: snap });
    }
  };

  const schedulePersistRoom = (roomName: RoomPath, op?: RoomEntityOp) => {
    if (!getRoomStore || roomName === '__rpc__') return;
    if (op) {
      queueEntityOp(roomName, op);
    } else {
      pendingFullSync.add(roomName);
    }
    const prev = persistTimers.get(roomName);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      persistTimers.delete(roomName);
      void runRoomPersistSerialized(roomName, () => persistRoomChanges(roomName, true)).catch(() => {});
    }, 600);
    timer.unref?.();
    persistTimers.set(roomName, timer);
  };

  function leave(room: Room, socket: WebSocket): void {
    const member = room.members.get(socket);
    if (!member) return;
    room.members.delete(socket);
    broadcast(room, { t: 'peer_left', cid: member.cid });
    if (room.members.size === 0) idleSince.set(room.name, Date.now());
  }

  function join(
    roomName: RoomPath,
    socket: WebSocket,
    cid: ClientId,
    opts?: { readOnly?: boolean; actor?: string; role?: 'admin' | 'member' | 'guest' }
  ): Room | null {
    let room = rooms.get(roomName);
    if (!room) {
      if (rooms.size >= MAX_ROOMS) return null;
      room = { name: roomName, members: new Map() };
      rooms.set(roomName, room);
      if (!states.has(roomName)) states.set(roomName, new RoomState());
    }
    if (room.members.size >= MAX_MEMBERS_PER_ROOM) return null;
    const readOnly = Boolean(opts?.readOnly);
    room.members.set(socket, {
      socket,
      cid,
      alive: true,
      readOnly,
      actor: opts?.actor,
      role: opts?.role ?? (readOnly ? 'guest' : 'member'),
    });
    idleSince.delete(roomName);
    return room;
  }

  function handleMessage(socket: WebSocket, room: Room, raw: string, clientIp: string): void {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      send(socket, { t: 'error', error: '消息不是合法 JSON' });
      return;
    }
    if (!isPlainRecord(parsedJson) || typeof parsedJson.t !== 'string') {
      send(socket, { t: 'error', error: '缺少消息类型 t' });
      return;
    }
    if (parsedJson.t !== 'rpc_req' && Buffer.byteLength(raw, 'utf8') > MAX_FRAME_BYTES) {
      send(socket, { t: 'error', error: '协同消息超过 4MB 单帧上限' });
      return;
    }

    // 用闭包里的 room 实例而不是 rooms.get(roomName)：
    // 房间可能因成员全走而被销毁、随后同名新房间重建，此时旧 socket 的消息不应打进新房。
    const currentMember = room.members.get(socket);
    if (!currentMember) {
      send(socket, { t: 'error', error: '尚未加入房间' });
      return;
    }
    const state = states.get(room.name);
    if (!state) {
      send(socket, { t: 'error', error: '房间状态不存在' });
      return;
    }

    const parsed = parseWireMessage(parsedJson);
    if (!parsed.ok) {
      send(socket, { t: 'error', error: parsed.error });
      return;
    }
    const msg = parsed.message;

    if (
      currentMember.readOnly &&
      (msg.t === 'state' ||
        msg.t === 'upsert_node' ||
        msg.t === 'upsert_ann' ||
        msg.t === 'upsert_edge' ||
        msg.t === 'delete_node' ||
        msg.t === 'delete_ann' ||
        msg.t === 'delete_edge')
    ) {
      send(socket, { t: 'error', error: '只读连接无权修改房间状态' });
      return;
    }

    switch (msg.t) {
      case 'state': {
        // 整份 blueprint 不能直接覆盖：逐条走 upsert 裁决，同时强制执行与 upsert_node / upsert_ann 一致的 Zone ACL 校验。
        const incoming = msg.blueprint;
        const snap = state.snapshot();
        const zoneUser = {
          actor: currentMember.actor || currentMember.cid,
          role: currentMember.role,
        };
        let changed = false;
        let denied = false;
        for (const kind of COLLECTIONS) {
          const src = incoming[kind];
          if (!isPlainRecord(src)) continue;
          let count = 0;
          for (const rec of Object.values(src)) {
            if (count >= MAX_RECORDS_PER_COLLECTION) break;
            if (!isVersionedRecord(rec)) continue;
            if (kind === 'nodes' && currentMember.role !== 'admin') {
              const existingNode = snap.nodes?.[rec.id];
              const existingAccess = evaluateZoneAccess(existingNode as any, snap.annotations as any, zoneUser);
              const incomingAccess = evaluateZoneAccess(rec as any, snap.annotations as any, zoneUser);
              const workflowChanged =
                JSON.stringify((existingNode as any)?.workflow ?? null) !==
                JSON.stringify((rec as any)?.workflow ?? null);
              if (
                !existingAccess.canWrite ||
                !incomingAccess.canWrite ||
                (workflowChanged && (!existingAccess.canRun || !incomingAccess.canRun))
              ) {
                denied = true;
                count += 1;
                continue;
              }
            } else if (kind === 'annotations' && currentMember.role !== 'admin') {
              const existingAnn = snap.annotations?.[rec.id];
              const incomingAcl = (rec as any)?.acl;
              if (JSON.stringify(existingAnn?.acl ?? null) !== JSON.stringify(incomingAcl ?? null)) {
                denied = true;
                count += 1;
                continue;
              }
              if (existingAnn?.acl) {
                const selfZone = { [existingAnn.id]: existingAnn };
                if (!evaluateZoneAccess(existingAnn as any, selfZone as any, zoneUser).canWrite) {
                  denied = true;
                  count += 1;
                  continue;
                }
              }
            }
            if (state.upsert(kind, rec)) changed = true;
            count += 1;
          }
        }
        if (denied) {
          send(socket, { t: 'error', error: 'state 帧包含受分区写锁保护的记录，已拒绝越权条目' });
        }
        if (changed) {
          schedulePersistRoom(room.name);
          broadcast(room, { t: 'state', blueprint: state.snapshot() }, socket);
          onRoomMutation?.(room.name);
        }
        return;
      }
      case 'focus_node': {
        broadcast(room, { t: 'peer_focus', cid: currentMember.cid, nodeId: msg.nodeId }, socket);
        return;
      }
      case 'upsert_node': {
        const snap = state.snapshot();
        const zoneUser = {
          actor: currentMember.actor || currentMember.cid,
          role: currentMember.role,
        };
        const existingNode = snap.nodes?.[msg.node.id];
        const existingAccess = evaluateZoneAccess(existingNode as any, snap.annotations as any, zoneUser);
        const incomingAccess = evaluateZoneAccess(msg.node as any, snap.annotations as any, zoneUser);
        if (!existingAccess.canWrite || !incomingAccess.canWrite) {
          send(socket, { t: 'error', error: '该分区已对你加写锁（write lock），无权修改此节点' });
          return;
        }
        const workflowChanged =
          JSON.stringify((existingNode as any)?.workflow ?? null) !==
          JSON.stringify((msg.node as any)?.workflow ?? null);
        if (workflowChanged && (!existingAccess.canRun || !incomingAccess.canRun)) {
          send(socket, { t: 'error', error: '该分区已对你加运行锁（run lock），无权修改此节点工作流状态' });
          return;
        }
        if (!state.upsert('nodes', msg.node)) return;
        schedulePersistRoom(room.name, { op: 'upsert', kind: 'node', id: msg.node.id, record: state.get('nodes', msg.node.id) ?? msg.node });
        broadcast(room, msg, socket);
        onRoomMutation?.(room.name);
        return;
      }
      case 'upsert_ann': {
        // 分区本身（带 acl 的 annotation）不能由无权者改写：否则任何成员只要
        // upsert_ann 把自己的 actor 加进 acl.users 就能绕过整张写锁。
        const snap = state.snapshot();
        const existingAnn = snap.annotations?.[msg.annotation.id];
        if (existingAnn?.acl && currentMember.role !== 'admin') {
          const zoneUser = { actor: currentMember.actor || currentMember.cid, role: currentMember.role };
          const selfZone = { [existingAnn.id]: existingAnn };
          if (!evaluateZoneAccess(existingAnn as any, selfZone as any, zoneUser).canWrite) {
            send(socket, { t: 'error', error: '该分区的权限策略由管理员维护，无权改写' });
            return;
          }
        }
        if (!state.upsert('annotations', msg.annotation)) return;
        schedulePersistRoom(room.name, { op: 'upsert', kind: 'annotation', id: msg.annotation.id, record: state.get('annotations', msg.annotation.id) ?? msg.annotation });
        broadcast(room, msg, socket);
        return;
      }
      case 'upsert_edge': {
        if (currentMember.role !== 'admin') {
          const snap = state.snapshot();
          const zoneUser = { actor: currentMember.actor || currentMember.cid, role: currentMember.role };
          const rawEdge = msg.edge as unknown as Record<string, unknown>;
          const incomingEdge = { id: String(rawEdge.id || ''), source: String(rawEdge.source || ''), target: String(rawEdge.target || '') };
          const existingEdge = (snap.edges?.[incomingEdge.id] ?? null) as { source?: unknown; target?: unknown } | null;
          const endpointIds = new Set<string>([
            incomingEdge.source,
            incomingEdge.target,
            ...(typeof existingEdge?.source === 'string' ? [existingEdge.source] : []),
            ...(typeof existingEdge?.target === 'string' ? [existingEdge.target] : []),
          ]);
          for (const endpointId of endpointIds) {
            const endpointNode = snap.nodes?.[endpointId];
            if (endpointNode && !evaluateZoneAccess(endpointNode as any, snap.annotations as any, zoneUser).canWrite) {
              send(socket, { t: 'error', error: '连线端点位于受写锁保护的分区，无权增删改此连线' });
              return;
            }
          }
        }
        if (!state.upsert('edges', msg.edge)) return;
        schedulePersistRoom(room.name, { op: 'upsert', kind: 'edge', id: msg.edge.id, record: state.get('edges', msg.edge.id) ?? msg.edge });
        broadcast(room, msg, socket);
        return;
      }
      case 'delete_node':
      case 'delete_ann':
      case 'delete_edge': {
        const kind: Collection =
          msg.t === 'delete_node' ? 'nodes' : msg.t === 'delete_ann' ? 'annotations' : 'edges';
        // 删除同样受分区写锁约束：只校验 upsert 不够，delete_node 是一条绕过写锁的捷径，
        // delete_edge 可拆掉锁定分区节点的连线，delete_ann 能直接拆掉分区本身。管理员（save key / noAuth）不在此列。
        if (currentMember.role !== 'admin') {
          const snap = state.snapshot();
          const zoneUser = { actor: currentMember.actor || currentMember.cid, role: currentMember.role };
          if (kind === 'nodes') {
            const existingNode = snap.nodes?.[msg.id];
            if (existingNode && !evaluateZoneAccess(existingNode as any, snap.annotations as any, zoneUser).canWrite) {
              send(socket, { t: 'error', error: '该分区已对你加写锁（write lock），无权删除此节点' });
              return;
            }
          } else if (kind === 'edges') {
            const existingEdge = snap.edges?.[msg.id] as { source?: string; target?: string } | undefined;
            if (existingEdge) {
              for (const endpointId of [existingEdge.source, existingEdge.target].filter(
                (id): id is string => typeof id === 'string' && id.length > 0
              )) {
                const endpointNode = snap.nodes?.[endpointId];
                if (endpointNode && !evaluateZoneAccess(endpointNode as any, snap.annotations as any, zoneUser).canWrite) {
                  send(socket, { t: 'error', error: '连线端点位于受写锁保护的分区，无权删除此连线' });
                  return;
                }
              }
            }
          } else {
            const existingAnn = snap.annotations?.[msg.id];
            if (existingAnn?.acl) {
              const selfZone = { [existingAnn.id]: existingAnn };
              if (!evaluateZoneAccess(existingAnn as any, selfZone as any, zoneUser).canWrite) {
                send(socket, { t: 'error', error: '该分区的权限策略由管理员维护，无权删除' });
                return;
              }
            }
          }
        }
        // 服务端钳制 delete rev：RoomState.remove() 内部用 max(existing.rev, tombstone.rev)
        // 并限制 MAX_DELETE_REV_DELTA，恶意客户端伪造未来 rev 也无法压制后续合法写入。
        // cid 同样以握手期登记的身份为准：帧体里的 cid 可被伪造，用它会给别人"栽赃"
        // 墓碑归属，让对端把这次删除算到另一个客户端头上。
        const delCid = room.members.get(socket)?.cid || (msg.cid?.trim() ? msg.cid.trim() : undefined);
        const clamped = state.remove(kind, msg.id, { rev: msg.rev, cid: delCid });
        const entityKind = kind === 'nodes' ? 'node' : kind === 'annotations' ? 'annotation' : 'edge';
        schedulePersistRoom(room.name, { op: 'delete', kind: entityKind, id: msg.id });
        // 广播服务端钳制后的 rev/cid，防止恶意客户端伪造极大 rev 毒化在线对端本地 CRDT 墓碑
        broadcast(room, { ...msg, rev: clamped.rev, cid: clamped.cid }, socket);
        return;
      }
      case 'hello':
        // 客户端在 onopen 时会补发 hello（连接 URL 里已带 room/cid），忽略即可。
        return;
      case 'rpc_req': {
        // 前端的 /api/* 请求在这里下船：整包交给注入的后端处理器，结果按 id 送回去。
        // 注意：这是异步的，但不需要 await——多个请求可以并发在途，各自带 id 配对。
        // 强制使用握手期计算的真实客户端 IP，绝不采信客户端 JSON 帧内自报的 clientIp
        const frame: RpcRequestFrame = { ...msg, clientIp };
        if (!rpcHandler) {
          send(socket, {
            t: 'rpc_res',
            id: frame.id,
            status: 501,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ ok: false, error: '服务端未启用 RPC 转发' }),
            bodyEncoding: 'text',
          } satisfies RpcResponseFrame);
          return;
        }
        void rpcHandler(frame)
          .then((res) => {
            if (res.bodyEncoding === 'binary' && res.rawBody) {
              if (socket.readyState === 1) {
                const bin = encodeBinaryRpcFrame(
                  {
                    t: 'rpc_res',
                    id: res.id,
                    status: res.status,
                    headers: res.headers,
                    bodyEncoding: 'binary',
                  },
                  res.rawBody
                );
                socket.send(bin);
              }
              return;
            }
            send(socket, res);
          })
          .catch((err: unknown) => {
            // 处理器自己炸了也要回一帧，否则客户端会一直等到超时。
            send(socket, {
              t: 'rpc_res',
              id: frame.id,
              status: 500,
              headers: { 'content-type': 'application/json; charset=utf-8' },
              body: JSON.stringify({
                ok: false,
                error: `RPC 处理失败：${err instanceof Error ? err.message : String(err)}`,
              }),
              bodyEncoding: 'text',
            } satisfies RpcResponseFrame);
          });
        return;
      }
      case 'rtc_offer':
      case 'rtc_answer':
      case 'rtc_ice': {
        const senderCid = room.members.get(socket)?.cid || '';
        const toCid = msg.to.trim();
        if (!senderCid || !toCid || toCid === senderCid) return;
        for (const member of room.members.values()) {
          if (member.cid === toCid) {
            send(member.socket, { ...msg, from: senderCid });
            break;
          }
        }
        return;
      }
      default: {
        const _exhaustive: never = msg;
        return _exhaustive;
      }
    }
  }

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    const parsedRoom = extractRoomPathFromWsPathname(url.pathname, wsPath, url.searchParams.get('room'));
    if (!parsedRoom.matched) {
      // 不归房间服务处理。只有在确实存在其他 upgrade 监听器时才让位；否则明确回 404 并关掉。
      if (httpServer.listenerCount('upgrade') > 1) return;
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const wsGate = authorizeWsUpgrade ?? createDefaultWsUpgradeAuthorizer({ verifyToken });
    const decision = wsGate(req);
    if (!decision.ok) {
      const line = decision.status === 403 ? 'HTTP/1.1 403 Forbidden' : 'HTTP/1.1 401 Unauthorized';
      socket.write(`${line}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }
    const clientIp = decision.clientIp;

    const roomName = parsedRoom.roomPath;
    const cid = parseClientId(url.searchParams.get('cid'), 100);
    if (!roomName || roomName.length > 100) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!cid) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // 角色用于分区 ACL：save key / save cookie / noAuth 模式在 gate 层被标成
      // `admin` / `no-auth`，这里据此还原 admin，否则管理员会被自己设的写锁拦住。
      const role: 'admin' | 'member' | 'guest' =
        decision.actor === 'admin' || decision.actor === 'no-auth'
          ? 'admin'
          : decision.readOnly
            ? 'guest'
            : 'member';
      const room = join(roomName, ws, cid, { readOnly: decision.readOnly, actor: decision.actor, role });
      if (!room) {
        try {
          ws.send(JSON.stringify({ t: 'error', error: '房间已满或达到房间数量上限' }));
        } catch {
          /* ignore */
        }
        ws.close();
        return;
      }

      const state = states.get(roomName);
      // 新成员立刻拿到全量快照，补齐入房前错过的一切。
      if (state && state.size > 0) {
        send(ws, { t: 'state', blueprint: state.snapshot() });
      } else if (roomName !== '__rpc__' && !hydratedRooms.has(roomName) && !hydrationPromises.has(roomName)) {
        const hydrateTask = (async () => {
          const initialBp = getRoomStore ? await getRoomStore(roomName).readBlueprint().catch(() => null) : null;
          if (isPlainRecord(initialBp) && state) {
            let restored = false;
            for (const kind of COLLECTIONS) {
              const col = initialBp[kind];
              if (!isPlainRecord(col)) continue;
              for (const rec of Object.values(col)) {
                if (isVersionedRecord(rec) && state.upsert(kind, rec)) restored = true;
              }
            }
            if (restored && state.size > 0) {
              const snapMsg = { t: 'state', blueprint: state.snapshot() };
              for (const m of room.members.values()) {
                send(m.socket, snapMsg);
              }
            }
          }
          hydratedRooms.add(roomName);
        })().finally(() => {
          hydrationPromises.delete(roomName);
        });
        hydrationPromises.set(roomName, hydrateTask);
      }
      if (room.name !== '__rpc__') {
        const existingPeers = [...room.members.values()]
          .map((m) => m.cid)
          .filter((c) => c !== cid);
        if (existingPeers.length > 0) {
          send(ws, { t: 'peers', peers: existingPeers });
        }
      }
      broadcast(room, { t: 'peer_joined', cid }, ws);

      ws.on('message', (data, isBinary) => {
        const member = room.members.get(ws);
        if (member) member.alive = true;
        if (isBinary) {
          if (room.name !== '__rpc__') {
            send(ws, { t: 'error', error: '普通协同房间不接受二进制帧' });
            return;
          }
          const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
          const decoded = decodeBinaryRpcFrame(rawBuf);
          if (!decoded) {
            send(ws, { t: 'error', error: '二进制 RPC 帧格式无效' });
            return;
          }
          const parsedBin = parseBinaryRpcMeta(decoded.meta, decoded.payload, clientIp);
          if (!parsedBin.ok) {
            send(ws, { t: 'error', error: parsedBin.error });
            return;
          }
          const binFrame = parsedBin.frame;
          if (!rpcHandler) {
            send(ws, {
              t: 'rpc_res',
              id: binFrame.id,
              status: 501,
              headers: { 'content-type': 'application/json; charset=utf-8' },
              body: JSON.stringify({ ok: false, error: '服务端未启用 RPC 转发' }),
              bodyEncoding: 'text',
            } satisfies RpcResponseFrame);
            return;
          }
          void rpcHandler(binFrame)
            .then((res) => {
              if (res.bodyEncoding === 'binary' && res.rawBody && ws.readyState === 1) {
                ws.send(
                  encodeBinaryRpcFrame(
                    { t: 'rpc_res', id: res.id, status: res.status, headers: res.headers, bodyEncoding: 'binary' },
                    res.rawBody
                  )
                );
                return;
              }
              send(ws, res);
            })
            .catch((err: unknown) => {
              send(ws, {
                t: 'rpc_res',
                id: binFrame.id,
                status: 500,
                headers: { 'content-type': 'application/json; charset=utf-8' },
                body: JSON.stringify({ ok: false, error: `RPC 处理失败：${err instanceof Error ? err.message : String(err)}` }),
                bodyEncoding: 'text',
              } satisfies RpcResponseFrame);
            });
          return;
        }
        handleMessage(ws, room, String(data), clientIp);
      });
      ws.on('pong', () => {
        const member = room.members.get(ws);
        if (member) member.alive = true;
      });
      ws.on('close', () => leave(room, ws));
      ws.on('error', () => leave(room, ws));
    });
  });

  // 心跳：把上一轮没响应 pong 的连接判死摘掉，防止半开连接永久占位
  // （原 Go 实现缺这一层，浏览器进程被杀后会留下 phantom member）。
  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      for (const member of [...room.members.values()]) {
        if (!member.alive) {
          leave(room, member.socket);
          try {
            member.socket.terminate();
          } catch {
            /* ignore */
          }
          continue;
        }
        member.alive = false;
        try {
          member.socket.ping();
        } catch {
          /* ignore */
        }
      }
      // 成员被心跳摘光后，开始计空闲；超过 TTL 才真正回收状态。
      if (room.members.size === 0 && !idleSince.has(room.name)) {
        idleSince.set(room.name, now);
      }
      const idleAt = idleSince.get(room.name);
      if (idleAt !== undefined && room.members.size === 0 && now - idleAt > ROOM_IDLE_TTL_MS) {
        rooms.delete(room.name);
        states.delete(room.name);
        hydratedRooms.delete(room.name);
        hydrationPromises.delete(room.name);
        idleSince.delete(room.name);
        persistLocks.delete(room.name);
      }
    }
    for (const st of states.values()) {
      st.pruneTombstones(now);
    }
  }, HEARTBEAT_MS);
  heartbeat.unref?.();

  return {
    stats: () => ({
      rooms: rooms.size,
      members: [...rooms.values()].reduce((sum, r) => sum + r.members.size, 0),
    }),
    async flushRoomSnapshot(rawRoomName: string): Promise<Record<string, unknown> | null> {
      if (!rawRoomName || rawRoomName === '__rpc__') return null;
      const roomName = normalizeRoomPath(rawRoomName);
      const pendingHydration = hydrationPromises.get(roomName);
      if (pendingHydration) {
        await pendingHydration;
      }
      const st = states.get(roomName);
      if (!st) return null;
      // 若房间刚创建且尚未完成磁盘水合、也无待落盘 WS 编辑，绝不返回空快照遮蔽磁盘数据
      if (!hydratedRooms.has(roomName) && !persistTimers.has(roomName)) return null;
      const timer = persistTimers.get(roomName);
      if (timer) {
        clearTimeout(timer);
        persistTimers.delete(roomName);
      }
      const snap = st.snapshot();
      if (getRoomStore && timer) {
        try {
          await runRoomPersistSerialized(roomName, () => persistRoomChanges(roomName, false));
        } catch {
          // 落盘失败时仍返回内存最新快照，确保调用方不读到旧盘数据
        }
      }
      return snap;
    },
    async getRoomSnapshot(rawRoomName: string): Promise<Record<string, unknown> | null> {
      if (!rawRoomName || rawRoomName === '__rpc__') return null;
      const roomName = normalizeRoomPath(rawRoomName);
      const pendingHydration = hydrationPromises.get(roomName);
      if (pendingHydration) {
        await pendingHydration;
      }
      const existingState = states.get(roomName);
      const st = existingState ?? new RoomState();
      const ephemeral = !existingState;
      if (!hydratedRooms.has(roomName) && st.size === 0 && getRoomStore) {
        let hydrate = hydrationPromises.get(roomName);
        if (!hydrate) {
          hydrate = (async () => {
            const initialBp = await getRoomStore(roomName).readBlueprint().catch(() => null);
            if (isPlainRecord(initialBp)) {
              for (const kind of COLLECTIONS) {
                const col = initialBp[kind];
                if (!isPlainRecord(col)) continue;
                for (const rec of Object.values(col)) {
                  if (isVersionedRecord(rec)) st.upsert(kind, rec);
                }
              }
            }
            if (!ephemeral) hydratedRooms.add(roomName);
          })().finally(() => {
            hydrationPromises.delete(roomName);
          });
          hydrationPromises.set(roomName, hydrate);
        }
        await hydrate;
      }
      return st.size > 0 ? st.snapshot() : null;
    },
    applySystemNodePatch(rawRoomName: string, node: VersionedRecord): boolean {
      if (!rawRoomName || rawRoomName === '__rpc__' || !isVersionedRecord(node)) return false;
      const roomName = normalizeRoomPath(rawRoomName);
      let st = states.get(roomName);
      if (!st) {
        st = new RoomState();
        states.set(roomName, st);
      }
      if (!st.upsert('nodes', node)) return false;
      hydratedRooms.add(roomName);
      schedulePersistRoom(roomName, { op: 'upsert', kind: 'node', id: node.id, record: st.get('nodes', node.id) ?? node });
      const room = rooms.get(roomName);
      if (room) {
        const merged = st.get('nodes', node.id) ?? node;
        broadcast(room, { t: 'upsert_node', node: merged });
      }
      return true;
    },
    broadcastGhostDiff(rawRoomName: string, ghostDiff: unknown) {
      if (!rawRoomName || rawRoomName === '__rpc__') return;
      const roomName = normalizeRoomPath(rawRoomName);
      const room = rooms.get(roomName);
      if (room) {
        broadcast(room, { t: 'ghost_diff', ghostDiff: ghostDiff ?? null });
      }
    },
    syncPublishedBlueprint(rawRoomName: string, blueprint: unknown) {
      if (!rawRoomName || rawRoomName === '__rpc__' || !isPlainRecord(blueprint)) return;
      const roomName = normalizeRoomPath(rawRoomName);
      const pendingTimer = persistTimers.get(roomName);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        persistTimers.delete(roomName);
      }
      pendingEntityOps.delete(roomName);
      pendingFullSync.delete(roomName);
      let st = states.get(roomName);
      if (!st) {
        st = new RoomState();
        states.set(roomName, st);
      }
      st.replaceSnapshot(blueprint);
      hydratedRooms.add(roomName);
      const room = rooms.get(roomName);
      if (room) {
        broadcast(room, { t: 'state', blueprint: st.snapshot(), replace: true });
      }
      onRoomMutation?.(roomName);
    },
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(heartbeat);
        const flushTasks: Promise<void>[] = [];
        for (const [rName, t] of persistTimers.entries()) {
          clearTimeout(t);
          const st = states.get(rName);
          if (getRoomStore && st) {
            flushTasks.push(
              runRoomPersistSerialized(rName, () => persistRoomChanges(rName, false)).catch(() => {})
            );
          }
        }
        persistTimers.clear();
        for (const room of rooms.values()) {
          for (const member of room.members.values()) {
            try {
              member.socket.close();
            } catch {
              /* ignore */
            }
          }
        }
        rooms.clear();
        states.clear();
        hydratedRooms.clear();
        hydrationPromises.clear();
        idleSince.clear();
        wss.close(() => {
          void Promise.allSettled(flushTasks).finally(() => resolve());
        });
      }),
  };
}
