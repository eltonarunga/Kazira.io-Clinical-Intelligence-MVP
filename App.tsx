import React, { useState, useEffect, Suspense, lazy } from 'react';
import { Toaster, toast } from 'sonner';
import { 
  History, 
  X, 
  Trash2, 
  ChevronRight
} from 'lucide-react';
import { AppStatus, ReportOutput, OnboardingStep, DebtItem, RecoveryLogEntry, NavTab, UserProfile, MetricSummary, Language } from './types';
import { DEFAULT_CLINIC_DATA } from './constants';
import { INITIAL_DEBT_ITEMS, INITIAL_RECOVERY_ENTRIES } from './constants/sampleDebts';
import { PROFILES, DEFAULT_PROFILE, GUEST_PROFILE } from './constants/profiles';
import { generateNarrativeReport, auditReport, extractMetrics } from './services/geminiService';
import { processClinicData } from './utils/dataPipeline';
import { trackEvent, trackPageView } from './utils/analytics';
import { safeStorage } from './utils/storage';
import { getInitialTheme, applyTheme, Theme } from './utils/theme';
import { apiService, ApiError } from './services/apiService';
import { 
  signOutFirebase, 
  saveDebtToFirestore,
  saveRecoveryLogToFirestore,
  updateUserSelfProfileInFirestore
} from './services/firebase';
import ErrorBoundary from './components/ErrorBoundary';
import CookieConsent from './components/CookieConsent';
import Onboarding from './components/Onboarding';
import Sidebar from './components/Sidebar';
import AppHeader from './components/AppHeader';
import AppFooter from './components/AppFooter';
// Dedicated Design Views
import OverviewRecoveryView from './components/views/OverviewRecoveryView';
import UnbilledGapLedgerView from './components/views/UnbilledGapLedgerView';
import ShaClaimsView from './components/views/ShaClaimsView';
import AiAuditView from './components/views/AiAuditView';
import IntegrationsView from './components/views/IntegrationsView';
import ProfileView from './components/views/ProfileView';
import SignInView from './components/auth/SignInView';
import { NotFoundView } from './components/views/NotFoundView';

// Lazy load modal dialogues
const Modal = lazy(() => import('./components/Modal'));
const TermsOfService = lazy(() => import('./components/TermsOfService'));
const PrivacyPolicy = lazy(() => import('./components/PrivacyPolicy'));
const DataProcessingAgreement = lazy(() => import('./components/DataProcessingAgreement'));
const FeedbackWidget = lazy(() => import('./components/FeedbackWidget'));
const DataManagement = lazy(() => import('./components/DataManagement'));
const Settings = lazy(() => import('./components/Settings'));
const FaqModal = lazy(() => import('./components/FaqModal'));
const CsvIngestionModal = lazy(() => import('./components/CsvIngestionModal'));

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isDesktopSidebarOpen, setIsDesktopSidebarOpen] = useState(true);

  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setIsMobileSidebarOpen(prev => !prev);
    } else {
      setIsDesktopSidebarOpen(prev => !prev);
    }
  };

  // Core Data States
  const [status, setStatus] = useState<AppStatus>(AppStatus.IDLE);
  const [lang] = useState<Language>(() => {
    return (safeStorage.getItem('kazira_lang') as Language) || 'en';
  });

  // Theme Management (Primarily White default with Dark Mode option)
  const [theme, setTheme] = useState<Theme>(() => getInitialTheme());

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const handleToggleTheme = () => {
    const nextTheme: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    applyTheme(nextTheme);
    showCustomToast(
      nextTheme === 'dark' ? 'Dark Mode' : 'Light Mode (Primarily White)',
      nextTheme === 'dark' ? 'Switched to low-light graphite palette.' : 'Switched to primarily white canvas.',
      'info'
    );
  };

  const [report, setReport] = useState<ReportOutput | null>(null);

  // Authentication State
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    const stored = safeStorage.getItem('kazira_authenticated');
    if (stored === 'true') return true;
    if (stored === 'false') return false;
    // Check if an active profile was previously explicitly saved
    const activeStored = safeStorage.getItem('kazira_active_profile');
    if (activeStored) {
      try {
        const parsed = JSON.parse(activeStored);
        if (parsed?.id && parsed?.email) return true;
      } catch (e) {}
    }
    return false;
  });

  // Active User Profile State & Registered Profiles Registry
  const [registeredProfiles, setRegisteredProfiles] = useState<UserProfile[]>(() => {
    try {
      const stored = safeStorage.getItem('kazira_registered_profiles');
      if (stored) return JSON.parse(stored);
    } catch (e) {}
    return [];
  });

  const [activeProfile, setActiveProfile] = useState<UserProfile>(() => {
    try {
      const stored = safeStorage.getItem('kazira_active_profile');
      if (stored) {
        const parsed = JSON.parse(stored);
        // Check static default profiles
        const validProfile = PROFILES.find(p => p.id === parsed?.id);
        if (validProfile) return validProfile;

        // Check dynamically registered facility profiles
        const regStored = safeStorage.getItem('kazira_registered_profiles');
        if (regStored) {
          const registered = JSON.parse(regStored);
          const validReg = registered.find((p: UserProfile) => p.id === parsed?.id);
          if (validReg) return validReg;
        }

        if (parsed?.id && parsed?.email && parsed?.facilityName) return parsed;
      }
    } catch (e) {}
    return DEFAULT_PROFILE;
  });

  // Onboarding Walkthrough State Machine
  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep>(() => {
    const completed = safeStorage.getItem('kazira_onboarding_completed');
    return completed === 'true' ? 'HIDDEN' : 'WELCOME';
  });

  const ONBOARDING_STEPS: OnboardingStep[] = [
    'WELCOME', 'DPIA_COMPLIANCE', 'BASELINE_CONFIG', 'DATA_INPUT', 'GENERATE', 'REPORT_OVERVIEW', 'RISKS', 'ACTIONS'
  ];

  // Modals
  const [isTermsOpen, setIsTermsOpen] = useState(false);
  const [isPrivacyOpen, setIsPrivacyOpen] = useState(false);
  const [isFaqOpen, setIsFaqOpen] = useState(false);
  const [isDpaOpen, setIsDpaOpen] = useState(false);
  const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
  const [isDataManagementOpen, setIsDataManagementOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isCsvIngestOpen, setIsCsvIngestOpen] = useState(false);
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<ReportOutput[]>([]);

  // Debts & Receivables State (Tenant-aware: guests see rich demo data, real users start clean)
  const [debts, setDebts] = useState<DebtItem[]>(() => {
    try {
      const storageKey = activeProfile.isGuest ? 'kazira_debt_items_guest' : `kazira_debt_items_${activeProfile.facilityCode}`;
      const stored = safeStorage.getItem(storageKey);
      if (stored) return JSON.parse(stored);
    } catch (e) {}
    return activeProfile.isGuest ? INITIAL_DEBT_ITEMS : [];
  });

  // Recovery Logbook Entries State
  const [logEntries, setLogEntries] = useState<RecoveryLogEntry[]>(() => {
    try {
      const storageKey = activeProfile.isGuest ? 'kazira_recovery_entries_guest' : `kazira_recovery_entries_${activeProfile.facilityCode}`;
      const stored = safeStorage.getItem(storageKey);
      if (stored) return JSON.parse(stored);
    } catch (e) {}
    return activeProfile.isGuest ? INITIAL_RECOVERY_ENTRIES : [];
  });

  // Synchronize debts & logbook when activeProfile changes (switching profiles / signing in)
  useEffect(() => {
    try {
      const storageKey = activeProfile.isGuest ? 'kazira_debt_items_guest' : `kazira_debt_items_${activeProfile.facilityCode}`;
      const storedDebts = safeStorage.getItem(storageKey);
      if (storedDebts) {
        setDebts(JSON.parse(storedDebts));
      } else {
        setDebts(activeProfile.isGuest ? INITIAL_DEBT_ITEMS : []);
      }

      const logStorageKey = activeProfile.isGuest ? 'kazira_recovery_entries_guest' : `kazira_recovery_entries_${activeProfile.facilityCode}`;
      const storedLogs = safeStorage.getItem(logStorageKey);
      if (storedLogs) {
        setLogEntries(JSON.parse(storedLogs));
      } else {
        setLogEntries(activeProfile.isGuest ? INITIAL_RECOVERY_ENTRIES : []);
      }
    } catch (e) {
      console.warn('Error synchronizing tenant records for profile:', e);
    }
  }, [activeProfile.id, activeProfile.facilityCode, activeProfile.isGuest]);

  // Ensure an active cryptographic session token is established on mount
  useEffect(() => {
    apiService.ensureSession().catch(err => {
      console.warn('[App] Session bootstrap note:', err);
    });
  }, []);

  // Redirect authenticated non-guest users to sign-in cleanly on 401 session expiry
  useEffect(() => {
    apiService.setUnauthorizedHandler((reason) => {
      if (!isAuthenticated || activeProfile.isGuest) return;
      apiService.clearSession();
      setIsAuthenticated(false);
      safeStorage.setItem('kazira_authenticated', 'false');
      toast.warning('Session Expired', {
        description: reason || 'Please sign in again to continue.',
      });
    });
    return () => apiService.setUnauthorizedHandler(null);
  }, [isAuthenticated, activeProfile.isGuest]);

  // Unified Toast Helper (Single Notification Pipeline)
  const showCustomToast = (
    title: string, 
    message: string, 
    type: 'success' | 'warn' | 'info' | 'sms' | 'audit' = 'success'
  ) => {
    // Single notification pipeline via Sonner (eliminates duplicate popups)
    if (type === 'warn') {
      toast.warning(title, { description: message });
    } else if (type === 'sms') {
      toast.info(`📱 ${title}`, { description: message });
    } else if (type === 'audit') {
      toast.info(`⚡ ${title}`, { description: message });
    } else {
      toast.success(title, { description: message });
    }
  };

  // Refined Authentication & Profile Logic
  const handleSignIn = (profile: UserProfile) => {
    setActiveProfile(profile);
    setIsAuthenticated(true);
    safeStorage.setItem('kazira_authenticated', 'true');
    safeStorage.setItem('kazira_active_profile', JSON.stringify(profile));
    showCustomToast(
      `Welcome, ${profile.name.split(',')[0]}`,
      `Signed in to ${profile.facilityName} (${profile.facilityCode}).`,
      'success'
    );
  };

  const handleSignUp = (newProfile: UserProfile) => {
    // Add to registered profiles list and persist locally (preserve teammates in same facility)
    setRegisteredProfiles(prev => {
      const filtered = prev.filter(p => p.id !== newProfile.id);
      const updated = [...filtered, newProfile];
      safeStorage.setItem('kazira_registered_profiles', JSON.stringify(updated));
      return updated;
    });

    // Enforce clean slate with zero mock data for the registered facility
    safeStorage.setItem(`kazira_debt_items_${newProfile.facilityCode}`, JSON.stringify([]));
    safeStorage.setItem(`kazira_recovery_entries_${newProfile.facilityCode}`, JSON.stringify([]));
    safeStorage.setItem(`kazira_sha_claims_${newProfile.facilityCode}`, JSON.stringify([]));

    // Backend registration is already performed in SignInView with a verified Firebase ID token

    // Clear active memory tables immediately
    setDebts([]);
    setLogEntries([]);

    // Establish active session
    setActiveProfile(newProfile);
    setIsAuthenticated(true);
    safeStorage.setItem('kazira_authenticated', 'true');
    safeStorage.setItem('kazira_active_profile', JSON.stringify(newProfile));

    // Launch zero-mock onboarding tour for the new facility
    safeStorage.setItem('kazira_onboarding_completed', 'false');
    setOnboardingStep('WELCOME');

    showCustomToast(
      'Facility Onboarded',
      `Welcome, ${newProfile.name.split(',')[0]}! ${newProfile.facilityName} initialized with clean slate ledgers.`,
      'success'
    );
  };

  const handleSignOut = () => {
    signOutFirebase().catch(() => {});
    apiService.clearSession();
    setIsAuthenticated(false);
    safeStorage.setItem('kazira_authenticated', 'false');
    showCustomToast(
      'Signed Out',
      'Your session has been securely terminated. Local encryption vault locked.',
      'info'
    );
  };

  const handleSwitchProfile = (profile: UserProfile) => {
    setActiveProfile(profile);
    setIsAuthenticated(true);
    safeStorage.setItem('kazira_authenticated', 'true');
    safeStorage.setItem('kazira_active_profile', JSON.stringify(profile));
    showCustomToast(
      `Switched Profile: ${profile.name}`,
      `Now viewing workspace as ${profile.title} (${profile.facilityName}).`,
      'success'
    );
  };

  const handleSignInAsGuest = () => {
    setActiveProfile(GUEST_PROFILE);
    setIsAuthenticated(true);
    safeStorage.setItem('kazira_authenticated', 'true');
    safeStorage.setItem('kazira_active_profile', JSON.stringify(GUEST_PROFILE));
    apiService.loginGuest().catch(err => {
      console.warn('[App] Guest session token issuance note:', err);
    });
    showCustomToast(
      'Guest Sandbox Mode Active',
      'Signed in as Guest Evaluator. You have full read-only access to unbilled recovery ledgers and AI audit patterns.',
      'info'
    );
  };

  const handleUpdateProfile = async (updated: UserProfile) => {
    const patch = {
      name: updated.name,
      title: updated.title,
      department: updated.department,
      phone: updated.phone,
    };

    if (!updated.isGuest) {
      const saved = await apiService.updateProfile(patch);
      setActiveProfile(saved);
      safeStorage.setItem('kazira_active_profile', JSON.stringify(saved));
      updateUserSelfProfileInFirestore(saved.id, {
        ...patch,
        avatarMonogram: saved.avatarMonogram,
      }).catch(e => console.warn('Firestore profile update notice:', e));
      return;
    }

    setActiveProfile(updated);
    safeStorage.setItem('kazira_active_profile', JSON.stringify(updated));
  };

  // Onboarding Navigation Logic
  const handleOnboardingNext = () => {
    const currentIndex = ONBOARDING_STEPS.indexOf(onboardingStep);
    if (currentIndex >= 0 && currentIndex < ONBOARDING_STEPS.length - 1) {
      setOnboardingStep(ONBOARDING_STEPS[currentIndex + 1]);
    } else {
      safeStorage.setItem('kazira_onboarding_completed', 'true');
      setOnboardingStep('COMPLETED');
      showCustomToast(
        'Onboarding Complete', 
        'Welcome to Kazira. Trigger recovery audits from the shortcut menu at any time.', 
        'success'
      );
    }
  };

  const handleOnboardingPrev = () => {
    const currentIndex = ONBOARDING_STEPS.indexOf(onboardingStep);
    if (currentIndex > 0) {
      setOnboardingStep(ONBOARDING_STEPS[currentIndex - 1]);
    }
  };

  const handleOnboardingClose = () => {
    safeStorage.setItem('kazira_onboarding_completed', 'true');
    setOnboardingStep('HIDDEN');
  };

  const isCurrentGuest = Boolean(activeProfile.isGuest);
  const currentFacilityCode = activeProfile.facilityCode || '14920';

  const handleUpdateDebt = (updatedItem: DebtItem) => {
    const previousItem = debts.find(d => d.id === updatedItem.id);
    const storageKey = isCurrentGuest ? 'kazira_debt_items_guest' : `kazira_debt_items_${currentFacilityCode}`;
    const updatedList = debts.map((d) => (d.id === updatedItem.id ? updatedItem : d));
    setDebts(updatedList);
    safeStorage.setItem(storageKey, JSON.stringify(updatedList));

    // Sync to full-stack server store with optimistic concurrency check
    apiService
      .updateDebtItem(updatedItem.id, updatedItem, isCurrentGuest, currentFacilityCode, previousItem?.version)
      .then(serverSaved => {
        if (serverSaved) {
          setDebts(prev => {
            const next = prev.map(d => (d.id === serverSaved.id ? serverSaved : d));
            safeStorage.setItem(storageKey, JSON.stringify(next));
            return next;
          });
        }
      })
      .catch(err => {
        if (err instanceof ApiError && err.status === 409) {
          showCustomToast(
            'Record Updated by Teammate',
            err.message || 'Reloading latest version from the server.',
            'warn'
          );
          apiService.fetchDebts(isCurrentGuest, currentFacilityCode).then(fresh => {
            setDebts(fresh);
            safeStorage.setItem(storageKey, JSON.stringify(fresh));
          });
        } else if (err instanceof ApiError) {
          showCustomToast('Sync Issue', err.message, 'warn');
        }
      });

    // Sync to cloud Firestore database
    if (!isCurrentGuest) {
      saveDebtToFirestore(currentFacilityCode, updatedItem).catch(e => console.warn('Firestore sync note:', e));
    }

    if (updatedItem.status === 'collected' || updatedItem.status === 'dismissed' || updatedItem.status === 'escalated') {
      const newEntry: RecoveryLogEntry = {
        id: `REC-${Date.now()}-${updatedItem.id}`,
        debtItemId: updatedItem.id,
        patientRef: updatedItem.patientRef,
        procedureName: updatedItem.procedureName,
        detectedKes: updatedItem.estimatedKes,
        actionedKes: updatedItem.estimatedKes,
        collectedKes: updatedItem.status === 'collected' ? (updatedItem.amountCollectedKes || updatedItem.estimatedKes) : 0,
        attribution: updatedItem.attribution,
        date: updatedItem.resolvedAt || new Date().toISOString().split('T')[0],
        status: updatedItem.status,
        invoiceRef: updatedItem.invoiceRef,
        resolutionNote: updatedItem.resolutionNote || (updatedItem.status === 'collected' ? 'Verified invoice payment' : '')
      };

      const updatedLog = [newEntry, ...logEntries.filter(l => l.debtItemId !== updatedItem.id)];
      setLogEntries(updatedLog);
      const logStorageKey = isCurrentGuest ? 'kazira_recovery_entries_guest' : `kazira_recovery_entries_${currentFacilityCode}`;
      safeStorage.setItem(logStorageKey, JSON.stringify(updatedLog));
      apiService.saveRecoveryEntry(newEntry, isCurrentGuest, currentFacilityCode).catch(err => {
        if (err instanceof ApiError) {
          showCustomToast('Recovery Log Sync Issue', err.message, 'warn');
        }
      });
      if (!isCurrentGuest) {
        saveRecoveryLogToFirestore(currentFacilityCode, newEntry).catch(e => console.warn('Firestore recovery log sync note:', e));
      }
    }
  };

  const handleAddDebt = (newItem: DebtItem) => {
    const updatedList = [newItem, ...debts];
    setDebts(updatedList);
    const storageKey = isCurrentGuest ? 'kazira_debt_items_guest' : `kazira_debt_items_${currentFacilityCode}`;
    safeStorage.setItem(storageKey, JSON.stringify(updatedList));
    apiService.saveDebtItem(newItem, isCurrentGuest, currentFacilityCode).catch(err => {
      if (err instanceof ApiError) {
        showCustomToast('Debt Save Rejected', err.message, 'warn');
      }
    });

    // Sync to cloud Firestore database
    if (!isCurrentGuest) {
      saveDebtToFirestore(currentFacilityCode, newItem).catch(e => console.warn('Firestore sync note:', e));
    }
  };

  const handleBatchAddDebts = async (newItems: DebtItem[]) => {
    if (!newItems || newItems.length === 0) return;
    const updatedList = [...newItems, ...debts];
    setDebts(updatedList);
    const storageKey = isCurrentGuest ? 'kazira_debt_items_guest' : `kazira_debt_items_${currentFacilityCode}`;
    safeStorage.setItem(storageKey, JSON.stringify(updatedList));
    try {
      await apiService.saveDebtItemsBatch(newItems, isCurrentGuest, currentFacilityCode);
    } catch (err: any) {
      showCustomToast('Batch Import Rejected', err?.message || 'One or more rows failed validation.', 'warn');
      return;
    }

    // Sync to cloud Firestore database
    if (!isCurrentGuest) {
      newItems.forEach(item => {
        saveDebtToFirestore(currentFacilityCode, item).catch(e => console.warn('Firestore batch sync note:', e));
      });
    }

    showCustomToast(
      'CSV Records Ingested',
      `Successfully loaded ${newItems.length} procedural records into your unbilled ledger under KDPA pseudonymisation.`,
      'success'
    );
  };

  const clearHistory = () => {
    setHistory([]);
    safeStorage.removeItem('kazira_history');
    trackEvent('data_deleted');
    showCustomToast('History Cleared', 'All stored reports removed from local storage.', 'info');
  };

  useEffect(() => {
    // Check server status
    apiService.getSystemStatus().then(statusData => {
      setServerOnline(Boolean(statusData));
    });

    // Synchronize registered profiles only for verified supervisory oversight roles
    if (activeProfile.role === 'moh' || activeProfile.role === 'county_health') {
      apiService.fetchRegisteredProfiles().then(serverProfiles => {
        if (serverProfiles && serverProfiles.length > 0) {
          setRegisteredProfiles(prev => {
            const map = new Map<string, UserProfile>();
            prev.forEach(p => map.set(p.id, p));
            serverProfiles.forEach(p => map.set(p.id, p));
            const merged = Array.from(map.values());
            safeStorage.setItem('kazira_registered_profiles', JSON.stringify(merged));
            return merged;
          });
        }
      }).catch(() => {});
    }

    // Tenant-isolated data fetching
    apiService.fetchDebts(isCurrentGuest, currentFacilityCode).then(serverDebts => {
      if (serverDebts && serverDebts.length > 0) {
        setDebts(serverDebts);
      } else if (isCurrentGuest) {
        setDebts(INITIAL_DEBT_ITEMS);
      } else {
        setDebts([]);
      }
    });

    apiService.fetchRecoveryLog(isCurrentGuest, currentFacilityCode).then(serverLogs => {
      if (serverLogs && serverLogs.length > 0) {
        setLogEntries(serverLogs);
      } else if (isCurrentGuest) {
        setLogEntries(INITIAL_RECOVERY_ENTRIES);
      } else {
        setLogEntries([]);
      }
    });

    let savedHistory = [];
    try {
      const stored = safeStorage.getItem('kazira_history');
      if (stored) {
        savedHistory = JSON.parse(stored);
        if (!Array.isArray(savedHistory)) {
          savedHistory = [];
        }
      }
    } catch (e) {
      console.error('Failed to parse clinic history state from storage:', e);
      safeStorage.removeItem('kazira_history');
    }
    setHistory(savedHistory);
  }, [isCurrentGuest, currentFacilityCode]);

  // Dynamic Document Title and Pageview Analytics
  useEffect(() => {
    const titles: Record<NavTab, string> = {
      overview: 'Overview & Revenue Recovery | Kazira Clinical Intelligence',
      debts: 'Unbilled Gap Ledger & Receivables | Kazira Clinical Intelligence',
      sha_claims: 'Social Health Authority (SHA) Claims | Kazira Clinical Intelligence',
      ai_audit: 'Gemini Healthcare Agent & Skills Studio | Kazira Clinical Intelligence',
      integrations: 'KenyaEMR & MoH DHIS2 Gateways | Kazira Clinical Intelligence',
      profile: 'Practitioner Profile & Security | Kazira Clinical Intelligence',
    };
    document.title = titles[activeTab] || 'Kazira Clinical Intelligence | Stop Healthcare Revenue Leakage';
    trackPageView(activeTab);
  }, [activeTab]);

  // Trigger Gemini 3.8 Dual Loop Audit Grounded in Deterministic Reconciliation
  const handleTriggerAudit = async () => {
    try {
      setStatus(AppStatus.GENERATING_NARRATIVE);
      showCustomToast('Deterministic AI Audit Triggered', 'Reconciling clinical procedures against billing ledger...', 'audit');

      const isCurrentGuest = activeProfile.isGuest || activeProfile.role === 'guest';
      const currentFacilityCode = activeProfile.facilityCode || 'MFL #14920';

      // 1. DETERMINISTIC RECONCILIATION PASS (GROUND TRUTH)
      const proceduresToReconcile = debts.map(d => ({
        id: d.id,
        patientPseudonym: d.patientRef,
        procedureCode: d.icd10Code || d.gapType || 'CLIN-PROC',
        procedureName: d.procedureName,
        standardTariffKes: d.estimatedKes,
        department: d.department || 'General Practice',
        doctorName: d.doctorName || 'Attending Physician',
        encounterDate: d.datePerformed || new Date().toISOString().split('T')[0]
      }));

      const reconData = await apiService.reconcileBilling(
        proceduresToReconcile,
        [],
        isCurrentGuest,
        currentFacilityCode
      );

      let deterministicSummary = '';
      let deterministicMetrics: MetricSummary | null = null;

      if (reconData && reconData.reconciliation) {
        const r = reconData.reconciliation;
        deterministicSummary = reconData.summaryText || '';
        deterministicMetrics = {
          revenueThisWeek: r.totalBilledRevenueKes > 0 ? r.totalBilledRevenueKes : (isCurrentGuest ? 2450000 : 0),
          revenueLastWeek: isCurrentGuest ? 2180000 : 0,
          utilization: isCurrentGuest ? 78.5 : 0,
          cancellations: isCurrentGuest ? 12 : 0,
          unbilledRevenueKes: r.totalUnbilledRevenueKes,
          shaReimbursementPendingKes: isCurrentGuest ? 310000 : 0,
          shaClaimVolume: r.totalProceduresPerformed,
          procedureMix: Object.entries(r.departmentBreakdown).map(([dept, d]: [string, any]) => ({
            name: dept,
            value: d.unbilledKes
          })),
          practitionerPerformance: Object.entries(r.practitionerBreakdown).map(([doc, p]: [string, any]) => ({
            name: doc,
            patients: p.totalProcedures
          }))
        };
      }

      // Ground prompt in deterministic calculation
      const cleanedData = processClinicData(DEFAULT_CLINIC_DATA);
      const groundedPrompt = deterministicSummary
        ? `${deterministicSummary}\n\nCLINICAL CONTEXT & OPERATIONAL ENCOUNTER LOG:\n${cleanedData}`
        : cleanedData;

      // 2. STAGE 1: EXECUTIVE NARRATIVE SYNTHESIS (Grounded strictly in deterministic numbers)
      const [narrative, extractedMetrics] = await Promise.all([
        generateNarrativeReport(groundedPrompt),
        extractMetrics(groundedPrompt)
      ]);

      // 3. STAGE 2: MATHEMATICAL & LOGIC AUDIT PASS
      setStatus(AppStatus.AUDITING);
      const audit = await auditReport(groundedPrompt, narrative);

      // Prefer deterministic metrics; fall back to extracted metrics if unavailable
      const finalMetrics = deterministicMetrics || extractedMetrics;

      const newReport: ReportOutput = {
        narrative,
        audit,
        metrics: finalMetrics,
        timestamp: new Date().toLocaleString()
      };

      setReport(newReport);
      setStatus(AppStatus.SUCCESS);

      const updatedHistory = [newReport, ...history].slice(0, 10);
      setHistory(updatedHistory);
      safeStorage.setItem('kazira_history', JSON.stringify(updatedHistory));
      apiService.saveReport(newReport, isCurrentGuest, currentFacilityCode).catch(err => {
        if (err instanceof ApiError) {
          showCustomToast('Report Sync Issue', err.message, 'warn');
        }
      });

      showCustomToast(
        'Dual-Loop Audit Complete',
        'Narrative synthesized around verified deterministic reconciliation.',
        'success'
      );
    } catch (err: any) {
      console.error(err);
      setStatus(AppStatus.IDLE);
      showCustomToast(
        'Audit Incomplete',
        err?.message || 'Unable to complete the audit pass right now. Please try again.',
        'warn'
      );
    }
  };

  const isAuditing = status === AppStatus.GENERATING_NARRATIVE || status === AppStatus.AUDITING;

  // Unauthenticated Sovereign Login Gate
  if (!isAuthenticated) {
    return (
      <ErrorBoundary>
        <div className="min-h-screen bg-white dark:bg-[#0E0E0E] font-body text-on-surface antialiased transition-colors duration-200">
          <Toaster position="top-right" richColors />
          <SignInView 
            onSignIn={handleSignIn}
            onSignUp={handleSignUp}
            onSignInAsGuest={handleSignInAsGuest}
            onShowToast={showCustomToast}
            registeredProfiles={registeredProfiles}
            theme={theme}
            onToggleTheme={handleToggleTheme}
          />
        </div>
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <div className="min-h-screen flex flex-col bg-white dark:bg-[#0E0E0E] text-on-surface antialiased font-body-md transition-colors duration-200">
        <Toaster position="top-right" richColors />

        {/* Left Sovereign Sidebar / Hamburger Menu with all shortcuts */}
        <Sidebar 
          activeTab={activeTab}
          onTabChange={setActiveTab}
          isOpenMobile={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          isDesktopOpen={isDesktopSidebarOpen}
          activeProfile={activeProfile}
          profiles={[...PROFILES, ...registeredProfiles]}
          onSwitchProfile={handleSwitchProfile}
          onSignOut={handleSignOut}
          onNavigateToProfile={() => setActiveTab('profile')}
          onOpenSettings={() => setIsSettingsOpen(true)}
          onToggleHistory={() => setShowHistory(!showHistory)}
          onOpenCsvIngestion={() => setIsCsvIngestOpen(true)}
          historyCount={history.length}
          theme={theme}
          onToggleTheme={handleToggleTheme}
        />

        {/* Top Header */}
        <AppHeader 
          onToggleMobileSidebar={handleToggleSidebar}
          activeProfile={activeProfile}
          onNavigateToProfile={() => setActiveTab('profile')}
          onNavigateHome={() => setActiveTab('overview')}
          activeTab={activeTab}
          isDesktopSidebarOpen={isDesktopSidebarOpen}
          theme={theme}
          onToggleTheme={handleToggleTheme}
          onSignOut={handleSignOut}
        />

        {/* Main Content Workspace */}
        <main className={`${isDesktopSidebarOpen ? 'lg:pl-sidebar-width' : 'lg:pl-0'} pt-16 flex-1 flex flex-col min-w-0 transition-[padding,background-color] duration-200 bg-white dark:bg-[#0E0E0E]`}>
          <div className="w-full max-w-[1520px] mx-auto px-3 sm:px-gutter-desktop py-4 sm:py-space-xl flex-1 flex flex-col min-w-0">
            {activeTab === 'overview' && (
              <OverviewRecoveryView 
                onTriggerAudit={handleTriggerAudit}
                isAuditing={isAuditing}
                onShowToast={showCustomToast}
                debts={debts}
                onNavigateTab={setActiveTab}
                isGuest={isCurrentGuest}
                activeProfile={activeProfile}
                onOpenCsvIngestion={() => setIsCsvIngestOpen(true)}
                onUpdateDebt={handleUpdateDebt}
              />
            )}

            {activeTab === 'debts' && (
              <UnbilledGapLedgerView 
                debts={debts}
                onUpdateDebt={handleUpdateDebt}
                onAddDebt={handleAddDebt}
                onBatchAddDebts={handleBatchAddDebts}
                onOpenCsvIngestion={() => setIsCsvIngestOpen(true)}
                onShowToast={showCustomToast}
                isGuest={isCurrentGuest}
                activeProfile={activeProfile}
              />
            )}

            {activeTab === 'sha_claims' && (
              <ShaClaimsView 
                onShowToast={showCustomToast}
                isGuest={isCurrentGuest}
                facilityCode={activeProfile.facilityCode}
              />
            )}

            {activeTab === 'ai_audit' && (
              <AiAuditView 
                onTriggerAudit={handleTriggerAudit}
                isAuditing={isAuditing}
                latestReport={report}
                onShowToast={showCustomToast}
                isGuest={isCurrentGuest}
                activeProfile={activeProfile}
              />
            )}

            {activeTab === 'integrations' && (
              <IntegrationsView 
                onShowToast={showCustomToast}
                onOpenCsvIngestion={() => setIsCsvIngestOpen(true)}
                activeProfile={activeProfile}
              />
            )}

            {activeTab === 'profile' && (
              <ProfileView 
                activeProfile={activeProfile}
                profiles={[...PROFILES, ...registeredProfiles]}
                onUpdateProfile={handleUpdateProfile}
                onSwitchProfile={handleSwitchProfile}
                onSignOut={handleSignOut}
                onSignInAsGuest={handleSignInAsGuest}
                onShowToast={showCustomToast}
              />
            )}

            {!['overview', 'debts', 'sha_claims', 'ai_audit', 'integrations', 'profile'].includes(activeTab) && (
              <NotFoundView 
                onNavigateHome={() => setActiveTab('overview')}
                onNavigateTab={setActiveTab}
              />
            )}
          </div>

          {/* Institutional Sovereign Footer */}
          <AppFooter 
            activeProfile={activeProfile}
            serverOnline={serverOnline}
            onOpenFaq={() => setIsFaqOpen(true)}
            onOpenDpa={() => setIsDpaOpen(true)}
            onOpenTerms={() => setIsTermsOpen(true)}
            onOpenPrivacy={() => setIsPrivacyOpen(true)}
            onOpenFeedback={() => setIsFeedbackOpen(true)}
            onOpenDataManagement={() => setIsDataManagementOpen(true)}
          />
        </main>

        {/* History Modal Drawer */}
        {showHistory && (
          <div className="fixed inset-0 z-50 flex justify-end">
            <div 
              className="absolute inset-0 bg-ink/40 backdrop-blur-xs" 
              onClick={() => setShowHistory(false)} 
            />
            <div className="relative w-full max-w-md bg-surface-container-lowest h-full shadow-2xl animate-in slide-in-from-right duration-300 flex flex-col z-50 border-l border-outline-variant/30">
              <div className="p-space-lg border-b border-outline-variant/20 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <History className="text-primary" size={20} />
                  <h2 className="font-headline-md text-lg font-bold text-on-surface">Audit History Log</h2>
                </div>
                <button 
                  onClick={() => setShowHistory(false)}
                  className="p-1 rounded text-on-surface-variant hover:text-on-surface cursor-pointer"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-space-lg space-y-space-sm">
                {history.length === 0 ? (
                  <div className="text-center py-12">
                    <History size={40} className="mx-auto text-outline mb-3 opacity-40" />
                    <p className="text-on-surface-variant font-medium">No previous reports in this session.</p>
                  </div>
                ) : (
                  history.map((item, i) => (
                    <div 
                      key={i} 
                      className="p-space-base rounded bg-surface-container-low border border-outline-variant/20 hover:border-primary transition-all cursor-pointer"
                      onClick={() => {
                        setReport(item);
                        setActiveTab('ai_audit');
                        setShowHistory(false);
                      }}
                    >
                      <div className="flex justify-between items-start mb-1">
                        <span className="font-label-mono text-[11px] text-primary font-bold">{item.timestamp}</span>
                        <ChevronRight size={14} className="text-outline" />
                      </div>
                      <h3 className="font-body-sm text-body-sm font-semibold text-on-surface line-clamp-1">
                        Weekly Clinical Recovery Audit
                      </h3>
                      <div className="mt-2 flex gap-2">
                        <span className="px-2 py-0.5 bg-surface-container text-on-surface font-label-mono text-[10px] rounded font-semibold">
                          KES {(item.metrics?.revenueThisWeek ?? 0).toLocaleString()}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="p-space-base border-t border-outline-variant/20">
                <button 
                  onClick={clearHistory}
                  disabled={history.length === 0}
                  className="w-full py-2 bg-surface-container text-secondary hover:bg-secondary/10 font-body-sm text-body-sm font-semibold rounded transition-colors flex items-center justify-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  <Trash2 size={16} />
                  <span>Clear Audit History</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Lazy Loaded System Modals */}
        <Suspense fallback={null}>
          <Modal isOpen={isTermsOpen} onClose={() => setIsTermsOpen(false)} title="Terms of Service">
            <TermsOfService />
          </Modal>
          
          <Modal isOpen={isPrivacyOpen} onClose={() => setIsPrivacyOpen(false)} title="Privacy Policy">
            <PrivacyPolicy />
          </Modal>

          <Modal isOpen={isFaqOpen} onClose={() => setIsFaqOpen(false)} title="Frequently Asked Questions (FAQ)">
            <FaqModal onClose={() => setIsFaqOpen(false)} />
          </Modal>

          <Modal isOpen={isDpaOpen} onClose={() => setIsDpaOpen(false)} title="Data Processing Agreement (KDPA 2019)">
            <DataProcessingAgreement />
          </Modal>

          <Modal isOpen={isFeedbackOpen} onClose={() => setIsFeedbackOpen(false)} title="Clinical Feedback">
            <FeedbackWidget onClose={() => setIsFeedbackOpen(false)} />
          </Modal>

          <Modal isOpen={isDataManagementOpen} onClose={() => setIsDataManagementOpen(false)} title="Data Management & Vault">
            <DataManagement 
              onClearHistory={clearHistory} 
              onClose={() => setIsDataManagementOpen(false)} 
              onOpenCsvIngestion={() => setIsCsvIngestOpen(true)}
            />
          </Modal>

          <Modal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} title="System Settings">
            <Settings onClose={() => setIsSettingsOpen(false)} onThemeChanged={setTheme} activeProfile={activeProfile} />
          </Modal>

          {isCsvIngestOpen && (
            <CsvIngestionModal
              isOpen={isCsvIngestOpen}
              onClose={() => setIsCsvIngestOpen(false)}
              onIngestDebts={handleBatchAddDebts}
              onTriggerAudit={handleTriggerAudit}
              onShowToast={showCustomToast}
              isGuest={isCurrentGuest}
              facilityName={activeProfile.facilityName}
              facilityCode={activeProfile.facilityCode}
            />
          )}
        </Suspense>

        {/* Guided Onboarding Flow */}
        {onboardingStep !== 'HIDDEN' && onboardingStep !== 'COMPLETED' && (
          <Onboarding 
            currentStep={onboardingStep}
            onNext={handleOnboardingNext}
            onPrev={handleOnboardingPrev}
            onClose={handleOnboardingClose}
            segment={activeProfile.facilityType === 'public_faith' ? 'public' : 'private'}
            lang={lang}
          />
        )}

        <CookieConsent onOpenPrivacy={() => setIsPrivacyOpen(true)} />
      </div>
    </ErrorBoundary>
  );
};

export default App;
