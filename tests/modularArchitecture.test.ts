import test from 'node:test';
import assert from 'node:assert/strict';
import { useCanvasToolbarState } from '../src/hooks/useCanvasToolbarState.ts';
import { useRoomVersionHistory } from '../src/hooks/useRoomVersionHistory.ts';
import { useCanvasEdgeConnections } from '../src/hooks/useCanvasEdgeConnections.ts';
import * as blockUrlSafety from '../src/core/blockUrlSafety.ts';
import { parseRemoteBlueprintQuery } from '../src/core/remoteBlueprint.ts';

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
