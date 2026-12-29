# Deploy Kazira on Google Cloud Run

Cloud Run is the simplest production host for this codebase. The app is a long-running Express server that serves both `/api/*` and the Vite SPA, binds to `0.0.0.0:$PORT`, and already handles Cloud Run's `PORT=8080`.

Do not deploy the API as a static Vercel SPA. `vercel.json` only rewrites frontend routes.

## Required secrets

Set these on the Cloud Run service. Do not bake them into the image.

| Variable | Purpose |
|---|---|
| `AUTH_SECRET` | HMAC session signing key, 32+ characters |
| `CRON_SECRET` | Shared secret for the weekly report job |
| `GEMINI_API_KEY` | Google AI Studio key for server-side Gemini calls |
| `NODE_ENV` | `production` |

If `data/.session_secret` was ever committed, rotate `AUTH_SECRET` before go-live. Old session tokens become invalid after rotation.

## Build and deploy

```bash
gcloud run deploy kazira-clinical \
  --source . \
  --region africa-south1 \
  --allow-unauthenticated \
  --set-env-vars NODE_ENV=production \
  --set-secrets AUTH_SECRET=AUTH_SECRET:latest,CRON_SECRET=CRON_SECRET:latest,GEMINI_API_KEY=GEMINI_API_KEY:latest
```

The included `Dockerfile` builds the SPA and the Express bundle, then starts `node dist/server.cjs`.

Grant the Cloud Run service account Firestore access for the configured project and database.

## Weekly report schedule

Create a Cloud Scheduler job that POSTs to the Cloud Run URL:

```text
POST https://<cloud-run-host>/api/jobs/weekly-reports
Header: X-Cron-Secret: <CRON_SECRET>
Schedule: 0 6 * * 1
Time zone: Africa/Nairobi
```

The job is idempotent for a given ISO week. A second call in the same week returns `skipped` for facilities that already have that week's report.

## Health check

`GET /api/health` is public and returns process status, Gemini readiness, and whether cron is configured. It never returns secret values.

## Firestore rules rollout

Rules changes must pass `npm run test:rules` and CI before any production deploy.

1. Export the current production rules and a Firestore backup:
   ```bash
   firebase firestore:rules get --project kazira-io > firestore.rules.prod.bak
   gcloud firestore export gs://<backup-bucket>/kazira-$(date +%Y%m%d) --project kazira-io
   ```
2. Deploy the reviewed rules:
   ```bash
   firebase deploy --only firestore:rules --project kazira-io
   # firebase.json targets database ai-studio-kaziraioclinicin-ed928fd1-5a41-4c48-ad3d-3be773cab9f4
   ```
3. Rollback: restore `firestore.rules.prod.bak` and redeploy those rules. If documents were written under the new schema, restore the export into a staging database first and compare before touching production data.

This environment currently has no Firebase or Google Cloud production credentials, so rules are not applied from here.

## What the owner still needs to provide

- Google Cloud project, billing, and Cloud Run / Scheduler enablement
- Secret Manager values for `AUTH_SECRET`, `CRON_SECRET`, and `GEMINI_API_KEY`
- Firebase Admin credentials or a Cloud Run service account with Firestore access
- Confirmation that production Firestore rules are deployed after review
