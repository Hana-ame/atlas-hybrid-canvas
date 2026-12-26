import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ROOM_PATH,
  buildRoomBlueprintPublishUrl,
  buildBrowserRoomUrl,
  buildRoomBlueprintUrl,
  buildRoomWsUrl,
  extractRoomPathFromBrowserLocation,
  extractRoomPathFromWsPathname,
  normalizeRoomPath,
} from '../src/core/sync/roomPath.ts';
import { roomPathToFileKey } from '../server/storage/storageUtils.ts';

test('normalizeRoomPath() preserves nested paths, blocks traversal, and defaults empty to atlas-main', () => {
  assert.equal(normalizeRoomPath(''), DEFAULT_ROOM_PATH);
  assert.equal(normalizeRoomPath('/'), DEFAULT_ROOM_PATH);
  assert.equal(normalizeRoomPath('/team/design/'), 'team/design');
  assert.equal(normalizeRoomPath('/../etc/../../team/alpha'), 'etc/team/alpha');
  assert.equal(normalizeRoomPath('产品/一期'), '产品/一期');
});

test('extractRoomPathFromWsPathname() requires canonical /ws/<roomPath> without legacy query fallback', () => {
  assert.deepEqual(extractRoomPathFromWsPathname('/ws/team/design', '/ws'), {
    matched: true,
    roomPath: 'team/design',
  });
  assert.deepEqual(extractRoomPathFromWsPathname('/ws/alpha/', '/ws'), {
    matched: true,
    roomPath: 'alpha',
  });
  assert.deepEqual(extractRoomPathFromWsPathname('/ws', '/ws'), {
    matched: true,
    roomPath: null,
  });
  assert.deepEqual(extractRoomPathFromWsPathname('/other', '/ws'), {
    matched: false,
    roomPath: null,
  });
});

test('extractRoomPathFromBrowserLocation() & URL builders work cleanly for nested room paths', () => {
  assert.equal(extractRoomPathFromBrowserLocation('/'), DEFAULT_ROOM_PATH);
  assert.equal(extractRoomPathFromBrowserLocation('/index.html'), DEFAULT_ROOM_PATH);
  assert.equal(extractRoomPathFromBrowserLocation('/team/design'), 'team/design');
  assert.equal(extractRoomPathFromBrowserLocation('/r/team/design'), 'team/design');
  assert.equal(extractRoomPathFromBrowserLocation('/room/proj-1'), 'proj-1');

  assert.equal(
    buildRoomWsUrl('ws://localhost:8787/ws', 'team/design', 'cid-1'),
    'ws://localhost:8787/ws/team/design?cid=cid-1'
  );
  assert.equal(buildRoomBlueprintUrl('team/design'), '/api/rooms/team/design/blueprint');
  assert.equal(buildRoomBlueprintPublishUrl('team/design'), '/api/rooms/team/design/blueprint/publish');
});

test('roomPathToFileKey() prevents collisions between nested paths and underscores', () => {
  assert.notEqual(roomPathToFileKey(normalizeRoomPath('team/design')), roomPathToFileKey(normalizeRoomPath('team_design')));
  assert.equal(roomPathToFileKey(normalizeRoomPath('alpha')), 'alpha');
});

test('extractRoomPathFromBrowserLocation() strips GitHub Pages basePath and uses ?room= cleanly', () => {
  assert.equal(extractRoomPathFromBrowserLocation('/atlas-canvas/', '/atlas-canvas/', ''), DEFAULT_ROOM_PATH);
  assert.equal(extractRoomPathFromBrowserLocation('/atlas-canvas/index.html', '/atlas-canvas/', ''), DEFAULT_ROOM_PATH);
  assert.equal(extractRoomPathFromBrowserLocation('/atlas-canvas/', '/atlas-canvas/', '?room=team%2Fdesign'), 'team/design');
  assert.equal(extractRoomPathFromBrowserLocation('/atlas-canvas/proj-a', '/atlas-canvas/', ''), 'proj-a');
  assert.equal(buildBrowserRoomUrl('team/design', '/atlas-canvas/', '', ''), '/atlas-canvas/?room=team%2Fdesign');
  assert.equal(buildBrowserRoomUrl('atlas-main', '/atlas-canvas/', '?room=team%2Fdesign', ''), '/atlas-canvas/');
  assert.equal(buildBrowserRoomUrl('team/design', '/', '', ''), '/team/design');
});

test('createRoomBlueprintStoreRegistry() enforces bounded LRU cache size without losing disk data', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-room-lru-'));
  try {
    const reg = createRoomBlueprintStoreRegistry(tmpDir, 2);
    await reg.getStore('r1').writeBlueprint({ nodes: { a: 1 } });
    await reg.getStore('r2').writeBlueprint({ nodes: { b: 2 } });
    await reg.getStore('r3').writeBlueprint({ nodes: { c: 3 } });
    assert.equal(reg.cachedCount(), 2);
    assert.deepEqual(await reg.getStore('r1').readBlueprint(), { nodes: { a: 1 } });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
