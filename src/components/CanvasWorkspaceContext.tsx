/**
 * @file CanvasWorkspaceContext.tsx
 * @description 按更新频率拆分的双层画布工作区 Context（v155 瘦身版）：
 * - `CanvasActionsContext`：稳定动作回调（低频/零重渲染）
 * - `CanvasUiContext`：仅保留派生数据与表单/历史态（房间会话与面板开关态已于 v155 全部迁入 `canvasStore` 单一真相源，
 *   子面板直接通过 `useCanvasStore(selector)` 细粒度订阅）
 * 高频画布数据（rfNodes / rfEdges / threeRingBounds）不进 Context，留在 ReactFlow 局部层避免全屏重渲染。
 */
import React, { createContext, useContext } from 'react';
import type {
  BlueprintEdge,
  BlueprintTemplate,
  CanvasAnnotation,
  EffectiveBlueprintNode,
  LODLevel,
  ScriptConsoleEntry,
} from '../core/types';
import type { RoomHistoryEntryItem } from './VersionHistoryDrawer';
import type { GroupTemplate } from '../core/templates/groupTemplates';

export interface CanvasUiContextValue {
  templateCount: number;
  lod: LODLevel;
  canUndo: boolean;
  canRedo: boolean;
  allTemplates: BlueprintTemplate[];
  inspectingNode: EffectiveBlueprintNode | null;
  scriptLogsByNode: Record<string, ScriptConsoleEntry[]>;
  roomHistory: RoomHistoryEntryItem[];
  historyLoading: boolean;
  isSavingBase: boolean;
  saveKeyInput: string;
  saveKeyError: string | null;
  rollbackError: string | null;
  inspectingEdge: BlueprintEdge | null;
  inspectingEdgeSourceTitle: string;
  inspectingEdgeTargetTitle: string;
  isDark: boolean;
  roomWsUrl: string;
  groupTemplates?: GroupTemplate[];
}

export interface CanvasActionsContextValue {
  onToggleTemplateDrawer: () => void;
  onCreateBlankWidget: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenSearch: () => void;
  onToggleHistoryDrawer: () => void;
  onOpenRoomsDirectory?: () => void;
  onOpenRoomModal: () => void;
  onOpenSaveModal: () => void;
  onCloseTemplateDrawer: () => void;
  onCreateCenter: (tpl: BlueprintTemplate) => void;
  onDeleteCustomTemplate: (id: string) => void;
  onClearScriptLogs: (nodeId: string) => void;
  onCloseInspector: () => void;
  onPatchNode: (nodeId: string, patch: Partial<EffectiveBlueprintNode>, options?: { debounceHistory?: boolean }) => void;
  onRunScriptRefresh: (nodeId: string) => void;
  onRunButton: (nodeId: string, btn: import('../core/types').WidgetButtonSpec) => void;
  onUpdateDefaultVar: (nodeId: string, key: string, rawVal: string) => void;
  onDeleteDefaultVar: (nodeId: string, key: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onResetLocal: (nodeId: string) => void;
  onSaveAsTemplate: (node: EffectiveBlueprintNode) => void;
  onChangeSaveKey: (key: string) => void;
  onRefreshHistory: () => void;
  onRollbackVersion: (version: number) => Promise<boolean>;
  onCloseHistoryDrawer: () => void;
  onUpdateEdge: (edgeId: string, patch: Partial<BlueprintEdge>) => void;
  onDeleteEdgeById: (edgeId: string) => void;
  onCloseEdgeInspector: () => void;
  onSelectQuickAdd: (tpl: BlueprintTemplate) => void;
  onCloseQuickAdd: () => void;
  onCloseSearch: () => void;
  onJumpToPoint: (wx: number, wy: number, z?: number, selectId?: string) => void;
  onChangeRoomWsUrl: (url: string) => void;
  onChangeRoomName: (name: string) => void;
  onDisconnectRoom: () => void;
  onCloseRoomModal: () => void;
  onConnectRoom: () => void;
  onOpenHistoryFromSave: () => void;
  onCloseSaveModal: () => void;
  onSaveToBackend: () => void;
  getSearchTargets: () => {
    nodes: Record<string, EffectiveBlueprintNode>;
    annotations: Record<string, CanvasAnnotation>;
  };
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
  onToggleMinimap: () => void;
  onToggleAnnotationMode: () => void;
  onToggleDiagnostics: () => void;
  onToggleGhostDiffDemo?: () => void;
  onToggleTheme: () => void;
  onToggleMultiSelectMode?: () => void;
  onInstantiateGroupTemplate?: (tpl: GroupTemplate) => void;
  onDeleteGroupTemplate?: (id: string) => void;
}

const CanvasUiContext = createContext<CanvasUiContextValue | null>(null);
const CanvasActionsContext = createContext<CanvasActionsContextValue | null>(null);

export interface CanvasWorkspaceProviderProps {
  ui: CanvasUiContextValue;
  actions: CanvasActionsContextValue;
  children: React.ReactNode;
}

export const CanvasWorkspaceProvider: React.FC<CanvasWorkspaceProviderProps> = ({
  ui,
  actions,
  children,
}) => (
  <CanvasActionsContext.Provider value={actions}>
    <CanvasUiContext.Provider value={ui}>{children}</CanvasUiContext.Provider>
  </CanvasActionsContext.Provider>
);

export function useCanvasUi(): CanvasUiContextValue {
  const ctx = useContext(CanvasUiContext);
  if (!ctx) throw new Error('useCanvasUi must be used within CanvasWorkspaceProvider');
  return ctx;
}

export function useCanvasActions(): CanvasActionsContextValue {
  const ctx = useContext(CanvasActionsContext);
  if (!ctx) throw new Error('useCanvasActions must be used within CanvasWorkspaceProvider');
  return ctx;
}
