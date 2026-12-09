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

  // 回归：v0.132.0 把顶栏从 App.tsx 抽进 CanvasTopBar 时只搬了 props 没搬渲染语句，
  // 浮动工具条（缩放 / 小地图 / 注释层 / 主题 / 工程诊断）整体从 DOM 里消失，
  // 连带「导出 JSON」「导入 JSON」也进不去（它们挂在工程诊断浮层下）。
  // 这里锁死"顶栏渲染即带上工具条"，避免再被重构顺手丢掉。
  assert.ok(
    html.includes('title="切换深/浅色主题"'),
    'CanvasTopBar must render the floating toolbar theme toggle'
  );
  assert.ok(html.includes('工程诊断 ('), 'CanvasTopBar must render the diagnostics launcher');
  assert.ok(html.includes('title="适配视图 (F / 0)"'), 'CanvasTopBar must render the fit-view button');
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
