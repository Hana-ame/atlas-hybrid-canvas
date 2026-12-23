import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { useCanvasToolbarState } from '../src/hooks/canvas/useCanvasToolbarState.ts';
import { useRoomVersionHistory } from '../src/hooks/room/useRoomVersionHistory.ts';
import { useCanvasEdgeConnections } from '../src/hooks/canvas/useCanvasEdgeConnections.ts';
import * as blockUrlSafety from '../src/core/net/blockUrlSafety.ts';
import { parseRemoteBlueprintQuery } from '../src/core/sync/remoteBlueprint.ts';
import {
  BLANK_WIDGET_TEMPLATE,
  createEmptyBlueprint,
  loadBuiltinTemplatesAsync,
  loadSeedBlueprintAsync,
  loadSpawnStressChunksAsync,
} from '../src/core/templates/templateCatalog.ts';
import { createIpRateLimiter } from '../server/gate/rateLimiter.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('modular hooks & core facades expose callable runtime APIs and enforce boundary behavior', () => {
  assert.equal(typeof useCanvasToolbarState, 'function');
  assert.equal(typeof useRoomVersionHistory, 'function');
  assert.equal(typeof useCanvasEdgeConnections, 'function');
  assert.ok(Object.values(blockUrlSafety).some((fn) => typeof fn === 'function'));

  assert.equal(
    parseRemoteBlueprintQuery('?blueprint=https%3A%2F%2Fraw.githubusercontent.com%2Fa%2Fb%2Fmain%2Fbp.json'),
    'https://raw.githubusercontent.com/a/b/main/bp.json'
  );
  assert.equal(parseRemoteBlueprintQuery(''), null);
});

test('Phase 4 (v156): templateCatalog lazy-loads builtinTemplates & seedBlueprint cleanly', async () => {
  const empty = createEmptyBlueprint();
  assert.deepEqual(empty.nodes, {});
  assert.equal(BLANK_WIDGET_TEMPLATE.id, 'tpl-blank-widget');

  const builtins = await loadBuiltinTemplatesAsync();
  assert.ok(builtins.length >= 10, 'lazy-loaded builtin templates should include full catalog');
  assert.ok(builtins.some((t) => t.id === 'tpl-blank-widget'));

  const seed = await loadSeedBlueprintAsync();
  assert.ok(Object.keys(seed.nodes).length > 0, 'lazy-loaded seed blueprint should contain seed nodes');

  const spawnStress = await loadSpawnStressChunksAsync();
  assert.equal(typeof spawnStress, 'function');
});

test('Phase 4 (v156): createIpRateLimiter enforces sliding window & gate/index.ts stays modular <= 250 lines', () => {
  const check = createIpRateLimiter(2, { windowMs: 60_000 });
  assert.equal(check('10.0.0.1').ok, true);
  assert.equal(check('10.0.0.1').ok, true);
  const third = check('10.0.0.1');
  assert.equal(third.ok, false);
  assert.ok((third.retryAfterSec ?? 0) >= 1);
  // Different IP is isolated
  assert.equal(check('10.0.0.2').ok, true);

  const gateIndexLines = fs.readFileSync(path.join(ROOT, 'server/gate/index.ts'), 'utf8').split('\n').length;
  assert.ok(gateIndexLines <= 250, `server/gate/index.ts (${gateIndexLines} lines) exceeded 250-line cap`);
});
