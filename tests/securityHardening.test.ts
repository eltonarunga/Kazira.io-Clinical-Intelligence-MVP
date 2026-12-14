import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PROFILES, DEFAULT_PROFILE, GUEST_PROFILE } from '../constants/profiles';
import { generateSessionToken, verifySessionToken } from '../server/security';

describe('Security Hardening & Repo Hygiene', () => {
  it('assigns least-privilege guest role to GUEST_PROFILE and excludes personal emails', () => {
    assert.equal(GUEST_PROFILE.id, 'user-guest-auditor');
    assert.equal(GUEST_PROFILE.role, 'guest');
    assert.equal(GUEST_PROFILE.isGuest, true);
    assert.equal(GUEST_PROFILE.facilityCode, 'MFL #DEMO-01');
    assert.equal(DEFAULT_PROFILE.role, 'facility_admin');

    const hasPersonalGmail = PROFILES.some(p => p.email.toLowerCase().endsWith('@gmail.com'));
    assert.equal(hasPersonalGmail, false);
  });

  it('rejects tampered or forged HMAC session tokens', () => {
    const validToken = generateSessionToken('guest-sandbox', 'guest', 'MFL #DEMO-01');
    const verified = verifySessionToken(validToken);
    assert.equal(verified.valid, true);
    assert.equal(verified.role, 'guest');
    assert.equal(verified.facilityCode, 'MFL #DEMO-01');

    // Attempt role escalation by rewriting base64 payload from guest -> moh without valid signature
    const decoded = Buffer.from(validToken, 'base64').toString('utf-8');
    const forged = Buffer.from(decoded.replace(':guest:', ':moh:')).toString('base64');
    assert.equal(verifySessionToken(forged).valid, false);
    assert.equal(verifySessionToken('not-a-valid-token').valid, false);
  });

  it('ignores runtime data/ and .env* files while keeping .env.example tracked and excludes /api/* from vercel SPA rewrite', () => {
    const gitignore = fs.readFileSync(path.join(process.cwd(), '.gitignore'), 'utf-8');
    assert.match(gitignore, /^data\/$/m);
    assert.match(gitignore, /^\.env\*$/m);
    assert.match(gitignore, /^!\.env\.example$/m);

    const vercelConfig = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf-8'));
    const catchAllRewrite = vercelConfig.rewrites?.[0]?.source || '';
    assert.equal(catchAllRewrite.includes('!api/'), true);
  });
});
