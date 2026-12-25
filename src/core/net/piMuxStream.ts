/**
 * @file piMuxStream.ts
 * @description Singleton multiplexed SSE client for `GET /pi/admin/events/stream`.
 *
 * Solves the browser HTTP/1.1 6-concurrent-connection limit: regardless of how many
 * `PiAgentBlock` cards are active on a Canvas, they share ONE multiplexed SSE connection
 * per `(origin, baseUrl, adminKey)` tuple, with automatic `?afterSeq=` reconnect and per-(room, nodeId) routing.
 */

export interface PiMuxEnvelope {
  room: string;
  nodeId: string;
  seq: number;
  eventName: string;
  payload: Record<string, unknown>;
}

export type PiMuxListener = (envelope: PiMuxEnvelope) => void;

export interface SubscribePiMuxOptions {
  /** 默认仅允许同源（prefix === ''）自动订阅；非同源必须显式传入 true 才允许建立连接。 */
  allowCrossOrigin?: boolean;
  /** 仅当 `/pi/health` 明确返回 `no_auth: true` 时允许空 `adminKey` 建立订阅。 */
  allowNoAuth?: boolean;
}

export interface SseParseState {
  pendingId: number | null;
  dataLines: string[];
}

interface ChannelState {
  key: string;
  baseUrl: string;
  adminKey: string;
  /** 最近一次实时收到的 SSE 全局序号；null 表示尚未收到实时事件（首次连接跳过历史重放）。 */
  lastSeq: number | null;
  abortController: AbortController | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  connecting: boolean;
  retryCount: number;
  authFailed: boolean;
  /** Map of `${room}::${nodeId}` -> Set<PiMuxListener> */
  subscribers: Map<string, Set<PiMuxListener>>;
}

const channels = new Map<string, ChannelState>();
/** 退订导致 channel 被删除后仍保留游标，避免同一页面内重订把 afterSeq 归零重放历史事件。 */
const lastSeqByChannelKey = new Map<string, number>();
/** 服务端 /pi/admin/events/stream 首次连接用于跳过历史重放的哨兵游标（大于任何实际全局 seq）。 */
export const PI_MUX_SKIP_HISTORY_SEQ = 2_147_483_647;
const BASE_RECONNECT_MS = 2000;
const MAX_RECONNECT_MS = 30_000;

function makeTargetKey(room: string, nodeId: string): string {
  return `${room}::${nodeId}`;
}

function normalizeOriginForChannel(baseUrl: string): string {
  const prefix = baseUrl.trim().replace(/\/+$/, '');
  if (typeof window === 'undefined' || !window.location?.origin) {
    return prefix || 'same-origin';
  }
  try {
    return new URL(prefix || '/', window.location.origin).origin;
  } catch {
    return 'invalid-origin';
  }
}

function makeChannelKey(baseUrl: string, adminKey: string): string {
  const prefix = baseUrl.trim().replace(/\/+$/, '');
  const origin = normalizeOriginForChannel(prefix);
  return `${origin}::${prefix}::${adminKey}`;
}

/**
 * Pure SSE chunk parser helper (LF/CRLF-delimited SSE records) exported for unit testing.
 * Maintains `pendingId` and `dataLines` across chunk boundaries and dispatches complete events on blank lines.
 */
export function parseSseBuffer(
  buffer: string,
  currentEvent: string,
  onEvent: (eventName: string, data: string, id: number | null) => void,
  state?: SseParseState
): { remaining: string; currentEvent: string; pendingId: number | null; dataLines: string[] } {
  let buf = buffer;
  let evName = currentEvent;
  let pendingId: number | null = state ? state.pendingId : null;
  let dataLines: string[] = state ? [...state.dataLines] : [];
  let idx: number;

  while ((idx = buf.indexOf('\n')) !== -1) {
    const rawLine = buf.slice(0, idx).replace(/\r$/, '');
    buf = buf.slice(idx + 1);
    if (!rawLine) {
      if (dataLines.length > 0) {
        onEvent(evName, dataLines.join('\n'), pendingId);
      }
      evName = 'message';
      pendingId = null;
      dataLines = [];
      continue;
    }
    if (rawLine.startsWith(':')) continue;
    if (rawLine.startsWith('id:')) {
      const n = Number(rawLine.slice(3).trim());
      if (Number.isFinite(n) && n >= 0) pendingId = Math.floor(n);
    } else if (rawLine.startsWith('event:')) {
      evName = rawLine.slice(6).trim() || 'message';
    } else if (rawLine.startsWith('data:')) {
      const value = rawLine.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }

  return { remaining: buf, currentEvent: evName, pendingId, dataLines };
}

function countTotalSubscribers(ch: ChannelState): number {
  let total = 0;
  for (const set of ch.subscribers.values()) total += set.size;
  return total;
}

function clearReconnectTimer(ch: ChannelState): void {
  if (ch.reconnectTimer) {
    clearTimeout(ch.reconnectTimer);
    ch.reconnectTimer = null;
  }
}

function scheduleReconnect(ch: ChannelState): void {
  if (ch.reconnectTimer || ch.authFailed || countTotalSubscribers(ch) === 0) return;
  const delayMs = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * Math.pow(2, ch.retryCount));
  ch.retryCount += 1;
  ch.reconnectTimer = setTimeout(() => {
    ch.reconnectTimer = null;
    if (!ch.authFailed && countTotalSubscribers(ch) > 0) {
      void startChannelLoop(ch);
    }
  }, delayMs);
}

async function startChannelLoop(ch: ChannelState): Promise<void> {
  if (ch.connecting || ch.authFailed || countTotalSubscribers(ch) === 0) return;
  clearReconnectTimer(ch);
  ch.connecting = true;
  const ac = new AbortController();
  ch.abortController = ac;

  try {
    const prefix = ch.baseUrl.trim().replace(/\/+$/, '');
    const afterSeq = ch.lastSeq === null ? PI_MUX_SKIP_HISTORY_SEQ : ch.lastSeq;
    const url = `${prefix}/pi/admin/events/stream?afterSeq=${afterSeq}`;
    const headers: Record<string, string> = {
      'Last-Event-ID': String(afterSeq),
    };
    if (ch.adminKey) {
      headers['X-Pi-Admin-Key'] = ch.adminKey;
    }
    const resp = await fetch(url, {
      method: 'GET',
      headers,
      signal: ac.signal,
    });
    if (resp.status === 401 || resp.status === 403) {
      // 认证或权限失败立即停止重连，避免无限重试
      ch.authFailed = true;
      return;
    }
    if (!resp.ok || !resp.body) {
      return;
    }

    ch.retryCount = 0;
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let currentEvent = 'message';
    let parseState: SseParseState = { pendingId: null, dataLines: [] };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseBuffer(
        buffer,
        currentEvent,
        (eventName, dataStr, id) => {
          if (id !== null && (ch.lastSeq === null || id > ch.lastSeq)) {
            ch.lastSeq = id;
            lastSeqByChannelKey.set(ch.key, id);
          }
          if (eventName !== 'mux_event') return;
          try {
            const env = JSON.parse(dataStr) as PiMuxEnvelope;
            if (!env || typeof env.room !== 'string' || typeof env.nodeId !== 'string') return;
            const targetListeners = ch.subscribers.get(makeTargetKey(env.room, env.nodeId));
            if (!targetListeners) return;
            for (const fn of Array.from(targetListeners)) {
              try {
                fn(env);
              } catch {
                // isolate individual card listener errors
              }
            }
          } catch {
            // ignore malformed payload
          }
        },
        parseState
      );
      buffer = parsed.remaining;
      currentEvent = parsed.currentEvent;
      parseState = { pendingId: parsed.pendingId, dataLines: parsed.dataLines };
    }
  } catch {
    // aborted or transient network disconnect
  } finally {
    if (ch.abortController === ac) {
      ch.abortController = null;
    }
    ch.connecting = false;
    if (countTotalSubscribers(ch) > 0 && !ac.signal.aborted && !ch.authFailed) {
      scheduleReconnect(ch);
    }
  }
}

/**
 * Subscribes a `PiAgentBlock` card to the shared multiplexed SSE stream.
 * Defaults to same-origin (`prefix === ''`) only unless `options.allowCrossOrigin` is explicitly true.
 * Returns an unsubscribe function that tears down the shared connection once the last card unsubscribes.
 */
export function subscribePiMux(
  baseUrl: string,
  adminKey: string,
  room: string,
  nodeId: string,
  listener: PiMuxListener,
  options?: SubscribePiMuxOptions
): () => void {
  const trimmedKey = adminKey.trim();
  if (!trimmedKey && !options?.allowNoAuth) return () => {};
  const prefix = baseUrl.trim().replace(/\/+$/, '');
  if (prefix !== '' && !options?.allowCrossOrigin) {
    return () => {};
  }

  const chKey = makeChannelKey(prefix, trimmedKey);
  let ch = channels.get(chKey);
  if (!ch) {
    ch = {
      key: chKey,
      baseUrl: prefix,
      adminKey: trimmedKey,
      lastSeq: lastSeqByChannelKey.get(chKey) ?? null,
      abortController: null,
      reconnectTimer: null,
      connecting: false,
      retryCount: 0,
      authFailed: false,
      subscribers: new Map(),
    };
    channels.set(chKey, ch);
  }

  const tKey = makeTargetKey(room, nodeId);
  let set = ch.subscribers.get(tKey);
  if (!set) {
    set = new Set();
    ch.subscribers.set(tKey, set);
  }
  set.add(listener);

  // 新订阅前清理挂起的重连定时器并重置重试状态
  clearReconnectTimer(ch);
  ch.authFailed = false;
  ch.retryCount = 0;

  if (!ch.connecting && !ch.abortController) {
    void startChannelLoop(ch);
  }

  return () => {
    const existing = channels.get(chKey);
    if (!existing) return;
    const targetSet = existing.subscribers.get(tKey);
    if (targetSet) {
      targetSet.delete(listener);
      if (targetSet.size === 0) existing.subscribers.delete(tKey);
    }
    if (countTotalSubscribers(existing) === 0) {
      clearReconnectTimer(existing);
      existing.abortController?.abort();
      existing.abortController = null;
      channels.delete(chKey);
    }
  };
}
