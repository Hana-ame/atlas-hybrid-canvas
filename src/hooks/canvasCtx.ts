/**
 * @file canvasCtx.ts
 * @description 拆分后各 canvas hook 共享的上下文类型（App.tsx 组装，hook 消费）。
 * 之前各 hook 用 `ctx: Record<string, any>` 接收，导致解构出来的 setter/ref 全部退化成 any，
 * 既丢失类型安全，也让 `Object.entries(edgesRef.current)` 之类的调用推断出 unknown。
 * 这里给出精确契约：hook 少传一个字段、传错一个类型，都会在编译期报错。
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
} from '../core/types';
import type { RoomStatus } from '../core/roomClient';
import type { ScriptAuditEntry } from '../core/scriptAudit';
import type { EdgeSnapshot, PeerWidgetSnapshot, ScriptTriggerEvent } from '../core/scriptSandbox';
import type { computeThreeRingBounds } from '../core/viewportCulling';
import type { ScriptConsoleEntry } from '../components/NodeInspectorPanel';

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

/** useCanvasDragDrop / useWidgetScriptExecution 共享的基础契约 */
export interface CanvasHookCtx {
  SELF_CID: string;
  allTemplates: BlueprintTemplate[];
  appendNodeLogs: (
    nodeId: string,
    triggerLabel: string,
    entries: Array<{ level: 'log' | 'error' | 'info'; message: string }>
  ) => void;
  baseRef: MutableRefObject<BaseBlueprint>;
  edgesRef: MutableRefObject<Record<string, BlueprintEdge>>;
  effectiveNodes: Record<string, EffectiveBlueprintNode>;
  effectiveNodesRef: MutableRefObject<Record<string, EffectiveBlueprintNode>>;
  instantiateTemplateAt: (tpl: BlueprintTemplate, worldX: number, worldY: number) => void;
  overlayHydrated: boolean;
  overlayRef: MutableRefObject<LocalOverlayState>;
  pushHistory: () => void;
  renderedScriptsRef: MutableRefObject<Set<string>>;
  rf: ReactFlowInstance;
  rfStore: RFStore;
  roomStatusRef: MutableRefObject<RoomStatus>;
  setBase: Dispatch<SetStateAction<BaseBlueprint>>;
  setBusyButtonKey: Dispatch<SetStateAction<string | null>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  setCustomTemplates: Dispatch<SetStateAction<BlueprintTemplate[]>>;
  setInspectingNodeId: Dispatch<SetStateAction<string | null>>;
  setOverlay: Dispatch<SetStateAction<LocalOverlayState>>;
  setScriptLogsByNode: Dispatch<SetStateAction<Record<string, ScriptConsoleEntry[]>>>;
  setStatusLog: Dispatch<SetStateAction<string>>;
  setTemplateDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setTrustModalState: Dispatch<SetStateAction<TrustModalState>>;
  setUntrustedScriptKeys: Dispatch<SetStateAction<Set<string>>>;
  textEditHistoryTimerRef: MutableRefObject<number | null>;
  threeRingBounds: ThreeRingBounds;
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

/** useCanvasNodeOps 需要脚本调度器与协同 patch 提交器（由 useWidgetScriptExecution 产出） */
export interface CanvasNodeOpsCtx extends CanvasHookCtx {
  commitInteractiveNodePatches: (patches: Record<string, LocalNodePatch>) => void;
  executeUnifiedWidgetScript: ExecuteUnifiedWidgetScript;
}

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

/** useCanvasEdgeConnections 需要脚本校验/传播、插头清理以及连线选中/标签编辑态 setter */
export interface CanvasEdgeConnectionsCtx extends CanvasNodeOpsCtx {
  buildEdgeSnapshots: BuildEdgeSnapshots;
  buildPeerSnapshots: BuildPeerSnapshots;
  handleRemoveDanglingPlug: (plugId: string, edgeId: string) => void;
  setEditingEdgeLabelId: Dispatch<SetStateAction<string | null>>;
  setSelectedEdgeIds: Dispatch<SetStateAction<Set<string>>>;
}
