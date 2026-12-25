/**
 * @file widgetNodeTypes.ts
 * @description 画布节点壳（canvas-engine）与纯卡片体（card-engine）共享的数据契约（零 React / 零 @xyflow/react）。
 */
import type { CanvasNodeActions } from './runtime/canvasNodeActions';
import type { EffectiveBlueprintNode, RoomHistoryEntryItem, WidgetButtonSpec } from './types';

export interface WidgetNodeData extends Record<string, unknown> {
  entity: EffectiveBlueprintNode;
  onRunButton: (nodeId: string, btn: WidgetButtonSpec) => void;
  /** 统一画布节点交互动作服务（与 Cordis `canvas.nodeActions` 同源） */
  nodeActions?: CanvasNodeActions;
  onToggleLock: (nodeId: string) => void;
  onToggleDataLock?: (nodeId: string) => void;
  onResetLocal: (nodeId: string) => void;
  onEditTitle: (nodeId: string, nextTitle: string) => void;
  onEditBody: (nodeId: string, nextBody: string) => void;
  onResizeNode: (nodeId: string, width: number, height: number, x?: number, y?: number) => void;
  onOpenInspector: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onOpenWidgetHistory: (nodeId: string) => void;
  widgetHistoryOpen: boolean;
  widgetHistoryEntries: RoomHistoryEntryItem[];
  widgetHistoryLoading: boolean;
  busyButtonKey: string | null;
  mediaActive?: boolean;
  /** 当前已由可渲染连线占用的输入端口 id，用于默认只显示有连接的端口 */
  connectedInputPortIds?: string[];
  /** 当前已由可渲染连线占用的输出端口 id，用于默认只显示有连接的端口 */
  connectedOutputPortIds?: string[];
  hoverHighlightRole?: 'self' | 'upstream' | 'downstream' | 'both' | 'dimmed';
  zoneAccess?: { canRead: boolean; canWrite: boolean; canRun: boolean; matchedZoneIds?: string[] };
}
