import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startAtlasServer } from '../server/index';
import { PER_ROOM_SQLITE_DDL } from '../server/sqliteStore';
import { AssistantBus } from '../src/core/assistant';
import { CanvasStore } from '../src/core/store';
import { RoomClient } from '../src/core/sync/roomClient';
import { createAtlasCordisContext, createInitialCardsFromCordis } from '../src/plugins/bootstrap';

test('Per-Room SQLite DDL 严格包含 4 张表（room_meta / cards / edges / room_history）', () => {
  const tables = [...PER_ROOM_SQLITE_DDL.matchAll(/CREATE TABLE IF NOT EXISTS\s+(\w+)/g)].map(
    (m) => m[1]
  );
  assert.deepEqual(tables, ['room_meta', 'cards', 'edges', 'room_history']);
});

test('端到端闭环：落盘 -> 历史版本 -> 克隆 -> 导出下载 -> 单卡回滚 -> 重启恢复', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-v2-'));
  try {
    const srv1 = await startAtlasServer({ port: 0, dataDir: tmpDir });
    const base = `http://127.0.0.1:${srv1.port}`;
    const client1 = new RoomClient({ baseUrl: base });
    const cordis = createAtlasCordisContext();

    const store = new CanvasStore({
      roomId: 'demo-room',
      title: '演示房间',
      cards: createInitialCardsFromCordis(cordis),
      edges: [{ id: 'e-1', source: 'card-approval', target: 'card-pi' }],
      updatedAt: new Date().toISOString(),
    });
    await client1.saveRoom(store.getSnapshot()); // rev #1: threshold=50, status=pending

    const assistant = new AssistantBus(store, {
      transports: {
        fn: async () => ({
          ok: true,
          varsPatch: { status: 'approved', score: 98 },
          message: 'ok',
        }),
      },
    });
    await assistant.dispatch({
      cardId: 'card-approval',
      target: 'fn',
      action: '/fn/canvas/approval-gate',
    });
    await client1.saveRoom(store.getSnapshot()); // rev #2: status=approved

    // 1) 历史版本查询
    const hist = await client1.getHistory('demo-room');
    assert.equal(hist.length, 2);
    assert.equal(hist[0].rev, 2);

    // 2) 房间克隆
    const cloned = await client1.cloneRoom('demo-room', 'demo-room-copy');
    assert.equal(cloned.roomId, 'demo-room-copy');
    assert.equal(cloned.cards['card-approval'].vars.status, 'approved');

    // 3) 房间下载导出
    const exportRes = await fetch(client1.getExportUrl('demo-room', 'json'));
    assert.equal(exportRes.status, 200);
    const exported = (await exportRes.json()) as { roomId: string };
    assert.equal(exported.roomId, 'demo-room');

    // 4) 单卡片回滚到 rev #1
    const rolled = await client1.rollbackRoom('demo-room', 1, 'card-approval');
    assert.equal(rolled.cards['card-approval'].vars.status, 'pending');
    await srv1.close();

    // 5) 重启服务验证持久化还原
    const srv2 = await startAtlasServer({ port: 0, dataDir: tmpDir });
    const client2 = new RoomClient({ baseUrl: `http://127.0.0.1:${srv2.port}` });
    const restored = await client2.loadRoom('demo-room');
    const restoredClone = await client2.loadRoom('demo-room-copy');
    await srv2.close();

    assert.equal(restored?.cards['card-approval'].vars.status, 'pending');
    assert.equal(restoredClone?.cards['card-approval'].vars.status, 'approved');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
