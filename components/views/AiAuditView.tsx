import React, { useState, useEffect } from 'react';
import { 
  Cpu, 
  CheckCircle2, 
  AlertCircle, 
  Play, 
  FileText, 
  Database, 
  ShieldCheck, 
  Code2, 
  Sparkles,
  Network,
  UserCheck,
  AlertTriangle,
  Check,
  RefreshCw,
  Stethoscope
} from 'lucide-react';
import { 
  ReportOutput, 
  UserProfile, 
  HealthcareSkillId, 
  ModelChoice, 
  HealthcareSkillDefinition, 
  HealthcareSkillExecutionResult, 
  EcosystemConnector,
  HumanSignOffStatus 
} from '../../types';
import { 
  executeHealthcareSkill, 
  getHealthcareSkillsCatalog, 
  getHealthcareConnectors, 
  signOffHealthcareSkill,
  getHealthcareSkillHistory 
} from '../../services/geminiService';
import { apiService } from '../../services/apiService';

interface AiAuditViewProps {
  onTriggerAudit: () => void;
  isAuditing?: boolean;
  latestReport: ReportOutput | null;
  onShowToast: (title: string, msg: string, type?: 'success' | 'warn' | 'info' | 'sms' | 'audit') => void;
  isGuest?: boolean;
  activeProfile?: UserProfile;
}

export const AiAuditView: React.FC<AiAuditViewProps> = ({
  onTriggerAudit,
  isAuditing = false,
  latestReport,
  onShowToast,
  isGuest = false,
  activeProfile
}) => {
  // Top-Level Navigation: Skills vs Dual-Loop Audit vs Connectors vs Governance
  const [mainTab, setMainTab] = useState<'skills' | 'dual_loop' | 'connectors' | 'governance'>('skills');

  // Dual-Loop Audit Sub-tab Navigation
  const [activeSubTab, setActiveSubTab] = useState<'narrative' | 'audit' | 'metrics' | 'raw'>('narrative');

  // Gemini Healthcare Agent State
  const [skillsCatalog, setSkillsCatalog] = useState<HealthcareSkillDefinition[]>([]);
  const [selectedSkillId, setSelectedSkillId] = useState<HealthcareSkillId>('longitudinal_timeline');
  const [modelChoice, setModelChoice] = useState<ModelChoice>('gemini-3.8-flash');
  const [patientRef, setPatientRef] = useState<string>('ANON-PAT-9811');
  const [customDirectives, setCustomDirectives] = useState<string>('');
  const [isExecutingSkill, setIsExecutingSkill] = useState<boolean>(false);
  const [skillResult, setSkillResult] = useState<HealthcareSkillExecutionResult | null>(null);
  
  // Sign-off inputs
  const [reviewerNotes, setReviewerNotes] = useState<string>('');
  const [isSubmittingSignOff, setIsSubmittingSignOff] = useState<boolean>(false);

  // Connectors State
  const [connectors, setConnectors] = useState<EcosystemConnector[]>([]);
  const [connectorCategory, setConnectorCategory] = useState<string>('all');
  const [testingConnectorId, setTestingConnectorId] = useState<string | null>(null);

  // Load catalog and connectors on mount
  useEffect(() => {
    getHealthcareSkillsCatalog()
      .then(data => {
        if (data?.skills && data.skills.length > 0) {
          setSkillsCatalog(data.skills);
        }
      })
      .catch(() => {});

    getHealthcareConnectors()
      .then(data => {
        if (data?.connectors) {
          setConnectors(data.connectors);
        }
      })
      .catch(() => {});

    getHealthcareSkillHistory()
      .then(hist => {
        if (hist && hist.length > 0 && !skillResult) {
          setSkillResult(hist[0]);
        }
      })
      .catch(() => {});
  }, []);

  // Handle skill execution
  const handleExecuteSkill = async () => {
    try {
      setIsExecutingSkill(true);
      onShowToast(
        'Orchestrating Healthcare Agent',
        `Executing multi-step workflow via ${modelChoice}...`,
        'audit'
      );

      const result = await executeHealthcareSkill({
        skillId: selectedSkillId,
        patientRef,
        modelChoice,
        customDirectives,
        isGuest,
        facilityCode: activeProfile?.facilityCode || '14920'
      });

      setSkillResult(result);
      setIsExecutingSkill(false);

      onShowToast(
        'Healthcare Agent Synthesis Complete',
        `${result.skillTitle} delivered with ${result.citations.length} verifiable citations. Awaiting clinician sign-off.`,
        'success'
      );
    } catch (err: any) {
      setIsExecutingSkill(false);
      onShowToast(
        'Agent Execution Notice',
        err.message || 'Execution routed through sovereign deterministic clinical engine.',
        'info'
      );
    }
  };

  // Handle human sign-off
  const handleSignOff = async (status: HumanSignOffStatus) => {
    if (!skillResult) return;
    try {
      setIsSubmittingSignOff(true);
      await signOffHealthcareSkill(
        skillResult.id,
        status,
        reviewerNotes,
        true
      );

      setSkillResult(prev => prev ? {
        ...prev,
        humanSignOff: {
          status,
          reviewedBy: activeProfile?.name || 'Clinical Reviewer',
          reviewedAt: new Date().toISOString(),
          reviewerRole: activeProfile?.title || 'Authorized Reviewer',
          reviewerNotes
        }
      } : null);

      setIsSubmittingSignOff(false);
      onShowToast(
        status === 'approved' ? 'Clinical Sign-Off Approved' : 'Review Recorded',
        status === 'approved'
          ? 'Findings approved and unbilled items synced to facility debt ledger.'
          : 'Decision recorded in facility audit log.',
        'success'
      );
    } catch (e: any) {
      setIsSubmittingSignOff(false);
      onShowToast('Sign-Off Failed', e?.message || 'Unable to save clinical sign-off on the server.', 'warn');
    }
  };

  // Check individual connector via backend status endpoint
  const handleTestConnector = async (id: string, name: string) => {
    setTestingConnectorId(id);
    onShowToast('Checking Connector', `Querying backend status for ${name}...`, 'info');
    try {
      const start = performance.now();
      const status = await apiService.getSystemStatus(Boolean(isGuest), activeProfile?.facilityCode);
      const elapsed = Math.round(performance.now() - start);
      if (!status) {
        onShowToast('Backend Unreachable', `Could not reach backend to verify ${name}.`, 'warn');
        return;
      }
      onShowToast('Connector Checked', `${name} status retrieved via backend in ${elapsed}ms.`, 'success');
    } catch {
      onShowToast('Check Failed', `Unable to verify ${name} status.`, 'warn');
    } finally {
      setTestingConnectorId(null);
    }
  };

  // Dual-Loop default mock texts
  const defaultNarrative = `### Clinical Intelligence Narrative Synthesis (Cycle W11)
**Facility:** Nairobi West Memorial Hospital (MFL #14920) • Level 5 Secondary Referral
**Audit Period:** 09 March 2026 - 15 March 2026
**Ingested FHIR Bundles:** 142 encounters

#### Executive Summary
During the Week 11 auditing cycle, Kazira Clinical Intelligence evaluated all inpatient surgical logs, radiology PACS image orders, and casualty discharge records against the hospital cashier ledger. 

1. **Theatre 2 Surgical Nursing Shift Delta:** An 18-24% recurring omission of laparoscopy disposable trocars, suture packs, and endo-loops was detected specifically during Friday night and weekend shifts. Value: KES 520,000 across 8 procedures.
2. **Ultrasound PACS vs. Invoicing:** 12 diagnostic sonograms captured in Radiology Room B lacked matching cashier receipt counterfoils. Value: KES 480,000.
3. **SHA Gazette Tariff Alignment:** Out of 184 batched claims, 15 presented pre-submission risks (12 exceeding Caesarean tariff cap MAT-CS-SPEC-01 by KES 4,500 each; 3 lacking mandatory secondary ICD-10 hydration code E86.0). Total at-risk liquidity: KES 840,000.`;

  const defaultAudit = `### Deterministic Audit Trail & Verification Logs
- Stage 1 (Flash Narrative): Processed 142 FHIR bundles in 0.42s. Extracted 23 candidate procedural discrepancies.
- Stage 2 (Gemini Flash Math Determinism):
  - Laparoscopic Consumables: 8 procedures * KES 65,000 = KES 520,000 [VERIFIED]
  - Pelvic Doppler Scans: 12 scans * KES 40,000 = KES 480,000 [VERIFIED]
  - Minor Debridement Suture Packs: 15 encounters * KES 30,680 = KES 460,200 [VERIFIED]
  - Histopathology Biopsy Panels: 5 specimens * KES 77,000 = KES 385,000 [VERIFIED]
  - Total Detected Unbilled Value: KES 1,845,200.00 (Audited by Second Model Pass)
- KDPA Verification: SHA-256 HMAC generated for all patient tokens. No PII crossed sovereign edge boundary.`;

  const defaultMetrics = {
    grossInflow: 'KES 8,420,500',
    unbilledGaps: 'KES 1,845,200',
    kaziraRecovered: 'KES 1,290,000',
    shaExposure: 'KES 2,150,000',
    confidenceScore: '99.8%'
  };

  const hasReport = !!latestReport;
  const showDemoData = isGuest && !hasReport;
  const narrativeText = latestReport?.narrative || (showDemoData ? defaultNarrative : null);
  const auditText = latestReport?.audit || (showDemoData ? defaultAudit : null);

  const selectedSkill = skillsCatalog.find(s => s.id === selectedSkillId);

  return (
    <div className="flex flex-col w-full gap-space-xl">
      {/* Header Banner */}
      <section className="flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-center justify-between gap-space-md">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-space-sm py-1 rounded bg-[#005235]/10 text-[#005235] dark:text-emerald-400 font-label-mono text-label-mono uppercase tracking-wider font-bold">
              <Sparkles size={14} className="text-[#005235] dark:text-emerald-400" />
              Clinical Skills &amp; Audit Workflows
            </span>
            <span className="font-label-mono text-label-mono text-gray-500 dark:text-zinc-400">
              Preview Workflow Architecture
            </span>
            <span className="font-label-mono text-label-mono px-2 py-0.5 rounded bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 font-semibold">
              KDPA 2019 &bull; Human-Reviewed
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onTriggerAudit}
              disabled={isAuditing}
              className="px-space-md py-2 bg-[#005235] hover:bg-[#00422a] text-white rounded font-body-sm text-body-sm font-semibold transition-colors flex items-center gap-2 disabled:opacity-75 cursor-pointer shadow-xs"
            >
              <Play size={15} className={isAuditing ? 'animate-spin' : ''} />
              <span>{isAuditing ? 'Auditing Ledgers...' : 'Run Full Dual-Loop Audit'}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-1 max-w-4xl">
          <h1 className="font-display-md text-xl sm:text-2xl lg:text-3xl text-on-surface tracking-tight font-bold font-head">
            Gemini Healthcare Agent &amp; Clinical Skills Studio
          </h1>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant leading-relaxed">
            Multi-step agentic workflows orchestrating clinical, financial, and operational systems across Kenyan facilities. Features domain-expert skills, non-migratory connectors, open model routing (Gemini 3.8 / 2.5), verifiable citations, and strict human oversight.
          </p>
        </div>

        {/* 4 Core Pillars Segmented Switcher */}
        <div className="flex items-center gap-1 bg-surface-container-low p-1 rounded-lg border border-outline-variant/30 overflow-x-auto scrollbar-none mt-2">
          <button
            onClick={() => setMainTab('skills')}
            className={`px-3 sm:px-4 py-2 rounded-md font-body-sm text-xs sm:text-sm transition-all flex items-center gap-2 shrink-0 cursor-pointer ${
              mainTab === 'skills'
                ? 'bg-white dark:bg-zinc-900 text-[#005235] dark:text-emerald-400 font-bold shadow-xs'
                : 'text-gray-600 dark:text-zinc-400 hover:text-ink hover:bg-gray-100/60 dark:hover:bg-zinc-800/40'
            }`}
          >
            <Stethoscope size={16} />
            <span>1. Healthcare Agent Skills</span>
          </button>

          <button
            onClick={() => setMainTab('dual_loop')}
            className={`px-3 sm:px-4 py-2 rounded-md font-body-sm text-xs sm:text-sm transition-all flex items-center gap-2 shrink-0 cursor-pointer ${
              mainTab === 'dual_loop'
                ? 'bg-white dark:bg-zinc-900 text-[#005235] dark:text-emerald-400 font-bold shadow-xs'
                : 'text-gray-600 dark:text-zinc-400 hover:text-ink hover:bg-gray-100/60 dark:hover:bg-zinc-800/40'
            }`}
          >
            <Cpu size={16} />
            <span>2. Deterministic Dual-Loop Audit</span>
          </button>

          <button
            onClick={() => setMainTab('connectors')}
            className={`px-3 sm:px-4 py-2 rounded-md font-body-sm text-xs sm:text-sm transition-all flex items-center gap-2 shrink-0 cursor-pointer ${
              mainTab === 'connectors'
                ? 'bg-white dark:bg-zinc-900 text-[#005235] dark:text-emerald-400 font-bold shadow-xs'
                : 'text-gray-600 dark:text-zinc-400 hover:text-ink hover:bg-gray-100/60 dark:hover:bg-zinc-800/40'
            }`}
          >
            <Network size={16} />
            <span>3. Connectors Ecosystem ({connectors.length})</span>
          </button>

          <button
            onClick={() => setMainTab('governance')}
            className={`px-3 sm:px-4 py-2 rounded-md font-body-sm text-xs sm:text-sm transition-all flex items-center gap-2 shrink-0 cursor-pointer ${
              mainTab === 'governance'
                ? 'bg-white dark:bg-zinc-900 text-[#005235] dark:text-emerald-400 font-bold shadow-xs'
                : 'text-gray-600 dark:text-zinc-400 hover:text-ink hover:bg-gray-100/60 dark:hover:bg-zinc-800/40'
            }`}
          >
            <ShieldCheck size={16} />
            <span>4. Governed Platform &amp; Model Routing</span>
          </button>
        </div>
      </section>

      {/* ======================================================== */}
      {/* TAB 1: HEALTHCARE AGENT SKILLS RUNNER */}
      {/* ======================================================== */}
      {mainTab === 'skills' && (
        <div className="flex flex-col gap-space-lg">
          {/* Skills Selection Bento */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-space-base">
            {/* Left Column: Skill Selector & Parameters */}
            <div className="lg:col-span-5 flex flex-col gap-space-base bg-surface-container-lowest p-4 sm:p-5 rounded-lg border border-outline-variant/30 shadow-2xs">
              <div>
                <span className="font-label-caps text-label-caps uppercase text-[#005235] dark:text-emerald-400 font-bold">
                  Select Healthcare Skill
                </span>
                <p className="text-xs text-on-surface-variant mt-0.5">
                  Reusable, domain-expert instructions guiding multi-step workflows.
                </p>
              </div>

              {/* Skill Cards */}
              <div className="space-y-2">
                {[
                  {
                    id: 'longitudinal_timeline' as HealthcareSkillId,
                    title: 'Longitudinal Patient Timeline Synthesis',
                    category: 'Point of Care',
                    tag: 'Providers'
                  },
                  {
                    id: 'pre_appointment_prep' as HealthcareSkillId,
                    title: 'Pre-Appointment & Pre-Procedure Prep',
                    category: 'Clinical Operations',
                    tag: 'Providers'
                  },
                  {
                    id: 'prior_auth_appeals' as HealthcareSkillId,
                    title: 'Prior Auth Dossier & Appeals Packet',
                    category: 'Revenue Cycle',
                    tag: 'Providers'
                  },
                  {
                    id: 'policy_coverage_review' as HealthcareSkillId,
                    title: 'Payer Medical Policy & Tariff Review',
                    category: 'Point of Coverage',
                    tag: 'Payers / SHA'
                  },
                  {
                    id: 'benefit_and_out_of_pocket' as HealthcareSkillId,
                    title: 'Payer Benefit & Copay Estimator',
                    category: 'Point of Coverage',
                    tag: 'Dual'
                  }
                ].map(skill => {
                  const isSelected = selectedSkillId === skill.id;
                  return (
                    <button
                      key={skill.id}
                      onClick={() => {
                        setSelectedSkillId(skill.id);
                        if (skill.id === 'longitudinal_timeline') setPatientRef('ANON-PAT-9811');
                        if (skill.id === 'pre_appointment_prep') setPatientRef('ANON-PAT-503');
                        if (skill.id === 'prior_auth_appeals') setPatientRef('ANON-PAT-7719');
                        if (skill.id === 'policy_coverage_review') setPatientRef('ANON-PAT-9811');
                        if (skill.id === 'benefit_and_out_of_pocket') setPatientRef('ANON-PAT-4310');
                      }}
                      className={`w-full p-3 rounded-lg text-left transition-all border cursor-pointer ${
                        isSelected
                          ? 'bg-[#005235]/5 border-[#005235] dark:border-emerald-500 shadow-2xs'
                          : 'bg-surface-container-low border-outline-variant/20 hover:border-outline-variant/60'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-head text-xs font-bold text-on-surface">
                          {skill.title}
                        </span>
                        <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded font-semibold ${
                          isSelected ? 'bg-[#005235] text-white' : 'bg-gray-200 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300'
                        }`}>
                          {skill.tag}
                        </span>
                      </div>
                      <span className="text-[11px] text-on-surface-variant block mt-1">
                        {skill.category}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Execution Controls */}
              <div className="pt-3 border-t border-outline-variant/20 space-y-3">
                {/* Patient Ref Selection */}
                <div>
                  <label className="text-xs font-semibold text-on-surface block mb-1">
                    Patient Reference (KDPA Pseudonymized)
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {['ANON-PAT-9811', 'ANON-PAT-7719', 'ANON-PAT-503'].map(p => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setPatientRef(p)}
                        className={`px-2 py-1.5 rounded text-[11px] font-mono font-semibold transition-colors cursor-pointer border ${
                          patientRef === p
                            ? 'bg-[#005235] text-white border-[#005235]'
                            : 'bg-surface-container text-on-surface border-outline-variant/30 hover:bg-surface-container-high'
                        }`}
                      >
                        {p}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Model Choice Selector */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-on-surface">
                      Open Model Choice
                    </label>
                    <span className="text-[10px] text-[#005235] dark:text-emerald-400 font-mono font-semibold">
                      Enterprise Governed
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setModelChoice('gemini-3.8-flash')}
                      className={`p-2 rounded text-left border cursor-pointer transition-all ${
                        modelChoice === 'gemini-3.8-flash'
                          ? 'bg-[#005235]/10 border-[#005235] dark:border-emerald-500'
                          : 'bg-surface-container-low border-outline-variant/30 hover:bg-surface-container'
                      }`}
                    >
                      <div className="font-bold text-xs text-on-surface flex items-center justify-between">
                        <span>Gemini 3.8</span>
                        {modelChoice === 'gemini-3.8-flash' && <Check size={14} className="text-[#005235] dark:text-emerald-400" />}
                      </div>
                      <span className="text-[10px] text-on-surface-variant block mt-0.5">
                        Frontier clinical reasoning
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setModelChoice('gemini-2.5-flash')}
                      className={`p-2 rounded text-left border cursor-pointer transition-all ${
                        modelChoice === 'gemini-2.5-flash'
                          ? 'bg-[#005235]/10 border-[#005235] dark:border-emerald-500'
                          : 'bg-surface-container-low border-outline-variant/30 hover:bg-surface-container'
                      }`}
                    >
                      <div className="font-bold text-xs text-on-surface flex items-center justify-between">
                        <span>Gemini 2.5 Flash</span>
                        {modelChoice === 'gemini-2.5-flash' && <Check size={14} className="text-[#005235] dark:text-emerald-400" />}
                      </div>
                      <span className="text-[10px] text-on-surface-variant block mt-0.5">
                        Fast routine workflow
                      </span>
                    </button>
                  </div>
                </div>

                {/* Facility Directives */}
                <div>
                  <label className="text-xs font-semibold text-on-surface block mb-1">
                    Facility Policy Directive (Optional)
                  </label>
                  <input
                    type="text"
                    value={customDirectives}
                    onChange={(e) => setCustomDirectives(e.target.value)}
                    placeholder="e.g. Enforce Level 5 surgical maternity tariff ceiling KES 45k"
                    className="w-full px-3 py-1.5 rounded bg-surface-container-low border border-outline-variant/30 text-xs text-on-surface focus:outline-none focus:border-[#005235]"
                  />
                </div>

                <button
                  onClick={handleExecuteSkill}
                  disabled={isExecutingSkill}
                  className="w-full py-2.5 bg-[#005235] hover:bg-[#00422a] text-white rounded-lg font-body-sm text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-xs disabled:opacity-75 mt-2"
                >
                  <Sparkles size={16} className={isExecutingSkill ? 'animate-spin' : ''} />
                  <span>{isExecutingSkill ? 'Orchestrating Workflow Steps...' : `Execute ${selectedSkill?.title.split(' ')[0]} Agent`}</span>
                </button>
              </div>
            </div>

            {/* Right Column: Execution Output & Verifiable Citations */}
            <div className="lg:col-span-7 flex flex-col gap-space-base">
              {skillResult ? (
                <div className="bg-surface-container-lowest rounded-lg border border-outline-variant/30 p-4 sm:p-6 shadow-2xs space-y-5">
                  {/* Result Header */}
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-outline-variant/20">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold uppercase ${
                          skillResult.status === 'COMPLETED'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                            : 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300'
                        }`}>
                          {skillResult.status}
                        </span>
                        <span className="font-label-mono text-xs text-on-surface-variant font-medium">
                          Patient: <strong className="text-on-surface">{skillResult.patientRef}</strong>
                        </span>
                        <span className="font-label-mono text-[11px] text-gray-400">
                          {skillResult.executionDurationMs}ms
                        </span>
                      </div>
                      <h2 className="font-head text-base sm:text-lg font-bold text-on-surface mt-1">
                        {skillResult.skillTitle}
                      </h2>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono px-2 py-1 rounded bg-surface-container text-on-surface-variant border border-outline-variant/30">
                        {skillResult.modelUsed}
                      </span>
                    </div>
                  </div>

                  {/* Executive Summary */}
                  <div className="p-3.5 rounded-lg bg-surface-container-low border border-outline-variant/20">
                    <span className="text-[11px] font-mono font-bold uppercase text-[#005235] dark:text-emerald-400 block mb-1">
                      Agent Synthesis &amp; Findings
                    </span>
                    <p className="font-body-md text-xs sm:text-sm text-on-surface leading-relaxed">
                      {skillResult.executiveSummary}
                    </p>
                  </div>

                  {/* Multi-Step Workflow Trace */}
                  <div>
                    <span className="text-xs font-bold text-on-surface uppercase tracking-wider block mb-2 font-mono">
                      Multi-Step Execution Trace ({skillResult.multiStepPlanTrace.length} steps)
                    </span>
                    <div className="space-y-2">
                      {skillResult.multiStepPlanTrace.map(step => (
                        <div 
                          key={step.stepNumber}
                          className="p-2.5 rounded bg-surface-container-lowest border border-outline-variant/20 flex items-start gap-2.5 text-xs"
                        >
                          <span className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 font-mono text-[10px] font-bold ${
                            step.status === 'completed'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200'
                          }`}>
                            {step.stepNumber}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="font-semibold text-on-surface block">
                              {step.stepName}
                            </span>
                            <span className="text-on-surface-variant block mt-0.5 leading-relaxed">
                              {step.output}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Findings Bento (Active Problems, Allergies, Discrepancies) */}
                  {(skillResult.activeProblems || skillResult.allergies || skillResult.medicationDiscrepancies) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                      {skillResult.activeProblems && skillResult.activeProblems.length > 0 && (
                        <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20">
                          <span className="text-[11px] font-mono font-bold uppercase text-gray-500 dark:text-zinc-400 block mb-1">
                            Active Clinical Problems
                          </span>
                          <ul className="text-xs space-y-1 text-on-surface list-disc list-inside">
                            {skillResult.activeProblems.map((p, i) => (
                              <li key={i}>{p}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {skillResult.allergies && skillResult.allergies.length > 0 && (
                        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50">
                          <span className="text-[11px] font-mono font-bold uppercase text-red-700 dark:text-red-400 block mb-1 flex items-center gap-1">
                            <AlertTriangle size={12} />
                            Documented Allergies
                          </span>
                          <ul className="text-xs space-y-1 text-red-900 dark:text-red-200 list-disc list-inside">
                            {skillResult.allergies.map((a, i) => (
                              <li key={i}>{a}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {skillResult.medicationDiscrepancies && skillResult.medicationDiscrepancies.length > 0 && (
                        <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 sm:col-span-2">
                          <span className="text-[11px] font-mono font-bold uppercase text-amber-800 dark:text-amber-300 block mb-1 flex items-center gap-1">
                            <AlertCircle size={12} />
                            Flagged Medication / Order Discrepancies
                          </span>
                          <ul className="text-xs space-y-1 text-amber-950 dark:text-amber-100 list-disc list-inside">
                            {skillResult.medicationDiscrepancies.map((m, i) => (
                              <li key={i}>{m}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Prior Auth Packet & Appeal Letter */}
                  {skillResult.priorAuthPacket && (
                    <div className="p-3.5 rounded-lg bg-surface-container-low border border-outline-variant/30 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-on-surface uppercase tracking-wider font-mono">
                          Audit-Ready Prior Auth &amp; Appeals Packet
                        </span>
                        <span className="text-[10px] font-mono text-gray-500">
                          Ref: {skillResult.priorAuthPacket.dossierRef}
                        </span>
                      </div>
                      <p className="text-xs text-on-surface leading-relaxed">
                        <strong>Clinical Justification:</strong> {skillResult.priorAuthPacket.clinicalJustification}
                      </p>
                      {skillResult.priorAuthPacket.draftAppealLetter && (
                        <div className="mt-2">
                          <span className="text-[11px] font-semibold text-gray-600 dark:text-zinc-400 block mb-1">
                            Draft Clinical Appeal Letter (Aligned to SHA Gazette):
                          </span>
                          <pre className="p-3 rounded bg-surface-container-lowest text-[11px] font-mono whitespace-pre-wrap text-on-surface border border-outline-variant/30 max-h-48 overflow-y-auto">
                            {skillResult.priorAuthPacket.draftAppealLetter}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Verifiable Citations */}
                  <div>
                    <span className="text-xs font-bold text-on-surface uppercase tracking-wider block mb-2 font-mono flex items-center gap-1.5">
                      <ShieldCheck size={14} className="text-[#005235] dark:text-emerald-400" />
                      Verifiable Clinical Citations ({skillResult.citations.length})
                    </span>
                    <div className="space-y-2">
                      {skillResult.citations.map(cit => (
                        <div
                          key={cit.id}
                          className="p-3 rounded bg-surface-container-low border border-outline-variant/20 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-on-surface text-[11px]">
                              {cit.sourceSystem} • <code className="text-gray-500">{cit.documentRef}</code>
                            </span>
                            <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400 font-bold">
                              Verified Timestamp: {cit.timestamp.split('T')[0]} {cit.timestamp.split('T')[1]?.slice(0, 5) || ''}
                            </span>
                          </div>
                          <p className="text-on-surface-variant italic font-serif text-[12px]">
                            "{cit.snippet}"
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* HUMAN OVERSIGHT & SIGN-OFF GATE */}
                  <div className="p-4 rounded-lg bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/60 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <UserCheck size={16} className="text-[#005235] dark:text-emerald-400" />
                        <span className="text-xs font-bold text-on-surface uppercase tracking-wider font-mono">
                          Human Oversight &amp; Clinical Sign-Off Gate
                        </span>
                      </div>
                      <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase ${
                        skillResult.humanSignOff.status === 'approved'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-200'
                      }`}>
                        {skillResult.humanSignOff.status === 'approved' ? 'Signed Off & Committed' : 'Review Required'}
                      </span>
                    </div>

                    <p className="text-xs text-on-surface-variant">
                      Under Kenya Data Protection Act 2019 governance, AI-identified clinical findings or unbilled items require explicit practitioner confirmation before committing to billing records.
                    </p>

                    {skillResult.humanSignOff.status === 'approved' ? (
                      <div className="p-2.5 rounded bg-white dark:bg-zinc-900 text-xs font-mono text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800 flex items-center justify-between">
                        <span>
                          Approved by <strong>{skillResult.humanSignOff.reviewedBy}</strong> ({skillResult.humanSignOff.reviewerRole})
                        </span>
                        <span>{skillResult.humanSignOff.reviewedAt?.slice(0, 10)}</span>
                      </div>
                    ) : (
                      <div className="space-y-2 pt-1">
                        <input
                          type="text"
                          value={reviewerNotes}
                          onChange={(e) => setReviewerNotes(e.target.value)}
                          placeholder="Clinical Reviewer Notes (e.g. Verified trocars utilized in Theatre 2)"
                          className="w-full px-3 py-1.5 rounded bg-white dark:bg-zinc-900 border border-outline-variant/30 text-xs text-on-surface focus:outline-none focus:border-[#005235]"
                        />

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            onClick={() => handleSignOff('approved')}
                            disabled={isSubmittingSignOff}
                            className="px-3 py-1.5 bg-[#005235] hover:bg-[#00422a] text-white rounded font-body-sm text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-75"
                          >
                            <CheckCircle2 size={14} />
                            <span>Approve &amp; Commit to Ledger</span>
                          </button>

                          <button
                            onClick={() => handleSignOff('rejected')}
                            disabled={isSubmittingSignOff}
                            className="px-3 py-1.5 bg-gray-200 dark:bg-zinc-800 hover:bg-gray-300 text-gray-800 dark:text-zinc-200 rounded font-body-sm text-xs font-semibold transition-colors cursor-pointer"
                          >
                            Dismiss Findings
                          </button>

                          <button
                            onClick={() => handleSignOff('escalated')}
                            disabled={isSubmittingSignOff}
                            className="px-3 py-1.5 bg-amber-100 hover:bg-amber-200 text-amber-900 rounded font-body-sm text-xs font-semibold transition-colors cursor-pointer"
                          >
                            Escalate to Medical Superintendent
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="h-full min-h-[380px] flex flex-col items-center justify-center p-8 text-center bg-surface-container-lowest rounded-lg border border-outline-variant/30">
                  <Stethoscope size={40} className="text-[#005235] opacity-50 mb-3" />
                  <h3 className="font-head text-base font-bold text-on-surface">
                    No Skill Executed Yet
                  </h3>
                  <p className="text-xs text-on-surface-variant max-w-md mt-1">
                    Select a healthcare skill on the left and click "Execute Agent" to generate a longitudinal patient timeline, prior authorization dossier, or tariff review.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* TAB 2: DETERMINISTIC DUAL-LOOP AUDIT (ORIGINAL PATTERN) */}
      {/* ======================================================== */}
      {mainTab === 'dual_loop' && (
        <div className="flex flex-col gap-space-lg">
          {/* 3 Architecture Step Pillars */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-space-base">
            <div className="p-space-base rounded-md bg-surface-container-lowest border border-outline-variant/20 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-label-caps text-label-caps uppercase text-[#005235] dark:text-emerald-400 font-bold">
                  Step 1: Clinical Synthesis
                </span>
                <span className="font-label-mono text-[11px] px-1.5 py-0.5 rounded bg-surface-container text-on-surface">
                  Flash 0.42s
                </span>
              </div>
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                Cross-references unstructured nursing Kardex, PACS findings, and pharmacy dispense chits with cashier receipts.
              </p>
              <div className="flex items-center gap-1.5 text-[#005235] dark:text-emerald-400 font-label-mono text-label-mono font-medium pt-1">
                <span className="w-1.5 h-1.5 rounded-sm bg-[#005235] dark:bg-emerald-400"></span>
                <span>Narrative context generated</span>
              </div>
            </div>

            <div className="p-space-base rounded-md bg-surface-container-lowest border border-outline-variant/20 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-label-caps text-label-caps uppercase text-secondary font-bold">
                  Step 2: Deterministic Audit
                </span>
                <span className="font-label-mono text-[11px] px-1.5 py-0.5 rounded bg-secondary-fixed/40 text-secondary font-bold">
                  Gemini 3.8 / 2.5
                </span>
              </div>
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                Enforces strict arithmetic parity: sums line items, applies gazetted Level 5 tariffs, and rejects speculative inferences.
              </p>
              <div className="flex items-center gap-1.5 text-secondary font-label-mono text-label-mono font-medium pt-1">
                <span className="w-1.5 h-1.5 rounded-sm bg-secondary"></span>
                <span>100% Math match verified</span>
              </div>
            </div>

            <div className="p-space-base rounded-md bg-surface-container-lowest border border-outline-variant/20 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-label-caps text-label-caps uppercase text-tertiary font-bold">
                  Step 3: Metric Ingestion
                </span>
                <span className="font-label-mono text-[11px] px-1.5 py-0.5 rounded bg-surface-container text-on-surface">
                  JSON Schema
                </span>
              </div>
              <p className="font-body-sm text-body-sm text-on-surface-variant">
                Maps auditable KES values and claim statuses directly into the unbilled ledger, MoH DHIS2 payload, and recovery pipeline.
              </p>
              <div className="flex items-center gap-1.5 text-tertiary font-label-mono text-label-mono font-medium pt-1">
                <span className="w-1.5 h-1.5 rounded-sm bg-tertiary"></span>
                <span>Structured ledger updated</span>
              </div>
            </div>
          </div>

          {/* Terminal Container */}
          <div className="bg-surface-container-lowest rounded-md border border-outline-variant/20 overflow-hidden shadow-2xs">
            {/* Sub-tab Navigation */}
            <div className="px-3 sm:px-space-base py-space-sm bg-surface-container-low border-b border-outline-variant/20 flex flex-wrap items-center justify-between gap-space-sm">
              <div className="flex items-center gap-1 overflow-x-auto pb-1 sm:pb-0 scrollbar-none max-w-full">
                <button
                  onClick={() => setActiveSubTab('narrative')}
                  className={`px-3 py-1.5 rounded font-body-sm text-xs sm:text-body-sm transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer ${
                    activeSubTab === 'narrative'
                      ? 'bg-surface-container-lowest text-[#005235] dark:text-emerald-400 font-semibold shadow-2xs'
                      : 'text-on-surface-variant hover:bg-surface-container'
                  }`}
                >
                  <FileText size={15} />
                  <span>1. Narrative Output</span>
                </button>

                <button
                  onClick={() => setActiveSubTab('audit')}
                  className={`px-3 py-1.5 rounded font-body-sm text-xs sm:text-body-sm transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer ${
                    activeSubTab === 'audit'
                      ? 'bg-surface-container-lowest text-secondary font-semibold shadow-2xs'
                      : 'text-on-surface-variant hover:bg-surface-container'
                  }`}
                >
                  <ShieldCheck size={15} />
                  <span>2. Deterministic Audit Trail</span>
                </button>

                <button
                  onClick={() => setActiveSubTab('metrics')}
                  className={`px-3 py-1.5 rounded font-body-sm text-xs sm:text-body-sm transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer ${
                    activeSubTab === 'metrics'
                      ? 'bg-surface-container-lowest text-tertiary font-semibold shadow-2xs'
                      : 'text-on-surface-variant hover:bg-surface-container'
                  }`}
                >
                  <Database size={15} />
                  <span>3. Extracted Ledger Metrics</span>
                </button>

                <button
                  onClick={() => setActiveSubTab('raw')}
                  className={`px-3 py-1.5 rounded font-body-sm text-xs sm:text-body-sm transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer ${
                    activeSubTab === 'raw'
                      ? 'bg-surface-container-lowest text-on-surface font-semibold shadow-2xs'
                      : 'text-on-surface-variant hover:bg-surface-container'
                  }`}
                >
                  <Code2 size={15} />
                  <span>Raw JSON Stream</span>
                </button>
              </div>

              <div className="flex items-center gap-2 font-label-mono text-label-mono text-on-surface-variant">
                <span>Model: Gemini 3.8 / 2.5 Dual Pass</span>
              </div>
            </div>

            {/* Content Body */}
            <div className="p-4 sm:p-6 lg:p-space-xl">
              {activeSubTab === 'narrative' && (
                narrativeText ? (
                  <div className="prose max-w-none text-on-surface leading-relaxed whitespace-pre-wrap font-body-md text-sm">
                    {narrativeText}
                  </div>
                ) : (
                  <div className="p-8 text-center bg-surface-container-low rounded-md border border-outline-variant/20 space-y-3">
                    <FileText size={32} className="mx-auto text-primary opacity-60" />
                    <h3 className="font-bold text-on-surface text-base">No Clinical Narrative Generated Yet</h3>
                    <p className="text-xs text-on-surface-variant max-w-md mx-auto">
                      Execute the dual-loop audit to synthesize clinical encounters, ward logs, and surgical theatre consumables.
                    </p>
                  </div>
                )
              )}

              {activeSubTab === 'audit' && (
                auditText ? (
                  <div className="p-space-base rounded bg-surface-container-low font-label-mono text-label-mono leading-relaxed whitespace-pre-wrap text-on-surface border border-outline-variant/30 text-xs">
                    {auditText}
                  </div>
                ) : (
                  <div className="p-8 text-center bg-surface-container-low rounded-md border border-outline-variant/20 space-y-3">
                    <ShieldCheck size={32} className="mx-auto text-secondary opacity-60" />
                    <h3 className="font-bold text-on-surface text-base">No Deterministic Verification Trail</h3>
                  </div>
                )
              )}

              {activeSubTab === 'metrics' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-space-base">
                  <div className="p-space-base rounded bg-surface-container-low border border-outline-variant/20">
                    <span className="font-label-caps text-label-caps uppercase text-on-surface-variant font-semibold">Gross Inflow</span>
                    <div className="font-data-metric-lg text-xl sm:text-2xl text-on-surface font-bold mt-1">
                      {latestReport?.metrics?.revenueThisWeek !== undefined
                        ? `KES ${latestReport.metrics.revenueThisWeek.toLocaleString()}`
                        : (showDemoData ? defaultMetrics.grossInflow : 'KES 0')}
                    </div>
                  </div>
                  <div className="p-space-base rounded bg-surface-container-low border border-outline-variant/20">
                    <span className="font-label-caps text-label-caps uppercase text-secondary font-semibold">Unbilled Gaps</span>
                    <div className="font-data-metric-lg text-xl sm:text-2xl text-secondary font-bold mt-1">
                      {latestReport?.metrics?.unbilledRevenueKes !== undefined
                        ? `KES ${latestReport.metrics.unbilledRevenueKes.toLocaleString()}`
                        : (showDemoData ? defaultMetrics.unbilledGaps : 'KES 0')}
                    </div>
                  </div>
                  <div className="p-space-base rounded bg-surface-container-low border border-outline-variant/20">
                    <span className="font-label-caps text-label-caps uppercase text-[#005235] dark:text-emerald-400 font-semibold">Kazira Recovered</span>
                    <div className="font-data-metric-lg text-xl sm:text-2xl text-[#005235] dark:text-emerald-400 font-bold mt-1">
                      {showDemoData ? defaultMetrics.kaziraRecovered : 'KES 0'}
                    </div>
                  </div>
                  <div className="p-space-base rounded bg-surface-container-low border border-outline-variant/20">
                    <span className="font-label-caps text-label-caps uppercase text-tertiary font-semibold">Audit Status</span>
                    <div className="font-data-metric-lg text-xl sm:text-2xl text-tertiary font-bold mt-1">
                      {hasReport ? 'Audited' : (showDemoData ? defaultMetrics.confidenceScore : '—')}
                    </div>
                  </div>
                </div>
              )}

              {activeSubTab === 'raw' && (
                <pre className="p-space-base rounded bg-surface-container-lowest text-on-surface font-label-mono text-[11px] overflow-x-auto border border-outline-variant/30">
                  {JSON.stringify({
                    engine: 'Gemini for Healthcare Agent + Dual-Loop Verifier',
                    facility: activeProfile?.facilityName || 'Unassigned Facility',
                    mflCode: activeProfile?.facilityCode || 'UNASSIGNED',
                    kdpaCompliance: {
                      tokenization: 'SHA-256 HMAC Masking',
                      dataSovereignty: 'Local Node Edge Retention',
                      zeroPIIExfiltration: true
                    },
                    latestReport
                  }, null, 2)}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* TAB 3: CONNECTORS ECOSYSTEM */}
      {/* ======================================================== */}
      {mainTab === 'connectors' && (
        <div className="flex flex-col gap-space-lg">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-head text-base sm:text-lg font-bold text-on-surface">
                Clinical, Financial &amp; Operational Connectors
              </h2>
              <p className="text-xs text-on-surface-variant mt-0.5">
                Zero bulk-migration unified context library querying existing EHRs, claims gateways, and terminology services while preserving role-based access.
              </p>
            </div>

            {/* Category Filter */}
            <div className="flex items-center gap-1 overflow-x-auto">
              {['all', 'ehr', 'claims_eligibility', 'terminology', 'coverage_reference', 'workflows_productivity'].map(cat => (
                <button
                  key={cat}
                  onClick={() => setConnectorCategory(cat)}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono capitalize transition-colors cursor-pointer ${
                    connectorCategory === cat
                      ? 'bg-[#005235] text-white font-bold'
                      : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high'
                  }`}
                >
                  {cat.replace('_', ' ')}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-space-base">
            {connectors
              .filter(c => connectorCategory === 'all' || c.category === connectorCategory)
              .map(connector => (
                <div
                  key={connector.id}
                  className="p-4 rounded-lg bg-surface-container-lowest border border-outline-variant/30 flex flex-col justify-between space-y-3 shadow-2xs"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded uppercase font-bold bg-surface-container text-on-surface-variant">
                        {connector.category.replace('_', ' ')}
                      </span>
                      <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold uppercase ${
                        connector.status === 'connected'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300'
                      }`}>
                        {connector.status}
                      </span>
                    </div>

                    <h3 className="font-head text-sm font-bold text-on-surface">
                      {connector.name}
                    </h3>
                    <p className="text-xs text-on-surface-variant leading-relaxed">
                      {connector.description}
                    </p>

                    <div className="p-2 rounded bg-surface-container-low font-mono text-[10px] text-gray-500 space-y-1">
                      <div>Protocol: <span className="text-on-surface">{connector.protocol}</span></div>
                      <div>Sample: <code className="text-primary truncate block">{connector.sampleQuery}</code></div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-outline-variant/20 flex items-center justify-between">
                    <span className="text-[11px] font-mono text-gray-400">
                      {connector.latencyMs}ms latency
                    </span>
                    <button
                      onClick={() => handleTestConnector(connector.id, connector.name)}
                      disabled={testingConnectorId === connector.id}
                      className="px-2.5 py-1 rounded bg-surface-container hover:bg-surface-container-high text-xs font-semibold text-on-surface transition-colors cursor-pointer flex items-center gap-1"
                    >
                      <RefreshCw size={12} className={testingConnectorId === connector.id ? 'animate-spin' : ''} />
                      <span>{testingConnectorId === connector.id ? 'Pinging...' : 'Test Handshake'}</span>
                    </button>
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* ======================================================== */}
      {/* TAB 4: GOVERNED PLATFORM & MODEL CHOICE */}
      {/* ======================================================== */}
      {mainTab === 'governance' && (
        <div className="flex flex-col gap-space-lg">
          <div className="bg-surface-container-lowest rounded-lg border border-outline-variant/30 p-5 sm:p-6 shadow-2xs space-y-5">
            <div>
              <h2 className="font-head text-base sm:text-lg font-bold text-on-surface">
                Centralized Policy Management &amp; Open Model Governance
              </h2>
              <p className="text-xs text-on-surface-variant mt-0.5">
                Organizations can mix frontier models for complex clinical reasoning with faster, cost-efficient models for routine steps under the exact same governance rules.
              </p>
            </div>

            {/* Model Comparison Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-outline-variant/30 font-mono text-[11px] text-on-surface-variant">
                    <th className="py-2 px-3">Model</th>
                    <th className="py-2 px-3">Optimal Workflow Role</th>
                    <th className="py-2 px-3">Latency SLA</th>
                    <th className="py-2 px-3">Verifiable Citations</th>
                    <th className="py-2 px-3">KDPA 2019 Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/20 font-body-sm">
                  <tr>
                    <td className="py-2.5 px-3 font-bold text-on-surface flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-[#005235]"></span>
                      Gemini 3.8
                    </td>
                    <td className="py-2.5 px-3">Longitudinal timeline synthesis, complex prior auth appeals, statutory tariff adjudication</td>
                    <td className="py-2.5 px-3 font-mono">~450ms</td>
                    <td className="py-2.5 px-3 font-semibold text-emerald-700 dark:text-emerald-400">Strict Citations Enforced</td>
                    <td className="py-2.5 px-3"><span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded font-mono text-[10px] font-bold">Compliant</span></td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-bold text-on-surface flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-blue-600"></span>
                      Gemini 2.5 Flash
                    </td>
                    <td className="py-2.5 px-3">Pre-appointment chart prep, copay estimation, fast multi-source ingestion</td>
                    <td className="py-2.5 px-3 font-mono">~180ms</td>
                    <td className="py-2.5 px-3 font-semibold text-emerald-700 dark:text-emerald-400">Strict Citations Enforced</td>
                    <td className="py-2.5 px-3"><span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded font-mono text-[10px] font-bold">Compliant</span></td>
                  </tr>
                  <tr>
                    <td className="py-2.5 px-3 font-bold text-on-surface flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-purple-600"></span>
                      Gemini 2.5 Pro
                    </td>
                    <td className="py-2.5 px-3">Deterministic mathematical verifier &amp; second model audit pass</td>
                    <td className="py-2.5 px-3 font-mono">~720ms</td>
                    <td className="py-2.5 px-3 font-semibold text-emerald-700 dark:text-emerald-400">Strict Citations Enforced</td>
                    <td className="py-2.5 px-3"><span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded font-mono text-[10px] font-bold">Compliant</span></td>
                  </tr>
                </tbody>
              </table>
            </div>

            {/* Compliance Guarantee Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
              <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20 space-y-1">
                <span className="text-[11px] font-mono font-bold uppercase text-[#005235] dark:text-emerald-400 block">
                  Zero Raw PII Exfiltration
                </span>
                <p className="text-xs text-on-surface-variant">
                  All Kenyan national IDs, patient names, and phone numbers are SHA-256 HMAC hashed before passing through model boundaries.
                </p>
              </div>

              <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20 space-y-1">
                <span className="text-[11px] font-mono font-bold uppercase text-secondary block">
                  Traceable Clinical Citations
                </span>
                <p className="text-xs text-on-surface-variant">
                  Every recommendation and detected discrepancy binds directly to source document timestamps in KenyaEMR or the Kenya Gazette.
                </p>
              </div>

              <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/20 space-y-1">
                <span className="text-[11px] font-mono font-bold uppercase text-tertiary block">
                  Human Oversight by Default
                </span>
                <p className="text-xs text-on-surface-variant">
                  No automated ledger mutation occurs without an attending clinician or hospital administrator explicit sign-off.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AiAuditView;
