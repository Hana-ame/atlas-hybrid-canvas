import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCspDirectives,
  normalizeConnectSrc,
  resolveCspConfig,
  serializeCsp,
} from '../server/security/contentSecurityPolicy.ts';

test('serializeCsp() emits "directive value; directive" and handles boolean directives', () => {
  const s = serializeCsp({
    'default-src': "'self'",
    'frame-src': "'none'",
    'upgrade-insecure-requests': '',
  });
  assert.equal(s, "default-src 'self'; frame-src 'none'; upgrade-insecure-requests");
});

test('buildCspDirectives() blocks inline script but still allows blob workers', () => {
  const d = buildCspDirectives({});

  // The app shell has no inline <script> (theme bootstrap was extracted to
  // public/theme-init.js), so 'unsafe-inline' must NOT be granted for scripts.
  assert.ok(!d['script-src'].includes("'unsafe-inline'"), 'script-src must not allow unsafe-inline');
  assert.ok(!d['default-src'].includes("'unsafe-inline'"), 'default-src must not allow unsafe-inline');

  // 'unsafe-eval' IS required: the widget sandbox runs user code via
  // `new AsyncFunction` in a Blob worker, and a Blob worker inherits the
  // creator's script-src. Without it every widget script fails with
  // "violates ... 'unsafe-eval' is not an allowed source".
  assert.ok(d['script-src'].includes("'unsafe-eval'"), "script-src needs unsafe-eval for the widget sandbox");

  // Workers are created via URL.createObjectURL → blob: is required, otherwise
  // the entire widget script feature stops working.
  assert.ok(d['script-src'].includes('blob:'), 'script-src must allow blob: for the worker');
  assert.ok(d['worker-src'].includes('blob:'), 'worker-src must allow blob: for the worker');

  // Style attributes are used by Tailwind/React Flow, so inline style is needed.
  assert.ok(d['style-src'].includes("'unsafe-inline'"), 'style-src needs unsafe-inline for inline style attrs');

  // No remote code, no embedded objects, no framing except allowed ancestors.
  assert.equal(d['frame-src'], "'self'");
  assert.equal(d['object-src'], "'none'");
  assert.equal(d['frame-ancestors'], "'self'");
  assert.equal(d['base-uri'], "'self'");
  assert.equal(d['form-action'], "'self'");
});

test('buildCspDirectives() restricts default connect-src to self without wildcard ws:/wss:', () => {
  const d = buildCspDirectives({});
  // Same-origin API and same-origin /ws are covered by 'self'; wildcard ws:/wss: must not be present.
  assert.equal(d['connect-src'], "'self'");
  assert.ok(!d['connect-src'].includes('ws:'));
  assert.ok(!d['connect-src'].includes('wss:'));
});

test('buildCspDirectives() allows data:/blob: images for PDF pages and pasted media', () => {
  const d = buildCspDirectives({});
  for (const dir of ['img-src', 'media-src']) {
    assert.ok(d[dir].includes('data:'), `${dir} needs data: for PDF/pasted media`);
    assert.ok(d[dir].includes('blob:'), `${dir} needs blob: for object URLs`);
  }
});

test('normalizeConnectSrc() drops wildcards instead of silently allowing everything', () => {
  assert.deepEqual(normalizeConnectSrc(undefined), []);
  assert.deepEqual(normalizeConnectSrc([]), []);
  // `*` would defeat the purpose of a connect-src restriction.
  assert.deepEqual(normalizeConnectSrc(['*', '*:443']), []);
  assert.deepEqual(
    normalizeConnectSrc(['https://api.example.com', ' https://other.example.com ', '']),
    ['https://api.example.com', 'https://other.example.com']
  );
  // Duplicates are collapsed.
  assert.deepEqual(normalizeConnectSrc(['https://a.example', 'https://a.example']), ['https://a.example']);
});

test('buildCspDirectives() appends operator-whitelisted hosts to connect-src only', () => {
  const d = buildCspDirectives({ connectSrc: ['https://api.example.com'] });
  assert.ok(d['connect-src'].includes('https://api.example.com'));
  // A whitelisted host must NOT leak into script-src.
  assert.ok(!d['script-src'].includes('api.example.com'));
});

test('buildCspDirectives() honours a custom frame-ancestors list', () => {
  const d = buildCspDirectives({ frameAncestors: ["'self'", 'https://embed.example.com'] });
  assert.equal(d['frame-ancestors'], "'self' https://embed.example.com");
});

test('resolveCspConfig() defaults to ENFORCE (ATLAS_CSP_ENFORCE defaults to true)', () => {
  const cfg = resolveCspConfig({});
  assert.equal(cfg.headerName, 'Content-Security-Policy', '默认安全模式应启用强制 CSP');
  assert.equal(resolveCspConfig({ ATLAS_CSP_ENFORCE: 'true' }).headerName, 'Content-Security-Policy');
});

test('resolveCspConfig() respects ATLAS_CSP_ENFORCE and ATLAS_CSP_MODE', () => {
  assert.equal(
    resolveCspConfig({ ATLAS_CSP_ENFORCE: 'true' }).headerName,
    'Content-Security-Policy',
    'ATLAS_CSP_ENFORCE=true 必须是强制模式'
  );
  assert.equal(
    resolveCspConfig({ ATLAS_CSP_ENFORCE: '1' }).headerName,
    'Content-Security-Policy',
    'ATLAS_CSP_ENFORCE=1 必须是强制模式'
  );
  // 这两条是运维唯一的「回滚阀」：把 ENFORCE 设为 false 必须真的退回只上报，
  // 否则他以为放开了、实际上仍在拦截，策略收紧会直接打挂线上。
  assert.equal(
    resolveCspConfig({ ATLAS_CSP_ENFORCE: 'false' }).headerName,
    'Content-Security-Policy-Report-Only',
    'ATLAS_CSP_ENFORCE=false must force Report-Only'
  );
  assert.equal(
    resolveCspConfig({ ATLAS_CSP_ENFORCE: '0' }).headerName,
    'Content-Security-Policy-Report-Only',
    'ATLAS_CSP_ENFORCE=0 must force Report-Only'
  );
  assert.equal(
    resolveCspConfig({ ATLAS_CSP_MODE: 'enforce' }).headerName,
    'Content-Security-Policy',
    'ATLAS_CSP_MODE=enforce 必须是强制模式'
  );
  // Explicit mode wins over ATLAS_CSP_ENFORCE.
  assert.equal(
    resolveCspConfig({ ATLAS_CSP_MODE: 'report', ATLAS_CSP_ENFORCE: 'true' }).headerName,
    'Content-Security-Policy-Report-Only',
    'ATLAS_CSP_MODE=report 必须压过 ATLAS_CSP_ENFORCE=true'
  );
});

test('resolveCspConfig() can be disabled entirely via ATLAS_CSP_MODE=off', () => {
  const cfg = resolveCspConfig({ ATLAS_CSP_MODE: 'off' });
  assert.equal(cfg.headerName, null);
  assert.equal(cfg.headerValue, '');
});

test('resolveCspConfig() wires ATLAS_CSP_CONNECT_SRC / ATLAS_CSP_FRAME_ANCESTORS / ATLAS_CSP_REPORT_URI from env', () => {
  const cfg = resolveCspConfig({
    ATLAS_CSP_MODE: 'report',
    ATLAS_CSP_CONNECT_SRC: 'https://api.example.com,https://pdf.example.com',
    ATLAS_CSP_FRAME_ANCESTORS: "'self',https://embed.example.com",
    ATLAS_CSP_REPORT_URI: '/api/csp-report',
  });
  assert.equal(cfg.headerName, 'Content-Security-Policy-Report-Only');
  assert.ok(cfg.headerValue.includes('https://api.example.com'));
  assert.ok(cfg.headerValue.includes('https://pdf.example.com'));
  assert.ok(cfg.headerValue.includes("frame-ancestors 'self' https://embed.example.com"));
  assert.ok(cfg.headerValue.includes('report-uri /api/csp-report'));
});

test('resolveCspConfig() only emits upgrade-insecure-requests when asked', () => {
  assert.ok(!resolveCspConfig({}).headerValue.includes('upgrade-insecure-requests'));
  assert.ok(
    resolveCspConfig({ ATLAS_CSP_ENFORCE: 'true', ATLAS_CSP_UPGRADE_INSECURE: 'true' }).headerValue.includes(
      'upgrade-insecure-requests'
    )
  );
});

test("buildCspDirectives() can drop unsafe-eval for read-only deployments", () => {
  const d = buildCspDirectives({ allowUnsafeEval: false });
  assert.ok(!d['script-src'].includes("'unsafe-eval'"), 'unsafe-eval must be droppable');
  // Everything else still holds.
  assert.ok(d['script-src'].includes('blob:'));
  assert.equal(d['frame-src'], "'self'");
});

test("resolveCspConfig() keeps unsafe-eval unless ATLAS_CSP_ALLOW_UNSAFE_EVAL is explicitly falsy", () => {
  assert.ok(resolveCspConfig({ ATLAS_CSP_ENFORCE: 'true' }).headerValue.includes("'unsafe-eval'"), 'enforced CSP keeps sandbox working');
  assert.ok(
    resolveCspConfig({ ATLAS_CSP_ENFORCE: 'true', ATLAS_CSP_ALLOW_UNSAFE_EVAL: 'true' }).headerValue.includes("'unsafe-eval'")
  );
  assert.ok(
    !resolveCspConfig({ ATLAS_CSP_ALLOW_UNSAFE_EVAL: 'false' }).headerValue.includes("'unsafe-eval'"),
    'explicit false drops it'
  );
  assert.ok(
    !resolveCspConfig({ ATLAS_CSP_ALLOW_UNSAFE_EVAL: '0' }).headerValue.includes("'unsafe-eval'")
  );
});
