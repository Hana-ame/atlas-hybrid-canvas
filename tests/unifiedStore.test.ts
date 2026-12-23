/**
 * @file tests/unifiedStore.test.ts
 * @description v154 纯 Per-Component 关系型 SQLite3 存储引擎测试（全库零 *_json 列、零 wal.jsonl、无降级）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { normalizeRoomPath } from '../src/core/sync/roomPath';
import {
  createAtlasUnifiedStore,
  createUnifiedRoomBlueprintRegistry,
  detectStorageDriver,
  getMetaSqlitePath,
  getRoomSqlitePath,
} from '../server/storage/unifiedStore';
import {
  SQLITE_META_SCHEMA_DDL,
  SQLITE_ROOM_SCHEMA_DDL,
  type SqliteDbOpener,
} from '../server/storage/sqliteBackend';
import { createRoomPermissionRegistry } from '../server/gate/roomPermissions';
import { openSqliteDatabase as openPySqlite } from './helpers/pySqliteDriver.mjs';

const testSqliteOpener: SqliteDbOpener = async (dbPath) => {
  try {
    const modName = 'node:sqlite';
    const mod = (await import(/* @vite-ignore */ modName)) as {
      DatabaseSync?: new (filename: string) => Awaited<ReturnType<SqliteDbOpener>>;
    };
    if (typeof mod?.DatabaseSync === 'function') {
      return new mod.DatabaseSync(dbPath);
    }
  } catch {
    // Node < 22.5 测试环境回退到真实 Python SQLite3 桥接
  }
  return openPySqlite(dbPath);
};

test('v154: 纯 Per-Component 关系型拆表（全库零 *_json 列、逐组件 SQL 查验）与无损重启恢复', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-v154-per-component-'));
  try {
    for (const forbidden of ['blueprint_json', 'data_json', 'extra_json', 'rooms_json']) {
      assert.ok(!SQLITE_ROOM_SCHEMA_DDL.includes(forbidden), `ROOM DDL 不得包含 ${forbidden}`);
      assert.ok(!SQLITE_META_SCHEMA_DDL.includes(forbidden), `META DDL 不得包含 ${forbidden}`);
    }

    const store = createAtlasUnifiedStore(dir, { sqliteDbOpener: testSqliteOpener });
    await store.ready();
    assert.equal(store.loadedRoomCount(), 0, '冷启动不预打开任何房间库');

    const roomA = normalizeRoomPath('team-a/board');
    const roomB = normalizeRoomPath('team_a/board');

    await store.putRoom(roomA, {
      version: 1,
      chunkSize: 512,
      nodes: {
        n1: {
          id: 'n1',
          x: 120,
          y: 240,
          width: 300,
          height: 180,
          title: 'Card One',
          body: 'hello',
          category: 'logic',
          color: '#3b82f6',
          script: 'on("click", () => {})',
          locked: true,
          dataLocked: false,
          singleEdgePerPort: true,
          inputPorts: [{ id: 'in-1', label: '输入1' }],
          outputPorts: [{ id: 'out-1', label: '输出1' }],
          buttons: [{ id: 'btn-1', label: 'Run', variant: 'primary', actionType: 'script', code: 'set("k", 1)' }],
          defaultVars: {
            count: 42,
            enabled: true,
            label: 'alpha',
            contents: [
              { type: 'text', text: 'Header', bold: true },
              [
                { type: 'button', id: 'b1', label: 'Go' },
                { type: 'slider', id: 's1', min: 0, max: 100, value: 50 },
              ],
            ],
          },
          workflow: { state: 'IDLE', attempt: 0 },
          fieldRevs: { title: { rev: 2, cid: 'c1' } },
          rev: 2,
          cid: 'c1',
        },
      },
      annotations: {
        a1: {
          id: 'a1',
          kind: 'text',
          x: 10,
          y: 20,
          width: 400,
          height: 300,
          text: 'Zone A',
          fontSize: 16,
          color: '#fff',
          nonInteractive: true,
          acl: {
            default: { read: true, write: false, run: false },
            users: { alice: { read: true, write: true, run: true } },
          },
          rev: 1,
          cid: 'c1',
        },
      },
      edges: {
        e1: {
          id: 'e1',
          source: 'n1',
          target: 'n1',
          sourceHandle: 'out-1',
          targetHandle: 'in-1',
          label: 'loop',
          dashed: true,
          strokeStyle: 'dashed',
          strokeWidth: 2.5,
          controlPoints: [
            { x: 150, y: 100 },
            { x: 250, y: 100 },
          ],
          rev: 1,
          cid: 'c1',
        },
      },
      cordisPlugins: [{ name: 'echo', enabled: true, config: { timeoutMs: 3000 } }],
    });
    await store.putRoom(roomB, {
      version: 1,
      chunkSize: 512,
      nodes: { nb: { id: 'nb', title: 'Room B', rev: 1, cid: 'c2' } },
      annotations: {},
      edges: {},
    });

    await store.close();

    // 1. 磁盘上无任何 .json / .jsonl 文件
    const metaPath = getMetaSqlitePath(dir);
    const roomAPath = getRoomSqlitePath(dir, roomA);
    const roomBPath = getRoomSqlitePath(dir, roomB);
    assert.notEqual(roomAPath, roomBPath);
    await fs.access(metaPath);
    await fs.access(roomAPath);
    await fs.access(roomBPath);

    const unifiedEntries = await fs.readdir(path.join(dir, 'unified-store'));
    assert.ok(!unifiedEntries.some((f) => f.endsWith('.jsonl') || f.endsWith('.json')));
    const roomEntries = await fs.readdir(path.join(dir, 'unified-store', 'rooms'));
    assert.ok(!roomEntries.some((f) => f.endsWith('.jsonl') || f.endsWith('.json')));

    // 2. 用真实 SQLite 核验：全库所有表均无任何 *_json 列，且每类组件独立成行成列
    const inspectRoom = await testSqliteOpener(roomAPath);
    const allTables = inspectRoom
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => String(r.name));
    for (const tbl of allTables) {
      const cols = inspectRoom.prepare(`PRAGMA table_info(${tbl})`).all();
      for (const col of cols) {
        assert.ok(!String(col.name).endsWith('_json'), `表 ${tbl} 不得含 JSON 列 ${String(col.name)}`);
      }
    }

    const nRow = inspectRoom.prepare('SELECT id, x, y, title, locked, rev FROM nodes WHERE id = ?').get('n1');
    assert.equal(nRow?.x, 120);
    assert.equal(nRow?.y, 240);
    assert.equal(nRow?.title, 'Card One');
    assert.equal(nRow?.locked, 1);

    const portRows = inspectRoom.prepare('SELECT direction, port_id, label FROM node_ports WHERE node_id = ? ORDER BY direction').all('n1');
    assert.equal(portRows.length, 2);

    const btnRow = inspectRoom.prepare('SELECT button_id, label, action_type FROM node_buttons WHERE node_id = ?').get('n1');
    assert.equal(btnRow?.button_id, 'btn-1');
    assert.equal(btnRow?.action_type, 'script');

    const blockRows = inspectRoom.prepare('SELECT row_idx, col_idx, is_row_array, block_type FROM node_blocks WHERE node_id = ? ORDER BY row_idx, col_idx').all('n1');
    assert.equal(blockRows.length, 3);
    assert.deepEqual(
      blockRows.map((b) => b.block_type),
      ['text', 'button', 'slider']
    );

    const varRow = inspectRoom.prepare("SELECT val_type, val_text FROM node_vars WHERE node_id = 'n1' AND var_key = 'count'").get();
    assert.equal(varRow?.val_type, 'number');
    assert.equal(varRow?.val_text, '42');

    const wfRow = inspectRoom.prepare("SELECT val_text FROM node_workflow WHERE node_id = 'n1' AND field_key = 'state'").get();
    assert.equal(wfRow?.val_text, 'IDLE');

    const aclRows = inspectRoom.prepare('SELECT subject, can_write FROM annotation_acl WHERE annotation_id = ? ORDER BY subject').all('a1');
    assert.equal(aclRows.length, 2);

    const cpRows = inspectRoom.prepare('SELECT seq, x, y FROM edge_control_points WHERE edge_id = ? ORDER BY seq').all('e1');
    assert.equal(cpRows.length, 2);
    assert.equal(cpRows[1].x, 250);

    const frRow = inspectRoom.prepare("SELECT rev, cid FROM entity_field_revs WHERE entity_kind = 'node' AND entity_id = 'n1' AND field_name = 'title'").get();
    assert.equal(frRow?.rev, 2);
    inspectRoom.close();

    // 3. 重启后无损拼装完整蓝图
    const store2 = createAtlasUnifiedStore(dir, { sqliteDbOpener: testSqliteOpener });
    const recoveredA = await store2.getRoom(roomA);
    assert.ok(recoveredA);
    const bpA = recoveredA.blueprint as Record<string, any>;
    assert.equal(bpA.nodes.n1.x, 120);
    assert.equal(bpA.nodes.n1.title, 'Card One');
    assert.equal(bpA.nodes.n1.locked, true);
    assert.equal(bpA.nodes.n1.defaultVars.count, 42);
    assert.equal(bpA.nodes.n1.defaultVars.enabled, true);
    assert.equal(bpA.nodes.n1.defaultVars.contents[0].type, 'text');
    assert.equal(bpA.nodes.n1.defaultVars.contents[1][1].type, 'slider');
    assert.equal(bpA.nodes.n1.defaultVars.contents[1][1].max, 100);
    assert.equal(bpA.nodes.n1.workflow.state, 'IDLE');
    assert.deepEqual(bpA.nodes.n1.fieldRevs, { title: { rev: 2, cid: 'c1' } });
    assert.equal(bpA.annotations.a1.acl.users.alice.write, true);
    assert.deepEqual(bpA.edges.e1.controlPoints, [
      { x: 150, y: 100 },
      { x: 250, y: 100 },
    ]);
    assert.deepEqual(bpA.cordisPlugins, [{ name: 'echo', enabled: true, config: { timeoutMs: 3000 } }]);
    await store2.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('v154: applyEntityOps 仅按行增量写入/删除单实体，不碰其他节点行', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-v154-entity-ops-'));
  try {
    const store = createAtlasUnifiedStore(dir, { sqliteDbOpener: testSqliteOpener });
    const room = normalizeRoomPath('ops-room');

    await store.putRoom(room, {
      version: 1,
      chunkSize: 512,
      nodes: {
        n1: { id: 'n1', title: 'Untouched', rev: 1, cid: 'c1' },
        n2: { id: 'n2', title: 'ToEdit', rev: 1, cid: 'c1' },
      },
      annotations: {},
      edges: { e1: { id: 'e1', source: 'n1', target: 'n2', rev: 1, cid: 'c1' } },
    });

    const roomDbPath = getRoomSqlitePath(dir, room);
    const probe1 = await testSqliteOpener(roomDbPath);
    const n1TsBefore = probe1.prepare('SELECT updated_at FROM nodes WHERE id = ?').get('n1')?.updated_at;
    probe1.close();

    await new Promise((r) => setTimeout(r, 15));
    const res = await store.applyEntityOps(room, [
      { op: 'upsert', kind: 'node', id: 'n2', record: { id: 'n2', title: 'Edited', rev: 2, cid: 'c1' } },
      { op: 'upsert', kind: 'node', id: 'n3', record: { id: 'n3', title: 'Added', rev: 1, cid: 'c2' } },
      { op: 'delete', kind: 'edge', id: 'e1' },
    ]);
    assert.equal(res.revision, 3);

    const probe2 = await testSqliteOpener(roomDbPath);
    const n1TsAfter = probe2.prepare('SELECT updated_at FROM nodes WHERE id = ?').get('n1')?.updated_at;
    probe2.close();
    assert.equal(n1TsAfter, n1TsBefore, '未修改节点 n1 的行不应被重写');

    const latest = await store.getRoom(room);
    const bp = latest?.blueprint as Record<string, any>;
    assert.equal(bp.nodes.n1.title, 'Untouched');
    assert.equal(bp.nodes.n2.title, 'Edited');
    assert.equal(bp.nodes.n3.title, 'Added');
    assert.equal(bp.edges.e1, undefined);
    await store.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('v154: Per-Component 历史记录（listHistory 元数据、按 nodeId 索引过滤、回滚）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-v154-history-'));
  try {
    const reg = createUnifiedRoomBlueprintRegistry(dir, { sqliteDbOpener: testSqliteOpener });
    const roomStore = reg.getStore('hist-room');

    const bp1 = {
      version: 1,
      chunkSize: 512,
      nodes: { n1: { id: 'n1', title: 'V1', rev: 1, cid: 'c1' } },
      annotations: {},
      edges: {},
    };
    const bp2 = {
      version: 1,
      chunkSize: 512,
      nodes: {
        n1: { id: 'n1', title: 'V2', rev: 2, cid: 'c1' },
        n2: { id: 'n2', title: 'Other', rev: 1, cid: 'c1' },
      },
      annotations: {},
      edges: {},
    };
    const bp3 = {
      version: 1,
      chunkSize: 512,
      nodes: {
        n1: { id: 'n1', title: 'V2', rev: 2, cid: 'c1' },
        n2: { id: 'n2', title: 'Other-2', rev: 2, cid: 'c1' },
      },
      annotations: {},
      edges: {},
    };

    await roomStore.writeBlueprint(bp1);
    const h1 = await roomStore.recordHistory('publish', { actor: 'alice', summary: 'v1', blueprint: bp1 });
    assert.equal(h1?.version, 1);

    const dup = await roomStore.recordHistory('collab', { actor: 'alice', summary: 'dup', blueprint: bp1 });
    assert.equal(dup, null);

    await roomStore.writeBlueprint(bp2);
    await roomStore.recordHistory('publish', { actor: 'bob', summary: 'v2', blueprint: bp2 });

    await roomStore.writeBlueprint(bp3);
    await roomStore.recordHistory('publish', { actor: 'bob', summary: 'v3', blueprint: bp3 });

    const allMeta = await roomStore.listHistory();
    assert.deepEqual(
      allMeta.map((m) => m.version),
      [3, 2, 1]
    );

    const n1Hist = await roomStore.listHistory({ nodeId: 'n1' });
    assert.deepEqual(
      n1Hist.map((m) => m.version),
      [2, 1]
    );
    assert.ok(n1Hist[0].summary.includes('标题'));

    const rb = await roomStore.rollbackToVersion(1, 'admin');
    assert.equal(rb.ok, true);
    const afterRb = (await roomStore.readBlueprint()) as Record<string, any>;
    assert.equal(afterRb.nodes.n1.title, 'V1');
    assert.equal(afterRb.nodes.n2, undefined);

    await reg.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('v154: migrateLegacyJson 幂等导入旧版 rooms/*.json 与 room-members.json 到 Per-Component SQLite', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-v154-migrate-'));
  try {
    await fs.mkdir(path.join(dir, 'rooms'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'rooms', 'legacy-room.json'),
      JSON.stringify({
        roomPath: 'legacy-room',
        revision: 7,
        updatedAt: '2026-01-01T00:00:00.000Z',
        blueprint: {
          version: 1,
          chunkSize: 512,
          nodes: { n1: { id: 'n1', title: 'FromLegacy', rev: 1, cid: 'c1' } },
          annotations: {},
          edges: {},
        },
      }),
      'utf8'
    );
    await fs.writeFile(
      path.join(dir, 'rooms', 'legacy-room.history.json'),
      JSON.stringify([
        {
          version: 1,
          ts: 1700000000000,
          action: 'publish',
          actor: 'legacy-user',
          summary: 'old snap',
          blueprint: {
            version: 1,
            chunkSize: 512,
            nodes: { n1: { id: 'n1', title: 'OldV1', rev: 1, cid: 'c1' } },
            annotations: {},
            edges: {},
          },
        },
      ]),
      'utf8'
    );
    await fs.writeFile(
      path.join(dir, 'room-members.json'),
      JSON.stringify({
        members: [
          {
            memberId: 'm-legacy',
            name: 'LegacyMember',
            role: 'member',
            rooms: ['legacy-room', 'team/*'],
            keyHash: 'hash-abc',
            tokenVersion: 1,
            revoked: false,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      }),
      'utf8'
    );

    const store = createAtlasUnifiedStore(dir, { sqliteDbOpener: testSqliteOpener });
    const rep1 = await store.migrateLegacyJson(dir);
    assert.equal(rep1.skipped, false);
    assert.equal(rep1.importedRooms, 1);
    assert.equal(rep1.importedHistoryEntries, 1);
    assert.equal(rep1.importedMembers, 1);

    const rep2 = await store.migrateLegacyJson(dir);
    assert.equal(rep2.skipped, true);

    const rec = await store.getRoom(normalizeRoomPath('legacy-room'));
    assert.equal(rec?.revision, 7);
    assert.equal((rec?.blueprint as Record<string, any>).nodes.n1.title, 'FromLegacy');
    const members = await store.listMembers();
    assert.equal(members.length, 1);
    assert.equal(members[0].memberId, 'm-legacy');
    assert.deepEqual(members[0].rooms, ['legacy-room', 'team/*']);
    await store.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('v154: 有界 LRU 连接池淘汰关闭句柄 + roomPermissions 统一落盘 meta.db（无 room-members.json 与无 rooms_json 列）', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-v154-lru-perms-'));
  try {
    let closedCount = 0;
    const trackedOpener: SqliteDbOpener = async (dbPath) => {
      const real = await testSqliteOpener(dbPath);
      return {
        exec: (sql) => real.exec(sql),
        prepare: (sql) => real.prepare(sql),
        close: () => {
          closedCount += 1;
          real.close();
        },
      };
    };

    const store = createAtlasUnifiedStore(dir, { maxLoadedRooms: 2, sqliteDbOpener: trackedOpener });
    for (const r of ['r1', 'r2', 'r3']) {
      await store.putRoom(normalizeRoomPath(r), {
        version: 1,
        chunkSize: 512,
        nodes: { [r]: { id: r, title: r, rev: 1, cid: 'c1' } },
        annotations: {},
        edges: {},
      });
    }
    assert.equal(store.loadedRoomCount(), 2);
    assert.ok(closedCount >= 1);

    const r1 = await store.getRoom(normalizeRoomPath('r1'));
    assert.equal((r1?.blueprint as Record<string, any>).nodes.r1.title, 'r1');

    const perms1 = createRoomPermissionRegistry({ dataDir: dir, memberStore: store });
    perms1.upsertMember({
      memberId: 'alice',
      name: 'Alice',
      role: 'member',
      rooms: ['r1', 'r2/*'],
      key: 'alice-secret-key-2026-ok',
    });
    await new Promise((r) => setTimeout(r, 30));
    await assert.rejects(fs.access(path.join(dir, 'room-members.json')));

    // 验证 meta.db 的 room_member_rooms 子表且无 rooms_json 列
    const inspectMeta = await testSqliteOpener(getMetaSqlitePath(dir));
    const memberCols = inspectMeta.prepare('PRAGMA table_info(room_members)').all();
    assert.ok(!memberCols.some((c) => String(c.name).endsWith('_json')));
    const mRooms = inspectMeta
      .prepare('SELECT room_pattern FROM room_member_rooms WHERE member_id = ? ORDER BY seq ASC')
      .all('alice');
    assert.deepEqual(
      mRooms.map((r) => r.room_pattern),
      ['r1', 'r2/*']
    );
    inspectMeta.close();

    const perms2 = createRoomPermissionRegistry({ dataDir: dir, memberStore: store });
    await perms2.hydrateFromStore();
    assert.ok(perms2.authenticateKey('alice-secret-key-2026-ok'));
    await store.close();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('v154: 无 SQLite3 运行时时直接报错，绝不降级 wal-jsonl', async () => {
  const prev = process.env.ATLAS_SQLITE_DRIVER_MODULE;
  delete process.env.ATLAS_SQLITE_DRIVER_MODULE;
  try {
    let hasNativeSqlite = false;
    try {
      const m = (await import(/* @vite-ignore */ 'node:sqlite')) as { DatabaseSync?: unknown };
      if (typeof m?.DatabaseSync === 'function') hasNativeSqlite = true;
    } catch {
      // ignore
    }
    if (!hasNativeSqlite) {
      await assert.rejects(() => detectStorageDriver(), /SQLite3 runtime required/);
    } else {
      const driver = await detectStorageDriver();
      assert.equal(driver, 'sqlite-node');
    }
  } finally {
    if (prev !== undefined) process.env.ATLAS_SQLITE_DRIVER_MODULE = prev;
  }
});
