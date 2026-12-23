export interface CardPort {
  id: string;
  label: string;
}

export type ButtonVariant = 'primary' | 'secondary' | 'success' | 'danger';

export interface BaseContentBlock {
  type: string;
  id: string;
  [key: string]: unknown;
}

export interface TextBlock extends BaseContentBlock {
  type: 'text';
  text: string;
}

export interface InputBlock extends BaseContentBlock {
  type: 'input';
  bind: string;
  placeholder?: string;
}

export interface SliderBlock extends BaseContentBlock {
  type: 'slider';
  bind: string;
  label?: string;
  min: number;
  max: number;
  step: number;
  unit?: string;
}

export interface ButtonBlock extends BaseContentBlock {
  type: 'button';
  label: string;
  variant: ButtonVariant;
  fnPath?: string;
  code?: string;
}

export interface ImageBlock extends BaseContentBlock {
  type: 'image';
  src: string;
  alt?: string;
}

export interface VideoBlock extends BaseContentBlock {
  type: 'video';
  src: string;
}

export interface PdfBlock extends BaseContentBlock {
  type: 'pdf';
  src: string;
  title?: string;
}

export interface ImageButtonBlock extends BaseContentBlock {
  type: 'image_button';
  src: string;
  label?: string;
  fnPath?: string;
}

export interface Pad2DBlock extends BaseContentBlock {
  type: 'pad_2d';
  bindX: string;
  bindY: string;
  label?: string;
}

export interface GitGatewayBlock extends BaseContentBlock {
  type: 'git_gateway';
  baseUrl?: string;
  selectedRepo: string;
  activeTab: 'prs' | 'todo';
}

export interface PiAgentBlock extends BaseContentBlock {
  type: 'pi_agent';
  baseUrl?: string;
  model: string;
  promptTemplate?: string;
}

export interface ApiPollerBlock extends BaseContentBlock {
  type: 'api_poller';
  url: string;
  method: 'GET' | 'POST';
  intervalSec: number;
}

export type ContentBlock =
  | TextBlock
  | InputBlock
  | SliderBlock
  | ButtonBlock
  | ImageBlock
  | VideoBlock
  | PdfBlock
  | ImageButtonBlock
  | Pad2DBlock
  | GitGatewayBlock
  | PiAgentBlock
  | ApiPollerBlock
  | BaseContentBlock;

/** 单个对象独占一行，数组表示同行并排 */
export type ContentFlowItem = ContentBlock | ContentBlock[];

export interface CardState {
  title: string;
  category?: string;
  color: string;
  x: number;
  y: number;
  width?: number;
  autoRecompute: boolean;
  inputPorts: CardPort[];
  outputPorts: CardPort[];
  contents: ContentFlowItem[];
  script?: string;
}

/** 磁盘与内存统一的唯一卡片记录：只存 state + vars */
export interface CardRecord {
  id: string;
  state: CardState;
  vars: Record<string, unknown>;
  updatedAt: string;
}

export interface EdgeRecord {
  id: string;
  source: string;
  sourcePort?: string;
  target: string;
  targetPort?: string;
}

export interface RoomSnapshot {
  roomId: string;
  title: string;
  cards: Record<string, CardRecord>;
  edges: EdgeRecord[];
  updatedAt: string;
}
