#!/usr/bin/env node
/**
 * scripts/security-mutations.mjs — 自动化安全变异校验（atlas-hybrid-canvas）。
 *
 * 为什么需要：
 *   CSP 是 widget 脚本沙箱的**浏览器级兜底**。它的价值完全取决于
 *   `tests/contentSecurityPolicy.test.ts` 真的守住了那些不变量：
 *     - 不给 script-src 加 'unsafe-inline'
 *     - frame-src / object-src 必须是 'none'
 *     - form-action 必须是 'self'
 *     - connect-src 不能被放宽成 '*'
 *     - ATLAS_CSP_ENFORCE=false 必须真的退回 Report-Only（运维的回滚阀）
 *     - 只读部署能关掉 'unsafe-eval'
 *
 *   这些不变量如果没人守，CSP 会随着后续改动一点点被放宽 —— 而每次放宽
 *   都「测试全绿」，直到某天发现它形同虚设。
 *
 *   本脚本把每条不变量定义成一个变异体：故意把 CSP 改弱，跑真实测试。
 *   必须变红。
 *
 * 用法：
 *   node scripts/security-mutations.mjs --list
 *   node scripts/security-mutations.mjs
 *   node scripts/security-mutations.mjs frame     # 只跑 id 含 frame 的
 *
 * 退出码：0 = 全部 killed；1 = 有存活
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CSP_FILE = path.join(ROOT, 'server/security/contentSecurityPolicy.ts');
const TEST_CMD = 'npx tsx --test tests/contentSecurityPolicy.test.ts';
const SNAPSHOTS = new Map();

function restoreAll() {
  for (const [file, content] of SNAPSHOTS) {
    try { writeFileSync(file, content, 'utf-8'); } catch (e) {
      console.error(`!! 无法还原 ${file}: ${e.message}`);
    }
  }
  SNAPSHOTS.clear();
}
process.on('exit', restoreAll);
process.on('SIGINT', () => { restoreAll(); process.exit(130); });
process.on('SIGTERM', () => { restoreAll(); process.exit(143); });

const MUTANTS = [
  {
    id: 'csp-script-unsafe-inline',
    security: "script-src 被加入 'unsafe-inline'",
    description:
      "把 script-src 改成允许内联脚本 —— 这是 XSS 防护最典型的退化",
    find: `'script-src': allowUnsafeEval ? "'self' blob: 'unsafe-eval'" : "'self' blob:",`,
    replace: `'script-src': allowUnsafeEval ? "'self' blob: 'unsafe-eval' 'unsafe-inline'" : "'self' blob: 'unsafe-inline'",`,
    guard: 'script-src must not allow unsafe-inline',
  },
  {
    id: 'csp-default-enforce',
    security: 'ATLAS_CSP_ENFORCE 回滚阀被架空（显式关闭仍强制）',
    description:
      '把「显式 ATLAS_CSP_ENFORCE=false 退回 Report-Only」这条分支砍掉，' +
      '让降级永远不生效。运维以为关掉了强制、实际仍在拦截，一次策略收紧就' +
      '会打挂线上 —— 这是本项目保留 Report-Only 出口的全部意义。' +
      '（注意：v135 起默认分支是 off，未配置时不发头；变异必须落在「显式配置」' +
      '那条分支上，改默认分支等于没改。）',
    find: `  else if (rawEnforce !== '') mode = enforce ? 'enforce' : 'report';`,
    replace: `  else if (rawEnforce !== '') mode = 'enforce';`,
    guard: 'must force Report-Only',
  },
  {
    id: 'csp-frame-src-open',
    security: "frame-src 从 'self' 放开",
    description: "允许画布加载任意外部域 iframe（'self' 仅允许同源/srcdoc 零源控件沙箱）",
    find: `'frame-src': "'self'",`,
    replace: `'frame-src': "*",`,
    guard: "expected: \"'self'\"",
  },
  {
    id: 'csp-object-src-open',
    security: "object-src 从 'none' 放开",
    description: '允许 <object>/<embed> 加载插件内容',
    find: `'object-src': "'none'",`,
    replace: `'object-src': "*",`,
    guard: "expected: \"'none'\"",
  },
  {
    id: 'csp-form-action-open',
    security: 'form-action 从 self 放开',
    description: '允许表单把数据 POST 到任意域（数据外传通道）',
    find: `'form-action': "'self'",`,
    replace: `'form-action': "*",`,
    guard: "expected: \"'self'\"",
  },
  {
    id: 'csp-wildcard-connect',
    security: "connect-src 允许 '*'",
    description: 'normalizeConnectSrc 不再过滤通配符，等于放开任意外联',
    find: `    if (value === '*' || value.startsWith('*:')) continue;`,
    replace: `    // mutation: allow wildcard`,
    guard: 'wildcard',
  },
];

const args = process.argv.slice(2);
if (args.includes('--list')) {
  for (const m of MUTANTS) {
    console.log(`${m.id}\n  ${m.security}\n  ${m.description}\n`);
  }
  process.exit(0);
}
const filter = args.find((a) => !a.startsWith('-'));
const selected = filter ? MUTANTS.filter((m) => m.id.includes(filter)) : MUTANTS;
if (selected.length === 0) { console.error('没有匹配的变异体'); process.exit(1); }

function runTests() {
  return spawnSync(TEST_CMD, { cwd: ROOT, shell: true, encoding: 'utf-8', timeout: 600_000 });
}

console.log('=== 安全变异校验（atlas-hybrid-canvas · CSP）===\n');
console.log('[0/N] 基线检查…');
const base = runTests();
if (base.status !== 0) {
  console.error('✗ 基线测试已失败，先修好测试再跑变异校验。');
  console.error((base.stdout || '').split('\n').slice(-15).join('\n'));
  process.exit(1);
}
console.log('  基线绿 ✓\n');

let survivors = 0;
let skipped = 0;
for (let i = 0; i < selected.length; i += 1) {
  const m = selected[i];
  console.log(`[${i + 1}/${selected.length}] ${m.id} — ${m.security}`);

  if (!SNAPSHOTS.has(CSP_FILE)) SNAPSHOTS.set(CSP_FILE, readFileSync(CSP_FILE, 'utf-8'));
  const rawCsp = SNAPSHOTS.get(CSP_FILE);
  // Windows checkout 是 CRLF，变异体的 find 片段是 LF：不归一化则永远"跳过"。
  const cspEol = rawCsp.includes('\r\n') ? '\r\n' : '\n';
  const original = rawCsp.replace(/\r\n/g, '\n');

  if (!original.includes(m.find)) {
    // 以前这里是 continue：变异体找不到靶子就静默跳过，覆盖率默默归零、CI 依旧全绿。
    // 这等于「守卫自己消失了还报通过」，所以现在把跳过也计入失败，逼着重新校准。
    skipped += 1;
    console.log('  ❌ SKIPPED — find 未命中（被测代码已变，需重新校准变异体）');
    console.log('');
    continue;
  }
  const mutatedCsp = original.replace(m.find, m.replace);
  writeFileSync(CSP_FILE, cspEol === '\n' ? mutatedCsp : mutatedCsp.replace(/\n/g, cspEol), 'utf-8');

  let res;
  try {
    res = runTests();
  } finally {
    writeFileSync(CSP_FILE, rawCsp, 'utf-8');
  }

  if (res.status !== 0) {
    const out = `${res.stdout || ''}\n${res.stderr || ''}`;
    const hitGuard = !m.guard || out.includes(m.guard);
    if (hitGuard) {
      console.log(`  ✅ killed — 测试变红${m.guard ? `，命中「${m.guard}」` : ''}`);
    } else {
      survivors += 1;
      console.log(`  ❌ WRONG-GUARD — 测试红了但没命中「${m.guard}」`);
    }
  } else {
    survivors += 1;
    console.log(`  ❌ SURVIVED — CSP 被改弱但测试仍全绿！`);
  }
  console.log('');
}

const dirty = spawnSync('git status --porcelain', { cwd: ROOT, encoding: 'utf-8', shell: true });
if ((dirty.stdout || '').trim()) {
  console.error('!! 警告：工作区仍有改动：');
  console.error(dirty.stdout);
}

console.log('=== 汇总 ===');
console.log(`  变异体: ${selected.length}`);
console.log(`  survived: ${survivors}`);
console.log(`  skipped:  ${skipped}`);
if (survivors > 0 || skipped > 0) {
  console.error(`\n✗ ${survivors} 个变异体存活，${skipped} 个未命中靶子（等于该守卫已失效）。`);
  process.exit(1);
}
console.log('\n✓ 所有变异体都被杀死。');
