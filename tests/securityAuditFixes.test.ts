import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { createAtlasGate, loadAtlasGateConfig } from '../server/gate/index.ts';
import { deriveMemberCookieSecret, issueMemberCookieToken } from '../server/gate/roomPermissions.ts';
import { issueSignedSessionToken } from '../server/gate/authSession.ts';
import { parseCanvasJsMode } from '../src/core/runtime/runtimeConfig.ts';
import { resolveCspConfig } from '../server/security/contentSecurityPolicy.ts';

test('AUDIT-FIX-1: WS authorizeWsUpgrade rejects stateless atlas_session when members are configured or stale member cookie is present', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-ws-audit-'));
  try {
    const authSecret = 'test-auth-secret-32-chars-minimum-1234';
    const saveKey = 'test-save-key-32-chars-minimum-5678';
    const { config } = loadAtlasGateConfig({
      ATLAS_SESSION_SECRET: authSecret,
      ATLAS_SAVE_KEY: saveKey,
      ATLAS_AGENT_API_KEY: 'test-agent-api-key-32-chars-min-9999',
      ATLAS_PUBLIC_READONLY: 'false',
    }, { enableS3: false });
    const gate = createAtlasGate(config, { dataDir: tmpDir });
    const created = gate.roomPermissions.upsertMember({
      memberId: 'alice',
      name: 'Alice',
      role: 'editor',
      rooms: ['room-a'],
    });

    const validStatelessSession = issueSignedSessionToken(authSecret, `member:${created.member.memberId}`, 3600);

    // 1. Revoked / discarded member cookie + valid stateless atlas_session must NOT grant write access
    gate.roomPermissions.revokeMember(created.member.memberId, { disable: true });
    const reqNoMemberCookie = {
      url: '/ws/room-b',
      headers: {
        cookie: `atlas_session=${validStatelessSession}`,
      },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const res1 = gate.authorizeWsUpgrade(reqNoMemberCookie);
    assert.equal(res1.ok, false, 'stateless atlas_session must not bypass member ACL when members are configured');
    assert.equal(res1.status, 403);

    // 2. Stale/revoked atlas_member_session + valid stateless atlas_session must also be rejected
    const memberSecret = deriveMemberCookieSecret(authSecret);
    const staleMemberToken = issueMemberCookieToken(memberSecret, created.member.memberId, created.member.tokenVersion, 3600);
    const reqStaleMemberCookie = {
      url: '/ws/room-a',
      headers: {
        cookie: `atlas_member_session=${staleMemberToken}; atlas_session=${validStatelessSession}`,
      },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;
    const res2 = gate.authorizeWsUpgrade(reqStaleMemberCookie);
    assert.equal(res2.ok, false, 'revoked member must not fall back to atlas_session');
    assert.equal(res2.status, 403);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('AUDIT-FIX-2: Default JS execution mode is sandbox and default CSP is enforced', () => {
  assert.equal(parseCanvasJsMode(undefined, undefined), 'sandbox');
  const csp = resolveCspConfig({});
  assert.equal(csp.headerName, 'Content-Security-Policy');
});

test('AUDIT-FIX-3 & 4: WS state frame enforces Zone ACL and GET /api/history guard resolves query.room', () => {
  const roomServerSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/roomServer.ts'), 'utf8');
  const stateIdx = roomServerSrc.indexOf("case 'state':");
  assert.ok(stateIdx > 0, "case 'state' block must exist");
  const stateBlock = roomServerSrc.slice(stateIdx, stateIdx + 2500);
  assert.ok(stateBlock.includes('evaluateZoneAccess'), "case 'state' must enforce evaluateZoneAccess");
  assert.ok(stateBlock.includes("currentMember.role !== 'admin'"), "case 'state' must guard annotation.acl edits for non-admins");

  const roomRoutesSrc = fs.readFileSync(path.resolve(process.cwd(), 'server/routes/roomRoutes.ts'), 'utf8');
  const guardIdx = roomRoutesSrc.indexOf('const readRoomGuard');
  assert.ok(guardIdx > 0, 'readRoomGuard must exist');
  const guardBlock = roomRoutesSrc.slice(guardIdx, guardIdx + 600);
  assert.ok(guardBlock.includes('req.query.room'), 'readRoomGuard must resolve req.query.room for /api/history');
});

