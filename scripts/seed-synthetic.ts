/**
 * Seeds synthetic clinic data for local development and emulator tests.
 * Never writes production patient records. Refuses to run when NODE_ENV=production.
 */
import { serverStore } from '../server/store';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed synthetic data in production.');
  process.exit(1);
}

const facilityCode = 'MFL #DEMO-NAIROBI-DENTAL';

serverStore.registerFacilityAtomic({
  id: 'synthetic-admin-nairobi-dental',
  name: 'Dr. Synthetic Owner',
  title: 'Clinic Owner',
  email: 'owner.synthetic@example.test',
  role: 'facility_admin',
  facilityName: 'Nairobi Demo Dental Clinic',
  facilityCode,
  facilityType: 'private',
  avatarMonogram: 'SO',
  permissions: ['ledger:write'],
});

serverStore.addDebt(
  {
    id: 'DEBT-SYN-001',
    patientRef: 'ANON-PAT-DENT-1001',
    procedureName: 'Composite Filling (Tooth 16)',
    datePerformed: '2026-12-21',
    gapType: 'Unbilled Procedure',
    estimatedKes: 8500,
    daysOutstanding: 7,
    status: 'pending',
    attribution: 'kazira_flagged',
    department: 'Restorative',
  },
  false,
  facilityCode,
  { userId: 'synthetic-admin-nairobi-dental', role: 'facility_admin' }
);

console.log(`Seeded synthetic facility ${facilityCode} with de-identified findings only.`);
