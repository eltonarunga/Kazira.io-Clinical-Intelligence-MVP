import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate port')));
        return;
      }
      srv.close(() => resolve(addr.port));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
    } catch {
      // keep polling until server binds
    }
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/api/health`);
}

let serverProc: ChildProcess | null = null;
let tempDir = '';
let baseUrl = '';
let guestToken = '';

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kazira-api-int-'));
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;
  const tsxBin = path.join(process.cwd(), 'node_modules', '.bin', 'tsx');

  serverProc = spawn(tsxBin, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      AUTH_SECRET: crypto.randomBytes(32).toString('hex'),
      CRON_SECRET: 'test-cron-secret-value-32chars!!',
      KAZIRA_DATA_DIR: tempDir,
      GEMINI_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  await waitForHealth(baseUrl);
});

after(async () => {
  if (serverProc && !serverProc.killed) {
    serverProc.kill('SIGTERM');
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        serverProc?.kill('SIGKILL');
        resolve();
      }, 3_000);
      serverProc?.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  if (tempDir) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
});

describe('Express API Integration & Security Middleware', () => {
  it('returns security headers, X-Request-Id, and hides X-Powered-By on /api/health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.ok(res.headers.get('x-request-id'));
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('content-security-policy'));

    const body = (await res.json()) as { status: string; version: string };
    assert.equal(body.status, 'ok');
    assert.equal(body.version, '2.15.0');
  });

  it('returns structured JSON 404 for unknown /api/* routes', async () => {
    const res = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(res.status, 404);
    const body = (await res.json()) as { code?: string; error?: string };
    assert.equal(body.code, 'NOT_FOUND');
  });

  it('blocks anonymous access to protected tenant, profile, and RBAC routes (401)', async () => {
    const protectedPaths = [
      '/api/system/status',
      '/api/debts',
      '/api/claims',
      '/api/auth/profile',
      '/api/auth/profiles',
      '/api/facility/members',
    ];
    for (const p of protectedPaths) {
      const res = await fetch(`${baseUrl}${p}`);
      assert.equal(res.status, 401, `Expected 401 on anonymous GET ${p}, got ${res.status}`);
    }
  });

  it('issues guest v2 token bound to MFL #DEMO-01 and restricts privileged routes (403)', async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isGuest: true }),
    });
    assert.equal(loginRes.status, 200);
    const loginBody = (await loginRes.json()) as { success: boolean; token: string };
    assert.equal(loginBody.success, true);
    assert.equal(loginBody.token.split('.').length, 2);
    guestToken = loginBody.token;

    const statusRes = await fetch(`${baseUrl}/api/system/status`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    assert.equal(statusRes.status, 200);

    for (const forbiddenPath of ['/api/auth/profile', '/api/auth/profiles', '/api/facility/members']) {
      const res = await fetch(`${baseUrl}${forbiddenPath}`, {
        headers: { Authorization: `Bearer ${guestToken}` },
      });
      assert.equal(res.status, 403, `Expected 403 for guest on ${forbiddenPath}, got ${res.status}`);
    }
  });

  it('supports pagination, input validation, batch limits, and optimistic concurrency (409)', async () => {
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${guestToken}`,
    };

    const pageRes = await fetch(`${baseUrl}/api/debts?limit=2&offset=0`, { headers: authHeaders });
    assert.equal(pageRes.status, 200);
    const pageBody = (await pageRes.json()) as { debts: unknown[]; total: number; hasMore: boolean };
    assert.equal(pageBody.debts.length, 2);
    assert.ok(pageBody.total > 2);
    assert.equal(pageBody.hasMore, true);

    const invalidRes = await fetch(`${baseUrl}/api/debts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ id: 'BAD-AMT-1', procedureName: 'Test', estimatedKes: -100 }),
    });
    assert.equal(invalidRes.status, 400);

    const debtId = `INT-${Date.now().toString(36).toUpperCase()}`;
    const createRes = await fetch(`${baseUrl}/api/debts`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        id: debtId,
        patientRef: 'ANON-INT-1',
        procedureName: 'Integration Ultrasound',
        datePerformed: '2026-12-28',
        gapType: 'Unbilled Scan',
        estimatedKes: 4500,
        daysOutstanding: 2,
        status: 'pending',
        attribution: 'manually_identified',
      }),
    });
    assert.ok(createRes.status === 200 || createRes.status === 201);
    const created = (await createRes.json()) as { debt: { version: number } };
    assert.equal(created.debt.version, 1);

    const updateRes = await fetch(`${baseUrl}/api/debts/${debtId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ status: 'collected', amountCollectedKes: 4500, expectedVersion: 1 }),
    });
    assert.equal(updateRes.status, 200);
    const updated = (await updateRes.json()) as { debt: { version: number } };
    assert.equal(updated.debt.version, 2);

    const staleRes = await fetch(`${baseUrl}/api/debts/${debtId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ status: 'dismissed', expectedVersion: 1 }),
    });
    assert.equal(staleRes.status, 409);
    const staleBody = (await staleRes.json()) as { code?: string };
    assert.equal(staleBody.code, 'VERSION_CONFLICT');

    const tooManyItems = Array.from({ length: 201 }, (_, i) => ({
      id: `OVER-${i}`,
      procedureName: 'Bulk',
      estimatedKes: 100,
    }));
    const batchRes = await fetch(`${baseUrl}/api/debts/batch`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ items: tooManyItems }),
    });
    assert.equal(batchRes.status, 400);
  });

  it('runs the weekly report job idempotently when CRON_SECRET is valid', async () => {
    const unauthorized = await fetch(`${baseUrl}/api/jobs/weekly-reports`, { method: 'POST' });
    assert.equal(unauthorized.status, 401);

    const first = await fetch(`${baseUrl}/api/jobs/weekly-reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Cron-Secret': 'test-cron-secret-value-32chars!!',
      },
      body: JSON.stringify({ includeGuest: true, weekId: '2026-W52' }),
    });
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as { generated: number; skipped: number; weekId: string };
    assert.equal(firstBody.weekId, '2026-W52');
    assert.ok(firstBody.generated >= 1);

    const second = await fetch(`${baseUrl}/api/jobs/weekly-reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Cron-Secret': 'test-cron-secret-value-32chars!!',
      },
      body: JSON.stringify({ includeGuest: true, weekId: '2026-W52' }),
    });
    assert.equal(second.status, 200);
    const secondBody = (await second.json()) as { generated: number; skipped: number };
    assert.equal(secondBody.generated, 0);
    assert.ok(secondBody.skipped >= 1);
  });
});
