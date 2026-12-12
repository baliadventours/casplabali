-- ============================================================================
-- Caspla Bali / Bali Adventours — Supabase (PostgreSQL 15+) Initial Schema
-- Migration: 0001_initial_schema.sql
-- Purpose:   Fresh Supabase database schema replacing Firebase Firestore.
--            Covers all operational, catalog, booking, CRM, NFC/RFID cashless,
--            POS, double-entry accounting (with COGS & Cashless Float),
--            audit governance, CMS, and Storage buckets.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 0. SHARED UTILITY TRIGGERS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 1. CORE IDENTITY, 6-ROLE RBAC & GOVERNANCE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.users (
  id                TEXT PRIMARY KEY,                         -- Matches auth.users.id::text for logged-in accounts
  auth_user_id      UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
  email             TEXT NOT NULL UNIQUE,
  display_name      TEXT NOT NULL DEFAULT '',
  photo_url         TEXT NOT NULL DEFAULT '',
  role              TEXT NOT NULL DEFAULT 'customer'
                    CHECK (role IN (
                      'boss', 'admin', 'manager', 'reservation',
                      'field', 'accounting', 'tour_operation',
                      'supplier', 'agent', 'customer'
                    )),
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'pending', 'suspended', 'inactive')),
  commission_rate   NUMERIC(5,2),
  discount_rate     NUMERIC(5,2),
  company_name      TEXT,
  agency_name       TEXT,
  public_email      TEXT,
  tax_id            TEXT,
  phone_number      TEXT,
  website           TEXT,
  instagram_url     TEXT,
  facebook_url      TEXT,
  twitter_url       TEXT,
  tiktok_url        TEXT,
  country           TEXT,
  date_of_birth     TEXT,
  bio               TEXT,
  wishlist          JSONB NOT NULL DEFAULT '[]'::jsonb,
  commission_type   TEXT DEFAULT 'percentage'
                    CHECK (commission_type IN ('percentage', 'fixed_per_product', 'custom', 'manual')),
  fixed_commission_per_product_idr BIGINT,
  custom_commission_idr            BIGINT,
  tier_mode         TEXT DEFAULT 'auto' CHECK (tier_mode IN ('auto', 'manual')),
  tier_id           TEXT,
  payout_method     JSONB,
  payout_details    JSONB,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_role ON public.users(role);
CREATE INDEX IF NOT EXISTS idx_users_email_lower ON public.users(LOWER(email));

CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Automatically provision a public.users profile when a user signs up in Supabase Auth
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email TEXT := LOWER(COALESCE(NEW.email, ''));
  v_default_role TEXT := 'customer';
BEGIN
  -- Bootstrap superadmin emails (keep in sync with ADMIN_EMAIL / Boss accounts)
  IF v_email IN ('baliadventours@gmail.com', 'admin@tripbone.com', 'kuotabox@gmail.com') THEN
    v_default_role := 'boss';
  END IF;

  INSERT INTO public.users (id, auth_user_id, email, display_name, photo_url, role, status)
  VALUES (
    NEW.id::text,
    NEW.id,
    v_email,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', NEW.raw_user_meta_data ->> 'name', SPLIT_PART(v_email, '@', 1)),
    COALESCE(NEW.raw_user_meta_data ->> 'avatar_url', NEW.raw_user_meta_data ->> 'picture', ''),
    v_default_role,
    'active'
  )
  ON CONFLICT (email) DO UPDATE
  SET
    auth_user_id = EXCLUDED.auth_user_id,
    display_name = CASE WHEN public.users.display_name = '' THEN EXCLUDED.display_name ELSE public.users.display_name END,
    photo_url    = CASE WHEN public.users.photo_url = '' THEN EXCLUDED.photo_url ELSE public.users.photo_url END,
    updated_at   = NOW();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- Append-only system audit logs (readable only by Manager & Boss)
CREATE TABLE IF NOT EXISTS public.system_logs (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  timestamp         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  date_key          TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
  month_key         TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM'),
  category          TEXT NOT NULL
                    CHECK (category IN (
                      'booking', 'nfc', 'tour', 'product', 'catalog', 'content',
                      'accounting', 'user', 'delete_governance', 'settings', 'auth', 'system'
                    )),
  action            TEXT NOT NULL,
  target_collection TEXT,
  target_id         TEXT,
  target_label      TEXT,
  details           TEXT,
  severity          TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical')),
  actor_uid         TEXT NOT NULL,
  actor_email       TEXT NOT NULL,
  actor_name        TEXT NOT NULL,
  actor_role        TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_system_logs_date_key ON public.system_logs(date_key DESC);
CREATE INDEX IF NOT EXISTS idx_system_logs_category ON public.system_logs(category);

-- Manager / Boss Delete Approval Queue
CREATE TABLE IF NOT EXISTS public.delete_requests (
  id                 TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  target_collection  TEXT NOT NULL,
  target_id          TEXT NOT NULL,
  target_label       TEXT NOT NULL,
  reason             TEXT NOT NULL DEFAULT '',
  status             TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by_uid   TEXT NOT NULL,
  requested_by_email TEXT NOT NULL,
  requested_by_name  TEXT NOT NULL,
  requested_by_role  TEXT NOT NULL,
  reviewed_by_uid    TEXT,
  reviewed_by_name   TEXT,
  reviewed_by_role   TEXT,
  reviewed_at        TIMESTAMPTZ,
  review_notes       TEXT,
  timestamp          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  date_key           TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
  month_key          TEXT NOT NULL DEFAULT TO_CHAR(NOW() AT TIME ZONE 'UTC', 'YYYY-MM'),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_delete_requests_updated_at
  BEFORE UPDATE ON public.delete_requests
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Global Key-Value Settings (site, payment, plugins, commission_tiers, etc.)
CREATE TABLE IF NOT EXISTS public.settings (
  id         TEXT PRIMARY KEY,
  is_public  BOOLEAN NOT NULL DEFAULT FALSE,
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_settings_updated_at
  BEFORE UPDATE ON public.settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.communication_settings (
  id         TEXT PRIMARY KEY DEFAULT 'settings',
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_communication_settings_updated_at
  BEFORE UPDATE ON public.communication_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.email_logs (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  to_email   TEXT NOT NULL,
  subject    TEXT NOT NULL DEFAULT '',
  provider   TEXT,
  status     TEXT NOT NULL DEFAULT 'sent',
  booking_id TEXT,
  payload    JSONB DEFAULT '{}'::jsonb,
  error      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 2. CATALOG, METADATA & OPERATIONAL PRODUCTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.categories (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name       TEXT NOT NULL,
  icon       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tour_types (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.location_meta (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tour_labels (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name       TEXT NOT NULL,
  color      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.global_add_ons (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name        TEXT NOT NULL,
  description TEXT,
  price       NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  cogs_idr    BIGINT NOT NULL DEFAULT 0 CHECK (cogs_idr >= 0),
  unit        TEXT NOT NULL DEFAULT 'per person' CHECK (unit IN ('per person', 'per booking')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.global_transports (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL DEFAULT 'private' CHECK (type IN ('meet', 'shared', 'private')),
  car_type     TEXT,
  price        NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  price_type   TEXT NOT NULL DEFAULT 'per_car' CHECK (price_type IN ('per_car', 'per_person')),
  description  TEXT,
  max_capacity INTEGER,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.urgency_points (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon        TEXT NOT NULL DEFAULT 'Sparkles',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.tours (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug                TEXT UNIQUE,
  title               TEXT NOT NULL CHECK (char_length(title) > 0 AND char_length(title) <= 200),
  description         TEXT NOT NULL DEFAULT '',
  seo                 JSONB DEFAULT '{}'::jsonb,
  category_id         TEXT REFERENCES public.categories(id) ON DELETE SET NULL,
  tour_type_id        TEXT REFERENCES public.tour_types(id) ON DELETE SET NULL,
  location_id         TEXT REFERENCES public.location_meta(id) ON DELETE SET NULL,
  label_ids           JSONB NOT NULL DEFAULT '[]'::jsonb,
  image_label_id      TEXT,
  below_title_label_id TEXT,
  price_label_id      TEXT,
  highlights          JSONB NOT NULL DEFAULT '[]'::jsonb,
  inclusions          JSONB NOT NULL DEFAULT '[]'::jsonb,
  exclusions          JSONB NOT NULL DEFAULT '[]'::jsonb,
  itinerary           JSONB NOT NULL DEFAULT '[]'::jsonb,
  important_info      TEXT,
  info_sections       JSONB NOT NULL DEFAULT '[]'::jsonb,
  languages           JSONB NOT NULL DEFAULT '[]'::jsonb,
  location            TEXT NOT NULL DEFAULT '' CHECK (char_length(location) <= 200),
  location_map_url    TEXT DEFAULT '',
  duration            TEXT DEFAULT '',
  gallery             JSONB NOT NULL DEFAULT '[]'::jsonb,
  featured_image      TEXT,
  regular_price       NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (regular_price >= 0),
  discount_price      NUMERIC(14,2),
  cogs_idr            BIGINT NOT NULL DEFAULT 0 CHECK (cogs_idr >= 0),
  packages            JSONB NOT NULL DEFAULT '[]'::jsonb,
  add_on_ids          JSONB NOT NULL DEFAULT '[]'::jsonb,
  add_ons             JSONB NOT NULL DEFAULT '[]'::jsonb,
  transport_ids       JSONB NOT NULL DEFAULT '[]'::jsonb,
  meeting_point       TEXT,
  faqs                JSONB NOT NULL DEFAULT '[]'::jsonb,
  time_slots          JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_capacity        INTEGER,
  slot_capacity       INTEGER,
  urgency_point_ids   JSONB NOT NULL DEFAULT '[]'::jsonb,
  rating              NUMERIC(3,2) DEFAULT 0,
  reviews_count       INTEGER NOT NULL DEFAULT 0,
  is_popular          BOOLEAN NOT NULL DEFAULT FALSE,
  supplier_id         TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  supplier_name       TEXT,
  supplier_email      TEXT,
  status              TEXT NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('published', 'pending', 'draft', 'rejected')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tours_status ON public.tours(status);
CREATE INDEX IF NOT EXISTS idx_tours_supplier ON public.tours(supplier_id);

CREATE TRIGGER trg_tours_updated_at
  BEFORE UPDATE ON public.tours
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.activities (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug                TEXT UNIQUE,
  title               TEXT NOT NULL,
  subtitle            TEXT,
  description         TEXT NOT NULL DEFAULT '',
  highlights          JSONB NOT NULL DEFAULT '[]'::jsonb,
  inclusions          JSONB NOT NULL DEFAULT '[]'::jsonb,
  exclusions          JSONB NOT NULL DEFAULT '[]'::jsonb,
  duration            TEXT DEFAULT '',
  time_slots          JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_capacity        INTEGER NOT NULL DEFAULT 20,
  slot_capacity       INTEGER,
  price               NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  regular_price       NUMERIC(14,2),
  discount_price      NUMERIC(14,2),
  cogs_idr            BIGINT NOT NULL DEFAULT 0 CHECK (cogs_idr >= 0),
  location            TEXT DEFAULT '',
  location_map_url    TEXT,
  meeting_point       TEXT,
  difficulty          TEXT,
  min_age             TEXT,
  safety_requirements TEXT,
  featured_image      TEXT DEFAULT '',
  gallery             JSONB NOT NULL DEFAULT '[]'::jsonb,
  packages            JSONB NOT NULL DEFAULT '[]'::jsonb,
  important_info      TEXT,
  info_sections       JSONB NOT NULL DEFAULT '[]'::jsonb,
  faqs                JSONB NOT NULL DEFAULT '[]'::jsonb,
  status              TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_activities_updated_at
  BEFORE UPDATE ON public.activities
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.meals (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug             TEXT UNIQUE,
  title            TEXT NOT NULL,
  subtitle         TEXT,
  description      TEXT NOT NULL DEFAULT '',
  highlights       JSONB NOT NULL DEFAULT '[]'::jsonb,
  inclusions       JSONB NOT NULL DEFAULT '[]'::jsonb,
  exclusions       JSONB NOT NULL DEFAULT '[]'::jsonb,
  meal_type        TEXT,
  dietary_tags     JSONB NOT NULL DEFAULT '[]'::jsonb,
  dining_times     JSONB NOT NULL DEFAULT '[]'::jsonb,
  time_slots       JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_capacity     INTEGER,
  slot_capacity    INTEGER,
  venue_zone       TEXT,
  seating_duration TEXT,
  menu_courses     JSONB NOT NULL DEFAULT '[]'::jsonb,
  location         TEXT,
  price            NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  regular_price    NUMERIC(14,2),
  discount_price   NUMERIC(14,2),
  cogs_idr         BIGINT NOT NULL DEFAULT 0 CHECK (cogs_idr >= 0),
  featured_image   TEXT DEFAULT '',
  gallery          JSONB NOT NULL DEFAULT '[]'::jsonb,
  packages         JSONB NOT NULL DEFAULT '[]'::jsonb,
  important_info   TEXT,
  info_sections    JSONB NOT NULL DEFAULT '[]'::jsonb,
  faqs             JSONB NOT NULL DEFAULT '[]'::jsonb,
  status           TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_meals_updated_at
  BEFORE UPDATE ON public.meals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.rentals (
  id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug            TEXT UNIQUE,
  title           TEXT NOT NULL,
  subtitle        TEXT,
  description     TEXT NOT NULL DEFAULT '',
  highlights      JSONB NOT NULL DEFAULT '[]'::jsonb,
  inclusions      JSONB NOT NULL DEFAULT '[]'::jsonb,
  exclusions      JSONB NOT NULL DEFAULT '[]'::jsonb,
  rental_type     TEXT NOT NULL DEFAULT 'Equipment',
  billing_unit    TEXT DEFAULT 'day' CHECK (billing_unit IN ('hour', 'day', 'session')),
  daily_rate      NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (daily_rate >= 0),
  hourly_rate     NUMERIC(14,2),
  price           NUMERIC(14,2),
  discount_price  NUMERIC(14,2),
  cogs_idr        BIGINT NOT NULL DEFAULT 0 CHECK (cogs_idr >= 0),
  stock_count     INTEGER NOT NULL DEFAULT 0 CHECK (stock_count >= 0),
  max_capacity    INTEGER,
  time_slots      JSONB NOT NULL DEFAULT '[]'::jsonb,
  deposit_amount  NUMERIC(14,2) NOT NULL DEFAULT 0,
  sizes_available JSONB NOT NULL DEFAULT '[]'::jsonb,
  requirements    TEXT,
  location        TEXT,
  featured_image  TEXT DEFAULT '',
  gallery         JSONB NOT NULL DEFAULT '[]'::jsonb,
  packages        JSONB NOT NULL DEFAULT '[]'::jsonb,
  important_info  TEXT,
  info_sections   JSONB NOT NULL DEFAULT '[]'::jsonb,
  faqs            JSONB NOT NULL DEFAULT '[]'::jsonb,
  status          TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_rentals_updated_at
  BEFORE UPDATE ON public.rentals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.merchandise (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug             TEXT UNIQUE,
  title            TEXT NOT NULL,
  subtitle         TEXT,
  description      TEXT NOT NULL DEFAULT '',
  highlights       JSONB NOT NULL DEFAULT '[]'::jsonb,
  inclusions       JSONB NOT NULL DEFAULT '[]'::jsonb,
  exclusions       JSONB NOT NULL DEFAULT '[]'::jsonb,
  sku              TEXT NOT NULL DEFAULT '',
  price            NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  discount_price   NUMERIC(14,2),
  cogs_idr         BIGINT NOT NULL DEFAULT 0 CHECK (cogs_idr >= 0),
  stock_count      INTEGER NOT NULL DEFAULT 0 CHECK (stock_count >= 0),
  max_capacity     INTEGER,
  time_slots       JSONB NOT NULL DEFAULT '[]'::jsonb,
  sizes_available  JSONB NOT NULL DEFAULT '[]'::jsonb,
  colors_available JSONB NOT NULL DEFAULT '[]'::jsonb,
  material         TEXT,
  fulfillment_mode TEXT,
  featured_image   TEXT DEFAULT '',
  gallery          JSONB NOT NULL DEFAULT '[]'::jsonb,
  packages         JSONB NOT NULL DEFAULT '[]'::jsonb,
  important_info   TEXT,
  info_sections    JSONB NOT NULL DEFAULT '[]'::jsonb,
  faqs             JSONB NOT NULL DEFAULT '[]'::jsonb,
  status           TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'draft')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_merchandise_updated_at
  BEFORE UPDATE ON public.merchandise
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Date + Time Slot Seat Inventory (tours, activities, meals)
CREATE TABLE IF NOT EXISTS public.inventory (
  id           TEXT PRIMARY KEY, -- e.g. "{itemId}_{YYYY-MM-DD}_{timeSlot}"
  tour_id      TEXT NOT NULL,
  date         TEXT NOT NULL,    -- YYYY-MM-DD
  time_slot    TEXT NOT NULL DEFAULT 'daily',
  booked_count INTEGER NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
  max_capacity INTEGER NOT NULL DEFAULT 50 CHECK (max_capacity >= 0),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inventory_tour_date ON public.inventory(tour_id, date);

CREATE TRIGGER trg_inventory_updated_at
  BEFORE UPDATE ON public.inventory
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.guides (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name        TEXT NOT NULL CHECK (char_length(name) > 0 AND char_length(name) <= 128),
  whatsapp    TEXT NOT NULL CHECK (char_length(whatsapp) > 0 AND char_length(whatsapp) <= 32),
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  supplier_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_guides_updated_at
  BEFORE UPDATE ON public.guides
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.coupons (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  code              TEXT NOT NULL UNIQUE,
  discount_type     TEXT NOT NULL DEFAULT 'percentage' CHECK (discount_type IN ('percentage', 'fixed')),
  discount_value    NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  min_booking_value NUMERIC(14,2) NOT NULL DEFAULT 0,
  expiry_date       TEXT,
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_coupons_updated_at
  BEFORE UPDATE ON public.coupons
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 3. AGENTS, CRM & BOOKINGS (WITH IMMUTABLE AGENT REFERRAL LOCK TRIGGERS)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.agents (
  id                               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id                          TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  name                             TEXT NOT NULL,
  agency_name                      TEXT,
  email                            TEXT,
  phone                            TEXT,
  country                          TEXT,
  commission_type                  TEXT NOT NULL DEFAULT 'percentage'
                                   CHECK (commission_type IN ('percentage', 'fixed_per_product', 'custom', 'manual')),
  commission_rate                  NUMERIC(5,2) DEFAULT 15,
  fixed_commission_per_product_idr BIGINT DEFAULT 150000,
  custom_commission_idr            BIGINT DEFAULT 0,
  tier_mode                        TEXT NOT NULL DEFAULT 'auto' CHECK (tier_mode IN ('auto', 'manual')),
  tier_id                          TEXT,
  tier_name                        TEXT,
  status                           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  notes                            TEXT,
  created_at                       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agents_email_lower ON public.agents(LOWER(email));

CREATE TRIGGER trg_agents_updated_at
  BEFORE UPDATE ON public.agents
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.crm_contacts (
  id                   TEXT PRIMARY KEY,                         -- Deterministic Customer ID (e.g. CUS-XXXXXX)
  customer_id          TEXT NOT NULL UNIQUE,
  full_name            TEXT NOT NULL,
  email                TEXT DEFAULT '',
  phone                TEXT DEFAULT '',
  nationality          TEXT DEFAULT '',
  segment              TEXT NOT NULL DEFAULT 'Explorer'
                       CHECK (segment IN ('VIP', 'Repeat', 'Corporate', 'Explorer')),
  lifetime_spend_idr   BIGINT NOT NULL DEFAULT 0,
  bookings_count       INTEGER NOT NULL DEFAULT 0,
  last_booking_date    TEXT,
  last_tour_title      TEXT,
  dietary_notes        TEXT DEFAULT '',
  rfid_tag_uid         TEXT,
  locked_agent_id      TEXT,
  locked_agent_name    TEXT,
  agent_name           TEXT,
  is_walk_in           BOOLEAN NOT NULL DEFAULT FALSE,
  source               TEXT DEFAULT 'Direct',
  is_manual_crm_contact BOOLEAN NOT NULL DEFAULT FALSE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_crm_contacts_email_lower ON public.crm_contacts(LOWER(email));
CREATE INDEX IF NOT EXISTS idx_crm_contacts_phone ON public.crm_contacts(phone);

CREATE TRIGGER trg_crm_contacts_updated_at
  BEFORE UPDATE ON public.crm_contacts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Immutability guard: once a CRM contact has a locked referring agent, it cannot be cleared or changed
CREATE OR REPLACE FUNCTION public.enforce_crm_contact_agent_lock()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF COALESCE(OLD.locked_agent_id, '') <> '' AND COALESCE(NEW.locked_agent_id, '') <> OLD.locked_agent_id THEN
    RAISE EXCEPTION 'locked_agent_id is immutable once assigned on crm_contacts';
  END IF;
  IF COALESCE(OLD.locked_agent_name, '') <> '' AND COALESCE(NEW.locked_agent_name, '') <> OLD.locked_agent_name THEN
    RAISE EXCEPTION 'locked_agent_name is immutable once assigned on crm_contacts';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_crm_contacts_agent_lock
  BEFORE UPDATE ON public.crm_contacts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_crm_contact_agent_lock();

CREATE TABLE IF NOT EXISTS public.bookings (
  id                            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tour_id                       TEXT NOT NULL DEFAULT '',
  tour_title                    TEXT NOT NULL DEFAULT '',
  user_id                       TEXT NOT NULL DEFAULT 'anonymous',
  customer_id                   TEXT,
  supplier_id                   TEXT,
  supplier_name                 TEXT,
  supplier_email                TEXT,
  customer_data                 JSONB NOT NULL DEFAULT '{}'::jsonb,
  date                          TEXT NOT NULL DEFAULT '',
  time                          TEXT,
  time_slot                     TEXT,
  participants                  JSONB NOT NULL DEFAULT '{"adults":1,"children":0}'::jsonb,
  package_name                  TEXT NOT NULL DEFAULT '',
  booked_items                  JSONB NOT NULL DEFAULT '[]'::jsonb,
  selected_add_ons              JSONB NOT NULL DEFAULT '[]'::jsonb,
  add_ons                       JSONB NOT NULL DEFAULT '[]'::jsonb,
  coupon_code                   TEXT,
  discount_amount               NUMERIC(14,2) DEFAULT 0,
  is_walk_in                    BOOLEAN NOT NULL DEFAULT FALSE,
  agent_id                      TEXT,
  agent_name                    TEXT,
  agent_agency_name             TEXT,
  agent_referral_locked         BOOLEAN NOT NULL DEFAULT FALSE,
  original_referring_booking_id TEXT,
  is_extra_on_location_booking  BOOLEAN NOT NULL DEFAULT FALSE,
  commission_type               TEXT DEFAULT 'percentage',
  commission_fixed_per_product_idr BIGINT,
  commission_product_count      INTEGER,
  commission_tier_name          TEXT,
  agent_commission_percent      NUMERIC(5,2) DEFAULT 0,
  agent_commission_amount       NUMERIC(14,2) DEFAULT 0,
  agent_commission_status       TEXT DEFAULT 'pending' CHECK (agent_commission_status IN ('pending', 'earned', 'paid')),
  paid_commission_bands         JSONB NOT NULL DEFAULT '[]'::jsonb,
  net_amount                    NUMERIC(14,2) DEFAULT 0,
  agent_discount                NUMERIC(14,2) DEFAULT 0,
  merchant_fee                  NUMERIC(14,2) DEFAULT 0,
  supplier_earnings             NUMERIC(14,2) DEFAULT 0,
  total_amount                  NUMERIC(14,2) NOT NULL DEFAULT 0,
  status                        TEXT NOT NULL DEFAULT 'pending'
                                CHECK (status IN ('pending', 'confirmed', 'cancelled', 'review_required', 'completed', 'no_show')),
  no_show_at                    TIMESTAMPTZ,
  cancellation_requested        BOOLEAN NOT NULL DEFAULT FALSE,
  payment_method                TEXT NOT NULL DEFAULT 'Cash',
  payment_status                TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending', 'paid', 'failed')),
  payment_id                    TEXT,
  payment_token                 TEXT,
  booking_source                TEXT NOT NULL DEFAULT 'Direct',
  selected_transport            JSONB,
  transport_total               NUMERIC(14,2) DEFAULT 0,
  internal_notes                TEXT,
  logs                          JSONB NOT NULL DEFAULT '[]'::jsonb,
  assigned_guide_id             TEXT,
  assigned_guide_name           TEXT,
  assigned_guide_whatsapp       TEXT,
  booked_by                     JSONB,
  pricing_breakdown             JSONB,
  proposed_update               JSONB,
  payout_id                     TEXT,
  payout_status                 TEXT DEFAULT 'pending' CHECK (payout_status IN ('pending', 'queued', 'paid')),
  rfid_uid                      TEXT,
  rfid_hardware_serial          TEXT,
  rfid_write_method             TEXT,
  rfid_written_at               TIMESTAMPTZ,
  nfc_bands_required            INTEGER DEFAULT 1,
  nfc_bands_written             INTEGER DEFAULT 0,
  nfc_bands                     JSONB NOT NULL DEFAULT '[]'::jsonb,
  locker_number                 TEXT,
  rfid_converted                BOOLEAN NOT NULL DEFAULT FALSE,
  accounting_synced             BOOLEAN NOT NULL DEFAULT FALSE,
  accounting_revenue_recognized BOOLEAN NOT NULL DEFAULT FALSE,
  redeemed                      BOOLEAN NOT NULL DEFAULT FALSE,
  redeemed_bands                JSONB NOT NULL DEFAULT '[]'::jsonb,
  no_show_recognized_bands      JSONB NOT NULL DEFAULT '[]'::jsonb,
  redeemed_amount               NUMERIC(14,2) DEFAULT 0,
  redeemed_net_amount           NUMERIC(14,2) DEFAULT 0,
  pending_revenue_amount        NUMERIC(14,2) DEFAULT 0,
  revenue_status                TEXT DEFAULT 'pending_revenue'
                                CHECK (revenue_status IN ('pending_revenue', 'partial_redeemed', 'redeemed', 'no_show_recognized')),
  redeemed_at                   TIMESTAMPTZ,
  redeemed_by                   TEXT,
  inventory_deducted            BOOLEAN NOT NULL DEFAULT FALSE,
  inventory_released            BOOLEAN NOT NULL DEFAULT FALSE,
  gt_code                       TEXT,
  caspla_serial                 TEXT,
  wristband_status              TEXT,
  package_points                INTEGER DEFAULT 0,
  points_balance                INTEGER DEFAULT 0,
  fastboat_depart_status        TEXT,
  fastboat_depart_redeemed_at   TIMESTAMPTZ,
  fastboat_return_status        TEXT,
  fastboat_return_redeemed_at   TIMESTAMPTZ,
  created_at                    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bookings_date ON public.bookings(date DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON public.bookings(status);
CREATE INDEX IF NOT EXISTS idx_bookings_user_id ON public.bookings(user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_customer_id ON public.bookings(customer_id);
CREATE INDEX IF NOT EXISTS idx_bookings_agent_id ON public.bookings(agent_id);
CREATE INDEX IF NOT EXISTS idx_bookings_supplier_id ON public.bookings(supplier_id);
CREATE INDEX IF NOT EXISTS idx_bookings_created_at ON public.bookings(created_at DESC);

CREATE TRIGGER trg_bookings_updated_at
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Immutability guard mirroring firestore.rules `preservesBookingAgentReferral()`
CREATE OR REPLACE FUNCTION public.enforce_booking_agent_referral_lock()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_old_locked BOOLEAN := (
    OLD.agent_referral_locked = TRUE
    OR COALESCE(OLD.agent_id, '') <> ''
    OR (COALESCE(OLD.agent_name, '') <> '' AND OLD.agent_name !~ '^OTA\s*-')
  );
BEGIN
  IF v_old_locked THEN
    IF COALESCE(OLD.agent_id, '') <> '' AND COALESCE(NEW.agent_id, '') <> OLD.agent_id THEN
      RAISE EXCEPTION 'agent_id cannot be changed or removed once attributed to a referring agent';
    END IF;
    IF COALESCE(OLD.agent_name, '') <> '' AND OLD.agent_name !~ '^OTA\s*-' AND COALESCE(NEW.agent_name, '') <> OLD.agent_name THEN
      RAISE EXCEPTION 'agent_name cannot be changed or removed once attributed to a referring agent';
    END IF;
    IF NEW.is_walk_in = TRUE AND OLD.is_walk_in = FALSE THEN
      RAISE EXCEPTION 'An agent-referred booking cannot be converted to Walk-In';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_bookings_agent_referral_lock
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.enforce_booking_agent_referral_lock();

CREATE TABLE IF NOT EXISTS public.crm_deals (
  id                  TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title               TEXT NOT NULL,
  company_name        TEXT NOT NULL DEFAULT '',
  contact_person      TEXT NOT NULL DEFAULT '',
  contact_email       TEXT NOT NULL DEFAULT '',
  pax_count           INTEGER NOT NULL DEFAULT 1,
  estimated_value_idr BIGINT NOT NULL DEFAULT 0,
  stage               TEXT NOT NULL DEFAULT 'Inquiry'
                      CHECK (stage IN ('Inquiry', 'Custom Quote', 'Deposit Paid', 'Confirmed', 'Completed')),
  expected_date       TEXT,
  tour_title          TEXT,
  is_user_created     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_crm_deals_updated_at
  BEFORE UPDATE ON public.crm_deals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.crm_automations (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name       TEXT NOT NULL,
  trigger    TEXT NOT NULL DEFAULT '',
  is_active  BOOLEAN NOT NULL DEFAULT FALSE,
  config     JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.waivers (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  booking_id    TEXT REFERENCES public.bookings(id) ON DELETE SET NULL,
  guest_name    TEXT NOT NULL,
  email         TEXT DEFAULT '',
  pax_count     INTEGER NOT NULL DEFAULT 1,
  tour_title    TEXT DEFAULT '',
  rfid_uid      TEXT,
  wallet_top_up BIGINT NOT NULL DEFAULT 0,
  upsell_addons JSONB NOT NULL DEFAULT '[]'::jsonb,
  signed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.inquiries (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id    TEXT,
  user_name  TEXT NOT NULL,
  user_email TEXT NOT NULL,
  user_phone TEXT,
  plan_title TEXT NOT NULL DEFAULT '',
  summary    TEXT NOT NULL DEFAULT '',
  itinerary  JSONB,
  form_data  JSONB,
  status     TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'followed_up', 'converted', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_inquiries_updated_at
  BEFORE UPDATE ON public.inquiries
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.saved_itineraries (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id    TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  plan_title TEXT NOT NULL CHECK (char_length(plan_title) <= 200),
  data       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  user_id    TEXT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  user_name  TEXT NOT NULL CHECK (char_length(user_name) <= 256),
  user_email TEXT NOT NULL CHECK (char_length(user_email) <= 256),
  subject    TEXT NOT NULL CHECK (char_length(subject) <= 500),
  category   TEXT NOT NULL CHECK (category IN ('Booking', 'Tour Details', 'Payment', 'Feedback', 'General Inquiry')),
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'replied', 'pending', 'closed')),
  type       TEXT NOT NULL DEFAULT 'web' CHECK (type = 'web'),
  messages   JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_support_tickets_updated_at
  BEFORE UPDATE ON public.support_tickets
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.whatsapp_chats (
  id           TEXT PRIMARY KEY,
  phone        TEXT NOT NULL,
  contact_name TEXT,
  last_message TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  metadata     JSONB DEFAULT '{}'::jsonb,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.whatsapp_messages (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  chat_id    TEXT NOT NULL REFERENCES public.whatsapp_chats(id) ON DELETE CASCADE,
  direction  TEXT NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound', 'outbound')),
  body       TEXT NOT NULL DEFAULT '',
  status     TEXT DEFAULT 'sent',
  metadata   JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_chat ON public.whatsapp_messages(chat_id, created_at DESC);

-- ============================================================================
-- 4. NFC / RFID WRISTBANDS, CASHLESS WALLET, POS & OTA CHANNELS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.rfid_band_inventory (
  id                TEXT PRIMARY KEY, -- Physical hardware serial / UID
  serial_number     TEXT NOT NULL UNIQUE,
  band_code         TEXT,
  status            TEXT NOT NULL DEFAULT 'ready'
                    CHECK (status IN ('ready', 'assigned', 'issued', 'in_use', 'returned', 'damaged', 'lost', 'retired')),
  active_booking_id TEXT REFERENCES public.bookings(id) ON DELETE SET NULL,
  last_guest_name   TEXT,
  usage_count       INTEGER NOT NULL DEFAULT 0,
  notes             TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_rfid_band_inventory_updated_at
  BEFORE UPDATE ON public.rfid_band_inventory
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.rfid_wristbands (
  id                     TEXT PRIMARY KEY, -- e.g. "rfid_{bookingId}" or "rfid_{bookingId}-A1"
  uid                    TEXT NOT NULL,
  band_code              TEXT,
  booking_id             TEXT REFERENCES public.bookings(id) ON DELETE SET NULL,
  band_booking_id        TEXT,
  band_suffix            TEXT,
  slot_index             INTEGER DEFAULT 0,
  slot_label             TEXT,
  guest_type             TEXT DEFAULT 'Adult',
  customer_id            TEXT,
  guest_name             TEXT NOT NULL DEFAULT '',
  guest_email            TEXT DEFAULT '',
  guest_phone            TEXT DEFAULT '',
  tour_title             TEXT DEFAULT '',
  booking_date           TEXT,
  locker_number          TEXT,
  wallet_balance_idr     BIGINT NOT NULL DEFAULT 0,
  points_balance         INTEGER NOT NULL DEFAULT 0,
  package_points         INTEGER NOT NULL DEFAULT 0,
  entitlements           JSONB NOT NULL DEFAULT '[]'::jsonb,
  redeemed_entitlements  JSONB NOT NULL DEFAULT '[]'::jsonb,
  has_any_redemption     BOOLEAN NOT NULL DEFAULT FALSE,
  redeemed               BOOLEAN NOT NULL DEFAULT FALSE,
  status                 TEXT NOT NULL DEFAULT 'active'
                         CHECK (status IN ('pending_topup', 'preloaded', 'issued', 'active', 'returned', 'refunded', 'cleared', 'blocked')),
  rfid_write_method      TEXT,
  written_at             TIMESTAMPTZ,
  history                JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rfid_wristbands_uid ON public.rfid_wristbands(uid);
CREATE INDEX IF NOT EXISTS idx_rfid_wristbands_booking ON public.rfid_wristbands(booking_id);
CREATE INDEX IF NOT EXISTS idx_rfid_wristbands_band_booking ON public.rfid_wristbands(band_booking_id);

CREATE TRIGGER trg_rfid_wristbands_updated_at
  BEFORE UPDATE ON public.rfid_wristbands
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.rfid_logs (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  uid           TEXT NOT NULL,
  customer_id   TEXT,
  booking_id    TEXT,
  guest_name    TEXT,
  checkpoint    TEXT NOT NULL DEFAULT 'Station',
  action_type   TEXT NOT NULL,
  amount_delta  BIGINT NOT NULL DEFAULT 0,
  balance_after BIGINT NOT NULL DEFAULT 0,
  result        TEXT NOT NULL DEFAULT 'APPROVED',
  staff_name    TEXT,
  remarks       TEXT,
  timestamp     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rfid_logs_uid ON public.rfid_logs(uid, created_at DESC);

CREATE TABLE IF NOT EXISTS public.nfc_transactions (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  date_time      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  category       TEXT NOT NULL
                 CHECK (category IN ('GT_CODE_TOPUP', 'MANUAL_TOPUP', 'DEDUCT', 'REFUND', 'WITHDRAWAL', 'RESET', 'PURCHASE', 'REDEEM')),
  gt_code        TEXT DEFAULT '',
  phone          TEXT DEFAULT '',
  nfc_card_id    TEXT NOT NULL,
  booking_id     TEXT,
  band_booking_id TEXT,
  merchant       TEXT DEFAULT '',
  points         INTEGER NOT NULL DEFAULT 0,
  points_after   INTEGER NOT NULL DEFAULT 0,
  amount_idr     BIGINT NOT NULL DEFAULT 0,
  gt_ref_number  TEXT,
  status         TEXT NOT NULL DEFAULT 'SUCCESSFUL' CHECK (status IN ('ISSUED', 'SUCCESSFUL', 'FAILED')),
  remarks        TEXT DEFAULT '',
  staff_name     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nfc_tx_card ON public.nfc_transactions(nfc_card_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.pos_items (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name              TEXT NOT NULL,
  category          TEXT NOT NULL DEFAULT 'General',
  price_idr         BIGINT NOT NULL DEFAULT 0,
  cogs_idr          BIGINT NOT NULL DEFAULT 0,
  stock_count       INTEGER,
  source_collection TEXT,
  source_id         TEXT,
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.pos_orders (
  id                TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  order_number      TEXT,
  booking_id        TEXT REFERENCES public.bookings(id) ON DELETE SET NULL,
  customer_id       TEXT,
  guest_name        TEXT NOT NULL DEFAULT 'Walk-In Guest',
  guest_email       TEXT,
  guest_phone       TEXT,
  items             JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal_idr      BIGINT NOT NULL DEFAULT 0,
  tax_idr           BIGINT NOT NULL DEFAULT 0,
  total_idr         BIGINT NOT NULL DEFAULT 0,
  cogs_idr          BIGINT NOT NULL DEFAULT 0,
  payment_method    TEXT NOT NULL DEFAULT 'Cash',
  rfid_uid          TEXT,
  agent_id          TEXT,
  agent_name        TEXT,
  status            TEXT NOT NULL DEFAULT 'paid',
  cashier_name      TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pos_orders_created_at ON public.pos_orders(created_at DESC);

CREATE TABLE IF NOT EXISTS public.ota_channels (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name        TEXT NOT NULL,
  provider    TEXT NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  config      JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_sync_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.ota_sync_logs (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  channel_id    TEXT REFERENCES public.ota_channels(id) ON DELETE SET NULL,
  provider      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'success',
  records_count INTEGER NOT NULL DEFAULT 0,
  summary       TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 5. ACCOUNTING, DOUBLE-ENTRY LEDGER, COGS, CASHLESS FLOAT & PAYOUTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.accounting_accounts (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  bank_name      TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  type           TEXT NOT NULL CHECK (type IN ('Bank', 'Cash', 'Prepaid Float', 'Clearing')),
  currency       TEXT NOT NULL DEFAULT 'IDR' CHECK (currency IN ('IDR', 'USD')),
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.accounting_items (
  id                TEXT PRIMARY KEY,
  code              TEXT NOT NULL DEFAULT '',
  name              TEXT NOT NULL,
  category          TEXT NOT NULL DEFAULT 'Tour Package',
  sale_price_idr    BIGINT NOT NULL DEFAULT 0,
  sale_price_usd    NUMERIC(14,2) NOT NULL DEFAULT 0,
  purchase_price_idr BIGINT NOT NULL DEFAULT 0, -- Unit COGS in IDR
  tax_rate_percent  NUMERIC(5,2) NOT NULL DEFAULT 0,
  sales_count       INTEGER NOT NULL DEFAULT 0,
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  description       TEXT,
  source_collection TEXT,
  source_id         TEXT,
  stock_count       INTEGER,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_accounting_items_updated_at
  BEFORE UPDATE ON public.accounting_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.accounting_entries (
  id                    TEXT PRIMARY KEY, -- Deterministic idempotent ID (e.g. je_redeem_{bandBookingId})
  booking_id            TEXT,
  band_booking_id       TEXT,
  customer_id           TEXT,
  customer_name         TEXT,
  date                  TEXT NOT NULL,
  description           TEXT NOT NULL DEFAULT '',
  type                  TEXT DEFAULT 'revenue_recognition',
  gross_amount_idr      BIGINT NOT NULL DEFAULT 0,
  commission_percent    NUMERIC(5,2) DEFAULT 0,
  commission_amount_idr BIGINT NOT NULL DEFAULT 0,
  cogs_amount_idr       BIGINT NOT NULL DEFAULT 0,
  net_amount_idr        BIGINT NOT NULL DEFAULT 0,
  agent_id              TEXT,
  agent_name            TEXT,
  is_walk_in            BOOLEAN NOT NULL DEFAULT FALSE,
  payment_method        TEXT,
  status                TEXT NOT NULL DEFAULT 'posted',
  lines                 JSONB NOT NULL DEFAULT '[]'::jsonb, -- Balanced debit/credit double-entry lines
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_accounting_entries_booking ON public.accounting_entries(booking_id);
CREATE INDEX IF NOT EXISTS idx_accounting_entries_date ON public.accounting_entries(date DESC);

CREATE TABLE IF NOT EXISTS public.accounting_transactions (
  id                    TEXT PRIMARY KEY,
  date                  TEXT NOT NULL,
  account               TEXT NOT NULL,
  category              TEXT NOT NULL DEFAULT '',
  description           TEXT NOT NULL DEFAULT '',
  reference             TEXT NOT NULL DEFAULT '',
  type                  TEXT NOT NULL CHECK (type IN ('incoming', 'outgoing')),
  amount_idr            BIGINT NOT NULL DEFAULT 0,
  gross_amount_idr      BIGINT DEFAULT 0,
  commission_percent    NUMERIC(5,2) DEFAULT 0,
  commission_amount_idr BIGINT DEFAULT 0,
  booking_id            TEXT,
  customer_id           TEXT,
  agent_id              TEXT,
  agent_name            TEXT,
  status                TEXT NOT NULL DEFAULT 'reconciled' CHECK (status IN ('reconciled', 'pending')),
  source_module         TEXT DEFAULT 'Booking'
                        CHECK (source_module IN ('Booking', 'RFID_Wallet', 'Manual_Bill', 'POS', 'Commission_Settlement')),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_accounting_tx_date ON public.accounting_transactions(date DESC);
CREATE INDEX IF NOT EXISTS idx_accounting_tx_account ON public.accounting_transactions(account);
CREATE INDEX IF NOT EXISTS idx_accounting_tx_booking ON public.accounting_transactions(booking_id);

CREATE TABLE IF NOT EXISTS public.accounting_bills (
  id                 TEXT PRIMARY KEY,
  bill_number        TEXT NOT NULL,
  vendor_name        TEXT NOT NULL,
  vendor_category    TEXT NOT NULL DEFAULT 'General & Administrative',
  date               TEXT NOT NULL,
  due_date           TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('paid', 'open', 'overdue')),
  description        TEXT NOT NULL DEFAULT '',
  amount_idr         BIGINT NOT NULL DEFAULT 0,
  paid_amount_idr    BIGINT NOT NULL DEFAULT 0,
  booking_id         TEXT,
  band_booking_id    TEXT,
  customer_id        TEXT,
  agent_id           TEXT,
  commission_percent NUMERIC(5,2),
  gross_booking_idr  BIGINT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_accounting_bills_status ON public.accounting_bills(status);
CREATE INDEX IF NOT EXISTS idx_accounting_bills_agent ON public.accounting_bills(agent_id);

CREATE TRIGGER trg_accounting_bills_updated_at
  BEFORE UPDATE ON public.accounting_bills
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.payouts (
  id               TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  supplier_id      TEXT,
  supplier_name    TEXT,
  agent_id         TEXT,
  agent_name       TEXT,
  recipient_type   TEXT NOT NULL DEFAULT 'supplier' CHECK (recipient_type IN ('supplier', 'agent')),
  amount           NUMERIC(14,2) NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'IDR',
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'cancelled')),
  payout_method    JSONB NOT NULL DEFAULT '{}'::jsonb,
  booking_ids      JSONB NOT NULL DEFAULT '[]'::jsonb,
  band_booking_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  bill_ids         JSONB NOT NULL DEFAULT '[]'::jsonb,
  reference_number TEXT,
  notes            TEXT,
  processed_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payouts_supplier ON public.payouts(supplier_id);
CREATE INDEX IF NOT EXISTS idx_payouts_agent ON public.payouts(agent_id);

CREATE TRIGGER trg_payouts_updated_at
  BEFORE UPDATE ON public.payouts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.budgets (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  period      TEXT NOT NULL, -- YYYY-MM
  category    TEXT NOT NULL,
  limit_idr   BIGINT NOT NULL DEFAULT 0,
  notes       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 6. CONTENT, REVIEWS, SEO, ANALYTICS & MEDIA UPLOADS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.reviews (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tour_id     TEXT REFERENCES public.tours(id) ON DELETE CASCADE,
  tour_title  TEXT,
  user_id     TEXT NOT NULL,
  user_name   TEXT NOT NULL,
  user_photo  TEXT,
  nationality TEXT,
  tour_date   TEXT,
  rating      INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
  title       TEXT,
  comment     TEXT NOT NULL CHECK (char_length(comment) <= 1000),
  image       TEXT,
  images      JSONB NOT NULL DEFAULT '[]'::jsonb,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reviews_tour ON public.reviews(tour_id, status);

CREATE TABLE IF NOT EXISTS public.posts (
  id             TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title          TEXT NOT NULL,
  slug           TEXT NOT NULL UNIQUE,
  content        TEXT NOT NULL DEFAULT '',
  excerpt        TEXT NOT NULL DEFAULT '',
  featured_image TEXT DEFAULT '',
  category       TEXT DEFAULT '',
  tags           JSONB NOT NULL DEFAULT '[]'::jsonb,
  author         TEXT DEFAULT '',
  seo            JSONB DEFAULT '{}'::jsonb,
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_posts_updated_at
  BEFORE UPDATE ON public.posts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.pages (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title      TEXT NOT NULL,
  slug       TEXT NOT NULL UNIQUE,
  content    TEXT NOT NULL DEFAULT '',
  seo        JSONB DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_pages_updated_at
  BEFORE UPDATE ON public.pages
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.popups (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title         TEXT NOT NULL,
  content       TEXT NOT NULL DEFAULT '',
  image_url     TEXT,
  cta_text      TEXT,
  cta_link      TEXT,
  is_active     BOOLEAN NOT NULL DEFAULT FALSE,
  display_delay INTEGER NOT NULL DEFAULT 3000,
  type          TEXT NOT NULL DEFAULT 'promotion' CHECK (type IN ('newsletter', 'promotion', 'info')),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.ai_faqs (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  question      TEXT NOT NULL CHECK (char_length(question) > 0 AND char_length(question) <= 500),
  answer        TEXT NOT NULL CHECK (char_length(answer) > 0 AND char_length(answer) <= 10000),
  category      TEXT NOT NULL CHECK (char_length(category) > 0 AND char_length(category) <= 100),
  is_published  BOOLEAN NOT NULL DEFAULT TRUE,
  views         INTEGER NOT NULL DEFAULT 0,
  helpful_count INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.ai_tips (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  title        TEXT NOT NULL CHECK (char_length(title) > 0 AND char_length(title) <= 500),
  content      TEXT NOT NULL CHECK (char_length(content) > 0 AND char_length(content) <= 10000),
  category     TEXT NOT NULL CHECK (char_length(category) > 0 AND char_length(category) <= 100),
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.analytics_pageviews (
  id         TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  path       TEXT NOT NULL,
  referrer   TEXT,
  user_agent TEXT,
  session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.uploads (
  id           TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  bucket       TEXT NOT NULL DEFAULT 'media',
  storage_path TEXT NOT NULL,
  public_url   TEXT,
  file_name    TEXT NOT NULL,
  mime_type    TEXT,
  size_bytes   BIGINT DEFAULT 0,
  uploaded_by  TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- 7. ATOMIC POSTGRES RPC FUNCTIONS (INVENTORY, FAQ COUNTERS, GUEST LOOKUP)
-- ============================================================================

-- Concurrency-safe seat reservation for Tours / Activities / Meals
CREATE OR REPLACE FUNCTION public.reserve_inventory_seats(
  p_tour_id      TEXT,
  p_date         TEXT,
  p_time_slot    TEXT,
  p_seats        INTEGER,
  p_max_capacity INTEGER DEFAULT 50
)
RETURNS public.inventory
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id  TEXT := p_tour_id || '_' || p_date || '_' || COALESCE(NULLIF(p_time_slot, ''), 'daily');
  v_row public.inventory;
BEGIN
  IF p_seats <= 0 THEN
    RAISE EXCEPTION 'Seats to reserve must be positive';
  END IF;

  INSERT INTO public.inventory (id, tour_id, date, time_slot, booked_count, max_capacity)
  VALUES (v_id, p_tour_id, p_date, COALESCE(NULLIF(p_time_slot, ''), 'daily'), p_seats, GREATEST(p_max_capacity, p_seats))
  ON CONFLICT (id) DO UPDATE
  SET
    booked_count = public.inventory.booked_count + p_seats,
    max_capacity = GREATEST(public.inventory.max_capacity, p_max_capacity),
    updated_at   = NOW()
  WHERE public.inventory.booked_count + p_seats <= GREATEST(public.inventory.max_capacity, p_max_capacity)
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Insufficient seat capacity for % on % (%)', p_tour_id, p_date, p_time_slot;
  END IF;

  RETURN v_row;
END;
$$;

-- Concurrency-safe seat release on booking cancellation (staff or backend service_role only)
CREATE OR REPLACE FUNCTION public.release_inventory_seats(
  p_tour_id   TEXT,
  p_date      TEXT,
  p_time_slot TEXT,
  p_seats     INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_id TEXT := p_tour_id || '_' || p_date || '_' || COALESCE(NULLIF(p_time_slot, ''), 'daily');
BEGIN
  IF auth.role() <> 'service_role' AND NOT EXISTS (
    SELECT 1 FROM public.users
    WHERE (auth_user_id = auth.uid() OR id = auth.uid()::text)
      AND role IN ('boss', 'admin', 'manager', 'reservation', 'field', 'accounting', 'tour_operation')
  ) THEN
    RAISE EXCEPTION 'Unauthorized: only staff or server may release reserved seats';
  END IF;

  IF p_seats <= 0 THEN RETURN; END IF;
  UPDATE public.inventory
  SET booked_count = GREATEST(0, booked_count - p_seats), updated_at = NOW()
  WHERE id = v_id;
END;
$$;

-- Safe public counter increment for AI FAQs without granting public UPDATE
CREATE OR REPLACE FUNCTION public.increment_ai_faq_counter(
  p_faq_id TEXT,
  p_field  TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_field = 'views' THEN
    UPDATE public.ai_faqs SET views = views + 1 WHERE id = p_faq_id AND is_published = TRUE;
  ELSIF p_field = 'helpful_count' THEN
    UPDATE public.ai_faqs SET helpful_count = helpful_count + 1 WHERE id = p_faq_id AND is_published = TRUE;
  ELSE
    RAISE EXCEPTION 'Invalid counter field';
  END IF;
END;
$$;

-- Safe guest booking voucher lookup (requires BOTH booking ID and matching email)
CREATE OR REPLACE FUNCTION public.lookup_guest_booking(
  p_booking_id TEXT,
  p_email      TEXT
)
RETURNS SETOF public.bookings
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT *
  FROM public.bookings
  WHERE id = p_booking_id
    AND LOWER(COALESCE(customer_data ->> 'email', '')) = LOWER(TRIM(p_email))
  LIMIT 1;
$$;

-- ============================================================================
-- 8. SUPABASE STORAGE BUCKETS
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('media',    'media',    TRUE,  10485760, ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml']),
  ('vouchers', 'vouchers', FALSE, 10485760, ARRAY['application/pdf', 'image/png']),
  ('waivers',  'waivers',  FALSE,  5242880, ARRAY['image/png', 'application/pdf'])
ON CONFLICT (id) DO NOTHING;
