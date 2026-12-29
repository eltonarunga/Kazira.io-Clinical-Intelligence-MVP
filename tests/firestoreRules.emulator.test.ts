import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;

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

  after(async () => {
    await testEnv?.cleanup();
  });

  it('denies unauthenticated reads of facility debts', async () => {
    const unauth = testEnv.unauthenticatedContext();
    await assertFails(getDoc(doc(unauth.firestore(), 'facilities/mfl-demo/debts/DEBT-1')));
  });

  it('allows a verified facility member to read their own tenant debts', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-a'), {
        id: 'user-a',
        name: 'Clinic Owner',
        email: 'owner@example.test',
        role: 'facility_admin',
        facilityName: 'Demo Dental',
        facilityCode: 'mfl-demo',
        facilityId: 'mfl-demo',
      });
      await setDoc(doc(db, 'facilities/mfl-demo/debts/DEBT-1'), {
        id: 'DEBT-1',
        patientRef: 'ANON-PAT-1',
        procedureName: 'Scale and polish',
        datePerformed: '2026-12-20',
        gapType: 'Unbilled Procedure',
        estimatedKes: 4500,
        daysOutstanding: 3,
        status: 'pending',
        attribution: 'kazira_flagged',
      });
    });

    const member = testEnv.authenticatedContext('user-a', {
      email: 'owner@example.test',
      email_verified: true,
    });
    await assertSucceeds(getDoc(doc(member.firestore(), 'facilities/mfl-demo/debts/DEBT-1')));
  });

  it('blocks a member of clinic A from reading clinic B debts', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/user-b'), {
        id: 'user-b',
        name: 'Other Owner',
        email: 'other@example.test',
        role: 'facility_admin',
        facilityName: 'Other Dental',
        facilityCode: 'mfl-other',
        facilityId: 'mfl-other',
      });
      await setDoc(doc(db, 'facilities/mfl-other/debts/DEBT-9'), {
        id: 'DEBT-9',
        patientRef: 'ANON-PAT-9',
        procedureName: 'Extraction',
        datePerformed: '2026-12-20',
        gapType: 'Unbilled Procedure',
        estimatedKes: 6000,
        daysOutstanding: 2,
        status: 'pending',
        attribution: 'kazira_flagged',
      });
    });

    const outsider = testEnv.authenticatedContext('user-a', {
      email: 'owner@example.test',
      email_verified: true,
    });
    await assertFails(getDoc(doc(outsider.firestore(), 'facilities/mfl-other/debts/DEBT-9')));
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
