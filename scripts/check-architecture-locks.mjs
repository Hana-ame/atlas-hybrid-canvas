#!/usr/bin/env node
/**
 * @file scripts/check-architecture-locks.mjs
 * @description 零依赖快速 CI 架构红线与正交出入度检查（在 npm ci 之前即可秒级失败）。
 *
 * 机械锁定 v145–v148 核心架构与正交红线：
 * 1. `src/` + `server/` 全量导入图（含 `import type`）零循环依赖（0 runtime + type cycles）；
 * 2. 正交出入度门禁：零高耦合枢纽（`in >= 5 && out >= 8`）、零 `src/core/** -> server/**` 跨端引用、
 *    零运行时逆向跨层依赖（`core -> hooks/canvas/components/plugins/server`、`hooks -> canvas/components`）；
 * 3. 禁止复活 `src/canvas/blocks/registry/` 或 `IMMERSIVE_BLOCK_TYPES`；
 * 4. `src/plugins/controls/` 与核心新架构文件完整存在；
 * 5. `WidgetNode.tsx` 禁止回退直接渲染遗留 `entity.buttons`；
 * 6. 纯核模块（`controlContractRegistry.ts`、`src/core/workflow/**`、`server/**`）严禁导入 `react` / `react-dom`；
 * 7. `src/core/workflow/**` 与 `server/workflow/**` 严禁复活已迁移至 `pi-runner` 的 `elyfn_runner`；
 * 8. `installMockApi()` 严禁同步触发 `recheckBackendHealth()` 隐式网络探测。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const violations = [];

function walkFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function readRel(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const cand of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return path.relative(REPO_ROOT, cand).split(path.sep).join('/');
    }
  }
  return null;
}

function layerOf(rel) {
  if (rel.startsWith('server/')) return 'server';
  if (rel.startsWith('src/core/')) return 'core';
  if (rel.startsWith('src/store/')) return 'store';
  if (rel.startsWith('src/hooks/')) return 'hooks';
  if (rel.startsWith('src/canvas-engine/')) return 'canvas-engine';
  if (rel.startsWith('src/card-engine/')) return 'card-engine';
  if (rel.startsWith('src/components/')) return 'components';
  return 'app';
}

// 1. 全量依赖图：0 环（含类型环）+ 0 高耦合枢纽 + 0 跨端/运行时逆向分层
let moduleCount = 0;
{
  const exts = new Set(['.ts', '.tsx']);
  const files = [
    ...walkFiles(path.join(REPO_ROOT, 'src'), exts),
    ...walkFiles(path.join(REPO_ROOT, 'server'), exts),
  ];
  moduleCount = files.length;

  const runtimeImportRe = /(?:import|export)\s+(?!type\s+)(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  const allImportRe = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g;

  const adjRt = new Map();
  const adjAll = new Map();
  const inAll = new Map();

  for (const f of files) {
    const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
    adjRt.set(rel, new Set());
    adjAll.set(rel, new Set());
    inAll.set(rel, 0);
  }

  for (const f of files) {
    const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
    const txt = fs.readFileSync(f, 'utf8');
    const rtSet = adjRt.get(rel);
    const allSet = adjAll.get(rel);

    for (const m of txt.matchAll(runtimeImportRe)) {
      const target = resolveImport(f, m[1]);
      if (target && adjRt.has(target)) rtSet.add(target);
    }
    for (const m of txt.matchAll(allImportRe)) {
      const target = resolveImport(f, m[1]);
      if (target && adjAll.has(target)) allSet.add(target);
    }

    const srcLayer = layerOf(rel);
    for (const target of allSet) {
      inAll.set(target, (inAll.get(target) ?? 0) + 1);
      const dstLayer = layerOf(target);
      if (srcLayer === 'core' && dstLayer === 'server') {
        violations.push(`跨端依赖倒挂: ${rel} -> ${target} (src/core 严禁引用 server)`);
      }
      // 三引擎单向隔离红线（含 import type）：canvas-engine 与 card-engine 零互引
      if (srcLayer === 'canvas-engine' && dstLayer === 'card-engine') {
        violations.push(`三引擎隔离违规: ${rel} -> ${target} (canvas-engine 严禁引用 card-engine)`);
      }
      if (srcLayer === 'card-engine' && dstLayer === 'canvas-engine') {
        violations.push(`三引擎隔离违规: ${rel} -> ${target} (card-engine 严禁引用 canvas-engine)`);
      }
    }
    if (srcLayer === 'card-engine' && /from\s+['"]@xyflow\/react['"]/.test(txt)) {
      violations.push(`三引擎隔离违规: ${rel} (card-engine 严禁导入 @xyflow/react)`);
    }
    if (srcLayer === 'core' && /from\s+['"](?:react(?:-dom)?|@xyflow\/react)['"]/.test(txt)) {
      violations.push(`三引擎隔离违规: ${rel} (core 严禁导入 react / @xyflow/react)`);
    }
    for (const target of rtSet) {
      const dstLayer = layerOf(target);
      if (srcLayer === 'core' && ['hooks', 'canvas-engine', 'card-engine', 'components', 'app', 'server'].includes(dstLayer)) {
        violations.push(`运行时逆向分层: ${rel} -> ${target} (${srcLayer} -> ${dstLayer})`);
      }
      if (srcLayer === 'hooks' && ['card-engine', 'components', 'app'].includes(dstLayer)) {
        violations.push(`运行时逆向分层: ${rel} -> ${target} (${srcLayer} -> ${dstLayer})`);
      }
    }
  }

  // 高耦合枢纽检测 (in >= 5 && out >= 8)
  for (const [node, outs] of adjAll.entries()) {
    const inDeg = inAll.get(node) ?? 0;
    const outDeg = outs.size;
    if (inDeg >= 5 && outDeg >= 8) {
      violations.push(`高耦合枢纽违规: ${node} (in=${inDeg}, out=${outDeg}, 阈值 in>=5 且 out>=8)`);
    }
  }

  const findCycles = (graph) => {
    const state = new Map();
    const cycles = [];
    const dfs = (u, stack) => {
      state.set(u, 1);
      for (const v of graph.get(u) ?? []) {
        if (!graph.has(v)) continue;
        if (state.get(v) === 1) {
          cycles.push([...stack.slice(stack.indexOf(v)), v]);
        } else if ((state.get(v) ?? 0) === 0) {
          dfs(v, [...stack, v]);
        }
      }
      state.set(u, 2);
    };
    for (const node of [...graph.keys()].sort()) {
      if ((state.get(node) ?? 0) === 0) dfs(node, [node]);
    }
    return cycles;
  };

  const rtCycles = findCycles(adjRt);
  if (rtCycles.length > 0) {
    violations.push(`运行时循环依赖 (${rtCycles.length}): ${rtCycles.map((c) => c.join(' -> ')).join('; ')}`);
  }
  const allCycles = findCycles(adjAll);
  if (allCycles.length > 0) {
    violations.push(`全量循环依赖(含类型) (${allCycles.length}): ${allCycles.map((c) => c.join(' -> ')).join('; ')}`);
  }
}

// 2. v145 去壳边界红线
if (fs.existsSync(path.join(REPO_ROOT, 'src/canvas/blocks/registry'))) {
  violations.push('禁止复活已退役的 src/canvas/blocks/registry/ 壳目录');
}
for (const rel of [
  'src/core/cordis/cordisPlugin.ts',
  'src/core/graph/edgePrimitives.ts',
  'src/core/widgetNodeTypes.ts',
  'src/canvas-engine/CanvasNodeShell.tsx',
  'src/canvas-engine/spatial/chunkManager.ts',
  'src/canvas-engine/spatial/edgePath.ts',
  'src/card-engine/CardSurface.tsx',
  'src/card-engine/CardWorkflowBar.tsx',
  'src/card-engine/plugins/controls/basicControls.tsx',
  'src/card-engine/plugins/controls/interactiveControls.tsx',
  'src/card-engine/plugins/controls/mediaControls.tsx',
  'src/card-engine/plugins/controls/integrationControls.tsx',
  'src/app/WidgetNode.tsx',
  'src/core/runtime/controlContractRegistry.ts',
  'src/core/workflow/cardStateMachine.ts',
  'server/workflow/cardHeadlessRunner.ts',
  'server/routes/cardWorkflowRoutes.ts',
  'server/workflow/builtinExecutors.ts',
]) {
  if (!fs.existsSync(path.join(REPO_ROOT, rel))) {
    violations.push(`缺少新架构核心文件: ${rel}`);
  }
}

const srcFiles = walkFiles(path.join(REPO_ROOT, 'src'), new Set(['.ts', '.tsx']));
for (const f of srcFiles) {
  const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
  const txt = fs.readFileSync(f, 'utf8');
  if (txt.includes('IMMERSIVE_BLOCK_TYPES')) {
    violations.push(`${rel}: 禁止重新引入已移除的 IMMERSIVE_BLOCK_TYPES`);
  }
}

// 3. WidgetNode 遗留 entity.buttons 必须经 renderContentBlock({ type: 'button' }) 收口到 Cordis 控件，禁止直接手写 <button>
if (fs.existsSync(path.join(REPO_ROOT, 'src/card-engine/CardSurface.tsx'))) {
  const widgetSrc = readRel('src/card-engine/CardSurface.tsx');
  if (widgetSrc.includes('entity.buttons.map') && !/entity\.buttons\.map\([\s\S]{0,120}renderContentBlock\s*\(\s*\{[\s\S]{0,80}type:\s*'button'/.test(widgetSrc)) {
    violations.push("src/card-engine/CardSurface.tsx: entity.buttons 必须经 renderContentBlock({ type: 'button' }) 收口到 Cordis 控件");
  }
}

// 4. 服务端与纯核模块零 React 隔离
const zeroReactFiles = [
  path.join(REPO_ROOT, 'src/core/runtime/controlContractRegistry.ts'),
  ...walkFiles(path.join(REPO_ROOT, 'src/core/workflow'), new Set(['.ts', '.tsx'])),
  ...walkFiles(path.join(REPO_ROOT, 'server'), new Set(['.ts', '.tsx'])),
];
for (const f of zeroReactFiles) {
  if (!fs.existsSync(f)) continue;
  const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
  const txt = fs.readFileSync(f, 'utf8');
  if (/from\s+['"]react(?:-dom)?['"]|require\(['"]react(?:-dom)?['"]\)/.test(txt)) {
    violations.push(`${rel}: 服务端/纯核模块严禁导入 React`);
  }
}

// 5. v139 Last One Wins: 工作流目录严禁复活 elyfn_runner
const wfFiles = [
  ...walkFiles(path.join(REPO_ROOT, 'src/core/workflow'), new Set(['.ts', '.tsx'])),
  ...walkFiles(path.join(REPO_ROOT, 'server/workflow'), new Set(['.ts', '.tsx'])),
];
for (const f of wfFiles) {
  const rel = path.relative(REPO_ROOT, f).split(path.sep).join('/');
  if (fs.readFileSync(f, 'utf8').includes('elyfn_runner')) {
    violations.push(`${rel}: 违背 v139 Last One Wins，禁止在工作流模块重新引入 elyfn_runner`);
  }
}

// 6. installMockApi 禁止隐式网络探测
if (fs.existsSync(path.join(REPO_ROOT, 'src/core/net/mockApi.ts'))) {
  const mockApiSrc = readRel('src/core/net/mockApi.ts');
  const idx = mockApiSrc.indexOf('export function installMockApi');
  if (idx >= 0 && mockApiSrc.slice(idx).includes('recheckBackendHealth()')) {
    violations.push('src/core/net/mockApi.ts: installMockApi() 禁止同步调用 recheckBackendHealth()');
  }
}

// 7. v152–v154 纯 Per-Component 关系型 SQLite3 静态红线：禁 wal-jsonl、禁任何 *_json 列、禁 server.ts 回退 fileStore
{
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const rel of [
    'server/storage/storageTypes.ts',
    'server/storage/unifiedStore.ts',
    'server/storage/sqliteBackend.ts',
    'server/storage/sqliteRelationalCodec.ts',
  ]) {
    if (!fs.existsSync(path.join(REPO_ROOT, rel))) {
      violations.push(`${rel}: 缺少纯 SQLite3 统一存储核心文件`);
      continue;
    }
    const code = stripComments(readRel(rel));
    for (const forbidden of [
      'wal-jsonl',
      'wal.jsonl',
      'snapshot.json',
      'forceWalOnly',
      'blueprint_json',
      'data_json',
      'extra_json',
      'rooms_json',
    ]) {
      if (code.includes(forbidden)) {
        violations.push(`${rel}: 违背 v154 纯 Per-Component SQLite3 红线，禁止重新引入 "${forbidden}"`);
      }
    }
  }
  if (fs.existsSync(path.join(REPO_ROOT, 'server/storage/sqliteBackend.ts'))) {
    const sbCode = stripComments(readRel('server/storage/sqliteBackend.ts'));
    for (const requiredTable of [
      'CREATE TABLE IF NOT EXISTS room_meta',
      'CREATE TABLE IF NOT EXISTS nodes',
      'CREATE TABLE IF NOT EXISTS node_ports',
      'CREATE TABLE IF NOT EXISTS node_buttons',
      'CREATE TABLE IF NOT EXISTS node_blocks',
      'CREATE TABLE IF NOT EXISTS node_block_props',
      'CREATE TABLE IF NOT EXISTS node_vars',
      'CREATE TABLE IF NOT EXISTS node_workflow',
      'CREATE TABLE IF NOT EXISTS annotations',
      'CREATE TABLE IF NOT EXISTS annotation_acl',
      'CREATE TABLE IF NOT EXISTS edges',
      'CREATE TABLE IF NOT EXISTS edge_control_points',
      'CREATE TABLE IF NOT EXISTS entity_field_revs',
      'CREATE TABLE IF NOT EXISTS room_history_fields',
      'CREATE TABLE IF NOT EXISTS room_member_rooms',
    ]) {
      if (!sbCode.includes(requiredTable)) {
        violations.push(`server/storage/sqliteBackend.ts: 缺少 Per-Component 关系表声明 "${requiredTable}"`);
      }
    }
  }
  if (fs.existsSync(path.join(REPO_ROOT, 'server/server.ts'))) {
    const srvCode = stripComments(readRel('server/server.ts'));
    if (/from\s+['"]\.\/storage\/fileStore['"]/.test(srvCode) || /STORAGE_ENGINE\s*===\s*['"]file['"]/.test(srvCode)) {
      violations.push('server/server.ts: 违背 v152 纯 SQLite3 红线，禁止回退引用 fileStore');
    }
  }
}

// 8. v155 Phase 3 前端单一真相源与 App.tsx 瘦身红线：App.tsx <= 550 行，禁止回退影子同步 useEffect
if (fs.existsSync(path.join(REPO_ROOT, 'src/App.tsx'))) {
  const appSrc = readRel('src/App.tsx');
  const appLines = appSrc.split('\n').length;
  if (appLines > 550) {
    violations.push(`src/App.tsx: 违背 v155 Phase 3 瘦身红线，行数 (${appLines}) 超出 550 行上限`);
  }
  if (/selectedNodeId:\s*inspectingNodeId/.test(appSrc)) {
    violations.push('src/App.tsx: 违背 v155 单一真相源红线，禁止通过 useEffect 将 inspectingNodeId 影子拷贝回 canvasStore');
  }
}

// 9. v156 Phase 4 模板按需分包与 gate 模块化红线：App.tsx 禁静态导入重型模板/种子，server/gate/index.ts <= 250 行
if (fs.existsSync(path.join(REPO_ROOT, 'src/App.tsx'))) {
  const appSrc = readRel('src/App.tsx');
  if (/from\s+['"]\.\/core\/templates\/(?:seedBlueprint|builtinTemplates|widgetTemplates)['"]/.test(appSrc)) {
    violations.push('src/App.tsx: 违背 v156 Phase 4 分包红线，禁止静态导入重型 seedBlueprint / builtinTemplates / widgetTemplates（请使用 templateCatalog 按需加载）');
  }
}
if (fs.existsSync(path.join(REPO_ROOT, 'server/gate/index.ts'))) {
  const gateLines = readRel('server/gate/index.ts').split('\n').length;
  if (gateLines > 250) {
    violations.push(`server/gate/index.ts: 违背 v156 Phase 4 模块化红线，行数 (${gateLines}) 超出 250 行上限`);
  }
}

if (violations.length > 0) {
  console.error('✗ Architecture lock check FAILED:');
  for (const v of violations) {
    console.error(`  - ${v}`);
  }
  process.exit(1);
}

console.log(`✓ atlas-hybrid-canvas architecture & orthogonality lock check passed (${moduleCount} modules, 0 violations, 0 runtime cycles, 0 total cycles, 0 hubs).`);
