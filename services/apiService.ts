import {
  DebtItem,
  RecoveryLogEntry,
  BaselineConfig,
  ReportOutput,
  ShaClaim,
  UserProfile,
  FacilityMember,
  FacilityMemberRole,
} from '../types';
import { safeStorage } from '../utils/storage';
import { INITIAL_DEBT_ITEMS, INITIAL_RECOVERY_ENTRIES, DEFAULT_BASELINE_CONFIG } from '../constants/sampleDebts';

export class ApiError extends Error {
  public readonly status: number;
  public readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export interface SystemStatus {
  status: string;
  version: string;
  uptime: number;
  compliance: {
    kdpa2019: string;
    dpiaStatus: string;
    pseudonymisationMethod: string;
    dataRetentionLimitDays: number;
  };
  aiEngine: {
    provider: string;
    narrativeModel: string;
    auditModel: string;
    isConfigured: boolean;
  };
  integrations: {
    dhis2Endpoint: string;
    dhis2Mode?: 'live' | 'sandbox';
    fhirEndpoint: string;
    fhirMode?: 'live' | 'sandbox';
    smsGateway: string;
    smsMode?: 'live' | 'sandbox';
  };
  stats: {
    totalDebtsTracked: number;
    pendingDebtsCount: number;
    recoveryLogEntries: number;
    storedReportsCount: number;
  };
  timestamp: string;
}

export function getAuthHeaders(targetFacilityCode?: string): Record<string, string> {
  const token = safeStorage.getItem('kazira_auth_token');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (targetFacilityCode) {
    headers['x-target-facility'] = targetFacilityCode;
  }
  return headers;
}

export class ApiService {
  private onUnauthorized: ((reason?: string) => void) | null = null;

  public setUnauthorizedHandler(handler: ((reason?: string) => void) | null): void {
    this.onUnauthorized = handler;
  }

  private notifyIfUnauthorized(res: Response, serverMessage?: string): void {
    if (res.status === 401 && this.onUnauthorized) {
      this.onUnauthorized(serverMessage || 'Your session expired. Please sign in again.');
    }
  }

  private async throwForHttpError(res: Response, fallbackMessage: string): Promise<never> {
    const err = await res.json().catch(() => ({}));
    const message = err.error || fallbackMessage;
    this.notifyIfUnauthorized(res, message);
    throw new ApiError(message, res.status, err.code);
  }

  private getHeaders(_isGuest: boolean = true, targetFacilityCode?: string): Record<string, string> {
    return getAuthHeaders(targetFacilityCode);
  }

  public clearSession(): void {
    safeStorage.removeItem('kazira_auth_token');
  }

  // Authentication via Verified Firebase ID Token
  public async loginWithFirebaseIdToken(
    idToken: string,
    profile?: UserProfile
  ): Promise<{ success: boolean; status?: number; code?: string; token?: string; profile?: UserProfile; user?: any; error?: string }> {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken, profile })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.token) {
        safeStorage.setItem('kazira_auth_token', data.token);
        return { ...data, status: res.status };
      }
      return {
        success: false,
        status: res.status,
        code: data.code,
        error: data.error || 'Firebase authentication failed.',
      };
    } catch (e: any) {
      console.warn('[ApiService] Firebase ID token login request notice:', e);
      return { success: false, error: e.message || 'Network error during sign-in.' };
    }
  }

  // Guest Sandbox Session
  public async loginGuest(): Promise<{ success: boolean; token?: string; user?: any }> {
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isGuest: true })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.token) {
          safeStorage.setItem('kazira_auth_token', data.token);
        }
        return data;
      }
    } catch (e) {
      console.warn('[ApiService] Guest session request notice:', e);
    }
    return { success: false };
  }

  // Ensure an active session token exists, bootstrapping a signed guest token if unauthenticated
  public async ensureSession(): Promise<string | null> {
    const existingToken = safeStorage.getItem('kazira_auth_token');
    if (existingToken) {
      return existingToken;
    }
    const guestRes = await this.loginGuest();
    return guestRes.token || null;
  }

  public async login(_emailOrMfl: string, _password?: string, _role?: string): Promise<{ success: boolean; token?: string }> {
    return await this.loginGuest();
  }

  // Register New Facility & Admin
  public async registerFacility(
    profile: UserProfile,
    _password?: string,
    idToken?: string
  ): Promise<{ success: boolean; status?: number; code?: string; profile?: UserProfile; token?: string; error?: string }> {
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile, idToken })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        if (data.token) {
          safeStorage.setItem('kazira_auth_token', data.token);
        }
        return { ...data, status: res.status };
      }
      return {
        success: false,
        status: res.status,
        code: data.code,
        error: data.error || 'Failed to register facility.',
      };
    } catch (e: any) {
      console.warn('[ApiService] Server registration request failed:', e);
      return { success: false, error: e.message || 'Network error during facility registration.' };
    }
  }

  // Update authenticated user's editable profile fields
  public async updateProfile(patch: {
    name?: string;
    title?: string;
    department?: string;
    phone?: string;
  }): Promise<UserProfile> {
    const res = await fetch('/api/auth/profile', {
      method: 'PUT',
      headers: getAuthHeaders(),
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || 'Failed to update profile.', res.status, data.code);
    }
    return data.profile as UserProfile;
  }

  // Facility Team & RBAC Management
  public async fetchFacilityMembers(targetFacilityCode?: string): Promise<FacilityMember[]> {
    const res = await fetch('/api/facility/members', {
      headers: getAuthHeaders(targetFacilityCode),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || 'Failed to load team members.', res.status, data.code);
    }
    return Array.isArray(data.members) ? data.members : [];
  }

  public async addFacilityMember(
    input: { email: string; name: string; role: FacilityMemberRole; department?: string },
    targetFacilityCode?: string
  ): Promise<FacilityMember> {
    const res = await fetch('/api/facility/members', {
      method: 'POST',
      headers: getAuthHeaders(targetFacilityCode),
      body: JSON.stringify(input),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || 'Failed to invite team member.', res.status, data.code);
    }
    return data.member as FacilityMember;
  }

  public async updateFacilityMember(
    memberId: string,
    patch: { role?: FacilityMemberRole; status?: 'active' | 'invited' | 'suspended'; department?: string },
    targetFacilityCode?: string
  ): Promise<FacilityMember> {
    const res = await fetch(`/api/facility/members/${encodeURIComponent(memberId)}`, {
      method: 'PATCH',
      headers: getAuthHeaders(targetFacilityCode),
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || 'Failed to update team member.', res.status, data.code);
    }
    return data.member as FacilityMember;
  }

  public async removeFacilityMember(memberId: string, targetFacilityCode?: string): Promise<void> {
    const res = await fetch(`/api/facility/members/${encodeURIComponent(memberId)}`, {
      method: 'DELETE',
      headers: getAuthHeaders(targetFacilityCode),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(data.error || 'Failed to remove team member.', res.status, data.code);
    }
  }

  // Deterministic Billing Reconciliation Engine Call
  public async reconcileBilling(
    procedures: any[],
    invoices: any[] = [],
    isGuest: boolean = true,
    facilityCode?: string
  ): Promise<{ success: boolean; reconciliation?: any; summaryText?: string }> {
    try {
      const res = await fetch('/api/reconcile/billing', {
        method: 'POST',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify({ procedures, invoices, syncToDebts: false })
      });
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('[ApiService] Reconcile billing request notice:', e);
    }
    return { success: false };
  }

  // Export Deterministic Billing Reconciliation as CSV
  public async exportReconciliationCsv(
    procedures: any[],
    invoices: any[] = [],
    isGuest: boolean = true,
    facilityCode?: string
  ): Promise<string> {
    try {
      const res = await fetch('/api/reconcile/export-csv', {
        method: 'POST',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify({ procedures, invoices })
      });
      if (res.ok) {
        return await res.text();
      }
    } catch (e) {
      console.warn('[ApiService] Export reconciliation CSV request notice:', e);
    }
    return '';
  }

  // Fetch Registered Profiles from Server (supervisory roles only)
  public async fetchRegisteredProfiles(): Promise<UserProfile[]> {
    try {
      const res = await fetch('/api/auth/profiles', {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const data = await res.json();
        if (data.profiles && Array.isArray(data.profiles)) {
          return data.profiles;
        }
      }
    } catch (e) {
      console.warn('[ApiService] Fetching registered profiles failed:', e);
    }
    return [];
  }

  // Check Backend Health
  public async checkBackendHealth(): Promise<{ online: boolean; uptimeSeconds?: number; environment?: string }> {
    try {
      const res = await fetch('/api/health');
      if (res.ok) {
        const data = await res.json();
        return { online: data.status === 'ok', uptimeSeconds: data.uptimeSeconds, environment: data.environment };
      }
    } catch (e) {
      // Backend offline or unreachable
    }
    return { online: false };
  }

  // System Health
  public async getSystemStatus(isGuest: boolean = true, facilityCode?: string): Promise<SystemStatus | null> {
    try {
      const res = await fetch(`/api/system/status?isGuest=${isGuest}&facilityCode=${encodeURIComponent(facilityCode || 'MFL #14920')}`, {
        headers: this.getHeaders(isGuest, facilityCode)
      });
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('[ApiService] Backend system/status unreachable, running in client-offline mode');
    }
    return null;
  }

  // Debts (Multi-tenant Partitioned: Real users get NO mock data, Guests get sandbox feel)
  public async fetchDebts(isGuest: boolean = true, facilityCode?: string): Promise<DebtItem[]> {
    const cacheKey = isGuest ? 'kazira_guest_debts' : `kazira_real_debts_${facilityCode || 'MFL #14920'}`;
    
    try {
      const res = await fetch(`/api/debts?isGuest=${isGuest}&facilityCode=${encodeURIComponent(facilityCode || 'MFL #14920')}`, {
        headers: this.getHeaders(isGuest, facilityCode)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.debts && Array.isArray(data.debts)) {
          safeStorage.setItem(cacheKey, JSON.stringify(data.debts));
          return data.debts;
        }
      } else if (res.status === 401) {
        const err = await res.json().catch(() => ({}));
        this.notifyIfUnauthorized(res, err.error);
        return isGuest ? INITIAL_DEBT_ITEMS : [];
      }
    } catch (e) {
      console.warn('[ApiService] Failed to fetch debts from server, checking local cache');
    }

    // Check cached partition
    const cached = safeStorage.getItem(cacheKey);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {
        // ignore
      }
    }

    // Strict separation: Guest gets demo items to feel the system; Real users get empty list!
    return isGuest ? INITIAL_DEBT_ITEMS : [];
  }

  public async saveDebtItem(item: DebtItem, isGuest: boolean = true, facilityCode?: string): Promise<DebtItem> {
    try {
      const res = await fetch('/api/debts', {
        method: 'POST',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify(item)
      });
      if (res.ok) {
        const data = await res.json();
        return data.debt || item;
      }
      if (res.status >= 400 && res.status < 500) {
        await this.throwForHttpError(res, 'Debt item rejected by server.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.warn('[ApiService] Server debt save failed, cached locally');
    }
    return item;
  }

  public async saveDebtItemsBatch(items: DebtItem[], isGuest: boolean = true, facilityCode?: string): Promise<DebtItem[]> {
    const cacheKey = isGuest ? 'kazira_guest_debts' : `kazira_real_debts_${facilityCode || 'MFL #14920'}`;
    try {
      const res = await fetch('/api/debts/batch', {
        method: 'POST',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify({ items })
      });
      if (res.ok) {
        const data = await res.json();
        const saved: DebtItem[] = Array.isArray(data.debts) ? data.debts : items;
        const current = await this.fetchDebts(isGuest, facilityCode);
        const merged = [...saved, ...current.filter(c => !saved.some(i => i.id === c.id))];
        safeStorage.setItem(cacheKey, JSON.stringify(merged));
        return saved;
      }
      if (res.status >= 400 && res.status < 500) {
        await this.throwForHttpError(res, 'Batch debt import rejected.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.warn('[ApiService] Server batch debt save failed, caching locally');
    }
    const current = await this.fetchDebts(isGuest, facilityCode);
    const merged = [...items, ...current.filter(c => !items.some(i => i.id === c.id))];
    safeStorage.setItem(cacheKey, JSON.stringify(merged));
    return items;
  }

  public async updateDebtItem(
    id: string,
    updates: Partial<DebtItem>,
    isGuest: boolean = true,
    facilityCode?: string,
    expectedVersion?: number
  ): Promise<DebtItem | null> {
    try {
      const payload = expectedVersion !== undefined ? { ...updates, expectedVersion } : updates;
      const res = await fetch(`/api/debts/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const data = await res.json();
        return data.debt || null;
      }
      if (res.status === 409 || res.status === 401 || res.status === 403 || res.status === 400) {
        await this.throwForHttpError(res, 'Could not update debt record.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.warn('[ApiService] Server debt update failed');
    }
    return null;
  }

  public async deleteDebtItem(id: string, isGuest: boolean = true, facilityCode?: string): Promise<boolean> {
    try {
      const res = await fetch(`/api/debts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: this.getHeaders(isGuest, facilityCode)
      });
      if (res.status === 401) {
        this.notifyIfUnauthorized(res);
      }
      return res.ok;
    } catch (e) {
      console.warn('[ApiService] Server debt deletion failed');
      return false;
    }
  }

  // Recovery Log (Real users get NO mock logs, Guests get demo logs)
  public async fetchRecoveryLog(isGuest: boolean = true, facilityCode?: string): Promise<RecoveryLogEntry[]> {
    const cacheKey = isGuest ? 'kazira_guest_recovery' : `kazira_real_recovery_${facilityCode || 'MFL #14920'}`;

    try {
      const res = await fetch(`/api/recovery-log?isGuest=${isGuest}&facilityCode=${encodeURIComponent(facilityCode || 'MFL #14920')}`, {
        headers: this.getHeaders(isGuest, facilityCode)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.entries && Array.isArray(data.entries)) {
          safeStorage.setItem(cacheKey, JSON.stringify(data.entries));
          return data.entries;
        }
      } else if (res.status === 401) {
        const err = await res.json().catch(() => ({}));
        this.notifyIfUnauthorized(res, err.error);
        return isGuest ? INITIAL_RECOVERY_ENTRIES : [];
      }
    } catch (e) {
      console.warn('[ApiService] Failed to fetch recovery log from server, checking cache');
    }

    const cached = safeStorage.getItem(cacheKey);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {
        // ignore
      }
    }
    return isGuest ? INITIAL_RECOVERY_ENTRIES : [];
  }

  public async saveRecoveryEntry(entry: RecoveryLogEntry, isGuest: boolean = true, facilityCode?: string): Promise<RecoveryLogEntry> {
    try {
      const res = await fetch('/api/recovery-log', {
        method: 'POST',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify(entry)
      });
      if (res.ok) {
        const data = await res.json();
        return data.entry || entry;
      }
      if (res.status >= 400 && res.status < 500) {
        await this.throwForHttpError(res, 'Recovery entry rejected by server.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.warn('[ApiService] Server recovery entry save failed');
    }
    return entry;
  }

  // Baseline Config
  public async fetchBaselineConfig(isGuest: boolean = true, facilityCode?: string): Promise<BaselineConfig> {
    try {
      const res = await fetch(`/api/baseline-config?isGuest=${isGuest}&facilityCode=${encodeURIComponent(facilityCode || 'MFL #14920')}`, {
        headers: this.getHeaders(isGuest, facilityCode)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.config) return data.config;
      }
    } catch (e) {
      console.warn('[ApiService] Baseline config fetch failed, using default');
    }
    return DEFAULT_BASELINE_CONFIG;
  }

  public async updateBaselineConfig(config: Partial<BaselineConfig>, isGuest: boolean = true, facilityCode?: string): Promise<BaselineConfig> {
    try {
      const res = await fetch('/api/baseline-config', {
        method: 'PUT',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify(config)
      });
      if (res.ok) {
        const data = await res.json();
        return data.config;
      }
      if (res.status >= 400 && res.status < 500) {
        await this.throwForHttpError(res, 'Baseline configuration rejected by server.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.warn('[ApiService] Baseline config update failed');
    }
    return { ...DEFAULT_BASELINE_CONFIG, ...config };
  }

  // Reports
  public async fetchReports(isGuest: boolean = true, facilityCode?: string): Promise<ReportOutput[]> {
    try {
      const res = await fetch(`/api/reports?isGuest=${isGuest}&facilityCode=${encodeURIComponent(facilityCode || 'MFL #14920')}`, {
        headers: this.getHeaders(isGuest, facilityCode)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.reports && Array.isArray(data.reports)) return data.reports;
      }
    } catch (e) {
      console.warn('[ApiService] Reports fetch failed');
    }
    return [];
  }

  public async saveReport(report: ReportOutput, isGuest: boolean = true, facilityCode?: string): Promise<void> {
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify(report)
      });
      if (!res.ok && res.status >= 400 && res.status < 500) {
        await this.throwForHttpError(res, 'Failed to save report.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.warn('[ApiService] Report server persistence failed');
    }
  }

  // Outbound DHIS2
  public async pushDHIS2Sync(payload: {
    mflCode: string;
    period: string;
    metrics: {
      shaClaimsTotal: number;
      shaReimbursementValue: number;
      rejectionRatePercent: number;
      primaryCareSubmissions: number;
    };
  }) {
    const res = await fetch('/api/dhis2/sync', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to sync with DHIS2 gateway');
    }
    return await res.json();
  }

  // Inbound FHIR
  public async fetchFHIREncounters(count: number = 20) {
    const res = await fetch(`/api/fhir/encounters?count=${count}`, {
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to fetch FHIR encounters');
    }
    return await res.json();
  }

  // SMS
  public async dispatchSMS(recipient: string, message: string, category?: string) {
    const res = await fetch('/api/sms/send', {
      method: 'POST',
      headers: getAuthHeaders(),
      body: JSON.stringify({ recipient, message, category })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to dispatch SMS notification');
    }
    return await res.json();
  }

  public async sendSMS(recipient: string, message: string, category?: string) {
    return this.dispatchSMS(recipient, message, category);
  }

  // ==========================================
  // SHA CLAIMS (Multi-Tenant Partitioned)
  // ==========================================
  public async fetchClaims(isGuest: boolean = true, facilityCode?: string): Promise<ShaClaim[]> {
    const cacheKey = isGuest ? 'kazira_guest_claims' : `kazira_sha_claims_${facilityCode || 'MFL #14920'}`;
    try {
      const res = await fetch(`/api/claims?isGuest=${isGuest}&facilityCode=${encodeURIComponent(facilityCode || 'MFL #14920')}`, {
        headers: this.getHeaders(isGuest, facilityCode)
      });
      if (res.ok) {
        const data = await res.json();
        if (data.claims && Array.isArray(data.claims)) {
          safeStorage.setItem(cacheKey, JSON.stringify(data.claims));
          return data.claims;
        }
      } else if (res.status === 401) {
        const err = await res.json().catch(() => ({}));
        this.notifyIfUnauthorized(res, err.error);
        return [];
      }
    } catch (e) {
      console.warn('[ApiService] Server claims fetch failed, loading local storage cache');
    }

    const cached = safeStorage.getItem(cacheKey);
    if (cached) {
      try {
        return JSON.parse(cached);
      } catch (e) {
        // Parse error
      }
    }
    return [];
  }

  public async saveClaim(claim: ShaClaim, isGuest: boolean = true, facilityCode?: string): Promise<ShaClaim> {
    try {
      const res = await fetch('/api/claims', {
        method: 'POST',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify(claim)
      });
      if (res.ok) {
        const data = await res.json();
        return data.claim || claim;
      }
      if (res.status >= 400 && res.status < 500) {
        await this.throwForHttpError(res, 'Claim rejected by server.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.warn('[ApiService] Server claim save failed');
    }
    return claim;
  }

  public async updateClaim(
    id: string,
    updates: Partial<ShaClaim>,
    isGuest: boolean = true,
    facilityCode?: string,
    expectedVersion?: number
  ): Promise<ShaClaim | null> {
    try {
      const payload = expectedVersion !== undefined ? { ...updates, expectedVersion } : updates;
      const res = await fetch(`/api/claims/${encodeURIComponent(id)}`, {
        method: 'PUT',
        headers: this.getHeaders(isGuest, facilityCode),
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const data = await res.json();
        return data.claim || null;
      }
      if (res.status === 409 || res.status === 401 || res.status === 403 || res.status === 400) {
        await this.throwForHttpError(res, 'Could not update SHA claim.');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      console.warn('[ApiService] Server claim update failed');
    }
    return null;
  }

  public async deleteClaim(id: string, isGuest: boolean = true, facilityCode?: string): Promise<boolean> {
    try {
      const res = await fetch(`/api/claims/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: this.getHeaders(isGuest, facilityCode)
      });
      if (res.ok) {
        return true;
      }
    } catch (e) {
      console.warn('[ApiService] Server claim deletion failed');
    }
    return false;
  }
}

export const apiService = new ApiService();
