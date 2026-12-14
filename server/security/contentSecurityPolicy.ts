/**
 * server/contentSecurityPolicy.ts
 *
 * Content-Security-Policy for the canvas SPA.
 *
 * All environment variables use the `ATLAS_CSP_*` prefix (legacy unprefixed
 * `CSP_*` names are removed with zero fallback):
 *   ATLAS_CSP_MODE=off        → no header at all (not recommended)
 *   ATLAS_CSP_MODE=report     → Content-Security-Policy-Report-Only
 *   ATLAS_CSP_MODE=enforce    → enforcing Content-Security-Policy
 *   ATLAS_CSP_ENFORCE         → defaults to `true` (enforcing); set `false`/`0`
 *                               for Report-Only when ATLAS_CSP_MODE is unset
 *   ATLAS_CSP_CONNECT_SRC     → extra comma-separated connect-src origins
 *   ATLAS_CSP_FRAME_ANCESTORS → comma-separated frame-ancestors origins
 *   ATLAS_CSP_REPORT_URI      → violation report endpoint (report mode)
 *   ATLAS_CSP_UPGRADE_INSECURE → emit upgrade-insecure-requests when truthy
 *   ATLAS_CSP_ALLOW_UNSAFE_EVAL → defaults to `true` for Blob Worker widget sandbox
 */

/** Configuration knobs, all optional. */
export interface CspOptions {
  /** `enforce` → send enforcing header; `report` → Report-Only. */
  mode?: 'enforce' | 'report' | 'off';
  /** Extra connect-src sources (e.g. https://api.example.com). */
  connectSrc?: readonly string[];
  /** Extra img-src sources for direct raw-URL media (e.g. https://s3.example.com). */
  imgSrc?: readonly string[];
  /** Extra media-src sources for direct raw-URL media (e.g. https://s3.example.com). */
  mediaSrc?: readonly string[];
  /** Frame ancestors allowed to embed the canvas. Default `'self'`. */
  frameAncestors?: readonly string[];
  /** Where to POST violation reports (only with report mode). */
  reportUri?: string;
  /** Value for `upgrade-insecure-requests` (skip when served over plain HTTP). */
  allowUpgradeInsecure?: boolean;
  /**
   * Grant `'unsafe-eval'` so the widget sandbox can execute user code with
   * `new AsyncFunction`. Defaults to true in a single-origin deployment.
   */
  allowUnsafeEval?: boolean;
}

const BASE_CONNECT_SRC = ["'self'"];

/**
 * Filter and normalize operator-provided connect sources.
 * Rejects `*` (that would defeat the point) and absurdly long entries.
 */
export function normalizeConnectSrc(raw: readonly string[] | undefined): string[] {
  if (!raw || raw.length === 0) return [];
  const out: string[] = [];
  for (const entry of raw) {
    const value = String(entry || '').trim();
    if (!value) continue;
    if (value === '*' || value.startsWith('*:')) continue;
    if (/[;\r\n]/.test(value)) continue;
    if (value.length > 2048) continue;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * Build the CSP directive map.
 */
export function buildCspDirectives(options: CspOptions = {}): Record<string, string> {
  const extraConnect = normalizeConnectSrc(options.connectSrc);
  const extraImg = normalizeConnectSrc(options.imgSrc);
  const extraMedia = normalizeConnectSrc(options.mediaSrc);
  const allowUnsafeEval = options.allowUnsafeEval !== false;
  const sanitizedAncestors = (options.frameAncestors || [])
    .map((s) => String(s || '').trim())
    .filter((s) => Boolean(s) && !/[;\r\n]/.test(s));
  const frameAncestors = sanitizedAncestors.length > 0 ? sanitizedAncestors : ["'self'"];

  const directives: Record<string, string> = {
    'default-src': "'self' blob:",
    'script-src': allowUnsafeEval ? "'self' blob: 'unsafe-eval'" : "'self' blob:",
    'style-src': "'self' 'unsafe-inline'",
    'img-src': ["'self'", 'data:', 'blob:', ...extraImg].join(' '),
    'media-src': ["'self'", 'data:', 'blob:', ...extraMedia].join(' '),
    'font-src': "'self' data:",
    'worker-src': "'self' blob:",
    'connect-src': [...BASE_CONNECT_SRC, ...extraConnect].join(' '),
    'frame-src': "'self'",
    'object-src': "'none'",
    'base-uri': "'self'",
    'form-action': "'self'",
    'frame-ancestors': frameAncestors.join(' '),
  };

  if (options.allowUpgradeInsecure) {
    directives['upgrade-insecure-requests'] = '';
  }
  if (options.mode === 'report' && options.reportUri) {
    directives['report-uri'] = options.reportUri;
  }
  return directives;
}

/**
 * Serialize directives into a header value.
 */
export function serializeCsp(directives: Record<string, string>): string {
  return Object.entries(directives)
    .map(([name, value]) => (value ? `${name} ${value}` : name))
    .join('; ');
}

/**
 * Resolve CSP options from `ATLAS_CSP_*` environment variables.
 * `ATLAS_CSP_ENFORCE` defaults to `true` (enforcing `Content-Security-Policy`).
 */
export function resolveCspConfig(env: NodeJS.ProcessEnv = process.env): {
  headerName: string | null;
  headerValue: string;
} {
  const rawMode = String(env.ATLAS_CSP_MODE || '').trim().toLowerCase();
  const rawEnforce = String(env.ATLAS_CSP_ENFORCE ?? '').trim();
  const rawCanvasJsUnrestricted = String(
    env.ATLAS_CANVAS_JS_UNRESTRICTED ?? env.VITE_ATLAS_CANVAS_JS_UNRESTRICTED ?? ''
  ).trim();
  const rawCanvasJsMode = String(
    env.ATLAS_CANVAS_JS_MODE ?? env.VITE_ATLAS_CANVAS_JS_MODE ?? ''
  ).trim().toLowerCase();
  const canvasJsUnrestricted =
    /^(1|true|yes|on)$/i.test(rawCanvasJsUnrestricted) ||
    rawCanvasJsMode === 'unrestricted' ||
    rawCanvasJsMode === 'off' ||
    rawCanvasJsMode === 'none' ||
    rawCanvasJsMode === 'direct';
  // Default true (fail-safe enforce); only an explicit falsy value drops to report-only.
  const enforce = rawEnforce === '' ? true : /^(1|true|yes|on)$/i.test(rawEnforce);

  let mode: 'enforce' | 'report' | 'off';
  if (rawMode === 'off') mode = 'off';
  else if (rawMode === 'enforce') mode = 'enforce';
  else if (rawMode === 'report') mode = 'report';
  else if (canvasJsUnrestricted) mode = 'off';
  else if (rawEnforce !== '') mode = enforce ? 'enforce' : 'report';
  // 默认 fail-safe 开启 enforce（仅在显式 ATLAS_CSP_MODE=off 或开启 unrestricted 时关闭）
  else mode = enforce ? 'enforce' : 'report';

  if (mode === 'off') return { headerName: null, headerValue: '' };

  const connectSrc = String(env.ATLAS_CSP_CONNECT_SRC || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const imgSrc = String(env.ATLAS_CSP_IMG_SRC || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const mediaSrc = String(env.ATLAS_CSP_MEDIA_SRC || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const frameAncestors = String(env.ATLAS_CSP_FRAME_ANCESTORS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const rawReportUri = String(env.ATLAS_CSP_REPORT_URI || '').trim();
  const reportUri = /[;\r\n]/.test(rawReportUri) ? '' : rawReportUri;
  const allowUpgradeInsecure = /^(1|true|yes|on)$/i.test(
    String(env.ATLAS_CSP_UPGRADE_INSECURE || '').trim()
  );
  const rawUnsafeEval = String(env.ATLAS_CSP_ALLOW_UNSAFE_EVAL ?? '').trim();
  const allowUnsafeEval = rawUnsafeEval === ''
    ? true
    : /^(1|true|yes|on)$/i.test(rawUnsafeEval);

  const directives = buildCspDirectives({
    mode,
    connectSrc,
    imgSrc,
    mediaSrc,
    frameAncestors,
    reportUri,
    allowUpgradeInsecure,
    allowUnsafeEval,
  });

  return {
    headerName:
      mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only',
    headerValue: serializeCsp(directives),
  };
}
