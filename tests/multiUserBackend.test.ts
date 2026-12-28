import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeFacilityId,
  validateDebtItem,
  validateDebtPatch,
  validateFacilityMemberInput,
  validatePaginationParams,
  validateProfileUpdate,
  validateShaClaim,
} from '../utils/validation';
import { generateSessionToken, verifySessionToken, sanitizePayload } from '../server/security';
import { Store, ConflictError, paginateItems } from '../server/store';
import type { UserProfile, DebtItem } from '../types';

const tmpDirs: string[] = [];

function createTempStore(): Store {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kazira-store-test-'));
  tmpDirs.push(dir);
  return new Store({ dataDir: dir, disableFirestoreSync: true });
}

after(() => {
  for (const dir of tmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe('Shared Validation & Canonical Tenant IDs', () => {
  it('normalizes facility codes consistently without losing compatibility', () => {
    assert.equal(normalizeFacilityId('MFL #14920'), 'MFL__14920');
    assert.equal(normalizeFacilityId('MFL #DEMO-01'), 'MFL__DEMO-01');
    assert.equal(normalizeFacilityId('   '), 'MFL__UNASSIGNED');
    assert.equal(normalizeFacilityId(null), 'MFL__UNASSIGNED');
  });

  it('rejects invalid debt payloads and accepts valid ones', () => {
    assert.equal(validateDebtItem(null).ok, false);
    assert.equal(
      validateDebtItem({
        id: 'bad id with spaces!',
        procedureName: 'X-Ray',
        estimatedKes: 1200,
      }).ok,
      false
    );
    assert.equal(
      validateDebtItem({
        id: 'DEBT-100',
        procedureName: 'Lab Panel',
        datePerformed: '2026-12-01',
        estimatedKes: -500,
        status: 'pending',
        attribution: 'kazira_flagged',
      }).ok,
      false
    );
    assert.equal(
      validateDebtItem({
        id: 'DEBT-101',
        procedureName: 'Lab Panel',
        datePerformed: '2026-12-01',
        estimatedKes: 3500,
        status: 'invalid_status',
        attribution: 'kazira_flagged',
      }).ok,
      false
    );

    const valid = validateDebtItem({
      id: 'DEBT-102',
      patientRef: 'PAT-ANON-901',
      procedureName: 'Ultrasound Obstetric',
      datePerformed: '2026-12-10',
      gapType: 'Unbilled Imaging',
      estimatedKes: 4500,
      daysOutstanding: 7,
      status: 'pending',
      attribution: 'kazira_flagged',
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.value?.estimatedKes, 4500);
  });

  it('validates SHA claims, debt patches, profile updates, team members, and pagination', () => {
    assert.equal(
      validateShaClaim({
        id: 'SHA-1',
        diagnosis: 'Acute pneumonia',
        originalAmount: 18000,
        cappedAmount: 15000,
        status: 'Action Required',
      }).ok,
      true
    );
    assert.equal(
      validateShaClaim({
        id: 'SHA-2',
        diagnosis: 'Test',
        status: 'InvalidStatus',
      }).ok,
      false
    );

    const patch = validateDebtPatch({ status: 'collected', expectedVersion: 2 });
    assert.equal(patch.ok, true);
    assert.equal(patch.value?.expectedVersion, 2);

    assert.equal(validateProfileUpdate({}).ok, false);
    assert.equal(validateProfileUpdate({ phone: 'not-a-phone' }).ok, false);
    assert.equal(
      validateProfileUpdate({ name: 'Dr. Wanjiku', phone: '+254 712 345 678' }).ok,
      true
    );

    assert.equal(
      validateFacilityMemberInput({
        name: 'Jane Otieno',
        email: 'jane@clinic.co.ke',
        role: 'billing_officer',
      }).ok,
      true
    );
    assert.equal(
      validateFacilityMemberInput({
        name: 'Bad Role',
        email: 'bad@clinic.co.ke',
        role: 'moh',
      }).ok,
      false
    );

    const page = validatePaginationParams('500', '-10', 100, 200);
    assert.equal(page.limit, 200);
    assert.equal(page.offset, 0);
  });
});

describe('Security Hardening v2 Tokens & Sanitization', () => {
  it('supports colons in userId and rejects tampered JSON v2 payloads', () => {
    const token = generateSessionToken('google:uid:123', 'facility_admin', 'MFL #20455');
    const verified = verifySessionToken(token);
    assert.equal(verified.valid, true);
    assert.equal(verified.userId, 'google:uid:123');
    assert.equal(verified.role, 'facility_admin');
    assert.equal(verified.facilityCode, 'MFL #20455');
    assert.equal(verified.facilityId, 'MFL__20455');
    assert.ok(verified.jti);

    // Tamper payload without valid signature
    const [payloadB64, sigB64] = token.split('.');
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    parsed.role = 'moh';
    const tampered = `${Buffer.from(JSON.stringify(parsed)).toString('base64url')}.${sigB64}`;
    assert.equal(verifySessionToken(tampered).valid, false);
  });

  it('strips prototype pollution keys in sanitizePayload', () => {
    const raw = JSON.parse('{"safe":"ok","__proto__":{"polluted":true},"constructor":{"bad":1}}');
    const cleaned = sanitizePayload(raw) as Record<string, unknown>;
    assert.equal(cleaned.safe, 'ok');
    assert.equal(Object.prototype.hasOwnProperty.call(cleaned, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(cleaned, 'constructor'), false);
    assert.equal(({} as any).polluted, undefined);
  });
});

describe('Multi-User Store Isolation, Concurrency & Team RBAC', () => {
  const makeProfile = (overrides: Partial<UserProfile>): UserProfile => ({
    id: 'uid-admin-1',
    name: 'Dr. Amina Hassan',
    title: 'Facility Admin',
    email: 'amina@hospital.co.ke',
    role: 'facility_admin',
    facilityName: 'Coastal Care Hospital',
    facilityCode: 'MFL #30101',
    facilityType: 'private',
    avatarMonogram: 'AH',
    permissions: ['Full Revenue Cycle Management'],
    ...overrides,
  });

  it('preserves multiple registered users belonging to the same facility', () => {
    const store = createTempStore();
    store.addRegisteredProfile(makeProfile({ id: 'u1', email: 'u1@hospital.co.ke' }));
    store.addRegisteredProfile(makeProfile({ id: 'u2', email: 'u2@hospital.co.ke', name: 'Dr. Brian K.' }));
    const all = store.getRegisteredProfiles();
    assert.equal(all.length, 2);
    assert.ok(all.some(p => p.id === 'u1'));
    assert.ok(all.some(p => p.id === 'u2'));
  });

  it('blocks hijacking an already-registered facility MFL code with ConflictError (409)', () => {
    const store = createTempStore();
    const first = store.registerFacilityAtomic(makeProfile({ id: 'owner-1', email: 'owner@clinic.co.ke' }));
    assert.equal(first.facility.adminUserId, 'owner-1');

    assert.throws(
      () =>
        store.registerFacilityAtomic(
          makeProfile({ id: 'attacker-2', email: 'intruder@other.co.ke' })
        ),
      (err: unknown) => err instanceof ConflictError && err.code === 'FACILITY_ALREADY_REGISTERED'
    );

    // Protect last active facility_admin from removal or demotion
    assert.throws(
      () => store.removeFacilityMember('MFL #30101', 'owner-1'),
      (err: unknown) => err instanceof ConflictError && err.code === 'LAST_ADMIN_PROTECTED'
    );
    assert.throws(
      () => store.updateFacilityMember('MFL #30101', 'owner-1', { status: 'suspended' }),
      (err: unknown) => err instanceof ConflictError && err.code === 'LAST_ADMIN_PROTECTED'
    );

    // Invited colleague can be added, updated, and removed cleanly
    const member = store.addFacilityMember(
      'MFL #30101',
      { name: 'Samuel Mwangi', email: 'samuel@clinic.co.ke', role: 'billing_officer' },
      'owner-1'
    );
    assert.equal(member.status, 'invited');
    const updated = store.updateFacilityMember('MFL #30101', member.id, { status: 'active', role: 'clinician' });
    assert.equal(updated?.role, 'clinician');
    assert.equal(store.removeFacilityMember('MFL #30101', member.id), true);
  });

  it('enforces optimistic concurrency, deduplicates batch imports, and paginates results', () => {
    const store = createTempStore();
    const baseDebt: DebtItem = {
      id: 'D-001',
      patientRef: 'PAT-ANON-1',
      procedureName: 'CT Scan Head',
      datePerformed: '2026-12-10',
      gapType: 'Unbilled Radiology',
      estimatedKes: 12000,
      daysOutstanding: 3,
      status: 'pending',
      attribution: 'kazira_flagged',
    };

    const batch1 = store.addDebtsBatch([baseDebt, baseDebt], false, 'MFL #30101', {
      userId: 'u1',
      role: 'facility_admin',
    });
    assert.equal(batch1.length, 1);

    const updated = store.updateDebt(
      'D-001',
      { status: 'escalated' },
      false,
      'MFL #30101',
      { expectedVersion: 1, actor: { userId: 'u1', role: 'facility_admin' } }
    );
    assert.equal(updated?.version, 2);
    assert.equal(updated?.updatedBy, 'u1');

    // Stale version fails closed with 409 ConflictError
    assert.throws(
      () =>
        store.updateDebt('D-001', { status: 'collected' }, false, 'MFL #30101', {
          expectedVersion: 1,
        }),
      (err: unknown) => err instanceof ConflictError && err.code === 'VERSION_CONFLICT'
    );

    const page = paginateItems([1, 2, 3, 4, 5], 2, 2);
    assert.deepEqual(page, { items: [3, 4], total: 5, limit: 2, offset: 2, hasMore: true });
  });
});
