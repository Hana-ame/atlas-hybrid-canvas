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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeFixture(): { ui: CanvasUiContextValue; actions: CanvasActionsContextValue } {
  const noop = () => {};
  const ui: CanvasUiContextValue = {
    templateDrawerOpen: true,
    templateCount: 3,
    lod: 'full',
    canUndo: true,
    canRedo: false,
    historyDrawerOpen: false,
    roomStatus: 'connected',
    allTemplates: [],
    inspectingNode: null,
    scriptLogsByNode: {},
    roomName: 'demo-room',
    roomHistory: [],
    historyLoading: false,
    isSavingBase: false,
    saveKeyInput: '',
    saveKeyError: null,
    rollbackError: null,
    inspectingEdge: null,
    inspectingEdgeSourceTitle: '',
    inspectingEdgeTargetTitle: '',
    statusLog: 'ready',
    searchOpen: true,
    quickAddPos: null,
    showMinimap: false,
    annotationEditMode: false,
    showDiagnostics: false,
    isDark: false,
    trustModalState: { open: false, scripts: [] },
    roomModalOpen: false,
    roomWsUrl: 'ws://localhost:3100',
    saveModalOpen: false,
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
    onKeepScriptsLocked: noop,
    onTrustAllScripts: noop,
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

test('CanvasWorkspaceProvider supplies ui & actions contexts and renders zero-props shell consumers', () => {
  const { ui, actions } = makeFixture();
  let capturedRoom = '';
  let capturedActionRef: unknown = null;

  const Probe = () => {
    const u = useCanvasUi();
    const a = useCanvasActions();
    capturedRoom = u.roomName;
    capturedActionRef = a.onUndo;
    return React.createElement('div', { 'data-room': u.roomName }, u.statusLog);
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
});

test('CanvasWorkspaceContext architectural invariants: leaf primitive, no high-freq canvas state, App.tsx <= 1200 lines', () => {
  const ctxSrc = fs.readFileSync(path.join(ROOT, 'src/components/CanvasWorkspaceContext.tsx'), 'utf8');
  // Zero runtime internal imports (only `import type` allowed for relative paths)
  const runtimeRelativeImports = ctxSrc
    .split('\n')
    .filter((line) => /^\s*import\s+(?!type\b).*from\s+['"]\./.test(line));
  assert.deepEqual(
    runtimeRelativeImports,
    [],
    `CanvasWorkspaceContext must remain a zero-dep leaf primitive, found: ${runtimeRelativeImports.join('; ')}`
  );

  // High-frequency ReactFlow canvas state must stay out of Context
  for (const forbidden of ['rfNodes', 'rfEdges', 'threeRingBounds', 'effectiveNodes', 'effectiveAnnotations']) {
    assert.ok(
      !ctxSrc.includes(`${forbidden}:`),
      `High-frequency field "${forbidden}" must not be placed in CanvasWorkspaceContext`
    );
  }

  // App.tsx stays within router bloat soft cap (1200 lines) and mounts zero-props shell consumers
  const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  const appLines = appSrc.split('\n').length;
  assert.ok(appLines <= 1200, `src/App.tsx line count (${appLines}) exceeded 1200 soft cap`);
  assert.ok(appSrc.includes('CanvasWorkspaceProvider'));
});

test('CanvasModalsOverlay calls getSearchTargets lazily only when searchOpen is true', () => {
  let calls = 0;
  const { ui, actions } = makeFixture();
  const countedActions: CanvasActionsContextValue = {
    ...actions,
    getSearchTargets: () => {
      calls += 1;
      return { nodes: {}, annotations: {} };
    },
  };

  renderToStaticMarkup(
    React.createElement(
      CanvasWorkspaceProvider,
      { ui: { ...ui, searchOpen: false }, actions: countedActions },
      React.createElement(CanvasModalsOverlay)
    )
  );
  assert.equal(calls, 0, 'getSearchTargets must not be called while search modal is closed');

  renderToStaticMarkup(
    React.createElement(
      CanvasWorkspaceProvider,
      { ui: { ...ui, searchOpen: true }, actions: countedActions },
      React.createElement(CanvasModalsOverlay)
    )
  );
  assert.equal(calls, 1, 'getSearchTargets should be invoked once when search modal opens');
});
