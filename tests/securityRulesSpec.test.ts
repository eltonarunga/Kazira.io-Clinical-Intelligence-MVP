import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  validateRecoveryEntry,
  validateBaselineConfig,
  validateFacilityMemberPatch,
  validateProfileUpdate,
  MAX_BATCH_SIZE,
  MAX_KES_AMOUNT,
} from '../utils/validation.ts';
import { Store } from '../server/store.ts';

const ROOT = process.cwd();
const RULES_PATH = path.join(ROOT, 'firestore.rules');
const BLUEPRINT_PATH = path.join(ROOT, 'firebase-blueprint.json');

const tmpDirs: string[] = [];

function createTempStore(): Store {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kazira-spec-test-'));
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

describe('Firestore Security Rules Static Invariants', () => {
  const rules = fs.readFileSync(RULES_PATH, 'utf8');
  const blueprint = JSON.parse(fs.readFileSync(BLUEPRINT_PATH, 'utf8')) as {
    firestore: Record<string, { schema: string }>;
  };

  it('uses rules_version 2 and enforces default-deny catch-all', () => {
    assert.match(rules, /rules_version\s*=\s*'2';/);
    assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  });

  it('forbids client writes and listing on /supervisors/{userId}', () => {
    const match = rules.match(/match \/supervisors\/\{userId\}\s*\{([^}]+)\}/);
    assert.ok(match, 'Expected /supervisors/{userId} match block');
    assert.match(match[1], /allow get:\s*if isOwner\(userId\);/);
    assert.match(match[1], /allow list, create, update, delete:\s*if false;/);
  });

  it('derives supervisory authority only from /supervisors, never from /users/{uid}.role', () => {
    const supFn = rules.match(/function isSupervisory\(\)\s*\{([^}]+)\}/);
    assert.ok(supFn, 'Expected isSupervisory() helper');
    assert.match(supFn[1], /isEmailVerified\(\)/);
    assert.match(supFn[1], /\/supervisors\/\$\(request\.auth\.uid\)/);
    assert.doesNotMatch(supFn[1], /getUserData\(\)/);
  });

  it('blocks self-assignment of role or facility and keeps role/email/id/facility immutable on self-update', () => {
    const createFn = rules.match(/function isValidAdminCreatedUser\(userId\)\s*\{([\s\S]*?)\n    \}/);
    assert.ok(createFn, 'Expected isValidAdminCreatedUser()');
    assert.match(createFn[1], /isClinicProfileRole\(data\.role\)/);
    assert.match(rules, /allow create: if isEmailVerified\(\) &&\s*isValidAdminCreatedUser\(userId\) &&\s*isFacilityAdmin\(profileFacilityId\(incoming\(\)\)\);/);
    assert.doesNotMatch(rules, /allow create: if isEmailVerified\(\) && isOwner\(userId\)/);

    const updateFn = rules.match(/function isValidUserSelfUpdate\(\)\s*\{([\s\S]*?)\n    \}/);
    assert.ok(updateFn, 'Expected isValidUserSelfUpdate()');
    for (const immutableField of ['id', 'role', 'email', 'facilityCode']) {
      assert.match(updateFn[1], new RegExp(`incoming\\(\\)\\.${immutableField} == existing\\(\\)\\.${immutableField}`));
    }
    assert.match(updateFn[1], /incoming\(\)\.facilityId == existing\(\)\.facilityId/);
  });

  it('keeps /auditLogs append-only and /test/connection read-only get', () => {
    const auditMatch = rules.match(/match \/auditLogs\/\{logId\}\s*\{([^}]+)\}/);
    assert.ok(auditMatch, 'Expected /auditLogs/{logId} match block');
    assert.match(auditMatch[1], /allow update, delete:\s*if false;/);

    const testMatch = rules.match(/match \/test\/connection\s*\{([^}]+)\}/);
    assert.ok(testMatch, 'Expected /test/connection match block');
    assert.match(testMatch[1], /allow get:\s*if isSignedIn\(\);/);
    assert.match(testMatch[1], /allow list, write:\s*if false;/);
  });

  it('declares match blocks covering every collection path in firebase-blueprint.json', () => {
    for (const collectionPath of Object.keys(blueprint.firestore)) {
      const segments = collectionPath.split('/').filter(Boolean);
      const tail = segments.slice(-2).join('/');
      assert.ok(
        rules.includes(`match /${tail}`) || rules.includes(`match /${segments[segments.length - 1]}`),
        `Missing firestore.rules match for blueprint path ${collectionPath}`
      );
    }
  });
});

describe('Additional Validation & Profile Update Edge Cases', () => {
  it('validates recovery entries and rejects negative or excessive KES values', () => {
    const valid = validateRecoveryEntry({
      id: 'REC-100',
      debtItemId: 'DEBT-100',
      patientRef: 'PT-HASH-01',
      procedureName: 'CBC Lab',
      detectedKes: 1200,
      actionedKes: 1200,
      collectedKes: 1200,
      attribution: 'kazira_flagged',
      date: '2026-12-20',
      status: 'collected',
    });
    assert.equal(valid.ok, true);

    const bad = validateRecoveryEntry({
      id: 'REC-BAD',
      debtItemId: 'DEBT-100',
      patientRef: 'PT-HASH-01',
      procedureName: 'CBC Lab',
      detectedKes: MAX_KES_AMOUNT + 1,
      actionedKes: -10,
      collectedKes: 0,
      attribution: 'kazira_flagged',
      date: '2026-12-20',
      status: 'collected',
    });
    assert.equal(bad.ok, false);
    assert.equal(MAX_BATCH_SIZE, 200);
  });

  it('validates baseline configuration bounds and rejects invalid week counts', () => {
    const valid = validateBaselineConfig({
      startDate: '2026-09-01',
      endDate: '2026-12-01',
      baselineWeeks: 12,
      preKaziraLeakageRateKes: 150000,
    });
    assert.equal(valid.ok, true);

    const invalid = validateBaselineConfig({
      baselineWeeks: 0,
      preKaziraLeakageRateKes: -500,
    });
    assert.equal(invalid.ok, false);
  });

  it('validates member patches and profile updates strictly', () => {
    assert.equal(validateFacilityMemberPatch({ role: 'billing_officer', status: 'active' }).ok, true);
    assert.equal(validateFacilityMemberPatch({ role: 'moh' }).ok, false);
    assert.equal(validateFacilityMemberPatch({ status: 'deleted' }).ok, false);

    assert.equal(validateProfileUpdate({ name: 'Dr. Jane Ochieng', phone: '+254712345678' }).ok, true);
    assert.equal(validateProfileUpdate({ phone: 'not-a-phone' }).ok, false);
  });

  it('updates user self profile and regenerates monogram without altering role or facility', () => {
    const store = createTempStore();
    const uid = `spec-user-${Date.now()}`;
    store.addRegisteredProfile({
      id: uid,
      name: 'Alice Kamau',
      title: 'Administrator',
      email: `${uid}@example.co.ke`,
      role: 'facility_admin',
      facilityName: 'Spec Clinic',
      facilityCode: 'MFL #SPEC-01',
      facilityType: 'private',
      avatarMonogram: 'AK',
      avatarColor: 'bg-primary text-white',
      permissions: ['all'],
    });

    const updated = store.updateUserSelfProfile(uid, {
      name: 'Dr. Grace Njeri',
      title: 'Medical Superintendent',
      department: 'Executive',
      phone: '+254722111222',
    });
    assert.ok(updated);
    assert.equal(updated.name, 'Dr. Grace Njeri');
    assert.equal(updated.avatarMonogram, 'GN');
    assert.equal(updated.role, 'facility_admin');
    assert.equal(updated.department, 'Executive');
  });
});
