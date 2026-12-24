export interface PricingTier {
  minParticipants: number;
  maxParticipants: number;
  adultPrice: number;
  childPrice: number;
}

export type RedeemCheckpointCategory =
  | 'Gate'
  | 'Activity'
  | 'Equipment'
  | 'Meal'
  | 'Transport'
  | 'Add-On';

export interface ProductInclusionItem {
  id?: string;
  label: string;
  redeemable?: boolean;
  category?: RedeemCheckpointCategory;
  order?: number;
  title?: string;
  name?: string;
  categoryKey?: 'tour' | 'watersport' | 'boat' | 'fnb';
  divisionCode?: string;
  iconKey?: string;
  reiconName?: string;
  customIconSvg?: string;
  allocatedRevenue?: number;
}

export interface ProductPackage {
  id?: string;
  name: string;
  details?: string;
  pricingMode?: 'flat' | 'tiered';
  flatAdultPrice?: number;
  flatChildPrice?: number;
  unitLabel?: string; // e.g. 'per person', 'per hour', 'per day', 'per item', 'per group'
  inclusions: string[];
  redeemableItems?: ProductInclusionItem[];
  exclusions?: string[];
  meetingPoint?: string;
  meetingPointType?: 'Meeting Point' | 'Pick up Location';
  tiers: PricingTier[];
}

export interface TourPackage {
  id?: string;
  name: string;
  details?: string; // Made optional
  pricingMode?: 'flat' | 'tiered';
  flatAdultPrice?: number;
  flatChildPrice?: number;
  unitLabel?: string;
  inclusions: string[];
  redeemableItems?: ProductInclusionItem[];
  exclusions: string[];
  meetingPoint?: string; // New: map embed URL or address
  meetingPointType?: 'Meeting Point' | 'Pick up Location'; // New: selection
  tiers: PricingTier[];
}

export interface AddOn {
  id: string;
  name: string;
  description?: string; // New field
  price: number;
  unit: 'per person' | 'per booking';
}

export interface TransportOption {
  id: string;
  name: string;
  type: 'meet' | 'shared' | 'private';
  carType?: string;
  price: number;
  priceType: 'per_car' | 'per_person';
  description?: string;
  maxCapacity?: number;
}

export interface Category {
  id: string;
  name: string;
  icon?: string; // New: image URL or icon identifier
}

export interface TourType {
  id: string;
  name: string;
}

export interface LocationMeta {
  id: string;
  name: string;
}

export interface ImportantInfoSection {
  title: string;
  content: string[];
}

export interface TourLabel {
  id: string;
  name: string;
  color?: string; // Optional: background color for the badge
}

export interface Tour {
  id: string;
  slug: string; // Added slug field
  title: string;
  description: string;
  seo?: {
    title: string;
    description: string;
    keywords?: string;
    ogImage?: string;
  };
  categoryId?: string;
  tourTypeId?: string;
  locationId?: string;
  labelIds?: string[]; // Selection from global labels
  imageLabelId?: string; // New field for placement
  belowTitleLabelId?: string; // New field for placement
  priceLabelId?: string; // New field for placement
  highlights: string[];
  inclusions: string[]; // Global inclusions
  redeemableItems?: ProductInclusionItem[]; // Structured inclusions with per-checkpoint band redeem toggle
  exclusions: string[]; // Global exclusions
  itinerary: {
    day: number;
    title: string;
    description: string;
    pickup?: {
      description: string;
      image?: string;
    };
    image?: string;
  }[];
  importantInfo?: string;
  infoSections?: ImportantInfoSection[]; // Dynamic sections: What to Bring, Before you go, etc.
  languages: string[];
  location: string; // Keep as backup or display string
  locationMapUrl: string;
  duration: string;
  gallery: string[];
  featuredImage?: string; // New field
  regularPrice: number; // For display on cards/grid
  discountPrice?: number;
  cogsIDR?: number; // Unit cost / COGS in IDR for Accounting gross margin
  packages: TourPackage[];
  addOnIds?: string[]; // Selection from global add-ons
  addOns?: AddOn[]; // Kept for backward compatibility or snapshots
  transportIds?: string[]; // Selection from global transports
  meetingPoint?: string; // Tour level meeting point
  faqs: {
    question: string;
    answer: string;
  }[];
  timeSlots?: string[]; // Available times e.g. ["08:00", "08:30"]
  maxCapacity?: number; // Maximum participants per day/tour
  slotCapacity?: number; // Optional: Maximum participants per specific time slot if different from daily
  urgencyPointIds?: string[]; // Global urgency points
  rating?: number; // New field for aggregated rating
  reviewsCount?: number; // New field for review count
  isPopular?: boolean; // New field for display badges
  supplierId?: string; // ID of the supplier who owns this tour
  supplierName?: string; // Cache supplier name
  supplierEmail?: string; // Cache supplier email
  vendorEmail?: string; // Legacy field for vendor email
  vendor?: string; // Legacy field for vendor name
  businessName?: string; // Legacy field for business name
  status: 'published' | 'pending' | 'draft' | 'rejected'; // Status for supplier submission
  createdAt: any;
  updatedAt: any;
}

export interface UrgencyPoint {
  id: string;
  title: string;
  description: string;
  icon: string; // Lucide icon name
}

export interface PageContent {
  id: string;
  title: string;
  slug: string;
  content: string;
  seo?: {
    title: string;
    description: string;
    keywords?: string;
    ogImage?: string;
  };
  updatedAt: any;
}

export interface Review {
  id: string;
  tourId?: string; // New: reference back to tour
  tourTitle?: string; // New: cache for display
  userId: string;
  userName: string;
  userPhoto?: string;
  nationality?: string;
  tourDate?: string;
  rating: number;
  title?: string;
  comment: string;
  image?: string;
  images?: string[]; // New: support for multiple images
  status: 'pending' | 'approved' | 'rejected'; // New moderation status
  createdAt: any;
}

export interface PaymentSettings {
  paypalClientId: string;
  paypalSecret?: string; // Cache for backend use if needed
  paypalSandboxClientId?: string;
  paypalSandboxSecret?: string;
  paypalMode: 'live' | 'sandbox';
  isPaypalEnabled: boolean;
  creditCardEnabled: boolean;
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  swiftCode?: string;
  bankInstructions: string;
}

export interface BookingLog {
  timestamp: string;
  message: string;
  type: 'status_change' | 'note' | 'system' | 'assignment';
  userName?: string;
}

export interface BookedLineItem {
  id: string;
  itemId: string;
  category: 'tour' | 'activity' | 'meal' | 'rental' | 'merchandise';
  title: string;
  subtitle?: string;
  packageName?: string;
  quantity: number;
  unitPrice: number;
  adultQty?: number;
  childQty?: number;
  adultPrice?: number;
  childPrice?: number;
  subtotal: number;
  cogsIDR?: number; // Unit cost in IDR for Accounting P&L
  sourceCollection?: 'tours' | 'activities' | 'meals' | 'rentals' | 'merchandise' | 'globalAddOns';
  redeemableItems?: ProductInclusionItem[];
  date?: string;
  timeSlot?: string;
}

export type CommissionType = 'percentage' | 'fixed_per_product' | 'custom' | 'manual';

export interface CommissionTier {
  id: string;
  name: string;
  minBookings: number;
  minRevenueIDR: number;
  percentageRate: number;
  fixedPerProductIDR: number;
}

export interface AgentProductContract {
  productId: string;
  productName: string;
  sku?: string;
  categoryKey: 'package' | 'tour' | 'boat' | 'watersport' | 'fnb';
  publishedRate: number;
  commissionPct: number;
  netRate: number;
}

export interface AgentProfile {
  id: string;
  code?: string;
  name: string;
  companyName?: string;
  agencyName?: string;
  contactPerson?: string;
  email?: string;
  phone?: string;
  country?: string;
  channelType?: 'AGENT' | 'OTA' | 'CORPORATE' | 'HOTEL';
  pricingMode?: 'PUBLISHED' | 'NET_RATE';
  contractMode?: 'commission' | 'net_rate';
  paymentMode?: 'PREPAID' | 'DEPOSIT' | 'CREDIT_INVOICE';
  commissionType?: CommissionType;
  commissionRate?: number;
  commissionRatePct?: number;
  commissionRatePercent?: number;
  onSiteCommissionRatePct?: number;
  fixedCommissionPerProductIDR?: number;
  customCommissionIDR?: number;
  creditLimitIDR?: number;
  bankName?: string;
  bankAccountNumber?: string;
  bankAccountHolder?: string;
  payoutDetails?: {
    bankName?: string;
    accountNumber?: string;
    accountHolder?: string;
    paypalEmail?: string;
  };
  productContracts?: Record<string, AgentProductContract>;
  tierMode?: 'auto' | 'manual';
  tierId?: string;
  tierName?: string;
  status: 'active' | 'inactive' | 'paused';
  notes?: string;
  createdAt?: any;
  updatedAt?: any;
}

export interface Booking {
  id: string;
  tourId: string;
  tourTitle: string;
  userId: string;
  supplierId?: string; // Reference to the product owner
  supplierName?: string; // Cache supplier name for easy display
  supplierEmail?: string; // Cache supplier email for reliable notifications
  customerData: {
    fullName: string;
    email: string;
    phone: string;
    country?: string; // New field
    nationality?: string;
    needsPickup?: boolean;
    pickupAddress?: string; // New field
    specialRequirements?: string;
  };
  date: string;
  time?: string;
  timeSlot?: string; // New field for selected time slot
  participants: {
    adults: number;
    children: number;
  };
  packageName: string;
  bookedItems?: BookedLineItem[]; // Unified multi-category line items (Tour, Activity, Meal, Rental, Merchandise)
  selectedAddOns: {
    id: string;
    name: string;
    price: number;
    quantity: number;
  }[];
  addOns?: { name: string; price: number }[]; // Snapshot fields
  couponCode?: string;
  discountAmount?: number;
  isWalkIn?: boolean; // True if Walk-In guest without an agent
  agentId?: string | null; // Linked Agent ID from agents/users collection
  agentName?: string | null; // Name of the referring agent
  agentAgencyName?: string | null; // Agency / company name of the referring agent
  agentBookingId?: string; // Optional external booking/voucher reference provided by the agent
  agentReferralLocked?: boolean; // True when locked to guest's original referring agent (cannot be changed/removed)
  originalReferringBookingId?: string; // Original booking ID that established this guest's referring agent
  isExtraOnLocationBooking?: boolean; // True when created on location as an extra booking/POS purchase for an existing guest
  commissionType?: CommissionType; // Percentage, fixed per product, custom, or manual entry
  commissionFixedPerProductIDR?: number; // Fixed commission per product unit when commissionType === 'fixed_per_product'
  commissionProductCount?: number; // Product units counted for fixed_per_product commission
  commissionTierName?: string; // Agent performance tier applied when booking was created
  agentContractMode?: 'commission' | 'net_rate'; // Contract pricing basis used when creating booking
  agentCommissionPercent?: number; // Commission percentage (0-100) for agent-referred booking
  agentCommissionAmount?: number; // Calculated commission amount deducted/payable to agent
  netAmount?: number; // Net booking revenue after deducting agent commission (totalAmount - agentCommissionAmount)
  agentDiscount?: number; // Discount applied for agents
  merchantFee?: number; // Fee deducted for the platform from supplier
  supplierEarnings?: number; // Final payout to supplier
  totalAmount: number;
  status: 'pending' | 'confirmed' | 'cancelled' | 'review_required' | 'completed' | 'no_show';
  noShowAt?: string; // Timestamp when booking was marked No Show
  agentCommissionStatus?: 'none' | 'pending' | 'earned' | 'paid' | 'deducted_on_invoice'; // Commission settlement lifecycle
  cancellationRequested?: boolean;
  paymentMethod: string;
  paymentStatus:
    | 'pending'
    | 'paid'
    | 'invoiced'
    | 'partially_paid'
    | 'pending_ota_payout'
    | 'failed';
  paymentTermType?: 'invoiced_credit' | 'ota_settlement' | 'immediate';
  paidAmount?: number;
  invoiceId?: string;
  invoiceNumber?: string;
  invoiceStatus?: 'draft' | 'open' | 'sent' | 'partial' | 'paid' | 'cancelled';
  invoiceDate?: string;
  invoiceDueDate?: string;
  invoiceSentAt?: string;
  paymentId: string | null;
  paymentToken?: string; // New field for manual tokens
  bookingSource: 'Direct' | 'Klook' | 'Viator' | 'GetYourGuide' | 'Manual' | 'Agent' | 'Walk-In' | string; // Source of the booking
  selectedTransport?: TransportOption | null; // Transport selection for booking
  transportTotal?: number; // Total price calculated for transport option
  internalNotes?: string; // New field for admin notes
  logs?: BookingLog[]; // New: activity logs
  assignedGuideId?: string; // New field for guide assignment
  assignedGuideName?: string; // Cache name for easy display
  assignedGuideWhatsapp?: string; // New: cache whatsapp for easy contact
  bookedBy?: {
    uid: string;
    name: string;
    email: string;
    role: string;
  };
  pricingBreakdown?: {
    adultRate: number;
    childRate: number;
    packageTotal: number;
    transportTotal?: number;
  };
  proposedUpdate?: any;
  payoutId?: string | null; // ID of the payout document this booking is linked to
  payoutStatus?: 'pending' | 'queued' | 'paid'; // Status in the payout lifecycle
  rfidUid?: string; // Linked smart RFID wristband UID
  rfidHardwareSerial?: string; // Physical chip serial captured via USB HID or Web NFC
  rfidWriteMethod?: 'usb_hid' | 'web_nfc' | 'manual' | 'virtual';
  rfidWrittenAt?: string;
  nfcBandsRequired?: number; // Total wristbands matching adults + children
  nfcBandsWritten?: number; // Count of physically written wristbands
  nfcBands?: Array<{
    slotIndex: number;
    suffix?: string;
    bandBookingId?: string;
    guestType: 'Adult' | 'Child';
    label: string;
    uid: string;
    rfidWriteMethod: 'usb_hid' | 'web_nfc' | 'manual';
    writtenAt: string;
    pointsAllocated?: number;
  }>;
  customerId?: string; // Deterministic persistent Customer ID (e.g. CUS-XXXXXX)
  lockerNumber?: string; // Basecamp locker allocated
  rfidConverted?: boolean; // Converted to RFID
  accountingSynced?: boolean; // Synced with double-entry accounting ledger
  accountingRevenueRecognized?: boolean; // Marked true once at least one band is redeemed or no-show (+1d) & revenue posted
  redeemed?: boolean; // True once ALL bands in the booking are redeemed
  redeemedBands?: string[]; // List of redeemed bandBookingIds (e.g. ["<bookingId>-A1"])
  noShowRecognizedBands?: string[]; // List of no-show (+1 day) bandBookingIds recognized in accounting
  redeemedAmount?: number; // Sum of redeemed/recognized bands' gross value
  redeemedNetAmount?: number; // Sum of redeemed/recognized bands' net value after commission
  pendingRevenueAmount?: number; // Remaining unredeemed booking value (Pending Revenue)
  revenueStatus?: 'pending_revenue' | 'partial_redeemed' | 'redeemed' | 'no_show_recognized';
  redeemedAt?: string;
  redeemedBy?: string;
  gtCode?: string; // GlobalTix confirmation code
  casplaSerial?: string; // Physical NFC band engraved/hardware serial
  wristbandStatus?: 'pending_topup' | 'preloaded' | 'issued' | 'returned' | 'refunded' | 'active' | 'cleared';
  packagePoints?: number; // Total points entitlement added to booking/band
  pointsBalance?: number; // Live remaining points
  fastboatDepartStatus?: 'valid' | 'redeemed'; // Fastboat from Bali to Penida
  fastboatDepartRedeemedAt?: string;
  fastboatReturnStatus?: 'valid' | 'redeemed'; // Fastboat from Penida to Bali
  fastboatReturnRedeemedAt?: string;
  createdAt: any;
  updatedAt?: any;
}

export interface CasplaNfcTransaction {
  id: string;
  dateTime: string;
  category: 'GT_CODE_TOPUP' | 'MANUAL_TOPUP' | 'DEDUCT' | 'REFUND' | 'WITHDRAWAL' | 'RESET';
  gtCode: string;
  phone: string;
  nfcCardId: string;
  merchant: string;
  points: number;
  pointsAfter: number;
  gtRefNumber?: string;
  status: 'ISSUED' | 'SUCCESSFUL' | 'FAILED';
  remarks: string;
  staffName?: string;
}

export type UserRole =
  | 'boss'
  | 'superadmin'
  | 'admin'
  | 'manager'
  | 'reservation'
  | 'ticketing_staff'
  | 'band_inventory_staff'
  | 'boat_staff'
  | 'watersport_staff'
  | 'fnb_staff'
  | 'tour_staff'
  | 'accounting'
  | 'counter'
  | 'agent'
  | 'customer';

export interface SystemLogEntry {
  id: string;
  timestamp: string;
  dateKey: string; // YYYY-MM-DD
  monthKey: string; // YYYY-MM
  category:
    | 'booking'
    | 'nfc'
    | 'tour'
    | 'product'
    | 'catalog'
    | 'content'
    | 'accounting'
    | 'user'
    | 'delete_governance'
    | 'settings'
    | 'auth'
    | 'system';
  action: string;
  targetCollection?: string;
  targetId?: string;
  targetLabel?: string;
  details?: string;
  severity?: 'info' | 'warning' | 'critical';
  actorUid: string;
  actorEmail: string;
  actorName: string;
  actorRole: string;
  createdAt?: any;
}

export interface DeletePermissionRequest {
  id: string;
  targetCollection: string;
  targetId: string;
  targetLabel: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedByUid: string;
  requestedByEmail: string;
  requestedByName: string;
  requestedByRole: string;
  reviewedByUid?: string;
  reviewedByName?: string;
  reviewedByRole?: string;
  reviewedAt?: string;
  reviewNotes?: string;
  timestamp: string;
  dateKey: string;
  monthKey: string;
  createdAt?: any;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  role: UserRole;
  status: 'active' | 'pending' | 'suspended';
  useCustomPermissions?: boolean;
  customPermissions?: string[]; // Optional per-user allowed menu IDs
  commissionRate?: number; // For suppliers (percentage 0-100)
  discountRate?: number; // For agents (percentage 0-100)
  companyName?: string;
  publicEmail?: string;
  taxId?: string;
  phoneNumber?: string;
  website?: string;
  instagramUrl?: string;
  facebookUrl?: string;
  twitterUrl?: string;
  tiktokUrl?: string;
  country?: string;
  dateOfBirth?: string;
  bio?: string;
  wishlist?: string[];
  payoutMethod?: PayoutMethod;
  payoutDetails?: {
    bankName?: string;
    accountName?: string;
    accountHolder?: string;
    accountNumber?: string;
    paypalEmail?: string;
    swiftCode?: string;
    notes?: string;
  };
  createdAt: any;
  updatedAt?: any;
}

export interface Coupon {
  id: string;
  code: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  minBookingValue: number;
  expiryDate?: string;
  isActive: boolean;
}

export interface Guide {
  id: string;
  name: string;
  whatsapp: string;
  isActive: boolean;
  supplierId?: string;
}

export interface BlogPost {
  id: string;
  title: string;
  slug: string;
  content: string; // Markdown supported
  excerpt: string;
  featuredImage: string;
  category: string;
  tags: string[];
  author: string;
  seo?: {
    title: string;
    description: string;
    keywords?: string;
    ogImage?: string;
  };
  status: 'draft' | 'published';
  publishedAt: any;
  createdAt: any;
  updatedAt: any;
}

export interface EmailTemplate {
  subject: string;
  body: string; // HTML supported with placeholders like {{customerName}}, {{bookingId}}, etc.
  enabled: boolean;
}

export interface WhatsAppTemplate {
  message: string; // Placeholders supported like {{customerName}}, {{bookingId}}, etc.
  enabled: boolean;
}

export interface CommunicationSettings {
  id: 'settings';
  emailProvider: 'resend' | 'sendgrid' | 'brevo' | 'smtp' | 'gmail' | 'none' | 'enginemailer' | 'mailjet';
  emailApiKey?: string;
  gmailUser?: string;
  gmailAppPassword?: string;
  smtpSettings?: {
    host: string;
    port: number;
    user: string;
    pass: string;
    secure: boolean;
  };
  senderEmail: string;
  senderName: string;
  adminNotificationEmail: string; // Where admin receives alerts
  adminNotificationPhone?: string; // Where admin receives WA alerts
  openwaApiKey?: string; // New: OpenWA API Key
  openwaBaseUrl?: string; // New: OpenWA Dashboard URL
  openwaSessionId?: string; // New: OpenWA Session Name
  whatsappProvider?: 'openwa' | 'waba'; // Provider select option
  wabaAccessToken?: string; // WABA Access Token
  wabaPhoneNumberId?: string; // WABA Phone Number ID
  wabaTemplateName?: string; // Default template name for confirmations
  wabaLanguageCode?: string; // Default language code (e.g., en, id)
  wabaVerifyToken?: string; // Verification token for Meta Webhook
  geminiApiKey?: string;
  whatsappEnabled: boolean;
  whatsappTemplates: {
    booking_confirmation: WhatsAppTemplate;
    booking_status_updated: WhatsAppTemplate;
    admin_notification: WhatsAppTemplate;
    guide_assigned?: WhatsAppTemplate;
    payment_link?: WhatsAppTemplate;
  };
  templates: {
    booking_pending: EmailTemplate;
    booking_confirmed: EmailTemplate;
    booking_cancelled: EmailTemplate;
    booking_changed: EmailTemplate;
    booking_status_updated: EmailTemplate;
    payment_received: EmailTemplate;
    payment_failed: EmailTemplate;
    review_request: EmailTemplate;
    guide_assigned: EmailTemplate;
    admin_new_booking: EmailTemplate;
    booking_updated_by_admin?: EmailTemplate;
  };
}

export interface SiteSettings {
  siteName: string;
  siteDescription: string;
  siteKeywords: string;
  supportEmail: string;
  supportPhone: string;
  whatsappNumber: string;
  logoURL: string;
  faviconURL: string;
  officeAddress: string;
  primaryColor: string;
  secondaryColor: string;
  bodyFont: string;
  headingFont: string;
  currency: string;
  language?: string;
  companyLegalName?: string;
  companyTagline?: string;
  companyWebsite?: string;
  companyCity?: string;
  companyCountry?: string;
  billingEmail?: string;
  invoiceLogoURL?: string;
  taxId?: string;
  bankName?: string;
  bankAccountNumber?: string;
  bankAccountHolder?: string;
  bankBranch?: string;
  swiftCode?: string;
  invoicePrefix?: string;
  invoicePaymentTermsDays?: number;
  invoiceFooterNote?: string;
  invoiceSignatureName?: string;
  invoiceSignatureTitle?: string;
  defaultPaymentMethod?: string;
  enabledPaymentMethods?: string[];
  otaChannels?: Array<{
    id: string;
    name: string;
    sourceLabel: string;
    defaultCommissionPct: number;
    enabled: boolean;
  }>;
  heroYoutubeUrl?: string;
  heroImage?: string;
  heroImages?: string[];
  instagramUrl?: string;
  facebookUrl?: string;
  twitterUrl?: string;
  tiktokUrl?: string;
  // SEO & AI Crawler Settings
  metaTitle?: string;
  homeTitleFormat?: string; // e.g. "{{siteName}} - Best Bali Tours"
  pageTitleFormat?: string; // e.g. "{{title}} | {{siteName}}"
  tourTitleFormat?: string; // e.g. "{{title}} | {{siteName}}"
  blogTitleFormat?: string; // e.g. "{{title}} - {{siteName}}"
  ogImage?: string;
  allowAICrawlers?: boolean;
  sitemapUrl?: string;
  // Theme Settings
  themeMode?: 'default' | 'custom';
  sectionStyles?: {
    topNav?: string;
    mainNav?: string;
    hero?: string;
    featuredTours?: string;
    guestFavorites?: string;
    reviews?: string;
    inspiration?: string;
    footer?: string;
    aboutPage?: string;
    contactPage?: string;
    blogPage?: string;
  };
}

export interface Popup {
  id: string;
  title: string;
  content: string;
  imageURL?: string;
  ctaText?: string;
  ctaLink?: string;
  isActive: boolean;
  displayDelay: number;
  type: 'newsletter' | 'promotion' | 'info';
  updatedAt: any;
}

export interface Inventory {
  id: string; // tourId_date_timeSlot
  tourId: string;
  date: string; // YYYY-MM-DD
  timeSlot: string; // "daily" or specific time
  bookedCount: number;
  maxCapacity: number;
  updatedAt: any;
}

export interface Inquiry {
  id: string;
  userId?: string | null;
  userName: string;
  userEmail: string;
  userPhone?: string;
  planTitle: string;
  summary: string;
  itinerary: any;
  formData: any;
  status: 'new' | 'followed_up' | 'converted' | 'cancelled';
  createdAt: any;
}

export interface PayoutMethod {
  type: 'bank_transfer' | 'paypal' | 'other';
  bankName?: string;
  accountNumber?: string;
  accountHolder?: string;
  paypalEmail?: string;
  details?: string;
}

export interface Payout {
  id: string;
  supplierId: string;
  supplierName: string;
  amount: number;
  currency: string;
  status: 'pending' | 'completed' | 'cancelled';
  payoutMethod: PayoutMethod;
  bookingIds: string[];
  referenceNumber?: string;
  notes?: string;
  processedAt?: any;
  createdAt: any;
  updatedAt: any;
}

export interface TicketMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderRole?: 'customer' | 'admin';
  text: string;
  timestamp: any;
}

export interface SupportTicket {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  subject: string;
  category: 'Booking' | 'Tour Details' | 'Payment' | 'Feedback' | 'General Inquiry';
  status: 'open' | 'replied' | 'pending' | 'closed';
  messages: TicketMessage[];
  createdAt: any;
  updatedAt: any;
  type: 'web';
}

export interface Activity {
  id: string;
  slug?: string;
  title: string;
  subtitle?: string;
  description: string;
  highlights?: string[];
  inclusions: string[];
  redeemableItems?: ProductInclusionItem[];
  exclusions?: string[];
  duration: string;
  timeSlots: string[];
  maxCapacity: number;
  slotCapacity?: number;
  price: number;
  regularPrice?: number;
  discountPrice?: number;
  cogsIDR?: number;
  location: string;
  locationMapUrl?: string;
  meetingPoint?: string;
  difficulty?: 'Easy' | 'Moderate' | 'Challenging' | string;
  minAge?: string;
  safetyRequirements?: string;
  featuredImage: string;
  gallery: string[];
  packages?: ProductPackage[];
  importantInfo?: string;
  infoSections?: ImportantInfoSection[];
  faqs?: { question: string; answer: string }[];
  status: 'published' | 'draft';
  createdAt: any;
  updatedAt?: any;
}

export interface Meal {
  id: string;
  slug?: string;
  title: string;
  subtitle?: string;
  description: string;
  highlights?: string[];
  inclusions?: string[];
  redeemableItems?: ProductInclusionItem[];
  exclusions?: string[];
  mealType?: 'Set Menu' | 'Buffet' | 'À La Carte' | 'Floating Breakfast' | 'Day Pass' | string;
  dietaryTags: string[]; // e.g. ["Vegan", "Halal", "Gluten-Free"]
  diningTimes: string[];
  timeSlots?: string[];
  maxCapacity?: number;
  slotCapacity?: number;
  venueZone?: string;
  seatingDuration?: string;
  menuCourses?: string[];
  location?: string;
  price: number;
  regularPrice?: number;
  discountPrice?: number;
  cogsIDR?: number;
  featuredImage: string;
  gallery: string[];
  packages?: ProductPackage[];
  importantInfo?: string;
  infoSections?: ImportantInfoSection[];
  faqs?: { question: string; answer: string }[];
  status: 'published' | 'draft';
  createdAt: any;
  updatedAt?: any;
}

export interface Rental {
  id: string;
  slug?: string;
  title: string;
  subtitle?: string;
  description: string;
  highlights?: string[];
  inclusions?: string[];
  redeemableItems?: ProductInclusionItem[];
  exclusions?: string[];
  rentalType: 'Scooter' | 'ATV' | 'Surfboard' | 'E-Bike' | 'Car' | 'Equipment' | string;
  billingUnit?: 'hour' | 'day' | 'session';
  dailyRate: number;
  hourlyRate?: number;
  price?: number;
  discountPrice?: number;
  cogsIDR?: number;
  stockCount: number;
  maxCapacity?: number;
  timeSlots?: string[];
  depositAmount: number;
  sizesAvailable?: string[];
  requirements?: string;
  location?: string;
  featuredImage: string;
  gallery: string[];
  packages?: ProductPackage[];
  importantInfo?: string;
  infoSections?: ImportantInfoSection[];
  faqs?: { question: string; answer: string }[];
  status: 'published' | 'draft';
  createdAt: any;
  updatedAt?: any;
}

export interface Merchandise {
  id: string;
  slug?: string;
  title: string;
  subtitle?: string;
  description: string;
  highlights?: string[];
  inclusions?: string[];
  redeemableItems?: ProductInclusionItem[];
  exclusions?: string[];
  sku: string;
  price: number;
  discountPrice?: number;
  cogsIDR?: number;
  stockCount: number;
  maxCapacity?: number;
  timeSlots?: string[];
  sizesAvailable: string[]; // e.g. ["S", "M", "L", "XL"]
  colorsAvailable: string[];
  material?: string;
  fulfillmentMode?: 'Venue Pickup' | 'Hotel Delivery' | 'Both' | string;
  featuredImage: string;
  gallery: string[];
  packages?: ProductPackage[];
  importantInfo?: string;
  infoSections?: ImportantInfoSection[];
  faqs?: { question: string; answer: string }[];
  status: 'published' | 'draft';
  createdAt: any;
  updatedAt?: any;
}


