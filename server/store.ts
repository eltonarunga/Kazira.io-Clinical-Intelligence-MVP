import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  BaselineConfig,
  DebtItem,
  FacilityMember,
  FacilityMemberRole,
  HealthcareSkillExecutionResult,
  INITIAL_SHA_CLAIMS,
  PaginatedResult,
  RecoveryLogEntry,
  ReportOutput,
  ShaClaim,
  UserProfile,
} from '../types';
import {
  DEFAULT_BASELINE_CONFIG,
  INITIAL_DEBT_ITEMS,
  INITIAL_RECOVERY_ENTRIES,
} from '../constants/sampleDebts';
import { normalizeFacilityId } from '../utils/validation';
import { adminDb, hasFirestoreAdminCredentials, isFirestoreAdminAvailable } from './firebaseAdmin';

export class ConflictError extends Error {
  public readonly status = 409;
  public readonly code: string;

  constructor(message: string, code = 'CONFLICT') {
    super(message);
    this.name = 'ConflictError';
    this.code = code;
  }
}

export interface SyncAuditLog {
  id: string;
  type: 'DHIS2' | 'FHIR' | 'SMS' | 'AI_REPORT' | 'AUTH' | 'TEAM' | 'LEDGER' | 'CLAIM' | 'CONFIG';
  status: 'SUCCESS' | 'WARNING' | 'ERROR';
  summary: string;
  referenceId?: string;
  actorUserId?: string;
  actorRole?: string;
  action?: string;
  entityType?: string;
  entityId?: string;
  timestamp: string;
  metadata?: Record<string, any>;
}

export interface FacilityRegistryRecord {
  facilityId: string;
  facilityCode: string;
  facilityName: string;
  facilityType: 'private' | 'public_faith';
  adminUserId: string;
  adminEmail: string;
  adminName: string;
  createdAt: string;
  updatedAt: string;
}

interface ServerDataStore {
  debts: DebtItem[];
  recoveryEntries: RecoveryLogEntry[];
  claims: ShaClaim[];
  baselineConfig: BaselineConfig;
  reports: ReportOutput[];
  auditLogs: SyncAuditLog[];
  healthcareSkillResults: HealthcareSkillExecutionResult[];
  members: FacilityMember[];
}

interface RootPersistence {
  version?: number;
  guest: ServerDataStore;
  facilities: Record<string, ServerDataStore>;
  facilityRegistry?: Record<string, FacilityRegistryRecord>;
  registeredProfiles?: UserProfile[];
}

export interface AuditActor {
  userId?: string;
  role?: string;
}

export interface StoreOptions {
  dataDir?: string;
  disableFirestoreSync?: boolean;
}

const DEFAULT_DATA_DIR = process.env.KAZIRA_DATA_DIR
  ? path.resolve(process.env.KAZIRA_DATA_DIR)
  : path.join(process.cwd(), 'data');

export function paginateItems<T>(items: T[], limit = 100, offset = 0): PaginatedResult<T> {
  const safeLimit = Math.max(1, Math.min(limit, 200));
  const safeOffset = Math.max(0, offset);
  const sliced = items.slice(safeOffset, safeOffset + safeLimit);
  return {
    items: sliced,
    total: items.length,
    limit: safeLimit,
    offset: safeOffset,
    hasMore: safeOffset + sliced.length < items.length,
  };
}

function logFirestoreWriteError(context: string, err: any) {
  const isPermDenied = err?.code === 7 || (typeof err?.message === 'string' && err.message.includes('PERMISSION_DENIED'));
  if (!isPermDenied) {
    console.warn(`[Store] Firestore sync notice (${context}):`, err?.message || err);
  }
}

function createEmptyFacilityStore(facilityCode: string): ServerDataStore {
  return {
    debts: [],
    recoveryEntries: [],
    claims: [],
    baselineConfig: {
      ...DEFAULT_BASELINE_CONFIG,
      hospitalName: facilityCode,
    },
    reports: [],
    auditLogs: [],
    healthcareSkillResults: [],
    members: [],
  };
}

export class Store {
  private guestData: ServerDataStore;
  private facilityData: Map<string, ServerDataStore>;
  private facilityRegistry: Map<string, FacilityRegistryRecord>;
  private registeredProfiles: UserProfile[];
  private readonly dataDir: string;
  private readonly dataFile: string;
  private readonly disableFirestoreSync: boolean;
  private dirty = false;

  constructor(options: StoreOptions = {}) {
    this.dataDir = options.dataDir || DEFAULT_DATA_DIR;
    this.dataFile = path.join(this.dataDir, 'kazira_store.json');
    this.disableFirestoreSync = Boolean(options.disableFirestoreSync);

    this.guestData = {
      debts: [...INITIAL_DEBT_ITEMS],
      recoveryEntries: [...INITIAL_RECOVERY_ENTRIES],
      claims: [...INITIAL_SHA_CLAIMS],
      baselineConfig: { ...DEFAULT_BASELINE_CONFIG },
      reports: [],
      auditLogs: [],
      healthcareSkillResults: [],
      members: [],
    };
    this.facilityData = new Map();
    this.facilityRegistry = new Map();
    this.registeredProfiles = [];
    this.loadFromDisk();
  }

  private get canSyncFirestore(): boolean {
    return !this.disableFirestoreSync && isFirestoreAdminAvailable && hasFirestoreAdminCredentials();
  }

  private getStore(isGuest = true, facilityId = 'MFL #14920'): ServerDataStore {
    if (isGuest) {
      if (!this.guestData.healthcareSkillResults) this.guestData.healthcareSkillResults = [];
      if (!this.guestData.members) this.guestData.members = [];
      return this.guestData;
    }
    const cleanKey = normalizeFacilityId(facilityId);
    let existing = this.facilityData.get(cleanKey);
    if (!existing) {
      existing = createEmptyFacilityStore(facilityId.trim() || cleanKey);
      this.facilityData.set(cleanKey, existing);
    }
    if (!existing.healthcareSkillResults) existing.healthcareSkillResults = [];
    if (!existing.members) existing.members = [];
    return existing;
  }

  private loadFromDisk() {
    try {
      if (!fs.existsSync(this.dataFile)) return;
      const raw = fs.readFileSync(this.dataFile, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<RootPersistence>;

      if (parsed.guest) {
        if (Array.isArray(parsed.guest.debts)) this.guestData.debts = parsed.guest.debts;
        if (Array.isArray(parsed.guest.recoveryEntries)) this.guestData.recoveryEntries = parsed.guest.recoveryEntries;
        if (Array.isArray(parsed.guest.claims)) this.guestData.claims = parsed.guest.claims;
        if (parsed.guest.baselineConfig) this.guestData.baselineConfig = parsed.guest.baselineConfig;
        if (Array.isArray(parsed.guest.reports)) this.guestData.reports = parsed.guest.reports;
        if (Array.isArray(parsed.guest.auditLogs)) this.guestData.auditLogs = parsed.guest.auditLogs;
        if (Array.isArray(parsed.guest.healthcareSkillResults)) {
          this.guestData.healthcareSkillResults = parsed.guest.healthcareSkillResults;
        }
        if (Array.isArray(parsed.guest.members)) this.guestData.members = parsed.guest.members;
      }

      if (parsed.facilities && typeof parsed.facilities === 'object') {
        for (const [key, value] of Object.entries(parsed.facilities)) {
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          const cleanKey = normalizeFacilityId(key);
          if (value && typeof value === 'object') {
            this.facilityData.set(cleanKey, {
              ...createEmptyFacilityStore(key),
              ...value,
              members: Array.isArray(value.members) ? value.members : [],
              healthcareSkillResults: Array.isArray(value.healthcareSkillResults) ? value.healthcareSkillResults : [],
            });
          }
        }
      }

      if (parsed.facilityRegistry && typeof parsed.facilityRegistry === 'object') {
        for (const [key, rec] of Object.entries(parsed.facilityRegistry)) {
          if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
          if (rec && typeof rec === 'object') {
            this.facilityRegistry.set(normalizeFacilityId(key), rec);
          }
        }
      }

      if (Array.isArray(parsed.registeredProfiles)) {
        this.registeredProfiles = parsed.registeredProfiles.map(p => ({
          ...p,
          facilityId: p.facilityId || normalizeFacilityId(p.facilityCode),
        }));
      }
    } catch (e) {
      console.warn('[Store] Corrupt or unreadable store file detected; backing up and using defaults:', e);
      try {
        if (fs.existsSync(this.dataFile)) {
          const backupPath = `${this.dataFile}.corrupt.${Date.now()}`;
          fs.renameSync(this.dataFile, backupPath);
        }
      } catch {}
    }
  }

  private saveToDisk() {
    this.dirty = true;
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      const facilitiesObj: Record<string, ServerDataStore> = Object.create(null);
      for (const [k, v] of this.facilityData.entries()) {
        facilitiesObj[k] = v;
      }
      const registryObj: Record<string, FacilityRegistryRecord> = Object.create(null);
      for (const [k, v] of this.facilityRegistry.entries()) {
        registryObj[k] = v;
      }

      const payload: RootPersistence = {
        version: 2,
        guest: this.guestData,
        facilities: facilitiesObj,
        facilityRegistry: registryObj,
        registeredProfiles: this.registeredProfiles,
      };

      // Atomic write: write to temp file then rename into place so crashes never corrupt kazira_store.json
      const tmpFile = `${this.dataFile}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf-8');
      fs.renameSync(tmpFile, this.dataFile);
      this.dirty = false;
    } catch (e: any) {
      console.warn(
        '[Store] Ephemeral filesystem detected. Local disk write bypassed; production state persists via Cloud Firestore:',
        e?.message || e
      );
    }
  }

  public flushSync(): void {
    if (this.dirty) {
      this.saveToDisk();
    }
  }

  // ==========================================
  // DEBTS & RECEIVABLES
  // ==========================================
  public async getDebtsAsync(isGuest = true, facilityId?: string): Promise<DebtItem[]> {
    const store = this.getStore(isGuest, facilityId);
    if (isGuest || !facilityId) {
      return [...store.debts];
    }

    if (this.canSyncFirestore) {
      try {
        const cleanFac = normalizeFacilityId(facilityId);
        const snap = await adminDb.collection('facilities').doc(cleanFac).collection('debts').limit(200).get();
        if (!snap.empty) {
          const firestoreItems: DebtItem[] = [];
          snap.forEach(docSnap => {
            firestoreItems.push({ id: docSnap.id, ...docSnap.data() } as DebtItem);
          });
          store.debts = firestoreItems;
          this.saveToDisk();
          return firestoreItems;
        }
      } catch (e: any) {
        logFirestoreWriteError('getDebtsAsync', e);
      }
    }

    return [...store.debts];
  }

  public getDebts(isGuest = true, facilityId?: string): DebtItem[] {
    return [...this.getStore(isGuest, facilityId).debts];
  }

  public addDebt(item: DebtItem, isGuest = true, facilityId?: string, actor?: AuditActor): DebtItem {
    const store = this.getStore(isGuest, facilityId);
    const now = new Date().toISOString();
    const record: DebtItem = {
      ...item,
      version: 1,
      createdAt: item.createdAt || now,
      createdBy: actor?.userId || item.createdBy || 'system',
      updatedAt: now,
      updatedBy: actor?.userId || item.updatedBy || 'system',
    };

    const existingIdx = store.debts.findIndex(d => d.id === record.id);
    if (existingIdx >= 0) {
      store.debts[existingIdx] = {
        ...store.debts[existingIdx],
        ...record,
        version: (store.debts[existingIdx].version || 1) + 1,
      };
    } else {
      store.debts = [record, ...store.debts];
    }
    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore) {
      const cleanFac = normalizeFacilityId(facilityId);
      adminDb
        .collection('facilities')
        .doc(cleanFac)
        .collection('debts')
        .doc(record.id)
        .set(record, { merge: true })
        .catch(err => logFirestoreWriteError('addDebt', err));
    }

    return record;
  }

  public addDebtsBatch(
    items: DebtItem[],
    isGuest = true,
    facilityId?: string,
    actor?: AuditActor
  ): DebtItem[] {
    const store = this.getStore(isGuest, facilityId);
    const existingIds = new Set(store.debts.map(d => d.id));
    const now = new Date().toISOString();
    const uniqueNew: DebtItem[] = [];

    for (const item of items) {
      if (existingIds.has(item.id)) continue;
      existingIds.add(item.id);
      uniqueNew.push({
        ...item,
        version: 1,
        createdAt: item.createdAt || now,
        createdBy: actor?.userId || item.createdBy || 'system',
        updatedAt: now,
        updatedBy: actor?.userId || item.updatedBy || 'system',
      });
    }

    if (uniqueNew.length === 0) {
      return [];
    }

    store.debts = [...uniqueNew, ...store.debts];
    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore) {
      const cleanFac = normalizeFacilityId(facilityId);
      const batch = adminDb.batch();
      for (const item of uniqueNew) {
        const docRef = adminDb.collection('facilities').doc(cleanFac).collection('debts').doc(item.id);
        batch.set(docRef, item, { merge: true });
      }
      batch.commit().catch(err => logFirestoreWriteError('addDebtsBatch', err));
    }

    return uniqueNew;
  }

  public updateDebt(
    id: string,
    updates: Partial<DebtItem>,
    isGuest = true,
    facilityId?: string,
    options?: { expectedVersion?: number; actor?: AuditActor }
  ): DebtItem | null {
    const store = this.getStore(isGuest, facilityId);
    const index = store.debts.findIndex(d => d.id === id);
    if (index === -1) return null;

    const current = store.debts[index];
    const currentVersion = current.version || 1;
    if (options?.expectedVersion !== undefined && options.expectedVersion !== currentVersion) {
      throw new ConflictError(
        `Debt item ${id} was modified by another team member (expected v${options.expectedVersion}, found v${currentVersion}). Refresh and retry.`,
        'VERSION_CONFLICT'
      );
    }

    const now = new Date().toISOString();
    const updated: DebtItem = {
      ...current,
      ...updates,
      id: current.id,
      version: currentVersion + 1,
      createdAt: current.createdAt || now,
      createdBy: current.createdBy || 'system',
      updatedAt: now,
      updatedBy: options?.actor?.userId || 'system',
    };
    store.debts[index] = updated;

    // Synchronize to recovery log if collected, dismissed, or escalated
    if (updated.status === 'collected' || updated.status === 'dismissed' || updated.status === 'escalated') {
      const existingLogIdx = store.recoveryEntries.findIndex(r => r.debtItemId === updated.id);
      const logEntry: RecoveryLogEntry = {
        id: existingLogIdx >= 0 ? store.recoveryEntries[existingLogIdx].id : `REC-${Date.now()}-${updated.id}`,
        debtItemId: updated.id,
        patientRef: updated.patientRef,
        procedureName: updated.procedureName,
        detectedKes: updated.estimatedKes,
        actionedKes: updated.estimatedKes,
        collectedKes: updated.status === 'collected' ? updated.amountCollectedKes ?? updated.estimatedKes : 0,
        attribution: updated.attribution,
        date: updated.resolvedAt || now.split('T')[0],
        status: updated.status,
        invoiceRef: updated.invoiceRef,
        resolutionNote: updated.resolutionNote || (updated.status === 'collected' ? 'Verified invoice payment' : ''),
        createdAt: existingLogIdx >= 0 ? store.recoveryEntries[existingLogIdx].createdAt || now : now,
        createdBy: options?.actor?.userId || 'system',
      };

      if (existingLogIdx >= 0) {
        store.recoveryEntries[existingLogIdx] = logEntry;
      } else {
        store.recoveryEntries = [logEntry, ...store.recoveryEntries];
      }
    }

    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore) {
      const cleanFac = normalizeFacilityId(facilityId);
      adminDb
        .collection('facilities')
        .doc(cleanFac)
        .collection('debts')
        .doc(id)
        .set(updated, { merge: true })
        .catch(err => logFirestoreWriteError('updateDebt', err));
    }

    return updated;
  }

  public deleteDebt(id: string, isGuest = true, facilityId?: string): boolean {
    const store = this.getStore(isGuest, facilityId);
    const beforeLen = store.debts.length;
    store.debts = store.debts.filter(d => d.id !== id);
    if (store.debts.length !== beforeLen) {
      this.saveToDisk();

      if (!isGuest && facilityId && this.canSyncFirestore) {
        const cleanFac = normalizeFacilityId(facilityId);
        adminDb
          .collection('facilities')
          .doc(cleanFac)
          .collection('debts')
          .doc(id)
          .delete()
          .catch(err => logFirestoreWriteError('deleteDebt', err));
      }

      return true;
    }
    return false;
  }

  // ==========================================
  // SHA CLAIMS
  // ==========================================
  public async getClaimsAsync(isGuest = true, facilityId?: string): Promise<ShaClaim[]> {
    const store = this.getStore(isGuest, facilityId);
    if (isGuest || !facilityId) {
      return [...(store.claims || [])];
    }

    if (this.canSyncFirestore) {
      try {
        const cleanFac = normalizeFacilityId(facilityId);
        const snap = await adminDb.collection('facilities').doc(cleanFac).collection('claims').limit(200).get();
        if (!snap.empty) {
          const firestoreClaims: ShaClaim[] = [];
          snap.forEach(docSnap => {
            firestoreClaims.push({ id: docSnap.id, ...docSnap.data() } as ShaClaim);
          });
          store.claims = firestoreClaims;
          this.saveToDisk();
          return firestoreClaims;
        }
      } catch (e: any) {
        logFirestoreWriteError('getClaimsAsync', e);
      }
    }

    return [...(store.claims || [])];
  }

  public getClaims(isGuest = true, facilityId?: string): ShaClaim[] {
    return [...(this.getStore(isGuest, facilityId).claims || [])];
  }

  public addClaim(claim: ShaClaim, isGuest = true, facilityId?: string, actor?: AuditActor): ShaClaim {
    const store = this.getStore(isGuest, facilityId);
    const now = new Date().toISOString();
    const record: ShaClaim = {
      ...claim,
      version: 1,
      createdAt: claim.createdAt || now,
      createdBy: actor?.userId || claim.createdBy || 'system',
      updatedAt: now,
      updatedBy: actor?.userId || claim.updatedBy || 'system',
    };

    const existingIdx = store.claims.findIndex(c => c.id === record.id);
    if (existingIdx >= 0) {
      store.claims[existingIdx] = {
        ...store.claims[existingIdx],
        ...record,
        version: (store.claims[existingIdx].version || 1) + 1,
      };
    } else {
      store.claims = [record, ...(store.claims || [])];
    }
    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore) {
      const cleanFac = normalizeFacilityId(facilityId);
      adminDb
        .collection('facilities')
        .doc(cleanFac)
        .collection('claims')
        .doc(record.id)
        .set(record, { merge: true })
        .catch(err => logFirestoreWriteError('addClaim', err));
    }

    return record;
  }

  public updateClaim(
    id: string,
    updates: Partial<ShaClaim>,
    isGuest = true,
    facilityId?: string,
    options?: { expectedVersion?: number; actor?: AuditActor }
  ): ShaClaim | null {
    const store = this.getStore(isGuest, facilityId);
    if (!store.claims) store.claims = [];
    const index = store.claims.findIndex(c => c.id === id);
    if (index === -1) return null;

    const current = store.claims[index];
    const currentVersion = current.version || 1;
    if (options?.expectedVersion !== undefined && options.expectedVersion !== currentVersion) {
      throw new ConflictError(
        `SHA claim ${id} was updated by another user (expected v${options.expectedVersion}, found v${currentVersion}). Refresh and retry.`,
        'VERSION_CONFLICT'
      );
    }

    const now = new Date().toISOString();
    const updated: ShaClaim = {
      ...current,
      ...updates,
      id: current.id,
      version: currentVersion + 1,
      createdAt: current.createdAt || now,
      createdBy: current.createdBy || 'system',
      updatedAt: now,
      updatedBy: options?.actor?.userId || 'system',
    };
    store.claims[index] = updated;
    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore) {
      const cleanFac = normalizeFacilityId(facilityId);
      adminDb
        .collection('facilities')
        .doc(cleanFac)
        .collection('claims')
        .doc(id)
        .set(updated, { merge: true })
        .catch(err => logFirestoreWriteError('updateClaim', err));
    }

    return updated;
  }

  public deleteClaim(id: string, isGuest = true, facilityId?: string): boolean {
    const store = this.getStore(isGuest, facilityId);
    if (!store.claims) return false;
    const beforeLen = store.claims.length;
    store.claims = store.claims.filter(c => c.id !== id);
    if (store.claims.length !== beforeLen) {
      this.saveToDisk();

      if (!isGuest && facilityId && this.canSyncFirestore) {
        const cleanFac = normalizeFacilityId(facilityId);
        adminDb
          .collection('facilities')
          .doc(cleanFac)
          .collection('claims')
          .doc(id)
          .delete()
          .catch(err => logFirestoreWriteError('deleteClaim', err));
      }

      return true;
    }
    return false;
  }

  // ==========================================
  // RECOVERY LOG & BASELINE CONFIG
  // ==========================================
  public getRecoveryEntries(isGuest = true, facilityId?: string): RecoveryLogEntry[] {
    return [...this.getStore(isGuest, facilityId).recoveryEntries];
  }

  public async getRecoveryEntriesAsync(isGuest = true, facilityId?: string): Promise<RecoveryLogEntry[]> {
    const store = this.getStore(isGuest, facilityId);
    if (isGuest || !facilityId) {
      return [...store.recoveryEntries];
    }

    if (this.canSyncFirestore) {
      try {
        const cleanFac = normalizeFacilityId(facilityId);
        const snap = await adminDb.collection('facilities').doc(cleanFac).collection('recoveryLog').limit(200).get();
        if (!snap.empty) {
          const firestoreItems: RecoveryLogEntry[] = [];
          snap.forEach(docSnap => {
            firestoreItems.push({ id: docSnap.id, ...docSnap.data() } as RecoveryLogEntry);
          });
          store.recoveryEntries = firestoreItems;
          this.saveToDisk();
          return firestoreItems;
        }
      } catch (e: any) {
        logFirestoreWriteError('getRecoveryEntriesAsync', e);
      }
    }

    return [...store.recoveryEntries];
  }

  public addRecoveryEntry(
    entry: RecoveryLogEntry,
    isGuest = true,
    facilityId?: string,
    actor?: AuditActor
  ): RecoveryLogEntry {
    const store = this.getStore(isGuest, facilityId);
    const now = new Date().toISOString();
    const record: RecoveryLogEntry = {
      ...entry,
      createdAt: entry.createdAt || now,
      createdBy: actor?.userId || entry.createdBy || 'system',
    };
    store.recoveryEntries = [record, ...store.recoveryEntries.filter(e => e.id !== record.id)];
    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore) {
      const cleanFac = normalizeFacilityId(facilityId);
      adminDb
        .collection('facilities')
        .doc(cleanFac)
        .collection('recoveryLog')
        .doc(record.id)
        .set(record, { merge: true })
        .catch(err => logFirestoreWriteError('addRecoveryEntry', err));
    }

    return record;
  }

  public getBaselineConfig(isGuest = true, facilityId?: string): BaselineConfig {
    return { ...this.getStore(isGuest, facilityId).baselineConfig };
  }

  public updateBaselineConfig(
    config: Partial<BaselineConfig>,
    isGuest = true,
    facilityId?: string,
    actor?: AuditActor
  ): BaselineConfig {
    const store = this.getStore(isGuest, facilityId);
    store.baselineConfig = {
      ...store.baselineConfig,
      ...config,
      updatedAt: new Date().toISOString(),
      updatedBy: actor?.userId || 'system',
    };
    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore) {
      const cleanFac = normalizeFacilityId(facilityId);
      adminDb
        .collection('facilities')
        .doc(cleanFac)
        .collection('config')
        .doc('baseline')
        .set(store.baselineConfig, { merge: true })
        .catch(err => logFirestoreWriteError('updateBaselineConfig', err));
    }

    return store.baselineConfig;
  }

  // ==========================================
  // REPORTS & AUDIT LOGS
  // ==========================================
  public getReports(isGuest = true, facilityId?: string): ReportOutput[] {
    return [...this.getStore(isGuest, facilityId).reports];
  }

  public async getReportsAsync(isGuest = true, facilityId?: string): Promise<ReportOutput[]> {
    const store = this.getStore(isGuest, facilityId);
    if (isGuest || !facilityId) {
      return [...store.reports];
    }

    if (this.canSyncFirestore) {
      try {
        const cleanFac = normalizeFacilityId(facilityId);
        const snap = await adminDb.collection('facilities').doc(cleanFac).collection('reports').limit(50).get();
        if (!snap.empty) {
          const firestoreItems: ReportOutput[] = [];
          snap.forEach(docSnap => {
            firestoreItems.push({ id: docSnap.id, ...docSnap.data() } as ReportOutput);
          });
          firestoreItems.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
          store.reports = firestoreItems;
          this.saveToDisk();
          return firestoreItems;
        }
      } catch (e: any) {
        logFirestoreWriteError('getReportsAsync', e);
      }
    }

    return [...store.reports];
  }

  public findReportById(reportId: string, isGuest = true, facilityId?: string): ReportOutput | null {
    return this.getStore(isGuest, facilityId).reports.find(r => r.id === reportId) || null;
  }

  public async findReportByIdAsync(reportId: string, isGuest = true, facilityId?: string): Promise<ReportOutput | null> {
    const reports = await this.getReportsAsync(isGuest, facilityId);
    return reports.find(r => r.id === reportId) || null;
  }

  public listRegisteredFacilities(): FacilityRegistryRecord[] {
    return [...this.facilityRegistry.values()];
  }

  public async listRegisteredFacilitiesAsync(): Promise<FacilityRegistryRecord[]> {
    if (this.canSyncFirestore) {
      try {
        const snap = await adminDb.collection('facilities').limit(200).get();
        snap.forEach(docSnap => {
          const data = docSnap.data() as Partial<FacilityRegistryRecord>;
          const facilityCode = data.facilityCode || docSnap.id;
          const facilityId = normalizeFacilityId(data.facilityId || facilityCode);
          if (!facilityId) return;
          const existing = this.facilityRegistry.get(facilityId);
          this.facilityRegistry.set(facilityId, {
            facilityId,
            facilityCode,
            facilityName: data.facilityName || existing?.facilityName || facilityCode,
            facilityType: data.facilityType === 'public_faith' ? 'public_faith' : 'private',
            adminUserId: data.adminUserId || existing?.adminUserId || '',
            adminEmail: data.adminEmail || existing?.adminEmail || '',
            adminName: data.adminName || existing?.adminName || '',
            createdAt: data.createdAt || existing?.createdAt || new Date().toISOString(),
            updatedAt: data.updatedAt || existing?.updatedAt || new Date().toISOString(),
          });
        });
        if (!snap.empty) this.saveToDisk();
      } catch (e: any) {
        logFirestoreWriteError('listRegisteredFacilitiesAsync', e);
      }
    }

    return [...this.facilityRegistry.values()];
  }

  public saveReport(report: ReportOutput, isGuest = true, facilityId?: string, actor?: AuditActor): ReportOutput {
    const store = this.getStore(isGuest, facilityId);
    const saved: ReportOutput = {
      ...report,
      id: report.id || `RPT-${Date.now()}`,
      createdBy: actor?.userId || report.createdBy || 'system',
    };
    const existingIdx = store.reports.findIndex(r => r.id === saved.id);
    if (existingIdx >= 0) {
      store.reports[existingIdx] = saved;
    } else {
      store.reports = [saved, ...store.reports.slice(0, 49)];
    }
    this.logAudit(
      {
        id: `AUDIT-${Date.now()}`,
        type: 'AI_REPORT',
        status: 'SUCCESS',
        action: 'REPORT_GENERATED',
        entityType: 'report',
        entityId: saved.id,
        actorUserId: actor?.userId,
        actorRole: actor?.role,
        summary: `Generated weekly narrative & audited metrics (${
          saved.metrics?.revenueThisWeek ? `KES ${saved.metrics.revenueThisWeek.toLocaleString()}` : 'N/A'
        })`,
        timestamp: new Date().toISOString(),
      },
      isGuest,
      facilityId
    );
    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore && saved.id) {
      const cleanFac = normalizeFacilityId(facilityId);
      adminDb
        .collection('facilities')
        .doc(cleanFac)
        .collection('reports')
        .doc(saved.id)
        .set(saved, { merge: true })
        .catch(err => logFirestoreWriteError('saveReport', err));
    }

    return saved;
  }

  public getAuditLogs(isGuest = true, facilityId?: string): SyncAuditLog[] {
    return [...this.getStore(isGuest, facilityId).auditLogs];
  }

  public logAudit(log: SyncAuditLog, isGuest = true, facilityId?: string) {
    const store = this.getStore(isGuest, facilityId);
    store.auditLogs = [log, ...store.auditLogs.slice(0, 199)];
    this.saveToDisk();

    if (!isGuest && facilityId && this.canSyncFirestore) {
      const cleanFac = normalizeFacilityId(facilityId);
      adminDb
        .collection('facilities')
        .doc(cleanFac)
        .collection('auditLogs')
        .doc(log.id)
        .set(log, { merge: true })
        .catch(err => logFirestoreWriteError('logAudit', err));
    }
  }

  // ==========================================
  // MULTI-USER FACILITY REGISTRY & MEMBERS
  // ==========================================
  public getRegisteredProfiles(): UserProfile[] {
    return [...this.registeredProfiles];
  }

  public getRegisteredProfileById(userId: string): UserProfile | null {
    return this.registeredProfiles.find(p => p.id === userId) || null;
  }

  public getFacilityRegistry(facilityCode: string): FacilityRegistryRecord | null {
    return this.facilityRegistry.get(normalizeFacilityId(facilityCode)) || null;
  }

  /**
   * Registers a new facility atomically in local registry, preventing another user
   * from hijacking an already-registered MFL code unless they are already a member.
   */
  public registerFacilityAtomic(profile: UserProfile): {
    profile: UserProfile;
    facility: FacilityRegistryRecord;
  } {
    const facilityId = normalizeFacilityId(profile.facilityCode);
    const now = new Date().toISOString();
    const existingFacility = this.facilityRegistry.get(facilityId);
    const store = this.getStore(false, profile.facilityCode);

    if (existingFacility && existingFacility.adminUserId !== profile.id) {
      const isExistingMember = store.members.some(
        m => m.email.toLowerCase() === profile.email.toLowerCase() && m.status !== 'suspended'
      );
      if (!isExistingMember) {
        throw new ConflictError(
          `Facility ${profile.facilityCode} is already registered to another administrator. Ask your facility admin to invite your email under Team Access.`,
          'FACILITY_ALREADY_REGISTERED'
        );
      }
    }

    const facilityRecord: FacilityRegistryRecord = existingFacility
      ? { ...existingFacility, updatedAt: now }
      : {
          facilityId,
          facilityCode: profile.facilityCode,
          facilityName: profile.facilityName,
          facilityType: profile.facilityType || 'private',
          adminUserId: profile.id,
          adminEmail: profile.email.toLowerCase(),
          adminName: profile.name,
          createdAt: now,
          updatedAt: now,
        };

    this.facilityRegistry.set(facilityId, facilityRecord);

    const savedProfile = this.addRegisteredProfile({
      ...profile,
      facilityId,
      createdAt: profile.createdAt || now,
      updatedAt: now,
    });

    // Ensure the registering admin is seeded in the facility's team directory
    const hasAdminMember = store.members.some(
      m => m.id === savedProfile.id || m.email.toLowerCase() === savedProfile.email.toLowerCase()
    );
    if (!hasAdminMember) {
      const member: FacilityMember = {
        id: savedProfile.id,
        facilityId,
        facilityCode: savedProfile.facilityCode,
        email: savedProfile.email.toLowerCase(),
        name: savedProfile.name,
        role: 'facility_admin',
        status: 'active',
        department: savedProfile.department,
        invitedBy: savedProfile.id,
        createdAt: now,
        updatedAt: now,
      };
      store.members = [member, ...store.members];
    }

    this.saveToDisk();
    return { profile: savedProfile, facility: facilityRecord };
  }

  /**
   * Preserves all other users belonging to the same facilityCode (fixes multi-user deletion bug).
   */
  public addRegisteredProfile(profile: UserProfile): UserProfile {
    const facilityId = normalizeFacilityId(profile.facilityCode);
    const enriched: UserProfile = {
      ...profile,
      facilityId,
      updatedAt: new Date().toISOString(),
    };
    const filtered = this.registeredProfiles.filter(p => p.id !== enriched.id);
    this.registeredProfiles = [...filtered, enriched];
    this.getStore(false, enriched.facilityCode);
    this.saveToDisk();

    if (enriched.id && this.canSyncFirestore) {
      adminDb
        .collection('users')
        .doc(enriched.id)
        .set(enriched, { merge: true })
        .catch(err => logFirestoreWriteError('addRegisteredProfile', err));
    }

    return enriched;
  }

  public updateRegisteredProfile(profile: UserProfile): UserProfile {
    return this.addRegisteredProfile(profile);
  }

  public updateUserSelfProfile(
    userId: string,
    patch: { name?: string; title?: string; department?: string; phone?: string }
  ): UserProfile | null {
    const idx = this.registeredProfiles.findIndex(p => p.id === userId);
    if (idx === -1) return null;
    const current = this.registeredProfiles[idx];
    const updatedName = patch.name ?? current.name;
    const nameParts = updatedName
      .split(/\s+/)
      .filter(Boolean)
      .filter(part => !/^(dr|prof|mr|mrs|ms)\.?$/i.test(part));
    const monogram = (nameParts.length > 0 ? nameParts : updatedName.split(/\s+/).filter(Boolean))
      .slice(0, 2)
      .map(s => s[0]?.toUpperCase() || '')
      .join('') || current.avatarMonogram;

    const updated: UserProfile = {
      ...current,
      name: updatedName,
      title: patch.title ?? current.title,
      department: patch.department !== undefined ? patch.department : current.department,
      phone: patch.phone !== undefined ? patch.phone : current.phone,
      avatarMonogram: monogram,
      updatedAt: new Date().toISOString(),
    };
    this.registeredProfiles[idx] = updated;
    this.saveToDisk();

    if (this.canSyncFirestore) {
      adminDb
        .collection('users')
        .doc(userId)
        .set(
          {
            name: updated.name,
            title: updated.title,
            department: updated.department ?? '',
            phone: updated.phone ?? '',
            avatarMonogram: updated.avatarMonogram,
            updatedAt: updated.updatedAt,
          },
          { merge: true }
        )
        .catch(err => logFirestoreWriteError('updateUserSelfProfile', err));
    }

    return updated;
  }

  // Facility Team Members (RBAC directory per tenant)
  public getFacilityMembers(facilityCode: string): FacilityMember[] {
    const store = this.getStore(false, facilityCode);
    return [...store.members];
  }

  public addFacilityMember(
    facilityCode: string,
    input: { email: string; name: string; role: FacilityMemberRole; department?: string },
    invitedByUserId: string
  ): FacilityMember {
    const store = this.getStore(false, facilityCode);
    const facilityId = normalizeFacilityId(facilityCode);
    const normalizedEmail = input.email.trim().toLowerCase();

    const duplicate = store.members.find(m => m.email.toLowerCase() === normalizedEmail);
    if (duplicate) {
      throw new ConflictError(
        `A team member with email ${normalizedEmail} is already listed for this facility.`,
        'MEMBER_EXISTS'
      );
    }

    const now = new Date().toISOString();
    const member: FacilityMember = {
      id: `MBR-${crypto.randomBytes(6).toString('hex')}`,
      facilityId,
      facilityCode,
      email: normalizedEmail,
      name: input.name.trim(),
      role: input.role,
      status: 'invited',
      department: input.department,
      invitedBy: invitedByUserId,
      createdAt: now,
      updatedAt: now,
    };

    store.members = [member, ...store.members];
    this.saveToDisk();

    if (this.canSyncFirestore) {
      adminDb
        .collection('facilities')
        .doc(facilityId)
        .collection('members')
        .doc(member.id)
        .set(member, { merge: true })
        .catch(err => logFirestoreWriteError('addFacilityMember', err));
    }

    return member;
  }

  public updateFacilityMember(
    facilityCode: string,
    memberId: string,
    patch: { role?: FacilityMemberRole; status?: 'active' | 'invited' | 'suspended'; department?: string }
  ): FacilityMember | null {
    const store = this.getStore(false, facilityCode);
    const idx = store.members.findIndex(m => m.id === memberId);
    if (idx === -1) return null;

    const current = store.members[idx];
    const nextRole = patch.role ?? current.role;
    const nextStatus = patch.status ?? current.status;

    // Protect against removing or suspending the last active facility_admin
    const isLosingAdmin =
      current.role === 'facility_admin' &&
      current.status === 'active' &&
      (nextRole !== 'facility_admin' || nextStatus !== 'active');

    if (isLosingAdmin) {
      const otherActiveAdmins = store.members.filter(
        m => m.id !== memberId && m.role === 'facility_admin' && m.status === 'active'
      );
      if (otherActiveAdmins.length === 0) {
        throw new ConflictError(
          'Cannot demote or suspend the last active facility administrator.',
          'LAST_ADMIN_PROTECTED'
        );
      }
    }

    const updated: FacilityMember = {
      ...current,
      role: nextRole,
      status: nextStatus,
      department: patch.department !== undefined ? patch.department : current.department,
      updatedAt: new Date().toISOString(),
    };
    store.members[idx] = updated;
    this.saveToDisk();

    if (this.canSyncFirestore) {
      const facilityId = normalizeFacilityId(facilityCode);
      adminDb
        .collection('facilities')
        .doc(facilityId)
        .collection('members')
        .doc(memberId)
        .set(updated, { merge: true })
        .catch(err => logFirestoreWriteError('updateFacilityMember', err));
    }

    return updated;
  }

  public removeFacilityMember(facilityCode: string, memberId: string): boolean {
    const store = this.getStore(false, facilityCode);
    const target = store.members.find(m => m.id === memberId);
    if (!target) return false;

    if (target.role === 'facility_admin' && target.status === 'active') {
      const otherActiveAdmins = store.members.filter(
        m => m.id !== memberId && m.role === 'facility_admin' && m.status === 'active'
      );
      if (otherActiveAdmins.length === 0) {
        throw new ConflictError(
          'Cannot remove the last active facility administrator.',
          'LAST_ADMIN_PROTECTED'
        );
      }
    }

    store.members = store.members.filter(m => m.id !== memberId);
    this.saveToDisk();

    if (this.canSyncFirestore) {
      const facilityId = normalizeFacilityId(facilityCode);
      adminDb
        .collection('facilities')
        .doc(facilityId)
        .collection('members')
        .doc(memberId)
        .delete()
        .catch(err => logFirestoreWriteError('removeFacilityMember', err));
    }

    return true;
  }

  // ==========================================
  // GEMINI FOR HEALTHCARE AGENT SKILLS STORE
  // ==========================================
  public getHealthcareSkillResults(isGuest = true, facilityId?: string): HealthcareSkillExecutionResult[] {
    return [...(this.getStore(isGuest, facilityId).healthcareSkillResults || [])];
  }

  public addHealthcareSkillResult(
    result: HealthcareSkillExecutionResult,
    isGuest = true,
    facilityId?: string
  ): HealthcareSkillExecutionResult {
    const store = this.getStore(isGuest, facilityId);
    if (!store.healthcareSkillResults) store.healthcareSkillResults = [];
    store.healthcareSkillResults = [result, ...store.healthcareSkillResults.slice(0, 49)];
    this.saveToDisk();
    return result;
  }

  public updateHealthcareSkillSignOff(
    id: string,
    signOff: {
      status: 'pending_review' | 'approved' | 'rejected' | 'escalated';
      reviewedBy?: string;
      reviewedAt?: string;
      reviewerRole?: string;
      reviewerNotes?: string;
      overrideApplied?: boolean;
    },
    isGuest = true,
    facilityId?: string
  ): HealthcareSkillExecutionResult | null {
    const store = this.getStore(isGuest, facilityId);
    if (!store.healthcareSkillResults) return null;
    const idx = store.healthcareSkillResults.findIndex(r => r.id === id);
    if (idx === -1) return null;
    store.healthcareSkillResults[idx].humanSignOff = {
      ...store.healthcareSkillResults[idx].humanSignOff,
      ...signOff,
      reviewedAt: signOff.reviewedAt || new Date().toISOString(),
    };
    this.saveToDisk();
    return store.healthcareSkillResults[idx];
  }
}

export const serverStore = new Store();
