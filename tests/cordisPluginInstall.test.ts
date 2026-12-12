import { setCanvasJsModeOverride } from '../src/core/runtime/runtimeConfig';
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
import { CanvasHost, type NativeCanvasPlugin } from '../src/core/runtime/canvasHost';
import { cordisCanvasPlugin, type CordisPluginObject } from '../src/plugins/cordisPlugin';
import { auditBlueprintScripts } from '../src/core/runtime/scriptAudit';
import { applyAgentOperations } from '../src/core/runtime/agentOps';
import { isAllowedEsmEntryUrl, resolvePluginApiUrl } from '../src/canvas/blocks/integrations/EsmPluginBlock';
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
  setCanvasJsModeOverride('sandbox');
  try {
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
  } finally {
    setCanvasJsModeOverride(null);
  }
});


test('RoomCordisManager isolates Cordis plugins per room (distinct plugins, services, overlays, blocks & guest readonly guard)', () => {
  const host = new CanvasHost();
  const activeBlocks = new Map<string, unknown>();
  const registerBlock = (type: string, renderer: unknown) => {
    activeBlocks.set(type, renderer);
    return () => {
      if (activeBlocks.get(type) === renderer) activeBlocks.delete(type);
    };
  };

  const mounted = host.install(cordisCanvasPlugin, { registerContentBlock: registerBlock });
  const rooms = mounted.exports!.rooms;

  const eventsSeen: string[] = [];
  const lifecycleLog: string[] = [];

  // 注册一个目录插件（可通过各房间蓝图 cordisPlugins 按需启用并传不同配置）
  rooms.registerCatalogPlugin<{ badge: string }>('room-badge', {
    name: 'room-badge',
    inject: ['canvas.roomPath'],
    apply(ctx, cfg) {
      const room = ctx.inject<string>('canvas.roomPath')!;
      lifecycleLog.push(`mount:badge:${room}:${cfg.badge}`);
      ctx.registerOverlay({
        id: `badge:${room}`,
        render: () => ({ room, badge: cfg.badge }),
      });
      ctx.effect(() => {
        lifecycleLog.push(`dispose:badge:${room}`);
      });
    },
  });

  // 房间 A 专属插件：提供房间内局部服务 + 注册自定义卡片块 + 监听事件
  rooms.setRoomPlugins('team-a/demo', [
    {
      plugin: {
        name: 'plugin-alpha',
        inject: ['canvas.registerContentBlock', 'canvas.roomPath'],
        apply(ctx) {
          const room = ctx.inject<string>('canvas.roomPath')!;
          assert.equal(room, 'team-a/demo');
          ctx.provide('room.alphaSecret', 'only-in-team-a');
          const reg = ctx.inject<typeof registerBlock>('canvas.registerContentBlock')!;
          ctx.effect(reg('alpha-card', () => 'alpha'));
          ctx.registerOverlay({ id: 'overlay-alpha', render: () => 'alpha' });
          ctx.on('agent/status', (ev) => eventsSeen.push(`alpha:${ev.status}`));
          ctx.effect(() => lifecycleLog.push('dispose:alpha'));
        },
      },
    },
  ]);

  // 房间 B 专属插件：验证读不到房间 A 的局部服务，拥有独立卡片块与浮层
  let betaSawAlphaSecret: unknown = 'unset';
  rooms.setRoomPlugins('team-b/demo', [
    {
      plugin: {
        name: 'plugin-beta',
        inject: ['canvas.registerContentBlock', 'canvas.roomPath'],
        apply(ctx) {
          const room = ctx.inject<string>('canvas.roomPath')!;
          assert.equal(room, 'team-b/demo');
          betaSawAlphaSecret = ctx.inject('room.alphaSecret');
          const reg = ctx.inject<typeof registerBlock>('canvas.registerContentBlock')!;
          ctx.effect(reg('beta-card', () => 'beta'));
          ctx.registerOverlay({ id: 'overlay-beta', render: () => 'beta' });
          ctx.on('agent/status', (ev) => eventsSeen.push(`beta:${ev.status}`));
          ctx.effect(() => lifecycleLog.push('dispose:beta'));
        },
      },
    },
  ]);

  // 1. 进入房间 A（带蓝图声明的 room-badge）
  const scopeA = rooms.activateRoom('team-a/demo', [{ name: 'room-badge', config: { badge: 'A' } }]);
  assert.ok(scopeA);
  assert.deepEqual(rooms.listActivePlugins(), ['plugin-alpha', 'room-badge']);
  assert.equal(scopeA.inject('room.alphaSecret'), 'only-in-team-a');
  assert.equal(mounted.exports!.ctx.inject('room.alphaSecret'), undefined, '房间局部服务绝不能泄漏到根 Cordis 容器');
  assert.equal(activeBlocks.has('alpha-card'), true);
  assert.equal(activeBlocks.has('beta-card'), false);
  assert.deepEqual(
    host.getOverlays().map((o) => o.id).sort(),
    ['badge:team-a/demo', 'overlay-alpha']
  );

  host.emit('agent/status', { nodeId: 'n1', status: 'ping-a' });
  assert.deepEqual(eventsSeen, ['alpha:ping-a']);

  // 2. 切换到房间 B：房间 A 的插件/浮层/卡片块/事件监听必须自动清零，仅挂载房间 B 的插件
  const scopeB = rooms.activateRoom('team-b/demo', [{ name: 'room-badge', config: { badge: 'B' } }]);
  assert.ok(scopeB);
  assert.equal(scopeA.isDisposed, true);
  assert.equal(betaSawAlphaSecret, undefined, '房间 B 绝不能读取到房间 A 的局部服务');
  assert.deepEqual(rooms.listActivePlugins(), ['plugin-beta', 'room-badge']);
  assert.equal(activeBlocks.has('alpha-card'), false);
  assert.equal(activeBlocks.has('beta-card'), true);
  assert.deepEqual(
    host.getOverlays().map((o) => o.id).sort(),
    ['badge:team-b/demo', 'overlay-beta']
  );

  host.emit('agent/status', { nodeId: 'n1', status: 'ping-b' });
  assert.deepEqual(eventsSeen, ['alpha:ping-a', 'beta:ping-b']);

  // 3. 只读游客模式（canRunPlugins: false）：自动卸载原房间插件且不挂载任何新插件
  const guestScope = rooms.activateRoom(
    'team-a/demo',
    [{ name: 'room-badge', config: { badge: 'A' } }],
    { canRunPlugins: false }
  );
  assert.equal(guestScope, null);
  assert.equal(scopeB.isDisposed, true);
  assert.deepEqual(rooms.listActivePlugins(), []);
  assert.equal(activeBlocks.size, 0);
  assert.equal(host.getOverlays().length, 0);

  // 确认房间 A 与 B 的插件都已完整卸载
  assert.ok(lifecycleLog.includes('dispose:alpha'));
  assert.ok(lifecycleLog.includes('dispose:beta'));

  mounted.dispose();
});

test('Phase 5: registerBuiltinRoomPlugins 按房间隔离挂载内置卡片且切房 LIFO 回收', async () => {
  const { CanvasHost } = await import('../src/core/runtime/canvasHost');
  const { cordisCanvasPlugin } = await import('../src/plugins/cordisPlugin');
  const { BUILTIN_BLOCK_SPECS, registerBuiltinRoomPlugins } = await import('../src/plugins/builtinPlugins');

  const host = new CanvasHost();
  const mountedBlocks = new Map<string, unknown>();
  const registerContentBlock = (type: string, renderer: unknown) => {
    mountedBlocks.set(type, renderer);
    return () => {
      if (mountedBlocks.get(type) === renderer) {
        mountedBlocks.delete(type);
      }
    };
  };

  const mounted = host.install(cordisCanvasPlugin, { registerContentBlock });
  const { rooms } = mounted.exports;

  const disposeCatalog = registerBuiltinRoomPlugins(rooms, {
    git_gateway: 'GitGatewayRenderer',
    pdf_viewer: 'PdfViewerRenderer',
    pi_agent: 'PiAgentRenderer',
    api_poller: 'ApiPollerRenderer',
    elyfn_runner: 'ElyfnRunnerRenderer',
  });

  // 仅注册目录，不预挂载任何卡片
  assert.equal(mountedBlocks.size, 0);
  assert.equal(rooms.listCatalogPlugins().length, BUILTIN_BLOCK_SPECS.length);

  // 房间 A 仅启用 git-gateway + pi-agent
  const scopeA = rooms.activateRoom('room/dev', [
    { name: 'builtin:git-gateway', enabled: true },
    { name: 'builtin:pi-agent', enabled: true },
  ]);
  assert.ok(scopeA);
  assert.equal(mountedBlocks.get('git_gateway'), 'GitGatewayRenderer');
  assert.equal(mountedBlocks.get('pi_agent'), 'PiAgentRenderer');
  assert.equal(mountedBlocks.has('pdf_viewer'), false);

  // 切换到房间 B（仅启用 pdf-viewer）：房间 A 的 git_gateway 与 pi_agent 必须全部回收
  const scopeB = rooms.activateRoom('room/docs', [{ name: 'builtin:pdf-viewer', enabled: true }]);
  assert.ok(scopeB);
  assert.equal(mountedBlocks.has('git_gateway'), false);
  assert.equal(mountedBlocks.has('pi_agent'), false);
  assert.equal(mountedBlocks.get('pdf_viewer'), 'PdfViewerRenderer');

  disposeCatalog();
  mounted.dispose();
  assert.equal(mountedBlocks.size, 0);
});

test('Phase 5: registerAsyncPluginLoader + activateRoomAsync 支持异步懒加载并防快速切房竞态泄漏', async () => {
  const { CanvasHost } = await import('../src/core/runtime/canvasHost');
  const { cordisCanvasPlugin } = await import('../src/plugins/cordisPlugin');

  const host = new CanvasHost();
  const mounted = host.install(cordisCanvasPlugin);
  const { rooms } = mounted.exports;
  const events: string[] = [];

  let resolveSlow!: () => void;
  const slowGate = new Promise<void>((r) => {
    resolveSlow = r;
  });

  rooms.registerAsyncPluginLoader('async-slow-a', async () => {
    await slowGate;
    return {
      name: 'async-slow-a',
      apply(ctx) {
        events.push(`mount-a:${ctx.inject('canvas.roomPath')}`);
        ctx.effect(() => events.push('dispose-a'));
      },
    };
  });

  rooms.registerAsyncPluginLoader('async-fast-b', async () => ({
    name: 'async-fast-b',
    apply(ctx) {
      events.push(`mount-b:${ctx.inject('canvas.roomPath')}`);
      ctx.effect(() => events.push('dispose-b'));
    },
  }));

  // 先发起房间 A 的慢加载，不等其完成立即切到房间 B
  const pendingA = rooms.activateRoomAsync('room/a', [{ name: 'async-slow-a' }]);
  const scopeB = await rooms.activateRoomAsync('room/b', [{ name: 'async-fast-b' }]);
  assert.ok(scopeB);
  assert.deepEqual(rooms.listActivePlugins(), ['async-fast-b']);

  // 此时房间 A 的异步加载才 resolve：必须被丢弃，不能污染房间 B
  resolveSlow();
  const resultA = await pendingA;
  assert.equal(resultA, null);
  assert.equal(rooms.getActiveRoom(), 'room/b');
  assert.deepEqual(events, ['mount-b:room/b']);

  mounted.dispose();
  assert.deepEqual(events, ['mount-b:room/b', 'dispose-b']);
});

test('Phase 9: registerBuiltinAsyncRoomPlugins 支持按房动态加载重型卡片并 LIFO 回收', async () => {
  const { CanvasHost } = await import('../src/core/runtime/canvasHost');
  const { cordisCanvasPlugin } = await import('../src/plugins/cordisPlugin');
  const { registerBuiltinAsyncRoomPlugins } = await import('../src/plugins/builtinPlugins');

  const host = new CanvasHost();
  const blocks = new Map<string, unknown>();
  const loadedTypes: string[] = [];
  const mounted = host.install(cordisCanvasPlugin, {
    registerContentBlock: (type, renderer) => {
      blocks.set(type, renderer);
      return () => {
        if (blocks.get(type) === renderer) blocks.delete(type);
      };
    },
  });
  const { rooms } = mounted.exports;

  const disposeLoaders = registerBuiltinAsyncRoomPlugins(rooms, {
    git_gateway: async () => {
      loadedTypes.push('git_gateway');
      return 'LazyGitGateway';
    },
    pdf_viewer: async () => {
      loadedTypes.push('pdf_viewer');
      return 'LazyPdfViewer';
    },
  });

  // 未启用前不触发任何动态加载
  assert.deepEqual(loadedTypes, []);
  await rooms.activateRoomAsync('room/git', [{ name: 'builtin:git-gateway' }]);
  assert.deepEqual(loadedTypes, ['git_gateway']);
  assert.equal(blocks.get('git_gateway'), 'LazyGitGateway');
  assert.equal(blocks.has('pdf_viewer'), false);

  await rooms.activateRoomAsync('room/pdf', [{ name: 'builtin:pdf-viewer' }]);
  assert.deepEqual(loadedTypes, ['git_gateway', 'pdf_viewer']);
  assert.equal(blocks.has('git_gateway'), false);
  assert.equal(blocks.get('pdf_viewer'), 'LazyPdfViewer');

  disposeLoaders();
  mounted.dispose();
  assert.equal(blocks.size, 0);
});
