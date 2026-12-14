import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';

const SAFE_REQ_ID_RE = /^[A-Za-z0-9._-]{4,64}$/;

export function resolveAtlasRequestId(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (SAFE_REQ_ID_RE.test(s)) return s;
  return crypto.randomBytes(8).toString('hex');
}

export function attachAtlasRequestIdMiddleware(noAuth: boolean) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const requestId = resolveAtlasRequestId(req.header('x-atlas-request-id'));
    (req as Request & { atlasRequestId?: string }).atlasRequestId = requestId;
    res.setHeader('X-Atlas-Request-Id', requestId);

    res.on('finish', () => {
      if (res.statusCode === 401 || res.statusCode === 403 || res.statusCode === 429) {
        const entry = {
          ts: new Date().toISOString(),
          service: 'atlas-hybrid-canvas',
          event: 'gate_deny',
          requestId,
          method: req.method,
          path: req.path || req.url,
          status: res.statusCode,
          noAuth,
        };
        console.warn(`[gate-audit] ${JSON.stringify(entry)}`);
      }
    });
    next();
  };
}
