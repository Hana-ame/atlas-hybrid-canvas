/**
 * @file tests/canvasStore.test.ts
 * @description Phase 3 外部画布状态库（canvasStore）订阅、selector 去重与切房重置测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasStore } from '../src/store/canvasStore';

test('Phase 3: canvasStore 支持细粒度 selector 订阅且无变化时不重复触发', () => {
  const store = createCanvasStore({ roomName: 'team-a' });
  const peerEvents: number[] = [];
  const roomEvents: string[] = [];

  const offPeers = store.subscribeSelector(
    (s) => s.peerCount,
    (next) => peerEvents.push(next)
  );
  const offRoom = store.subscribeSelector(
    (s) => s.roomName,
    (next) => roomEvents.push(next)
  );

  // 更新无关字段不应触发 peerCount 或 roomName 订阅
  store.setState({ revision: 3 });
  assert.deepEqual(peerEvents, []);
  assert.deepEqual(roomEvents, []);

  // 更新 peerCount 只触发 peerEvents
  store.setState({ peerCount: 2 });
  store.setState({ peerCount: 2 }); // 相同值去重
  assert.deepEqual(peerEvents, [2]);
  assert.deepEqual(roomEvents, []);

  // 切房重置 selectedNodeId / peerCount / activePluginNames
  store.setState({ selectedNodeId: 'n1', activePluginNames: ['git-gateway'] });
  store.resetForRoom('team-b/design');
  assert.equal(store.getState().roomName, 'team-b/design');
  assert.equal(store.getState().selectedNodeId, null);
  assert.equal(store.getState().peerCount, 0);
  assert.deepEqual(store.getState().activePluginNames, []);
  assert.deepEqual(roomEvents, ['team-b/design']);

  offPeers();
  offRoom();
  store.setState({ peerCount: 9 });
  assert.deepEqual(peerEvents, [2, 0]);
});
