export const APP_COLLECTIONS = [
  // Operations & Bookings
  'bookings',
  'inventory',
  'inquiries',
  'waivers',
  'supportTickets',
  'guides',
  'delete_requests',

  // NFC & POS
  'rfid_band_inventory',
  'rfid_wristbands',
  'rfid_logs',
  'nfc_tap_logs',
  'nfc_transactions',
  'caspla_nfc_transactions',
  'pos_items',
  'pos_orders',
  'pos_shifts',
  'restaurant_menus',
  'ingredients',

  // Finance & ERP Accounting
  'accounting_accounts',
  'accounting_bills',
  'accounting_budgets',
  'accounting_coa',
  'accounting_currencies',
  'accounting_docs',
  'accounting_entries',
  'accounting_inventory_items',
  'accounting_inventory_moves',
  'accounting_items',
  'accounting_journals',
  'accounting_settings',
  'accounting_tax_records',
  'accounting_transactions',
  'accounting_vouchers',
  'budgets',
  'erp_accounts',
  'erp_journals',
  'fixed_assets',
  'payouts',

  // CRM, Agents, OTA & Messaging
  'agents',
  'agent_payment_submissions',
  'crm_contacts',
  'crm_deals',
  'crm_automations',
  'ota_channels',
  'ota_sync_logs',
  'whatsapp_chats',
  'whatsapp_messages',
  'email_logs',

  // Catalog & Marketing Content
  'tours',
  'activities',
  'meals',
  'rentals',
  'merchandise',
  'product_bundles',
  'category_products',
  'categories',
  'tourTypes',
  'tourLabels',
  'locationMeta',
  'globalAddOns',
  'globalTransports',
  'urgencyPoints',
  'coupons',
  'reviews',
  'posts',
  'pages',
  'popups',
  'aiFaqs',
  'aiTips',

  // Users, Settings, Media & Governance
  'users',
  'saved_itineraries',
  'settings',
  'communicationSettings',
  'analytics_pageviews',
  'uploads',
  'system_logs',
] as const;

export type AppCollectionName = (typeof APP_COLLECTIONS)[number];

export const APP_COLLECTION_SET: ReadonlySet<string> = new Set<string>(APP_COLLECTIONS);

export const PUBLIC_READ_COLLECTIONS: ReadonlySet<string> = new Set([
  'tours',
  'activities',
  'meals',
  'rentals',
  'merchandise',
  'product_bundles',
  'category_products',
  'categories',
  'tourTypes',
  'tourLabels',
  'locationMeta',
  'globalAddOns',
  'globalTransports',
  'urgencyPoints',
  'reviews',
  'posts',
  'pages',
  'popups',
  'aiFaqs',
  'aiTips',
  'settings',
  'restaurant_menus',
  'pos_items',
  'inventory',
  'uploads',
]);

export const PUBLIC_SETTINGS_DOC_ALLOWLIST: ReadonlySet<string> = new Set([
  'general',
  'siteConfig',
  'payment',
  'plugins',
  'caspla_band_menu',
  'branding',
  'seo',
  'analytics',
]);

/**
 * Explicit public field allowlist per settings doc for non-manager/non-boss callers.
 */
export const PUBLIC_SETTINGS_ALLOWED_FIELDS: Record<string, ReadonlySet<string>> = {
  general: new Set([
    'id', 'siteName', 'siteTitle', 'tagline', 'description', 'logoURL', 'logoUrl',
    'faviconURL', 'faviconUrl', 'primaryColor', 'secondaryColor', 'accentColor',
    'currency', 'defaultCurrency', 'enabledCurrencies', 'supportEmail', 'contactEmail',
    'supportPhone', 'whatsappNumber', 'address', 'socialLinks', 'businessHours',
    'footerText', 'copyright', 'companyName', 'updatedAt',
  ]),
  siteConfig: new Set([
    'id', 'siteName', 'siteTitle', 'tagline', 'description', 'logoURL', 'logoUrl',
    'faviconURL', 'faviconUrl', 'primaryColor', 'secondaryColor', 'accentColor',
    'currency', 'defaultCurrency', 'enabledCurrencies', 'supportEmail', 'contactEmail',
    'supportPhone', 'whatsappNumber', 'address', 'socialLinks', 'businessHours',
    'footerText', 'copyright', 'companyName', 'updatedAt',
  ]),
  payment: new Set([
    'id', 'defaultPaymentMethod', 'enabledPaymentMethods', 'bankTransferEnabled',
    'bankName', 'bankAccountName', 'bankAccountNumber', 'bankInstructions',
    'payOnArrivalEnabled', 'cashOnArrivalEnabled', 'currency', 'taxRate',
    'serviceFeePct', 'exchangeRates', 'usdToIdrRate', 'updatedAt',
  ]),
  plugins: new Set(['id', 'plugins', 'enabledPlugins', 'updatedAt']),
  caspla_band_menu: new Set(['id', 'items', 'categories', 'menu', 'updatedAt']),
  branding: new Set([
    'id', 'siteName', 'logoURL', 'logoUrl', 'faviconURL', 'faviconUrl',
    'primaryColor', 'secondaryColor', 'accentColor', 'updatedAt',
  ]),
  seo: new Set([
    'id', 'title', 'metaTitle', 'description', 'metaDescription', 'keywords',
    'ogImage', 'twitterHandle', 'canonicalUrl', 'robots', 'updatedAt',
  ]),
  analytics: new Set([
    'id', 'gaMeasurementId', 'measurementId', 'enabled', 'updatedAt',
  ]),
};

export const ACCOUNTING_OR_ABOVE_READ_COLLECTIONS: ReadonlySet<string> = new Set([
  'accounting_accounts',
  'accounting_bills',
  'accounting_budgets',
  'accounting_coa',
  'accounting_currencies',
  'accounting_docs',
  'accounting_entries',
  'accounting_inventory_items',
  'accounting_inventory_moves',
  'accounting_items',
  'accounting_journals',
  'accounting_settings',
  'accounting_tax_records',
  'accounting_transactions',
  'accounting_vouchers',
  'budgets',
  'erp_accounts',
  'erp_depreciation',
  'erp_journals',
  'fixed_assets',
  'payouts',
]);

export const PUBLIC_CREATE_COLLECTIONS: ReadonlySet<string> = new Set([
  'inquiries',
  'analytics_pageviews',
  'waivers',
]);

export const BOSS_ONLY_READ_COLLECTIONS: ReadonlySet<string> = new Set([
  'system_logs',
  'email_logs',
]);

export const SENSITIVE_SETTINGS_COLLECTIONS: ReadonlySet<string> = new Set([
  'settings',
  'communicationSettings',
]);

/**
 * Keys stripped from settings/communicationSettings responses for anyone
 * other than Super Admin / Manager so secrets never leak to public clients.
 */
export const SENSITIVE_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  'paypalSecret',
  'paypalSandboxSecret',
  'smtpPass',
  'smtpPassword',
  'smtpUser',
  'gmailUser',
  'gmailAppPassword',
  'resendApiKey',
  'sendgridApiKey',
  'brevoApiKey',
  'mailjetApiKey',
  'mailjetApiSecret',
  'emailApiKey',
  'openwaApiKey',
  'whapiToken',
  'whatsappToken',
  'wabaToken',
  'wabaAccessToken',
  'wabaVerifyToken',
  'wabaAppSecret',
  'geminiApiKey',
  'currencyApiKey',
  'apiKey',
  'apiSecret',
  'clientSecret',
  'webhookSecret',
  'privateKey',
  'pass',
  'password',
  'secret',
  'adminNotificationPhone',
  'password_hash',
  'password_salt',
]);

export const MANAGER_OR_BOSS_DELETE_COLLECTIONS: ReadonlySet<string> = new Set([
  'users',
  'system_logs',
  'accounting_journals',
  'accounting_vouchers',
  'accounting_transactions',
  'erp_journals',
  'bookings',
  'delete_requests',
]);

export const BOSS_EMAILS = [
  'baliadventours@gmail.com',
];

export const STAFF_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
  'manager',
  'reservation',
  'ticketing_staff',
  'ticketing',
  'ticketing staff',
  'band_inventory_staff',
  'band_inventory',
  'band inventory staff',
  'boat_staff',
  'watersport_staff',
  'fnb_staff',
  'tour_staff',
  'package_staff',
  'accounting',
  'counter',
  'field',
  'operator',
  'tour_operation',
  'band_admin',
]);

export const MANAGER_OR_BOSS_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
  'manager',
]);

export const BOSS_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
]);

export const ACCOUNTING_OR_ABOVE_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
  'manager',
  'accounting',
]);

export const RESERVATION_OR_ABOVE_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
  'manager',
  'reservation',
  'tour_operation',
  'band_admin',
]);

export const TICKETING_OR_ABOVE_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
  'manager',
  'ticketing_staff',
  'ticketing',
  'ticketing staff',
]);

export const BAND_INVENTORY_OR_ABOVE_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
  'manager',
  'ticketing_staff',
  'ticketing',
  'ticketing staff',
  'band_inventory_staff',
  'band_inventory',
  'band inventory staff',
]);

export const COUNTER_OR_FIELD_ROLES = new Set([
  'boss',
  'admin',
  'superadmin',
  'manager',
  'counter',
  'boat_staff',
  'watersport_staff',
  'fnb_staff',
  'tour_staff',
  'package_staff',
  'field',
  'operator',
]);

export const ACCOUNTING_STRICT_WRITE_COLLECTIONS: ReadonlySet<string> = new Set([
  'payouts',
  'budgets',
  'accounting_accounts',
  'accounting_bills',
  'accounting_budgets',
  'accounting_coa',
  'accounting_currencies',
  'accounting_entries',
  'accounting_inventory_items',
  'accounting_inventory_moves',
  'accounting_items',
  'accounting_journals',
  'accounting_settings',
  'accounting_tax_records',
  'accounting_vouchers',
  'erp_accounts',
  'erp_journals',
  'fixed_assets',
]);
