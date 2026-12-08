/**
 * Kazira Clinical Intelligence - Deterministic Billing Reconciliation Engine
 * 
 * Strict architectural rule:
 * Core financial metrics (unbilled procedures, revenue leakage, underbilled variance)
 * MUST be calculated algorithmically using deterministic comparison between clinical
 * encounter procedures and billed invoices/claims.
 * 
 * Generative AI models are strictly reserved for narrative synthesis, clinical summaries,
 * and conversational audit trails—NEVER for computing underlying financial figures.
 */

import { DebtItem } from '../types';

export interface PerformedProcedure {
  id: string;
  patientPseudonym: string; // e.g. "ANON-PAT-8812"
  procedureCode: string;    // e.g. "RAD-US-01", "SURG-MIN-02"
  procedureName: string;
  standardTariffKes: number;
  department: string;       // e.g. "Radiology", "Theatre", "Laboratory", "Pharmacy"
  doctorName: string;
  encounterDate: string;    // YYYY-MM-DD or ISO / DD/MM/YYYY
  notes?: string;
}

export interface BilledInvoice {
  id: string;
  patientPseudonym: string;
  procedureCode?: string;
  procedureName?: string;
  billedAmountKes: number;
  status: 'paid' | 'invoiced' | 'pending' | 'rejected' | 'unbilled';
  invoiceRef?: string;
  encounterDate?: string;
  copayAmountKes?: number;
  insurancePaidKes?: number;
  insurerName?: string;
}

export interface DepartmentLeakageSummary {
  department: string;
  unbilledCount: number;
  unbilledKes: number;
  totalProcedures: number;
  potentialKes: number;
  leakagePercentage: number;
}

export interface PractitionerLeakageSummary {
  doctorName: string;
  unbilledCount: number;
  unbilledKes: number;
  totalProcedures: number;
}

export interface ReconciliationResult {
  totalProceduresPerformed: number;
  totalPotentialRevenueKes: number;
  totalBilledRevenueKes: number;
  totalUnbilledRevenueKes: number;
  leakagePercentage: number;
  unbilledProceduresCount: number;
  underbilledProceduresCount: number;
  fullyBilledProceduresCount: number;
  totalCopayGapKes: number;
  copayGapsCount: number;
  unbilledItems: Array<{
    procedure: PerformedProcedure;
    gapType: 'Completely Unbilled' | 'Underbilled Variance' | 'Uncollected Patient Co-pay';
    unbilledAmountKes: number;
    matchingInvoice?: BilledInvoice;
  }>;
  departmentBreakdown: Record<string, DepartmentLeakageSummary>;
  practitionerBreakdown: Record<string, PractitionerLeakageSummary>;
  generatedDebtItems: DebtItem[];
}

/**
 * Normalizes strings for robust matching (removes punctuation, lowercases, handles whitespace)
 */
function normalizeKey(str: string): string {
  return str.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Safely parses an encounter date string into ISO YYYY-MM-DD and computes positive days outstanding.
 * Handles ISO timestamps, YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, and unparseable fallbacks without NaN.
 */
export function parseSafeEncounterDate(dateStr?: string): { formattedDate: string; daysOutstanding: number } {
  const fallback = new Date().toISOString().split('T')[0];
  if (!dateStr || typeof dateStr !== 'string' || !dateStr.trim()) {
    return { formattedDate: fallback, daysOutstanding: 1 };
  }

  const trimmed = dateStr.trim();
  let parsed: Date | null = null;

  // Check DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    const year = parseInt(dmyMatch[3], 10);
    parsed = new Date(year, month, day);
  } else {
    const attempt = new Date(trimmed);
    if (!isNaN(attempt.getTime())) {
      parsed = attempt;
    }
  }

  if (!parsed || isNaN(parsed.getTime())) {
    return { formattedDate: fallback, daysOutstanding: 1 };
  }

  const now = Date.now();
  const diffDays = Math.floor((now - parsed.getTime()) / (1000 * 60 * 60 * 24));
  const daysOutstanding = Math.max(1, isNaN(diffDays) ? 1 : diffDays);
  const formattedDate = parsed.toISOString().split('T')[0];

  return { formattedDate, daysOutstanding };
}

/**
 * Reconciles clinical encounter procedures against billing invoices deterministically.
 */
export function reconcileProceduresAgainstInvoices(
  procedures: PerformedProcedure[],
  invoices: BilledInvoice[],
  facilityCode: string = 'MFL #14920'
): ReconciliationResult {
  let totalPotentialRevenueKes = 0;
  let totalBilledRevenueKes = 0;
  let totalUnbilledRevenueKes = 0;
  let unbilledProceduresCount = 0;
  let underbilledProceduresCount = 0;
  let fullyBilledProceduresCount = 0;
  let totalCopayGapKes = 0;
  let copayGapsCount = 0;

  const unbilledItems: ReconciliationResult['unbilledItems'] = [];
  const generatedDebtItems: DebtItem[] = [];

  const deptMap: Record<string, { unbilledCount: number; unbilledKes: number; totalProcedures: number; potentialKes: number }> = {};
  const doctorMap: Record<string, { unbilledCount: number; unbilledKes: number; totalProcedures: number }> = {};

  // Build lookup index of invoices by patient and procedure
  // Key format: `${patientNorm}_${procedureCodeNorm}` or fallback `${patientNorm}`
  const invoiceLookup = new Map<string, BilledInvoice[]>();
  for (const inv of invoices) {
    const pNorm = normalizeKey(inv.patientPseudonym);
    const cNorm = inv.procedureCode ? normalizeKey(inv.procedureCode) : '';
    const key = `${pNorm}_${cNorm}`;
    
    if (!invoiceLookup.has(key)) {
      invoiceLookup.set(key, []);
    }
    invoiceLookup.get(key)!.push(inv);

    // Also index by patient alone for fuzzy fallback
    if (!invoiceLookup.has(pNorm)) {
      invoiceLookup.set(pNorm, []);
    }
    invoiceLookup.get(pNorm)!.push(inv);
  }

  // Set of matched invoice IDs to prevent double counting
  const matchedInvoiceIds = new Set<string>();

  for (const proc of procedures) {
    const tariff = Math.max(0, Math.round(proc.standardTariffKes));
    totalPotentialRevenueKes += tariff;

    // Track department potential
    const dept = proc.department || 'General Outpatient';
    if (!deptMap[dept]) {
      deptMap[dept] = { unbilledCount: 0, unbilledKes: 0, totalProcedures: 0, potentialKes: 0 };
    }
    deptMap[dept].totalProcedures += 1;
    deptMap[dept].potentialKes += tariff;

    // Track doctor total
    const doctor = proc.doctorName || 'Unassigned Attending';
    if (!doctorMap[doctor]) {
      doctorMap[doctor] = { unbilledCount: 0, unbilledKes: 0, totalProcedures: 0 };
    }
    doctorMap[doctor].totalProcedures += 1;

    // Try finding matching invoice
    const pNorm = normalizeKey(proc.patientPseudonym);
    const cNorm = normalizeKey(proc.procedureCode);
    const specificKey = `${pNorm}_${cNorm}`;

    let matchedInvoice: BilledInvoice | undefined = undefined;

    // 1. Try exact patient + procedureCode match
    const specificMatches = invoiceLookup.get(specificKey) || [];
    for (const cand of specificMatches) {
      if (!matchedInvoiceIds.has(cand.id)) {
        matchedInvoice = cand;
        matchedInvoiceIds.add(cand.id);
        break;
      }
    }

    // 2. Try patient match where name matches or date matches
    if (!matchedInvoice) {
      const patientMatches = invoiceLookup.get(pNorm) || [];
      for (const cand of patientMatches) {
        if (!matchedInvoiceIds.has(cand.id)) {
          const nameMatches = cand.procedureName && normalizeKey(cand.procedureName) === normalizeKey(proc.procedureName);
          const dateMatches = cand.encounterDate && (
            cand.encounterDate === proc.encounterDate ||
            parseSafeEncounterDate(cand.encounterDate).formattedDate === parseSafeEncounterDate(proc.encounterDate).formattedDate
          );
          if (nameMatches || dateMatches) {
            matchedInvoice = cand;
            matchedInvoiceIds.add(cand.id);
            break;
          }
        }
      }
    }

    const { formattedDate, daysOutstanding } = parseSafeEncounterDate(proc.encounterDate);

    // Analyze billing status
    if (!matchedInvoice || matchedInvoice.status === 'unbilled' || matchedInvoice.billedAmountKes <= 0) {
      // Completely unbilled procedure
      unbilledProceduresCount += 1;
      totalUnbilledRevenueKes += tariff;
      deptMap[dept].unbilledCount += 1;
      deptMap[dept].unbilledKes += tariff;
      doctorMap[doctor].unbilledCount += 1;
      doctorMap[doctor].unbilledKes += tariff;

      unbilledItems.push({
        procedure: proc,
        gapType: 'Completely Unbilled',
        unbilledAmountKes: tariff,
        matchingInvoice: matchedInvoice
      });

      generatedDebtItems.push({
        id: `DEBT-AUTO-${proc.id}`,
        patientRef: proc.patientPseudonym,
        datePerformed: formattedDate,
        procedureName: proc.procedureName,
        gapType: 'Unbilled Procedure',
        estimatedKes: tariff,
        daysOutstanding,
        status: 'pending',
        attribution: 'kazira_flagged',
        department: dept,
        doctorName: proc.doctorName,
        insurer: matchedInvoice?.insurerName || 'Out-of-Pocket'
      });
    } else if (matchedInvoice.billedAmountKes < tariff) {
      // Underbilled procedure or Uncollected Co-payment
      const diffKes = tariff - matchedInvoice.billedAmountKes;
      underbilledProceduresCount += 1;
      totalBilledRevenueKes += matchedInvoice.billedAmountKes;
      totalUnbilledRevenueKes += diffKes;
      deptMap[dept].unbilledCount += 1;
      deptMap[dept].unbilledKes += diffKes;
      doctorMap[doctor].unbilledCount += 1;
      doctorMap[doctor].unbilledKes += diffKes;

      // Identify whether discrepancy is specifically an uncollected patient co-payment
      const isCopayGap = Boolean(
        matchedInvoice.copayAmountKes &&
        matchedInvoice.copayAmountKes > 0 &&
        matchedInvoice.copayAmountKes === diffKes
      );

      if (isCopayGap) {
        totalCopayGapKes += diffKes;
        copayGapsCount += 1;
      }

      const gapCategory = isCopayGap ? 'Uncollected Patient Co-pay' : 'Underbilled Variance';

      unbilledItems.push({
        procedure: proc,
        gapType: gapCategory,
        unbilledAmountKes: diffKes,
        matchingInvoice: matchedInvoice
      });

      generatedDebtItems.push({
        id: `DEBT-UNDER-${proc.id}`,
        patientRef: proc.patientPseudonym,
        datePerformed: formattedDate,
        procedureName: `${proc.procedureName} (${isCopayGap ? 'Uncollected Patient Co-pay' : 'Underbilled Tariff Variance'})`,
        gapType: isCopayGap ? 'Uncollected Patient Co-pay' : 'Underbilled Procedure Item',
        estimatedKes: diffKes,
        daysOutstanding,
        status: 'pending',
        attribution: 'kazira_flagged',
        department: dept,
        doctorName: proc.doctorName,
        insurer: matchedInvoice.insurerName || 'Private Insurer'
      });
    } else {
      // Fully billed
      fullyBilledProceduresCount += 1;
      totalBilledRevenueKes += matchedInvoice.billedAmountKes;
    }
  }

  // Calculate leakage percentage
  const leakagePercentage = totalPotentialRevenueKes > 0
    ? Number(((totalUnbilledRevenueKes / totalPotentialRevenueKes) * 100).toFixed(2))
    : 0;

  // Finalize department breakdown sorted by highest unbilled leakage
  const departmentBreakdown: Record<string, DepartmentLeakageSummary> = {};
  const sortedDepts = Object.entries(deptMap).sort((a, b) => b[1].unbilledKes - a[1].unbilledKes);
  for (const [deptName, stats] of sortedDepts) {
    const lPct = stats.potentialKes > 0
      ? Number(((stats.unbilledKes / stats.potentialKes) * 100).toFixed(2))
      : 0;
    departmentBreakdown[deptName] = {
      department: deptName,
      unbilledCount: stats.unbilledCount,
      unbilledKes: stats.unbilledKes,
      totalProcedures: stats.totalProcedures,
      potentialKes: stats.potentialKes,
      leakagePercentage: lPct
    };
  }

  // Finalize doctor breakdown sorted by highest unbilled leakage
  const practitionerBreakdown: Record<string, PractitionerLeakageSummary> = {};
  const sortedDocs = Object.entries(doctorMap).sort((a, b) => b[1].unbilledKes - a[1].unbilledKes);
  for (const [docName, stats] of sortedDocs) {
    practitionerBreakdown[docName] = {
      doctorName: docName,
      unbilledCount: stats.unbilledCount,
      unbilledKes: stats.unbilledKes,
      totalProcedures: stats.totalProcedures
    };
  }

  return {
    totalProceduresPerformed: procedures.length,
    totalPotentialRevenueKes,
    totalBilledRevenueKes,
    totalUnbilledRevenueKes,
    leakagePercentage,
    unbilledProceduresCount,
    underbilledProceduresCount,
    fullyBilledProceduresCount,
    totalCopayGapKes,
    copayGapsCount,
    unbilledItems,
    departmentBreakdown,
    practitionerBreakdown,
    generatedDebtItems
  };
}

/**
 * Creates a verified factual summary prompt string for Gemini,
 * guaranteeing the model only receives deterministic ground-truth numbers.
 */
export function buildVerifiedDeterministicSummary(result: ReconciliationResult): string {
  const lines = [
    `DETERMINISTIC GROUND TRUTH (VERIFIED PROCEDURE AUDIT):`,
    `- Total Procedures Performed: ${result.totalProceduresPerformed}`,
    `- Total Potential Revenue: KES ${result.totalPotentialRevenueKes.toLocaleString()}`,
    `- Total Invoiced Revenue: KES ${result.totalBilledRevenueKes.toLocaleString()}`,
    `- Total Unbilled Revenue Variance: KES ${result.totalUnbilledRevenueKes.toLocaleString()}`,
    `- Clinical Revenue Leakage Rate: ${result.leakagePercentage}%`,
    `- Unbilled Procedures Count: ${result.unbilledProceduresCount}`,
    `- Underbilled Tariff Discrepancies Count: ${result.underbilledProceduresCount}`,
    `- Fully Reconciled Procedures Count: ${result.fullyBilledProceduresCount}`
  ];

  if (result.copayGapsCount > 0) {
    lines.push(`- Uncollected Patient Co-pays: KES ${result.totalCopayGapKes.toLocaleString()} across ${result.copayGapsCount} encounters`);
  }

  lines.push(
    `\nDEPARTMENT BREAKDOWN:`,
    ...Object.values(result.departmentBreakdown).map(
      d => `  * ${d.department}: KES ${d.unbilledKes.toLocaleString()} unbilled across ${d.unbilledCount} procedures (${d.leakagePercentage}% leakage)`
    ),
    `\nATTENDING PRACTITIONER BREAKDOWN:`,
    ...Object.values(result.practitionerBreakdown).map(
      p => `  * ${p.doctorName}: KES ${p.unbilledKes.toLocaleString()} unbilled (${p.unbilledCount} items)`
    )
  );

  return lines.join('\n');
}

/**
 * Generates an audit-grade CSV export formatted for hospital CFOs and internal auditors.
 * Strictly compliant with KDPA 2019 pseudonymisation principles.
 */
export function exportReconciliationToCsv(result: ReconciliationResult, facilityCode: string = 'MFL #14920'): string {
  const lines: string[] = [];
  lines.push(`"Kazira Clinical Intelligence - Deterministic Billing Reconciliation Report"`);
  lines.push(`"Facility Code:","${facilityCode}"`);
  lines.push(`"Report Generated:","${new Date().toISOString()}"`);
  lines.push(`"Total Procedures:","${result.totalProceduresPerformed}"`);
  lines.push(`"Total Potential Revenue (KES):","${result.totalPotentialRevenueKes}"`);
  lines.push(`"Total Invoiced Revenue (KES):","${result.totalBilledRevenueKes}"`);
  lines.push(`"Total Unbilled Leakage (KES):","${result.totalUnbilledRevenueKes}"`);
  lines.push(`"Revenue Leakage Rate:","${result.leakagePercentage}%"`);
  lines.push(`"Completely Unbilled Count:","${result.unbilledProceduresCount}"`);
  lines.push(`"Underbilled Tariff Variance Count:","${result.underbilledProceduresCount}"`);
  if (result.copayGapsCount > 0) {
    lines.push(`"Uncollected Co-pays Count:","${result.copayGapsCount}"`);
    lines.push(`"Uncollected Co-pays (KES):","${result.totalCopayGapKes}"`);
  }
  lines.push(``);
  lines.push(`"UNBILLED & DISCREPANT PROCEDURES"`);
  lines.push(`"Procedure ID","Patient Ref (KDPA Pseudonym)","Encounter Date","Procedure Code","Procedure Name","Department","Doctor","Tariff (KES)","Gap Type","Unbilled Variance (KES)","Invoice Ref"`);
  for (const item of result.unbilledItems) {
    lines.push([
      `"${item.procedure.id}"`,
      `"${item.procedure.patientPseudonym}"`,
      `"${item.procedure.encounterDate}"`,
      `"${item.procedure.procedureCode}"`,
      `"${item.procedure.procedureName.replace(/"/g, '""')}"`,
      `"${item.procedure.department}"`,
      `"${item.procedure.doctorName}"`,
      item.procedure.standardTariffKes,
      `"${item.gapType}"`,
      item.unbilledAmountKes,
      `"${item.matchingInvoice?.invoiceRef || 'N/A'}"`
    ].join(','));
  }
  lines.push(``);
  lines.push(`"DEPARTMENT LEAKAGE SUMMARY"`);
  lines.push(`"Department","Unbilled Count","Unbilled (KES)","Total Procedures","Potential (KES)","Leakage %"`);
  for (const dept of Object.values(result.departmentBreakdown)) {
    lines.push([
      `"${dept.department}"`,
      dept.unbilledCount,
      dept.unbilledKes,
      dept.totalProcedures,
      dept.potentialKes,
      `"${dept.leakagePercentage}%"`
    ].join(','));
  }
  return lines.join('\n');
}
