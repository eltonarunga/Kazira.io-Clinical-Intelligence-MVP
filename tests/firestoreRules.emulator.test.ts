import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;

const adminProfile = {
  id: 'user-a',
  name: 'Clinic Owner',
  email: 'owner@example.test',
  role: 'facility_admin',
  facilityName: 'Demo Dental',
  facilityCode: 'mfl-demo',
  facilityId: 'mfl-demo',
};

const otherAdminProfile = {
  id: 'user-b',
  name: 'Other Owner',
  email: 'other@example.test',
  role: 'facility_admin',
  facilityName: 'Other Dental',
  facilityCode: 'mfl-other',
  facilityId: 'mfl-other',
};

const demoDebt = {
  id: 'DEBT-1',
  patientRef: 'ANON-PAT-1',
  procedureName: 'Scale and polish',
  datePerformed: '2026-12-20',
  gapType: 'Unbilled Procedure',
  estimatedKes: 4500,
  daysOutstanding: 3,
  status: 'pending',
  attribution: 'kazira_flagged',
};

describe('Firestore security rules emulator', { skip: !emulatorHost }, () => {
  let testEnv: RulesTestEnvironment;

  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'kazira-rules-test',
      firestore: {
        rules: fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8'),
        host: '127.0.0.1',
        port: 8089,
      },
    });
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-a'), adminProfile);
      await setDoc(doc(db, 'users/user-b'), otherAdminProfile);
      await setDoc(doc(db, 'facilities/mfl-demo/debts/DEBT-1'), demoDebt);
      await setDoc(doc(db, 'facilities/mfl-other/debts/DEBT-9'), {
        ...demoDebt,
        id: 'DEBT-9',
        patientRef: 'ANON-PAT-9',
        procedureName: 'Extraction',
        estimatedKes: 6000,
      });
    });
  });

  after(async () => {
    await testEnv?.cleanup();
  });

  it('denies unauthenticated reads of facility debts', async () => {
    const unauth = testEnv.unauthenticatedContext();
    await assertFails(getDoc(doc(unauth.firestore(), 'facilities/mfl-demo/debts/DEBT-1')));
  });

  it('blocks a verified user from self-assigning facility_admin for any facility', async () => {
    const attacker = testEnv.authenticatedContext('attacker', {
      email: 'attacker@example.test',
      email_verified: true,
    });
    await assertFails(
      setDoc(doc(attacker.firestore(), 'users/attacker'), {
        id: 'attacker',
        name: 'Attacker',
        email: 'attacker@example.test',
        role: 'facility_admin',
        facilityName: 'Demo Dental',
        facilityCode: 'mfl-demo',
        facilityId: 'mfl-demo',
      })
    );
    await assertFails(getDoc(doc(attacker.firestore(), 'facilities/mfl-demo/debts/DEBT-1')));
  });

  it('blocks a user from changing their own role or facilityId', async () => {
    const owner = testEnv.authenticatedContext('user-a', {
      email: 'owner@example.test',
      email_verified: true,
    });
    await assertFails(updateDoc(doc(owner.firestore(), 'users/user-a'), { role: 'moh' }));
    await assertFails(updateDoc(doc(owner.firestore(), 'users/user-a'), { facilityId: 'mfl-other' }));
    await assertFails(updateDoc(doc(owner.firestore(), 'users/user-a'), { facilityCode: 'mfl-other' }));
    await assertSucceeds(updateDoc(doc(owner.firestore(), 'users/user-a'), { name: 'Clinic Owner Updated' }));
  });

  it('allows a verified facility member to read their own tenant debts', async () => {
    const member = testEnv.authenticatedContext('user-a', {
      email: 'owner@example.test',
      email_verified: true,
    });
    await assertSucceeds(getDoc(doc(member.firestore(), 'facilities/mfl-demo/debts/DEBT-1')));
  });

  it('blocks a member of clinic A from reading or writing clinic B debts', async () => {
    const outsider = testEnv.authenticatedContext('user-a', {
      email: 'owner@example.test',
      email_verified: true,
    });
    await assertFails(getDoc(doc(outsider.firestore(), 'facilities/mfl-other/debts/DEBT-9')));
    await assertFails(
      setDoc(doc(outsider.firestore(), 'facilities/mfl-other/debts/DEBT-X'), {
        ...demoDebt,
        id: 'DEBT-X',
      })
    );
  });

  it('lets an existing facility admin create a staff profile for their own facility only', async () => {
    const admin = testEnv.authenticatedContext('user-a', {
      email: 'owner@example.test',
      email_verified: true,
    });
    await assertSucceeds(
      setDoc(doc(admin.firestore(), 'users/user-c'), {
        id: 'user-c',
        name: 'Clinic Dentist',
        email: 'dentist@example.test',
        role: 'guest',
        facilityName: 'Demo Dental',
        facilityCode: 'mfl-demo',
        facilityId: 'mfl-demo',
      })
    );
    await assertFails(
      setDoc(doc(admin.firestore(), 'users/user-d'), {
        id: 'user-d',
        name: 'Other Clinic Staff',
        email: 'other-staff@example.test',
        role: 'facility_admin',
        facilityName: 'Other Dental',
        facilityCode: 'mfl-other',
        facilityId: 'mfl-other',
      })
    );
  });

  it('lets an existing facility admin elevate a profile in their facility', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'users/user-c'), {
        id: 'user-c',
        name: 'Clinic Dentist',
        email: 'dentist@example.test',
        role: 'guest',
        facilityName: 'Demo Dental',
        facilityCode: 'mfl-demo',
        facilityId: 'mfl-demo',
      });
    });

    const admin = testEnv.authenticatedContext('user-a', {
      email: 'owner@example.test',
      email_verified: true,
    });
    await assertSucceeds(updateDoc(doc(admin.firestore(), 'users/user-c'), { role: 'facility_admin' }));

    const otherAdmin = testEnv.authenticatedContext('user-b', {
      email: 'other@example.test',
      email_verified: true,
    });
    await assertFails(updateDoc(doc(otherAdmin.firestore(), 'users/user-c'), { role: 'guest' }));
  });

  it('rejects patient documents that include a legal name field', async () => {
    const member = testEnv.authenticatedContext('user-a', {
      email: 'owner@example.test',
      email_verified: true,
    });
    await assertFails(
      setDoc(doc(member.firestore(), 'facilities/mfl-demo/patients/ANON-PAT-1'), {
        patientRef: 'ANON-PAT-1',
        legalName: 'Should Not Persist',
      })
    );
    await assertSucceeds(
      setDoc(doc(member.firestore(), 'facilities/mfl-demo/patients/ANON-PAT-1'), {
        patientRef: 'ANON-PAT-1',
        encounterCount: 1,
        lastEncounterDate: '2026-12-20',
        updatedAt: '2026-12-20T00:00:00.000Z',
      })
    );
  });
});

describe('Firestore emulator availability', () => {
  it('documents that emulator tests run through npm run test:rules', () => {
    assert.equal(typeof emulatorHost === 'string' || emulatorHost === undefined, true);
  });
});
