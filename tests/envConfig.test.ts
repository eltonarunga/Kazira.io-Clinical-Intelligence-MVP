import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseEnvFileContent,
  loadLocalEnvFiles,
  parsePort,
  parseNodeEnv,
  isPlaceholderSecret,
  isBlockedOutboundHost,
  validateExternalUrl,
  resolveSessionSecret,
  resolveFirebaseConfig,
  buildServerEnv,
  getEnvDiagnostics,
  DEFAULT_DHIS2_BASE_URL,
} from '../server/env';

describe('Centralized Server Environment Configuration', () => {
  it('parses .env content with quotes, export prefixes, comments, and CRLF', () => {
    const raw = [
      '# Comment line',
      'PORT=8080 # inline comment',
      'export DHIS2_BASE_URL="https://dhis2.example.org/api/40"',
      "AFRICASTALKING_USERNAME='kazira_prod'",
      'MULTILINE="line1\\nline2"',
      'INVALID-KEY=ignored',
      'EMPTY=',
    ].join('\r\n');

    const parsed = parseEnvFileContent(raw);
    assert.equal(parsed.PORT, '8080');
    assert.equal(parsed.DHIS2_BASE_URL, 'https://dhis2.example.org/api/40');
    assert.equal(parsed.AFRICASTALKING_USERNAME, 'kazira_prod');
    assert.equal(parsed.MULTILINE, 'line1\nline2');
    assert.equal(parsed.EMPTY, '');
    assert.equal(parsed['INVALID-KEY'], undefined);
  });

  it('enforces precedence: existing runtime env > .env.local > .env', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kazira-env-test-'));
    try {
      fs.writeFileSync(path.join(tmpDir, '.env'), 'A=from_env\nB=from_env\nC=from_env\n');
      fs.writeFileSync(path.join(tmpDir, '.env.local'), 'B=from_local\nC=from_local\n');

      const target: Record<string, string | undefined> = { C: 'from_runtime' };
      const loaded = loadLocalEnvFiles(tmpDir, target);

      assert.deepEqual(loaded, ['.env.local', '.env']);
      assert.equal(target.A, 'from_env');
      assert.equal(target.B, 'from_local');
      assert.equal(target.C, 'from_runtime');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates PORT and NODE_ENV strictly with safe defaults', () => {
    assert.equal(parsePort('8080'), 8080);
    assert.equal(parsePort('3000'), 3000);
    assert.equal(parsePort('0'), 3000);
    assert.equal(parsePort('70000'), 3000);
    assert.equal(parsePort('abc'), 3000);
    assert.equal(parsePort('8080abc'), 3000);

    assert.equal(parseNodeEnv('production'), 'production');
    assert.equal(parseNodeEnv('PRODUCTION'), 'production');
    assert.equal(parseNodeEnv('test'), 'test');
    assert.equal(parseNodeEnv('staging'), 'development');
    assert.equal(parseNodeEnv(undefined), 'development');
  });

  it('rejects empty and common placeholder secret values', () => {
    assert.equal(isPlaceholderSecret(undefined), true);
    assert.equal(isPlaceholderSecret('   '), true);
    assert.equal(isPlaceholderSecret('placeholder'), true);
    assert.equal(isPlaceholderSecret('your_api_key_here'), true);
    assert.equal(isPlaceholderSecret('<insert-key>'), true);
    assert.equal(isPlaceholderSecret('kazira-kdpa-sovereign-salt-2026'), true);
    assert.equal(isPlaceholderSecret('real-non-placeholder-token-987654'), false);
  });

  it('blocks loopback, private network, metadata, and invalid outbound URLs', () => {
    const blockedHosts = [
      'localhost',
      '127.0.0.1',
      '169.254.169.254',
      '10.0.0.5',
      '172.16.0.1',
      '192.168.1.10',
      'service.internal',
      '::1',
      'fe80::1',
      'fd00::1',
    ];
    for (const host of blockedHosts) {
      assert.equal(isBlockedOutboundHost(host), true, `Expected ${host} to be blocked`);
    }
    assert.equal(isBlockedOutboundHost('dhis2.health.go.ke'), false);

    const warnings: string[] = [];
    const metadataRes = validateExternalUrl(
      'http://169.254.169.254/latest/meta-data',
      DEFAULT_DHIS2_BASE_URL,
      'DHIS2_BASE_URL',
      false,
      warnings
    );
    assert.equal(metadataRes, DEFAULT_DHIS2_BASE_URL);

    const httpInProd = validateExternalUrl(
      'http://dhis2.health.go.ke/api/33',
      DEFAULT_DHIS2_BASE_URL,
      'DHIS2_BASE_URL',
      true,
      warnings
    );
    assert.equal(httpInProd, DEFAULT_DHIS2_BASE_URL);

    const credUrl = validateExternalUrl(
      'https://admin:secret@dhis2.health.go.ke/api/33',
      DEFAULT_DHIS2_BASE_URL,
      'DHIS2_BASE_URL',
      true,
      warnings
    );
    assert.equal(credUrl, DEFAULT_DHIS2_BASE_URL);

    const validHttps = validateExternalUrl(
      'https://dhis2.health.go.ke/api/40/',
      DEFAULT_DHIS2_BASE_URL,
      'DHIS2_BASE_URL',
      true,
      warnings
    );
    assert.equal(validHttps, 'https://dhis2.health.go.ke/api/40');
    assert.equal(warnings.length, 3);
  });

  it('gives explicit Firebase env vars precedence over firebase-applet-config.json', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kazira-fb-test-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'firebase-applet-config.json'),
        JSON.stringify({ projectId: 'file-proj', firestoreDatabaseId: 'file-db' })
      );

      const fromFile = resolveFirebaseConfig({}, tmpDir);
      assert.equal(fromFile.projectId, 'file-proj');
      assert.equal(fromFile.databaseId, 'file-db');
      assert.equal(fromFile.source, 'config_file');

      const fromEnv = resolveFirebaseConfig(
        { FIREBASE_PROJECT_ID: 'env-proj', FIRESTORE_DATABASE_ID: 'env-db' },
        tmpDir
      );
      assert.equal(fromEnv.projectId, 'env-proj');
      assert.equal(fromEnv.databaseId, 'env-db');
      assert.equal(fromEnv.source, 'env');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('uses a process-local test signing secret and never leaks secrets in diagnostics', () => {
    const first = resolveSessionSecret({ NODE_ENV: 'test' }, false);
    const second = resolveSessionSecret({ NODE_ENV: 'test' }, false);
    assert.equal(first.source, 'test');
    assert.equal(first.secret, second.secret);
    assert.ok(first.secret.length >= 32);

    const fakeAuth = 'super-secret-signing-value-1234567890abcdef';
    const fakeDhis2 = 'dhis2-secret-token-xyz987';
    const fakeFhir = 'fhir-secret-token-abc654';
    const fakeSms = 'sms-secret-key-qwe321';

    const cfg = buildServerEnv({
      NODE_ENV: 'production',
      PORT: '8080',
      AUTH_SECRET: fakeAuth,
      DHIS2_API_TOKEN: fakeDhis2,
      KENYAEMR_FHIR_API_TOKEN: fakeFhir,
      AFRICASTALKING_API_KEY: fakeSms,
    });

    assert.equal(cfg.session.source, 'env');
    assert.equal(cfg.cron.isConfigured, false);
    assert.equal(cfg.dhis2.isConfigured, true);
    assert.equal(cfg.fhir.isConfigured, true);
    assert.equal(cfg.sms.isConfigured, true);

    const serialized = JSON.stringify(getEnvDiagnostics(cfg));
    assert.equal(serialized.includes(fakeAuth), false);
    assert.equal(serialized.includes(fakeDhis2), false);
    assert.equal(serialized.includes(fakeFhir), false);
    assert.equal(serialized.includes(fakeSms), false);
    assert.equal(fs.existsSync(path.join(process.cwd(), 'data', '.session_secret')), false);
  });
});
