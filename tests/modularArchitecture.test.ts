import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('modular hooks & facades exist and are wired into App.tsx, WidgetNode.tsx, and agentOps.ts', () => {
  for (const rel of [
    'src/hooks/useCanvasToolbarState.ts',
    'src/hooks/useRoomVersionHistory.ts',
    'src/canvas/widgetNodeChrome.tsx',
    'src/core/widgetNodeUtils.ts',
    'src/core/blockUrlSafety.ts',
    'src/core/agentOpsSupport.ts',
    'src/hooks/useCanvasEdgeConnections.ts',
    'src/core/remoteBlueprint.ts',
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `missing modular file ${rel}`);
  }
  const app = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
  assert.ok(app.includes("from './hooks/useCanvasToolbarState'"));
  assert.ok(app.includes("from './hooks/useRoomVersionHistory'"));
  assert.ok(app.includes("from './hooks/useCanvasEdgeConnections'"));
  const wn = fs.readFileSync(path.join(ROOT, 'src/canvas/WidgetNode.tsx'), 'utf8');
  assert.ok(wn.includes("from './widgetNodeChrome'"));
  assert.ok(wn.includes("from '../core/widgetNodeUtils'"));
  const ao = fs.readFileSync(path.join(ROOT, 'src/core/agentOps.ts'), 'utf8');
  assert.ok(ao.includes("from './blockUrlSafety'"));
  assert.ok(ao.includes("from './agentOpsSupport'"));
});
