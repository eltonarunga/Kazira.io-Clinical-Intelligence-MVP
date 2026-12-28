import {
  BaselineConfig,
  ClaimStatus,
  DebtItem,
  DismissalReasonCode,
  FacilityMemberRole,
  FlagAttribution,
  FlagStatus,
  RecoveryLogEntry,
  ShaClaim,
} from '../types';

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

export interface PaginationParams {
  limit: number;
  offset: number;
}

const DOC_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9\s()-]{7,24}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

const FLAG_STATUSES: readonly FlagStatus[] = ['pending', 'collected', 'dismissed', 'escalated'];
const CLAIM_STATUSES: readonly ClaimStatus[] = ['unsubmitted', 'submitted', 'approved', 'rejected', 'resubmitted'];
const ATTRIBUTIONS: readonly FlagAttribution[] = ['kazira_flagged', 'manually_identified'];
const DISMISSAL_REASONS: readonly DismissalReasonCode[] = [
  'already_invoiced',
  'patient_refused',
  'write_off',
  'data_error',
  'duplicate',
];
const SHA_CLAIM_STATUSES: readonly ShaClaim['status'][] = ['Ready', 'Action Required', 'Disputed'];
const SHA_ISSUE_TYPES: readonly NonNullable<ShaClaim['issueType']>[] = [
  'tariff_cap',
  'missing_icd',
  'preauth_missing',
];
export const FACILITY_MEMBER_ROLES: readonly FacilityMemberRole[] = [
  'facility_admin',
  'clinician',
  'billing_officer',
  'auditor',
];
const MEMBER_STATUSES = ['active', 'invited', 'suspended'] as const;

export const MAX_BATCH_SIZE = 200;
export const MAX_KES_AMOUNT = 500_000_000;

/**
 * Canonical Firestore / store tenant ID derived from a facility MFL code.
 * Preserves the exact existing character replacement so existing Firestore
 * partitions (e.g. "MFL #14920" -> "MFL__14920") remain compatible.
 */
export function normalizeFacilityId(facilityCode: string | undefined | null): string {
  const raw = typeof facilityCode === 'string' ? facilityCode.trim() : '';
  if (!raw) return 'MFL__UNASSIGNED';
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

export function isValidDocId(id: unknown): id is string {
  return typeof id === 'string' && DOC_ID_RE.test(id);
}

export function isValidEmail(email: unknown): email is string {
  return typeof email === 'string' && email.length <= 254 && EMAIL_RE.test(email.trim());
}

export function isValidKenyanPhone(phone: unknown): phone is string {
  return typeof phone === 'string' && PHONE_RE.test(phone.trim());
}

function asBoundedString(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return undefined;
  return trimmed;
}

function asFiniteNumber(val: unknown, min: number, max: number): number | undefined {
  const n = typeof val === 'string' && val.trim() !== '' ? Number(val) : val;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

export function validatePaginationParams(
  rawLimit: unknown,
  rawOffset: unknown,
  defaultLimit = 100,
  maxLimit = 200
): PaginationParams {
  let limit = defaultLimit;
  if (rawLimit !== undefined && rawLimit !== '') {
    const parsed = parseInt(String(rawLimit), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      limit = Math.min(parsed, maxLimit);
    }
  }

  let offset = 0;
  if (rawOffset !== undefined && rawOffset !== '') {
    const parsed = parseInt(String(rawOffset), 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      offset = parsed;
    }
  }

  return { limit, offset };
}

export function validateDebtItem(raw: unknown): ValidationResult<DebtItem> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Debt payload must be an object.' };
  }
  const id = asBoundedString(raw.id, 128);
  if (!id || !isValidDocId(id)) {
    return { ok: false, error: 'Invalid or missing debt "id".' };
  }
  const procedureName = asBoundedString(raw.procedureName, 240);
  if (!procedureName) {
    return { ok: false, error: 'Missing or invalid "procedureName" (max 240 chars).' };
  }
  const patientRef = asBoundedString(raw.patientRef ?? 'PAT-ANON', 120) || 'PAT-ANON';
  const datePerformed = asBoundedString(raw.datePerformed ?? new Date().toISOString().split('T')[0], 32);
  if (!datePerformed || !DATE_RE.test(datePerformed)) {
    return { ok: false, error: 'Invalid "datePerformed" (expected YYYY-MM-DD).' };
  }
  const gapType = asBoundedString(raw.gapType ?? 'Unbilled Procedure', 160) || 'Unbilled Procedure';
  const estimatedKes = asFiniteNumber(raw.estimatedKes ?? 0, 0, MAX_KES_AMOUNT);
  if (estimatedKes === undefined) {
    return { ok: false, error: 'Invalid "estimatedKes" amount.' };
  }
  const daysOutstanding = asFiniteNumber(raw.daysOutstanding ?? 0, 0, 3650);
  if (daysOutstanding === undefined) {
    return { ok: false, error: 'Invalid "daysOutstanding" count.' };
  }

  const status = (raw.status ?? 'pending') as FlagStatus;
  if (!FLAG_STATUSES.includes(status)) {
    return { ok: false, error: `Invalid debt "status". Allowed: ${FLAG_STATUSES.join(', ')}.` };
  }
  const attribution = (raw.attribution ?? 'manually_identified') as FlagAttribution;
  if (!ATTRIBUTIONS.includes(attribution)) {
    return { ok: false, error: `Invalid debt "attribution". Allowed: ${ATTRIBUTIONS.join(', ')}.` };
  }

  const item: DebtItem = {
    id,
    patientRef,
    procedureName,
    datePerformed,
    gapType,
    estimatedKes,
    daysOutstanding: Math.round(daysOutstanding),
    status,
    attribution,
  };

  if (raw.insurer !== undefined) {
    const v = asBoundedString(raw.insurer, 80);
    if (v) item.insurer = v;
  }
  if (raw.claimRef !== undefined) {
    const v = asBoundedString(raw.claimRef, 100);
    if (v) item.claimRef = v;
  }
  if (raw.submissionDate !== undefined) {
    const v = asBoundedString(raw.submissionDate, 32);
    if (v) item.submissionDate = v;
  }
  if (raw.claimStatus !== undefined) {
    if (!CLAIM_STATUSES.includes(raw.claimStatus as ClaimStatus)) {
      return { ok: false, error: 'Invalid "claimStatus".' };
    }
    item.claimStatus = raw.claimStatus as ClaimStatus;
  }
  if (raw.resolvedAt !== undefined) {
    const v = asBoundedString(raw.resolvedAt, 40);
    if (v) item.resolvedAt = v;
  }
  if (raw.resolutionReason !== undefined) {
    if (!DISMISSAL_REASONS.includes(raw.resolutionReason as DismissalReasonCode)) {
      return { ok: false, error: 'Invalid "resolutionReason".' };
    }
    item.resolutionReason = raw.resolutionReason as DismissalReasonCode;
  }
  if (raw.resolutionNote !== undefined) {
    const v = asBoundedString(raw.resolutionNote, 1000);
    if (v) item.resolutionNote = v;
  }
  if (raw.amountCollectedKes !== undefined) {
    const v = asFiniteNumber(raw.amountCollectedKes, 0, MAX_KES_AMOUNT);
    if (v === undefined) return { ok: false, error: 'Invalid "amountCollectedKes".' };
    item.amountCollectedKes = v;
  }
  if (raw.invoiceRef !== undefined) {
    const v = asBoundedString(raw.invoiceRef, 100);
    if (v) item.invoiceRef = v;
  }
  if (raw.escalatedTo !== undefined) {
    const v = asBoundedString(raw.escalatedTo, 120);
    if (v) item.escalatedTo = v;
  }
  if (raw.department !== undefined) {
    const v = asBoundedString(raw.department, 120);
    if (v) item.department = v;
  }
  if (raw.doctorName !== undefined) {
    const v = asBoundedString(raw.doctorName, 120);
    if (v) item.doctorName = v;
  }
  if (raw.icd10Code !== undefined) {
    const v = asBoundedString(raw.icd10Code, 32);
    if (v) item.icd10Code = v;
  }
  if (raw.notes !== undefined) {
    const v = asBoundedString(raw.notes, 2000);
    if (v) item.notes = v;
  }

  return { ok: true, value: item };
}

export function validateDebtPatch(
  raw: unknown
): ValidationResult<{ updates: Partial<DebtItem>; expectedVersion?: number }> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Debt update payload must be an object.' };
  }

  const updates: Partial<DebtItem> = {};
  let expectedVersion: number | undefined;

  if (raw.expectedVersion !== undefined) {
    const v = asFiniteNumber(raw.expectedVersion, 1, 1_000_000);
    if (v === undefined || !Number.isInteger(v)) {
      return { ok: false, error: 'Invalid "expectedVersion".' };
    }
    expectedVersion = v;
  }

  if (raw.status !== undefined) {
    if (!FLAG_STATUSES.includes(raw.status as FlagStatus)) {
      return { ok: false, error: `Invalid debt "status". Allowed: ${FLAG_STATUSES.join(', ')}.` };
    }
    updates.status = raw.status as FlagStatus;
  }
  if (raw.claimStatus !== undefined) {
    if (!CLAIM_STATUSES.includes(raw.claimStatus as ClaimStatus)) {
      return { ok: false, error: 'Invalid "claimStatus".' };
    }
    updates.claimStatus = raw.claimStatus as ClaimStatus;
  }
  if (raw.estimatedKes !== undefined) {
    const v = asFiniteNumber(raw.estimatedKes, 0, MAX_KES_AMOUNT);
    if (v === undefined) return { ok: false, error: 'Invalid "estimatedKes".' };
    updates.estimatedKes = v;
  }
  if (raw.amountCollectedKes !== undefined) {
    const v = asFiniteNumber(raw.amountCollectedKes, 0, MAX_KES_AMOUNT);
    if (v === undefined) return { ok: false, error: 'Invalid "amountCollectedKes".' };
    updates.amountCollectedKes = v;
  }
  if (raw.daysOutstanding !== undefined) {
    const v = asFiniteNumber(raw.daysOutstanding, 0, 3650);
    if (v === undefined) return { ok: false, error: 'Invalid "daysOutstanding".' };
    updates.daysOutstanding = Math.round(v);
  }
  if (raw.resolutionReason !== undefined) {
    if (!DISMISSAL_REASONS.includes(raw.resolutionReason as DismissalReasonCode)) {
      return { ok: false, error: 'Invalid "resolutionReason".' };
    }
    updates.resolutionReason = raw.resolutionReason as DismissalReasonCode;
  }

  const stringFields: Array<[keyof DebtItem, number]> = [
    ['procedureName', 240],
    ['gapType', 160],
    ['insurer', 80],
    ['claimRef', 100],
    ['submissionDate', 32],
    ['resolvedAt', 40],
    ['resolutionNote', 1000],
    ['invoiceRef', 100],
    ['escalatedTo', 120],
    ['department', 120],
    ['doctorName', 120],
    ['icd10Code', 32],
    ['notes', 2000],
  ];

  for (const [field, maxLen] of stringFields) {
    if (raw[field] !== undefined) {
      if (typeof raw[field] !== 'string' || raw[field].length > maxLen) {
        return { ok: false, error: `Invalid "${String(field)}" (max ${maxLen} chars).` };
      }
      (updates as Record<string, unknown>)[field] = raw[field].trim();
    }
  }

  return { ok: true, value: { updates, expectedVersion } };
}

export function validateShaClaim(raw: unknown): ValidationResult<ShaClaim> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Claim payload must be an object.' };
  }
  const id = asBoundedString(raw.id, 128);
  if (!id || !isValidDocId(id)) {
    return { ok: false, error: 'Invalid or missing claim "id".' };
  }
  const memberId = asBoundedString(raw.memberId ?? 'SHA-PENDING', 80) || 'SHA-PENDING';
  const diagnosis = asBoundedString(raw.diagnosis, 300);
  if (!diagnosis) {
    return { ok: false, error: 'Missing or invalid "diagnosis" (max 300 chars).' };
  }
  const icdCode = asBoundedString(raw.icdCode ?? 'R69', 32) || 'R69';
  const tariffCode = asBoundedString(raw.tariffCode ?? 'SHA-GEN-01', 64) || 'SHA-GEN-01';
  const tariffName = asBoundedString(raw.tariffName ?? 'Standard Outpatient/Inpatient Tariff', 160) || 'Standard Outpatient/Inpatient Tariff';

  const originalAmount = asFiniteNumber(raw.originalAmount ?? 0, 0, MAX_KES_AMOUNT);
  if (originalAmount === undefined) {
    return { ok: false, error: 'Invalid "originalAmount".' };
  }
  const cappedAmount = asFiniteNumber(raw.cappedAmount ?? originalAmount, 0, MAX_KES_AMOUNT);
  if (cappedAmount === undefined) {
    return { ok: false, error: 'Invalid "cappedAmount".' };
  }
  const status = (raw.status ?? 'Action Required') as ShaClaim['status'];
  if (!SHA_CLAIM_STATUSES.includes(status)) {
    return { ok: false, error: `Invalid claim "status". Allowed: ${SHA_CLAIM_STATUSES.join(', ')}.` };
  }

  const claim: ShaClaim = {
    id,
    memberId,
    diagnosis,
    icdCode,
    tariffCode,
    tariffName,
    originalAmount,
    cappedAmount,
    status,
  };

  if (raw.issueType !== undefined) {
    if (!SHA_ISSUE_TYPES.includes(raw.issueType as NonNullable<ShaClaim['issueType']>)) {
      return { ok: false, error: 'Invalid "issueType".' };
    }
    claim.issueType = raw.issueType as NonNullable<ShaClaim['issueType']>;
  }
  if (raw.issueDescription !== undefined) {
    const v = asBoundedString(raw.issueDescription, 1000);
    if (v) claim.issueDescription = v;
  }
  if (raw.recommendedFix !== undefined) {
    const v = asBoundedString(raw.recommendedFix, 500);
    if (v) claim.recommendedFix = v;
  }

  return { ok: true, value: claim };
}

export function validateShaClaimPatch(
  raw: unknown
): ValidationResult<{ updates: Partial<ShaClaim>; expectedVersion?: number }> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Claim update payload must be an object.' };
  }
  const updates: Partial<ShaClaim> = {};
  let expectedVersion: number | undefined;

  if (raw.expectedVersion !== undefined) {
    const v = asFiniteNumber(raw.expectedVersion, 1, 1_000_000);
    if (v === undefined || !Number.isInteger(v)) {
      return { ok: false, error: 'Invalid "expectedVersion".' };
    }
    expectedVersion = v;
  }

  if (raw.status !== undefined) {
    if (!SHA_CLAIM_STATUSES.includes(raw.status as ShaClaim['status'])) {
      return { ok: false, error: `Invalid claim "status". Allowed: ${SHA_CLAIM_STATUSES.join(', ')}.` };
    }
    updates.status = raw.status as ShaClaim['status'];
  }
  if (raw.issueType !== undefined) {
    if (!SHA_ISSUE_TYPES.includes(raw.issueType as NonNullable<ShaClaim['issueType']>)) {
      return { ok: false, error: 'Invalid "issueType".' };
    }
    updates.issueType = raw.issueType as NonNullable<ShaClaim['issueType']>;
  }
  if (raw.originalAmount !== undefined) {
    const v = asFiniteNumber(raw.originalAmount, 0, MAX_KES_AMOUNT);
    if (v === undefined) return { ok: false, error: 'Invalid "originalAmount".' };
    updates.originalAmount = v;
  }
  if (raw.cappedAmount !== undefined) {
    const v = asFiniteNumber(raw.cappedAmount, 0, MAX_KES_AMOUNT);
    if (v === undefined) return { ok: false, error: 'Invalid "cappedAmount".' };
    updates.cappedAmount = v;
  }

  const stringFields: Array<[keyof ShaClaim, number]> = [
    ['memberId', 80],
    ['diagnosis', 300],
    ['icdCode', 32],
    ['tariffCode', 64],
    ['tariffName', 160],
    ['issueDescription', 1000],
    ['recommendedFix', 500],
  ];

  for (const [field, maxLen] of stringFields) {
    if (raw[field] !== undefined) {
      if (typeof raw[field] !== 'string' || raw[field].length > maxLen) {
        return { ok: false, error: `Invalid "${String(field)}" (max ${maxLen} chars).` };
      }
      (updates as Record<string, unknown>)[field] = raw[field].trim();
    }
  }

  return { ok: true, value: { updates, expectedVersion } };
}

export function validateRecoveryEntry(raw: unknown): ValidationResult<RecoveryLogEntry> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Recovery log payload must be an object.' };
  }
  const id = asBoundedString(raw.id, 128);
  if (!id || !isValidDocId(id)) {
    return { ok: false, error: 'Invalid or missing recovery entry "id".' };
  }
  const debtItemId = asBoundedString(raw.debtItemId ?? id, 128) || id;
  const patientRef = asBoundedString(raw.patientRef ?? 'PAT-ANON', 120) || 'PAT-ANON';
  const procedureName = asBoundedString(raw.procedureName ?? 'Clinical Service', 240) || 'Clinical Service';
  const detectedKes = asFiniteNumber(raw.detectedKes ?? 0, 0, MAX_KES_AMOUNT);
  const actionedKes = asFiniteNumber(raw.actionedKes ?? 0, 0, MAX_KES_AMOUNT);
  const collectedKes = asFiniteNumber(raw.collectedKes ?? 0, 0, MAX_KES_AMOUNT);
  if (detectedKes === undefined || actionedKes === undefined || collectedKes === undefined) {
    return { ok: false, error: 'Invalid KES amount on recovery log entry.' };
  }
  const attribution = (raw.attribution ?? 'manually_identified') as FlagAttribution;
  if (!ATTRIBUTIONS.includes(attribution)) {
    return { ok: false, error: 'Invalid "attribution".' };
  }
  const status = (raw.status ?? 'pending') as FlagStatus;
  if (!FLAG_STATUSES.includes(status)) {
    return { ok: false, error: 'Invalid "status".' };
  }
  const date = asBoundedString(raw.date ?? new Date().toISOString().split('T')[0], 32);
  if (!date || !DATE_RE.test(date)) {
    return { ok: false, error: 'Invalid "date".' };
  }

  const entry: RecoveryLogEntry = {
    id,
    debtItemId,
    patientRef,
    procedureName,
    detectedKes,
    actionedKes,
    collectedKes,
    attribution,
    date,
    status,
  };
  if (raw.invoiceRef !== undefined) {
    const v = asBoundedString(raw.invoiceRef, 100);
    if (v) entry.invoiceRef = v;
  }
  if (raw.resolutionNote !== undefined) {
    const v = asBoundedString(raw.resolutionNote, 1000);
    if (v) entry.resolutionNote = v;
  }
  return { ok: true, value: entry };
}

export function validateBaselineConfig(raw: unknown): ValidationResult<Partial<BaselineConfig>> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Baseline config must be an object.' };
  }
  const out: Partial<BaselineConfig> = {};
  if (raw.startDate !== undefined) {
    const v = asBoundedString(raw.startDate, 32);
    if (!v || !DATE_RE.test(v)) return { ok: false, error: 'Invalid "startDate".' };
    out.startDate = v;
  }
  if (raw.endDate !== undefined) {
    const v = asBoundedString(raw.endDate, 32);
    if (!v || !DATE_RE.test(v)) return { ok: false, error: 'Invalid "endDate".' };
    out.endDate = v;
  }
  if (raw.baselineWeeks !== undefined) {
    const v = asFiniteNumber(raw.baselineWeeks, 1, 104);
    if (v === undefined) return { ok: false, error: 'Invalid "baselineWeeks" (must be 1-104).' };
    out.baselineWeeks = Math.round(v);
  }
  if (raw.preKaziraLeakageRateKes !== undefined) {
    const v = asFiniteNumber(raw.preKaziraLeakageRateKes, 0, MAX_KES_AMOUNT);
    if (v === undefined) return { ok: false, error: 'Invalid "preKaziraLeakageRateKes".' };
    out.preKaziraLeakageRateKes = v;
  }
  if (raw.hospitalName !== undefined) {
    const v = asBoundedString(raw.hospitalName, 200);
    if (!v) return { ok: false, error: 'Invalid "hospitalName".' };
    out.hospitalName = v;
  }
  return { ok: true, value: out };
}

export interface ProfileUpdatePayload {
  name?: string;
  title?: string;
  department?: string;
  phone?: string;
}

export function validateProfileUpdate(raw: unknown): ValidationResult<ProfileUpdatePayload> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Profile update payload must be an object.' };
  }
  const out: ProfileUpdatePayload = {};
  if (raw.name !== undefined) {
    const v = asBoundedString(raw.name, 120);
    if (!v) return { ok: false, error: 'Name must be 1-120 characters.' };
    out.name = v;
  }
  if (raw.title !== undefined) {
    const v = asBoundedString(raw.title, 120);
    if (!v) return { ok: false, error: 'Title must be 1-120 characters.' };
    out.title = v;
  }
  if (raw.department !== undefined) {
    if (typeof raw.department !== 'string' || raw.department.length > 160) {
      return { ok: false, error: 'Department must be at most 160 characters.' };
    }
    out.department = raw.department.trim();
  }
  if (raw.phone !== undefined) {
    if (typeof raw.phone !== 'string' || (raw.phone.trim() !== '' && !isValidKenyanPhone(raw.phone))) {
      return { ok: false, error: 'Please enter a valid phone number.' };
    }
    out.phone = raw.phone.trim();
  }
  if (Object.keys(out).length === 0) {
    return { ok: false, error: 'No editable profile fields provided.' };
  }
  return { ok: true, value: out };
}

export interface FacilityMemberInput {
  email: string;
  name: string;
  role: FacilityMemberRole;
  department?: string;
}

export function validateFacilityMemberInput(raw: unknown): ValidationResult<FacilityMemberInput> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Team member payload must be an object.' };
  }
  if (!isValidEmail(raw.email)) {
    return { ok: false, error: 'Valid email address is required.' };
  }
  const name = asBoundedString(raw.name, 120);
  if (!name) {
    return { ok: false, error: 'Member full name is required (max 120 chars).' };
  }
  const role = raw.role as FacilityMemberRole;
  if (!FACILITY_MEMBER_ROLES.includes(role)) {
    return { ok: false, error: `Invalid role. Allowed: ${FACILITY_MEMBER_ROLES.join(', ')}.` };
  }
  const out: FacilityMemberInput = {
    email: raw.email.trim().toLowerCase(),
    name,
    role,
  };
  if (raw.department !== undefined && raw.department !== '') {
    const dept = asBoundedString(raw.department, 160);
    if (!dept) return { ok: false, error: 'Invalid department (max 160 chars).' };
    out.department = dept;
  }
  return { ok: true, value: out };
}

export interface FacilityMemberPatch {
  role?: FacilityMemberRole;
  status?: (typeof MEMBER_STATUSES)[number];
  department?: string;
}

export function validateFacilityMemberPatch(raw: unknown): ValidationResult<FacilityMemberPatch> {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'Member update payload must be an object.' };
  }
  const out: FacilityMemberPatch = {};
  if (raw.role !== undefined) {
    if (!FACILITY_MEMBER_ROLES.includes(raw.role as FacilityMemberRole)) {
      return { ok: false, error: `Invalid role. Allowed: ${FACILITY_MEMBER_ROLES.join(', ')}.` };
    }
    out.role = raw.role as FacilityMemberRole;
  }
  if (raw.status !== undefined) {
    if (!MEMBER_STATUSES.includes(raw.status as (typeof MEMBER_STATUSES)[number])) {
      return { ok: false, error: `Invalid status. Allowed: ${MEMBER_STATUSES.join(', ')}.` };
    }
    out.status = raw.status as (typeof MEMBER_STATUSES)[number];
  }
  if (raw.department !== undefined) {
    if (typeof raw.department !== 'string' || raw.department.length > 160) {
      return { ok: false, error: 'Department must be at most 160 characters.' };
    }
    out.department = raw.department.trim();
  }
  if (Object.keys(out).length === 0) {
    return { ok: false, error: 'No updatable member fields provided.' };
  }
  return { ok: true, value: out };
}
