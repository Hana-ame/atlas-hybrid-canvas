import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCanvasJsMode,
  isCanvasJsUnrestricted,
  parseCanvasJsMode,
  setCanvasJsModeOverride,
} from '../src/core/runtime/runtimeConfig';
import { runInIsolatedWorker } from '../src/core/scriptSandbox';

test('parseCanvasJsMode defaults to unrestricted and supports worker override', () => {
  assert.equal(parseCanvasJsMode(undefined, undefined), 'unrestricted');
  assert.equal(parseCanvasJsMode('sandbox'), 'unrestricted');
  assert.equal(parseCanvasJsMode('worker'), 'worker');
  assert.equal(parseCanvasJsMode('unrestricted'), 'unrestricted');
  assert.equal(parseCanvasJsMode('off'), 'unrestricted');
  assert.equal(parseCanvasJsMode('worker', 'true'), 'unrestricted');
  assert.equal(parseCanvasJsMode('worker', '1'), 'unrestricted');
});

test('unrestricted & worker modes execute full JS including globals, timers, and lib.evalJs with widget runtime API', async () => {
  const prevWin = (globalThis as Record<string, unknown>).window;
  try {
    (globalThis as Record<string, unknown>).window = { __atlasTrustProbe: 'ok-global' };
    setCanvasJsModeOverride('unrestricted');
    assert.equal(getCanvasJsMode(), 'unrestricted');
    assert.equal(isCanvasJsUnrestricted(), true);

    const res = await runInIsolatedWorker(
      `
      on('btn-1', async () => {
        await new Promise((r) => setTimeout(r, 5));
        vars.count = Number(vars.count || 0) + 10;
        vars.winProbe = window.__atlasTrustProbe;
        vars.evalProbe = lib.evalJs('return typeof fetch');
      });
      `,
      { count: 2 },
      { trigger: { kind: 'click', buttonId: 'btn-1' } }
    );
    assert.equal(res.ok, true, res.error);
    assert.equal(res.updatedVars.count, 12);
    assert.equal(res.updatedVars.winProbe, 'ok-global');
    assert.equal(res.updatedVars.evalProbe, typeof fetch);

    setCanvasJsModeOverride('worker');
    assert.equal(getCanvasJsMode(), 'worker');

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
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    setCanvasJsModeOverride(null);
  }
});
