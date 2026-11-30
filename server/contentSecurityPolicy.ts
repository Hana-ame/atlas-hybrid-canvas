/**
 * server/contentSecurityPolicy.ts
 *
 * Content-Security-Policy for the canvas SPA.
 *
 * WHY THIS EXISTS
 * ---------------
 * Widget scripts are executed in a Web Worker sandbox
 * (`src/core/scriptSandbox.ts` → `runInIsolatedWorker`). That sandbox:
 *   - rejects a token blocklist (`eval`, `Function`, `fetch`, `importScripts`, …)
 *   - shadows dangerous globals inside the worker (`fetch`, `WebSocket`,
 *     `XMLHttpRequest`, `WebAssembly`, `importScripts`, …)
 *
 * That is a *lexical / in-JS* defence only. Token blocklists can be bypassed
 * by obfuscation (string concatenation, `Reflect`, prototype walking, …), and
 * anything that runs in the page before the worker exists is not covered at
 * all. CSP adds the missing browser-enforced layer: even fully successful
 * script execution cannot reach the network, load remote code, or embed the
 * canvas from an untrusted parent.
 *
 * DESIGN CONSTRAINTS (must not break the app)
 * -------------------------------------------
 * 1. Workers are created from a Blob URL (`URL.createObjectURL`) → `worker-src`
 *    must allow `blob:`; `script-src` too, because some browsers check worker
 *    scripts against script-src.
 * 2. The app hard-codes styles (Tailwind + inline `style=` attributes on
 *    React Flow nodes) → `style-src` needs `'unsafe-inline'`. This is a
 *    display-only relaxation and does not enable code execution.
 * 3. `index.html` no longer contains inline scripts (the theme bootstrap was
 *    extracted to `public/theme-init.js`), so `script-src` does NOT need
 *    `'unsafe-inline'` for the app shell.
 * 4. The canvas calls its own API and the room WebSocket on the same origin.
 * 5. Optional outbound HTTP for user-configured proxy / PDF / poll widgets is
 *    only allowed for hosts the deployment explicitly whitelists via
 *    `CSP_CONNECT_SRC` (comma-separated), mirroring PROXY_ALLOWED_HOSTS.
 * 6. `img-src`/`media-src` must allow `data:` and `blob:` because PDF pages and
 *    pasted media are rendered from object URLs.
 * 7. Deployments can be hosted under a sub-path (GitHub Pages
 *    `VITE_BASE_PATH=/repo/`), and can live behind a reverse proxy that
 *    appends a CSP of its own. Use REPORT-ONLY mode to observe first.
 *
 * IMPORTANT TRADE-OFF: `'unsafe-eval'` IS required (see next section).
 *
 * The widget sandbox executes user-authored code via
 * `new AsyncFunction(...)` inside a Blob-URL worker. CSP treats a Blob worker
 * as inheriting its creator's `script-src`, so there is NO way to keep
 * `'unsafe-eval'` out of the page while allowing it inside the worker (verified
 * experimentally: enforce-mode CSP fails the sandbox with
 * `EvalError: ... violates 'unsafe-eval' is not an allowed source`). Splitting
 * the policy would require serving the sandbox from a different origin, which
 * this single-origin deployment does not do.
 *
 * So `'unsafe-eval'` is granted deliberately, and the compensating controls
 * are everything ELSE in this policy plus the worker sandbox itself:
 *   - `connect-src` limited to 'self'/ws + explicit operator allowlist
 *     → attacker-controlled code cannot exfiltrate data or fetch remote code
 *   - `worker-src 'self' blob:` + `script-src` without remote hosts
 *     → cannot import a remote script into the sandbox
 *   - `frame-src 'none'`, `object-src 'none'`, `base-uri 'self'`
 *     → no plugin/iframe/base-URI pivots
 *   - `form-action 'self'` → no form-based exfiltration
 *   - the worker sandbox shadows `fetch`/`WebSocket`/`XMLHttpRequest`/
 *     `importScripts`/`WebAssembly`/`indexedDB`/…
 *   - `'unsafe-eval'` is only meaningful once code already runs; it does not
 *     widen WHERE that code can go, which is what the directives above pin down.
 *
 * Deployments that do not execute untrusted widget scripts (read-only viewers)
 * can drop it by setting `CSP_ALLOW_UNSAFE_EVAL=false`; the widget editor will
 * then stop working — that is the intended, explicit trade.
 *
 * MODES
 * -----
 *   CSP_MODE=off        → no header at all (not recommended)
 *   CSP_MODE=report     → Content-Security-Policy-Report-Only (default when
 *                         CSP_ENFORCE is not explicitly set to a truthy value)
 *   CSP_MODE=enforce    → enforcing header (set CSP_ENFORCE=true)
 *
 * The default is report-only so a stricter policy can never take a working
 * deployment offline on upgrade; flip CSP_ENFORCE=true once the reports are
 * clean. Report delivery needs CSP_REPORT_URI when report-only is used.
 */

/** Configuration knobs, all optional. */
export interface CspOptions {
  /** `enforce` → send enforcing header; `report` → Report-Only. */
  mode?: 'enforce' | 'report' | 'off';
  /** Extra connect-src sources (e.g. https://api.example.com). */
  connectSrc?: readonly string[];
  /** Frame ancestors allowed to embed the canvas. Default `'self'`. */
  frameAncestors?: readonly string[];
  /** Where to POST violation reports (only with report mode). */
  reportUri?: string;
  /** Value for `upgrade-insecure-requests` (skip when served over plain HTTP). */
  allowUpgradeInsecure?: boolean;
  /**
   * Grant `'unsafe-eval'` so the widget sandbox can execute user code with
   * `new AsyncFunction`. Defaults to true — see the file header for why this
   * cannot be avoided in a single-origin deployment.
   */
  allowUnsafeEval?: boolean;
}

/**
 * Sources that are always permitted for outbound requests.
 * `'self'` covers the same-origin canvas API and `/ws` room WebSocket (per CSP Level 3).
 * Wildcard `ws:`/`wss:` are intentionally excluded to prevent exfiltration to arbitrary WebSocket hosts;
 * cross-origin HTTP/WebSocket endpoints can be explicitly added via `CSP_CONNECT_SRC`.
 */
const BASE_CONNECT_SRC = ["'self'"];

/**
 * Filter and normalize operator-provided connect sources.
 * Rejects `*` (that would defeat the point) and absurdly long entries.
 * @param raw Raw list from env/options.
 * @returns Cleaned list of origins/schemes.
 */
export function normalizeConnectSrc(raw: readonly string[] | undefined): string[] {
  if (!raw || raw.length === 0) return [];
  const out: string[] = [];
  for (const entry of raw) {
    const value = String(entry || '').trim();
    if (!value) continue;
    // `*` / `*:*` would allow every origin — refuse rather than silently widen.
    if (value === '*' || value.startsWith('*:')) continue;
    if (value.length > 2048) continue;
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

/**
 * Build the CSP directive map.
 * @param options Effective options.
 * @returns Directive name → serialized value.
 */
export function buildCspDirectives(options: CspOptions = {}): Record<string, string> {
  const extraConnect = normalizeConnectSrc(options.connectSrc);
  // Default ON: the widget editor is a core feature and needs new AsyncFunction.
  const allowUnsafeEval = options.allowUnsafeEval !== false;
  const frameAncestors =
    options.frameAncestors && options.frameAncestors.length > 0
      ? options.frameAncestors
      : ["'self'"];

  const directives: Record<string, string> = {
    // Fallback for anything not listed below. `blob:` is required for workers.
    'default-src': "'self' blob:",
    // No inline scripts: the theme bootstrap was extracted to a file.
    // `blob:` is required because workers are instantiated from Blob URLs.
    // `'unsafe-eval'` is required by the widget sandbox (see file header);
    // it can be dropped for read-only deployments via CSP_ALLOW_UNSAFE_EVAL.
    'script-src': allowUnsafeEval ? "'self' blob: 'unsafe-eval'" : "'self' blob:",
    // Tailwind + React Flow set style attributes inline.
    'style-src': "'self' 'unsafe-inline'",
    // PDF pages and pasted media render from data:/blob: URLs.
    'img-src': "'self' data: blob:",
    'media-src': "'self' data: blob:",
    'font-src': "'self' data:",
    // Workers come from Blob URLs; no remote worker scripts.
    'worker-src': "'self' blob:",
    // Same-origin API + room WebSocket, plus operator-whitelisted hosts.
    'connect-src': [...BASE_CONNECT_SRC, ...extraConnect].join(' '),
    // The canvas is a single-page app; it never needs to be embedded as a
    // plugin/object, and must not load remote frames.
    'frame-src': "'none'",
    'object-src': "'none'",
    'base-uri': "'self'",
    // Forms are handled in JS; block form-based exfiltration.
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
 * @param directives Directive map.
 * @returns `directive value; directive value` string.
 */
export function serializeCsp(directives: Record<string, string>): string {
  return Object.entries(directives)
    .map(([name, value]) => (value ? `${name} ${value}` : name))
    .join('; ');
}

/**
 * Resolve CSP options from the environment.
 * @param env Process environment (injectable for tests).
 * @returns Effective options plus the header name to set (or null).
 */
export function resolveCspConfig(env: NodeJS.ProcessEnv = process.env): {
  headerName: string | null;
  headerValue: string;
} {
  const rawMode = String(env.CSP_MODE || '').trim().toLowerCase();
  const enforce = /^(1|true|yes|on)$/i.test(String(env.CSP_ENFORCE || '').trim());

  let mode: 'enforce' | 'report' | 'off';
  if (rawMode === 'off') mode = 'off';
  else if (rawMode === 'enforce') mode = 'enforce';
  else if (rawMode === 'report') mode = 'report';
  // Unset: enforce only when explicitly asked, otherwise report-only so an
  // upgrade cannot break a running deployment.
  else mode = enforce ? 'enforce' : 'report';

  if (mode === 'off') return { headerName: null, headerValue: '' };

  const connectSrc = String(env.CSP_CONNECT_SRC || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const frameAncestors = String(env.CSP_FRAME_ANCESTORS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const reportUri = String(env.CSP_REPORT_URI || '').trim();
  const allowUpgradeInsecure = /^(1|true|yes|on)$/i.test(
    String(env.CSP_UPGRADE_INSECURE || '').trim()
  );
  // Default true; only an explicit falsy value disables the sandbox escape hatch.
  const rawUnsafeEval = String(env.CSP_ALLOW_UNSAFE_EVAL ?? '').trim();
  const allowUnsafeEval = rawUnsafeEval === ''
    ? true
    : /^(1|true|yes|on)$/i.test(rawUnsafeEval);

  const directives = buildCspDirectives({
    mode,
    connectSrc,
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
