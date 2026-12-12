import test from 'node:test';
import assert from 'node:assert/strict';
import { useCanvasToolbarState } from '../src/hooks/canvas/useCanvasToolbarState.ts';
import { useRoomVersionHistory } from '../src/hooks/room/useRoomVersionHistory.ts';
import { useCanvasEdgeConnections } from '../src/hooks/canvas/useCanvasEdgeConnections.ts';
import * as blockUrlSafety from '../src/core/net/blockUrlSafety.ts';
import { parseRemoteBlueprintQuery } from '../src/core/sync/remoteBlueprint.ts';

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
