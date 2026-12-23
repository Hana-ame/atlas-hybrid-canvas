/**
 * @file tests/canvasStore.test.ts
 * @description Phase 3 外部画布状态库（canvasStore）订阅、selector 去重、UI 单一真相源写入器与切房重置测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasFieldSetter, createCanvasStore } from '../src/store/canvasStore';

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

  // 切房重置 selectedNodeId / selectedEdgeId / widgetHistoryNodeId / peerCount / activePluginNames
  store.setState({ selectedNodeId: 'n1', selectedEdgeId: 'e1', widgetHistoryNodeId: 'n1', activePluginNames: ['git-gateway'] });
  store.resetForRoom('team-b/design');
  assert.equal(store.getState().roomName, 'team-b/design');
  assert.equal(store.getState().selectedNodeId, null);
  assert.equal(store.getState().selectedEdgeId, null);
  assert.equal(store.getState().widgetHistoryNodeId, null);
  assert.equal(store.getState().peerCount, 0);
  assert.deepEqual(store.getState().activePluginNames, []);
  assert.deepEqual(roomEvents, ['team-b/design']);

  offPeers();
  offRoom();
  store.setState({ peerCount: 9 });
  assert.deepEqual(peerEvents, [2, 0]);
});

test('Phase 3 (v155): canvasStore 托管工作台 UI 单一真相源状态与稳定字段写入器', () => {
  const store = createCanvasStore();
  const setMultiSelect = createCanvasFieldSetter('multiSelectMode', store);
  const setHistoryOpen = createCanvasFieldSetter('historyDrawerOpen', store);
  const setQuickAdd = createCanvasFieldSetter('quickAddPos', store);

  const historyEvents: boolean[] = [];
  const off = store.subscribeSelector((s) => s.historyDrawerOpen, (v) => historyEvents.push(v));

  assert.equal(store.getState().multiSelectMode, false);
  setMultiSelect((prev) => !prev);
  assert.equal(store.getState().multiSelectMode, true);
  assert.deepEqual(historyEvents, []); // 更新 multiSelectMode 不触发 historyDrawerOpen 订阅

  setHistoryOpen(true);
  setHistoryOpen(true); // 幂等去重
  assert.deepEqual(historyEvents, [true]);

  setQuickAdd({ screenX: 100, screenY: 200, worldX: 50, worldY: 60 });
  assert.deepEqual(store.getState().quickAddPos, { screenX: 100, screenY: 200, worldX: 50, worldY: 60 });
  setQuickAdd(null);
  assert.equal(store.getState().quickAddPos, null);

  off();
});
