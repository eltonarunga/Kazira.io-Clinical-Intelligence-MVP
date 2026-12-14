/**
 * Client-side environment configuration (Vite `import.meta.env` only).
 * Never reads Node `process.env` or private server secrets.
 */

function normalizeApiBaseUrl(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';

  // Allow relative path prefixes (e.g. "/proxy")
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed.replace(/\/+$/, '');
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // Ignore malformed override and default to same-origin relative routes
  }

  return '';
}

const metaEnv: Partial<ImportMetaEnv> =
  (typeof import.meta !== 'undefined' && import.meta.env) || {
    MODE: 'production',
    DEV: false,
    PROD: true,
    VITE_API_BASE_URL: undefined,
  };

export const clientEnv = Object.freeze({
  mode: metaEnv.MODE || 'production',
  isDev: Boolean(metaEnv.DEV),
  isProd: Boolean(metaEnv.PROD),
  apiBaseUrl: normalizeApiBaseUrl(metaEnv.VITE_API_BASE_URL),
});
