/**
 * @file tests/cordisControls.test.ts
 * @description 验证 Cordis 扶正架构与阶段 1 核心解耦：
 * 1. 全部 15 种画布控件 100% 由 Cordis 插件树挂载（无静态硬编码旁路）；
 * 2. 沉浸式布局属性（immersive）由 Cordis 控件元数据动态驱动（取代硬编码 IMMERSIVE_BLOCK_TYPES）；
 * 3. 卸载 Cordis 根作用域后全部 15 种控件与沉浸式标记归零，重新引导后完整恢复；
 * 4. 房间级 Cordis 插件可按层覆盖内置控件、注册自定义 UI 控件及其专属校验器/Schema，切房后 LIFO 自动还原；
 * 5. `bindCordisNodeActions` 将统一 `CanvasNodeActions` 服务注入 Cordis 根容器并在释放时自动回退。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getContentBlockRegistryVersion,
  hasRegisteredContentBlock,
  isImmersiveContentBlock,
  listRegisteredContentBlocks,
  renderContentBlock,
  subscribeContentBlocks,
} from '../src/card-engine/contentBlockRegistry';
import {
  bindCordisNodeActions,
  ensureCordisRuntimeBootstrapped,
  getCordisNodeActions,
  listMountedCordisControlPlugins,
  resetCordisRuntimeForTests,
} from '../src/card-engine/plugins/cordisBootstrap';
import { defineCordisControlPlugin } from '../src/card-engine/plugins/cordisControls';
import { applyAgentOperations, getAgentToolSchema } from '../src/core/runtime/agentOps';
import { resolveNodeActions, type ContentBlockRenderContext } from '../src/card-engine/blocks/blockContext';

const EXPECTED_15_BLOCKS = [
  'api_poller',
  'button',
  'git_gateway',
  'image',
  'image_button',
  'input',
  'mailbox',
  'pad2d',
  'pdf',
  'pi_agent',
  'plugin',
  'slider',
  'text',
  'textarea',
  'video',
];

const dummyCtx = {
  entity: { id: 'n1', effectiveVars: {} },
  idx: 0,
  inRow: false,
  busyButtonKey: null,
  mediaActive: true,
} as unknown as ContentBlockRenderContext;

test('Cordis 扶正：全部 15 种控件与 immersive 布局属性均通过 Cordis 挂载且无静态旁路', () => {
  const runtime = ensureCordisRuntimeBootstrapped();
  assert.deepEqual(listRegisteredContentBlocks(), EXPECTED_15_BLOCKS);
  assert.equal(listMountedCordisControlPlugins().length, 15);

  assert.equal(isImmersiveContentBlock('pdf'), true);
  assert.equal(isImmersiveContentBlock('image'), true);
  assert.equal(isImmersiveContentBlock('video'), true);
  assert.equal(isImmersiveContentBlock('button'), false);

  const catalog = runtime.exports.rooms.listCatalogPlugins();
  assert.ok(catalog.includes('controls:all'));
  assert.ok(catalog.includes('controls:basic'));
  assert.ok(catalog.includes('controls:interactive'));
  assert.ok(catalog.includes('controls:media'));
  assert.ok(catalog.includes('controls:integrations'));
  assert.ok(catalog.includes('control:pi_agent'));
  assert.ok(catalog.includes('control:git_gateway'));

  resetCordisRuntimeForTests();
  assert.deepEqual(listRegisteredContentBlocks(), []);
  assert.equal(hasRegisteredContentBlock('text'), false);
  assert.equal(hasRegisteredContentBlock('button'), false);
  assert.equal(hasRegisteredContentBlock('pi_agent'), false);
  assert.equal(isImmersiveContentBlock('pdf'), false);

  ensureCordisRuntimeBootstrapped();
  assert.deepEqual(listRegisteredContentBlocks(), EXPECTED_15_BLOCKS);
  assert.equal(isImmersiveContentBlock('pdf'), true);
});

test('Cordis 房间级分层覆盖内置控件 + 自定义沉浸式 UI 控件 + 切房 LIFO 自动恢复与订阅通知', () => {
  const runtime = ensureCordisRuntimeBootstrapped();
  const { rooms } = runtime.exports;

  let notifyCount = 0;
  const unsub = subscribeContentBlocks(() => {
    notifyCount += 1;
  });
  const versionBefore = getContentBlockRegistryVersion();

  const customBadgePlugin = defineCordisControlPlugin<{ type: 'room_badge'; title?: string }>({
    name: 'custom:room-badge',
    blockType: 'room_badge',
    displayName: 'Room Badge',
    immersive: true,
    validate: (b) => (typeof b.title === 'string' && b.title.trim() ? null : 'room_badge 缺少 title'),
    render: (block) => `badge:${String(block.title ?? '')}`,
  });

  const overrideButtonPlugin = defineCordisControlPlugin<{ type: 'button'; id: string; label?: string }>({
    name: 'custom:room-button-override',
    blockType: 'button',
    displayName: 'Room Custom Button',
    render: (block) => `custom-btn:${String(block.label ?? '')}`,
  });

  rooms.setRoomPlugins('team/custom-ui', [
    { plugin: customBadgePlugin },
    { plugin: overrideButtonPlugin },
  ]);

  // 切入房间：自定义沉浸式控件生效 + 校验器接入 agentOps + 动态进入 Schema
  rooms.activateRoom('team/custom-ui');
  assert.equal(hasRegisteredContentBlock('room_badge'), true);
  assert.equal(isImmersiveContentBlock('room_badge'), true);
  assert.equal(
    renderContentBlock({ type: 'room_badge', title: '公文门禁' }, dummyCtx),
    'badge:公文门禁'
  );
  assert.equal(
    renderContentBlock({ type: 'button', id: 'b1', label: '发件' }, dummyCtx),
    'custom-btn:发件'
  );
  assert.ok(notifyCount >= 2);
  assert.ok(getContentBlockRegistryVersion() > versionBefore);

  // 验证自定义校验器已自动接入 agentOps，且 Schema 动态包含 room_badge
  const schemaJson = JSON.stringify(getAgentToolSchema());
  assert.ok(schemaJson.includes('room_badge'));
  const rejected = applyAgentOperations(null, [
    { op: 'create_widget', title: 'Bad Badge', blocks: [{ type: 'room_badge' }] },
  ]);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error || '', /room_badge 缺少 title/);

  const accepted = applyAgentOperations(null, [
    { op: 'create_widget', title: 'Good Badge', blocks: [{ type: 'room_badge', title: '合规' }] },
  ]);
  assert.equal(accepted.ok, true);

  // 切到空房间：自定义控件、immersive 状态、校验器与 Schema 全部 LIFO 回收，button 自动还原
  rooms.activateRoom('team/plain');
  assert.equal(hasRegisteredContentBlock('room_badge'), false);
  assert.equal(isImmersiveContentBlock('room_badge'), false);
  assert.ok(!JSON.stringify(getAgentToolSchema()).includes('room_badge'));
  assert.equal(hasRegisteredContentBlock('button'), true);
  const restoredBtn = renderContentBlock({ type: 'button', id: 'b1', label: '发件' }, dummyCtx);
  assert.notEqual(restoredBtn, 'custom-btn:发件');
  assert.ok(restoredBtn !== null && typeof restoredBtn === 'object');

  rooms.setRoomPlugins('team/custom-ui', []);
  unsub();
});

test('Stage 1 解耦：bindCordisNodeActions 将统一 CanvasNodeActions 绑定到 Cordis 服务容器', () => {
  ensureCordisRuntimeBootstrapped();
  const events: string[] = [];
  const unbind = bindCordisNodeActions({
    setVarsLive: (nodeId, patch) => events.push(`live:${nodeId}:${Object.keys(patch).join(',')}`),
    commitVars: (nodeId, patch, opts) =>
      events.push(`commit:${nodeId}:${Object.keys(patch).join(',')}:${opts?.propagation ?? 'render'}`),
    triggerClick: (nodeId, buttonId) => events.push(`click:${nodeId}:${buttonId}`),
    submitInput: (nodeId, inputId, value) => events.push(`submit:${nodeId}:${inputId}:${value}`),
  });

  const actions = getCordisNodeActions();
  assert.equal(resolveNodeActions(dummyCtx), actions);
  actions.setVarsLive('n1', { x: 1, y: 2 });
  actions.commitVars('n1', { x: 3 }, { propagation: 'live' });
  actions.triggerClick('n1', 'go');
  actions.submitInput('n1', 'q', 'hello');
  assert.deepEqual(events, ['live:n1:x,y', 'commit:n1:x:live', 'click:n1:go', 'submit:n1:q:hello']);

  unbind();
});
