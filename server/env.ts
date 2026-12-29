import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type NodeEnv = 'development' | 'production' | 'test';

export interface ServerEnv {
  readonly nodeEnv: NodeEnv;
  readonly isProd: boolean;
  readonly isDev: boolean;
  readonly isTest: boolean;
  readonly port: number;
  readonly appUrl: string | undefined;
  readonly allowedOrigins: readonly string[];
  readonly session: {
    readonly secret: string;
    readonly source: 'env' | 'test';
    readonly ttlMs: number;
  };
  readonly cron: {
    readonly secret: string | undefined;
    readonly isConfigured: boolean;
  };
  readonly gemini: {
    readonly narrativeModel: string;
    readonly auditModel: string;
    readonly timeoutMs: number;
    readonly maxRetries: number;
  };
  readonly rateLimit: {
    readonly windowMs: number;
    readonly maxApiRequests: number;
    readonly maxAiRequests: number;
  };
  readonly firebase: {
    readonly projectId: string;
    readonly databaseId: string;
    readonly source: 'env' | 'config_file' | 'default';
  };
  readonly dhis2: {
    readonly baseUrl: string;
    readonly apiToken: string | undefined;
    readonly isConfigured: boolean;
  };
  readonly fhir: {
    readonly baseUrl: string;
    readonly apiToken: string | undefined;
    readonly isConfigured: boolean;
  };
  readonly sms: {
    readonly username: string;
    readonly apiKey: string | undefined;
    readonly senderId: string | undefined;
    readonly isConfigured: boolean;
  };
  readonly loadedEnvFiles: readonly string[];
  readonly warnings: readonly string[];
}

export const DEFAULT_DHIS2_BASE_URL = 'https://dhis2.health.go.ke/api/33';
export const DEFAULT_FHIR_BASE_URL = 'https://kenyaemr.health.go.ke/openmrs/ws/fhir2/R4';
const DEFAULT_FIREBASE_PROJECT_ID = 'kazira-io';
const DEFAULT_FIRESTORE_DATABASE_ID = 'ai-studio-kaziraioclinicin-ed928fd1-5a41-4c48-ad3d-3be773cab9f4';

const TEST_SECRET_GLOBAL_KEY = '__kazira_test_session_secret';
const MIN_AUTH_SECRET_LENGTH = 32;

const KNOWN_PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^placeholder$/i,
  /^changeme$/i,
  /^change[-_]?me$/i,
  /^todo$/i,
  /^none$/i,
  /^null$/i,
  /^undefined$/i,
  /^replace[-_]?me/i,
  /^your[-_]/i,
  /^<.*>$/,
  /^xxx+$/i,
  /^kazira-kdpa-sovereign-salt-2026$/i,
];

/**
 * Parses dotenv file content into key/value pairs without mutating process.env.
 * Supports comments, optional `export ` prefixes, single/double quotes, and CRLF.
 */
export function parseEnvFileContent(raw: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  const lines = raw.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = line.slice(eqIndex + 1).trim();

    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value
        .slice(1, -1)
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.search(/\s+#/);
      if (commentIdx !== -1) {
        value = value.slice(0, commentIdx).trim();
      }
    }

    parsed[key] = value;
  }

  return parsed;
}

/**
 * Loads local `.env.local` and `.env` files if present without overwriting
 * variables already injected by the host runtime (Cloud Run, AI Studio, CI).
 * Precedence: existing process.env > .env.local > .env
 */
export function loadLocalEnvFiles(
  cwd: string = process.cwd(),
  target: Record<string, string | undefined> = process.env
): string[] {
  const candidates = ['.env.local', '.env'];
  const loaded: string[] = [];

  for (const filename of candidates) {
    const filePath = path.resolve(cwd, filename);
    // Confine lookup strictly to the intended working directory
    if (!filePath.startsWith(path.resolve(cwd) + path.sep)) continue;
    if (!fs.existsSync(filePath)) continue;

    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      const entries = parseEnvFileContent(content);
      for (const [key, value] of Object.entries(entries)) {
        if (target[key] === undefined) {
          target[key] = value;
        }
      }
      loaded.push(filename);
    } catch {
      // Ignore unreadable local env file; host runtime env remains authoritative
    }
  }

  return loaded;
}

export function isPlaceholderSecret(value?: string): boolean {
  if (!value || typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return KNOWN_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function normalizeSecret(value?: string): string | undefined {
  if (isPlaceholderSecret(value)) return undefined;
  return value!.trim();
}

export function parseNodeEnv(raw?: string): NodeEnv {
  const normalized = (raw || '').trim().toLowerCase();
  if (normalized === 'production') return 'production';
  if (normalized === 'test') return 'test';
  return 'development';
}

export function parsePort(raw?: string, fallback: number = 3000): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return fallback;
  return parsed;
}

export function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/**
 * Rejects loopback, private RFC1918, link-local / cloud metadata, and internal hostnames
 * for outbound integration URLs configured via environment variables.
 */
export function isBlockedOutboundHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv6 private (fc00::/7) and link-local (fe80::/10)
  if (host.includes(':')) {
    if (/^(fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
      return true;
    }
    if (host.startsWith('::ffff:')) {
      return isBlockedOutboundHost(host.slice(7));
    }
    return false;
  }

  // IPv4 private, loopback, and link-local (including 169.254.169.254 metadata endpoint)
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((o) => Number.parseInt(o, 10));
    if (octets.some((o) => o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

export function validateExternalUrl(
  raw: string | undefined,
  fallback: string,
  label: string,
  isProd: boolean,
  warnings: string[]
): string {
  const candidate = (raw || '').trim();
  if (!candidate) return fallback;

  try {
    const parsed = new URL(candidate);
    const allowedProtocols = isProd ? ['https:'] : ['https:', 'http:'];
    if (!allowedProtocols.includes(parsed.protocol)) {
      warnings.push(
        `${label} must use ${isProd ? 'https://' : 'http(s)://'}; using default endpoint.`
      );
      return fallback;
    }
    if (parsed.username || parsed.password) {
      warnings.push(`${label} must not embed credentials in the URL; using default endpoint.`);
      return fallback;
    }
    if (isBlockedOutboundHost(parsed.hostname)) {
      warnings.push(`${label} points to a restricted private or loopback host; using default endpoint.`);
      return fallback;
    }
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    warnings.push(`${label} is not a valid URL; using default endpoint.`);
    return fallback;
  }
}

function parseOptionalUrl(raw: string | undefined): string | undefined {
  const trimmed = (raw || '').trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  if (!raw) return [];
  const origins: string[] = [];
  for (const entry of raw.split(',')) {
    const origin = parseOptionalUrl(entry);
    if (origin && !origins.includes(origin)) {
      origins.push(origin);
    }
  }
  return origins;
}

export function isNodeTestRuntime(
  sourceEnv: Record<string, string | undefined> = process.env
): boolean {
  return (
    parseNodeEnv(sourceEnv.NODE_ENV) === 'test' ||
    Boolean(sourceEnv.NODE_TEST_CONTEXT)
  );
}

/**
 * Resolves the HMAC session signing secret from `process.env.AUTH_SECRET`.
 * Production and development fail closed when the secret is missing or too short.
 * Automated tests may use a process-local secret so the suite can run without host secrets.
 * Secrets are never written to local disk files.
 */
export function resolveSessionSecret(
  sourceEnv: Record<string, string | undefined> = process.env,
  isProd: boolean = parseNodeEnv(sourceEnv.NODE_ENV) === 'production'
): { secret: string; source: 'env' | 'test'; warning?: string } {
  const candidate = normalizeSecret(sourceEnv.AUTH_SECRET);
  if (candidate && candidate.length >= MIN_AUTH_SECRET_LENGTH) {
    return { secret: candidate, source: 'env' };
  }

  if (isNodeTestRuntime(sourceEnv)) {
    const globalStore = globalThis as Record<string, unknown>;
    let testSecret = globalStore[TEST_SECRET_GLOBAL_KEY];
    if (typeof testSecret !== 'string' || testSecret.length < MIN_AUTH_SECRET_LENGTH) {
      testSecret = crypto.randomBytes(32).toString('hex');
      globalStore[TEST_SECRET_GLOBAL_KEY] = testSecret;
    }
    return {
      secret: testSecret as string,
      source: 'test',
      warning: 'AUTH_SECRET is unset in the test runtime; using a process-local signing secret.',
    };
  }

  const reason = candidate
    ? `AUTH_SECRET is shorter than ${MIN_AUTH_SECRET_LENGTH} characters.`
    : 'AUTH_SECRET is missing.';
  throw new Error(
    `[FATAL SECURITY] ${reason} Set AUTH_SECRET from the environment (32+ characters). ` +
      `The server refuses to start without it${isProd ? ' in production' : ''}.`
  );
}

/**
 * Resolves Firebase project and Firestore database identifiers.
 * Explicit environment variables take precedence over `firebase-applet-config.json`.
 */
export function resolveFirebaseConfig(
  sourceEnv: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd()
): { projectId: string; databaseId: string; source: 'env' | 'config_file' | 'default' } {
  let fileProjectId: string | undefined;
  let fileDatabaseId: string | undefined;

  try {
    const configFile = path.resolve(cwd, 'firebase-applet-config.json');
    if (configFile.startsWith(path.resolve(cwd) + path.sep) && fs.existsSync(configFile)) {
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf-8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      if (parsed.projectId?.trim()) fileProjectId = parsed.projectId.trim();
      if (parsed.firestoreDatabaseId?.trim()) fileDatabaseId = parsed.firestoreDatabaseId.trim();
    }
  } catch {
    // Fall back to defaults below
  }

  const envProjectId = sourceEnv.FIREBASE_PROJECT_ID?.trim() || undefined;
  const envDatabaseId = sourceEnv.FIRESTORE_DATABASE_ID?.trim() || undefined;

  const projectId = envProjectId || fileProjectId || DEFAULT_FIREBASE_PROJECT_ID;
  const databaseId = envDatabaseId || fileDatabaseId || DEFAULT_FIRESTORE_DATABASE_ID;

  const source: 'env' | 'config_file' | 'default' =
    envProjectId || envDatabaseId
      ? 'env'
      : fileProjectId || fileDatabaseId
        ? 'config_file'
        : 'default';

  return { projectId, databaseId, source };
}

export function buildServerEnv(
  sourceEnv: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
  loadedEnvFiles: readonly string[] = []
): ServerEnv {
  const warnings: string[] = [];
  const nodeEnv = parseNodeEnv(sourceEnv.NODE_ENV);
  const isProd = nodeEnv === 'production';

  const port = parsePort(sourceEnv.PORT, 3000);
  if (sourceEnv.PORT && String(port) !== sourceEnv.PORT.trim()) {
    warnings.push(`PORT="${sourceEnv.PORT}" is invalid; defaulting to 3000.`);
  }

  const sessionResolved = resolveSessionSecret(sourceEnv, isProd);
  if (sessionResolved.warning) warnings.push(sessionResolved.warning);

  const sessionTtlHours = parsePositiveInt(sourceEnv.SESSION_TTL_HOURS, 24, 1, 168);
  const cronSecret = normalizeSecret(sourceEnv.CRON_SECRET);
  if (isProd && !cronSecret) {
    warnings.push('CRON_SECRET is not set; scheduled weekly report jobs will reject requests.');
  }

  const narrativeModel = (sourceEnv.GEMINI_NARRATIVE_MODEL || 'gemini-3.8-flash').trim() || 'gemini-3.8-flash';
  const auditModel = (sourceEnv.GEMINI_AUDIT_MODEL || narrativeModel).trim() || narrativeModel;

  const dhis2BaseUrl = validateExternalUrl(
    sourceEnv.DHIS2_BASE_URL,
    DEFAULT_DHIS2_BASE_URL,
    'DHIS2_BASE_URL',
    isProd,
    warnings
  );
  const dhis2ApiToken = normalizeSecret(sourceEnv.DHIS2_API_TOKEN);

  const fhirBaseUrl = validateExternalUrl(
    sourceEnv.KENYAEMR_FHIR_BASE_URL,
    DEFAULT_FHIR_BASE_URL,
    'KENYAEMR_FHIR_BASE_URL',
    isProd,
    warnings
  );
  const fhirApiToken = normalizeSecret(sourceEnv.KENYAEMR_FHIR_API_TOKEN);

  const smsUsername = sourceEnv.AFRICASTALKING_USERNAME?.trim() || 'sandbox';
  const smsApiKey = normalizeSecret(sourceEnv.AFRICASTALKING_API_KEY);
  const smsSenderId = sourceEnv.AFRICASTALKING_SENDER_ID?.trim() || undefined;

  const firebase = resolveFirebaseConfig(sourceEnv, cwd);

  return Object.freeze({
    nodeEnv,
    isProd,
    isDev: nodeEnv === 'development',
    isTest: nodeEnv === 'test',
    port,
    appUrl: parseOptionalUrl(sourceEnv.APP_URL),
    allowedOrigins: Object.freeze(parseAllowedOrigins(sourceEnv.ALLOWED_ORIGINS)),
    session: Object.freeze({
      secret: sessionResolved.secret,
      source: sessionResolved.source,
      ttlMs: sessionTtlHours * 60 * 60 * 1000,
    }),
    cron: Object.freeze({
      secret: cronSecret,
      isConfigured: Boolean(cronSecret && cronSecret.length >= 16),
    }),
    gemini: Object.freeze({
      narrativeModel,
      auditModel,
      timeoutMs: parsePositiveInt(sourceEnv.GEMINI_TIMEOUT_MS, 20_000, 3_000, 60_000),
      maxRetries: parsePositiveInt(sourceEnv.GEMINI_MAX_RETRIES, 2, 0, 5),
    }),
    rateLimit: Object.freeze({
      windowMs: parsePositiveInt(sourceEnv.RATE_LIMIT_WINDOW_MS, 60_000, 1_000, 3_600_000),
      maxApiRequests: parsePositiveInt(sourceEnv.RATE_LIMIT_MAX_API, 120, 10, 10_000),
      maxAiRequests: parsePositiveInt(sourceEnv.RATE_LIMIT_MAX_AI, 30, 5, 1_000),
    }),
    firebase: Object.freeze(firebase),
    dhis2: Object.freeze({
      baseUrl: dhis2BaseUrl,
      apiToken: dhis2ApiToken,
      isConfigured: Boolean(dhis2ApiToken),
    }),
    fhir: Object.freeze({
      baseUrl: fhirBaseUrl,
      apiToken: fhirApiToken,
      isConfigured: Boolean(fhirApiToken),
    }),
    sms: Object.freeze({
      username: smsUsername,
      apiKey: smsApiKey,
      senderId: smsSenderId,
      isConfigured: Boolean(smsApiKey),
    }),
    loadedEnvFiles: Object.freeze([...loadedEnvFiles]),
    warnings: Object.freeze(warnings),
  });
}

// Auto-load local .env files on server startup (skip during automated unit tests)
const isRunningNodeTest = isNodeTestRuntime(process.env);

const initialLoadedEnvFiles = isRunningNodeTest ? [] : loadLocalEnvFiles();

/**
 * Validated, immutable server environment configuration.
 */
export const serverEnv: ServerEnv = buildServerEnv(
  process.env,
  process.cwd(),
  initialLoadedEnvFiles
);

/**
 * Reads `GEMINI_API_KEY` dynamically from server `process.env` so secret rotation
 * and runtime injection take effect cleanly without exposing keys to callers.
 */
export function getGeminiApiKey(): string | undefined {
  return normalizeSecret(process.env.GEMINI_API_KEY);
}

/**
 * Derives safe CSP `connect-src` origins from validated outbound integration URLs.
 */
export function getAllowedCspConnectOrigins(config: ServerEnv = serverEnv): string[] {
  const origins = new Set<string>();
  for (const rawUrl of [config.dhis2.baseUrl, config.fhir.baseUrl]) {
    try {
      const u = new URL(rawUrl);
      if (u.protocol === 'https:' || (!config.isProd && u.protocol === 'http:')) {
        origins.add(u.origin);
      }
    } catch {
      // Already validated by buildServerEnv
    }
  }
  return Array.from(origins);
}

/**
 * Returns a safe, secret-free diagnostic summary suitable for health checks or startup logs.
 * Never exposes API keys, tokens, or signing secrets.
 */
export function getEnvDiagnostics(config: ServerEnv = serverEnv) {
  return {
    nodeEnv: config.nodeEnv,
    port: config.port,
    geminiConfigured: Boolean(getGeminiApiKey()),
    sessionSecretMode: config.session.source,
    cronConfigured: config.cron.isConfigured,
    firebase: {
      projectId: config.firebase.projectId,
      source: config.firebase.source,
    },
    integrations: {
      dhis2: {
        endpoint: config.dhis2.baseUrl,
        configured: config.dhis2.isConfigured,
        mode: config.dhis2.isConfigured ? ('live' as const) : ('sandbox' as const),
      },
      fhir: {
        endpoint: config.fhir.baseUrl,
        configured: config.fhir.isConfigured,
        mode: config.fhir.isConfigured ? ('live' as const) : ('sandbox' as const),
      },
      sms: {
        username: config.sms.username,
        configured: config.sms.isConfigured,
        mode: config.sms.isConfigured ? ('live' as const) : ('sandbox' as const),
      },
    },
  };
}

export function logStartupEnvSummary(config: ServerEnv = serverEnv): void {
  const diag = getEnvDiagnostics(config);
  const envFileNote =
    config.loadedEnvFiles.length > 0
      ? `loaded=${config.loadedEnvFiles.join(',')}`
      : 'source=runtime';

  console.log(
    `[Env] mode=${diag.nodeEnv} port=${diag.port} ${envFileNote} ` +
      `gemini=${diag.geminiConfigured ? 'configured' : 'deterministic'} ` +
      `session=${diag.sessionSecretMode} ` +
      `cron=${diag.cronConfigured ? 'configured' : 'disabled'} ` +
      `dhis2=${diag.integrations.dhis2.mode} ` +
      `fhir=${diag.integrations.fhir.mode} ` +
      `sms=${diag.integrations.sms.mode} ` +
      `firebase=${diag.firebase.source}`
  );

  for (const warning of config.warnings) {
    console.warn(`[Env Warning] ${warning}`);
  }
}
