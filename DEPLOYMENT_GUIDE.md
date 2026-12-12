# Vercel + Supabase Migration & Fresh Deployment Guide

This guide prepares a fresh **Supabase (PostgreSQL + Auth + Storage + Realtime)** backend and **Vercel** deployment for Caspla Bali Group (replacing GCP & Firebase with zero legacy data migration).

---

## 1. Create & Initialize Supabase Database

1. Go to the [Supabase Dashboard](https://supabase.com/dashboard) and click **New Project**.
   - **Region**: Choose **Southeast Asia (Singapore)** (`ap-southeast-1`) for lowest latency to Bali / Indonesia.
2. Open **SQL Editor** in Supabase and run the three files in this exact order:
   1. `supabase/migrations/0001_initial_schema.sql` — Creates all 55 tables, indexes, `auth.users -> public.users` sync trigger, immutable agent-referral lock triggers, atomic inventory RPCs, and Storage buckets (`media`, `vouchers`, `waivers`).
   2. `supabase/migrations/0002_rls_policies.sql` — Enables Row Level Security on every table, deploys 6-role RBAC (`boss`, `manager`, `reservation`, `field`, `accounting`, `tour_operation`, plus `supplier`, `agent`, `customer`), locks Storage buckets, and enables Realtime on operational tables.
   3. `supabase/seed.sql` — Inserts default accounting accounts (including `RFID Wristband Cashless Float`), default commission tiers, and baseline settings.

   *(Alternatively, with Supabase CLI installed locally: `supabase link --project-ref <ref> && supabase db push` followed by running `supabase/seed.sql`.)*

---

## 2. Configure Supabase Authentication

1. Go to **Authentication > Providers**:
   - Enable **Email** (for Superadmin-provisioned staff/agent logins).
   - Enable **Google** (add your Google OAuth Client ID & Secret from Google Cloud Console if using Google Sign-In).
2. Go to **Authentication > URL Configuration**:
   - **Site URL**: `https://your-domain.vercel.app` (or custom domain)
   - **Redirect URLs**: Add:
     - `https://your-domain.vercel.app/**`
     - `https://*-your-team.vercel.app/**` (for Vercel Preview branches)
     - `http://localhost:3000/**`
3. Sign in once with `baliadventours@gmail.com` — the database trigger automatically assigns the **`boss`** (Superadmin) role in `public.users`.

---

## 3. Set Up Environment Variables on Vercel

In **Vercel Dashboard > Project Settings > Environment Variables**, add the following keys (set for **Production**, **Preview**, and **Development** as appropriate):

### Required — Supabase & Core App

| Variable | Visibility | Where to Find It |
| :--- | :--- | :--- |
| `VITE_SUPABASE_URL` | **Public (Client)** | Supabase > Project Settings > API > **Project URL** |
| `VITE_SUPABASE_ANON_KEY` | **Public (Client)** | Supabase > Project Settings > API > **anon / public** key |
| `SUPABASE_URL` | **Server Only** | Same Project URL (used by Vercel `/api/*` & SSR) |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server Secret** | Supabase > Project Settings > API > **service_role** key *(never prefix with `VITE_`)* |
| `DATABASE_URL` | **Server Secret** | Supabase > Connect > **Transaction Pooler** URI (port `6543`, `?pgbouncer=true`) |
| `DIRECT_URL` | **Server Secret** | Supabase > Connect > **Direct Connection** URI (port `5432`, for migrations) |
| `APP_URL` | **Server Only** | Your live Vercel URL (e.g. `https://app.casplabali.com`) |
| `VITE_APP_URL` | **Public (Client)** | Same live Vercel URL |
| `ADMIN_EMAIL` | **Server Only** | `baliadventours@gmail.com` |
| `VITE_ADMIN_EMAIL` | **Public (Client)** | `baliadventours@gmail.com` |

### Optional — Integrations (Carry Over from Existing Setup)

| Variable | Visibility | Purpose |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | **Server Secret** | AI Tour Builder & Chatbot |
| `DEFAULT_EMAIL_PROVIDER` | **Server Only** | `resend` (or `sendgrid`, `brevo`, `mailjet`, `gmail`) |
| `RESEND_API_KEY` | **Server Secret** | Transactional booking & voucher emails |
| `SENDER_EMAIL` | **Server Only** | Verified sender address |
| `SENDER_NAME` | **Server Only** | Display name on outgoing emails |
| `OPENWA_API_KEY` / `OPENWA_BASE_URL` | **Server Secret** | OpenWA WhatsApp automation |
| `WHAPI_TOKEN` | **Server Secret** | Whapi.cloud WhatsApp token |
| `WABA_ACCESS_TOKEN` / `WABA_PHONE_NUMBER_ID` | **Server Secret** | Meta WhatsApp Business Cloud API |
| `VITE_CURRENCY_API_KEY` | **Public (Client)** | Live FX rates (`exchangerate-api.com`) |

### Remove Legacy GCP / Firebase Variables on Cutover
Once application queries are cut over from Firebase to Supabase, delete these old Vercel variables:
`FIREBASE_PROJECT_ID`, `FIREBASE_DATABASE_ID`, `FIREBASE_SERVICE_ACCOUNT`, and all `VITE_FIREBASE_*` keys.

---

## 4. Vercel Build Settings

- **Framework Preset**: `Vite` (or `Other`)
- **Build Command**: `npm run build`
- **Output Directory**: `dist`
- **Node.js Version**: `20.x` (or `22.x`)

---

## 5. Verification Checklist After Running SQL

1. In Supabase **Table Editor**, confirm all 55 tables exist and show the green **RLS Enabled** shield.
2. In Supabase **Storage**, confirm buckets `media` (public), `vouchers` (private), and `waivers` (private) exist.
3. In **Accounting Accounts** (`public.accounting_accounts`), confirm the 5 seeded accounts (including `RFID Wristband Cashless Float`) are present.
4. When you are ready for the next phase, instruct the coding assistant to swap the frontend/backend Firebase SDK calls over to `@supabase/supabase-js` using these tables and RPCs.
