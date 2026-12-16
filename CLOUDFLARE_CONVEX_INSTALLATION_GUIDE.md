# Caspla Bali Group — Cloudflare Workers + Convex Installation & Migration Guide

This guide walks you through deploying **Caspla Bali Ops & Travel Platform** to **Cloudflare Workers** (frontend SPA + `/api/*` edge backend) backed by **Convex** (real-time reactive database, transactional mutations, and file storage).

---

## 1. Architecture Overview

| Layer | Technology | Entry File / Location |
| :--- | :--- | :--- |
| **Frontend SPA & PWA** | React 19 + Vite + Tailwind CSS | `dist/` (built via `npm run build:cloudflare`) |
| **Edge Server & API** | Cloudflare Workers (`nodejs_compat` + Assets) | `worker/index.ts` & `wrangler.toml` |
| **Database, Auth & Storage** | Convex (74 Indexed Tables, Auth & `_storage`) | `convex/schema.ts`, `convex/auth.ts`, `convex/documents.ts`, `convex/storage.ts`, `convex/http.ts` |
| **Data Migration Tool** | Node TSX Importer (Firestore -> Convex) | `scripts/migrate-firestore-to-convex.ts` |

> **Important Email Note for Cloudflare Workers:**  
> Cloudflare Workers runs at the edge without outbound raw SMTP TCP sockets (`nodemailer` / Gmail Port 465/587). Use an HTTP Email API provider (**Resend**, **SendGrid**, **Brevo**, or **Mailjet**) configured in **Admin -> Settings -> Communication** or Worker secrets.

---

## 2. Prerequisites

1. **Node.js 20+** and `npm` installed locally.
2. A **Cloudflare account** (Free or Workers Paid plan) and Wrangler CLI:
   ```bash
   npx wrangler login
   ```
3. A **Convex account** (free starter tier available at [dashboard.convex.dev](https://dashboard.convex.dev)):
   ```bash
   npx convex login
   ```
4. *(Optional, for migrating existing data)* A Firebase Service Account JSON key for exporting current Firestore collections.

---

## 3. Step-by-Step Installation

### Step 1: Install Project Dependencies

```bash
npm install
```

### Step 2: Generate a Shared Worker-to-Convex Secret

Generate a strong 32-byte shared secret used so your Cloudflare Worker can call Convex internal queries, mutations, backups, and storage uploads securely:

```bash
openssl rand -hex 32
```

Save this value as `CONVEX_WORKER_SECRET` (you will set it in both **Convex** and **Cloudflare** below).

### Step 3: Initialize & Deploy Convex Database

1. Start Convex setup once to link/create your cloud deployment and generate `convex/_generated`:
   ```bash
   npx convex dev --once
   ```
   After running this, copy two URLs from `.env.local` or the Convex Dashboard:
   - **Deployment URL** (`https://<your-name>.convex.cloud`) -> `CONVEX_URL` & `VITE_CONVEX_URL`
   - **HTTP Actions Site URL** (`https://<your-name>.convex.site`) -> `CONVEX_SITE_URL`

2. Set required environment variables inside **Convex**:
   ```bash
   npx convex env set CONVEX_WORKER_SECRET "<PASTE_YOUR_64_CHAR_HEX_SECRET>"
   npx convex env set ADMIN_EMAIL "baliadventours@gmail.com"
   ```

3. Authentication runs **100% natively inside Convex** (`convex/auth.ts` with PBKDF2-SHA256 hashing, server-stored sessions, and custom-domain password reset links — zero `firebaseapp.com` dependency).

4. Deploy the Convex schema (tables, auth, file storage, HTTP router) to production:
   ```bash
   npm run convex:deploy
   ```

### Step 4: Migrate Existing Data from Firestore to Convex *(Optional)*

If you already have tours, bookings, accounting journals, POS items, or NFC wristbands in Firestore, transfer everything in one command:

1. Create a local `.env` file based on `.env.example` containing:
   ```env
   CONVEX_URL=https://<your-name>.convex.cloud
   CONVEX_WORKER_SECRET=<PASTE_YOUR_64_CHAR_HEX_SECRET>
   FIREBASE_PROJECT_ID=<your-firebase-project-id>
   FIREBASE_DATABASE_ID=(default)
   FIREBASE_SERVICE_ACCOUNT={"type":"service_account",...}
   ```
2. Preview document counts first with a safe dry run:
   ```bash
   npm run migrate:convex -- --dry-run
   ```
3. Run the live migration across all 71 collections:
   ```bash
   npm run migrate:convex
   ```
   *(To migrate specific tables only: `npm run migrate:convex -- --only=tours,bookings,rfid_wristbands`)*

### Step 5: Configure Cloudflare Worker Secrets

Push all private credentials to Cloudflare Workers using `wrangler secret put` (never commit secrets into `wrangler.toml`):

```bash
# Required Core Secrets
npx wrangler secret put CONVEX_URL
npx wrangler secret put CONVEX_SITE_URL
npx wrangler secret put CONVEX_WORKER_SECRET

# Required for AI Concierge, Tour Builder & Invoice Extractor
npx wrangler secret put GEMINI_API_KEY

# Email HTTP Provider (set whichever provider you use in DEFAULT_EMAIL_PROVIDER)
npx wrangler secret put RESEND_API_KEY
# Optional alternatives:
# npx wrangler secret put SENDGRID_API_KEY
# npx wrangler secret put BREVO_API_KEY
# npx wrangler secret put MAILJET_API_KEY
# npx wrangler secret put MAILJET_API_SECRET

# WhatsApp Gateway Secrets (as needed)
# npx wrangler secret put OPENWA_API_KEY
# npx wrangler secret put WHAPI_TOKEN
# npx wrangler secret put WABA_ACCESS_TOKEN
# npx wrangler secret put WABA_PHONE_NUMBER_ID
```

Review `wrangler.toml` `[vars]` and update public defaults (`ADMIN_EMAIL`, `SENDER_EMAIL`, `SENDER_NAME`, `DEFAULT_EMAIL_PROVIDER`).

### Step 6: Build Frontend & Deploy to Cloudflare Workers

You can deploy either directly from the **Cloudflare Dashboard (GitHub)** or from your terminal via **Wrangler CLI**.

#### Option A — Cloudflare Dashboard (Git Connect)
When setting up **Workers & Pages -> Create -> Connect to Git (`baliadventours/casplabali`)**, enter these exact fields:

- **Project name:** `casplabali` *(matches `wrangler.toml`)*
- **Build command:** `bun run build:cloudflare` *(or `npm run build:cloudflare`)*
  > **CRITICAL:** Do **NOT** use `bun run build` or `npm run build`. The default `build` script renames `dist/index.html` to `dist/index.template.html` for Node Express, which breaks Cloudflare Worker static assets!
- **Deploy command:** `npx wrangler deploy`
- **Build Variables & Secrets (Settings -> Build -> Variables and secrets):**
  - `VITE_CONVEX_URL` = `https://<your-name>.convex.cloud` *(Required if `CONVEX_DEPLOY_KEY` is omitted; auto-injected when `CONVEX_DEPLOY_KEY` is present)*
  - `CONVEX_DEPLOY_KEY` = `prod:...` *(From Convex Dashboard -> Settings -> Deploy Key — lets Cloudflare CI automatically push `convex/schema.ts` & functions on every deploy)*
  - `VITE_ADMIN_EMAIL` = `baliadventours@gmail.com`
- **Worker Runtime Variables & Secrets (Settings -> Variables and secrets):**
  - `CONVEX_URL` = `https://<your-name>.convex.cloud` *(Required so `/api/runtime-config` and server-side APIs connect to Convex)*
  - `CONVEX_SITE_URL` = `https://<your-name>.convex.site` *(Required so `/api/health`, `/api/upload`, and `/api/admin/backup` reach Convex HTTP actions)*
  - `CONVEX_WORKER_SECRET` = `<same 64-char secret set in Convex Dashboard>` *(Required for Worker <-> Convex mutations, uploads, and backups)*

> **Why did Convex have no tables/data after deploying Cloudflare alone?**  
> `npx wrangler deploy` only deploys to Cloudflare Workers. You must set `CONVEX_DEPLOY_KEY` + `VITE_CONVEX_URL` in Cloudflare Build Variables (so `build:cloudflare` pushes `convex/` to Convex Cloud and wires the frontend to Convex), and optionally run `npm run migrate:convex` once to copy existing Firestore data.

#### Option B — Terminal Deploy via Wrangler CLI
1. Ensure `.env.production` (gitignored) sets the public Convex URL for the Vite frontend bundle:
   ```env
   VITE_CONVEX_URL=https://<your-name>.convex.cloud
   VITE_ADMIN_EMAIL=baliadventours@gmail.com
   VITE_APP_URL=https://ops.casplabaligroup.com
   ```
2. Build static assets and deploy the Cloudflare Worker:
   ```bash
   npm run cf:deploy
   ```
3. Verify the live deployment health endpoint:
   ```bash
   curl https://casplabali.<your-subdomain>.workers.dev/api/health
   ```
   Expected response:
   ```json
   {
     "status": "ok",
     "runtime": "cloudflare-workers",
     "database": "convex",
     "convexStatus": "connected"
   }
   ```

---

## 4. Custom Domain, Auth & Connection Verification Checklist

1. **First Superadmin Login on Convex**:  
   Go to `https://<your-domain>/login`, click **Sign Up**, and register with `baliadventours@gmail.com` to create your Superadmin (`boss`) password directly on Convex. For **Forgot password?** emails to deliver from your own domain (with no `firebaseapp.com` links), ensure `CONVEX_WORKER_SECRET` and an HTTP email key (`RESEND_API_KEY`, `SENDGRID_API_KEY`, `BREVO_API_KEY`, or `MAILJET`) are set in Cloudflare Worker secrets.
2. **Attach Custom Domain in Cloudflare**:  
   Cloudflare Dashboard -> **Workers & Pages** -> **casplabali** -> **Settings** -> **Domains & Routes** -> **Add Custom Domain**.
3. **Update Webhook URLs**:
   - **Meta WABA / OpenWA Webhook**: Point to `https://<your-domain>/api/whatsapp/webhook`.
4. **Verify Connection Endpoints**:
   - Visit `https://<your-worker-url>/api/health` -> should show `"database": "convex"` and `"convexStatus": "connected"`.
   - Visit `https://<your-worker-url>/api/runtime-config` -> verify `"convexUrl"` is populated (if blank or `"convexStatus": "missing"`, add `CONVEX_URL` and `CONVEX_SITE_URL` in Cloudflare Worker **Settings -> Variables and Secrets** — `wrangler.toml` has `keep_vars = true` so dashboard variables persist across Git deploys).
5. **Verify Boss Backup Endpoint**:
   Log in as Boss (`baliadventours@gmail.com`) and test `/api/admin/backup` or the Admin Settings backup console.

---

## 5. Local Development Workflow

Run Convex and Cloudflare Wrangler together in two terminals:

- **Terminal 1 (Convex Backend Sync):**
  ```bash
  npm run convex:dev
  ```
- **Terminal 2 (Build Assets + Local Cloudflare Worker on `http://localhost:8787`):**
  ```bash
  npm run cf:dev
  ```

---

## 6. Security Notes Built Into This Stack

- **Worker-to-Convex Shared Secret**: `CONVEX_WORKER_SECRET` uses constant-time comparison and never enters the Vite browser bundle.
- **Role-Based Access Control (RBAC)**: Both `convex/documents.ts` and `worker/index.ts` enforce Boss, Manager, Staff, Supplier, and Customer data isolation plus agent referral immutability on `bookings`.
- **SSRF-Protected Media Proxy**: `/api/image-proxy` blocks private/loopback IPv4/IPv6 ranges (`localhost`, `10.x`, `127.x`, `169.254.x`, `192.168.x`, `172.16-31.x`, `::1`).
- **Atomic Transactions**: `reserveInventory` and `deductWristbandCoins` execute transactionally inside Convex with idempotency protection in `nfc_tap_logs`.
