#!/usr/bin/env node
/**
 * changelog 守卫：版本号必须同时有版本文件与审查文件。
 *
 * AGENTS.md 要求「每个新版本必须新建 changelog/vNN.md」，且「每次发布前必做审查，
 * 结论写入 changelog/vNN-review-MM.md，与版本文件同一提交」。这两条在 v116–v122
 * 连续七次发布里都没有执行，直到 2026-12-06 才补了 v122 的补审 —— 说明只写进
 * 文档、靠自觉，等于没有约束。所以做成 CI 门禁：缺一份就红。
 *
 * 版本映射：本仓版本形如 0.NNN.0，changelog 用 vNNN（取 minor）。
 * 升到 1.x 之后映射不再成立，这里直接报错要求先改脚本，而不是给出一个
 * 可能错位的 tag 让守卫静默失效。
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const changelogDir = path.join(root, 'changelog');
const problems = [];

const pkgPath = path.join(root, 'package.json');
if (!fs.existsSync(pkgPath)) {
  console.error('✗ 找不到 package.json，请在仓库根目录运行本脚本');
  process.exit(1);
}

const version = String(JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version || '');
const parts = version.split('.').map(Number);
if (parts.length !== 3 || parts.some((n) => !Number.isInteger(n) || n < 0)) {
  console.error(`✗ package.json 的 version「${version}」不是 x.y.z 形式`);
  process.exit(1);
}
const [major, minor] = parts;
if (major !== 0) {
  console.error(
    `✗ version major = ${major}，但本脚本只实现了 0.NNN.0 → vNNN 的映射；` +
      '请先修正 scripts/check-changelog.mjs 再发布'
  );
  process.exit(1);
}

const tag = `v${minor}`;
// v122 不能匹配 v12 / v1220：只认「后面就是结尾或短横线」
const versionFileRe = new RegExp(`^${tag}($|-)`);
const reviewFileRe = new RegExp(`^${tag}-review-\\d{2}\\.md$`);

if (!fs.existsSync(changelogDir)) {
  console.error('✗ 缺少 changelog/ 目录');
  process.exit(1);
}

const entries = fs.readdirSync(changelogDir).filter((f) => f.endsWith('.md'));
const versionFiles = entries.filter((f) => versionFileRe.test(f) && !reviewFileRe.test(f));
const reviewFiles = entries.filter((f) => reviewFileRe.test(f));

console.log(`版本 ${version} → changelog tag ${tag}`);

if (versionFiles.length === 0) {
  problems.push(`缺少版本文件：changelog/${tag}.md（或 ${tag}-<主题>.md）`);
}
if (reviewFiles.length === 0) {
  problems.push(`缺少审查文件：changelog/${tag}-review-01.md（AGENTS.md「发布前必做审查」）`);
}

// 强制要求版本 changelog 显式拆分为 Core 与 Gate 两部分（某侧无改动写「无」；豁免规则生效前已归档的历史文件）
const LEGACY_PRE_CORE_GATE_FILES = new Set(['v132-canvas-workspace-context-provider.md']);
for (const f of versionFiles) {
  if (minor <= 132 && LEGACY_PRE_CORE_GATE_FILES.has(f)) continue;
  const body = fs.readFileSync(path.join(changelogDir, f), 'utf8');
  if (!/^##\s+Core\b/mi.test(body)) {
    problems.push(`版本文件 ${f} 缺少「## Core」章节（AGENTS.md：changelog 必须显式分为 Core 与 Gate 两部分）`);
  }
  if (!/^##\s+Gate\b/mi.test(body)) {
    problems.push(`版本文件 ${f} 缺少「## Gate」章节（AGENTS.md：changelog 必须显式分为 Core 与 Gate 两部分）`);
  }
}

// 只查文件在不在，塞个空文件就能过 —— 那还是形式主义。AGENTS.md 明确要求
// 审查必须给出「可发布 / 需修改 / 阻断」的明确结论，所以顺带把这条也查了。
for (const f of reviewFiles) {
  const body = fs.readFileSync(path.join(changelogDir, f), 'utf8');
  if (!/结论\s*[:：]/.test(body)) {
    problems.push(`审查文件 ${f} 没有写「结论：」（AGENTS.md：不能只罗列问题不给判断）`);
  }
  if (minor >= 133 && !/\[(Gate|Core)\]|(Gate|Core)\s*问题/i.test(body)) {
    problems.push(`审查文件 ${f} 未按 [Gate] / [Core] 标注问题归属（AGENTS.md：所有问题必须分别说明是 Gate 还是功能代码的问题）`);
  }
}

// AGENTS.md：仓库任意位置不得出现任何名为 changelog.md（忽略大小写）的文件，也不建索引
for (const stray of ['CHANGES.md', 'HISTORY.md', 'changelog/README.md']) {
  if (fs.existsSync(path.join(root, stray))) {
    problems.push(`changelog/ 之外不允许有变更日志或索引：${stray}`);
  }
}
function walkForChangelogMd(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'dist-server') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkForChangelogMd(full);
    else if (ent.name.toLowerCase() === 'changelog.md') {
      problems.push(`禁止出现任何名为 changelog.md 的文件（忽略大小写）：${path.relative(root, full)}`);
    }
  }
}
walkForChangelogMd(root);

if (problems.length > 0) {
  for (const p of problems) console.error(`✗ ${p}`);
  console.error(
    '\n本检查是发布流程的机械落地，不是风格偏好。' +
      '如认为不该有审查文件，请先改 AGENTS.md 的规则，再改本脚本 —— 不要绕过。'
  );
  process.exit(1);
}

console.log(`✓ 版本文件：${versionFiles.join(', ')}`);
console.log(`✓ 审查文件：${reviewFiles.join(', ')}`);
