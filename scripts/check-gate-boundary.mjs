#!/usr/bin/env node
// Strict mechanical gate/feature boundary check for atlas-hybrid-canvas.
import fs from 'node:fs';
import path from 'node:path';

const checks = [
  { file: 'server/routes/agentRoutes.ts', forbidden: [/\btimingSafeEqual\b/, /\bverifyTimingSafeKey\b/, /\bcheckProxyRateLimit\b/, /\bRetry-After\b/, /\bnoAuth\b/] },
  { file: 'server/routes/roomRoutes.ts', forbidden: [/\btimingSafeEqual\b/, /\bverifyTimingSafeKey\b/, /\bcheckProxyRateLimit\b/, /\bRetry-After\b/, /\bnoAuth\b/] },
  { file: 'server/roomServer.ts', forbidden: [/process\.env\.ATLAS_CORS_ALLOWED_ORIGINS/, /process\.env\.ATLAS_TRUST_PROXY/, /process\.env\.ATLAS_TRUSTED_PROXIES/, /\bparseCookieValue\b/] },
  { file: 'server/routes/storageRoutes.ts', forbidden: [/\bcheckRateLimit\b/, /\bverifyClientAuth\b/, /\bverifyAdminAuth\b/, /\bverifyDownloadKey\b/, /\bRetry-After\b/] },
  { file: 'server/server.ts', forbidden: [/\b__atlas_no_auth__\b/, /\bcreateSessionAuthFailureGuard\b/] },
];

const violations = [];
for (const { file, forbidden } of checks) {
  const lines = fs.readFileSync(path.join(process.cwd(), file), 'utf8').split(/\r?\n/);
  lines.forEach((line, idx) => {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*')) return;
    for (const re of forbidden) {
      if (re.test(line)) violations.push(`${file}:${idx + 1} matches ${re}`);
    }
  });
}
if (violations.length > 0) {
  console.error('✗ Gate boundary violation outside server/gate/:');
  for (const v of violations) console.error('  -', v);
  process.exit(1);
}
console.log('✓ atlas-hybrid-canvas strict gate/feature boundary check passed (0 violations).');
