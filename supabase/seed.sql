-- ============================================================================
-- Caspla Bali / Bali Adventours — Fresh Supabase Bootstrap Seed
-- Run AFTER 0001_initial_schema.sql and 0002_rls_policies.sql
-- Contains default system settings, commission tiers, and accounting clearing
-- accounts only (no migrated Firebase data).
-- ============================================================================

-- 1. Default Accounting Bank, Cash, Prepaid Float & Clearing Accounts
INSERT INTO public.accounting_accounts (id, name, bank_name, account_number, type, currency, is_active)
VALUES
  ('acc_bank_bca',       'Bank Transfer / BCA Corporate', 'Bank Central Asia (BCA)', 'BCA-OPS-001',   'Bank',          'IDR', TRUE),
  ('acc_cash_desk',      'Cash on Hand / Counter Desk',   'Caspla Pier & Basecamp',  'CASH-DESK-01',  'Cash',          'IDR', TRUE),
  ('acc_card_qris',      'Card / EDC / QRIS Settlement',  'Merchant Acquirer',       'EDC-QRIS-01',   'Clearing',      'IDR', TRUE),
  ('acc_ota_clearing',   'OTA & Online Gateway Clearing', 'Klook / Viator / GYG',    'OTA-CLR-01',    'Clearing',      'IDR', TRUE),
  ('acc_cashless_float', 'RFID Wristband Cashless Float', 'Guest Prepaid Liability', 'NFC-FLOAT-01',  'Prepaid Float', 'IDR', TRUE)
ON CONFLICT (id) DO NOTHING;

-- 2. Default Public Site Settings & Plugin / Commission Tier Configs
INSERT INTO public.settings (id, is_public, data)
VALUES
  (
    'site',
    TRUE,
    '{
      "siteName": "Caspla Bali Group",
      "siteDescription": "Nusa Penida & Bali Tours, Fastboat, Watersports & Beach Club",
      "currency": "IDR",
      "language": "en",
      "primaryColor": "#0F172A",
      "secondaryColor": "#C2410C",
      "bodyFont": "DM Sans",
      "headingFont": "DM Sans",
      "enabledPaymentMethods": ["Cash", "Card / EDC", "QRIS", "Bank Transfer", "PayPal"]
    }'::jsonb
  ),
  (
    'plugins',
    FALSE,
    '{
      "accounting": true,
      "crm": true,
      "pos": true,
      "kiosk": true,
      "nfc": true,
      "ota": true
    }'::jsonb
  ),
  (
    'commission_tiers',
    FALSE,
    '{
      "tiers": [
        { "id": "bronze",   "name": "Bronze Partner",   "minBookings": 0,  "minRevenueIDR": 0,        "percentageRate": 10, "fixedPerProductIDR": 100000 },
        { "id": "silver",   "name": "Silver Partner",   "minBookings": 10, "minRevenueIDR": 15000000, "percentageRate": 15, "fixedPerProductIDR": 150000 },
        { "id": "gold",     "name": "Gold Partner",     "minBookings": 25, "minRevenueIDR": 40000000, "percentageRate": 18, "fixedPerProductIDR": 200000 },
        { "id": "platinum", "name": "Platinum Partner", "minBookings": 50, "minRevenueIDR": 90000000, "percentageRate": 20, "fixedPerProductIDR": 250000 }
      ]
    }'::jsonb
  )
ON CONFLICT (id) DO NOTHING;

-- 3. Default Communication Settings Placeholder
INSERT INTO public.communication_settings (id, data)
VALUES (
  'settings',
  '{
    "emailProvider": "resend",
    "senderEmail": "",
    "senderName": "Caspla Bali Group",
    "whatsappEnabled": false
  }'::jsonb
)
ON CONFLICT (id) DO NOTHING;
