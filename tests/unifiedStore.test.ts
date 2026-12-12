/**
 * @file tests/unifiedStore.test.ts
 * @description Phase 2 统一事务存储层（WAL + 快照压缩 + 崩溃恢复 + 旧 JSON 幂等迁移）测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createAtlasUnifiedStore,
  createUnifiedRoomBlueprintStore,
  detectStorageDriver,
} from '../server/storage/unifiedStore';

test('Phase 2: unifiedStore 串行写入、WAL 持久化、尾部半截崩溃容错与重启恢复', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-unified-wal-'));
  try {
    const driver = await detectStorageDriver(true);
    assert.equal(driver, 'wal-jsonl');

    const engine1 = createAtlasUnifiedStore(dir, { walCompactThreshold: 100 });
    await engine1.ready();

    // 并发触发 5 次房间写入，验证串行队列保证 revision 单调递增至 5
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        engine1.putRoom('team-a/board', {
          version: 1,
          nodes: { [`n${n}`]: { id: `n${n}`, title: `Node ${n}` } },
          edges: {},
        })
      )
    );
    assert.deepEqual(
      results.map((r) => r.revision),
      [1, 2, 3, 4, 5]
    );

    await engine1.putMember({
      memberId: 'alice',
      name: 'Alice',
      role: 'member',
      rooms: ['team-a/*'],
      keyHash: 'hash-alice',
      tokenVersion: 1,
      revoked: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await engine1.close();

    // 模拟断电导致 WAL 尾部出现半截 JSON 行
    const walFile = path.join(dir, 'unified-store', 'atlas-wal.jsonl');
    await fs.appendFile(walFile, '{"op":"put_room","roomPath":"broken-half-line\n', 'utf8');

    // 重启恢复：完整提交的记录全部恢复，尾部损坏行被安全跳过
    const engine2 = createAtlasUnifiedStore(dir);
    await engine2.ready();
    const restoredRoom = await engine2.getRoom('team-a/board');
    assert.ok(restoredRoom);
    assert.equal(restoredRoom.revision, 5);
    const members = await engine2.listMembers();
    assert.equal(members.length, 1);
    assert.equal(members[0].memberId, 'alice');

    // 显式压缩后再次重启恢复
    await engine2.compact();
    const walAfterCompact = await fs.readFile(walFile, 'utf8');
    assert.equal(walAfterCompact, '');
    await engine2.close();

    const engine3 = createAtlasUnifiedStore(dir);
    await engine3.ready();
    assert.equal((await engine3.getRoom('team-a/board'))?.revision, 5);
    assert.equal((await engine3.listRooms()).includes('team-a/board'), true);
    assert.equal(await engine3.deleteMember('alice'), true);
    assert.equal((await engine3.listMembers()).length, 0);
    await engine3.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Phase 2: createUnifiedRoomBlueprintStore 兼容 RoomBlueprintStore 历史过滤与版本回档', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-unified-bp-'));
  try {
    const engine = createAtlasUnifiedStore(dir, { walCompactThreshold: 6 });
    const roomStore = createUnifiedRoomBlueprintStore(engine, 'design/sprint-1');

    const bp1 = { version: 1, nodes: { a: { id: 'a', title: 'V1' } }, edges: {} };
    const bp2 = { version: 1, nodes: { a: { id: 'a', title: 'V2' }, b: { id: 'b', title: 'B1' } }, edges: {} };

    const r1 = await roomStore.writeBlueprint(bp1);
    assert.equal(r1, true);
    assert.equal(await roomStore.readRevision(), 1);
    const h1 = await roomStore.recordHistory('publish', { actor: 'alice', summary: 'v1' });
    assert.equal(h1?.version, 1);

    const r2 = await roomStore.writeBlueprint(bp2);
    assert.equal(r2, true);
    assert.equal(await roomStore.readRevision(), 2);
    const h2 = await roomStore.recordHistory('publish', { actor: 'bob', summary: 'v2' });
    assert.equal(h2?.version, 2);

    // 按 nodeId 过滤历史：节点 b 只在 v2 出现
    const bHistory = await roomStore.listHistory({ nodeId: 'b' });
    assert.equal(bHistory.length, 1);
    assert.equal(bHistory[0].version, 2);

    // 回档至 v1
    const rb = await roomStore.rollbackToVersion(1, 'admin');
    assert.equal(rb.ok, true);
    assert.equal(rb.revision, 3);
    assert.deepEqual(await roomStore.readBlueprint(), bp1);

    const allHist = await roomStore.listHistory();
    assert.equal(allHist[0].action, 'rollback');
    assert.equal(allHist[0].version, 3);
    await engine.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Phase 2: migrateLegacyJson 幂等导入旧版 rooms/*.json、history 与 room-members.json', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-unified-migrate-'));
  try {
    const roomsDir = path.join(dir, 'rooms');
    await fs.mkdir(roomsDir, { recursive: true });
    await fs.writeFile(
      path.join(roomsDir, 'legacy-room.json'),
      JSON.stringify({
        roomPath: 'legacy-room',
        revision: 7,
        updatedAt: 1767312000000,
        blueprint: { version: 1, nodes: { old1: { id: 'old1', title: 'Legacy' } }, edges: {} },
      }),
      'utf8'
    );
    await fs.writeFile(
      path.join(roomsDir, 'legacy-room.history.json'),
      JSON.stringify([
        {
          version: 1,
          ts: 1767312000000,
          action: 'publish',
          actor: 'legacy-admin',
          summary: 'legacy v1',
          blueprint: { version: 1, nodes: { old1: { id: 'old1', title: 'Legacy' } }, edges: {} },
        },
      ]),
      'utf8'
    );
    await fs.writeFile(
      path.join(dir, 'room-members.json'),
      JSON.stringify({
        members: [
          {
            memberId: 'legacy-bob',
            name: 'Bob',
            role: 'member',
            rooms: ['legacy-room'],
            keyHash: 'sha256-bob',
            tokenVersion: 2,
            revoked: false,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      'utf8'
    );

    const engine = createAtlasUnifiedStore(dir);
    const report1 = await engine.migrateLegacyJson();
    assert.equal(report1.skipped, false);
    assert.equal(report1.importedRooms, 1);
    assert.equal(report1.importedHistoryEntries, 1);
    assert.equal(report1.importedMembers, 1);

    // 二次调用必须幂等跳过
    const report2 = await engine.migrateLegacyJson();
    assert.equal(report2.skipped, true);
    assert.equal(report2.importedRooms, 0);

    const room = await engine.getRoom('legacy-room');
    assert.equal(room?.revision, 7);
    const hist = await engine.listHistory('legacy-room');
    assert.equal(hist.length, 1);
    const members = await engine.listMembers();
    assert.equal(members[0]?.memberId, 'legacy-bob');
    await engine.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Phase 6: createUnifiedRoomBlueprintRegistry 自动迁移旧数据并兼容 cachedCount / listPersistedRooms', async () => {
  const { createUnifiedRoomBlueprintRegistry } = await import('../server/storage/unifiedStore');
  const { SQLITE_SCHEMA_DDL } = await import('../server/storage/sqliteBackend');

  assert.match(SQLITE_SCHEMA_DDL, /PRAGMA journal_mode = WAL/);
  assert.match(SQLITE_SCHEMA_DDL, /CREATE TABLE IF NOT EXISTS rooms/);
  assert.match(SQLITE_SCHEMA_DDL, /CREATE TABLE IF NOT EXISTS room_history/);
  assert.match(SQLITE_SCHEMA_DDL, /CREATE TABLE IF NOT EXISTS room_members/);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-unified-reg-'));
  try {
    const reg = createUnifiedRoomBlueprintRegistry(dir);
    const s1 = reg.getStore('prod/alpha');
    assert.equal(reg.cachedCount(), 1);
    await s1.writeBlueprint({ version: 1, nodes: { a: { id: 'a' } }, edges: {} });
    await s1.recordHistory('publish', { actor: 'ops', summary: 'init' });
    const rooms = await reg.listPersistedRooms();
    assert.deepEqual(rooms, ['prod/alpha']);
    await reg.engine.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
