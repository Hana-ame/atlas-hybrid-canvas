import path from 'node:path';
import readline from 'node:readline';
import type { CardRecord, CardState, EdgeRecord, RoomSnapshot } from '../src/core/types';
import { openRoomDiskStore, type RoomDiskStore } from './sqliteStore';

const MCP_PROTOCOL_VERSION = '2024-11-05';
const MCP_SERVER_VERSION = '2.0.0';

/** 全量兼容原版 6 个 MCP 工具 */
export const MCP_TOOLS = [
  {
    name: 'atlas_list_rooms',
    description: '列出所有独立房间 SQLite DB',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'atlas_list_templates',
    description: '列出通过 Cordis 注册的内置卡片预设模板',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'atlas_inspect_room',
    description: '读取指定房间的单份 cards(state + vars) 与 edges',
    inputSchema: {
      type: 'object',
      required: ['roomId'],
      properties: { roomId: { type: 'string' } },
    },
  },
  {
    name: 'atlas_apply_ops',
    description: '对指定房间批量执行卡片增删改（upsert_card / patch_state / patch_vars / delete_card / set_edges）并写入 room_history',
    inputSchema: {
      type: 'object',
      required: ['roomId', 'ops'],
      properties: {
        roomId: { type: 'string' },
        ops: { type: 'array', items: { type: 'object' } },
      },
    },
  },
  {
    name: 'atlas_get_history',
    description: '查询指定房间的历史版本记录（room_history）',
    inputSchema: {
      type: 'object',
      required: ['roomId'],
      properties: {
        roomId: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'atlas_rollback_room',
    description: '将指定房间或单张卡片回滚到指定历史版本号 rev',
    inputSchema: {
      type: 'object',
      required: ['roomId', 'rev'],
      properties: {
        roomId: { type: 'string' },
        rev: { type: 'number' },
        cardId: { type: 'string' },
      },
    },
  },
] as const;

export type McpOp =
  | { type: 'upsert_card'; card: CardRecord }
  | { type: 'patch_state'; cardId: string; patch: Partial<CardState> }
  | { type: 'patch_vars'; cardId: string; patch: Record<string, unknown>; removeKeys?: string[] }
  | { type: 'delete_card'; cardId: string }
  | { type: 'set_edges'; edges: EdgeRecord[] };

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

const BUILTIN_TEMPLATE_SUMMARIES = [
  { presetId: 'approval', title: '审批确认节点', category: '审批' },
  { presetId: 'git', title: 'git card', category: '仓库' },
  { presetId: 'pi', title: 'pi card', category: '助手' },
  { presetId: 'media', title: '媒体资产卡', category: '媒体' },
];

export function createMcpRequestHandler(store: RoomDiskStore) {
  return async function handleMcpRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = req.id ?? null;

    if (req.method === 'notifications/initialized') return null;

    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'atlas-canvas-v2-mcp', version: MCP_SERVER_VERSION },
        },
      };
    }

    if (req.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    }

    if (req.method === 'tools/call') {
      const name = String(req.params?.name || '');
      const args = (req.params?.arguments as Record<string, unknown>) ?? {};

      try {
        let data: unknown;

        if (name === 'atlas_list_rooms') {
          data = { rooms: await store.listRooms(), driver: store.driver };
        } else if (name === 'atlas_list_templates') {
          data = { templates: BUILTIN_TEMPLATE_SUMMARIES };
        } else if (name === 'atlas_inspect_room') {
          const roomId = String(args.roomId || '').trim();
          if (!roomId) throw new Error('missing roomId');
          const room = await store.loadRoom(roomId);
          data = room ?? { roomId, notFound: true, cards: {}, edges: [] };
        } else if (name === 'atlas_apply_ops') {
          const roomId = String(args.roomId || '').trim();
          const ops = Array.isArray(args.ops) ? (args.ops as McpOp[]) : [];
          if (!roomId) throw new Error('missing roomId');

          const now = new Date().toISOString();
          const current: RoomSnapshot = (await store.loadRoom(roomId)) ?? {
            roomId,
            title: roomId,
            cards: {},
            edges: [],
            updatedAt: now,
          };

          for (const op of ops) {
            if (op.type === 'upsert_card' && op.card?.id) {
              current.cards[op.card.id] = { ...op.card, updatedAt: now };
            } else if (op.type === 'patch_state' && current.cards[op.cardId]) {
              current.cards[op.cardId] = {
                ...current.cards[op.cardId],
                state: { ...current.cards[op.cardId].state, ...op.patch },
                updatedAt: now,
              };
            } else if (op.type === 'patch_vars' && current.cards[op.cardId]) {
              const nextVars = { ...current.cards[op.cardId].vars, ...op.patch };
              for (const k of op.removeKeys ?? []) delete nextVars[k];
              current.cards[op.cardId] = {
                ...current.cards[op.cardId],
                vars: nextVars,
                updatedAt: now,
              };
            } else if (op.type === 'delete_card') {
              delete current.cards[op.cardId];
              current.edges = current.edges.filter(
                (e) => e.source !== op.cardId && e.target !== op.cardId
              );
            } else if (op.type === 'set_edges' && Array.isArray(op.edges)) {
              current.edges = op.edges;
            }
          }

          current.updatedAt = now;
          await store.saveRoom(current, { action: 'mcp_apply_ops', summary: `MCP 变更 ${ops.length} 项` });
          data = {
            ok: true,
            roomId,
            cardCount: Object.keys(current.cards).length,
            edgeCount: current.edges.length,
          };
        } else if (name === 'atlas_get_history') {
          const roomId = String(args.roomId || '').trim();
          if (!roomId) throw new Error('missing roomId');
          const limit = typeof args.limit === 'number' ? args.limit : 30;
          data = { roomId, history: await store.getHistory(roomId, limit) };
        } else if (name === 'atlas_rollback_room') {
          const roomId = String(args.roomId || '').trim();
          const rev = Number(args.rev);
          const cardId = typeof args.cardId === 'string' && args.cardId.trim() ? args.cardId.trim() : undefined;
          if (!roomId || !Number.isInteger(rev) || rev <= 0) throw new Error('invalid roomId or rev');
          const rolled = await store.rollbackRoom(roomId, rev, cardId);
          if (!rolled) throw new Error('history_or_card_not_found');
          data = { ok: true, roomId, rev, cardId: cardId ?? null, cardCount: Object.keys(rolled.cards).length };
        } else {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown tool: ${name}` },
          };
        }

        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  };
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('server', 'mcpServer.ts'))) {
  const dataDir = process.env.ATLAS_DATA_DIR || path.resolve(process.cwd(), 'data');
  openRoomDiskStore(dataDir).then((store) => {
    const handle = createMcpRequestHandler(store);
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', async (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const req = JSON.parse(trimmed) as JsonRpcRequest;
        const resp = await handle(req);
        if (resp) process.stdout.write(`${JSON.stringify(resp)}\n`);
      } catch (err) {
        const errResp: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: err instanceof Error ? err.message : 'parse error' },
        };
        process.stdout.write(`${JSON.stringify(errResp)}\n`);
      }
    });
  });
}
