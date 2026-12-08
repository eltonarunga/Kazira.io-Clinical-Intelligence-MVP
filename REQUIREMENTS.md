# Kazira Clinical Intelligence - Product Requirements Document (PRD)

## 1. Executive Overview & Mission
Kazira Clinical Intelligence is an audited, mission-critical financial analytics, unbilled procedural debt recovery, and Social Health Authority (SHA) regulatory compliance system engineered for Kenyan healthcare facilities. It replaces error-prone manual spreadsheets and billing delays with deterministic clinical reconciliation, strict KDPA 2019 pseudonymisation, and dual-model AI narrative synthesis.

## 2. Core Pillars & Architecture
1. **Public vs. Private Facility Split:**
   - **Private Clinics & Hospitals:** Focused on monthly recurring revenue (MRR), unbilled gap recovery across surgical/theatre/radiology/lab departments, patient SMS payment follow-ups, and baseline ROI comparison.
   - **Public & Faith-Based Facilities:** Focused on Social Health Authority (SHA) claim pre-flight adjudication, tariff cap validation, mandatory ICD-10 coding, and national reporting via MoH DHIS2 and OpenMRS / KenyaEMR FHIR R4 gateways.
2. **Deterministic Financial Reconciliation (No Generative Guesswork):**
   - Core financial metrics (unbilled procedures, tariff variances, leakage rates) are computed strictly by algorithmic code (`utils/deterministicBilling.ts`), comparing clinical procedure logs against billed invoices.
   - Large Language Models are strictly prohibited from calculating financial totals or hallucinating clinical debt items.
3. **Dual-Model AI Verification Loop:**
   - **Stage 1 (Qualitative Synthesis):** Synthesizes deterministic reconciliation summaries and encounter operational logs into executive Markdown briefings.
   - **Stage 2 (Mathematical Audit Pass):** An independent second model pass cross-checks narrative assertions against raw ground-truth telemetry and deterministic figures to verify parity.
   - **Stage 3 (Structured Metric Alignment):** Delivers typed JSON KPI metrics (`MetricSummary`) to power reactive dashboards.
4. **Data Protection & Sovereignty (Strict KDPA 2019):**
   - Client-side SHA-256 HMAC one-way tokenization masks all patient identifiers (`ANON-PAT-XXXX`) before transmission.
   - Zero Third-Party Model Training: AI prompts explicitly enforce zero data retention.
   - Data Protection Impact Assessment (DPIA) compliance tracking integrated into facility onboarding.

## 3. System Architecture & Tech Stack
- **Frontend SPA:** React 19, TypeScript, Tailwind CSS, Lucide React icons, Recharts visualization, Sonner notifications.
- **Backend API Server:** Node.js, Express 5, running on Port 3000 via `server.ts`.
- **Database & Persistence:**
  - **Authoritative Cloud System of Record (SoR):** Cloud Firestore (`ai-studio-kaziraioclinicin-ed928fd1-5a41-4c48-ad3d-3be773cab9f4`) with deployed tenant-partitioned `firestore.rules`.
  - **Local Development / Offline Fallback:** Graceful fallback to `data/kazira_store.json` with safe serverless read-only handling.
  - **Relational Migration Path:** PostgreSQL / Cloud SQL for high-volume enterprise hospital networks.
- **Authentication & Multi-Tenant Access Control (RBAC):**
  - Verified Firebase ID Token (`verifyFirebaseIdToken`) authentication at `/api/auth/login`.
  - Authoritative role and facility lookup strictly from the user's Firestore document (`/users/{uid}`), never trusting client-supplied request bodies.
  - Cryptographic HMAC SHA-256 session token generation with mandatory `AUTH_SECRET` environment configuration.
  - Strict tenant boundary isolation in `requireAuth`: regular facility admins and staff can only access records in their facility's partition.
  - Supervisory roles (`county_health`, `moh`) granted regulatory oversight access across facilities.
- **Health System Connectors:**
  - KenyaEMR / OpenMRS HL7 FHIR R4 encounter ingestion.
  - Enterprise EHR SMART on FHIR read-only gateway (Epic & Oracle Health bridge).
  - Social Health Authority (SHA) National Claims Clearinghouse.
  - Clinical Terminology (WHO ICD-10 & IMO Health TS FHIR).
  - Kenya Gazette Vol. CXXVI No. 112 Statutory Tariff Registry.
  - MoH DHIS2 aggregate claims reporting gateway.
  - Africa's Talking transactional SMS alert dispatcher (+254 Kenyan numbers).
  - Safaricom Daraja M-Pesa STK push for real-time patient co-pay settlement.
  - Manual CSV & hospital PMS file upload with automated HMAC masking.

## 4. Key Functional Modules
- **Overview & Recovery Dashboard:** Executive KES financial KPIs, weekly billing vs. care delivery trend chart, Gemini Healthcare Agent quick-access banner, priority unbilled recovery queue, clinician reminder dispatch.
- **Unbilled Gap Receivables Ledger:** Interactive clinical receivables management, inline status updates (`pending`, `collected`, `dismissed`, `escalated`), CSV batch ingestion, and single gap recording.
- **Social Health Authority (SHA) Claims Adjudication:** Pre-submission verification, tariff cap validation, ICD-10 omission checks, pre-auth verification, and batch portal submission.
- **Gemini Healthcare Agent & Clinical Skills Studio (`ai_audit`):**
  - **5 Domain-Expert Skills:** Longitudinal patient timeline synthesis, pre-procedure preparation, prior-auth dossier & appeals generation, payer policy & tariff review, benefit & out-of-pocket copay determination.
  - **Open Model Choice:** Dynamic routing across Gemini 3.8 Flash (frontier reasoning), Gemini 2.5 Flash (fast execution), and Gemini 2.5 Pro (mathematical verifier).
  - **Verifiable Clinical Citations:** Exact timestamped bindings to source records (KenyaEMR, PACS, LIS, Kenya Gazette).
  - **Human Oversight & Sign-Off Gate:** Explicit practitioner sign-off before committing items to the facility ledger.
  - **Deterministic Dual-Loop Audit:** Stage 1 Narrative -> Stage 2 Math Verification -> Stage 3 Structured Metrics.
- **Ecosystem Integrations Hub:** Live ping diagnostics and connector status for KenyaEMR FHIR, MoH DHIS2, Safaricom Daraja M-Pesa, SHA Clearinghouse, and Africa's Talking SMS.
- **Practitioner Profile & Sovereign Settings:** Credential governance, active tenant facility overview, notification preferences, and session termination.
- **Cross-Screen Ergonomics:** Fully optimized for mobile (360px–480px), tablet, laptop, and ultrawide displays with accessible touch targets ($\ge 44\text{px}$) and touch-scrollable tables.

## 5. Automated Verification & Quality Assurance
- **Deterministic Unit Test Suite:** `npm test` runs 13 comprehensive unit tests covering deterministic billing reconciliation (8 tests) and Gemini for Healthcare Agent skills execution, citations, and copay calculations (5 tests) with 100% pass rate.
- **Static Type Checking:** `npm run lint` (`tsc --noEmit`) validates strict TypeScript typing with zero errors.
- **Production Build Compilation:** `npm run build` bundles React SPA and Node.js server with dynamic port binding support.
