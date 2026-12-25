import test from 'node:test';
import assert from 'node:assert/strict';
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