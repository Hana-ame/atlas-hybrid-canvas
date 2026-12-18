/**
 * @file piAgentHelpers.ts
 * @description PiAgentBlock 的类型定义、会话存储键与纯文本辅助函数。
 */
import { extractRoomPathFromBrowserLocation } from '../../../core/sync/roomPath';

export const SESSION_LLM_KEY_STORAGE = 'atlas-pi-llm-key';
export const SESSION_LLM_ENV_STORAGE = 'atlas-pi-llm-env';
export const KEY_SYNC_EVENT = 'atlas-pi-key-sync';
export const MAX_OUTPUT_CHARS = 64 * 1024;

export interface PiAgentBlockProps {
  nodeId: string;
  baseUrl?: string;
  publicEnabled?: boolean;
  allowedInputPorts?: string[];
  provider?: string;
  model?: string;
  upstreamInput?: string;
  lastStatus?: string;
  lastOutput?: string;
  lastUpdatedAt?: string;
  onChangeBaseUrl: (next: string) => void;
  onRunResult: (result: {
    status: string;
    output: string;
    updatedAt: string;
    error: string;
  }) => void;
}

export interface PiHealthInfo {
  ok: boolean;
  noAuth?: boolean;
  piInstalled: boolean;
  piVersion: string | null;
  piInstallHint: string;
  elyfnInstallPath: string;
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function resolveNormalizedOrigin(rawBaseUrl: string): string {
  if (typeof window === 'undefined' || !window.location?.origin) return '';
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) return window.location.origin;
  try {
    return new URL(trimmed, window.location.origin).origin;
  } catch {
    return '';
  }
}

export function scopedSessionKey(baseKey: string, origin: string): string {
  if (typeof window !== 'undefined' && window.location?.origin && origin === window.location.origin) {
    return baseKey;
  }
  return `${baseKey}::${origin}`;
}

export function truncateTailOutput(text: string, maxChars = MAX_OUTPUT_CHARS): string {
  return text.length > maxChars ? text.slice(-maxChars) : text;
}

export function encodeRoomForUrl(room: string): string {
  return room
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/');
}

export function getCurrentRoomPath(): string {
  if (typeof window === 'undefined') return 'atlas-main';
  return extractRoomPathFromBrowserLocation(window.location.pathname, '/', window.location.search);
}

export function readSessionValue(key: string, fallback = ''): string {
  if (typeof window === 'undefined') return fallback;
  try {
    return window.sessionStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeSessionValue(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (value) {
      window.sessionStorage.setItem(key, value);
    } else {
      window.sessionStorage.removeItem(key);
    }
    window.dispatchEvent(new CustomEvent(KEY_SYNC_EVENT));
  } catch {
    // ignore storage errors
  }
}

export function extractTextDelta(ev: Record<string, unknown>): string {
  const nested = ev.assistantMessageEvent as Record<string, unknown> | undefined;
  if (ev.type === 'message_update' && nested?.type === 'text_delta' && typeof nested.delta === 'string') {
    return nested.delta;
  }
  if (ev.type === 'text_delta' && typeof ev.delta === 'string') {
    return ev.delta;
  }
  return '';
}

export function buildAbstractPreview(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const tail = lines.slice(-4).join('\n');
  return tail.length > 260 ? `…${tail.slice(-260)}` : tail;
}

