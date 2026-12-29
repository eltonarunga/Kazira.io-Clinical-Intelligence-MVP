# Kazira Clinical Intelligence 🇰🇪

> **Enterprise Medical Billing Gap Detection, Revenue Recovery, and SHA Claims Verification Platform for Kenyan Healthcare Facilities.**

[![Stack](https://img.shields.io/badge/Stack-React%2019%20%7C%20TypeScript%20%7C%20Express%205-1d6b4a.svg)](https://github.com/kazira/clinical-intelligence)
[![AI Engine](https://img.shields.io/badge/AI%20Engine-Google%20Gemini%20%7C%203.8%20%26%202.5-4285f4.svg)](#clinical-workflow-skills-architecture)
[![Compliance](https://img.shields.io/badge/Compliance-KDPA%202019%20%7C%20DPIA%20In%20Progress-amber.svg)](#data-protection--privacy-kdpa-2019)
[![Interoperability](https://img.shields.io/badge/Interoperability-HL7%20FHIR%20R4%20%7C%20DHIS2%20%7C%20SMART-orange.svg)](#kenyan-health-system-interoperability)
[![Tests](https://img.shields.io/badge/Tests-Automated%20Suite-emerald.svg)](#verification--quality-assurance)

---

## Executive Overview

**Kazira Clinical Intelligence** is a mission-critical financial analytics, unbilled debt recovery, and regulatory compliance platform engineered specifically for the Kenyan healthcare ecosystem. It provides clinical leadership, facility directors, county health officials, and hospital administrators with audited visibility into revenue leakage, unbilled procedures, and Social Health Authority (SHA) claims reconciliation.

### The Problem in East African Healthcare
- **Private Clinics & Hospitals:** Up to 18–24% of procedural and diagnostic charges (e.g., ultrasound scans, minor surgeries, specialized laboratory panels) are never billed due to charting delays, manual cash register errors, or uncaptured discharge notes.
- **Public & Faith-Based Facilities:** The transition from NHIF to the **Social Health Authority (SHA)** creates strict claim adjudication criteria. Pre-authorization mismatches, ICD-10 formatting errors, and missing tariff codes lead to rejection rates exceeding 25%, paralyzing facility operational cash flow.
- **Data Protection Enforcement:** The **Kenya Data Protection Act 2019 (KDPA 2019)** mandates strict pseudonymisation of patient health data, Data Protection Impact Assessments (DPIA), and explicit data sovereignty.

Kazira solves these challenges with a deterministic, dual-agent AI verification loop, a full-stack Node.js/Express architecture, and seamless integrations with KenyaEMR (OpenMRS FHIR R4), MoH DHIS2, and Africa's Talking transactional SMS.

---

## Core Pillars & Functional Paths

Kazira accommodates two distinct operational pathways through a unified interface:

```
                               ┌─────────────────────────────────────────────────────────────┐
                               │                 Kazira Clinical Intelligence                │
                               └──────────────────────────────┬──────────────────────────────┘
                                                              │
                              ┌───────────────────────────────┴───────────────────────────────┐
                              ▼                                                               ▼
       ┌───────────────────────────────────────────────┐       ┌───────────────────────────────────────────────┐
       │             Private Clinics & HMOs            │       │       Public & Faith-Based Facilities         │
       ├───────────────────────────────────────────────┤       ├───────────────────────────────────────────────┤
       │ • Unbilled procedure detection                │       │ • Pre-submission SHA claims verification      │
       │ • Receivables & Bad Debt Ledger               │       │ • ICD-10 & tariff code mismatch checks        │
       │ • Financial Recovery Logbook (auto-attribution)│      │ • OpenMRS / KenyaEMR FHIR R4 ingestion        │
       │ • Baseline comparison & ROI tracking (KES)    │       │ • MoH DHIS2 aggregate claims reporting       │
       │ • Individual practitioner performance         │       │ • County health department rollup oversight   │
       └───────────────────────────────────────────────┘       └───────────────────────────────────────────────┘
```

---

## System Architecture

Kazira runs as a full-stack Express + Vite application with strict separation between client-side rendering and server-side secret management.

```
┌───────────────────────────────────────────────────────────────────────────────────────────────┐
│ Client-Side Single Page Application (React 19, TypeScript, Tailwind CSS, Recharts)            │
│  - Interactive Dashboard (KES Financial Metrics, Utilization, Procedure Mix)                  │
│  - Receivables & Debt Ledger with Inline Recovery Action Modals                              │
│  - Recovery Logbook with Baseline ROI Engine                                                  │
│  - KDPA 2019 SHA-256 One-Way Client-Side Pseudonymisation Layer                              │
└───────────────────────────────────────────────┬───────────────────────────────────────────────┘
                                                │ HTTP / JSON (No API keys in browser)
                                                ▼
┌───────────────────────────────────────────────────────────────────────────────────────────────┐
│ Server-Side Application Layer (Express 5 running on Node.js, Port 3000)                       │
│                                                                                               │
│  ├── /api/auth/login          ──► Issues v2 HMAC token bound to verified Firebase ID & DB     │
│  ├── /api/auth/register       ──► Conflict-safe onboarding of hospital & admin profile        │
│  ├── /api/auth/profile        ──► Authenticated practitioner profile read & self-update       │
│  ├── /api/facility/members    ──► Multi-user facility team & RBAC management (CRUD)           │
│  ├── /api/auth/verify-session ──► Cryptographic HMAC SHA-256 v2 session verification          │
│  ├── /api/reconcile/billing   ──► Deterministic procedure vs invoice algorithmic engine       │
│  ├── /api/ai/healthcare-skills──► Kazira clinical skills (5 skills, multi-step traces)        │
│  ├── /api/ai/narrative        ──► Calls Gemini Flash (Synthesizes executive clinical data)    │
│  ├── /api/ai/audit            ──► Calls Gemini Flash/Pro (Audits calculations & parity)       │
│  ├── /api/ai/extract-metrics  ──► Calls Gemini Flash (Extracts structured JSON schema)        │
│  ├── /api/debts (CRUD)        ──► Tenant-partitioned receivables & clinical gap ledger       │
│  ├── /api/claims (CRUD)       ──► Tenant-partitioned Social Health Authority (SHA) claims    │
│  ├── /api/recovery-log        ──► Financial recovery ledger with automated attribution        │
│  ├── /api/baseline-config     ──► Configurable pre-Kazira baseline recovery & fee rates       │
│  ├── /api/dhis2/sync          ──► MoH DHIS2 aggregate claims submission gateway              │
│  ├── /api/fhir/encounters     ──► HL7 FHIR R4 Bundle sync (KenyaEMR / OpenMRS)                │
│  ├── /api/sms/send            ──► Africa's Talking SMS dispatcher (+254 Kenyan numbers)       │
│  ├── /api/jobs/weekly-reports ──► Idempotent Cloud Scheduler weekly report job                 │
│  └── /api/system/status       ──► Real-time full-stack health & KDPA compliance telemetry     │
└───────────────────────┬───────────────────────────────────────────────┬───────────────────────┘
                        │                                               │
                        ▼                                               ▼
┌───────────────────────────────────────────────┐       ┌───────────────────────────────────────────────┐
│ Cloud & Disk Persistence Layer                │       │ External Healthcare & AI Gateways             │
│ • Production: Firebase Firestore (Tenant-     │       │ • Google Gemini Generative AI SDK             │
│   Isolated by MFL Code & Security Rules)      │       │ • Kenya Ministry of Health DHIS2 Instance     │
│ • Dev Fallback: `data/kazira_store.json`      │       │ • KenyaEMR FHIR R4 Endpoints                  │
│ • Planned: Sovereign PostgreSQL / Cloud SQL   │       │ • Africa's Talking Telecom Gateway            │
│   (For enterprise hospital migrations)        │       └───────────────────────────────────────────────┘
└───────────────────────────────────────────────┘
```

> **Storage & Ephemerality Note:** Serverless environments (such as Vercel functions) utilize ephemeral, read-only filesystems where local JSON files are non-persistent. For production and multi-tenant clinical operations, Kazira routes all stateful data through tenant-partitioned Cloud Firestore with strict Firestore Security Rules enforcing KMHFL boundary isolation. High-throughput national deployments roadmap to dedicated sovereign PostgreSQL / Cloud SQL instances.

---

## Authentication & Access Gateway

In accordance with KDPA 2019 statutory data sovereignty principles, Kazira enforces a modern passwordless authentication gateway:

1. **Google Sign In / Sign Up (SSO):**
   - Direct Firebase Authentication integration (`signInWithGooglePopup`).
   - Returning facility administrators and clinicians are recognized by their Google email and mapped to their existing Cloud Firestore facility partition.
   - First-time clinic registrations are routed into a streamlined setup flow to input their Kenya Master Health Facility List (KMHFL) code, hospital name, facility tier, and county.
   - Eliminates vulnerable plaintext password management, brute-force vectors, and credential reuse.

2. **Guest Sandbox Mode:**
   - Instant zero-friction evaluation path for clinic directors, health accountants, and regulatory evaluators.
   - Automatically issues a signed, cryptographically verified session token bound to the synthetic demo partition (`MFL #DEMO-01`).
   - Pre-populated with 142 simulated Kenyan FHIR encounters, KES 3.42M in detected unbilled procedural debts, and real-time SHA pre-submission adjudication.
   - Completely isolated from production hospital partitions.

---

## Deterministic Procedural Reconciliation & AI Audit Pipeline

Kazira decouples financial arithmetic from generative language models. The core metric—missed billing and unbilled revenue leakage—is computed by a deterministic algorithmic reconciliation engine that directly compares clinical encounters against billing invoices. Generative models are reserved strictly for narrative synthesis and contextual reporting, audited by a second model pass:

1. **Step 0: Deterministic Billing Comparison Engine (Algorithmic / Exact)**
   - Directly reconciles procedural clinical encounter records (FHIR / CSV) against invoices and SHA claims.
   - Computes exact mathematical metrics: `unbilledRevenueKes`, `billedRevenueKes`, and clinician-level leakage without generative estimation or hallucinations.
2. **Stage 1: Executive Narrative Generation (`gemini-2.5-flash`)**
   - Synthesizes the deterministic metrics into human-readable clinical narratives, department executive briefings, and operational recommendations.
3. **Stage 2: Mathematical & Logic Audit Pass (`gemini-2.5-pro`)**
   - Independent verification pass comparing narrative assertions against the raw encounter ground-truth and deterministic calculations.
   - Flags arithmetic inconsistencies, unverified claims, or unsupported assertions.
4. **Stage 3: Structured Metric Schema Alignment (`gemini-2.5-flash`)**
   - Formats strongly typed KPI data for UI dashboard visualization:
     - `revenueThisWeek` (KES)
     - `revenueLastWeek` (KES)
     - `unbilledRevenueKes` (KES - strictly grounded in deterministic output)
     - `shaReimbursementPendingKes` (KES)
     - `shaClaimVolume` (total claims count)
     - `utilization` (% chair/theatre utilization)
     - `cancellations` (count)
     - `procedureMix` (array of procedure names & values)
     - `practitionerPerformance` (array of clinician names & patient counts)

---

## Clinical Workflow Skills Architecture

Kazira models its structured clinical skills on preview multi-step healthcare agent workflow patterns, orchestrating reviewable clinical, financial, and operational workflows across Kenyan hospital systems under **KDPA 2019** principles and mandatory human practitioner oversight. *(Note: Kazira is not HIPAA-certified; all clinical findings require explicit human review before any ledger mutation.)*

```
┌────────────────────────────────────────────────────────────────────────────────────────────────┐
│                           Kazira Clinical Skills Orchestration                                 │
├────────────────────────────────────────────────────────────────────────────────────────────────┤
│                                                                                                │
│   1. Skills for Healthcare Work               2. Connectors to Unified Context                 │
│   • Longitudinal Timeline Synthesis           • EHRs: KenyaEMR, Epic / Oracle (Read-Only FHIR) │
│   • Pre-Appointment & Procedure Prep          • Claims: SHA Clearinghouse, Private Insurers   │
│   • Prior Auth Dossier & Appeals              • Terminology: WHO ICD-10, IMO Health, KEML      │
│   • Payer Policy & Gazette Tariff Review      • Reference: Kenya Gazette Vol. CXXVI, KMHFL     │
│   • Benefit & Out-of-Pocket Copay Calc        • Guidelines: MoH Clinical Guidelines            │
│                                                                                                │
│   3. Open Partner Ecosystem                   4. Governed Platform & Model Choice              │
│   • MoH DHIS2 National Data Warehouse         • Open Model Routing: Gemini 3.8 / 2.5 Flash/Pro │
│   • County Health Management Teams (CHMT)     • Verifiable Clinical Citations & Timestamps     │
│   • Systems Integrators & Health Partners     • Mandatory Human Oversight & Sign-Off Gate      │
│                                                                                                │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### The Four Core Components

#### 1. Skills for Healthcare Work
Reusable, domain-expert multi-step workflow instructions tailored to Kenyan clinical encounters:
- **Longitudinal Patient Timeline Synthesis (`longitudinal_timeline`)**: Synthesizes fragmented EHR records, theatre notes, lab panels, and cashier receipts into a unified chronological patient timeline highlighting active clinical problems, allergies, and medication/procedural discrepancies.
- **Pre-Appointment & Pre-Procedure Preparation (`pre_appointment_prep`)**: Pre-flights patient charts 24–48 hours prior to clinic visits or surgeries (flags interval events, active meds, outstanding lab panels, missing consents, and unverified biometric pre-auth tokens).
- **Prior Authorization Dossier & Appeals Packet Generator (`prior_auth_appeals`)**: Compiles audit-ready prior-authorization dossiers aligned to payer policy and drafts formal clinical appeal letters grounded in verifiable EMR timestamps and clinical notes.
- **Payer Medical Policy & Gazette Tariff Review (`policy_coverage_review`)**: Evaluates incoming procedures and claims against Kenya Gazette Vol. CXXVI No. 112 tariff schedules and private insurer rules, automatically identifying over-ceiling variances and missing secondary ICD-10 diagnostic codes.
- **Payer Benefit & Patient Copay Determination (`benefit_and_out_of_pocket`)**: Determines member benefit splits across SHIF (Social Health Insurance), ECCIF (Emergency/Chronic), and PCF (Primary Care), calculating exact patient out-of-pocket copayments in Kenya Shillings (`KES`).

#### 2. Connectors to Clinical, Financial & Operational Systems
A secure, zero-bulk-migration connector library pulling unified context while preserving hospital active directory and role-based access controls:
- **EHRs:** KenyaEMR / OpenMRS (HL7 FHIR R4), Enterprise EHR SMART on FHIR read-only bridge (Epic / Oracle Health / InterSystems).
- **Claims & Eligibility:** SHA National Claims Clearinghouse, Private Payer EDI Gateway (Jubilee, AAR, CIC).
- **Terminology & Coding:** Clinical Terminology (WHO ICD-10 & IMO Health TS FHIR), Kenya Essential Medicines List (KEML).
- **Coverage & Reference:** Kenya Gazette Vol. CXXVI No. 112 Tariff Registry, KMHFL Master Facility List Registry, KMPDC Doctor License Registry.
- **Guidelines & Evidence:** MoH Kenya Clinical Management Guidelines, BMJ Digital Health, EvidenceVue.
- **Workflows & Productivity:** Africa's Talking Transactional SMS Gateway, Safaricom Daraja M-Pesa STK Push.

#### 3. Open Healthcare Partner Ecosystem
Standardized extension layer supporting MoH DHIS2 National Data Warehouse, County Health Management Teams, and digital health implementers.

#### 4. Governed Platform with Open Model Choice & Human Oversight
- **Open Model Choice:** Mix frontier models (**Gemini 3.8 Flash**) for complex clinical reasoning and appeals with fast, cost-efficient models (**Gemini 2.5 Flash**) for routine chart prep under identical governance rules.
- **Verifiable Citations:** Every recommendation, allergy flag, or tariff variance binds directly to source document timestamps in KenyaEMR, laboratory LIS, or the Kenya Gazette.
- **Mandatory Human Sign-Off Gate:** Under KDPA 2019 and clinical governance policies, AI outputs require explicit human practitioner review (*Approve & Commit to Ledger*, *Request Clinical Revision*, or *Escalate to Superintendent*) before mutating any billing ledgers or filing claims.

---

## Data Protection & Privacy (KDPA 2019)

Kazira adheres strictly to the **Kenya Data Protection Act 2019**:
- **Client-Side SHA-256 Tokenization:** Patient identifiers (Names, National IDs, Inpatient/Outpatient Numbers) are masked client-side before submission (`ANON-PAT-XXXX`).
- **Data Protection Impact Assessment (DPIA):** Mandatory compliance gate verification during facility onboarding.
- **Zero Third-Party Model Training:** Prompts explicitly prohibit external model retention or data recycling.
- **Zero API Key Exposure:** The browser client contains no secret keys; all AI interactions are securely proxied through `/api/ai/*`.

---

## Kenyan Health System Interoperability

### 1. MoH DHIS2 Aggregate Claims Sync
- Pushes weekly aggregate claims, submission volumes, and rejection rates directly into District Health Information System 2 (DHIS2) data value sets.
- Payload mapping incorporates Master Facility List (MFL) codes and standard weekly periods (`YYYYWxx`).

### 2. KenyaEMR / OpenMRS FHIR R4 Encounters
- Pulls HL7 FHIR R4 `Bundle` objects containing patient encounters, diagnostic observations, and condition entries.
- Translates FHIR resources into unbilled gap detection candidates for immediate review.

### 3. Africa's Talking SMS Dispatch
- Sends transactional debt recovery reminders and emergency rejection alerts to Kenyan mobile numbers (`+254 7XX...` / `+254 1XX...`).
- Costs tracked automatically at standard tariff rates (~0.80 KES/SMS).

---

## Design System & UX Standards

The user interface is governed by the **Kazira Design Language** (`design_language.md`):
- **Aesthetic Archetype:** Warm Editorial & Clinical Precision.
- **Color Palette:**
  - Canvas: `#faf9f6` (Warm Linen) and `#f0eee6` (Surface Warmth)
  - Ink: `#111110` (Primary Ink) and `#3d3d38` (Secondary Ink)
  - Primary Accent: `#1d6b4a` (Deep Clinical Forest) with `#e8f2ec` (Forest Wash)
  - Highlight / Attention: `#b85c1a` (Warm Terracotta Rust)
  - Success / Gold: `#c49a2a` (Sovereign Gold)
- **Typography:**
  - Display & Headings: **DM Serif Display**
  - Body & Microcopy: **Outfit**
  - Data & Financial Figures: **DM Mono**
- **Financial Formatting:** All currency amounts are strictly prefixed with **KES** (`KES 142,500`), avoiding ambiguous dollar signs.

---

## Tech Stack

| Layer | Technology | Description |
|---|---|---|
| **Frontend UI** | React 19, TypeScript | Reactive SPA interface |
| **Styling** | Tailwind CSS v3 | Utility-first responsive design |
| **Visualization** | Recharts | Revenue trends, procedure mix, utilization |
| **Backend Server** | Node.js, Express 5 | Full-stack API proxy and state server |
| **Persistence** | Firebase Firestore | Tenant-partitioned cloud database (`firestore.rules`) |
| **Bundler / Tooling**| Vite, `tsx`, `esbuild` | Fast dev server and compiled CJS production bundle |
| **AI Integration** | `@google/genai` | Gemini 3.8 Flash, 2.5 Flash & 2.5 Pro |
| **Icons** | Lucide React | Professional medical & technical iconography |
| **Markdown** | `react-markdown`, `remark-gfm` | Safe XSS-resistant report rendering |

### Current Implementation vs. Earlier Context Docs

This repository has evolved from initial planning notes. The table below documents the authoritative current state:

| Area | Earlier Context Notes | Current Repository State |
|---|---|---|
| **AI Provider** | Anthropic API | **Google Gemini** via `@google/genai` (`server/gemini.ts`); no Anthropic calls exist. |
| **Core Stack** | Next.js 14, Prisma, PostgreSQL | **Vite + React 19 + Express 5 + Firebase Firestore** (PostgreSQL / Cloud SQL remains on the enterprise roadmap). |
| **AI Scope** | No autonomous agents | **Deterministic math engine** first, plus a dual-model audit pass and **5 human-gated clinical workflow skills** (zero autonomous ledger writes). |
| **Positioning** | Private dental clinics (Nairobi) | **Dual-path:** private clinics/hospitals (revenue leakage & unbilled gaps) **and** public/faith-based facilities (SHA claims, KenyaEMR FHIR R4, MoH DHIS2). |
| **Weekly Reports** | Automated scheduled weekly job | **Implemented:** `POST /api/jobs/weekly-reports` is idempotent per facility and ISO week. Trigger it with Cloud Scheduler. |
| **Hosting** | Static SPA rewrite | **Full-stack Node.js server** on Google Cloud Run (`Dockerfile`, `docs/DEPLOY.md`). Static-only Vercel SPA hosting does not run `/api/*`. |

---

## Getting Started

### Prerequisites
- **Node.js**: v18.0.0 or higher
- **npm**: v9.0.0 or higher
- **Gemini API Key**: Obtainable from [Google AI Studio](https://aistudio.google.com/)

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/kazira/clinical-intelligence.git
   cd clinical-intelligence
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment variables:**
   ```bash
   cp .env.example .env.local
   ```
   All server variables are loaded automatically on startup with strict validation (`server/env.ts`) in standard precedence order: **host runtime environment > `.env.local` > `.env`**. `AUTH_SECRET` is required from the environment (32+ characters). The server refuses to start without it. Private credentials stay strictly on the server—only `VITE_*` variables are exposed to the browser (`utils/env.ts`):
   ```env
   # Required session signing secret. Generate with: openssl rand -hex 32
   AUTH_SECRET=

   # Gemini API Key (Server-side only — configure via Settings > Secrets or .env.local)
   GEMINI_API_KEY=

   # Kenya Ministry of Health DHIS2 Integration (leave token blank for sandbox mode)
   DHIS2_BASE_URL=https://dhis2.health.go.ke/api/33
   DHIS2_API_TOKEN=

   # KenyaEMR / OpenMRS FHIR R4 Endpoint (leave token blank for sandbox mode)
   KENYAEMR_FHIR_BASE_URL=https://kenyaemr.health.go.ke/openmrs/ws/fhir2/R4
   KENYAEMR_FHIR_API_TOKEN=

   # SMS Alerting Gateway — Africa's Talking (leave key blank for sandbox mode)
   AFRICASTALKING_USERNAME=sandbox
   AFRICASTALKING_API_KEY=
   ```

4. **Start the development server:**
   ```bash
   npm run dev
   ```
   The dev server binds to `http://localhost:3000` via Express + Vite middleware.

5. **Build for production:**
   ```bash
   npm run build
   ```
   Compiles the frontend assets to `dist/` and bundles `server.ts` into `dist/server.cjs`.

6. **Start production server:**
   ```bash
   npm run start
   ```

> **Deployment Note (Cloud Run vs. Vercel):** Because `/api/*` routes run inside the bundled Express 5 server (`dist/server.cjs`), deploy Kazira to **Google Cloud Run** using the included `Dockerfile` (see `docs/DEPLOY.md`). Always set `AUTH_SECRET`, `CRON_SECRET`, and `GEMINI_API_KEY` from Secret Manager. If an older signing secret was ever committed as `data/.session_secret`, rotate `AUTH_SECRET` before go-live. `vercel.json` explicitly excludes `/api/*` from the SPA `index.html` rewrite so missing backend routes fail loudly rather than returning HTML.

---

## API Reference

All protected endpoints require an `Authorization: Bearer <sessionToken>` header issued by `/api/auth/login`.

| Route | Method | Access Level | Description |
|---|---|---|---|
| `/api/health` | `GET` | Public | Basic server health check, uptime, and Gemini readiness |
| `/api/jobs/weekly-reports` | `POST` | `CRON_SECRET` | Idempotent weekly report generation for registered facilities |
| `/api/system/status` | `GET` | Authenticated / Guest | Real-time full-stack telemetry, KDPA 2019 compliance, and store counts |
| `/api/auth/login` | `POST` | Public | Validates Firebase ID token & issues tenant-bound cryptographic session token |
| `/api/auth/register` | `POST` | Verified Firebase ID Token | Registers a new hospital facility (`facility_admin` role only) |
| `/api/auth/profiles` | `GET` | Supervisory (`moh` / `county_health`) | Lists registered facility profiles for oversight roles |
| `/api/auth/verify-session` | `GET` | Authenticated | Validates session token signature, expiration, role, and facilityCode |
| `/api/reconcile/billing` | `POST` | Authenticated | Deterministic procedural comparison engine (procedures vs invoices/claims) |
| `/api/ai/healthcare-skills/catalog` | `GET` | Authenticated / Guest | Returns the 5 domain-expert clinical skills definitions, steps, and model routing |
| `/api/ai/healthcare-skills/connectors` | `GET` | Authenticated / Guest | Returns ecosystem connector status across EHRs, Claims, Terminology & Guidelines |
| `/api/ai/healthcare-skills/execute` | `POST` | Authenticated / Guest | Executes multi-step healthcare agent with verifiable citations and audit traces |
| `/api/ai/healthcare-skills/history` | `GET` | Tenant-Bound | Retrieves past skill executions with human sign-off status and audit trails |
| `/api/ai/healthcare-skills/sign-off` | `POST` | Tenant-Bound | Records clinician oversight sign-off and commits unbilled items to debt ledger |
| `/api/ai/narrative` | `POST` | Authenticated | Generates executive narrative report grounded in deterministic math |
| `/api/ai/audit` | `POST` | Authenticated | Dual-model verification pass auditing narrative against raw encounter logs |
| `/api/ai/extract-metrics` | `POST` | Authenticated | Extracts strongly typed KPI JSON schema (`MetricSummary`) |
| `/api/debts` | `GET`, `POST` | Tenant-Bound | Reads or creates unbilled clinical receivables items for the active facility |
| `/api/debts/batch` | `POST` | Tenant-Bound | Batch ingests clinical gap items into the facility's receivables ledger |
| `/api/debts/:id` | `PUT`, `DELETE` | Tenant-Bound | Updates resolution status (`collected`, `dismissed`, `escalated`) or removes item |
| `/api/claims` | `GET`, `POST` | Tenant-Bound | Reads or creates Social Health Authority (SHA) claims |
| `/api/claims/:id` | `PUT` | Tenant-Bound | Updates claim status, tariff cap corrections, and pre-auth tokens |
| `/api/recovery-log` | `GET`, `POST` | Tenant-Bound | Reads or creates financial recovery log entries with automated attribution |
| `/api/baseline-config` | `GET`, `PUT` | Tenant-Bound | Fetches or updates pre-Kazira baseline recovery and fee comparison rates |
| `/api/reports` | `GET`, `POST` | Tenant-Bound | Retrieves or persists generated report history |
| `/api/dhis2/sync` | `POST` | Oversight / Admin | Submits aggregate claims payload to MoH DHIS2 data warehouse |
| `/api/fhir/encounters` | `GET` | Authenticated | Pulls simulated KenyaEMR / OpenMRS HL7 FHIR R4 clinical encounters |
| `/api/sms/send` | `POST` | Authenticated | Dispatches transactional SMS via Africa's Talking gateway (+254 numbers) |

---

## Verification & Quality Assurance

Run code verification and test suite:

```bash
# Execute deterministic missed billing and reconciliation test suite
npm test

# Firestore security rules against the local emulator
npm run test:rules

# Type check and lint codebase
npm run lint

# Production build compilation check
npm run build
```

---

## License & Data Sovereignty

Copyright © 2026 Kazira Systems Limited. All rights reserved.  
Designed for **Kenya Data Protection Act 2019** workflows *(DPIA in progress; not HIPAA-certified)*.
