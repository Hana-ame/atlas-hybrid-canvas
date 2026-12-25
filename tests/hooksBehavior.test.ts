import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useBlueprintHistory } from '../src/hooks/script/useBlueprintHistory.ts';
import { useBlueprintIO } from '../src/hooks/script/useBlueprintIO.ts';
import { useCanvasShortcuts } from '../src/hooks/canvas/useCanvasShortcuts.ts';
import { useOverlaySync } from '../src/hooks/room/useOverlaySync.ts';
import { useRoomCollaboration } from '../src/hooks/room/useRoomCollaboration.ts';
import { useWidgetLiveInteractions } from '../src/hooks/script/useWidgetLiveInteractions.ts';
import { createEmptyOverlay, getOverlayStorageKey, saveLocalOverlay, subscribeCrossTabOverlay } from '../src/core/sync/layeredStore.ts';
import { createSeedBlueprint } from '../src/core/templates/seedBlueprint.ts';
import type { BaseBlueprint, LocalOverlayState } from '../src/core/types.ts';

test('subscribeCrossTabOverlay forwards fromUnload metadata cleanly for reload toast suppression', async () => {
  const listeners = new Set<(ev: { data: unknown }) => void>();
  let lastPosted: unknown = null;
  const prevBC = (globalThis as Record<string, unknown>).BroadcastChannel;
  class FakeBroadcastChannel {
    addEventListener(_type: string, fn: (ev: { data: unknown }) => void) {
      listeners.add(fn);
    }
    removeEventListener(_type: string, fn: (ev: { data: unknown }) => void) {
      listeners.delete(fn);
    }
    postMessage(data: unknown) {
      lastPosted = data;
      for (const fn of listeners) fn({ data });
    }
  }
  (globalThis as Record<string, unknown>).BroadcastChannel = FakeBroadcastChannel;
  const received: Array<{ fromUnload: boolean; isSameTabReload: boolean }> = [];
  const unsub = subscribeCrossTabOverlay((_ov, meta) => {
    received.push(meta);
  }, 'room-x');
  try {
    const ch = new FakeBroadcastChannel();
    const storageKey = getOverlayStorageKey('room-x');
    ch.postMessage({ type: 'overlay_updated', tabId: 'tab-other-1', fromUnload: true, storageKey, overlay: createEmptyOverlay() });
    ch.postMessage({ type: 'overlay_updated', tabId: 'tab-other-2', fromUnload: false, storageKey, overlay: createEmptyOverlay() });
    assert.deepEqual(received, [
      { fromUnload: true, isSameTabReload: false },
      { fromUnload: false, isSameTabReload: false },
    ]);
    await saveLocalOverlay(createEmptyOverlay(), 'room-x', { fromUnload: true });
    assert.equal((lastPosted as { fromUnload?: boolean })?.fromUnload, true);
  } finally {
    unsub();
    (globalThis as Record<string, unknown>).BroadcastChannel = prevBC;
  }
});

test('getOverlayStorageKey isolates overlay storage keys across rooms while preserving default room key', () => {
  const defKey = getOverlayStorageKey('atlas-main');
  const aKey = getOverlayStorageKey('team/alpha');
  const bKey = getOverlayStorageKey('team/beta');
  assert.notEqual(aKey, defKey);
  assert.notEqual(aKey, bKey);
  assert.equal(getOverlayStorageKey('default'), defKey);
});

test('useBlueprintHistory, useBlueprintIO, useCanvasShortcuts, useOverlaySync, and useRoomCollaboration initialize cleanly', () => {
  const base = createSeedBlueprint();
  const overlay = createEmptyOverlay();
  let capturedHistory: ReturnType<typeof useBlueprintHistory> | null = null;
  let capturedIO: ReturnType<typeof useBlueprintIO> | null = null;
  let capturedCollab: ReturnType<typeof useRoomCollaboration> | null = null;

  function Harness() {
    const baseRef = React.useRef<BaseBlueprint>(base);
    const overlayRef = React.useRef<LocalOverlayState>(overlay);
    const roomNameRef = React.useRef('team/test');
    const renderedScriptsRef = React.useRef(new Map<string, string>());
    const [, setBase] = React.useState(base);
    const [, setOverlay] = React.useState(overlay);
    const [, setStatus] = React.useState('');
    const [, setTick] = React.useState(0);
    const [, setRoomStatus] = React.useState<'disconnected' | 'connecting' | 'reconnecting' | 'connected' | 'error'>('disconnected');

    capturedHistory = useBlueprintHistory(
      baseRef,
      overlayRef,
      setBase,
      setOverlay,
      setStatus,
      () => setTick((t) => t + 1)
    );

    capturedIO = useBlueprintIO({
      baseRef,
      overlayRef,
      setBase,
      setOverlay,
      setStatusLog: setStatus,
      setChunkSyncTick: setTick,
      renderedScriptsRef,
      pushHistory: capturedHistory.pushHistory,
      selfCid: 'cid-test',
    });

    useCanvasShortcuts({
      handleUndo: capturedHistory.handleUndo,
      handleRedo: capturedHistory.handleRedo,
      handleDeleteSelected: () => {},
      setSearchOpen: () => {},
      setSearchQuery: () => {},
      setSelectedNodeId: () => {},
      setSelectedAnnotationId: () => {},
      setRoomModalOpen: () => {},
      setSaveModalOpen: () => {},
    });

    useOverlaySync(overlay, true, setOverlay, setStatus, () => {}, 'team/test');

    capturedCollab = useRoomCollaboration({
      base,
      baseRef,
      setBase,
      setChunkSyncTick: setTick,
      setStatusLog: setStatus,
      selfCid: 'cid-test',
      roomWsUrl: 'ws://localhost:8787/ws',
      roomName: 'team/test',
      roomNameRef,
      roomStatus: 'disconnected',
      setRoomStatus,
      setRoomModalOpen: () => {},
    });

    return React.createElement('div', null, 'hooks-ready');
  }

  const html = renderToStaticMarkup(React.createElement(Harness));
  assert.equal(html, '<div>hooks-ready</div>');
  assert.ok(capturedHistory);
  assert.equal(capturedHistory!.historyMeta.canUndo, false);
  assert.equal(capturedHistory!.historyMeta.canRedo, false);
  assert.equal(typeof capturedIO!.handleExportJSON, 'function');
  assert.equal(typeof capturedIO!.handleImportJSONFile, 'function');
  assert.equal(typeof capturedCollab!.handleConnectRoom, 'function');

  // Exercise pushHistory -> undo -> redo stack transitions directly
  capturedHistory!.pushHistory();
  capturedHistory!.handleUndo();
  capturedHistory!.handleRedo();
});

test('commitVars(propagation: render) 对有 script 的节点派发自身 varsChanged，不再只刷新下游', () => {
  const calls: unknown[][] = [];
  const scriptNode = {
    id: 'n1',
    title: 'n1',
    script: "onChange('x', () => {});",
    effectiveVars: { timerEnabled: false },
  } as any;
  const downstream = {
    id: 'n2',
    title: 'n2',
    script: '// downstream',
    effectiveVars: {},
  } as any;
  let commitVars: ReturnType<typeof useWidgetLiveInteractions>['commitVars'] | null = null;

  function Harness() {
    const ctx: any = {
      SELF_CID: 'cid-test',
      edgesRef: {
        current: {
          e1: { id: 'e1', source: 'n1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1' },
        },
      },
      effectiveNodesRef: { current: { n1: scriptNode, n2: downstream } },
      overlayRef: { current: { runtimeVars: {} } },
      persistCurrentBlueprint: () => {},
      pushHistory: () => {},
      roomStatusRef: { current: 'disconnected' },
      setBase: () => {},
      setChunkSyncTick: () => {},
      setOverlay: () => {},
      setStatusLog: () => {},
    };
    const api = useWidgetLiveInteractions(ctx, async (...args: unknown[]) => {
      calls.push(args);
    });
    commitVars = api.commitVars;
    return React.createElement('div');
  }

  renderToStaticMarkup(React.createElement(Harness));
  assert.ok(commitVars);
  commitVars!('n1', { timerEnabled: true }, { propagation: 'render' });
  assert.equal(calls.length, 1, '有 script 时应只派发自身 varsChanged，不重复直刷下游');
  assert.equal(calls[0][0], 'n1');
  assert.deepEqual(calls[0][1], {
    kind: 'varsChanged',
    prevVars: { timerEnabled: false },
    changedKeys: ['timerEnabled'],
  });
  assert.deepEqual(calls[0][2], { timerEnabled: true });
});


test('commitVars({ propagation: live, triggerClickId }) 对有 script 节点只派发一次 click 不双跑 varsChanged，且同步更新 overlayRef', () => {
  const calls: unknown[][] = [];
  const downstreamAutoRuns: string[] = [];
  const overlayRef = { current: { runtimeVars: {} as Record<string, Record<string, unknown>> } };
  const scriptNode = {
    id: 'timer-1',
    title: 'timer-1',
    script: "on('t1', () => {});",
    effectiveVars: { tick: 0 },
  } as any;
  const downstream = {
    id: 'n2',
    title: 'n2',
    script: '// downstream',
    effectiveVars: {},
  } as any;
  let commitVars: ReturnType<typeof useWidgetLiveInteractions>['commitVars'] | null = null;

  function Harness() {
    const ctx: any = {
      SELF_CID: 'cid-test',
      edgesRef: {
        current: {
          e1: { id: 'e1', source: 'timer-1', target: 'n2', sourceHandle: 'out-1', targetHandle: 'in-1' },
        },
      },
      effectiveNodesRef: { current: { 'timer-1': scriptNode, n2: downstream } },
      overlayRef,
      persistCurrentBlueprint: () => {},
      pushHistory: () => {},
      roomStatusRef: { current: 'disconnected' },
      setBase: () => {},
      setChunkSyncTick: () => {},
      setOverlay: () => {},
      setStatusLog: () => {},
    };
    const api = useWidgetLiveInteractions(
      ctx,
      async (...args: unknown[]) => {
        calls.push(args);
      },
      async (srcId: string) => {
        downstreamAutoRuns.push(srcId);
      }
    );
    commitVars = api.commitVars;
    return React.createElement('div');
  }

  renderToStaticMarkup(React.createElement(Harness));
  assert.ok(commitVars);
  // 1) timer tick: live + triggerClickId -> only 1 click dispatch (no duplicate varsChanged / downstream render)
  commitVars!('timer-1', { tick: 1, now: '2026-12-25T12:00:00Z' }, { propagation: 'live', triggerClickId: 't1' });
  assert.equal(calls.length, 1, 'live + triggerClickId 不应同时触发 click 与 varsChanged 双跑');
  assert.deepEqual(calls[0][1], { kind: 'click', buttonId: 't1' });
  assert.equal(overlayRef.current.runtimeVars['timer-1']?.tick, 1, 'overlayRef 应同步更新以便下游立即读到最新值');
  assert.deepEqual(downstreamAutoRuns, ['timer-1'], 'timer tick 应正常触发下游 autoRunOnChange');

  // 2) timer pause / interval config with skipAutoRun: true -> must NOT trigger downstream autoRunOnChange
  commitVars!('timer-1', { timerEnabled: false }, { propagation: 'render', skipAutoRun: true });
  assert.deepEqual(downstreamAutoRuns, ['timer-1'], 'skipAutoRun: true 时暂停定时不应误触发下游 autoRunOnChange');
});

test('setVarsLive 自身有 autoRun 按钮时只走自身级联，不再重复直刷下游；无脚本节点 submit 不重复触发 autoRun', async () => {
  const scriptCalls: unknown[][] = [];
  const ownAutoRuns: string[] = [];
  const downstreamAutoRuns: string[] = [];
  const overlayRef = {
    current: {
      runtimeVars: { s1: { input: 'latest' } } as Record<string, Record<string, unknown>>,
    },
  };
  const ownAutoBtn = {
    type: 'button', id: 'runBtn', label: '自动 /fn', fnPath: '/fn/atlas-canvas/smoke', autoRunOnChange: true,
  };
  const nodeOwn = {
    id: 'own', title: 'own',
    effectiveVars: { input: 'a', contents: [ownAutoBtn] },
    defaultVars: {},
  } as any;
  const nodePlain = {
    id: 'plain', title: 'plain',
    effectiveVars: { input: 'b', contents: [{ type: 'input', id: 'inputBox', bind: 'input' }] },
    defaultVars: {},
  } as any;
  const nodeScript = {
    id: 's1', title: 's1', script: "onSubmit('inp', () => {});",
    effectiveVars: { input: 'old' }, defaultVars: {},
  } as any;
  let api: ReturnType<typeof useWidgetLiveInteractions> | null = null;

  function Harness() {
    const ctx: any = {
      SELF_CID: 'cid-test',
      edgesRef: { current: {} },
      effectiveNodesRef: { current: { own: nodeOwn, plain: nodePlain, s1: nodeScript } },
      overlayRef,
      persistCurrentBlueprint: () => {},
      pushHistory: () => {},
      roomStatusRef: { current: 'disconnected' },
      setBase: () => {},
      setChunkSyncTick: () => {},
      setOverlay: () => {},
      setStatusLog: () => {},
    };
    api = useWidgetLiveInteractions(
      ctx,
      async (...args: unknown[]) => {
        scriptCalls.push(args);
      },
      async (srcId: string) => {
        downstreamAutoRuns.push(srcId);
      },
      async (srcId: string) => {
        if (srcId === 'own') ownAutoRuns.push(srcId);
      }
    );
    return React.createElement('div');
  }

  renderToStaticMarkup(React.createElement(Harness));
  assert.ok(api);
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = { setTimeout: () => 0, clearTimeout: () => {} };
  try {
  api!.setVarsLive('own', { input: 'next' });
  assert.deepEqual(ownAutoRuns, ['own']);
  assert.deepEqual(downstreamAutoRuns, [], '自身 autoRun 按钮的 handleRunButton 会级联下游，不应再显式触发一次');

  api!.setVarsLive('plain', { input: 'next2' });
  assert.deepEqual(ownAutoRuns, ['own']);
  assert.deepEqual(downstreamAutoRuns, ['plain'], '自身无 autoRun 按钮时仍应触发下游 autoRunOnChange');

  // 无脚本节点回车 submit：输入变动已触发过 autoRun，submit 不应重复触发任何按钮
  await api!.handleScriptInputSubmit('plain', 'inputBox', 'alpha');
  assert.deepEqual(scriptCalls, []);
  assert.deepEqual(ownAutoRuns, ['own']);
  assert.deepEqual(downstreamAutoRuns, ['plain']);

  // 有脚本节点回车 submit：执行 submit 脚本并透传最新 vars，只补下游级联，不再重复跑自身 autoRun
  await api!.handleScriptInputSubmit('s1', 'inp', 'alpha');
  assert.equal(scriptCalls.length, 1);
  assert.equal(scriptCalls[0][0], 's1');
  assert.deepEqual(scriptCalls[0][1], { kind: 'submit', inputId: 'inp', value: 'alpha' });
  assert.deepEqual(scriptCalls[0][2], { input: 'latest' });
  assert.deepEqual(downstreamAutoRuns, ['plain', 's1']);
  assert.deepEqual(ownAutoRuns, ['own']);
  } finally {
    (globalThis as any).window = prevWindow;
  }
});
