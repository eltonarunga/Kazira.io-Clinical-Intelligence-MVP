import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { sanitizeInput } from '../utils/sanitize';
import { normalizeFacilityId } from '../utils/validation';
import { serverEnv, getAllowedCspConnectOrigins } from './env';

// =========================================================================
// 1. RATE LIMITING MIDDLEWARE (Sliding Window in Memory)
// =========================================================================
interface RateBucket {
  count: number;
  resetTime: number;
}

const rateLimitStore = new Map<string, RateBucket>();

// Clean up stale buckets every 5 minutes (unref so tests and graceful shutdowns exit cleanly)
const rateLimitCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateLimitStore.entries()) {
    if (now > bucket.resetTime) {
      rateLimitStore.delete(key);
    }
  }
}, 5 * 60 * 1000);
rateLimitCleanupTimer.unref?.();

export function createRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
  message?: string;
  keyPrefix?: string;
}) {
  const { windowMs, maxRequests, message = 'Too many requests, please try again later.', keyPrefix = 'rl' } = options;

  return (req: Request, res: Response, next: NextFunction): void => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();

    let bucket = rateLimitStore.get(key);
    if (!bucket || now > bucket.resetTime) {
      bucket = { count: 1, resetTime: now + windowMs };
      rateLimitStore.set(key, bucket);
    } else {
      bucket.count += 1;
    }

    const remaining = Math.max(0, maxRequests - bucket.count);
    const resetSeconds = Math.ceil((bucket.resetTime - now) / 1000);

    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', resetSeconds);

    if (bucket.count > maxRequests) {
      res.status(429).json({
        error: message,
        retryAfterSeconds: resetSeconds
      });
      return;
    }

    next();
  };
}

// =========================================================================
// 2. SECURITY HEADERS & FILE ACCESS HARDENING
// =========================================================================
export function applySecurityHeaders(req: Request, res: Response, next: NextFunction): void {
  // Prevent MIME type sniffing
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // Referrer Policy
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  // XSS Protection legacy header for older browsers
  res.setHeader('X-XSS-Protection', '1; mode=block');

  // Strict Transport Security (HSTS)
  if (serverEnv.isProd) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  // Content Security Policy — integrates validated outbound DHIS2/FHIR origins from serverEnv
  const integrationOrigins = getAllowedCspConnectOrigins().join(' ');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://fonts.googleapis.com https://apis.google.com https://*.firebaseapp.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https:; connect-src 'self' ${integrationOrigins} https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://*.google.com https://accounts.google.com wss://*.firebaseio.com; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com; frame-ancestors 'self' https://*.google.com https://*.run.app https://aistudio.google.com https://ai.studio;`
  );

  // Block sensitive file traversal & hidden file discovery (.env, .git, .session_secret)
  const lowerPath = req.path.toLowerCase();
  if (
    lowerPath.includes('.env') ||
    lowerPath.includes('.git') ||
    lowerPath.includes('.session_secret')
  ) {
    res.status(403).json({ error: 'Access forbidden: Protected statutory resource.' });
    return;
  }

  next();
}

// =========================================================================
// 3. REQUEST CORRELATION & INPUT SANITIZATION (Anti-XSS / Anti-Pollution)
// =========================================================================
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_REQ_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

export function attachRequestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const requestId =
    typeof incoming === 'string' && SAFE_REQ_ID_RE.test(incoming.trim())
      ? incoming.trim()
      : crypto.randomUUID();
  (req as any).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function sanitizePayload<T>(input: T): T {
  if (typeof input === 'string') {
    return sanitizeInput(input) as unknown as T;
  }
  if (Array.isArray(input)) {
    return input.map(item => sanitizePayload(item)) as unknown as T;
  }
  if (input !== null && typeof input === 'object') {
    const sanitizedObj: Record<string, any> = {};
    for (const [key, value] of Object.entries(input)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      sanitizedObj[key] = sanitizePayload(value);
    }
    return sanitizedObj as T;
  }
  return input;
}

// =========================================================================
// 4. SESSION TOKEN CRYPTOGRAPHY (HMAC SHA-256 v2 JSON Payload via serverEnv)
// =========================================================================
const AUTH_SECRET = serverEnv.session.secret;
const SESSION_TTL_MS = serverEnv.session.ttlMs;

interface SessionTokenPayloadV2 {
  ver: 2;
  jti: string;
  sub: string;
  role: string;
  facilityCode?: string;
  facilityId?: string;
  iat: number;
  exp: number;
}

export function generateSessionToken(userId: string, role: string, facilityCode?: string): string {
  const now = Date.now();
  const payload: SessionTokenPayloadV2 = {
    ver: 2,
    jti: crypto.randomBytes(12).toString('hex'),
    sub: userId,
    role,
    facilityCode: facilityCode || undefined,
    facilityId: facilityCode ? normalizeFacilityId(facilityCode) : undefined,
    iat: now,
    exp: now + SESSION_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', AUTH_SECRET)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifySessionToken(token: string): {
  valid: boolean;
  userId?: string;
  role?: string;
  facilityCode?: string;
  facilityId?: string;
  jti?: string;
  expired?: boolean;
} {
  try {
    if (!token || typeof token !== 'string') {
      return { valid: false };
    }
    const dotParts = token.split('.');
    if (dotParts.length !== 2) {
      return { valid: false };
    }
    const [encodedPayload, signature] = dotParts;
    if (!encodedPayload || !signature) {
      return { valid: false };
    }

    const expectedSig = crypto
      .createHmac('sha256', AUTH_SECRET)
      .update(encodedPayload)
      .digest('base64url');

    const sigBuf = Buffer.from(signature, 'utf-8');
    const expBuf = Buffer.from(expectedSig, 'utf-8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return { valid: false };
    }

    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf-8')) as Partial<SessionTokenPayloadV2>;
    if (
      parsed.ver !== 2 ||
      typeof parsed.sub !== 'string' ||
      !parsed.sub ||
      typeof parsed.role !== 'string' ||
      !parsed.role ||
      typeof parsed.exp !== 'number'
    ) {
      return { valid: false };
    }

    if (Date.now() > parsed.exp) {
      return { valid: false, expired: true };
    }

    return {
      valid: true,
      userId: parsed.sub,
      role: parsed.role,
      facilityCode: parsed.facilityCode || undefined,
      facilityId: parsed.facilityId || (parsed.facilityCode ? normalizeFacilityId(parsed.facilityCode) : undefined),
      jti: parsed.jti,
    };
  } catch {
    return { valid: false };
  }
}

// =========================================================================
// 5. TENANT AUTHENTICATION & AUTHORIZATION MIDDLEWARE
// =========================================================================
export interface AuthenticatedUser {
  userId: string;
  role: string;
  facilityCode: string;
  facilityId: string;
  isGuest: boolean;
  jti?: string;
}

export function requireAuth(options: { allowGuest?: boolean; requireRoles?: string[] } = { allowGuest: true }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;

    // Strict Rule: Every API caller MUST supply a cryptographically signed Bearer session token.
    // Client-controlled headers (like 'x-is-guest: true' or 'x-facility-code') CANNOT grant access without a valid token.
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        error: 'Authentication required. Missing Bearer session token.',
        code: 'MISSING_TOKEN'
      });
      return;
    }

    const token = authHeader.split(' ')[1];
    const verification = verifySessionToken(token);

    if (!verification.valid || !verification.userId || !verification.role) {
      if (verification.expired) {
        res.status(401).json({
          error: 'Session expired. Please log in again to continue.',
          code: 'SESSION_EXPIRED'
        });
        return;
      }
      res.status(401).json({
        error: 'Authentication failed. Invalid or tampered session token.',
        code: 'INVALID_TOKEN'
      });
      return;
    }

    const isGuestToken = verification.role === 'guest' || verification.userId === 'guest-sandbox';

    // Verify role permissions if specified
    if (options.requireRoles && !options.requireRoles.includes(verification.role)) {
      res.status(403).json({
        error: 'Access denied: Insufficient privileges for this clinical resource.',
        code: 'FORBIDDEN'
      });
      return;
    }

    if (!options.allowGuest && isGuestToken) {
      res.status(403).json({
        error: 'Access denied: Guest accounts cannot modify live hospital records.',
        code: 'GUEST_FORBIDDEN'
      });
      return;
    }

    // Strict tenant boundary enforcement:
    // 1. Guest tokens are IMMUTABLY bound to the synthetic demo clinic partition ('MFL #DEMO-01').
    // 2. Regular clinic admins and staff are IMMUTABLY bound to the facilityCode inside their verified token.
    //    They CANNOT spoof another facility by passing an x-facility-code header.
    // 3. Only verified statutory oversight roles (county_health, moh) may pass a target facility query parameter.
    let tenantFacility = verification.facilityCode;

    if (isGuestToken) {
      tenantFacility = 'MFL #DEMO-01';
    } else if (verification.role === 'county_health' || verification.role === 'moh') {
      const requestedFacility = (req.query.targetFacility as string) || (req.headers['x-target-facility'] as string);
      if (requestedFacility && /^[a-zA-Z0-9_\-\s#]{1,80}$/.test(requestedFacility)) {
        tenantFacility = requestedFacility.trim();
      } else {
        tenantFacility = verification.facilityCode || 'MOH-OVERSIGHT';
      }
    } else {
      tenantFacility = verification.facilityCode || 'MFL #UNASSIGNED';
    }

    (req as any).user = {
      userId: verification.userId,
      role: verification.role,
      facilityCode: tenantFacility,
      facilityId: normalizeFacilityId(tenantFacility),
      isGuest: isGuestToken,
      jti: verification.jti,
    } satisfies AuthenticatedUser;

    next();
  };
}
