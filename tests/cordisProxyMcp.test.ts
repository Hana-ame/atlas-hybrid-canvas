import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startAtlasServer } from '../server/index';
import { createMcpRequestHandler } from '../server/mcpServer';
import { openRoomDiskStore } from '../server/sqliteStore';
import { AssistantBus } from '../src/core/assistant';
import { defineCardBlockPlugin } from '../src/core/cordis';
import { CanvasStore } from '../src/core/store';
import { createAtlasCordisContext, createInitialCardsFromCordis } from '../src/plugins/bootstrap';

test('Cordis：全部内置积木与卡片预设经 Cordis 集成，支持自定义插件注册与卸载', () => {
  const ctx = createAtlasCordisContext();
  assert.equal(ctx.listBlocks().length, 12);
  assert.equal(ctx.listCardPresets().length, 4);

  const dispose = ctx.plugin(
    defineCardBlockPlugin({
      name: 'custom:badge',
      blockType: 'custom_badge',
      displayName: '徽章',
      category: 'custom',
      createDefault: () => ({ type: 'custom_badge', id: 'b1' }),
      summarize: () => '徽章',
      renderPreview: () => null,
      renderEditor: () => null,
    })
  );
  assert.ok(ctx.getBlock('custom_badge'));
  dispose();
  assert.equal(ctx.getBlock('custom_badge'), undefined);
});

test('Assistant 统一反代：前端 AssistantBus -> /api/assistant/forward -> 上游无状态服务 -> 回写单份 vars', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-proxy-'));
  const forwardedCalls: Array<{ url: string; body: string }> = [];

  const mockUpstreamFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    forwardedCalls.push({ url, body: String(init?.body || '') });
    return new Response(
      JSON.stringify({
        ok: true,
        vars: { status: 'approved_via_proxy', score: 99 },
        message: '反代转发成功',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const srv = await startAtlasServer({
    port: 0,
    dataDir: tmpDir,
    upstreams: {
      fn: 'http://pi-runner.internal:8080',
      git: 'http://git-gateway.internal:8081',
      s3: 'http://s3proxy.internal:8082',
    },
    proxyFetchImpl: mockUpstreamFetch,
  });

  try {
    const cordis = createAtlasCordisContext();
    const store = new CanvasStore({
      roomId: 'proxy-room',
      title: '反代测试',
      cards: createInitialCardsFromCordis(cordis),
      edges: [],
      updatedAt: new Date().toISOString(),
    });
    const assistant = new AssistantBus(store, {
      transportConfig: {
        assistantProxyUrl: `http://127.0.0.1:${srv.port}/api/assistant/forward`,
      },
    });

    const fb = await assistant.dispatch({
      cardId: 'card-approval',
      target: 'fn',
      action: '/fn/canvas/approval-gate',
    });

    assert.equal(fb.ok, true);
    assert.equal(forwardedCalls.length, 1);
    assert.equal(forwardedCalls[0].url, 'http://pi-runner.internal:8080/fn/canvas/approval-gate');
    assert.equal(store.getCard('card-approval')!.vars.status, 'approved_via_proxy');

    const badFb = await assistant.dispatch({
      cardId: 'card-approval',
      target: 'fn',
      action: '/fn/../../etc/passwd',
    });
    assert.equal(badFb.ok, false);
    assert.match(badFb.error || '', /invalid_action_path/);
  } finally {
    await srv.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('MCP Server（v2 重构版）：全量 6 工具兼容 + 历史查询与单卡回滚闭环', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-mcp-'));
  const store = await openRoomDiskStore(tmpDir);
  const handle = createMcpRequestHandler(store);

  try {
    const listResp = await handle({ id: 2, method: 'tools/list' });
    const tools = (listResp?.result as { tools: Array<{ name: string }> }).tools;
    assert.deepEqual(
      tools.map((t) => t.name),
      [
        'atlas_list_rooms',
        'atlas_list_templates',
        'atlas_inspect_room',
        'atlas_apply_ops',
        'atlas_get_history',
        'atlas_rollback_room',
      ]
    );

    const cordis = createAtlasCordisContext();
    const approvalCard = cordis.getCardPreset('approval')!.createCard('c-mcp-1');

    // rev #1
    await handle({
      id: 3,
      method: 'tools/call',
      params: {
        name: 'atlas_apply_ops',
        arguments: { roomId: 'mcp-room', ops: [{ type: 'upsert_card', card: approvalCard }] },
      },
    });
    // rev #2
    await handle({
      id: 4,
      method: 'tools/call',
      params: {
        name: 'atlas_apply_ops',
        arguments: {
          roomId: 'mcp-room',
          ops: [{ type: 'patch_vars', cardId: 'c-mcp-1', patch: { status: 'mcp_updated' } }],
        },
      },
    });

    const histResp = await handle({
      id: 5,
      method: 'tools/call',
      params: { name: 'atlas_get_history', arguments: { roomId: 'mcp-room' } },
    });
    const histData = JSON.parse(
      (histResp?.result as { content: Array<{ text: string }> }).content[0].text
    );
    assert.equal(histData.history.length, 2);

    // 通过 MCP 回滚回 rev #1
    await handle({
      id: 6,
      method: 'tools/call',
      params: { name: 'atlas_rollback_room', arguments: { roomId: 'mcp-room', rev: 1, cardId: 'c-mcp-1' } },
    });

    const inspectResp = await handle({
      id: 7,
      method: 'tools/call',
      params: { name: 'atlas_inspect_room', arguments: { roomId: 'mcp-room' } },
    });
    const room = JSON.parse(
      (inspectResp?.result as { content: Array<{ text: string }> }).content[0].text
    );
    assert.equal(room.cards['c-mcp-1'].vars.status, 'pending');
  } finally {
    store.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
