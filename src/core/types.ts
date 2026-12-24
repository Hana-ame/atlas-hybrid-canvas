export const TEMPLATE_DRAG_MIME = 'application/x-atlas-template-id';

/**
 * @file types.ts
 * @description Atlas Hybrid Canvas 全局核心数据模型定义。
 *
 * 严格区分四类核心概念：
 * 1. Chunk（512×512 空间分区）：底层空间哈希网格与离屏瓦片缓存单元；
 * 2. BlueprintNode（控件节点）：近/中景由 React Flow 渲染为原生 DOM，全景由底层瓦片接管；
 * 3. CanvasAnnotation（背景注释层）：分为「文本框（text）」与「等比插图（image）」两类，平时点击穿透；
 * 4. LocalOverlayState（个人本地叠加层）：运行时 vars、字段级节点补丁与脚本触发的背景覆盖，全量存 IndexedDB。
 */

export type ChunkKey = `${number},${number}`;

/**
 * 零运行时开销的语义品牌类型（Branded Types）：
 * 仅能经由唯一边界构造/解析器产出，防止未清洗的原始字符串（如路径穿越串）或不同实体 ID 混用。
 */
export type Brand<T, B extends string> = T & { readonly __brand: B };

/** 经 normalizeRoomPath() 防穿越清洗后的合法房间路径 */
export type RoomPath = Brand<string, 'RoomPath'>;
/** 经边界校验的非空控件节点 ID */
export type NodeId = Brand<string, 'NodeId'>;
/** 经边界校验的非空连线 ID */
export type EdgeId = Brand<string, 'EdgeId'>;
/** 经边界校验的非空协同客户端 ID */
export type ClientId = Brand<string, 'ClientId'>;

export interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ChunkCoord {
  cx: number;
  cy: number;
}

export type LODLevel = 'macro' | 'meso' | 'micro';

export interface NodePortSpec {
  id: string;
  label?: string;
}

export interface WidgetButtonSpec {
  id: string;
  label: string;
  variant?: 'primary' | 'secondary' | 'success' | 'danger';
  actionType: 'script' | 'proxy_http';
  code?: string;
  /** 直接调用 pi-runner 自带的 /fn 函数（如 /fn/setup/check-pi-env），设置后优先于 code，经 POST /fn 执行 */
  fnPath?: string;
  proxyUrl?: string;
  proxyMethod?: 'GET' | 'POST';
  proxyBody?: string;
  useProxy?: boolean;
}

export interface ContentTextBlock {
  type: 'text';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  text: string;
  align?: 'left' | 'center' | 'right';
  color?: string;
  fontSize?: number;
  bold?: boolean;
  mono?: boolean;
  box?: boolean;
}

export interface ContentButtonBlock {
  type: 'button';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  label: string;
  variant?: 'primary' | 'secondary' | 'success' | 'danger';
  width?: number;
  height?: number;
  icon?: 'play' | 'globe';
  disabled?: boolean;
  /** 点击后运行的代码：有后端时自动部署为 /fn/atlas-canvas/<hash> 并 POST /fn 执行（无后端时走浏览器沙箱） */
  code?: string;
  /** 选择 pi-runner 自带的 /fn 函数（如 /fn/setup/check-pi-env）：设置后优先于 code，点击时直接 POST /fn 执行 */
  fnPath?: string;
  /** 上游输入变化时自动运行（onChange） */
  autoRunOnChange?: boolean;
  /** 触发自动运行的指定输入端口 ID 列表（如 ['in-1', 'in-2']） */
  autoRunPorts?: string[];
}

export interface ContentInputBlock {
  type: 'input' | 'textarea';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  bind?: string;
  placeholder?: string;
  multiline?: boolean;
  width?: number;
  height?: number;
  rows?: number;
  maxHeight?: number;
  autoGrow?: boolean;
  fontSize?: number;
  mono?: boolean;
  textColor?: string;
  bgColor?: string;
  borderColor?: string;
  disabled?: boolean;
  readOnly?: boolean;
  maxLength?: number;
  submitOnCtrlEnter?: boolean;
  resize?: 'none' | 'vertical' | 'both';
}

export interface ContentPdfBlock {
  type: 'pdf';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  url?: string;
  page?: number;
  height?: number;
  useProxy?: boolean;
  bindUrl?: string;
  bindPage?: string;
  bindProxy?: string;
}

export interface ContentApiPollerBlock {
  type: 'api_poller';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  url?: string;
  method?: 'GET' | 'POST';
  intervalSec?: number;
  jsonPath?: string;
  useProxy?: boolean;
  enabled?: boolean;
  bindUrl?: string;
  bindMethod?: string;
  bindInterval?: string;
  bindJsonPath?: string;
  bindProxy?: string;
  bindEnabled?: string;
}

export interface ContentImageBlock {
  type: 'image';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  url?: string;
  caption?: string;
  fit?: 'contain' | 'cover';
  bindUrl?: string;
  bindCaption?: string;
  bindFit?: string;
}

export interface ContentVideoBlock {
  type: 'video';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  url?: string;
  poster?: string;
  loop?: boolean;
  muted?: boolean;
  bindUrl?: string;
  bindLoop?: string;
  bindMuted?: string;
}

export interface ContentSliderBlock {
  type: 'slider';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  bind?: string;
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  value?: number;
  unit?: string;
  showValue?: boolean;
  accentColor?: string;
  width?: number;
}

export interface ContentPad2DBlock {
  type: 'pad2d';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  label?: string;
  labelX?: string;
  labelY?: string;
  bindX?: string;
  bindY?: string;
  x?: number;
  y?: number;
  minX?: number;
  maxX?: number;
  stepX?: number;
  minY?: number;
  maxY?: number;
  stepY?: number;
  unitX?: string;
  unitY?: string;
  invertY?: boolean;
  height?: number;
  accentColor?: string;
}

export interface ContentImageButtonBlock {
  type: 'image_button';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  bind?: string;
  label?: string;
  toggle?: boolean;
  on?: boolean;
  offImage?: string;
  onImage?: string;
  hoverImage?: string;
  clickImage?: string;
  bindOffImage?: string;
  bindOnImage?: string;
  bindHoverImage?: string;
  bindClickImage?: string;
  width?: number;
  height?: number;
  disabled?: boolean;
  showStateBadge?: boolean;
}

export interface ContentGitGatewayBlock {
  type: 'git_gateway';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  baseUrl?: string;
  selectedRepo?: string;
  activeTab?: 'prs' | 'todo';
  autoRefreshSec?: number;
  bindBaseUrl?: string;
  bindSelectedRepo?: string;
  bindTab?: string;
  bindAutoRefresh?: string;
}

export interface ContentPiAgentBlock {
  type: 'pi_agent';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  baseUrl?: string;
  publicEnabled?: boolean;
  allowedInputPorts?: string[];
  promptTemplate?: string;
  provider?: string;
  model?: string;
  toolProfile?: string;
  maxInputChars?: number;
  bindBaseUrl?: string;
}

export interface ContentPluginBlock {
  type: 'plugin';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  pluginId: string;
  title?: string;
  baseUrl?: string;
  apiPath?: string;
  entryUrl?: string;
  config?: Record<string, unknown>;
  bindBaseUrl?: string;
  bindEntryUrl?: string;
}

export type OverlayRenderer = () => unknown;

export interface ScriptConsoleEntry {
  id: string;
  ts: string;
  level: 'log' | 'error' | 'info';
  trigger: string;
  message: string;
}

export interface ContentMailboxBlock {
  type: 'mailbox';
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id: string;
  bindBox?: string;
  bindIncoming?: string;
  bindOutput?: string;
  pollIntervalMs?: number;
}

export type ContentLeafBlock =
  | ContentTextBlock
  | ContentButtonBlock
  | ContentInputBlock
  | ContentPdfBlock
  | ContentApiPollerBlock
  | ContentImageBlock
  | ContentVideoBlock
  | ContentSliderBlock
  | ContentPad2DBlock
  | ContentImageButtonBlock
  | ContentGitGatewayBlock
  | ContentPiAgentBlock
  | ContentPluginBlock
  | ContentMailboxBlock;
export interface ContentCustomBlock {
  type: string;
  /** 组件变量名（映射至节点变量 defaultVars[name]，修改变量可控制组件全部参数） */
  name?: string;
  id?: string;
  [key: string]: unknown;
}

export type AnyContentBlock = ContentLeafBlock | ContentCustomBlock;
export type ContentFlowItem = AnyContentBlock | AnyContentBlock[];

export type NodeComputeMode = 'reactive' | 'task';

export interface GhostDiffNodeSummary {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  changedFields?: string[];
}

export interface GhostDiffEdgeSummary {
  id: string;
  source: string;
  target: string;
  label?: string;
}

export interface GhostDiffPayload {
  baseRevision: number;
  summary: string;
  addedNodes: GhostDiffNodeSummary[];
  updatedNodes: GhostDiffNodeSummary[];
  removedNodeIds: string[];
  addedEdges: GhostDiffEdgeSummary[];
  removedEdgeIds: string[];
  totalChanges: number;
  pendingOps?: unknown[];
}

export interface BlueprintNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  body: string;
  category?: string;
  color: string;
  /** 控件脚本：可动态产出 vars.contents（含文本/按钮/输入框/行排布），支持 on/onSubmit/emit/broadcast/widgets/canvas */
  script?: string;
  /** UI 锁：锁定后不可拖拽/缩放/删除，但内部按钮与输入框仍可正常交互 */
  locked?: boolean;
  /** 数据锁（Pin Data）：与 UI 锁独立，开启后冻结本节点数据与输出不被上游/轮询/自动重跑覆写，支持在脚本中通过 vars.dataLocked 开关 */
  dataLocked?: boolean;
  /** 临时悬空连线插头节点标记（不参与业务计算，插回真实端口后自动清理） */
  danglingPlug?: boolean;
  defaultVars: Record<string, unknown>;
  /** Card-Native 状态机顶层 CRDT 字段（与 defaultVars 正交，避免 LWW 覆盖） */
  workflow?: Record<string, unknown>;
  /** v158 统一反应式计算图模式：reactive 即时重算 / task 显式任务（上游变更仅标脏不自动重跑） */
  computeMode?: NodeComputeMode;
  /** v158 任务模式节点在上游变动后的已过期标记 */
  stale?: boolean;
  /** v158 端口输出快照（冻结锁统一模型：钉住输出端口值，上游变更不穿透） */
  pinnedOutputs?: Record<string, unknown>;
  /** v158 显式父容器分区 ID（优先于几何坐标判定 ACL 归属，防止拖走分区绕过权限） */
  parentZoneId?: string;
  /** 所属卡组 ID（同 groupId 的多张卡片共同拖动，保持各自独立连线与组件） */
  groupId?: string;
  buttons?: WidgetButtonSpec[];
  inputPorts?: NodePortSpec[];
  outputPorts?: NodePortSpec[];
  /** 默认 true：控件每个输入/输出端口最多只能连接 1 条边；显式设为 false 才允许单端口多连 */
  singleEdgePerPort?: boolean;
  rev: number;
  cid: string;
}

export type AnnotationKind = 'text' | 'image';

export interface ZoneAccessFlags {
  read?: boolean;
  write?: boolean;
  run?: boolean;
}

export interface ZoneAclPolicy {
  default?: ZoneAccessFlags;
  users?: Record<string, ZoneAccessFlags>;
}

export interface CanvasAnnotation {
  id: string;
  kind: AnnotationKind;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fontSize: number;
  color: string;
  bgColor?: string;
  bgOpacity?: number;
  shape?: 'rect' | 'circle';
  imageUrl?: string;
  weight?: 'normal' | 'bold';
  nonInteractive: boolean;
  acl?: ZoneAclPolicy;
  /** v161 单层子画布折叠态（最多 1 层：折叠后隐藏直属 parentZoneId 子卡片，跨层连线挂接到容器） */
  collapsed?: boolean;
  rev: number;
  cid: string;
}

export type OfflineConflictReason = 'deleted_on_server' | 'permission_revoked' | 'concurrent_edit';

export interface OfflineConflictItem {
  nodeId: string;
  title: string;
  reason: OfflineConflictReason;
  localRev: number;
  remoteRev?: number;
  detail: string;
}

export interface OfflineReconcilePlan {
  roomName: string;
  detectedAt: number;
  conflicts: OfflineConflictItem[];
  suggestedCloneRoom: string;
  remoteBlueprint: BaseBlueprint;
  localDraftBlueprint: BaseBlueprint;
}

export interface EdgeControlPoint {
  x: number;
  y: number;
}

export type EdgeStrokeStyle = 'solid' | 'dashed' | 'dotted';
export type EdgePathType = 'smooth' | 'straight' | 'step';

export interface BlueprintEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  /** 语义数据驱动短变量传输通道（如上游 set 出口1=1 时自动写入 edge.name="1" 并传给下游 入口1） */
  name?: string;
  label?: string;
  /** 悬空标记：拖拽插头拔出到空白处时置 true，悬空边不参与任何下游计算 */
  dangling?: boolean;
  danglingEnd?: 'source' | 'target';
  color?: string;
  dashed?: boolean;
  /** 线型：实线 / 虚线 / 点线 */
  strokeStyle?: EdgeStrokeStyle;
  /** 线宽（px，默认 2.2） */
  strokeWidth?: number;
  /** 路径形状：平滑曲线 / 直线 / 折线 */
  pathType?: EdgePathType;
  /** 是否开启流动动画 */
  animated?: boolean;
  /** 是否为单线双向连线（双头箭头 <——>，任一端变更自动通知对端） */
  bidirectional?: boolean;
  /** 可选自定义路径控制点（按顺序平滑穿过，避让节点卡片） */
  controlPoints?: EdgeControlPoint[];
  rev: number;
  cid: string;
}

export interface RoomCordisPluginEntry {
  /** 该房间启用的 Cordis 插件名称（对应插件目录注册名） */
  name: string;
  /** 是否启用（默认 true） */
  enabled?: boolean;
  /** 仅属于当前房间的插件独立配置 */
  config?: Record<string, unknown>;
}

export interface BaseBlueprint {
  version: number;
  chunkSize: number;
  nodes: Record<string, BlueprintNode>;
  annotations: Record<string, CanvasAnnotation>;
  edges: Record<string, BlueprintEdge>;
  /** 可选：该房间专属的 Cordis 插件声明清单（不同房间互不共用） */
  cordisPlugins?: RoomCordisPluginEntry[];
}

export interface LocalNodePatch {
  title?: string;
  body?: string;
  category?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  color?: string;
  script?: string;
  locked?: boolean;
  dataLocked?: boolean;
  defaultVars?: Record<string, unknown>;
  computeMode?: NodeComputeMode;
  stale?: boolean;
  parentZoneId?: string;
  /** 所属卡组 ID（同 groupId 的多张卡片共同拖动，保持各自独立连线与组件） */
  groupId?: string;
  pinnedOutputs?: Record<string, unknown>;
  buttons?: WidgetButtonSpec[];
  inputPorts?: NodePortSpec[];
  outputPorts?: NodePortSpec[];
}

export interface LocalAnnotationOverride {
  text?: string;
  color?: string;
  bgColor?: string;
  bgOpacity?: number;
  shape?: 'rect' | 'circle';
  imageUrl?: string;
}

export interface EdgeChannelState {
  msg?: unknown;
  flag?: boolean;
  seq?: number;
  updatedAt?: number;
  /** 脚本动态覆盖连线标签、名称、虚实线、颜色与线宽 */
  tag?: string;
  name?: string;
  dashed?: boolean;
  color?: string;
  width?: number;
}

export interface LocalOverlayState {
  runtimeVars: Record<string, Record<string, unknown>>;
  nodePatches: Record<string, LocalNodePatch>;
  annotationOverrides: Record<string, LocalAnnotationOverride>;
  edgeRuntime?: Record<string, EdgeChannelState>;
  trustedRemoteScripts: Record<string, boolean>;
}

export interface EffectiveBlueprintNode extends BlueprintNode {
  effectiveVars: Record<string, unknown>;
  hasLocalOverride: boolean;
  hasRuntimeVars: boolean;
}

export type TemplateGroup = '核心' | '其他' | '我的模板';

export interface BlueprintTemplate {
  id: string;
  name: string;
  description: string;
  group: TemplateGroup;
  kind: 'node' | 'annotation';
  color: string;
  nodePreset?: Omit<BlueprintNode, 'id' | 'x' | 'y' | 'rev' | 'cid'>;
  annotationPreset?: Omit<CanvasAnnotation, 'id' | 'x' | 'y' | 'rev' | 'cid'>;
}

export interface RoomHistoryEntryItem {
  version: number;
  ts: number;
  action: string;
  actor: string;
  summary: string;
}
