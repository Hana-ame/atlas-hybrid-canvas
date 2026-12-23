import { Router } from 'express';

export interface AssistantProxyUpstreams {
  git?: string;
  fn?: string;
  pi?: string;
  s3?: string;
}

export interface AssistantProxyOptions {
  upstreams?: AssistantProxyUpstreams;
  fetchImpl?: typeof fetch;
}

const ALLOWED_TARGETS = new Set(['git', 'fn', 'pi', 's3']);

function sanitizeActionPath(action: string): string | null {
  const trimmed = String(action || '').trim();
  if (!trimmed.startsWith('/') || trimmed.includes('..') || /^https?:\/\//i.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * 统一反代路由：所有外部无状态服务（git / fn / pi / s3）的反代全部归口到 assistant。
 * 浏览器侧 core/assistant 只需统一发 POST /api/assistant/forward，彻底消除跨域与散落代理。
 */
export function createAssistantProxyRoutes(options: AssistantProxyOptions = {}): Router {
  const router = Router();
  const doFetch = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);

  const resolveUpstream = (target: string): string | undefined => {
    const u = options.upstreams;
    if (target === 'git') return u?.git ?? process.env.GIT_GATEWAY_URL;
    if (target === 'fn' || target === 'pi') {
      return (target === 'fn' ? u?.fn : u?.pi) ?? process.env.PI_RUNNER_URL;
    }
    if (target === 's3') return u?.s3 ?? process.env.S3_PROXY_URL;
    return undefined;
  };

  router.post('/api/assistant/forward', async (req, res) => {
    const body = req.body as {
      target?: string;
      action?: string;
      method?: string;
      cardId?: string;
      vars?: Record<string, unknown>;
      payload?: Record<string, unknown>;
    };

    const target = String(body?.target || '').trim();
    if (!ALLOWED_TARGETS.has(target)) {
      res.status(400).json({ ok: false, error: `unsupported_target:${target}` });
      return;
    }

    const actionPath = sanitizeActionPath(body?.action || '');
    if (!actionPath) {
      res.status(400).json({ ok: false, error: 'invalid_action_path' });
      return;
    }

    const base = resolveUpstream(target);
    if (!base) {
      res.status(503).json({ ok: false, error: `upstream_not_configured:${target}` });
      return;
    }

    if (!doFetch) {
      res.status(500).json({ ok: false, error: 'fetch_unavailable' });
      return;
    }

    const upstreamUrl = `${base.replace(/\/+$/, '')}${actionPath}`;
    const method = body?.method === 'GET' ? 'GET' : 'POST';

    try {
      const upstreamRes = await doFetch(upstreamUrl, {
        method,
        headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
        body:
          method === 'POST'
            ? JSON.stringify({
                cardId: body.cardId,
                vars: body.vars ?? {},
                payload: body.payload ?? {},
              })
            : undefined,
      });

      const raw = await upstreamRes.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        parsed = { raw };
      }

      if (!upstreamRes.ok) {
        res.status(upstreamRes.status).json({
          ok: false,
          error: typeof parsed.error === 'string' ? parsed.error : `UPSTREAM_${upstreamRes.status}`,
          data: parsed,
        });
        return;
      }

      res.json({
        ok: true,
        vars: (parsed.vars as Record<string, unknown>) ?? parsed,
        state: parsed.state,
        message: typeof parsed.message === 'string' ? parsed.message : `已通过 assistant 转发 ${target}`,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  return router;
}
