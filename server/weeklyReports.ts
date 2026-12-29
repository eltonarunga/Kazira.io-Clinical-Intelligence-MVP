import crypto from 'crypto';
import { ReportOutput } from '../types';
import { auditReport, extractMetrics, generateNarrative } from './gemini';
import { serverEnv } from './env';
import { serverStore } from './store';

export interface WeeklyReportJobResult {
  weekId: string;
  generated: number;
  skipped: number;
  facilities: Array<{
    facilityCode: string;
    reportId: string;
    status: 'generated' | 'skipped';
  }>;
}

export function isoWeekId(date: Date = new Date()): string {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

export function weeklyReportId(facilityCode: string, weekId: string): string {
  const clean = facilityCode.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `WEEKLY-${clean}-${weekId}`;
}

export function verifyCronSecret(provided: string | undefined): boolean {
  const expected = serverEnv.cron.secret;
  if (!expected || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function buildFacilityBriefing(facilityCode: string, isGuest: boolean): string {
  const debts = serverStore.getDebts(isGuest, facilityCode);
  const recovery = serverStore.getRecoveryEntries(isGuest, facilityCode);
  const claims = serverStore.getClaims(isGuest, facilityCode);
  const pending = debts.filter(d => d.status === 'pending');
  const unbilled = pending.reduce((sum, d) => sum + (d.estimatedKes || 0), 0);
  const collected = recovery.reduce((sum, r) => sum + (r.collectedKes || 0), 0);
  const procedureLines = pending
    .slice(0, 12)
    .map(d => `- ${d.procedureName}: KES ${d.estimatedKes.toLocaleString()} (${d.patientRef})`)
    .join('\n');

  return [
    `Facility: ${facilityCode}`,
    `Unbilled procedures: ${pending.length}`,
    `revenue leakage: KES ${unbilled.toLocaleString()}`,
    `Revenue collected this week: KES ${collected.toLocaleString()}`,
    `SHA claim volume: ${claims.length}`,
    `Pending findings use de-identified patient tokens only.`,
    procedureLines || '- No pending unbilled findings this week.',
  ].join('\n');
}

async function generateFacilityWeeklyReport(
  facilityCode: string,
  isGuest: boolean,
  weekId: string,
  force: boolean
): Promise<{ report: ReportOutput; status: 'generated' | 'skipped' }> {
  const reportId = weeklyReportId(facilityCode, weekId);
  const existing = serverStore.findReportById(reportId, isGuest, facilityCode);
  if (existing && !force) {
    return { report: existing, status: 'skipped' };
  }

  const briefing = buildFacilityBriefing(facilityCode, isGuest);
  const narrative = await generateNarrative(briefing);
  const audit = await auditReport(briefing, narrative);
  const metrics = await extractMetrics(briefing);

  const report = serverStore.saveReport(
    {
      id: reportId,
      narrative,
      audit,
      metrics,
      timestamp: new Date().toISOString(),
      createdBy: 'weekly-report-job',
    },
    isGuest,
    facilityCode,
    { userId: 'weekly-report-job', role: 'system' }
  );

  return { report, status: 'generated' };
}

export async function runWeeklyReportJob(options: {
  weekId?: string;
  force?: boolean;
  includeGuest?: boolean;
} = {}): Promise<WeeklyReportJobResult> {
  const weekId = options.weekId || isoWeekId();
  const force = Boolean(options.force);
  const facilities = serverStore.listRegisteredFacilities();
  const results: WeeklyReportJobResult['facilities'] = [];
  let generated = 0;
  let skipped = 0;

  const targets: Array<{ facilityCode: string; isGuest: boolean }> = facilities.map(f => ({
    facilityCode: f.facilityCode,
    isGuest: false,
  }));

  if (options.includeGuest || facilities.length === 0) {
    targets.push({ facilityCode: 'MFL #DEMO-01', isGuest: true });
  }

  for (const target of targets) {
    const outcome = await generateFacilityWeeklyReport(target.facilityCode, target.isGuest, weekId, force);
    results.push({
      facilityCode: target.facilityCode,
      reportId: outcome.report.id || weeklyReportId(target.facilityCode, weekId),
      status: outcome.status,
    });
    if (outcome.status === 'generated') generated += 1;
    else skipped += 1;
  }

  return { weekId, generated, skipped, facilities: results };
}
