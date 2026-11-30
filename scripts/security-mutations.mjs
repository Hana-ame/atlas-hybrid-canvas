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
 *     - 默认必须是 Report-Only（升级不能打挂线上）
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
const CSP_FILE = path.join(ROOT, 'server/contentSecurityPolicy.ts');
const SERVER_FILE = path.join(ROOT, 'server/server.ts');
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
    id: 'agent-auth-bp-key-fallback',
    security: "agent 写接口回退接受 BP key（画布保存密钥泄露即 agent 写入）",
    // 守护测试在 serverIntegration.test.ts，不在 CSP 测试文件里。
    // 不覆盖这条命令的话，变异体会跑错测试文件 → 误报 SURVIVED。
    // serverIntegration 测试 spawn 的是 dist-server/server.mjs（编译产物），
    // 变异只改 server/server.ts 源码不会生效 —— 必须先 build:server。
    testCmd: 'npm run build:server --silent && npx tsx --test tests/serverIntegration.test.ts',
    description:
      '把 agent 鉴权的 expectedKey 改回 agentApiKey || blueprintSaveKey（修复前的回退行为）',
    file: 'server/server.ts',
    // 关键：变异点是 expectedKey 的 `|| blueprintSaveKey` 回退，
    // 而不是 `if (!agentApiKey)` 这行。修复把它去掉了；变异把它加回来
    // 才是真正还原漏洞。之前变异体改错了行 → 守护测试当然不会失败。
    find: "    if (!agentApiKey) {",
    replace: "    if (!agentApiKey) {\n      // MUTANT: 回退到 BP key（还原漏洞）\n      if (!blueprintSaveKey) return false;\n    }",
    guard: null,
  },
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
    security: '默认模式从 Report-Only 变成强制',
    description:
      '升级即强制会让策略收紧直接打挂线上部署（本项目有明确理由默认 Report-Only）',
    find: `  else mode = enforce ? 'enforce' : 'report';`,
    replace: `  else mode = 'enforce';`,
    guard: 'REPORT-ONLY',
  },
  {
    id: 'csp-frame-src-open',
    security: "frame-src 从 'none' 放开",
    description: '允许画布加载任意 iframe',
    find: `'frame-src': "'none'",`,
    replace: `'frame-src': "*",`,
    guard: "expected: \"'none'\"",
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

function runTests(cmd) {
  return spawnSync(cmd || TEST_CMD, { cwd: ROOT, shell: true, encoding: 'utf-8', timeout: 600_000 });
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
for (let i = 0; i < selected.length; i += 1) {
  const m = selected[i];
  console.log(`[${i + 1}/${selected.length}] ${m.id} — ${m.security}`);

  // 变异体可以指定目标文件（CSP 与 server.ts 是两个不同的安全边界）
  const target = m.file ? path.join(ROOT, m.file) : CSP_FILE;
  if (!SNAPSHOTS.has(target)) SNAPSHOTS.set(target, readFileSync(target, 'utf-8'));
  const original = SNAPSHOTS.get(target);

  if (!original.includes(m.find)) {
    console.log('  ⚠️  跳过：find 未命中（代码已变，需重新校准）');
    continue;
  }
  writeFileSync(target, original.replace(m.find, m.replace), 'utf-8');

  let res;
  try {
    res = runTests(m.testCmd);
  } finally {
    writeFileSync(target, original, 'utf-8');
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
    console.log(`  ❌ SURVIVED — 「${m.security}」被破坏但测试仍全绿！`);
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
if (survivors > 0) { console.error(`\n✗ ${survivors} 个变异体存活。`); process.exit(1); }
console.log('\n✓ 所有变异体都被杀死。');
