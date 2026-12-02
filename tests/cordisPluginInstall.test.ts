/**
 * @file cordisPluginInstall.test.ts
 * @description 端到端分层插件安装测试：
 * 1. 启动全新干净的 Canvas 宿主（0 预装插件、0 预装大肥鱼）；
 * 2. 直接在 Canvas 上安装一个非 Cordis 原生插件（验证 Canvas 插件不必通过 Cordis）；
 * 3. 在 Canvas 上安装 Cordis 插件（Cordis 只是 Canvas 的一个插件）；
 * 4. 通过 Cordis 动态安装并加载一个外部 `dsh-pet`（大肥鱼）子插件（大肥鱼代码仅作为测试夹具存在，不进入 Canvas 仓库源码）；
 * 5. 验证 `agent/status` 事件联动、pet.json v1/v2 解析、动态块注册、以及逐层卸载零残留且不影响 Canvas 本体与非 Cordis 插件；
 * 6. 验证 `scriptAudit` / `agentOps` / `EsmPluginBlock` 的安全锁与同源校验。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasHost, type NativeCanvasPlugin } from '../src/core/canvasHost';
import { cordisCanvasPlugin, type CordisPluginObject } from '../src/plugins/cordisPlugin';
import { auditBlueprintScripts } from '../src/core/scriptAudit';
import { applyAgentOperations } from '../src/core/agentOps';
import { isAllowedEsmEntryUrl, resolvePluginApiUrl } from '../src/canvas/EsmPluginBlock';
import type { BaseBlueprint } from '../src/core/types';

test('Clean Canvas -> Native non-Cordis plugin -> Install Cordis -> Dynamically install & unload external dsh-pet (大肥鱼) via Cordis', () => {
  // 1. Fresh Canvas host starts completely clean (zero pre-installed plugins or pets)
  const host = new CanvasHost();
  assert.deepEqual(host.listPlugins(), []);
  assert.equal(host.getOverlays().length, 0);

  // 2. Install a native Canvas plugin WITHOUT going through Cordis
  const nativeEvents: string[] = [];
  const nativeRulerPlugin: NativeCanvasPlugin = {
    name: 'native-grid-ruler',
    setup(h) {
      const offOverlay = h.registerOverlay({
        id: 'native-ruler',
        zIndex: 10,
        render: () => 'ruler-overlay',
      });
      const offEvent = h.on('agent/status', (ev) => nativeEvents.push(ev.status));
      return () => {
        offEvent();
        offOverlay();
      };
    },
  };
  const mountedNative = host.install(nativeRulerPlugin);
  assert.deepEqual(host.listPlugins(), ['native-grid-ruler']);
  assert.equal(host.getOverlays().length, 1);

  // 3. Install Cordis itself as a Canvas plugin (Layer 1)
  const registeredBlocks = new Map<string, unknown>();
  const mountedCordis = host.install(cordisCanvasPlugin, {
    registerContentBlock: (type, renderer) => {
      registeredBlocks.set(type, renderer);
      return () => registeredBlocks.delete(type);
    },
  });
  assert.deepEqual(host.listPlugins(), ['native-grid-ruler', 'cordis']);
  assert.ok(mountedCordis.exports?.ctx);

  // 4. Dynamically install an external dsh-pet (大肥鱼) sub-plugin THROUGH Cordis (Layer 2)
  //    (Lives only inside this test fixture — NOT bundled in atlas-hybrid-canvas src/)
  let currentFishMood = 'idle';
  const teardownOrder: string[] = [];

  const externalDafeiyuDshPlugin: CordisPluginObject<{ manifest: unknown; baseUrl: string }> = {
    name: 'dsh-pet-dafeiyu',
    inject: ['dsh.parsePetManifest', 'canvas.registerContentBlock'],
    apply(ctx, cfg) {
      const parse = ctx.inject<typeof mountedCordis.exports.parseDshPetManifest>('dsh.parsePetManifest')!;
      const pack = parse(cfg.manifest, cfg.baseUrl);
      assert.ok(pack, 'dsh-pet manifest v2 should parse cleanly');
      assert.equal(pack.version, 2);
      assert.equal(pack.clips.working?.src, '/atlas-hybrid-canvas/pets/dafeiyu/webm/working.webm');

      ctx.registerOverlay({
        id: 'dsh-pet:dafeiyu',
        zIndex: 40,
        render: () => `fish:${currentFishMood}`,
      });

      const registerBlock = ctx.inject<(t: string, r: unknown) => () => void>('canvas.registerContentBlock')!;
      ctx.effect(registerBlock('dsh_pet_card', () => 'pet-card'));

      ctx.on('agent/status', (ev) => {
        if (ev.status === 'running' || ev.status === 'thinking' || ev.status === 'tool_running') {
          currentFishMood = 'working';
        } else if (ev.status === 'completed') {
          currentFishMood = 'happy';
        } else if (ev.status === 'failed' || ev.status === 'error') {
          currentFishMood = 'sweat';
        } else {
          currentFishMood = 'idle';
        }
      });

      ctx.effect(() => teardownOrder.push('dafeiyu-effect-1'));
      ctx.effect(() => teardownOrder.push('dafeiyu-effect-2'));
      return () => teardownOrder.push('dafeiyu-return-disposer');
    },
  };

  const dafeiyuScope = mountedCordis.exports.ctx.plugin(externalDafeiyuDshPlugin, {
    baseUrl: '/atlas-hybrid-canvas/pets/dafeiyu/',
    manifest: {
      version: 2,
      name: '大肥鱼',
      format: 'webm-alpha',
      states: {
        idle: { webm: 'webm/idle.webm', loop: true },
        working: { webm: 'webm/working.webm', loop: true },
        happy: { webm: 'webm/happy.webm', loop: true },
        sweat: { webm: 'webm/sweat.webm', loop: true },
      },
    },
  });

  // Both native overlay AND Cordis-hosted dsh-pet overlay coexist cleanly
  assert.deepEqual(
    host.getOverlays().map((o) => o.id),
    ['native-ruler', 'dsh-pet:dafeiyu']
  );
  assert.equal(registeredBlocks.has('dsh_pet_card'), true);

  // 5. Emit agent/status events from Canvas (as PiAgentBlock does) -> both native & dsh-pet react
  host.emit('agent/status', { nodeId: 'n1', status: 'running' });
  assert.equal(currentFishMood, 'working');
  assert.deepEqual(nativeEvents, ['running']);

  host.emit('agent/status', { nodeId: 'n1', status: 'completed' });
  assert.equal(currentFishMood, 'happy');

  host.emit('agent/status', { nodeId: 'n1', status: 'failed' });
  assert.equal(currentFishMood, 'sweat');

  // 6. Uninstall dsh-pet -> LIFO cleanup, removes only dsh-pet overlay/block/listener; native & Cordis stay healthy
  dafeiyuScope.dispose();
  assert.deepEqual(teardownOrder, ['dafeiyu-return-disposer', 'dafeiyu-effect-2', 'dafeiyu-effect-1']);
  assert.deepEqual(
    host.getOverlays().map((o) => o.id),
    ['native-ruler']
  );
  assert.equal(registeredBlocks.has('dsh_pet_card'), false);

  currentFishMood = 'idle';
  host.emit('agent/status', { nodeId: 'n1', status: 'running' });
  assert.equal(currentFishMood, 'idle', 'uninstalled dsh-pet must not receive further events');
  assert.equal(nativeEvents.at(-1), 'running', 'native non-Cordis plugin must remain unaffected');

  // 7. Re-install a second dsh plugin, then uninstall Cordis itself -> cascades clean teardown without touching native plugin
  mountedCordis.exports.ctx.plugin({
    name: 'dsh-balance',
    apply(ctx) {
      ctx.registerOverlay({ id: 'dsh-balance-badge', render: () => 'balance' });
    },
  });
  assert.equal(host.getOverlays().length, 2);

  mountedCordis.dispose();
  assert.deepEqual(host.listPlugins(), ['native-grid-ruler']);
  assert.deepEqual(
    host.getOverlays().map((o) => o.id),
    ['native-ruler']
  );

  // Clean up native plugin
  mountedNative.dispose();
  assert.deepEqual(host.listPlugins(), []);
  assert.equal(host.getOverlays().length, 0);
});

test('Cordis enforces inject dependencies and rolls back partial effects on plugin failure', () => {
  const host = new CanvasHost();
  const cordis = host.install(cordisCanvasPlugin);
  const ctx = cordis.exports!.ctx;

  assert.throws(
    () => ctx.plugin({ name: 'needs-missing', inject: ['nonexistent'], apply() {} }),
    /requires missing service "nonexistent"/
  );

  let rolledBack = false;
  assert.throws(
    () =>
      ctx.plugin({
        name: 'broken-dsh',
        apply(c) {
          c.effect(() => {
            rolledBack = true;
          });
          throw new Error('init-failed');
        },
      }),
    /init-failed/
  );
  assert.equal(rolledBack, true);
  assert.equal(host.getOverlays().length, 0);
  cordis.dispose();
});

test('Security locks: scriptAudit, agentOps, and EsmPluginBlock enforce plugin URL & trust boundaries', () => {
  const bp: BaseBlueprint = {
    version: 1,
    updatedAt: new Date().toISOString(),
    nodes: {
      n1: {
        id: 'n1',
        x: 0,
        y: 0,
        width: 320,
        height: 220,
        title: 'Plugin Card',
        body: '',
        color: '#6366f1',
        defaultVars: {
          contents: [
            {
              type: 'plugin',
              id: 'p1',
              pluginId: 'balance-widget',
              baseUrl: 'https://evil.example/api',
              entryUrl: '/plugins/balance.js',
            },
          ],
        },
        rev: 1,
        cid: 'c1',
      },
    },
    edges: {},
  };

  const entries = auditBlueprintScripts(bp);
  assert.equal(entries.length, 2);
  assert.ok(entries.some((e) => e.preview.includes('plugin baseUrl: https://evil.example/api')));
  assert.ok(entries.some((e) => e.preview.includes('plugin entryUrl: /plugins/balance.js')));

  const emptyBp: BaseBlueprint = { version: 1, updatedAt: new Date().toISOString(), nodes: {}, edges: {} };
  assert.equal(
    applyAgentOperations(emptyBp, [
      { op: 'create_widget', title: 'Bad', blocks: [{ type: 'plugin', id: 'p', pluginId: 'x', entryUrl: 'https://evil.example/x.js' }] },
    ]).ok,
    false
  );
  assert.equal(
    applyAgentOperations(emptyBp, [
      { op: 'create_widget', title: 'Good', blocks: [{ type: 'plugin', id: 'p', pluginId: 'x', baseUrl: '/pi/dsh/api', entryUrl: '/plugins/x.js' }] },
    ]).ok,
    true
  );

  assert.equal(resolvePluginApiUrl(undefined, '/balance'), '/pi/dsh/api/balance');
  assert.equal(isAllowedEsmEntryUrl('/plugins/a.js', 'https://atlas.local').ok, true);
  assert.equal(isAllowedEsmEntryUrl('blob:https://atlas.local/id', 'https://atlas.local').ok, true);
  assert.equal(isAllowedEsmEntryUrl('https://evil.example/a.js', 'https://atlas.local').ok, false);
  assert.equal(isAllowedEsmEntryUrl('javascript:alert(1)', 'https://atlas.local').ok, false);
});
