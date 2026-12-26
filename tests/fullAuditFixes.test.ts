import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildBlueprintImportScriptWarning,
  summarizeBlueprintExecutableScripts,
} from '../src/core/sync/remoteBlueprint.ts';
import {
  createEmptyOverlay,
  loadLocalOverlay,
  resolveEffectiveNodes,
  scheduleSaveLocalOverlay,
} from '../src/core/sync/layeredStore.ts';
import { createLocalRoomTransport, type LocalRoomStorageAdapter } from '../src/core/sync/roomTransport.ts';
import { findZoneAclViolationForTransition } from '../src/core/graph/zonePermissions.ts';
import { collectStaleGroupSiblingIds } from '../src/hooks/canvas/useCanvasRfNodesSync.ts';
import type { BaseBlueprint } from '../src/core/types.ts';

test('外部蓝图脚本统计：节点脚本与按钮脚本均计数并生成确认警告', () => {
  const bp = {
    version: 1,
    nodes: {
      n1: {
        id: 'n1',
        title: 'A',
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        script: "emit({ ok: true });\n// 危险脚本",
        buttons: [
          { id: 'b1', label: 'Run', actionType: 'script', code: 'fetch("https://example.com")' },
          { id: 'b2', label: 'Link', actionType: 'openUrl', url: 'https://example.com' },
        ],
      },
      n2: {
        id: 'n2',
        title: 'B',
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        buttons: [{ id: 'b3', label: 'Fn', actionType: 'script', fnPath: '/fn/run' }],
      },
    },
    edges: {},
    annotations: {},
  } as unknown as BaseBlueprint;
  const summary = summarizeBlueprintExecutableScripts(bp);
  assert.equal(summary.nodeScriptCount, 1);
  assert.equal(summary.buttonScriptCount, 2);
  assert.equal(summary.totalCount, 3);
  assert.match(summary.preview, /emit/);
  const warning = buildBlueprintImportScriptWarning('https://raw.githubusercontent.com/x/y/main/bp.json', summary);
  assert.match(warning, /3 个可执行脚本/);
  assert.match(warning, /节点脚本 1 个、按钮脚本 2 个/);
  assert.match(warning, /确认信任并导入/);
});

test('本地 overlay 防抖按房间分槽：先编辑 A 再立刻切到 B，A 的待落盘 overlay 不丢失', async () => {
  const roomA = `audit-room-a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const roomB = `audit-room-b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const overlayA = createEmptyOverlay();
  overlayA.runtimeVars['node-a'] = { value: 'A' };
  const overlayB = createEmptyOverlay();
  overlayB.runtimeVars['node-b'] = { value: 'B' };

  scheduleSaveLocalOverlay(overlayA, 15, roomA);
  scheduleSaveLocalOverlay(overlayB, 15, roomB);
  await new Promise((resolve) => setTimeout(resolve, 70));

  const savedA = await loadLocalOverlay(roomA);
  const savedB = await loadLocalOverlay(roomB);
  assert.equal(savedA.runtimeVars['node-a']?.value, 'A');
  assert.equal(savedB.runtimeVars['node-b']?.value, 'B');
});

test('runtimeVars 不能解锁底图或本地 patch 已锁定的节点，用户显式 patch 仍可解锁', () => {
  const base = {
    version: 1,
    nodes: {
      lockedByBase: { id: 'lockedByBase', title: 'A', x: 0, y: 0, width: 100, height: 80, locked: true, rev: 1, cid: 'c1' },
      lockedByPatch: { id: 'lockedByPatch', title: 'B', x: 0, y: 0, width: 100, height: 80, rev: 1, cid: 'c1' },
      normal: { id: 'normal', title: 'C', x: 0, y: 0, width: 100, height: 80, rev: 1, cid: 'c1' },
    },
    edges: {},
    annotations: {},
  } as unknown as BaseBlueprint;
  const overlay = createEmptyOverlay();
  overlay.runtimeVars = {
    lockedByBase: { locked: false, dataLocked: false },
    lockedByPatch: { locked: false },
    normal: { locked: true },
  };
  overlay.nodePatches = { lockedByPatch: { locked: true } };

  const resolved = resolveEffectiveNodes(base, overlay);
  assert.equal(resolved.lockedByBase.locked, true, '底图锁定不能被 runtimeVars 解除');
  assert.equal(Boolean(resolved.lockedByBase.dataLocked), false);
  assert.equal(resolved.lockedByPatch.locked, true, '本地 patch 锁定不能被 runtimeVars 解除');
  assert.equal(resolved.normal.locked, true, 'runtimeVars 仍可把普通节点设为锁定');

  const unlocked = resolveEffectiveNodes(base, { ...overlay, nodePatches: { lockedByBase: { locked: false } } });
  assert.equal(unlocked.lockedByBase.locked, false, '用户显式 patch 解锁必须生效');
});

test('defaultVars 驱动的 locked/dataLocked 也不能被 runtimeVars 解除', () => {
  const base = {
    version: 1,
    nodes: {
      lockByDefault: {
        id: 'lockByDefault',
        title: 'D',
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        defaultVars: { locked: true, dataLocked: true },
        rev: 1,
        cid: 'c1',
      },
      normalDefault: {
        id: 'normalDefault',
        title: 'E',
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        defaultVars: { locked: false, dataLocked: false },
        rev: 1,
        cid: 'c1',
      },
    },
    edges: {},
    annotations: {},
  } as unknown as BaseBlueprint;
  const overlay = createEmptyOverlay();
  overlay.runtimeVars = {
    lockByDefault: { locked: false, dataLocked: false },
    normalDefault: { locked: true, dataLocked: true },
  };
  const resolved = resolveEffectiveNodes(base, overlay);
  assert.equal(resolved.lockByDefault.locked, true, 'defaultVars.locked 不能被 runtimeVars 解除');
  assert.equal(resolved.lockByDefault.dataLocked, true, 'defaultVars.dataLocked 不能被 runtimeVars 解除');
  assert.equal(resolved.normalDefault.locked, true, 'runtimeVars 仍可锁定默认未锁节点');
  assert.equal(resolved.normalDefault.dataLocked, true);
});

test('自定义模板保存/删除用 ref 同步计算 next 并落盘，不依赖 React 19 异步 updater', () => {
  const src = fs.readFileSync(new URL('../src/hooks/canvas/useCanvasNodeOps.ts', import.meta.url), 'utf8');
  const start = src.indexOf('const handleSaveAsTemplate');
  const end = src.indexOf('const handleUpdateAnnotation', start);
  assert.ok(start > 0 && end > start, '应能定位模板保存/删除实现');
  const block = src.slice(start, end);
  assert.doesNotMatch(block, /let nextTemplates/, '不能再依赖 setState updater 内回填局部变量');
  assert.match(block, /customTemplatesRef\.current = nextTemplates/);
  assert.match(block, /setCustomTemplates\(nextTemplates\)/);
  assert.match(block, /void saveCustomTemplates\(nextTemplates\)/);
});

test('远端删除卡组主卡后，同组存活兄弟节点的陈旧拖拽态一并清理', () => {
  const prevRfNodes = [
    { id: 'main', data: { entity: { id: 'main', groupId: 'g1' } } },
    { id: 'sib', data: { entity: { id: 'sib', groupId: 'g1' } } },
  ] as any;
  const effectiveNodes = {
    sib: { id: 'sib', groupId: 'g1' },
    other: { id: 'other', groupId: 'g2' },
    normal: { id: 'normal' },
  } as any;
  const dragging = new Set(['sib', 'other']);
  assert.deepEqual(collectStaleGroupSiblingIds(['main'], prevRfNodes, effectiveNodes, dragging), ['sib']);
  assert.deepEqual(collectStaleGroupSiblingIds([], prevRfNodes, effectiveNodes, dragging), []);
});

test('commands 状态跃迁分区 ACL：成员不能改锁定节点/删边/改 ACL，管理员与有权限成员放行', () => {
  const zone = {
    id: 'zone-lock',
    kind: 'text',
    x: 0,
    y: 0,
    width: 400,
    height: 400,
    text: '锁区',
    rev: 1,
    cid: 'admin',
    acl: { default: { write: false }, users: { alice: { write: true } } },
  };
  const node = { id: 'n-in', x: 20, y: 20, width: 100, height: 80, title: 'in', rev: 1, cid: 'admin', parentZoneId: 'zone-lock' };
  const outside = { id: 'n-out', x: 900, y: 900, width: 100, height: 80, title: 'out', rev: 1, cid: 'admin' };
  const before: any = { annotations: { 'zone-lock': zone }, nodes: { 'n-in': node, 'n-out': outside }, edges: {} };
  const moved: any = { ...before, nodes: { ...before.nodes, 'n-in': { ...node, x: 30, rev: 2 } } };
  const edgeAdded: any = {
    ...before,
    edges: { e1: { id: 'e1', source: 'n-in', target: 'n-out', sourceHandle: 'out', targetHandle: 'in', rev: 1 } },
  };
  const aclChanged: any = {
    ...before,
    annotations: { 'zone-lock': { ...zone, acl: { default: { write: true }, users: {} }, rev: 2 } },
  };

  assert.match(
    String(findZoneAclViolationForTransition(before, moved, { actor: 'bob', role: 'member' })),
    /受写锁保护的分区/
  );
  assert.match(
    String(findZoneAclViolationForTransition(before, edgeAdded, { actor: 'bob', role: 'member' })),
    /连线 e1 的端点位于受写锁保护的分区/
  );
  assert.match(
    String(findZoneAclViolationForTransition(before, aclChanged, { actor: 'bob', role: 'member' })),
    /权限策略由管理员维护/
  );
  assert.equal(findZoneAclViolationForTransition(before, moved, { actor: 'alice', role: 'member' }), null);
  assert.equal(findZoneAclViolationForTransition(before, aclChanged, { actor: 'root', role: 'admin' }), null);
});

test('本地 roomTransport 写入失败时返回 507 而不是假成功', async () => {
  const failingStorage: LocalRoomStorageAdapter = {
    async getRoom() {
      return { revision: 3, blueprint: { version: 1, nodes: {}, edges: {} } };
    },
    async setRoom() {
      throw new Error('配额不足');
    },
    async getHistory() {
      return [];
    },
    async setHistory() {},
  };
  const transport = createLocalRoomTransport({ storage: failingStorage });
  const res = await transport.publishBlueprint('team/fail', { version: 1, nodes: {}, edges: {} });
  assert.equal(res.ok, false);
  assert.equal(res.status, 507);
  assert.equal(res.revision, 3);
  assert.match(String(res.error), /配额不足/);
});