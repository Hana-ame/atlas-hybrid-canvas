/**
 * @file canvasCtx.ts
 * @description 拆分后各 canvas hook 共享的上下文类型（App.tsx 组装，hook 消费）。
 * 按读写域拆分为 4 个窄子接口（GraphState / Viewport / CollabUi / ScriptRuntime），
 * 再组合出向后兼容的 `CanvasHookCtx`，各 hook 可只声明自身真正消费的窄切片，压低隐性耦合树宽。
 */
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import type { useStoreApi } from '@xyflow/react';
import type {
  BaseBlueprint,
  BlueprintEdge,
  BlueprintTemplate,
  EffectiveBlueprintNode,
  LocalNodePatch,
  LocalOverlayState,
  ScriptConsoleEntry,
} from '../../core/types';
import type { RoomStatus } from '../../core/sync/roomClient';
import type { EdgeSnapshot, PeerWidgetSnapshot, ScriptTriggerEvent } from '../../core/scriptSandbox';
import type { computeThreeRingBounds } from '../../core/graph/viewportCulling';

export interface ScriptAuditEntry {
  key: string;
  nodeId: string;
  nodeTitle: string;
  kind: string;
  preview: string;
}

export type RFStore = ReturnType<typeof useStoreApi>;
export type ThreeRingBounds = ReturnType<typeof computeThreeRingBounds>;
export type TrustModalState = {
  open: boolean;
  sourceLabel: string;
  entries: ScriptAuditEntry[];
};

export type ExecuteUnifiedWidgetScript = (
  nodeId: string,
  trigger: ScriptTriggerEvent,
  overrideVars?: Record<string, unknown>,
  depth?: number,
  peerOverrides?: Record<string, Partial<PeerWidgetSnapshot>>,
  edgesOverride?: Record<string, BlueprintEdge>
) => Promise<void>;

export type BuildPeerSnapshots = (
  sourceNodes: Record<string, EffectiveBlueprintNode>,
  overrides?: Record<string, Partial<PeerWidgetSnapshot>>
) => Record<string, PeerWidgetSnapshot>;

export type BuildEdgeSnapshots = (edgeMap: Record<string, BlueprintEdge>) => EdgeSnapshot[];

/** 1. 画布图数据与双层状态域（底座 + 本地覆盖层 + 撤销栈） */
export interface CanvasGraphStateCtx {
  SELF_CID: string;
  baseRef: MutableRefObject<BaseBlueprint>;
  edgesRef: MutableRefObject<Record<string, BlueprintEdge>>;
  effectiveNodes: Record<string, EffectiveBlueprintNode>;
  effectiveNodesRef: MutableRefObject<Record<string, EffectiveBlueprintNode>>;
  overlayHydrated: boolean;
  overlayRef: MutableRefObject<LocalOverlayState>;
  pushHistory: () => void;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setOverlay: Dispatch<SetStateAction<LocalOverlayState>>;
}

/** 2. 视口与 ReactFlow 几何域 */
export interface CanvasViewportCtx {
  rf: ReactFlowInstance;
  rfStore: RFStore;
  threeRingBounds: ThreeRingBounds;
}

/** 3. 协同房间、模板与画布 UI 面板域 */
export interface CanvasCollabUiCtx {
  allTemplates: BlueprintTemplate[];
  instantiateTemplateAt: (tpl: BlueprintTemplate, worldX: number, worldY: number) => void;
  roomStatusRef: MutableRefObject<RoomStatus>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  setCustomTemplates: Dispatch<SetStateAction<BlueprintTemplate[]>>;
  setInspectingNodeId: Dispatch<SetStateAction<string | null>>;
  setStatusLog: Dispatch<SetStateAction<string>>;
  setTemplateDrawerOpen: Dispatch<SetStateAction<boolean>>;
  textEditHistoryTimerRef: MutableRefObject<number | null>;
}

/** 4. 脚本沙箱运行时与信任审计域 */
export interface CanvasScriptRuntimeCtx {
  appendNodeLogs: (
    nodeId: string,
    triggerLabel: string,
    entries: Array<{ level: 'log' | 'error' | 'info'; message: string }>
  ) => void;
  renderedScriptsRef: MutableRefObject<Set<string>>;
  setBusyButtonKey: Dispatch<SetStateAction<string | null>>;
  setScriptLogsByNode: Dispatch<SetStateAction<Record<string, ScriptConsoleEntry[]>>>;
  setTrustModalState: Dispatch<SetStateAction<TrustModalState>>;
  setUntrustedScriptKeys: Dispatch<SetStateAction<Set<string>>>;
  untrustedScriptKeys: Set<string>;
  untrustedScriptKeysRef: MutableRefObject<Set<string>>;
  validateConnectionByWidgetsRef: MutableRefObject<
    (
      source: string,
      target: string,
      fromPort: string,
      toPort: string,
      activeEdgeMap: Record<string, BlueprintEdge>
    ) => Promise<{ ok: boolean; reason?: string }>
  >;
}

/** 向后兼容的完整组合契约（由 App.tsx 装配） */
export interface CanvasHookCtx
  extends CanvasGraphStateCtx,
    CanvasViewportCtx,
    CanvasCollabUiCtx,
    CanvasScriptRuntimeCtx {}

/** useCanvasDragDrop 窄切片：仅接触视口变换与模板抽屉 */
export type CanvasDragDropCtx = Pick<CanvasViewportCtx, 'rf' | 'rfStore'> &
  Pick<CanvasCollabUiCtx, 'allTemplates' | 'instantiateTemplateAt' | 'setTemplateDrawerOpen'>;

/** useWidgetScriptExecution 窄切片：仅接触图状态、三环边界、房间状态与脚本运行时 */
export type CanvasScriptExecutionCtx = CanvasGraphStateCtx &
  Pick<CanvasViewportCtx, 'threeRingBounds'> &
  Pick<CanvasCollabUiCtx, 'roomStatusRef' | 'setChunkSyncTick' | 'setStatusLog'> &
  Omit<CanvasScriptRuntimeCtx, 'setScriptLogsByNode' | 'setUntrustedScriptKeys'>;

/** useCanvasNodeOps 窄切片：仅消费节点操作、协同补丁与脚本信任审计所需字段 */
export type CanvasNodeOpsCtx = Pick<
  CanvasGraphStateCtx,
  'SELF_CID' | 'baseRef' | 'edgesRef' | 'effectiveNodesRef' | 'pushHistory' | 'setBase' | 'setOverlay'
> &
  Pick<
    CanvasCollabUiCtx,
    'setChunkSyncTick' | 'setCustomTemplates' | 'setInspectingNodeId' | 'setStatusLog' | 'setTemplateDrawerOpen' | 'textEditHistoryTimerRef'
  > &
  Pick<
    CanvasScriptRuntimeCtx,
    'renderedScriptsRef' | 'setScriptLogsByNode' | 'setTrustModalState' | 'setUntrustedScriptKeys' | 'untrustedScriptKeysRef'
  > & {
    commitInteractiveNodePatches: (patches: Record<string, LocalNodePatch>) => void;
    executeUnifiedWidgetScript: ExecuteUnifiedWidgetScript;
  };

/** useCanvasEdgeOps 只碰底座与连线面板状态 */
export interface CanvasEdgeOpsCtx {
  SELF_CID: string;
  baseRef: MutableRefObject<BaseBlueprint>;
  pushHistory: () => void;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setHistoryDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setInspectingEdgeId: Dispatch<SetStateAction<string | null>>;
  setInspectingNodeId: Dispatch<SetStateAction<string | null>>;
  setStatusLog: Dispatch<SetStateAction<string>>;
  setWidgetHistoryNodeId: Dispatch<SetStateAction<string | null>>;
}

/** useCanvasEdgeConnections 窄切片：仅消费连线校验、脚本传播与插头/边选中所需字段 */
export type CanvasEdgeConnectionsCtx = Pick<
  CanvasGraphStateCtx,
  'SELF_CID' | 'edgesRef' | 'effectiveNodesRef' | 'overlayRef' | 'pushHistory' | 'setBase' | 'setOverlay'
> &
  Pick<CanvasViewportCtx, 'rf'> &
  Pick<CanvasCollabUiCtx, 'setChunkSyncTick' | 'setStatusLog'> &
  Pick<CanvasScriptRuntimeCtx, 'untrustedScriptKeys' | 'untrustedScriptKeysRef' | 'validateConnectionByWidgetsRef'> & {
    executeUnifiedWidgetScript: ExecuteUnifiedWidgetScript;
    buildEdgeSnapshots: BuildEdgeSnapshots;
    buildPeerSnapshots: BuildPeerSnapshots;
    handleRemoveDanglingPlug: (plugId: string, edgeId: string) => void;
    setEditingEdgeLabelId: Dispatch<SetStateAction<string | null>>;
    setSelectedEdgeIds: Dispatch<SetStateAction<Set<string>>>;
  };
