# Kazira Clinical Intelligence Architecture

This document describes the **current repository**, not earlier planning notes.

## Product scope

Kazira finds unbilled procedures and tracks recovery for Kenyan clinics. The first paying pilot is owner-operated private dental clinics in Nairobi. The same codebase also supports public and faith-based SHA claims workflows.

## Real stack

| Layer | Implementation |
|---|---|
| UI | Vite + React 19 + TypeScript |
| API | Express 5 in `server.ts`, bundled to `dist/server.cjs` |
| Auth | Firebase Google sign-in, then HMAC session tokens signed with `AUTH_SECRET` |
| Database | Cloud Firestore with tenant partitions under `/facilities/{facilityId}` |
| AI | Google Gemini via `@google/genai` and `GEMINI_API_KEY` on the server |
| Hosting | Google Cloud Run (or any Node host that provides `PORT`) |

Earlier notes that mention Next.js, Prisma, PostgreSQL, or Anthropic do not match this repository. PostgreSQL remains a later migration option for high-volume hospital networks. Firestore is the right store for the current pilot: Firebase Auth is already in use, tenant isolation is encoded in `firestore.rules`, and the dataset per clinic is small.

## Request path

1. Browser calls `/api/*` on the same Express process that serves the SPA.
2. `requireAuth` verifies the HMAC session token and binds the caller to one facility.
3. Supervisory roles (`county_health`, `moh`) may inspect another facility only through a verified token.
4. Guest sandbox tokens are locked to `MFL #DEMO-01`.
5. Gemini is called only from `server/gemini.ts`. The browser never receives `GEMINI_API_KEY`.

Static Vercel hosting cannot run this API. `vercel.json` only rewrites the SPA.

## Data model

All clinic records live under a facility tenant. Patient identity is a de-identified `patientRef` token.

| Collection | Purpose | PHI posture |
|---|---|---|
| `/users/{uid}` | Practitioner profile and role | Staff identity, not patient records |
| `/supervisors/{uid}` | Trusted county / MoH grants | Admin-managed, client writes denied |
| `/facilities/{facilityId}` | Clinic registry | Facility metadata |
| `/facilities/{facilityId}/members/{uid}` | Team roles | Staff identity |
| `/facilities/{facilityId}/patients/{patientRef}` | Optional patient token index | Pseudonym only |
| `/facilities/{facilityId}/debts/{debtId}` | Unbilled findings / receivables | `patientRef` + procedure + KES |
| `/facilities/{facilityId}/claims/{claimId}` | SHA billing items | Claim identifiers, no legal names |
| `/facilities/{facilityId}/recoveryLog/{id}` | Recovery tracking | Linked to findings |
| `/facilities/{facilityId}/reports/{id}` | Weekly and on-demand reports | Aggregates and narrative |
| `/facilities/{facilityId}/auditLogs/{id}` | Append-only audit log | Actor + action, no raw PHI |
| `/facilities/{facilityId}/config/{id}` | Baseline recovery settings | Facility-level |

Local `data/kazira_store.json` is a development fallback. Cloud Run disks are ephemeral, so production state must persist in Firestore.

## AI audit loop

1. Deterministic billing math runs first (`utils/deterministicBilling.ts`).
2. Gemini writes a narrative from minimized, pseudonymised text.
3. A second Gemini pass audits the narrative against the source figures.
4. Structured metrics are extracted or computed.
5. Clinical skill outputs stay `pending_review` until a human signs off.

`server/gemini.ts` owns model names, timeouts, retries, usage logs, and prompt minimization.

## Weekly reports

`POST /api/jobs/weekly-reports` is triggered by Cloud Scheduler. The job is idempotent per facility and ISO week (`WEEKLY-{facility}-{YYYY-Www}`). Re-running the same week skips existing reports unless `force=true`.

## Security defaults

- `AUTH_SECRET` is required from the environment. The process fails closed if it is missing.
- Secrets are never written to disk.
- `.env*` and `data/` are gitignored.
- An older signing secret existed in git history at `data/.session_secret` and must be treated as compromised and rotated.

## Data protection

Kazira is designed around the **Kenya Data Protection Act 2019**. It is not HIPAA-certified. A DPIA is in progress. Prompts sent to Gemini should contain only the minimum de-identified fields needed for the audit.
