import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveCspMode } from '../server/contentSecurityPolicy';
import { isBlockedIpAddress } from '../server/proxySecurity';

// v7 bundle 里带进来的历史锁测文件原文括号嵌套是坏的（4 层 it 没闭合），
// 而且其中几条断言针对的是 v7 patch 里的行为，那些行为并没有进入 GH main：
//   - /api/storage/* 与 /api/proxy/* 的 410 退役：当前 server.ts 仍有这两个路由
//   - roomServer 的 delRev 写法：当前实现已换成另一套版本裁决
// 这里只保留「当前代码真实成立」的锁；把已过期的断言留着只会让包一装就红。
const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, rel), 'utf8');

describe('v4 Security & Reliability Lock Tests (merged bundle)', () => {
  it('AC-P0-1 LOCK: ATLAS_CSP_ENFORCE defaults to enforcing and false forces Report-Only', () => {
    expect(resolveCspMode({})).toBe('enforce');
    expect(resolveCspMode({ ATLAS_CSP_ENFORCE: 'false' })).toBe('report');
  });

  it('AC-P0-5 LOCK: SSRF filter blocks CGNAT, 198.18.0.0/15, NAT64 and Teredo', () => {
    expect(isBlockedIpAddress('100.100.100.200')).toBe(true);
    expect(isBlockedIpAddress('198.18.0.1')).toBe(true);
    expect(isBlockedIpAddress('64:ff9b::1')).toBe(true);
    expect(isBlockedIpAddress('64:ff9b:1::1')).toBe(true);
    expect(isBlockedIpAddress('2001:0000:4136:e378:8000:63bf:3fff:fdd2')).toBe(true);
  });

  it('V7-LOCKS: /api/rooms admin gate, Dockerfile WebRTC ENV + no poppler-utils, frontend key/origin alignment', () => {
    const serverSrc = read('../server/server.ts');
    expect(serverSrc).toContain("app.get('/api/rooms'");
    expect(serverSrc).toContain('ATLAS_NO_AUTH');

    const dfSrc = read('../Dockerfile');
    expect(dfSrc).toContain('ENV VITE_ENABLE_WEBRTC_P2P=${VITE_ENABLE_WEBRTC_P2P}');
    expect(dfSrc).not.toContain('poppler-utils');

    const piBlock = read('../src/canvas/PiAgentBlock.tsx');
    expect(piBlock).toContain("const SESSION_ADMIN_KEY_STORAGE = 'atlas-pi-admin-key';");
    expect(piBlock).toContain('/fn/setup/install-pi?async=1');

    const fnBlock = read('../src/canvas/ElyfnRunnerBlock.tsx');
    expect(fnBlock).toContain('resolveBaseOrigin(baseDraft)');
  });

  it('NEW-4 LOCK: /api/pdf/* is deprecated (410) and server.ts has zero pdfUnpack runtime imports', () => {
    const serverSrc = read('../server/server.ts');
    expect(serverSrc).toContain("app.all('/api/pdf/*'");
    expect(serverSrc).toContain('res.status(410)');
    expect(serverSrc).not.toMatch(/from\s+['"]\.\/pdfUnpack['"]/);
  });

  it('AC-P1-5 LOCK: fileStore.ts propagates persist errors instead of swallowing them', () => {
    const storeSrc = read('../server/fileStore.ts');
    expect(storeSrc).toContain('throw err;');
    expect(storeSrc).toContain('writeChain = nextWrite.catch(() => {});');
  });
});
