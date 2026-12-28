import { 
  MetricSummary,
  HealthcareSkillExecutionRequest, 
  HealthcareSkillExecutionResult, 
  HealthcareSkillDefinition, 
  EcosystemConnector,
  HumanSignOffStatus 
} from '../types';
import { getAuthHeaders as getClientHeaders } from './apiService';

export const generateNarrativeReport = async (data: string): Promise<string> => {
  const response = await fetch('/api/ai/narrative', {
    method: 'POST',
    headers: getClientHeaders(),
    body: JSON.stringify({ data, text: data })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Server error (${response.status}) while generating executive narrative.`);
  }

  const result = await response.json();
  return result.narrative || 'Failed to generate narrative.';
};

export const auditReport = async (data: string, narrative: string): Promise<string> => {
  const response = await fetch('/api/ai/audit', {
    method: 'POST',
    headers: getClientHeaders(),
    body: JSON.stringify({ data, text: data, narrative })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Server error (${response.status}) while auditing report.`);
  }

  const result = await response.json();
  return result.audit || result.auditedReport || 'Failed to audit report.';
};

export const extractMetrics = async (data: string): Promise<MetricSummary> => {
  const response = await fetch('/api/ai/extract-metrics', {
    method: 'POST',
    headers: getClientHeaders(),
    body: JSON.stringify({ data, text: data })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Server error (${response.status}) while extracting structured metrics.`);
  }

  const result = await response.json();
  return result.metrics || {
    revenueThisWeek: 0,
    revenueLastWeek: 0,
    utilization: 0,
    cancellations: 0,
    unbilledRevenueKes: 0,
    shaReimbursementPendingKes: 0,
    shaClaimVolume: 0,
    procedureMix: [],
    practitionerPerformance: []
  };
};

// ==========================================
// GEMINI FOR HEALTHCARE AGENT & SKILLS METHODS
// ==========================================

export const executeHealthcareSkill = async (
  request: HealthcareSkillExecutionRequest
): Promise<HealthcareSkillExecutionResult> => {
  const response = await fetch('/api/ai/healthcare-skills/execute', {
    method: 'POST',
    headers: getClientHeaders(),
    body: JSON.stringify(request)
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Server error (${response.status}) executing healthcare agent skill.`);
  }

  const result = await response.json();
  return result.result;
};

export const getHealthcareSkillsCatalog = async (): Promise<{
  skills: HealthcareSkillDefinition[];
  availableModels: string[];
  governanceFramework: string;
}> => {
  const response = await fetch('/api/ai/healthcare-skills/catalog', {
    headers: getClientHeaders()
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch healthcare skills catalog (${response.status}).`);
  }

  return response.json();
};

export const getHealthcareConnectors = async (): Promise<{
  connectors: EcosystemConnector[];
  totalConnected: number;
}> => {
  const response = await fetch('/api/ai/healthcare-skills/connectors', {
    headers: getClientHeaders()
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch healthcare connectors (${response.status}).`);
  }

  return response.json();
};

export const signOffHealthcareSkill = async (
  id: string,
  status: HumanSignOffStatus,
  reviewerNotes?: string,
  commitToLedger: boolean = true
): Promise<any> => {
  const response = await fetch('/api/ai/healthcare-skills/sign-off', {
    method: 'POST',
    headers: getClientHeaders(),
    body: JSON.stringify({
      id,
      status,
      reviewerNotes,
      commitToLedger
    })
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData.error || `Failed to record clinical sign-off (${response.status}).`);
  }

  return response.json();
};

export const getHealthcareSkillHistory = async (): Promise<HealthcareSkillExecutionResult[]> => {
  const response = await fetch('/api/ai/healthcare-skills/history', {
    headers: getClientHeaders()
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) {
      throw new Error(errorData.error || 'Unauthorized to load skill history.');
    }
    return [];
  }

  const data = await response.json();
  return data.history || [];
};

