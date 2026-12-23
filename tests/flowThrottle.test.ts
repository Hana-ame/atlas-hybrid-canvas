import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  FLOW_ANIMATED_SELECTOR,
  FLOW_OFFSET_CSS_VAR,
  FLOW_OFFSET_STEP_PX,
  FLOW_OFFSET_WRAP_PX,
  FLOW_THROTTLE_FPS,
  FLOW_TICK_INTERVAL_MS,
  calcFlowOffsetPx,
  installFlowThrottle,
} from '../src/canvas-engine/spatial/flowThrottle.ts';

test('calcFlowOffsetPx steps negatively, stays finite and wraps at whole dash cycles', () => {
  assert.equal(calcFlowOffsetPx(0), 0);
  assert.equal(calcFlowOffsetPx(1), -FLOW_OFFSET_STEP_PX);
  assert.equal(calcFlowOffsetPx(2), -FLOW_OFFSET_STEP_PX * 2);

  // 非法输入一律回 0，绝不把 NaN / Infinity 写进 CSS 变量
  assert.equal(calcFlowOffsetPx(Number.NaN), 0);
  assert.equal(calcFlowOffsetPx(Number.POSITIVE_INFINITY), 0);
  assert.equal(calcFlowOffsetPx(-5), 0);

  // 回绕周期必须是常见虚线周期（5 / 6 / 10 / 11 / 12）的公倍数，回绕不产生相位跳变
  for (const period of [5, 6, 10, 11, 12]) {
    assert.equal(FLOW_OFFSET_WRAP_PX % period, 0, `wrap must be multiple of dash period ${period}`);
  }
  const periodTicks = FLOW_OFFSET_WRAP_PX / FLOW_OFFSET_STEP_PX;
  assert.equal(periodTicks, Math.floor(periodTicks));
  assert.equal(calcFlowOffsetPx(periodTicks), 0);
  assert.equal(calcFlowOffsetPx(periodTicks + 1), calcFlowOffsetPx(1));
});

test('global throttle caps the flow animation at a low fixed frame rate', () => {
  assert.ok(FLOW_THROTTLE_FPS > 0 && FLOW_THROTTLE_FPS <= 12, 'flow fps stays low but visible');
  assert.equal(FLOW_TICK_INTERVAL_MS, Math.round(1000 / FLOW_THROTTLE_FPS));
  assert.equal(typeof FLOW_ANIMATED_SELECTOR, 'string');
  assert.ok(FLOW_ANIMATED_SELECTOR.includes('.react-flow__edge.animated path'));
  assert.ok(FLOW_ANIMATED_SELECTOR.includes('.atlas-wire-flowing'));
});

test('index.css kills native infinite flow animations and reads the shared CSS variable instead', () => {
  const css = fs.readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.react-flow__edge.animated path'), 'index.css must override React Flow animated path');
  assert.ok(css.includes('.react-flow__connection .animated'), 'index.css must override connection animated line');
  assert.ok(css.includes('.atlas-wire-flowing'), 'index.css must override local wire flow layer');
  assert.ok(css.includes(`var(${FLOW_OFFSET_CSS_VAR}`), 'flow dashoffset must come from the throttled CSS variable');
  assert.ok(/animation:\s*none\s*!important/.test(css), 'native infinite animation must be disabled with !important');
  // 回归：旧的无限 CSS 动画一旦被加回来就会重新 60fps 持续重绘
  assert.ok(!/animation:\s*atlasWireFlow[^;]*infinite/.test(css));
  assert.ok(!/@keyframes\s+atlasWireFlow/.test(css));
});

test('installFlowThrottle is SSR-safe, single-instance and only writes the variable when flow targets exist', () => {
  // SSR / Node 环境：不触碰 DOM，直接空操作
  const ssrDispose = installFlowThrottle();
  assert.equal(typeof ssrDispose, 'function');
  assert.doesNotThrow(() => ssrDispose());

  const g = globalThis as Record<string, unknown>;
  const origWindow = g.window;
  const origDocument = g.document;
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;

  const writes: Array<[string, string]> = [];
  let found = false;
  let capturedFn: (() => void) | null = null;
  let capturedMs = -1;
  let clearedId: unknown = null;
  const fakeSvgHost = {
    style: { setProperty: (name: string, value: string) => writes.push([name, value]) },
  };
  const fakeAnimatedPath = { closest: (sel: string) => (sel === 'svg' ? fakeSvgHost : null) };

  (globalThis as Record<string, unknown>).window = {
    matchMedia: () => ({ matches: false }),
  };
  (globalThis as Record<string, unknown>).document = {
    visibilityState: 'visible',
    querySelectorAll: (sel: string) => {
      assert.equal(sel, FLOW_ANIMATED_SELECTOR);
      return found ? [fakeAnimatedPath] : [];
    },
  };
  globalThis.setInterval = ((fn: () => void, ms: number) => {
    capturedFn = fn;
    capturedMs = ms;
    return 777 as unknown as ReturnType<typeof setInterval>;
  }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((id: unknown) => {
    clearedId = id;
  }) as unknown as typeof clearInterval;

  try {
    const dispose = installFlowThrottle();
    assert.equal(capturedMs, FLOW_TICK_INTERVAL_MS, 'single global timer at throttled interval');
    const tickFn = capturedFn as unknown as (() => void) | null;
    assert.ok(tickFn, 'timer callback captured');

    // 再次安装：幂等，不新建时钟
    const dispose2 = installFlowThrottle();
    dispose2();

    // 没有流光元素：不写 CSS 变量 → 零重绘
    tickFn!();
    assert.equal(writes.length, 0);

    // 出现流光元素：每拍按节流步长把同一个偏移写到 SVG 宿主上（不是 documentElement）
    found = true;
    tickFn!();
    tickFn!();
    assert.deepEqual(writes, [
      [FLOW_OFFSET_CSS_VAR, `${-FLOW_OFFSET_STEP_PX}px`],
      [FLOW_OFFSET_CSS_VAR, `${-FLOW_OFFSET_STEP_PX * 2}px`],
    ]);

    dispose();
    assert.equal(clearedId, 777, 'dispose clears the singleton timer');
  } finally {
    g.window = origWindow;
    g.document = origDocument;
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
  }
});

test('main.tsx installs the global flow throttle at the app entry', () => {
  const src = fs.readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8');
  assert.ok(src.includes('installFlowThrottle'), 'entry must import installFlowThrottle');
  assert.ok(/installFlowThrottle\(\)\s*;/.test(src), 'entry must call installFlowThrottle()');
});