/**
 * @file mcpServer.ts
 * @description 零外部依赖的 Atlas Hybrid Canvas MCP（Model Context Protocol）stdio 服务端。
 *
 * 兼容 Claude Desktop / Cursor / Gemini CLI 等标准 MCP 客户端（JSON-RPC 2.0 over stdio）。
 * 环境变量：
 * - ATLAS_BASE_URL：后端地址（默认 http://127.0.0.1:8787）
 * - ATLAS_AGENT_API_KEY：Agent 鉴权密钥（不再回退 ATLAS_SAVE_KEY）
 * - ATLAS_DEFAULT_ROOM：默认房间路径（默认 atlas-main）
 *
 * 暴露 6 个 MCP 工具：
 * 1. atlas_list_rooms      — 列出在线活跃与已持久化的房间路径
 * 2. atlas_list_templates  — 列出内置控件与背景模板
 * 3. atlas_inspect_room    — 读取指定房间实时状态摘要与 revision
 * 4. atlas_apply_ops       — 原子批量创建/修改/删除控件、背景与连线（支持 expectedRevision & dryRun）
 * 5. atlas_get_history     — 读取指定房间（或指定节点）的版本历史列表
 * 6. atlas_rollback_room   — 一键回档到历史版本
 */

import fs from 'node:fs';
import readline from 'node:readline';
import { getAgentToolSchema, listAgentTemplates } from '../src/core/runtime/agentOps';
import { DEFAULT_ROOM_PATH, encodeRoomPathForUrl, normalizeRoomPath } from '../src/core/sync/roomPath';

export interface McpRuntimeConfig {
  baseUrl: string;
  apiKey: string;
  defaultRoom: string;
  fetcher?: typeof fetch;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const MCP_PROTOCOL_VERSION = '2024-11-05';
function readPackageVersion(): string {
  try {
    const pkgUrl = new URL('../package.json', import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(pkgUrl, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) return parsed.version.trim();
  } catch {
    // standalone bundle without package.json: keep a safe fallback
  }
  return '0.161.0';
}
const MCP_SERVER_VERSION = readPackageVersion();
const AGENT_TEMPLATE_COUNT = listAgentTemplates().length;

export const MCP_SERVER_INSTRUCTIONS = [
  `Atlas Hybrid Canvas v${MCP_SERVER_VERSION} MCP 服务端（内置 ${AGENT_TEMPLATE_COUNT} 套控件与背景模板，支持实时 WS 协同广播）。`,
  `推荐操作流：1) 用 atlas_list_rooms 发现房间；2) 用 atlas_inspect_room 获取最新 revision 与画布摘要；3) 如需预设组件先调用 atlas_list_templates 查询 ${AGENT_TEMPLATE_COUNT} 套模板 ID；4) 用 atlas_apply_ops 原子提交变更（建议携带 expectedRevision，大改动可先 dryRun: true 预演）；5) 用 atlas_get_history 查看历史并用 atlas_rollback_room 按 version 回档。`,
  '画布契约：',
  '- 布局避让：省略 x/y 时自动防重叠放置；显式布局保持卡片间距 >= 40px，跨卡连线用 controlPoints: [{x, y}] 避让障碍卡片。',
  '- 端口与连线：控件默认单端口限连 1 条边（singleEdgePerPort: true），扇出/扇入需显式设 singleEdgePerPort: false 并定义 inputPorts/outputPorts；connect_edge 支持 sourceHandle/targetHandle/label/name/dashed/strokeStyle/pathType/animated/bidirectional/controlPoints。',
  '- 夜间对比度：Studio Dark 模式下避免深灰字配深底或刺眼纯白填充，推荐高对比主题色（#2563EB / #0EA5E9 / #10B981 / #F59E0B / #8B5CF6）与背景注释 bgOpacity 0.15~0.35（支持 shape: "rect" | "circle"）。',
  '- 结构化积木与 JS 契约：优先用 blocks（自动写入 defaultVars.contents）拼装 text/button/input/slider/pad2d/image/video/pdf/api_poller 等；需自定义逻辑时写 script，可访问 vars / vars.contents / on / onSubmit / emit / broadcast / widgets / canvas。',
].join('\n');

export function getMcpToolsDefinition() {
  const baseTools = getAgentToolSchema();
  return [
    {
      name: 'atlas_list_rooms',
      description: '列出 Atlas Hybrid Canvas 服务端当前活跃（在线 WS 协同）与已持久化的全部房间路径。',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'atlas_list_templates',
      description: `列出 Atlas Hybrid Canvas 内置的全部 ${AGENT_TEMPLATE_COUNT} 套控件与背景模板（含 id、分类与说明），供 create_from_template 使用。`,
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'atlas_inspect_room',
      description: baseTools[0].description,
      inputSchema: baseTools[0].parameters,
    },
    {
      name: 'atlas_apply_ops',
      description: baseTools[1].description,
      inputSchema: baseTools[1].parameters,
    },
    {
      name: 'atlas_get_history',
      description: '获取指定房间的版本历史记录（可按 nodeId 筛选单个控件的变更历史），返回的 version 可用于 atlas_rollback_room。',
      inputSchema: {
        type: 'object',
        properties: {
          room: { type: 'string', description: '房间路径，默认使用 ATLAS_DEFAULT_ROOM' },
          nodeId: { type: 'string', description: '可选：仅返回涉及该控件节点 ID 的历史版本' },
        },
      },
    },
    {
      name: 'atlas_rollback_room',
      description: '将指定房间一键回档到历史版本号（由 historyVersion 或 atlas_get_history 提供），同步广播给全部在线协作者。',
      inputSchema: {
        type: 'object',
        required: ['version'],
        properties: {
          room: { type: 'string', description: '房间路径，默认使用 ATLAS_DEFAULT_ROOM' },
          version: { type: 'number', description: '目标历史版本号（正整数）' },
        },
      },
    },
  ];
}

function asToolTextResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    isError,
  };
}

export async function handleMcpJsonRpcRequest(
  req: JsonRpcRequest,
  cfg: McpRuntimeConfig
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  const doFetch = cfg.fetcher ?? fetch;
  const baseUrl = cfg.baseUrl.replace(/\/+$/, '');

  // JSON-RPC notifications have no id and expect no response
  if (req.method === 'notifications/initialized' || req.method === 'notifications/cancelled') {
    return null;
  }

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'atlas-hybrid-canvas-mcp', version: MCP_SERVER_VERSION },
        instructions: MCP_SERVER_INSTRUCTIONS,
      },
    };
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: getMcpToolsDefinition() },
    };
  }

  if (req.method === 'tools/call') {
    const params = (req.params || {}) as { name?: string; arguments?: Record<string, unknown> };
    const toolName = String(params.name || '');
    const args = (params.arguments || {}) as Record<string, unknown>;

    try {
      if (toolName === 'atlas_list_rooms') {
        const resp = await doFetch(`${baseUrl}/api/agent/rooms`, {
          method: 'GET',
          headers: { 'X-Agent-Api-Key': cfg.apiKey },
        });
        const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
        return {
          jsonrpc: '2.0',
          id,
          result: asToolTextResult(data, !resp.ok),
        };
      }

      if (toolName === 'atlas_list_templates') {
        return {
          jsonrpc: '2.0',
          id,
          result: asToolTextResult({ ok: true, templates: listAgentTemplates() }),
        };
      }

      if (toolName === 'atlas_inspect_room') {
        const room = normalizeRoomPath(typeof args.room === 'string' ? args.room : cfg.defaultRoom);
        const encoded = encodeRoomPathForUrl(room);
        const query = args.full === true ? '?full=1' : '';
        const resp = await doFetch(`${baseUrl}/api/rooms/${encoded}/agent/state${query}`, {
          method: 'GET',
          headers: { 'X-Agent-Api-Key': cfg.apiKey },
        });
        const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
        return {
          jsonrpc: '2.0',
          id,
          result: asToolTextResult(data, !resp.ok),
        };
      }

      if (toolName === 'atlas_apply_ops') {
        const room = normalizeRoomPath(typeof args.room === 'string' ? args.room : cfg.defaultRoom);
        const encoded = encodeRoomPathForUrl(room);
        const resp = await doFetch(`${baseUrl}/api/rooms/${encoded}/ops`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Agent-Api-Key': cfg.apiKey,
          },
          body: JSON.stringify({
            actor: args.actor ?? 'mcp-agent',
            summary: args.summary,
            expectedRevision: args.expectedRevision,
            dryRun: args.dryRun,
            ops: args.ops,
          }),
        });
        const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
        return {
          jsonrpc: '2.0',
          id,
          result: asToolTextResult(data, !resp.ok),
        };
      }

      if (toolName === 'atlas_get_history') {
        const room = normalizeRoomPath(typeof args.room === 'string' ? args.room : cfg.defaultRoom);
        const nodeId = typeof args.nodeId === 'string' && args.nodeId.trim() ? args.nodeId.trim() : '';
        // Use the unambiguous query endpoint: /api/rooms/<room>/agent/history is shadowed by the generic room history route.
        const params = new URLSearchParams({ room });
        if (nodeId) params.set('nodeId', nodeId);
        const resp = await doFetch(`${baseUrl}/api/agent/history?${params.toString()}`, {
          method: 'GET',
          headers: { 'X-Agent-Api-Key': cfg.apiKey },
        });
        const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
        return {
          jsonrpc: '2.0',
          id,
          result: asToolTextResult(data, !resp.ok),
        };
      }

      if (toolName === 'atlas_rollback_room') {
        const room = normalizeRoomPath(typeof args.room === 'string' ? args.room : cfg.defaultRoom);
        const encoded = encodeRoomPathForUrl(room);
        const resp = await doFetch(`${baseUrl}/api/rooms/${encoded}/rollback`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Agent-Api-Key': cfg.apiKey,
          },
          body: JSON.stringify({ version: Number(args.version) }),
        });
        const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
        return {
          jsonrpc: '2.0',
          id,
          result: asToolTextResult(data, !resp.ok),
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: asToolTextResult(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          true
        ),
      };
    }
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}

function isMainEntry(): boolean {
  const entry = process.argv[1] || '';
  return entry.endsWith('mcpServer.ts') || entry.endsWith('mcp-server.mjs');
}

if (isMainEntry()) {
  const cfg: McpRuntimeConfig = {
    baseUrl: (process.env.ATLAS_BASE_URL || 'http://127.0.0.1:8787').trim(),
    apiKey: (process.env.ATLAS_AGENT_API_KEY || '').trim(),
    defaultRoom: normalizeRoomPath(process.env.ATLAS_DEFAULT_ROOM || DEFAULT_ROOM_PATH),
  };

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcRequest;
      const resp = await handleMcpJsonRpcRequest(parsed, cfg);
      if (resp) {
        process.stdout.write(`${JSON.stringify(resp)}\n`);
      }
    } catch (err) {
      const errResp: JsonRpcResponse = {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` },
      };
      process.stdout.write(`${JSON.stringify(errResp)}\n`);
    }
  });
}
