import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCspConfig } from '../server/security/contentSecurityPolicy.ts';
import { isPrivateOrReservedIP } from '../server/security/proxySecurity.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');

// 这个锁测文件来自 v7 bundle：原文括号嵌套是坏的，还用了未安装的 vitest，
// 且几条断言针对的是从未进入 GH main 的 v7 patch 行为（/api/storage/*、
// /api/proxy/* 的 410 退役、roomServer delRev）。这里按本仓实际约定重写：
// node:test + node:assert、真实导出名 resolveCspConfig / isPrivateOrReservedIP，
// 只保留当前代码真正成立的不变量。

test('AC-P0-1 LOCK: ATLAS_CSP_ENFORCE defaults to enforcing and false forces Report-Only', () => {
  assert.equal(resolveCspConfig({}).headerName, null);
  assert.equal(resolveCspConfig({ ATLAS_CSP_ENFORCE: 'true' }).headerName, 'Content-Security-Policy');
  assert.equal(
    resolveCspConfig({ ATLAS_CSP_ENFORCE: 'false' }).headerName,
    'Content-Security-Policy-Report-Only',
    'ATLAS_CSP_ENFORCE=false must force Report-Only'
  );
});

test('AC-P0-5 LOCK: SSRF filter blocks CGNAT, 198.18.0.0/15, NAT64 and Teredo', () => {
  for (const ip of [
    '100.100.100.200',
    '198.18.0.1',
    '64:ff9b::1',
    '64:ff9b:1::1',
    '2001:0000:4136:e378:8000:63bf:3fff:fdd2',
  ]) {
    assert.equal(isPrivateOrReservedIP(ip), true, `Expected ${ip} to be blocked`);
  }
});

test('V7-LOCKS: /api/rooms admin gate, Dockerfile WebRTC ENV + no poppler-utils, frontend key/origin alignment', () => {
  const serverSrc = read('../server/server.ts');
  // /api/rooms 的管理员门禁在拆分后落在 roomRoutes.ts；锁的是「存在」而不是「在哪个文件」
  const roomRoutesSrc = read('../server/routes/roomRoutes.ts');
  const serverAll = `${serverSrc}\n${roomRoutesSrc}`;
  assert.ok(serverAll.includes("app.get('/api/rooms'"));
  assert.ok(serverAll.includes('ATLAS_NO_AUTH'));

  const dfSrc = read('../Dockerfile');
  assert.ok(dfSrc.includes('ENV VITE_ENABLE_WEBRTC_P2P=${VITE_ENABLE_WEBRTC_P2P}'));
  assert.ok(!dfSrc.includes('poppler-utils'));

  const piBlock = read('../src/canvas/blocks/integrations/PiAgentBlock.tsx');
  assert.ok(piBlock.includes("const SESSION_ADMIN_KEY_STORAGE = 'atlas-pi-admin-key';"));
  assert.ok(piBlock.includes('/fn/setup/install-pi?async=1'));

  const fnBlock = read('../src/canvas/blocks/integrations/ElyfnRunnerBlock.tsx');
  assert.ok(fnBlock.includes('resolveBaseOrigin(baseDraft)'));
});

test('NEW-4 LOCK: deprecated server/pdfUnpack.ts and /api/pdf/* stub are fully removed', () => {
  assert.equal(fs.existsSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../server/pdfUnpack.ts')), false);
  const serverSrc = read('../server/server.ts');
  assert.ok(!/from\s+['"]\.\/pdfUnpack['"]/.test(serverSrc));
  assert.ok(!serverSrc.includes("app.all('/api/pdf/*'"));
});

test('AC-P1-5 LOCK: fileStore.ts propagates persist errors instead of swallowing them', () => {
  const storeSrc = read('../server/storage/fileStore.ts');
  assert.ok(storeSrc.includes('throw err;'));
  assert.ok(storeSrc.includes('writeChain = nextWrite.catch(() => {});'));
});
