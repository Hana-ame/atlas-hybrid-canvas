import { uid } from '../presets';
import type { CanvasStore } from '../store';
import { createDefaultTransports, type TransportConfig } from './transports';
import type {
  AssistantFeedback,
  AssistantLogEntry,
  AssistantRequest,
  AssistantRequestInput,
  AssistantTarget,
  AssistantTransport,
} from './types';

export type {
  AssistantFeedback,
  AssistantLogEntry,
  AssistantRequest,
  AssistantRequestInput,
  AssistantTarget,
  AssistantTransport,
};

export type AssistantObserver = (logs: AssistantLogEntry[], latestFeedback?: AssistantFeedback) => void;

/**
 * core/assistant：取代旧 Headless Runner 的统一请求转发与反馈抽象层。
 * - 所有卡片请求经此发出（看见所有请求）
 * - 现阶段纯转发给无状态能力（git / fn / pi / s3）
 * - 统一接管结果与错误反馈，并原子写回 CanvasStore 单份 state + vars
 */
export class AssistantBus {
  private readonly store: CanvasStore;
  private readonly transports: Record<AssistantTarget, AssistantTransport>;
  private readonly observers = new Set<AssistantObserver>();
  private logs: AssistantLogEntry[] = [];
  private readonly maxLogs: number;

  constructor(
    store: CanvasStore,
    options?: {
      transports?: Partial<Record<AssistantTarget, AssistantTransport>>;
      transportConfig?: TransportConfig;
      maxLogs?: number;
    }
  ) {
    this.store = store;
    const defaults = createDefaultTransports(options?.transportConfig);
    this.transports = {
      ...defaults,
      ...(options?.transports ?? {}),
    };
    this.maxLogs = options?.maxLogs ?? 50;
  }

  getLogs(): AssistantLogEntry[] {
    return this.logs;
  }

  subscribe(observer: AssistantObserver): () => void {
    this.observers.add(observer);
    return () => this.observers.delete(observer);
  }

  private notify(latestFeedback?: AssistantFeedback): void {
    for (const obs of this.observers) {
      obs(this.logs, latestFeedback);
    }
  }

  async dispatch(input: AssistantRequestInput): Promise<AssistantFeedback> {
    const card = this.store.getCard(input.cardId);
    const request: AssistantRequest = {
      ...input,
      id: uid('req'),
      timestamp: new Date().toISOString(),
      varsSnapshot: structuredClone(card?.vars ?? {}),
    };

    const entry: AssistantLogEntry = { request, status: 'pending' };
    this.logs = [entry, ...this.logs].slice(0, this.maxLogs);
    this.notify();

    const startedAt = Date.now();
    let feedback: AssistantFeedback;

    try {
      const transport = this.transports[request.target];
      if (!transport) {
        throw new Error(`未注册转发通道: ${request.target}`);
      }
      const res = await transport(request);
      feedback = {
        requestId: request.id,
        cardId: request.cardId,
        target: request.target,
        action: request.action,
        ok: res.ok,
        statePatch: res.statePatch,
        varsPatch: res.varsPatch,
        message: res.message,
        error: res.error,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      feedback = {
        requestId: request.id,
        cardId: request.cardId,
        target: request.target,
        action: request.action,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        durationMs: Date.now() - startedAt,
      };
    }

    // 统一回写单份 Canvas state + vars
    if (feedback.ok) {
      if (feedback.statePatch && Object.keys(feedback.statePatch).length > 0) {
        this.store.patchCardState(request.cardId, feedback.statePatch);
      }
      if (feedback.varsPatch && Object.keys(feedback.varsPatch).length > 0) {
        this.store.patchCardVars(request.cardId, feedback.varsPatch);
      }
    }

    this.logs = this.logs.map((item) =>
      item.request.id === request.id
        ? { ...item, feedback, status: feedback.ok ? 'ok' : 'error' }
        : item
    );
    this.notify(feedback);

    // 若成功写入了 vars，且下游卡片开启了自动重算，通过 assistant 转发下游触发
    if (feedback.ok && feedback.varsPatch && Object.keys(feedback.varsPatch).length > 0) {
      const downstreamIds = this.store.getAutoRecomputeDownstreamIds(request.cardId);
      for (const targetCardId of downstreamIds) {
        const downstream = this.store.getCard(targetCardId);
        if (!downstream) continue;
        this.store.patchCardVars(targetCardId, {
          _upstream: { from: request.cardId, vars: feedback.varsPatch },
        });
      }
    }

    return feedback;
  }
}
