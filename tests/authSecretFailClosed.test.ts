import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { resolveSessionSecret } from '../server/env';

describe('AUTH_SECRET fail-closed policy', () => {
  it('accepts a 32+ character AUTH_SECRET from the environment', () => {
    const secret = 'a'.repeat(32);
    const resolved = resolveSessionSecret({ AUTH_SECRET: secret, NODE_ENV: 'production' }, true);
    assert.equal(resolved.source, 'env');
    assert.equal(resolved.secret, secret);
  });

  it('refuses a missing or short AUTH_SECRET outside the test runtime', () => {
    assert.throws(
      () => resolveSessionSecret({ NODE_ENV: 'production' }, true),
      /AUTH_SECRET is missing/
    );
    assert.throws(
      () => resolveSessionSecret({ AUTH_SECRET: 'too-short', NODE_ENV: 'development' }, false),
      /shorter than 32/
    );
  });

  it('refuses to boot the production server without AUTH_SECRET', async () => {
    const tsxBin = path.join(process.cwd(), 'node_modules', '.bin', 'tsx');
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.NODE_TEST_WORKER_ID;
    const child = spawn(tsxBin, ['server.ts'], {
      cwd: process.cwd(),
      env: {
        ...childEnv,
        NODE_ENV: 'production',
        AUTH_SECRET: '',
        PORT: '3999',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const exitCode: number = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Production server did not exit after missing AUTH_SECRET'));
      }, 10_000);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code ?? 1);
      });
    });

    assert.notEqual(exitCode, 0);
  });
});
