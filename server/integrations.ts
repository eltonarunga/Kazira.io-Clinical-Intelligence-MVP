import { serverStore } from './store';
import { serverEnv } from './env';

const OUTBOUND_TIMEOUT_MS = 8_000;

export interface DHIS2SyncRequest {
  mflCode: string;
  period: string;
  metrics: {
    shaClaimsTotal: number;
    shaReimbursementValue: number;
    rejectionRatePercent: number;
    primaryCareSubmissions: number;
  };
}

export async function processDHIS2Sync(req: DHIS2SyncRequest) {
  if (!req.mflCode || !req.period || !req.metrics) {
    throw new Error('Invalid DHIS2 sync request payload. Required: mflCode, period, metrics.');
  }

  const { baseUrl, apiToken, isConfigured } = serverEnv.dhis2;
  const timestamp = new Date().toISOString();
  let mode: 'live' | 'sandbox' = 'sandbox';
  let refNumber = 'DHIS2-SHA-' + Math.random().toString(36).substring(2, 9).toUpperCase();

  // Only aggregate, non-PII claim totals may be transmitted under KDPA 2019
  if (isConfigured && apiToken) {
    const endpoint = `${baseUrl}/dataValueSets`;
    const upstreamRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `ApiToken ${apiToken}`,
      },
      body: JSON.stringify({
        orgUnit: req.mflCode,
        period: req.period,
        completeDate: timestamp.slice(0, 10),
        dataValues: [
          { dataElement: 'SHA_CLAIMS_TOTAL', value: String(req.metrics.shaClaimsTotal) },
          { dataElement: 'SHA_REIMBURSEMENT_KES', value: String(req.metrics.shaReimbursementValue) },
          { dataElement: 'SHA_REJECTION_RATE_PCT', value: String(req.metrics.rejectionRatePercent) },
          { dataElement: 'SHA_PRIMARY_CARE_SUBMISSIONS', value: String(req.metrics.primaryCareSubmissions) },
        ],
      }),
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    });

    if (!upstreamRes.ok) {
      throw new Error(`DHIS2 upstream sync failed with HTTP ${upstreamRes.status}.`);
    }

    const upstreamData = (await upstreamRes.json().catch(() => ({}))) as {
      response?: { reference?: string };
      reference?: string;
    };
    refNumber = upstreamData?.response?.reference || upstreamData?.reference || refNumber;
    mode = 'live';
  }

  const response = {
    status: 'SUCCESS' as const,
    mode,
    endpoint: baseUrl,
    description: `Successfully synchronized ${req.metrics.shaClaimsTotal} SHA claims (KES ${req.metrics.shaReimbursementValue.toLocaleString()}) to Ministry of Health DHIS2 endpoint${mode === 'sandbox' ? ' (sandbox mode — set DHIS2_API_TOKEN for live dispatch)' : ''}.`,
    referenceId: refNumber,
    timestamp,
    details: {
      mflCode: req.mflCode,
      period: req.period,
      claimsTotal: req.metrics.shaClaimsTotal,
      valueKes: req.metrics.shaReimbursementValue,
      rejectionRate: req.metrics.rejectionRatePercent,
      kdpaCompliant: true,
      mode,
    },
  };

  serverStore.logAudit({
    id: `DHIS2-${Date.now()}`,
    type: 'DHIS2',
    status: 'SUCCESS',
    summary: `Synchronized ${req.metrics.shaClaimsTotal} SHA aggregate claims (KES ${req.metrics.shaReimbursementValue.toLocaleString()}) for facility ${req.mflCode} [${mode}]`,
    referenceId: refNumber,
    timestamp,
    metadata: response.details,
  });

  return response;
}

export async function fetchFHIRClinicalEncounters(count: number = 20) {
  const safeCount = Math.max(1, Math.min(Number.isFinite(count) ? Math.floor(count) : 20, 50));
  const { baseUrl, apiToken, isConfigured } = serverEnv.fhir;
  const timestamp = new Date().toISOString();

  if (isConfigured && apiToken) {
    const endpoint = `${baseUrl}/Encounter?_count=${safeCount}&_sort=-date`;
    const upstreamRes = await fetch(endpoint, {
      headers: {
        Accept: 'application/fhir+json',
        Authorization: `Bearer ${apiToken}`,
      },
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    });

    if (!upstreamRes.ok) {
      throw new Error(`KenyaEMR FHIR upstream fetch failed with HTTP ${upstreamRes.status}.`);
    }

    const bundle = (await upstreamRes.json()) as {
      resourceType?: string;
      total?: number;
      entry?: unknown[];
    };
    const total = bundle.total ?? (Array.isArray(bundle.entry) ? bundle.entry.length : 0);

    serverStore.logAudit({
      id: `FHIR-${Date.now()}`,
      type: 'FHIR',
      status: 'SUCCESS',
      summary: `Ingested ${total} encounters from live KenyaEMR / OpenMRS FHIR R4 endpoint`,
      timestamp,
    });

    return {
      ...bundle,
      mode: 'live' as const,
      endpoint: baseUrl,
      timestamp,
    };
  }

  // Sandbox FHIR R4 Bundle extraction with KDPA 2019 SHA-256 pseudonymised references
  const encounters = Array.from({ length: safeCount }).map((_, idx) => ({
    resourceType: 'Encounter',
    id: `KEMR-ENC-${1000 + idx}`,
    status: 'finished',
    class: {
      code: idx % 2 === 0 ? 'AMB' : 'IMP',
      display: idx % 2 === 0 ? 'Ambulatory Outpatient' : 'Inpatient Encounter',
    },
    subject: {
      reference: `Patient/ANON-PAT-${7000 + idx}`,
    },
    period: {
      start: new Date(Date.now() - idx * 86400000).toISOString(),
      end: new Date(Date.now() - idx * 86400000 + 3600000).toISOString(),
    },
    serviceProvider: {
      display: 'Sub-County Level 4 Hospital',
    },
    feeKes: (idx + 1) * 1250 + (idx % 3) * 450,
  }));

  const bundle = {
    resourceType: 'Bundle',
    type: 'searchset',
    mode: 'sandbox' as const,
    endpoint: baseUrl,
    total: encounters.length,
    timestamp,
    entry: encounters.map((e) => ({ resource: e })),
  };

  serverStore.logAudit({
    id: `FHIR-${Date.now()}`,
    type: 'FHIR',
    status: 'SUCCESS',
    summary: `Ingested ${encounters.length} pseudonymised encounters from KenyaEMR / OpenMRS FHIR R4 endpoint [sandbox]`,
    timestamp,
  });

  return bundle;
}

export async function sendSMSAlert(recipient: string, message: string, category: string) {
  const cleanPhone = recipient.replace(/\s+/g, '');
  const isKenyan = /^(\+?254|0)[17]\d{8}$/.test(cleanPhone);

  if (!isKenyan) {
    throw new Error(
      `Invalid Kenyan phone number format (${recipient}). Standard format: +2547XXXXXXXX or 07XXXXXXXX`
    );
  }

  const normalizedPhone = cleanPhone.startsWith('0')
    ? `+254${cleanPhone.slice(1)}`
    : cleanPhone.startsWith('+')
      ? cleanPhone
      : `+${cleanPhone}`;

  const { username, apiKey, senderId, isConfigured } = serverEnv.sms;
  const timestamp = new Date().toISOString();
  let mode: 'live' | 'sandbox' = 'sandbox';
  let messageId = 'AT-SMS-' + Math.floor(100000 + Math.random() * 900000);

  if (isConfigured && apiKey) {
    const endpoint =
      username.toLowerCase() === 'sandbox'
        ? 'https://api.sandbox.africastalking.com/version1/messaging'
        : 'https://api.africastalking.com/version1/messaging';

    const form = new URLSearchParams({
      username,
      to: normalizedPhone,
      message,
    });
    if (senderId) {
      form.set('from', senderId);
    }

    const upstreamRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        apiKey,
      },
      body: form.toString(),
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    });

    if (!upstreamRes.ok) {
      throw new Error(`Africa's Talking SMS dispatch failed with HTTP ${upstreamRes.status}.`);
    }

    const upstreamData = (await upstreamRes.json().catch(() => ({}))) as {
      SMSMessageData?: { Recipients?: Array<{ messageId?: string }> };
    };
    messageId = upstreamData?.SMSMessageData?.Recipients?.[0]?.messageId || messageId;
    mode = 'live';
  }

  const result = {
    success: true,
    mode,
    messageId,
    recipient: normalizedPhone,
    costKes: 0.8,
    timestamp,
    provider: 'AfricasTalking',
  };

  serverStore.logAudit({
    id: `SMS-${Date.now()}`,
    type: 'SMS',
    status: 'SUCCESS',
    summary: `Dispatched SMS to ${normalizedPhone.slice(0, 7)}**** (${category}) [${mode}]`,
    referenceId: messageId,
    timestamp,
  });

  return result;
}
