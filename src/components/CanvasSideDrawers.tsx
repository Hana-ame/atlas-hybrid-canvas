/**
 * @file CanvasSideDrawers.tsx
 * @description 模板库抽屉、节点属性/脚本面板、房间历史抽屉、连线属性面板及状态浮条（零 props，消费双层 Context）。
 */
import React, { Suspense, lazy } from 'react';
import { TemplateDrawer } from './TemplateDrawer';
import { useCanvasActions, useCanvasUi } from './CanvasWorkspaceContext';

const NodeInspectorPanel = lazy(() =>
  import('./NodeInspectorPanel').then((m) => ({ default: m.NodeInspectorPanel }))
);
const VersionHistoryDrawer = lazy(() =>
  import('./VersionHistoryDrawer').then((m) => ({ default: m.VersionHistoryDrawer }))
);
const EdgeInspectorPanel = lazy(() =>
  import('./EdgeInspectorPanel').then((m) => ({ default: m.EdgeInspectorPanel }))
);

export const CanvasSideDrawers: React.FC = () => {
  const {
    templateDrawerOpen,
    allTemplates,
    inspectingNode,
    scriptLogsByNode,
    historyDrawerOpen,
    roomName,
    roomHistory,
    historyLoading,
    isSavingBase,
    saveKeyInput,
    rollbackError,
    inspectingEdge,
    inspectingEdgeSourceTitle,
    inspectingEdgeTargetTitle,
    statusLog,
    groupTemplates,
  } = useCanvasUi();
  const {
    onCloseTemplateDrawer,
    onCreateCenter,
    onDeleteCustomTemplate,
    onInstantiateGroupTemplate,
    onDeleteGroupTemplate,
    onClearScriptLogs,
    onCloseInspector,
    onPatchNode,
    onRunScriptRefresh,
    onUpdateDefaultVar,
    onDeleteDefaultVar,
    onDuplicateNode,
    onDeleteNode,
    onResetLocal,
    onSaveAsTemplate,
    onChangeSaveKey,
    onRefreshHistory,
    onRollbackVersion,
    onCloseHistoryDrawer,
    onUpdateEdge,
    onDeleteEdgeById,
    onCloseEdgeInspector,
  } = useCanvasActions();

  return (
    <>
      <TemplateDrawer
        open={templateDrawerOpen}
        templates={allTemplates}
        groupTemplates={groupTemplates}
        onClose={onCloseTemplateDrawer}
        onCreateCenter={onCreateCenter}
        onDeleteCustomTemplate={onDeleteCustomTemplate}
        onInstantiateGroupTemplate={onInstantiateGroupTemplate}
        onDeleteGroupTemplate={onDeleteGroupTemplate}
      />

      {inspectingNode && (
        <Suspense fallback={null}>
          <NodeInspectorPanel
            node={inspectingNode}
            scriptLogs={scriptLogsByNode[inspectingNode.id] ?? []}
            onClearScriptLogs={onClearScriptLogs}
            onClose={onCloseInspector}
            onPatchNode={onPatchNode}
            onRunScriptRefresh={onRunScriptRefresh}
            onUpdateDefaultVar={onUpdateDefaultVar}
            onDeleteDefaultVar={onDeleteDefaultVar}
            onDuplicateNode={onDuplicateNode}
            onDeleteNode={onDeleteNode}
            onResetLocal={onResetLocal}
            onSaveAsTemplate={onSaveAsTemplate}
          />
        </Suspense>
      )}

      {historyDrawerOpen && (
        <Suspense fallback={null}>
          <VersionHistoryDrawer
            open={historyDrawerOpen}
            roomName={roomName}
            entries={roomHistory}
            loading={historyLoading}
            submitting={isSavingBase}
            saveKey={saveKeyInput}
            error={rollbackError}
            onChangeSaveKey={onChangeSaveKey}
            onRefresh={onRefreshHistory}
            onRollback={onRollbackVersion}
            onClose={onCloseHistoryDrawer}
          />
        </Suspense>
      )}

      {inspectingEdge && (
        <Suspense fallback={null}>
          <EdgeInspectorPanel
            edge={inspectingEdge}
            sourceTitle={inspectingEdgeSourceTitle}
            targetTitle={inspectingEdgeTargetTitle}
            onUpdateEdge={onUpdateEdge}
            onDeleteEdge={onDeleteEdgeById}
            onClose={onCloseEdgeInspector}
          />
        </Suspense>
      )}

      {statusLog && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute top-4 left-1/2 z-30 -translate-x-1/2 rounded-full border border-slate-200 dark:border-white/15 bg-slate-900/90 px-4 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur"
        >
          {statusLog}
        </div>
      )}
    </>
  );
};
