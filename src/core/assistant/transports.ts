import type { AssistantRequest, AssistantTarget, AssistantTransport } from './types';

export interface TransportConfig {
  /** 统一走后端 assistant 反代入口，默认 /api/assistant/forward */
  assistantProxyUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * 默认转发适配器：
 * - git / fn / pi / s3 全部经由 /api/assistant/forward 反代至对应无状态外部服务
 * - card 走本地轻状态更新
 */
export function createDefaultTransports(
  config: TransportConfig = {}
): Record<AssistantTarget, AssistantTransport> {
  const doFetch = config.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  const proxyUrl = config.assistantProxyUrl ?? '/api/assistant/forward';

  const forwardViaAssistantProxy = async (req: AssistantRequest) => {
    if (!doFetch) {
      return { ok: false, error: '当前环境不支持 fetch' };
    }
    const res = await doFetch(proxyUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target: req.target,
        action: req.action.startsWith('/') ? req.action : `/${req.action}`,
        method: req.payload?.method === 'GET' ? 'GET' : 'POST',
        cardId: req.cardId,
        vars: req.varsSnapshot,
        payload: req.payload ?? {},
      }),
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      data = { raw: text };
    }
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        error: typeof data.error === 'string' ? data.error : `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      varsPatch: (data.vars as Record<string, unknown>) ?? data,
      statePatch: data.state as AssistantRequest['payload'] | undefined,
      message: typeof data.message === 'string' ? data.message : '已执行',
    };
  };

  return {
    fn: forwardViaAssistantProxy,
    pi: forwardViaAssistantProxy,
    git: forwardViaAssistantProxy,
    s3: forwardViaAssistantProxy,
    card: async (req) => {
      const varsPatch = (req.payload?.varsPatch as Record<string, unknown>) ?? {};
      const statePatch = req.payload?.statePatch as Record<string, unknown> | undefined;
      return {
        ok: true,
        varsPatch,
        statePatch,
        message: typeof req.payload?.message === 'string' ? req.payload.message : '状态已更新',
      };
    },
  };
}
