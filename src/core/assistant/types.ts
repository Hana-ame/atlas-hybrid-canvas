import type { CardState } from '../types';

export type AssistantTarget = 'git' | 'fn' | 'pi' | 's3' | 'card';

export interface AssistantRequestInput {
  cardId: string;
  target: AssistantTarget;
  action: string;
  payload?: Record<string, unknown>;
}

export interface AssistantRequest extends AssistantRequestInput {
  id: string;
  timestamp: string;
  varsSnapshot: Record<string, unknown>;
}

export interface AssistantFeedback {
  requestId: string;
  cardId: string;
  target: AssistantTarget;
  action: string;
  ok: boolean;
  statePatch?: Partial<CardState>;
  varsPatch?: Record<string, unknown>;
  message?: string;
  error?: string;
  durationMs: number;
}

export interface AssistantLogEntry {
  request: AssistantRequest;
  feedback?: AssistantFeedback;
  status: 'pending' | 'ok' | 'error';
}

export type AssistantTransport = (
  request: AssistantRequest
) => Promise<Omit<AssistantFeedback, 'requestId' | 'cardId' | 'target' | 'action' | 'durationMs'>>;
