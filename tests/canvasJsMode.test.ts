import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCanvasJsMode,
  isCanvasJsUnrestricted,
  parseCanvasJsMode,
  setCanvasJsModeOverride,
} from '../src/core/runtime/runtimeConfig';
import { runInIsolatedWorker, validateScriptSafety } from '../src/core/scriptSandbox';
import { auditBlueprintScripts } from '../src/core/runtime/scriptAudit';
import { resolveCspConfig } from '../server/security/contentSecurityPolicy';
import type { BaseBlueprint } from '../src/core/types';

test('parseCanvasJsMode parses sandbox, worker, unrestricted, and shorthand flag cleanly', () => {
  assert.equal(parseCanvasJsMode(undefined, undefined), 'sandbox');
  assert.equal(parseCanvasJsMode('sandbox'), 'sandbox');
  assert.equal(parseCanvasJsMode('worker'), 'worker');
  assert.equal(parseCanvasJsMode('unrestricted'), 'unrestricted');
  assert.equal(parseCanvasJsMode('off'), 'unrestricted');
  assert.equal(parseCanvasJsMode('sandbox', 'true'), 'unrestricted');
  assert.equal(parseCanvasJsMode('worker', '1'), 'unrestricted');
});

test('unrestricted & worker modes bypass lexical checks, audit prompts, and execute full JS with widget runtime API', async () => {
  const sampleBp: BaseBlueprint = {
    version: 1,
    updatedAt: 1,
    updatedBy: 'test',
    nodes: {
      n1: {
        id: 'n1',
        type: 'widget',
        title: 'Card 1',
        x: 0,
        y: 0,
        width: 260,
        height: 180,
        color: '#2563EB',
        rev: 1,
        cid: 'c1',
        script: 'await new Promise((r) => setTimeout(r, 5)); vars.done = true;',
        defaultVars: { count: 1 },
      },
    },
    edges: {},
    annotations: {},
  };

  try {
    // 默认 sandbox 拦截 setTimeout 且审计会报出脚本条目
    setCanvasJsModeOverride('sandbox');
    assert.equal(validateScriptSafety('setTimeout(() => {}, 1)').ok, false);
    assert.equal(auditBlueprintScripts(sampleBp).length, 1);

    // 切到 unrestricted：跳过词法、长度与审计限制，并能在主线程正常跑 setTimeout + widget set()
    setCanvasJsModeOverride('unrestricted');
    assert.equal(getCanvasJsMode(), 'unrestricted');
    assert.equal(isCanvasJsUnrestricted(), true);
    assert.equal(validateScriptSafety('window.foo; fetch("/x"); ' + 'a'.repeat(30_000)).ok, true);
    assert.deepEqual(auditBlueprintScripts(sampleBp), []);

    const res = await runInIsolatedWorker(
      `
      on('btn-1', async () => {
        await new Promise((r) => setTimeout(r, 5));
        vars.count = Number(vars.count || 0) + 10;
      });
      `,
      { count: 2 },
      { trigger: { kind: 'click', buttonId: 'btn-1' } }
    );
    assert.equal(res.ok, true, res.error);
    assert.equal(res.updatedVars.count, 12);

    // 切到 worker 模式：同样跳过词法与审计限制，并正常执行
    setCanvasJsModeOverride('worker');
    assert.equal(getCanvasJsMode(), 'worker');
    assert.equal(validateScriptSafety('fetch("/api/health")').ok, true);
    assert.deepEqual(auditBlueprintScripts(sampleBp), []);

    const workerRes = await runInIsolatedWorker(
      `
      on('btn-1', () => {
        vars.status = 'worker-ok';
      });
      `,
      {},
      { trigger: { kind: 'click', buttonId: 'btn-1' } }
    );
    assert.equal(workerRes.ok, true, workerRes.error);
    assert.equal(workerRes.updatedVars.status, 'worker-ok');
  } finally {
    setCanvasJsModeOverride(null);
  }
});

test('resolveCspConfig disables CSP when canvas JS unrestricted switch is enabled unless ATLAS_CSP_MODE overrides', () => {
  assert.equal(resolveCspConfig({ ATLAS_CANVAS_JS_UNRESTRICTED: 'true' }).headerName, null);
  assert.equal(resolveCspConfig({ VITE_ATLAS_CANVAS_JS_UNRESTRICTED: '1' }).headerName, null);
  assert.equal(resolveCspConfig({ ATLAS_CANVAS_JS_MODE: 'unrestricted' }).headerName, null);
  assert.equal(resolveCspConfig({ VITE_ATLAS_CANVAS_JS_MODE: 'unrestricted' }).headerName, null);
  // 显式指定 ATLAS_CSP_MODE=enforce 时仍以显式配置为准
  assert.equal(
    resolveCspConfig({ ATLAS_CANVAS_JS_UNRESTRICTED: 'true', ATLAS_CSP_MODE: 'enforce' }).headerName,
    'Content-Security-Policy'
  );
  // 默认或 worker 模式保持原样
  assert.equal(resolveCspConfig({ ATLAS_CANVAS_JS_MODE: 'worker' }).headerName, 'Content-Security-Policy');
  assert.equal(resolveCspConfig({ ATLAS_CANVAS_JS_MODE: 'worker', ATLAS_CSP_ENFORCE: 'true' }).headerName, 'Content-Security-Policy');
});
