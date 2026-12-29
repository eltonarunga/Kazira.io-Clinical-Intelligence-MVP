import { serverEnv, getEnvDiagnostics, logStartupEnvSummary } from './server/env';
import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { generateNarrative, auditReport, extractMetrics, isGeminiActive, getGeminiModelConfig } from './server/gemini';
import { runWeeklyReportJob, verifyCronSecret } from './server/weeklyReports';
import { serverStore, ConflictError, paginateItems } from './server/store';
import { processDHIS2Sync, fetchFHIRClinicalEncounters, sendSMSAlert } from './server/integrations';
import {
  applySecurityHeaders,
  attachRequestId,
  createRateLimiter,
  sanitizePayload,
  generateSessionToken,
  verifySessionToken,
  requireAuth,
  AuthenticatedUser,
} from './server/security';
import {
  reconcileProceduresAgainstInvoices,
  buildVerifiedDeterministicSummary,
  exportReconciliationToCsv,
} from './utils/deterministicBilling';
import {
  verifyFirebaseIdToken,
  getUserProfileFromFirestore,
  adminDb,
  isFirestoreAdminAvailable,
} from './server/firebaseAdmin';
import {
  HEALTHCARE_SKILLS_CATALOG,
  ECOSYSTEM_CONNECTORS,
  executeHealthcareSkill,
} from './server/healthcareSkills';
import {
  isValidDocId,
  isValidEmail,
  MAX_BATCH_SIZE,
  normalizeFacilityId,
  validateBaselineConfig,
  validateDebtItem,
  validateDebtPatch,
  validateFacilityMemberInput,
  validateFacilityMemberPatch,
  validatePaginationParams,
  validateProfileUpdate,
  validateRecoveryEntry,
  validateShaClaim,
  validateShaClaimPatch,
} from './utils/validation';
import { HumanSignOffStatus, UserProfile } from './types';

function getTenantContext(req: Request): {
  isGuest: boolean;
  facilityCode: string;
  facilityId: string;
  userId: string;
  role: string;
} {
  const user = (req as any).user as AuthenticatedUser | undefined;
  if (!user || !user.userId || !user.role) {
    throw new Error('Missing authenticated tenant context.');
  }
  const facilityCode = user.isGuest ? 'MFL #DEMO-01' : user.facilityCode || 'MFL #UNASSIGNED';
  return {
    isGuest: user.isGuest,
    facilityCode,
    facilityId: normalizeFacilityId(facilityCode),
    userId: user.userId,
    role: user.role,
  };
}

function handleRouteError(res: Response, err: any, fallbackMessage: string) {
  if (err instanceof ConflictError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  res.status(500).json({
    error: serverEnv.isProd ? fallbackMessage : err?.message || fallbackMessage,
  });
}

function getParamId(req: Request, name = 'id'): string {
  const raw = req.params[name];
  return Array.isArray(raw) ? raw[0] : String(raw || '');
}

const ALLOWED_SIGNOFF_STATUSES: readonly HumanSignOffStatus[] = [
  'pending_review',
  'approved',
  'rejected',
  'escalated',
];

async function startServer() {
  const app = express();
  const PORT = serverEnv.port;

  app.disable('x-powered-by');

  // 1. Security Headers, Request Correlation ID & Protected File Guard
  app.use(applySecurityHeaders);
  app.use(attachRequestId);

  // 2. JSON Body Parser with safe limits
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  // 3. Rate Limiters (configured via validated serverEnv)
  const apiLimiter = createRateLimiter({
    windowMs: serverEnv.rateLimit.windowMs,
    maxRequests: serverEnv.rateLimit.maxApiRequests,
    keyPrefix: 'api_general',
  });
  const aiLimiter = createRateLimiter({
    windowMs: serverEnv.rateLimit.windowMs,
    maxRequests: serverEnv.rateLimit.maxAiRequests,
    keyPrefix: 'api_ai',
    message: 'AI audit rate limit reached. Please wait a moment before requesting another clinical report.',
  });
  const authLimiter = createRateLimiter({
    windowMs: serverEnv.rateLimit.windowMs,
    maxRequests: 40,
    keyPrefix: 'api_auth',
    message: 'Too many authentication attempts. Please try again shortly.',
  });

  app.use('/api', apiLimiter);
  app.use('/api/ai', aiLimiter);
  app.use('/api/auth', authLimiter);

  // 4. Structured request logger for API routes (no tokens/PII logged)
  app.use((req, res, next) => {
    if (req.path.startsWith('/api')) {
      const startedAt = Date.now();
      res.on('finish', () => {
        const ms = Date.now() - startedAt;
        const reqId = (req as any).requestId || '-';
        console.log(`[API] ${req.method} ${req.path} ${res.statusCode} ${ms}ms reqId=${reqId}`);
      });
    }
    next();
  });

  // Auth middleware presets
  const tenantReadAuth = requireAuth({ allowGuest: true });
  const tenantWriteAuth = requireAuth({
    allowGuest: true,
    requireRoles: ['facility_admin', 'moh', 'county_health', 'guest'],
  });
  const facilityAdminAuth = requireAuth({
    allowGuest: false,
    requireRoles: ['facility_admin', 'moh', 'county_health'],
  });
  const authenticatedUserAuth = requireAuth({
    allowGuest: false,
  });
  const supervisoryAuth = requireAuth({
    allowGuest: false,
    requireRoles: ['moh', 'county_health'],
  });

  // ==========================================
  // AUTHENTICATION & SESSION MANAGEMENT
  // ==========================================
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      const sanitizedBody = sanitizePayload(req.body || {});
      const { idToken, isGuest, emailOrMfl, profile: clientProfile } = sanitizedBody;

      // 1. Guest Sandbox Session (strictly isolated to synthetic demo clinic 'MFL #DEMO-01')
      if (isGuest) {
        const guestToken = generateSessionToken('guest-sandbox', 'guest', 'MFL #DEMO-01');
        res.json({
          success: true,
          token: guestToken,
          user: {
            identifier: 'guest.evaluator@kazira.sandbox',
            name: 'Guest Health Auditor',
            role: 'guest',
            facilityCode: 'MFL #DEMO-01',
            facilityId: normalizeFacilityId('MFL #DEMO-01'),
            facilityName: 'Kazira Clinical Sandbox (Demo Clinic)',
            isGuest: true,
            issuedAt: new Date().toISOString(),
          },
        });
        return;
      }

      // 2. Authenticated Firebase User Session
      const authHeader = req.headers.authorization;
      const tokenToVerify =
        idToken || (authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : undefined);

      if (!tokenToVerify) {
        res.status(401).json({
          error: 'Authentication failed: A valid Firebase ID token is required.',
          code: 'MISSING_ID_TOKEN',
        });
        return;
      }

      let decoded;
      try {
        decoded = await verifyFirebaseIdToken(tokenToVerify);
      } catch (authErr: any) {
        res.status(401).json({
          error: 'Invalid or expired Firebase ID token.',
          code: 'INVALID_ID_TOKEN',
          details: serverEnv.isProd ? undefined : authErr?.message,
        });
        return;
      }

      const uid = decoded.uid;
      const email = decoded.email;

      // Check Firestore / trusted profiles first; fall back to local server registry if already registered
      let profile = await getUserProfileFromFirestore(
        uid,
        email || emailOrMfl,
        tokenToVerify,
        clientProfile
      );
      if (!profile) {
        const existingLocal = serverStore.getRegisteredProfileById(uid);
        if (existingLocal) {
          profile = existingLocal;
        }
      }

      if (!profile) {
        res.status(404).json({
          error: 'User account not found in facility registry. Please complete facility onboarding first.',
          code: 'PROFILE_NOT_FOUND',
          uid,
          email,
        });
        return;
      }

      const savedProfile = serverStore.addRegisteredProfile(profile);
      const verifiedRole = savedProfile.role || 'facility_admin';
      const verifiedFacilityCode = savedProfile.facilityCode || 'MFL #UNASSIGNED';
      const sessionToken = generateSessionToken(uid, verifiedRole, verifiedFacilityCode);

      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'AUTH',
          status: 'SUCCESS',
          action: 'USER_LOGIN',
          entityType: 'user',
          entityId: uid,
          actorUserId: uid,
          actorRole: verifiedRole,
          summary: `Authenticated session started for ${savedProfile.name} (${verifiedRole})`,
          timestamp: new Date().toISOString(),
        },
        false,
        verifiedFacilityCode
      );

      res.json({
        success: true,
        token: sessionToken,
        profile: savedProfile,
        user: {
          identifier: email || uid,
          name: savedProfile.name,
          role: verifiedRole,
          facilityCode: verifiedFacilityCode,
          facilityId: normalizeFacilityId(verifiedFacilityCode),
          facilityName: savedProfile.facilityName,
          issuedAt: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      console.error('[API /api/auth/login] Error:', err);
      res.status(500).json({ error: 'Authentication verification failed.' });
    }
  });

  app.get('/api/auth/verify-session', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ valid: false, error: 'Missing or malformed bearer token.' });
      return;
    }
    const token = authHeader.split(' ')[1];
    const verification = verifySessionToken(token);
    if (!verification.valid) {
      res.status(401).json({
        valid: false,
        expired: verification.expired,
        error: 'Session token has expired or is invalid.',
      });
      return;
    }
    res.json(verification);
  });

  // Register new hospital facility & administrator account (conflict-safe against hijacking)
  app.post('/api/auth/register', async (req: Request, res: Response) => {
    try {
      const payload = sanitizePayload(req.body || {});
      const { profile, idToken } = payload;
      if (!profile || typeof profile !== 'object' || !profile.facilityCode || !profile.name) {
        res.status(400).json({
          error: 'Missing required registration profile fields (facilityCode, name).',
        });
        return;
      }

      const authHeader = req.headers.authorization;
      const tokenToVerify =
        idToken || (authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : undefined);
      if (!tokenToVerify) {
        res.status(401).json({
          error: 'Authentication required: A verified Firebase ID token is required to register a facility.',
          code: 'MISSING_ID_TOKEN',
        });
        return;
      }

      let verifiedUid: string;
      let verifiedEmail: string;
      try {
        const decoded = await verifyFirebaseIdToken(tokenToVerify);
        verifiedUid = decoded.uid;
        verifiedEmail = (decoded.email || profile.email || '').trim().toLowerCase();
      } catch {
        res.status(401).json({
          error: 'Invalid or expired Firebase ID token.',
          code: 'INVALID_ID_TOKEN',
        });
        return;
      }

      if (!isValidEmail(verifiedEmail)) {
        res.status(400).json({ error: 'A valid verified email address is required.' });
        return;
      }

      const cleanFac = normalizeFacilityId(profile.facilityCode);
      const facilityName = String(profile.facilityName || profile.facilityCode).trim().slice(0, 200);
      const sanitizedProfile: UserProfile = {
        ...profile,
        id: verifiedUid,
        email: verifiedEmail,
        name: String(profile.name).trim().slice(0, 120),
        title: String(profile.title || 'Facility Administrator').trim().slice(0, 120),
        facilityName,
        facilityCode: String(profile.facilityCode).trim().slice(0, 80),
        facilityId: cleanFac,
        facilityType: profile.facilityType === 'public_faith' ? 'public_faith' : 'private',
        // Self-registration is always scoped to facility_admin (never moh / county_health)
        role: 'facility_admin',
        isGuest: false,
        avatarMonogram:
          String(profile.avatarMonogram || profile.name.slice(0, 2)).trim().slice(0, 4).toUpperCase(),
        permissions: Array.isArray(profile.permissions)
          ? profile.permissions.slice(0, 20).map((p: unknown) => String(p).slice(0, 120))
          : [
              'Full Revenue Cycle Management',
              'Unbilled Gap Debt Resolution',
              'SHA Claim Verification & Submission',
              'Team Access & Role Management',
            ],
      };

      // Conflict check against Firestore if Admin SDK is available
      if (isFirestoreAdminAvailable) {
        try {
          const facSnap = await adminDb.collection('facilities').doc(cleanFac).get();
          const existingFac = facSnap.data();
          if (facSnap.exists && existingFac?.adminUserId && existingFac.adminUserId !== verifiedUid) {
            res.status(409).json({
              error: `Facility ${sanitizedProfile.facilityCode} is already registered to another administrator.`,
              code: 'FACILITY_ALREADY_REGISTERED',
            });
            return;
          }
        } catch (fsErr: any) {
          const isPermDenied = fsErr?.code === 7 || fsErr?.message?.includes('PERMISSION_DENIED');
          if (!isPermDenied) {
            console.warn('[Register] Firestore conflict-check notice:', fsErr?.message);
          }
        }
      }

      // Atomic local registration + team admin seeding (throws ConflictError if MFL already claimed)
      const { profile: savedProfile } = serverStore.registerFacilityAtomic(sanitizedProfile);

      if (isFirestoreAdminAvailable) {
        try {
          const now = new Date().toISOString();
          await adminDb.collection('users').doc(verifiedUid).set(savedProfile, { merge: true });
          await adminDb
            .collection('facilities')
            .doc(cleanFac)
            .set(
              {
                id: cleanFac,
                facilityName: savedProfile.facilityName,
                facilityCode: savedProfile.facilityCode,
                facilityType: savedProfile.facilityType,
                adminEmail: savedProfile.email,
                adminName: savedProfile.name,
                adminUserId: verifiedUid,
                updatedAt: now,
              },
              { merge: true }
            );
        } catch (fsErr: any) {
          const isPermDenied = fsErr?.code === 7 || fsErr?.message?.includes('PERMISSION_DENIED');
          if (!isPermDenied) {
            console.warn('[Register] Firestore write notice:', fsErr?.message);
          }
        }
      }

      const token = generateSessionToken(verifiedUid, 'facility_admin', savedProfile.facilityCode);

      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'AUTH',
          status: 'SUCCESS',
          action: 'FACILITY_REGISTERED',
          entityType: 'facility',
          entityId: cleanFac,
          actorUserId: verifiedUid,
          actorRole: 'facility_admin',
          summary: `Facility Registered: ${savedProfile.facilityName} (${savedProfile.facilityCode}) by ${savedProfile.name}`,
          timestamp: new Date().toISOString(),
        },
        false,
        savedProfile.facilityCode
      );

      res.status(201).json({
        success: true,
        profile: savedProfile,
        token,
        message: `Facility ${savedProfile.facilityName} registered successfully with tenant-isolated ledger.`,
      });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to register facility.');
    }
  });

  // Current user profile self-service endpoints
  app.get('/api/auth/profile', authenticatedUserAuth, (req: Request, res: Response) => {
    try {
      const { userId } = getTenantContext(req);
      const profile = serverStore.getRegisteredProfileById(userId);
      if (!profile) {
        res.status(404).json({ error: 'Profile not found in registry.', code: 'PROFILE_NOT_FOUND' });
        return;
      }
      res.json({ success: true, profile });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to load profile.');
    }
  });

  app.put('/api/auth/profile', authenticatedUserAuth, (req: Request, res: Response) => {
    try {
      const { userId, role, facilityCode } = getTenantContext(req);
      const validation = validateProfileUpdate(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }

      const updated = serverStore.updateUserSelfProfile(userId, validation.value);
      if (!updated) {
        res.status(404).json({ error: 'Profile not found in registry.', code: 'PROFILE_NOT_FOUND' });
        return;
      }

      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'AUTH',
          status: 'SUCCESS',
          action: 'PROFILE_UPDATED',
          entityType: 'user',
          entityId: userId,
          actorUserId: userId,
          actorRole: role,
          summary: `Updated practitioner profile details for ${updated.name}`,
          timestamp: new Date().toISOString(),
        },
        false,
        facilityCode
      );

      res.json({ success: true, profile: updated });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to update profile.');
    }
  });

  // Get all registered facility profiles (restricted to verified supervisory oversight roles)
  app.get('/api/auth/profiles', supervisoryAuth, (_req: Request, res: Response) => {
    try {
      const profiles = serverStore.getRegisteredProfiles();
      res.json({ success: true, profiles });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to fetch profiles.');
    }
  });

  // ==========================================
  // MULTI-USER FACILITY TEAM & RBAC ENDPOINTS
  // ==========================================
  app.get('/api/facility/members', facilityAdminAuth, (req: Request, res: Response) => {
    try {
      const { facilityCode, facilityId } = getTenantContext(req);
      const members = serverStore.getFacilityMembers(facilityCode);
      res.json({ success: true, facilityCode, facilityId, members });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to load facility team members.');
    }
  });

  app.post('/api/facility/members', facilityAdminAuth, (req: Request, res: Response) => {
    try {
      const { facilityCode, userId, role } = getTenantContext(req);
      const validation = validateFacilityMemberInput(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }

      const member = serverStore.addFacilityMember(facilityCode, validation.value, userId);

      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'TEAM',
          status: 'SUCCESS',
          action: 'MEMBER_INVITED',
          entityType: 'facility_member',
          entityId: member.id,
          actorUserId: userId,
          actorRole: role,
          summary: `Invited ${member.name} (${member.email}) as ${member.role}`,
          timestamp: new Date().toISOString(),
        },
        false,
        facilityCode
      );

      res.status(201).json({ success: true, member });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to invite team member.');
    }
  });

  app.patch('/api/facility/members/:memberId', facilityAdminAuth, (req: Request, res: Response) => {
    try {
      const { facilityCode, userId, role } = getTenantContext(req);
      const memberId = getParamId(req, 'memberId');
      if (!isValidDocId(memberId)) {
        res.status(400).json({ error: 'Invalid member ID.' });
        return;
      }
      const validation = validateFacilityMemberPatch(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }

      const updated = serverStore.updateFacilityMember(facilityCode, memberId, validation.value);
      if (!updated) {
        res.status(404).json({ error: 'Team member not found.' });
        return;
      }

      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'TEAM',
          status: 'SUCCESS',
          action: 'MEMBER_UPDATED',
          entityType: 'facility_member',
          entityId: memberId,
          actorUserId: userId,
          actorRole: role,
          summary: `Updated team member ${updated.email} (role=${updated.role}, status=${updated.status})`,
          timestamp: new Date().toISOString(),
        },
        false,
        facilityCode
      );

      res.json({ success: true, member: updated });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to update team member.');
    }
  });

  app.delete('/api/facility/members/:memberId', facilityAdminAuth, (req: Request, res: Response) => {
    try {
      const { facilityCode, userId, role } = getTenantContext(req);
      const memberId = getParamId(req, 'memberId');
      if (!isValidDocId(memberId)) {
        res.status(400).json({ error: 'Invalid member ID.' });
        return;
      }

      const removed = serverStore.removeFacilityMember(facilityCode, memberId);
      if (!removed) {
        res.status(404).json({ error: 'Team member not found.' });
        return;
      }

      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'TEAM',
          status: 'SUCCESS',
          action: 'MEMBER_REMOVED',
          entityType: 'facility_member',
          entityId: memberId,
          actorUserId: userId,
          actorRole: role,
          summary: `Removed team member ${memberId} from ${facilityCode}`,
          timestamp: new Date().toISOString(),
        },
        false,
        facilityCode
      );

      res.json({ success: true, deletedId: memberId });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to remove team member.');
    }
  });

  // ==========================================
  // HEALTH & DIAGNOSTIC ENDPOINTS
  // ==========================================
  app.get('/api/health', (_req: Request, res: Response) => {
    const diag = getEnvDiagnostics();
    const models = getGeminiModelConfig();
    res.json({
      status: 'ok',
      service: 'kazira-clinical-intelligence-backend',
      version: '2.15.0',
      uptimeSeconds: Math.floor(process.uptime()),
      environment: diag.nodeEnv,
      isGeminiActive: isGeminiActive(),
      sessionSecretMode: diag.sessionSecretMode,
      cronConfigured: diag.cronConfigured,
      models: {
        narrative: models.narrativeModel,
        audit: models.auditModel,
      },
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/system/status', tenantReadAuth, (req: Request, res: Response) => {
    const { isGuest, facilityCode, facilityId } = getTenantContext(req);
    const debts = serverStore.getDebts(isGuest, facilityCode);
    const recoveryEntries = serverStore.getRecoveryEntries(isGuest, facilityCode);
    const reports = serverStore.getReports(isGuest, facilityCode);
    const diag = getEnvDiagnostics();

    res.json({
      status: 'healthy',
      version: '2.15.0',
      uptime: Math.floor(process.uptime()),
      tenant: {
        isGuest,
        facilityCode,
        facilityId,
      },
      compliance: {
        kdpa2019: 'VERIFIED_ACTIVE',
        dpiaStatus: 'IN_PROGRESS',
        pseudonymisationMethod: 'SHA-256 One-Way Token Masking',
        dataRetentionLimitDays: 90,
      },
      aiEngine: {
        provider: 'Google Gemini 3.8',
        narrativeModel: getGeminiModelConfig().narrativeModel,
        auditModel: getGeminiModelConfig().auditModel,
        isConfigured: diag.geminiConfigured,
        mode: isGeminiActive() ? 'live_api' : 'deterministic_clinical',
      },
      integrations: {
        dhis2Endpoint: diag.integrations.dhis2.endpoint,
        dhis2Mode: diag.integrations.dhis2.mode,
        fhirEndpoint: diag.integrations.fhir.endpoint,
        fhirMode: diag.integrations.fhir.mode,
        smsGateway: 'AfricasTalking Kenya (+254)',
        smsMode: diag.integrations.sms.mode,
      },
      stats: {
        totalDebtsTracked: debts.length,
        pendingDebtsCount: debts.filter(d => d.status === 'pending').length,
        recoveryLogEntries: recoveryEntries.length,
        storedReportsCount: reports.length,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // ==========================================
  // GEMINI AI SECURE BACKEND PROXY
  // ==========================================
  app.post('/api/ai/narrative', tenantReadAuth, async (req: Request, res: Response) => {
    try {
      const payload = sanitizePayload(req.body);
      const data = payload?.data || payload?.text;
      if (!data || typeof data !== 'string') {
        res.status(400).json({ error: 'Missing "data" or "text" string in request body.' });
        return;
      }
      const narrative = await generateNarrative(data);
      res.json({ success: true, narrative });
    } catch (err: any) {
      console.error('[API /api/ai/narrative] Error:', err);
      handleRouteError(res, err, 'Clinical narrative engine temporarily unavailable.');
    }
  });

  app.post('/api/ai/audit', tenantReadAuth, async (req: Request, res: Response) => {
    try {
      const payload = sanitizePayload(req.body);
      const data = payload?.data || payload?.text;
      const narrative = payload?.narrative;
      if (!data || !narrative) {
        res.status(400).json({ error: 'Missing "data" or "narrative" in request body.' });
        return;
      }
      const auditedReport = await auditReport(data, narrative);
      res.json({ success: true, audit: auditedReport, auditedReport });
    } catch (err: any) {
      console.error('[API /api/ai/audit] Error:', err);
      handleRouteError(res, err, 'Deterministic clinical audit loop failed.');
    }
  });

  app.post('/api/ai/extract-metrics', tenantReadAuth, async (req: Request, res: Response) => {
    try {
      const payload = sanitizePayload(req.body);
      const text = payload?.text || payload?.data;
      if (!text || typeof text !== 'string') {
        res.status(400).json({ error: 'Missing "text" or "data" string in request body.' });
        return;
      }
      const metrics = await extractMetrics(text);
      res.json({ success: true, metrics });
    } catch (err: any) {
      console.error('[API /api/ai/extract-metrics] Error:', err);
      handleRouteError(res, err, 'Clinical metric extraction failed.');
    }
  });

  // ==========================================
  // GEMINI FOR HEALTHCARE AGENT & SKILLS API
  // ==========================================
  app.get('/api/ai/healthcare-skills/catalog', tenantReadAuth, (_req: Request, res: Response) => {
    res.json({
      success: true,
      skills: HEALTHCARE_SKILLS_CATALOG,
      availableModels: ['gemini-3.8-flash', 'gemini-2.5-flash', 'gemini-2.5-pro'],
      governanceFramework: 'KDPA 2019 (DPIA In Progress)',
    });
  });

  app.get('/api/ai/healthcare-skills/connectors', tenantReadAuth, (_req: Request, res: Response) => {
    res.json({
      success: true,
      connectors: ECOSYSTEM_CONNECTORS,
      totalConnected: ECOSYSTEM_CONNECTORS.filter(c => c.status === 'connected' || c.status === 'nominal').length,
    });
  });

  app.post('/api/ai/healthcare-skills/execute', tenantWriteAuth, async (req: Request, res: Response) => {
    try {
      const payload = sanitizePayload(req.body);
      const { skillId, patientRef, clinicalData, modelChoice, customDirectives } = payload;
      const { isGuest, facilityCode } = getTenantContext(req);

      if (!skillId) {
        res.status(400).json({ error: 'Missing "skillId" parameter.' });
        return;
      }

      const executionResult = await executeHealthcareSkill({
        skillId,
        patientRef: patientRef || 'ANON-PAT-9811',
        clinicalData,
        modelChoice: modelChoice || 'gemini-3.8-flash',
        customDirectives,
        isGuest,
        facilityCode,
      });

      serverStore.addHealthcareSkillResult(executionResult, isGuest, facilityCode);
      res.json({ success: true, result: executionResult });
    } catch (err: any) {
      console.error('[API /api/ai/healthcare-skills/execute] Error:', err);
      handleRouteError(res, err, 'Failed to execute healthcare agent skill.');
    }
  });

  app.get('/api/ai/healthcare-skills/history', tenantReadAuth, (req: Request, res: Response) => {
    const { isGuest, facilityCode } = getTenantContext(req);
    const history = serverStore.getHealthcareSkillResults(isGuest, facilityCode);
    res.json({ success: true, history });
  });

  app.post('/api/ai/healthcare-skills/sign-off', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { id, status, reviewerNotes, commitToLedger } = sanitizePayload(req.body || {});
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);

      if (!id || !ALLOWED_SIGNOFF_STATUSES.includes(status as HumanSignOffStatus)) {
        res.status(400).json({
          error: `Missing "id" or invalid "status". Allowed: ${ALLOWED_SIGNOFF_STATUSES.join(', ')}.`,
        });
        return;
      }

      const actorProfile = serverStore.getRegisteredProfileById(userId);
      const updated = serverStore.updateHealthcareSkillSignOff(
        id,
        {
          status,
          reviewedBy: actorProfile?.name || userId,
          reviewerRole: role,
          reviewerNotes: typeof reviewerNotes === 'string' ? reviewerNotes.slice(0, 1000) : 'Reviewed with human oversight.',
          reviewedAt: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );

      if (!updated) {
        res.status(404).json({ error: 'Skill execution record not found.' });
        return;
      }

      if (status === 'approved' && commitToLedger && updated.unbilledOrUnderbilledItems) {
        const debtItemsToCommit = updated.unbilledOrUnderbilledItems.map((item, idx) => ({
          id: `REC-SKILL-${Date.now()}-${idx}`,
          patientRef: updated.patientRef,
          procedureName: item.item,
          datePerformed: new Date().toISOString().split('T')[0],
          gapType: 'Healthcare Agent Identified Gap',
          estimatedKes: item.estimatedKes,
          insurer: 'SHA',
          daysOutstanding: 1,
          status: 'pending' as const,
          attribution: 'kazira_flagged' as const,
          icd10Code: item.tariffCode || 'CLIN-SKILL-01',
          notes: `Identified by healthcare skill: ${updated.skillTitle} (Audit: ${updated.auditTrailId})`,
        }));
        serverStore.addDebtsBatch(debtItemsToCommit, isGuest, facilityCode, { userId, role });
      }

      res.json({ success: true, updated });
    } catch (err: any) {
      console.error('[API /api/ai/healthcare-skills/sign-off] Error:', err);
      handleRouteError(res, err, 'Failed to record human sign-off.');
    }
  });

  // ==========================================
  // DETERMINISTIC BILLING RECONCILIATION ENGINE
  // ==========================================
  app.post('/api/reconcile/billing', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { procedures, invoices, syncToDebts } = sanitizePayload(req.body);
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);

      if (!Array.isArray(procedures)) {
        res.status(400).json({ error: 'Expected "procedures" array.' });
        return;
      }

      const invoiceList = Array.isArray(invoices) ? invoices : [];
      const reconciliation = reconcileProceduresAgainstInvoices(procedures, invoiceList, facilityCode);

      if (syncToDebts && reconciliation.generatedDebtItems.length > 0) {
        serverStore.addDebtsBatch(reconciliation.generatedDebtItems, isGuest, facilityCode, { userId, role });
      }

      res.json({
        success: true,
        reconciliation,
        summaryText: buildVerifiedDeterministicSummary(reconciliation),
      });
    } catch (err: any) {
      console.error('[API /api/reconcile/billing] Error:', err);
      handleRouteError(res, err, 'Deterministic reconciliation failed.');
    }
  });

  app.post('/api/reconcile/export-csv', tenantReadAuth, (req: Request, res: Response) => {
    try {
      const { procedures, invoices } = sanitizePayload(req.body);
      const { facilityCode } = getTenantContext(req);

      if (!Array.isArray(procedures)) {
        res.status(400).json({ error: 'Expected "procedures" array.' });
        return;
      }

      const invoiceList = Array.isArray(invoices) ? invoices : [];
      const reconciliation = reconcileProceduresAgainstInvoices(procedures, invoiceList, facilityCode);
      const csvData = exportReconciliationToCsv(reconciliation, facilityCode);

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="Kazira_Reconciliation_${normalizeFacilityId(facilityCode)}.csv"`
      );
      res.send(csvData);
    } catch (err: any) {
      console.error('[API /api/reconcile/export-csv] Error:', err);
      handleRouteError(res, err, 'Failed to generate reconciliation CSV.');
    }
  });

  // ==========================================
  // DEBTS & RECEIVABLES LEDGER ENDPOINTS
  // ==========================================
  app.get('/api/debts', tenantReadAuth, async (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode } = getTenantContext(req);
      const { limit, offset } = validatePaginationParams(req.query.limit, req.query.offset, 200, 200);
      const allDebts = await serverStore.getDebtsAsync(isGuest, facilityCode);
      const page = paginateItems(allDebts, limit, offset);
      res.json({
        success: true,
        debts: page.items,
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        hasMore: page.hasMore,
        isGuest,
        facilityCode,
      });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to fetch debts.');
    }
  });

  app.post('/api/debts', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const validation = validateDebtItem(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }
      const saved = serverStore.addDebt(validation.value, isGuest, facilityCode, { userId, role });
      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'LEDGER',
          status: 'SUCCESS',
          action: 'DEBT_CREATED',
          entityType: 'debt',
          entityId: saved.id,
          actorUserId: userId,
          actorRole: role,
          summary: `Added debt item ${saved.id} (${saved.procedureName}, KES ${saved.estimatedKes.toLocaleString()})`,
          timestamp: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );
      res.status(201).json({ success: true, debt: saved });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to save debt item.');
    }
  });

  app.post('/api/debts/batch', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const rawItems = sanitizePayload(req.body?.items);
      if (!Array.isArray(rawItems) || rawItems.length === 0) {
        res.status(400).json({ error: 'Expected non-empty items array.' });
        return;
      }
      if (rawItems.length > MAX_BATCH_SIZE) {
        res.status(400).json({ error: `Batch size exceeds limit of ${MAX_BATCH_SIZE} items.` });
        return;
      }

      const validItems = [];
      for (let i = 0; i < rawItems.length; i++) {
        const result = validateDebtItem(rawItems[i]);
        if (!result.ok || !result.value) {
          res.status(400).json({ error: `Row ${i + 1}: ${result.error}`, code: 'VALIDATION_ERROR' });
          return;
        }
        validItems.push(result.value);
      }

      const saved = serverStore.addDebtsBatch(validItems, isGuest, facilityCode, { userId, role });
      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'LEDGER',
          status: 'SUCCESS',
          action: 'DEBT_BATCH_INGESTED',
          entityType: 'debt_batch',
          actorUserId: userId,
          actorRole: role,
          summary: `Batch ingested ${saved.length} new debt items (${validItems.length - saved.length} duplicates skipped)`,
          timestamp: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );
      res.status(201).json({
        success: true,
        count: saved.length,
        skippedDuplicates: validItems.length - saved.length,
        debts: saved,
      });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to save debt batch.');
    }
  });

  app.put('/api/debts/:id', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const id = getParamId(req);
      if (!isValidDocId(id)) {
        res.status(400).json({ error: 'Invalid debt ID.' });
        return;
      }
      const validation = validateDebtPatch(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }

      const updated = serverStore.updateDebt(id, validation.value.updates, isGuest, facilityCode, {
        expectedVersion: validation.value.expectedVersion,
        actor: { userId, role },
      });
      if (!updated) {
        res.status(404).json({ error: `Debt item ${id} not found.` });
        return;
      }
      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'LEDGER',
          status: 'SUCCESS',
          action: 'DEBT_UPDATED',
          entityType: 'debt',
          entityId: id,
          actorUserId: userId,
          actorRole: role,
          summary: `Updated debt ${id} (status=${updated.status}, v${updated.version})`,
          timestamp: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );
      res.json({ success: true, debt: updated });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to update debt item.');
    }
  });

  app.delete('/api/debts/:id', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const id = getParamId(req);
      if (!isValidDocId(id)) {
        res.status(400).json({ error: 'Invalid debt ID.' });
        return;
      }
      const success = serverStore.deleteDebt(id, isGuest, facilityCode);
      if (!success) {
        res.status(404).json({ error: `Debt item ${id} not found.` });
        return;
      }
      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'LEDGER',
          status: 'SUCCESS',
          action: 'DEBT_DELETED',
          entityType: 'debt',
          entityId: id,
          actorUserId: userId,
          actorRole: role,
          summary: `Deleted debt item ${id}`,
          timestamp: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );
      res.json({ success: true, deletedId: id });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to delete debt item.');
    }
  });

  // ==========================================
  // RECOVERY LOGBOOK & BASELINE ENDPOINTS
  // ==========================================
  app.get('/api/recovery-log', tenantReadAuth, (req: Request, res: Response) => {
    const { isGuest, facilityCode } = getTenantContext(req);
    const { limit, offset } = validatePaginationParams(req.query.limit, req.query.offset, 200, 200);
    const allEntries = serverStore.getRecoveryEntries(isGuest, facilityCode);
    const page = paginateItems(allEntries, limit, offset);
    res.json({
      success: true,
      entries: page.items,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      hasMore: page.hasMore,
      isGuest,
    });
  });

  app.post('/api/recovery-log', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const validation = validateRecoveryEntry(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }
      const saved = serverStore.addRecoveryEntry(validation.value, isGuest, facilityCode, { userId, role });
      res.status(201).json({ success: true, entry: saved });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to save recovery log entry.');
    }
  });

  app.get('/api/baseline-config', tenantReadAuth, (req: Request, res: Response) => {
    const { isGuest, facilityCode } = getTenantContext(req);
    const config = serverStore.getBaselineConfig(isGuest, facilityCode);
    res.json({ success: true, config });
  });

  app.put('/api/baseline-config', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const validation = validateBaselineConfig(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }
      const updated = serverStore.updateBaselineConfig(validation.value, isGuest, facilityCode, { userId, role });
      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'CONFIG',
          status: 'SUCCESS',
          action: 'BASELINE_UPDATED',
          entityType: 'baseline_config',
          actorUserId: userId,
          actorRole: role,
          summary: `Updated baseline config (${updated.baselineWeeks} wks, KES ${updated.preKaziraLeakageRateKes.toLocaleString()}/wk)`,
          timestamp: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );
      res.json({ success: true, config: updated });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to update baseline config.');
    }
  });

  // ==========================================
  // SHA CLAIMS ENDPOINTS
  // ==========================================
  app.get('/api/claims', tenantReadAuth, async (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode } = getTenantContext(req);
      const { limit, offset } = validatePaginationParams(req.query.limit, req.query.offset, 200, 200);
      const allClaims = await serverStore.getClaimsAsync(isGuest, facilityCode);
      const page = paginateItems(allClaims, limit, offset);
      res.json({
        success: true,
        claims: page.items,
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        hasMore: page.hasMore,
        isGuest,
        facilityCode,
      });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to fetch SHA claims.');
    }
  });

  app.post('/api/claims', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const validation = validateShaClaim(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }
      const saved = serverStore.addClaim(validation.value, isGuest, facilityCode, { userId, role });
      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'CLAIM',
          status: 'SUCCESS',
          action: 'CLAIM_CREATED',
          entityType: 'sha_claim',
          entityId: saved.id,
          actorUserId: userId,
          actorRole: role,
          summary: `Created SHA claim ${saved.id} (${saved.icdCode}, KES ${saved.cappedAmount.toLocaleString()})`,
          timestamp: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );
      res.status(201).json({ success: true, claim: saved });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to create SHA claim.');
    }
  });

  app.put('/api/claims/:id', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const id = getParamId(req);
      if (!isValidDocId(id)) {
        res.status(400).json({ error: 'Invalid claim ID.' });
        return;
      }
      const validation = validateShaClaimPatch(sanitizePayload(req.body));
      if (!validation.ok || !validation.value) {
        res.status(400).json({ error: validation.error, code: 'VALIDATION_ERROR' });
        return;
      }
      const updated = serverStore.updateClaim(id, validation.value.updates, isGuest, facilityCode, {
        expectedVersion: validation.value.expectedVersion,
        actor: { userId, role },
      });
      if (!updated) {
        res.status(404).json({ error: 'Claim not found.' });
        return;
      }
      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'CLAIM',
          status: 'SUCCESS',
          action: 'CLAIM_UPDATED',
          entityType: 'sha_claim',
          entityId: id,
          actorUserId: userId,
          actorRole: role,
          summary: `Updated SHA claim ${id} (status=${updated.status}, v${updated.version})`,
          timestamp: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );
      res.json({ success: true, claim: updated });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to update SHA claim.');
    }
  });

  app.delete('/api/claims/:id', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const id = getParamId(req);
      if (!isValidDocId(id)) {
        res.status(400).json({ error: 'Invalid claim ID.' });
        return;
      }
      const deleted = serverStore.deleteClaim(id, isGuest, facilityCode);
      if (!deleted) {
        res.status(404).json({ error: 'Claim not found.' });
        return;
      }
      serverStore.logAudit(
        {
          id: `AUDIT-${Date.now()}`,
          type: 'CLAIM',
          status: 'SUCCESS',
          action: 'CLAIM_DELETED',
          entityType: 'sha_claim',
          entityId: id,
          actorUserId: userId,
          actorRole: role,
          summary: `Deleted SHA claim ${id}`,
          timestamp: new Date().toISOString(),
        },
        isGuest,
        facilityCode
      );
      res.json({ success: true, message: 'Claim successfully removed.' });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to remove SHA claim.');
    }
  });

  // ==========================================
  // REPORTS & AUDIT LOGS ENDPOINTS
  // ==========================================
  app.get('/api/reports', tenantReadAuth, async (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode } = getTenantContext(req);
      const { limit, offset } = validatePaginationParams(req.query.limit, req.query.offset, 50, 100);
      const page = paginateItems(await serverStore.getReportsAsync(isGuest, facilityCode), limit, offset);
      res.json({
        success: true,
        reports: page.items,
        total: page.total,
        limit: page.limit,
        offset: page.offset,
        hasMore: page.hasMore,
      });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to fetch reports.');
    }
  });

  app.post('/api/reports', tenantWriteAuth, (req: Request, res: Response) => {
    try {
      const { isGuest, facilityCode, userId, role } = getTenantContext(req);
      const report = sanitizePayload(req.body);
      if (!report || typeof report.narrative !== 'string' || !report.narrative.trim()) {
        res.status(400).json({ error: 'Invalid report payload.' });
        return;
      }
      const saved = serverStore.saveReport(
        { ...report, timestamp: report.timestamp || new Date().toISOString() },
        isGuest,
        facilityCode,
        { userId, role }
      );
      res.status(201).json({ success: true, report: saved });
    } catch (err: any) {
      handleRouteError(res, err, 'Failed to save report.');
    }
  });

  app.get('/api/audit-logs', tenantReadAuth, (req: Request, res: Response) => {
    const { isGuest, facilityCode } = getTenantContext(req);
    const { limit, offset } = validatePaginationParams(req.query.limit, req.query.offset, 100, 200);
    const page = paginateItems(serverStore.getAuditLogs(isGuest, facilityCode), limit, offset);
    res.json({
      success: true,
      logs: page.items,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      hasMore: page.hasMore,
    });
  });

  // ==========================================
  // KENYAN HEALTH INTEGRATIONS (DHIS2, FHIR, SMS)
  // ==========================================
  app.post('/api/dhis2/sync', tenantWriteAuth, async (req: Request, res: Response) => {
    try {
      const payload = sanitizePayload(req.body);
      const result = await processDHIS2Sync(payload);
      res.json({ success: true, ...result });
    } catch (err: any) {
      console.error('[API /api/dhis2/sync] Error:', err);
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/fhir/encounters', tenantReadAuth, async (req: Request, res: Response) => {
    try {
      const rawCount = parseInt((req.query.count as string) || '20', 10);
      const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(rawCount, 100)) : 20;
      const bundle = await fetchFHIRClinicalEncounters(count);
      res.json({ success: true, bundle });
    } catch (err: any) {
      console.error('[API /api/fhir/encounters] Error:', err);
      handleRouteError(res, err, 'Failed to fetch FHIR encounters.');
    }
  });

  app.post('/api/sms/send', tenantWriteAuth, async (req: Request, res: Response) => {
    try {
      const { recipient, message, category } = sanitizePayload(req.body);
      if (!recipient || !message) {
        res.status(400).json({ error: 'Missing recipient or message.' });
        return;
      }
      const result = await sendSMSAlert(recipient, message, category || 'SYSTEM_NOTICE');
      res.json({ ...result });
    } catch (err: any) {
      console.error('[API /api/sms/send] Error:', err);
      res.status(400).json({ error: err.message });
    }
  });

  // Cloud Scheduler / operator trigger. Authenticated with CRON_SECRET, not a clinic session.
  app.post('/api/jobs/weekly-reports', async (req: Request, res: Response) => {
    try {
      const headerSecret =
        (typeof req.headers['x-cron-secret'] === 'string' && req.headers['x-cron-secret']) ||
        (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined);

      if (!serverEnv.cron.isConfigured) {
        res.status(503).json({
          error: 'Weekly report job is not configured. Set CRON_SECRET.',
          code: 'CRON_NOT_CONFIGURED',
          requestId: (req as any).requestId,
        });
        return;
      }

      if (!verifyCronSecret(headerSecret)) {
        res.status(401).json({
          error: 'Invalid or missing cron secret.',
          code: 'INVALID_CRON_SECRET',
          requestId: (req as any).requestId,
        });
        return;
      }

      const payload = sanitizePayload(req.body || {});
      const result = await runWeeklyReportJob({
        weekId: typeof payload.weekId === 'string' ? payload.weekId : undefined,
        force: payload.force === true,
        includeGuest: payload.includeGuest === true,
      });

      res.json({
        success: true,
        ...result,
        requestId: (req as any).requestId,
      });
    } catch (err: any) {
      handleRouteError(res, err, 'Weekly report job failed.');
    }
  });

  // JSON 404 for unknown /api/* routes (must precede SPA fallback)
  app.all('/api/{*splat}', (req: Request, res: Response) => {
    res.status(404).json({
      error: `API route not found: ${req.method} ${req.path}`,
      code: 'NOT_FOUND',
      requestId: (req as any).requestId,
    });
  });

  // ==========================================
  // SEO & STATUTORY CRAWLER ENDPOINTS
  // ==========================================
  app.get('/robots.txt', (_req: Request, res: Response) => {
    res.type('text/plain');
    res.sendFile(path.join(process.cwd(), 'public', 'robots.txt'));
  });

  app.get('/sitemap.xml', (_req: Request, res: Response) => {
    res.type('application/xml');
    res.sendFile(path.join(process.cwd(), 'public', 'sitemap.xml'));
  });

  // ==========================================
  // VITE / STATIC SERVING MIDDLEWARE
  // ==========================================
  if (!serverEnv.isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Global error handler (never leaks stack traces in production)
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    const requestId = (req as any).requestId || '-';
    if (err instanceof ConflictError) {
      res.status(err.status).json({ error: err.message, code: err.code, requestId });
      return;
    }
    if (err?.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Malformed JSON request body.', code: 'INVALID_JSON', requestId });
      return;
    }
    console.error(`[Server Error] reqId=${requestId}`, err);
    res.status(500).json({
      error: serverEnv.isProd ? 'Internal server error.' : err?.message || 'Internal server error.',
      requestId,
    });
  });

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
    logStartupEnvSummary();
  });

  // Safe HTTP server timeouts
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 60_000;

  // Graceful shutdown flushing persisted state
  const shutdown = (signal: string) => {
    console.log(`[Server] Received ${signal}, flushing store and shutting down...`);
    try {
      serverStore.flushSync();
    } catch {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5_000).unref?.();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch(err => {
  console.error('[Kazira Full-Stack] Fatal startup error:', err);
  process.exit(1);
});
