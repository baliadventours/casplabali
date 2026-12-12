-- ============================================================================
-- Caspla Bali / Bali Adventours — Supabase Row Level Security (RLS) Policies
-- Migration: 0002_rls_policies.sql
-- Purpose:   Translates and hardens the 6-role RBAC governance model from
--            firestore.rules into PostgreSQL RLS + Storage policies + Realtime.
-- Roles:     boss / admin, manager, reservation, field, accounting,
--            tour_operation, supplier, agent, customer
-- ============================================================================

-- ============================================================================
-- 1. SECURITY DEFINER RBAC HELPER FUNCTIONS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.current_jwt_email()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
  SELECT LOWER(COALESCE(auth.jwt() ->> 'email', ''));
$$;

CREATE OR REPLACE FUNCTION public.is_bootstrap_boss_email()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
  SELECT public.current_jwt_email() IN (
    'baliadventours@gmail.com',
    'admin@tripbone.com',
    'kuotabox@gmail.com'
  );
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT COALESCE(
    (SELECT role FROM public.users WHERE auth_user_id = auth.uid() OR id = auth.uid()::text LIMIT 1),
    CASE WHEN public.is_bootstrap_boss_email() THEN 'boss' ELSE '' END
  );
$$;

CREATE OR REPLACE FUNCTION public.is_boss()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.is_bootstrap_boss_email()
    OR public.current_user_role() IN ('boss', 'admin')
  );
$$;

CREATE OR REPLACE FUNCTION public.is_manager()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT auth.uid() IS NOT NULL AND public.current_user_role() = 'manager';
$$;

CREATE OR REPLACE FUNCTION public.is_manager_or_boss()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT public.is_boss() OR public.is_manager();
$$;

CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT public.is_manager_or_boss()
    OR public.current_user_role() IN ('reservation', 'field', 'accounting', 'tour_operation');
$$;

CREATE OR REPLACE FUNCTION public.is_supplier()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT auth.uid() IS NOT NULL AND public.current_user_role() = 'supplier';
$$;

CREATE OR REPLACE FUNCTION public.is_agent()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT auth.uid() IS NOT NULL AND public.current_user_role() = 'agent';
$$;

-- Prevent self-escalation of role or email on public.users by non-Boss/non-Manager
CREATE OR REPLACE FUNCTION public.guard_user_role_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  -- Allow service_role (backend server) and Boss full control
  IF auth.role() = 'service_role' OR public.is_boss() THEN
    RETURN NEW;
  END IF;

  -- Manager can edit non-Boss users, but cannot promote to boss/admin or edit existing boss/admin
  IF public.is_manager() THEN
    IF OLD.role IN ('boss', 'admin') OR NEW.role IN ('boss', 'admin') THEN
      RAISE EXCEPTION 'Managers cannot modify Boss/Admin accounts or assign Boss/Admin roles';
    END IF;
    RETURN NEW;
  END IF;

  -- Regular users updating their own profile cannot alter role, status, or email
  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Only administrators may change account role, email, or status';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_guard_role ON public.users;
CREATE TRIGGER trg_users_guard_role
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.guard_user_role_mutation();

-- ============================================================================
-- 2. ENABLE RLS ON EVERY TABLE (DEFAULT DENY)
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
  all_tables TEXT[] := ARRAY[
    'users', 'system_logs', 'delete_requests', 'settings', 'communication_settings', 'email_logs',
    'categories', 'tour_types', 'location_meta', 'tour_labels', 'global_add_ons', 'global_transports', 'urgency_points',
    'tours', 'activities', 'meals', 'rentals', 'merchandise', 'inventory', 'guides', 'coupons',
    'agents', 'crm_contacts', 'bookings', 'crm_deals', 'crm_automations', 'waivers', 'inquiries',
    'saved_itineraries', 'support_tickets', 'whatsapp_chats', 'whatsapp_messages',
    'rfid_band_inventory', 'rfid_wristbands', 'rfid_logs', 'nfc_transactions',
    'pos_items', 'pos_orders', 'ota_channels', 'ota_sync_logs',
    'accounting_accounts', 'accounting_items', 'accounting_entries', 'accounting_transactions',
    'accounting_bills', 'payouts', 'budgets',
    'reviews', 'posts', 'pages', 'popups', 'ai_faqs', 'ai_tips', 'analytics_pageviews', 'uploads'
  ];
BEGIN
  FOREACH tbl IN ARRAY all_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
  END LOOP;
END $$;

-- ============================================================================
-- 3. IDENTITY & GOVERNANCE POLICIES
-- ============================================================================

-- USERS
CREATE POLICY users_select ON public.users
  FOR SELECT USING (
    public.is_staff()
    OR id = auth.uid()::text
    OR auth_user_id = auth.uid()
    OR role IN ('supplier', 'agent')
  );

CREATE POLICY users_insert ON public.users
  FOR INSERT WITH CHECK (
    public.is_boss()
    OR (auth.uid() IS NOT NULL AND id = auth.uid()::text AND role = 'customer')
  );

CREATE POLICY users_update ON public.users
  FOR UPDATE USING (
    public.is_boss()
    OR (public.is_manager() AND role NOT IN ('boss', 'admin'))
    OR id = auth.uid()::text
    OR auth_user_id = auth.uid()
  )
  WITH CHECK (
    public.is_boss()
    OR (public.is_manager() AND role NOT IN ('boss', 'admin'))
    OR id = auth.uid()::text
    OR auth_user_id = auth.uid()
  );

CREATE POLICY users_delete ON public.users
  FOR DELETE USING (
    public.is_boss()
    OR (public.is_manager() AND role NOT IN ('boss', 'admin'))
  );

-- SYSTEM LOGS (Append-only; readable strictly by Manager & Boss)
CREATE POLICY system_logs_select ON public.system_logs
  FOR SELECT USING (public.is_manager_or_boss());

CREATE POLICY system_logs_insert ON public.system_logs
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);

-- DELETE REQUESTS (Staff can read & submit; only Manager/Boss approve/delete)
CREATE POLICY delete_requests_select ON public.delete_requests
  FOR SELECT USING (public.is_staff());

CREATE POLICY delete_requests_insert ON public.delete_requests
  FOR INSERT WITH CHECK (public.is_staff());

CREATE POLICY delete_requests_update ON public.delete_requests
  FOR UPDATE USING (public.is_manager_or_boss());

CREATE POLICY delete_requests_delete ON public.delete_requests
  FOR DELETE USING (public.is_manager_or_boss());

-- SETTINGS (Public keys readable by all; private keys staff-only; write Manager/Boss)
CREATE POLICY settings_select ON public.settings
  FOR SELECT USING (is_public = TRUE OR public.is_staff());

CREATE POLICY settings_write ON public.settings
  FOR ALL USING (public.is_manager_or_boss())
  WITH CHECK (public.is_manager_or_boss());

-- COMMUNICATION SETTINGS (Contains API tokens — strictly staff read, Manager/Boss write)
CREATE POLICY comm_settings_select ON public.communication_settings
  FOR SELECT USING (public.is_staff());

CREATE POLICY comm_settings_write ON public.communication_settings
  FOR ALL USING (public.is_manager_or_boss())
  WITH CHECK (public.is_manager_or_boss());

-- EMAIL LOGS (Manager/Boss read & manage; authenticated/service insert)
CREATE POLICY email_logs_select ON public.email_logs
  FOR SELECT USING (public.is_manager_or_boss());

CREATE POLICY email_logs_insert ON public.email_logs
  FOR INSERT WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY email_logs_manage ON public.email_logs
  FOR DELETE USING (public.is_manager_or_boss());

-- ============================================================================
-- 4. PUBLIC CATALOG & OPERATIONAL PRODUCTS
--    Public read | Staff create/update | Manager/Boss delete
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
  catalog_tables TEXT[] := ARRAY[
    'categories', 'tour_types', 'location_meta', 'tour_labels',
    'global_add_ons', 'global_transports', 'urgency_points',
    'activities', 'meals', 'rentals', 'merchandise', 'coupons', 'posts', 'pages'
  ];
BEGIN
  FOREACH tbl IN ARRAY catalog_tables LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (true);', tbl || '_select', tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (public.is_staff());', tbl || '_insert', tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (public.is_staff()) WITH CHECK (public.is_staff());', tbl || '_update', tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (public.is_manager_or_boss());', tbl || '_delete', tbl);
  END LOOP;
END $$;

-- TOURS (Public read; Staff or Supplier own-pending create/update; Manager/Boss or Supplier own delete)
CREATE POLICY tours_select ON public.tours
  FOR SELECT USING (status = 'published' OR public.is_staff() OR (public.is_supplier() AND supplier_id = auth.uid()::text));

CREATE POLICY tours_insert ON public.tours
  FOR INSERT WITH CHECK (
    public.is_staff()
    OR (public.is_supplier() AND supplier_id = auth.uid()::text AND status = 'pending')
  );

CREATE POLICY tours_update ON public.tours
  FOR UPDATE USING (
    public.is_staff()
    OR (public.is_supplier() AND supplier_id = auth.uid()::text)
  )
  WITH CHECK (
    public.is_staff()
    OR (public.is_supplier() AND supplier_id = auth.uid()::text AND status IN ('pending', 'draft'))
  );

CREATE POLICY tours_delete ON public.tours
  FOR DELETE USING (
    public.is_manager_or_boss()
    OR (public.is_supplier() AND supplier_id = auth.uid()::text)
  );

-- GUIDES (Public read; Staff or own Supplier write; Manager/Boss or own Supplier delete)
CREATE POLICY guides_select ON public.guides
  FOR SELECT USING (TRUE);

CREATE POLICY guides_insert ON public.guides
  FOR INSERT WITH CHECK (public.is_staff() OR (public.is_supplier() AND supplier_id = auth.uid()::text));

CREATE POLICY guides_update ON public.guides
  FOR UPDATE USING (public.is_staff() OR (public.is_supplier() AND supplier_id = auth.uid()::text));

CREATE POLICY guides_delete ON public.guides
  FOR DELETE USING (public.is_manager_or_boss() OR (public.is_supplier() AND supplier_id = auth.uid()::text));

-- INVENTORY (Public read availability; Staff write; guest checkout uses reserve_inventory_seats RPC)
CREATE POLICY inventory_select ON public.inventory
  FOR SELECT USING (TRUE);

CREATE POLICY inventory_insert ON public.inventory
  FOR INSERT WITH CHECK (public.is_staff());

CREATE POLICY inventory_update ON public.inventory
  FOR UPDATE USING (public.is_staff());

CREATE POLICY inventory_delete ON public.inventory
  FOR DELETE USING (public.is_manager_or_boss());

-- POPUPS (Public read active; Manager/Boss write)
CREATE POLICY popups_select ON public.popups
  FOR SELECT USING (is_active = TRUE OR public.is_staff());

CREATE POLICY popups_write ON public.popups
  FOR ALL USING (public.is_manager_or_boss())
  WITH CHECK (public.is_manager_or_boss());

-- AI FAQS & AI TIPS (Public read published; Staff create/update; Manager/Boss delete)
CREATE POLICY ai_faqs_select ON public.ai_faqs
  FOR SELECT USING (is_published = TRUE OR public.is_staff());
CREATE POLICY ai_faqs_insert ON public.ai_faqs
  FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY ai_faqs_update ON public.ai_faqs
  FOR UPDATE USING (public.is_staff());
CREATE POLICY ai_faqs_delete ON public.ai_faqs
  FOR DELETE USING (public.is_manager_or_boss());

CREATE POLICY ai_tips_select ON public.ai_tips
  FOR SELECT USING (is_published = TRUE OR public.is_staff());
CREATE POLICY ai_tips_insert ON public.ai_tips
  FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY ai_tips_update ON public.ai_tips
  FOR UPDATE USING (public.is_staff());
CREATE POLICY ai_tips_delete ON public.ai_tips
  FOR DELETE USING (public.is_manager_or_boss());

-- REVIEWS
CREATE POLICY reviews_select ON public.reviews
  FOR SELECT USING (status = 'approved' OR public.is_staff() OR user_id = auth.uid()::text);

CREATE POLICY reviews_insert ON public.reviews
  FOR INSERT WITH CHECK (
    public.is_staff()
    OR (auth.uid() IS NOT NULL AND user_id = auth.uid()::text AND status = 'pending')
  );

CREATE POLICY reviews_update ON public.reviews
  FOR UPDATE USING (public.is_staff());

CREATE POLICY reviews_delete ON public.reviews
  FOR DELETE USING (public.is_manager_or_boss() OR user_id = auth.uid()::text);

-- ============================================================================
-- 5. BOOKINGS, CRM, AGENTS, WAIVERS, INQUIRIES & SUPPORT
-- ============================================================================

-- BOOKINGS
-- Guest checkout can INSERT a new booking (status pending/confirmed);
-- SELECT is restricted to staff, owning user, linked supplier, or linked agent
-- (anonymous guest voucher lookups use `lookup_guest_booking(id, email)` RPC).
CREATE POLICY bookings_select ON public.bookings
  FOR SELECT USING (
    public.is_staff()
    OR (auth.uid() IS NOT NULL AND (
      user_id = auth.uid()::text
      OR supplier_id = auth.uid()::text
      OR agent_id = auth.uid()::text
      OR LOWER(COALESCE(customer_data ->> 'email', '')) = public.current_jwt_email()
    ))
  );

CREATE POLICY bookings_insert ON public.bookings
  FOR INSERT WITH CHECK (
    public.is_staff()
    OR (
      status IN ('pending', 'review_required')
      AND payment_status = 'pending'
      AND (auth.uid() IS NULL OR user_id = auth.uid()::text OR user_id = 'anonymous')
    )
  );

-- Prevent non-staff users (customers/suppliers) from tampering with price, payment_status, or accounting fields
CREATE OR REPLACE FUNCTION public.guard_booking_non_staff_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF auth.role() = 'service_role' OR public.is_staff() THEN
    RETURN NEW;
  END IF;

  IF NEW.total_amount IS DISTINCT FROM OLD.total_amount
     OR NEW.payment_status IS DISTINCT FROM OLD.payment_status
     OR NEW.agent_commission_amount IS DISTINCT FROM OLD.agent_commission_amount
     OR NEW.net_amount IS DISTINCT FROM OLD.net_amount
     OR NEW.supplier_earnings IS DISTINCT FROM OLD.supplier_earnings
     OR NEW.accounting_synced IS DISTINCT FROM OLD.accounting_synced
     OR NEW.accounting_revenue_recognized IS DISTINCT FROM OLD.accounting_revenue_recognized
     OR NEW.redeemed IS DISTINCT FROM OLD.redeemed
     OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Only staff or server may modify booking totals, payment status, or accounting fields';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_guard_non_staff ON public.bookings;
CREATE TRIGGER trg_bookings_guard_non_staff
  BEFORE UPDATE ON public.bookings
  FOR EACH ROW EXECUTE FUNCTION public.guard_booking_non_staff_mutation();

CREATE POLICY bookings_update ON public.bookings
  FOR UPDATE USING (
    public.is_staff()
    OR (auth.uid() IS NOT NULL AND (user_id = auth.uid()::text OR supplier_id = auth.uid()::text))
  )
  WITH CHECK (
    public.is_staff()
    OR (auth.uid() IS NOT NULL AND (user_id = auth.uid()::text OR supplier_id = auth.uid()::text))
  );

CREATE POLICY bookings_delete ON public.bookings
  FOR DELETE USING (public.is_manager_or_boss());

-- AGENTS
CREATE POLICY agents_select ON public.agents
  FOR SELECT USING (public.is_staff() OR (auth.uid() IS NOT NULL AND user_id = auth.uid()::text));
CREATE POLICY agents_insert ON public.agents
  FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY agents_update ON public.agents
  FOR UPDATE USING (public.is_staff());
CREATE POLICY agents_delete ON public.agents
  FOR DELETE USING (public.is_manager_or_boss());

-- CRM CONTACTS (Staff-managed; guest checkout upsert runs via server API route or staff)
CREATE POLICY crm_contacts_select ON public.crm_contacts
  FOR SELECT USING (public.is_staff());
CREATE POLICY crm_contacts_insert ON public.crm_contacts
  FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY crm_contacts_update ON public.crm_contacts
  FOR UPDATE USING (public.is_staff());
CREATE POLICY crm_contacts_delete ON public.crm_contacts
  FOR DELETE USING (public.is_manager_or_boss());

-- CRM DEALS & AUTOMATIONS
CREATE POLICY crm_deals_staff ON public.crm_deals
  FOR SELECT USING (public.is_staff());
CREATE POLICY crm_deals_insert ON public.crm_deals
  FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY crm_deals_update ON public.crm_deals
  FOR UPDATE USING (public.is_staff());
CREATE POLICY crm_deals_delete ON public.crm_deals
  FOR DELETE USING (public.is_manager_or_boss());

CREATE POLICY crm_automations_staff ON public.crm_automations
  FOR SELECT USING (public.is_staff());
CREATE POLICY crm_automations_insert ON public.crm_automations
  FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY crm_automations_update ON public.crm_automations
  FOR UPDATE USING (public.is_staff());
CREATE POLICY crm_automations_delete ON public.crm_automations
  FOR DELETE USING (public.is_manager_or_boss());

-- WAIVERS (Kiosk guest submit allowed; read/manage staff only)
CREATE POLICY waivers_select ON public.waivers
  FOR SELECT USING (public.is_staff());
CREATE POLICY waivers_insert ON public.waivers
  FOR INSERT WITH CHECK (TRUE);
CREATE POLICY waivers_manage ON public.waivers
  FOR UPDATE USING (public.is_manager_or_boss());
CREATE POLICY waivers_delete ON public.waivers
  FOR DELETE USING (public.is_manager_or_boss());

-- INQUIRIES (Public submit allowed; staff read/update; Manager/Boss delete)
CREATE POLICY inquiries_select ON public.inquiries
  FOR SELECT USING (public.is_staff() OR (auth.uid() IS NOT NULL AND user_id = auth.uid()::text));
CREATE POLICY inquiries_insert ON public.inquiries
  FOR INSERT WITH CHECK (TRUE);
CREATE POLICY inquiries_update ON public.inquiries
  FOR UPDATE USING (public.is_staff());
CREATE POLICY inquiries_delete ON public.inquiries
  FOR DELETE USING (public.is_manager_or_boss());

-- SAVED ITINERARIES
CREATE POLICY saved_itineraries_select ON public.saved_itineraries
  FOR SELECT USING (public.is_boss() OR user_id = auth.uid()::text);
CREATE POLICY saved_itineraries_insert ON public.saved_itineraries
  FOR INSERT WITH CHECK (public.is_boss() OR user_id = auth.uid()::text);
CREATE POLICY saved_itineraries_update ON public.saved_itineraries
  FOR UPDATE USING (public.is_boss() OR user_id = auth.uid()::text);
CREATE POLICY saved_itineraries_delete ON public.saved_itineraries
  FOR DELETE USING (public.is_boss() OR user_id = auth.uid()::text);

-- SUPPORT TICKETS
CREATE POLICY support_tickets_select ON public.support_tickets
  FOR SELECT USING (public.is_staff() OR user_id = auth.uid()::text);
CREATE POLICY support_tickets_insert ON public.support_tickets
  FOR INSERT WITH CHECK (public.is_boss() OR user_id = auth.uid()::text);
CREATE POLICY support_tickets_update ON public.support_tickets
  FOR UPDATE USING (public.is_staff() OR user_id = auth.uid()::text);
CREATE POLICY support_tickets_delete ON public.support_tickets
  FOR DELETE USING (public.is_manager_or_boss());

-- WHATSAPP CRM
CREATE POLICY whatsapp_chats_select ON public.whatsapp_chats FOR SELECT USING (public.is_staff());
CREATE POLICY whatsapp_chats_insert ON public.whatsapp_chats FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY whatsapp_chats_update ON public.whatsapp_chats FOR UPDATE USING (public.is_staff());
CREATE POLICY whatsapp_chats_delete ON public.whatsapp_chats FOR DELETE USING (public.is_manager_or_boss());

CREATE POLICY whatsapp_messages_select ON public.whatsapp_messages FOR SELECT USING (public.is_staff());
CREATE POLICY whatsapp_messages_insert ON public.whatsapp_messages FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY whatsapp_messages_update ON public.whatsapp_messages FOR UPDATE USING (public.is_staff());
CREATE POLICY whatsapp_messages_delete ON public.whatsapp_messages FOR DELETE USING (public.is_manager_or_boss());

-- ============================================================================
-- 6. NFC / RFID, POS, OTA & ACCOUNTING (STRICTLY STAFF READ/WRITE, MANAGER/BOSS DELETE)
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
  staff_tables TEXT[] := ARRAY[
    'rfid_band_inventory', 'rfid_wristbands', 'rfid_logs', 'nfc_transactions',
    'pos_items', 'pos_orders', 'ota_channels', 'ota_sync_logs',
    'accounting_accounts', 'accounting_items', 'accounting_entries',
    'accounting_transactions', 'accounting_bills', 'budgets'
  ];
BEGIN
  FOREACH tbl IN ARRAY staff_tables LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (public.is_staff());', tbl || '_select', tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (public.is_staff());', tbl || '_insert', tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (public.is_staff()) WITH CHECK (public.is_staff());', tbl || '_update', tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (public.is_manager_or_boss());', tbl || '_delete', tbl);
  END LOOP;
END $$;

-- PAYOUTS (Staff + linked Supplier/Agent read; Staff write; Boss-only delete)
CREATE POLICY payouts_select ON public.payouts
  FOR SELECT USING (
    public.is_staff()
    OR (auth.uid() IS NOT NULL AND (supplier_id = auth.uid()::text OR agent_id = auth.uid()::text))
  );
CREATE POLICY payouts_insert ON public.payouts FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY payouts_update ON public.payouts FOR UPDATE USING (public.is_staff());
CREATE POLICY payouts_delete ON public.payouts FOR DELETE USING (public.is_boss());

-- ANALYTICS PAGEVIEWS & UPLOADS
CREATE POLICY analytics_insert ON public.analytics_pageviews FOR INSERT WITH CHECK (TRUE);
CREATE POLICY analytics_manage ON public.analytics_pageviews FOR SELECT USING (public.is_manager_or_boss());
CREATE POLICY analytics_delete ON public.analytics_pageviews FOR DELETE USING (public.is_manager_or_boss());

CREATE POLICY uploads_select ON public.uploads FOR SELECT USING (bucket = 'media' OR public.is_staff());
CREATE POLICY uploads_insert ON public.uploads FOR INSERT WITH CHECK (public.is_staff());
CREATE POLICY uploads_delete ON public.uploads FOR DELETE USING (public.is_manager_or_boss());

-- ============================================================================
-- 7. SUPABASE STORAGE BUCKET POLICIES
-- ============================================================================

CREATE POLICY storage_media_public_read ON storage.objects
  FOR SELECT USING (bucket_id = 'media');

CREATE POLICY storage_media_staff_insert ON storage.objects
  FOR INSERT WITH CHECK (bucket_id = 'media' AND public.is_staff());

CREATE POLICY storage_media_staff_update ON storage.objects
  FOR UPDATE USING (bucket_id = 'media' AND public.is_staff());

CREATE POLICY storage_media_manager_delete ON storage.objects
  FOR DELETE USING (bucket_id = 'media' AND public.is_manager_or_boss());

CREATE POLICY storage_private_staff_read ON storage.objects
  FOR SELECT USING (bucket_id IN ('vouchers', 'waivers') AND public.is_staff());

CREATE POLICY storage_private_staff_write ON storage.objects
  FOR INSERT WITH CHECK (bucket_id IN ('vouchers', 'waivers') AND public.is_staff());

CREATE POLICY storage_private_manager_delete ON storage.objects
  FOR DELETE USING (bucket_id IN ('vouchers', 'waivers') AND public.is_manager_or_boss());

-- ============================================================================
-- 8. REALTIME SUBSCRIPTIONS (REPLACES FIRESTORE onSnapshot)
-- ============================================================================

DO $$
DECLARE
  tbl TEXT;
  rt_tables TEXT[] := ARRAY[
    'bookings', 'inventory', 'rfid_wristbands', 'rfid_logs', 'nfc_transactions',
    'pos_orders', 'accounting_entries', 'accounting_transactions', 'accounting_bills',
    'payouts', 'inquiries', 'whatsapp_chats', 'whatsapp_messages', 'delete_requests'
  ];
BEGIN
  FOREACH tbl IN ARRAY rt_tables LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', tbl);
    END IF;
  END LOOP;
END $$;
