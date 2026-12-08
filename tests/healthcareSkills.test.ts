import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { 
  HEALTHCARE_SKILLS_CATALOG, 
  ECOSYSTEM_CONNECTORS,
  executeHealthcareSkill 
} from '../server/healthcareSkills';

describe('Gemini for Healthcare Agent & Skills Architecture', () => {
  it('should provide the 5 core healthcare skills for providers and payers', () => {
    assert.equal(HEALTHCARE_SKILLS_CATALOG.length, 5);

    const ids = HEALTHCARE_SKILLS_CATALOG.map(s => s.id);
    assert.ok(ids.includes('longitudinal_timeline'));
    assert.ok(ids.includes('pre_appointment_prep'));
    assert.ok(ids.includes('prior_auth_appeals'));
    assert.ok(ids.includes('policy_coverage_review'));
    assert.ok(ids.includes('benefit_and_out_of_pocket'));

    for (const skill of HEALTHCARE_SKILLS_CATALOG) {
      assert.ok(skill.title.length > 5);
      assert.ok(skill.detailedSteps.length >= 4);
      assert.ok(skill.requiredConnectors.length >= 2);
    }
  });

  it('should provide connectors across all 6 Gemini for Healthcare categories', () => {
    const categories = new Set(ECOSYSTEM_CONNECTORS.map(c => c.category));
    assert.ok(categories.has('ehr'));
    assert.ok(categories.has('claims_eligibility'));
    assert.ok(categories.has('terminology'));
    assert.ok(categories.has('coverage_reference'));
    assert.ok(categories.has('guidelines_evidence'));
    assert.ok(categories.has('workflows_productivity'));

    // Check specific critical Kenyan connectors
    const connectorIds = ECOSYSTEM_CONNECTORS.map(c => c.id);
    assert.ok(connectorIds.includes('kenyaemr_fhir'));
    assert.ok(connectorIds.includes('sha_clearinghouse'));
    assert.ok(connectorIds.includes('icd10_terminology'));
    assert.ok(connectorIds.includes('kenya_gazette_tariffs'));
  });

  it('should execute Longitudinal Timeline Synthesis with traceable citations and discrepancy flags', async () => {
    const result = await executeHealthcareSkill({
      skillId: 'longitudinal_timeline',
      patientRef: 'ANON-PAT-9811',
      modelChoice: 'gemini-3.8-flash',
      isGuest: true
    });

    assert.equal(result.skillId, 'longitudinal_timeline');
    assert.equal(result.patientRef, 'ANON-PAT-9811');
    assert.ok(result.multiStepPlanTrace.length >= 4);
    assert.ok(result.citations.length >= 2);
    
    // Citations must be verifiable with timestamps
    for (const cit of result.citations) {
      assert.ok(cit.sourceSystem.length > 0);
      assert.ok(cit.documentRef.length > 0);
      assert.ok(cit.timestamp.includes('2026'));
      assert.equal(cit.verified, true);
    }

    // Must be gated by human sign-off
    assert.equal(result.humanSignOff.status, 'pending_review');
    assert.ok(result.kdpaPseudonymToken.startsWith('KDPA-HMAC-SHA256'));
  });

  it('should execute Prior Auth & Appeals skill with grounded clinical appeal letter', async () => {
    const result = await executeHealthcareSkill({
      skillId: 'prior_auth_appeals',
      patientRef: 'ANON-PAT-7719',
      modelChoice: 'gemini-3.8-flash',
      isGuest: true
    });

    assert.equal(result.skillId, 'prior_auth_appeals');
    assert.ok(result.priorAuthPacket);
    assert.ok(result.priorAuthPacket?.draftAppealLetter?.includes('SHA Claims Adjudication Committee'));
    assert.ok(result.priorAuthPacket?.draftAppealLetter?.includes('Gazette Vol. CXXVI No. 112'));
  });

  it('should execute Benefit & Out-of-Pocket determination with exact KES copay calculation', async () => {
    const result = await executeHealthcareSkill({
      skillId: 'benefit_and_out_of_pocket',
      patientRef: 'ANON-PAT-4310',
      modelChoice: 'gemini-2.5-flash',
      isGuest: true
    });

    assert.equal(result.skillId, 'benefit_and_out_of_pocket');
    assert.ok(result.coverageSummary);
    assert.equal(result.coverageSummary?.coveredAmountKes, 12500);
    assert.equal(result.coverageSummary?.patientCopayKes, 1500);
    assert.equal(result.coverageSummary?.deductibleMet, true);
  });
});
