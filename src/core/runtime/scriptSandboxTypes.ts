import type { LocalAnnotationOverride } from '../types';

export interface PeerWidgetSnapshot {
  id: string;
  title: string;
  label: string;
  body: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  vars: Record<string, unknown>;
}

export interface EdgeSnapshot {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
  label?: string;
  color?: string;
  dashed?: boolean;
  msg?: unknown;
  flag?: boolean;
  seq?: number;
  name?: string;
  width?: number;
}

export interface EdgeChannelOp {
  edgeId: string;
  msg: unknown;
  flag: boolean;
  bumpSeq: boolean;
  tag?: string;
  name?: string;
  dashed?: boolean;
  color?: string;
  width?: number;
}

export interface AnnotationScriptOp {
  id: string;
  patch: LocalAnnotationOverride;
}

export type WidgetScriptOp =
  | {
      op: 'create';
      id: string;
      title: string;
      x: number;
      y: number;
      width: number;
      height: number;
      color: string;
      category?: string;
      body?: string;
      connect?: string | boolean;
      vars?: Record<string, unknown>;
      script?: string;
    }
  | { op: 'connect'; fromId: string; toId: string; label?: string }
  | { op: 'remove'; id: string };

export interface EmitScriptOp {
  targetId: string | '*';
  event: string;
  payload: unknown;
}

export interface ConnectValidationPayload {
  source: string;
  target: string;
  fromPort: string;
  toPort: string;
  fromNode: PeerWidgetSnapshot | null;
  toNode: PeerWidgetSnapshot | null;
  wouldCycle: boolean;
  cyclePath: string[];
}

export type ScriptTriggerEvent =
  | { kind: 'render' }
  | { kind: 'click'; buttonId: string }
  | { kind: 'submit'; inputId: string; value: string }
  | { kind: 'message'; event: string; payload: unknown; fromId: string; fromTitle: string }
  | { kind: 'varsChanged'; prevVars: Record<string, unknown>; changedKeys: string[] }
  | { kind: 'validateConnect'; conn: ConnectValidationPayload };

export interface SandboxExecutionResult {
  ok: boolean;
  updatedVars: Record<string, unknown>;
  annotationOps: AnnotationScriptOp[];
  widgetOps: WidgetScriptOp[];
  emitOps: EmitScriptOp[];
  edgeOps: EdgeChannelOp[];
  logs: string[];
  connectValidation?: { ok: boolean; reason?: string };
  error?: string;
}
