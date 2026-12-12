import test from 'node:test';
import assert from 'node:assert/strict';
import { issueSignedSessionToken, verifySignedSessionToken } from '../server/gate/authSession.ts';

test('issueSignedSessionToken() & verifySignedSessionToken() validate signature and subject', () => {
  const secret = 'atlas-test-secret-key-2026';
  const now = 1_700_000_000_000;
  const token = issueSignedSessionToken(secret, 'user-alice', 300, now);

  const ok = verifySignedSessionToken(secret, token, now + 60_000);
  assert.deepEqual(ok, { valid: true, sub: 'user-alice' });

  // 篡改负载或错误密钥必须拒绝
  const tampered = `x${token.slice(1)}`;
  assert.deepEqual(verifySignedSessionToken(secret, tampered, now + 60_000), { valid: false });
  assert.deepEqual(verifySignedSessionToken('wrong-secret', token, now + 60_000), { valid: false });
});

test('verifySignedSessionToken() rejects expired tokens', () => {
  const secret = 'atlas-test-secret-key-2026';
  const now = 1_700_000_000_000;
  const token = issueSignedSessionToken(secret, 'user-bob', 60, now);

  assert.deepEqual(verifySignedSessionToken(secret, token, now + 59_000), { valid: true, sub: 'user-bob' });
  assert.deepEqual(verifySignedSessionToken(secret, token, now + 60_000), { valid: false });
});

test('isExplicitNoAuth() and validateStartupSecrets() enforce fail-closed startup and explicit no-auth', async () => {
  const { isExplicitNoAuth, isValidAtlasSecret, validateStartupSecrets } = await import('../server/gate/authSession.ts');
  assert.equal(isExplicitNoAuth({}), false);
  assert.equal(isExplicitNoAuth({ ATLAS_NO_AUTH: 'false' }), false);
  assert.equal(isExplicitNoAuth({ ATLAS_NO_AUTH: 'yes' }), false);
  assert.equal(isExplicitNoAuth({ ATLAS_NO_AUTH: 'true' }), true);
  assert.equal(isExplicitNoAuth({ ATLAS_NO_AUTH: '1' }), true);

  assert.equal(isValidAtlasSecret(''), false);
  assert.equal(isValidAtlasSecret('short-key'), false);
  assert.equal(isValidAtlasSecret('change-me-super-long-key-123456'), false);
  assert.equal(isValidAtlasSecret('prod-valid-secret-1234'), true);

  assert.throws(() => validateStartupSecrets({}, { noAuth: false, enableS3: true }), /ATLAS_SAVE_KEY/);
  assert.throws(
    () =>
      validateStartupSecrets(
        { ATLAS_SAVE_KEY: 'prod-save-secret-1234', ATLAS_AGENT_API_KEY: 'prod-agent-secret-1234' },
        { noAuth: false, enableS3: true }
      ),
    /ATLAS_S3_SECRET_KEY/
  );

  const okNoSession = validateStartupSecrets(
    {
      ATLAS_SAVE_KEY: 'prod-save-secret-1234',
      ATLAS_AGENT_API_KEY: 'prod-agent-secret-1234',
      ATLAS_S3_SECRET_KEY: 'prod-s3-secret-123456',
    },
    { noAuth: false, enableS3: true }
  );
  assert.ok(okNoSession.warnings.some((w) => w.includes('ATLAS_SESSION_SECRET')));

  const noAuthRes = validateStartupSecrets({}, { noAuth: true, enableS3: true });
  assert.ok(noAuthRes.warnings.some((w) => w.includes('RUNNING IN EXPLICIT NO-AUTH MODE')));
});
