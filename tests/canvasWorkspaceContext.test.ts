import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CanvasWorkspaceProvider,
  useCanvasUi,
  useCanvasActions,
  type CanvasUiContextValue,
  type CanvasActionsContextValue,
} from '../src/components/CanvasWorkspaceContext.tsx';
import { CanvasTopBar } from '../src/components/CanvasTopBar.tsx';
import { CanvasSideDrawers } from '../src/components/CanvasSideDrawers.tsx';
import { CanvasModalsOverlay } from '../src/components/CanvasModalsOverlay.tsx';
import { canvasStore, useCanvasStore } from '../src/store/canvasStore.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeFixture(): { ui: CanvasUiContextValue; actions: CanvasActionsContextValue } {
  const noop = () => {};
  const ui: CanvasUiContextValue = {
    templateCount: 3,
    lod: 'micro',
    canUndo: true,
    canRedo: false,
    allTemplates: [],
    inspectingNode: null,
    scriptLogsByNode: {},
    roomHistory: [],
    historyLoading: false,
    isSavingBase: false,
    saveKeyInput: '',
    saveKeyError: null,
    rollbackError: null,
    inspectingEdge: null,
    inspectingEdgeSourceTitle: '',
    inspectingEdgeTargetTitle: '',
    isDark: false,
    roomWsUrl: 'ws://localhost:3100',
  };
  const actions: CanvasActionsContextValue = {
    onToggleTemplateDrawer: noop,
    onCreateBlankWidget: noop,
    onUndo: noop,
    onRedo: noop,
    onOpenSearch: noop,
    onToggleHistoryDrawer: noop,
    onOpenRoomModal: noop,
    onOpenSaveModal: noop,
    onCloseTemplateDrawer: noop,
    onCreateCenter: noop,
    onDeleteCustomTemplate: noop,
    onClearScriptLogs: noop,
    onCloseInspector: noop,
    onPatchNode: noop,
    onRunScriptRefresh: noop,
    onRunButton: noop,
    onUpdateDefaultVar: noop,
    onDeleteDefaultVar: noop,
    onDuplicateNode: noop,
    onDeleteNode: noop,
    onResetLocal: noop,
    onSaveAsTemplate: noop,
    onChangeSaveKey: noop,
    onRefreshHistory: noop,
    onRollbackVersion: async () => true,
    onCloseHistoryDrawer: noop,
    onUpdateEdge: noop,
    onDeleteEdgeById: noop,
    onCloseEdgeInspector: noop,
    onSelectQuickAdd: noop,
    onCloseQuickAdd: noop,
    onCloseSearch: noop,
    onJumpToPoint: noop,
    onChangeRoomWsUrl: noop,
    onChangeRoomName: noop,
    onDisconnectRoom: noop,
    onCloseRoomModal: noop,
    onConnectRoom: noop,
    onOpenHistoryFromSave: noop,
    onCloseSaveModal: noop,
    onSaveToBackend: noop,
    getSearchTargets: () => ({ nodes: {}, annotations: {} }),
    onZoomIn: noop,
    onZoomOut: noop,
    onFitView: noop,
    onToggleMinimap: noop,
    onToggleAnnotationMode: noop,
    onToggleDiagnostics: noop,
    onToggleTheme: noop,
  };
  return { ui, actions };
}

test('useCanvasUi and useCanvasActions throw clear errors outside CanvasWorkspaceProvider', () => {
  const UiConsumer = () => {
    useCanvasUi();
    return null;
  };
  const ActionsConsumer = () => {
    useCanvasActions();
    return null;
  };

  assert.throws(
    () => renderToStaticMarkup(React.createElement(UiConsumer)),
    /useCanvasUi must be used within CanvasWorkspaceProvider/
  );
  assert.throws(
    () => renderToStaticMarkup(React.createElement(ActionsConsumer)),
    /useCanvasActions must be used within CanvasWorkspaceProvider/
  );
});

test('CanvasWorkspaceProvider + canvasStore SSOT supply ui & actions and render zero-props shell consumers', () => {
  const { ui, actions } = makeFixture();
  canvasStore.setState({
    roomName: 'demo-room',
    roomStatus: 'connected',
    templateDrawerOpen: true,
    historyDrawerOpen: false,
    statusLog: 'ready',
    searchOpen: true,
    quickAddPos: null,
    showMinimap: false,
    annotationEditMode: false,
    showDiagnostics: false,
    roomModalOpen: false,
    saveModalOpen: false,
    multiSelectMode: false,
  });

  let capturedRoom = '';
  let capturedActionRef: unknown = null;

  const Probe = () => {
    const roomName = useCanvasStore((s) => s.roomName);
    const statusLog = useCanvasStore((s) => s.statusLog);
    const a = useCanvasActions();
    capturedRoom = roomName;
    capturedActionRef = a.onUndo;
    return React.createElement('div', { 'data-room': roomName }, statusLog);
  };

  const html = renderToStaticMarkup(
    React.createElement(
      ReactFlowProvider,
      null,
      React.createElement(
        CanvasWorkspaceProvider,
        { ui, actions },
        React.createElement(Probe),
        React.createElement(CanvasTopBar),
        React.createElement(CanvasSideDrawers),
        React.createElement(CanvasModalsOverlay)
      )
    )
  );

  assert.equal(capturedRoom, 'demo-room');
  assert.equal(capturedActionRef, actions.onUndo);
  assert.ok(html.includes('demo-room'));
  assert.ok(html.includes('ready'));

  assert.ok(
    html.includes('title="切换深/浅色主题"'),
    'CanvasTopBar must render the floating toolbar theme toggle'
  );
  assert.equal(html.includes('工程诊断 ('), false, 'CanvasTopBar should not expose debug diagnostics button');
  assert.ok(html.includes('title="适配视图 (F / 0)"'), 'CanvasTopBar must render the fit-view button');
});

test('CanvasWorkspaceContext architectural invariants: leaf primitive, no high-freq or SSOT fields, App.tsx <= 550 lines', () => {
  const ctxSrc = fs.readFileSync(path.join(ROOT, 'src/components/CanvasWorkspaceContext.tsx'), 'utf8');
  const runtimeRelativeImports = ctxSrc
    .split('\n')
    .filter((line) => /^\s*import\s+(?!type\b).*from\s+['"]\./.test(line));
  assert.deepEqual(
    runtimeRelativeImports,
    [],
    `CanvasWorkspaceContext must remain a zero-dep leaf primitive, found: ${runtimeRelativeImports.join('; ')}`
  );

  // High-frequency ReactFlow state & canvasStore SSOT fields must stay out of CanvasUiContextValue
  for (const forbidden of [
    'rfNodes',
    'rfEdges',
    'threeRingBounds',
    'effectiveNodes',
    'effectiveAnnotations',
    'templateDrawerOpen',
    'historyDrawerOpen',
    'roomStatus',
    'roomName',
    'statusLog',
    'searchOpen',
    'multiSelectMode',
  ]) {
    assert.ok(
      !ctxSrc.includes(`${forbidden}:`),
      `Field "${forbidden}" must not be duplicated in CanvasWorkspaceContext`
    );
  }

  // App.tsx stays <= 550 lines after v155 Phase 3 slimdown and has zero shadow-copy useEffect
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const appLines = appSrc.split('\n').length;
  assert.ok(appLines <= 550, `src/App.tsx line count (${appLines}) exceeded v155 550-line cap`);
  assert.ok(appSrc.includes('CanvasWorkspaceProvider'));
  assert.ok(
    !/selectedNodeId:\s*inspectingNodeId/.test(appSrc),
    'src/App.tsx must not mirror inspectingNodeId into canvasStore via useEffect'
  );
});

test('CanvasModalsOverlay calls getSearchTargets lazily only when canvasStore.searchOpen is true', () => {
  let calls = 0;
  const { ui, actions } = makeFixture();
  const countedActions: CanvasActionsContextValue = {
    ...actions,
    getSearchTargets: () => {
      calls += 1;
      return { nodes: {}, annotations: {} };
    },
  };

  canvasStore.setState({ searchOpen: false, quickAddPos: null });
  renderToStaticMarkup(
    React.createElement(
      CanvasWorkspaceProvider,
      { ui, actions: countedActions },
      React.createElement(CanvasModalsOverlay)
    )
  );
  assert.equal(calls, 0, 'getSearchTargets must not be called while search modal is closed');

  canvasStore.setState({ searchOpen: true, quickAddPos: null });
  renderToStaticMarkup(
    React.createElement(
      CanvasWorkspaceProvider,
      { ui, actions: countedActions },
      React.createElement(CanvasModalsOverlay)
    )
  );
  assert.equal(calls, 1, 'getSearchTargets should be invoked once when search modal opens');
  canvasStore.setState({ searchOpen: false });
});
