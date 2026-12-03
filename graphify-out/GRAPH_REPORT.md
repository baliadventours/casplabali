# Graph Report - Bali Adventours Codebase (2026-11-18)

## Corpus Check
- **Total Source Files Indexed**: 124
- **Total Lines of Code**: 70,853
- **Total Graph Nodes**: 900 (122 components, 423 functions, 153 interfaces, 53 Firestore collections)
- **Total Graph Edges**: 1449 (100% AST-extracted with exact `L<start>-L<end>` line spans)

## Summary
- **Token Reduction Strategy**: Instead of scanning multi-thousand-line files like `src/pages/Admin.tsx` or `src/pages/Checkout.tsx`, read this report or `graphify-out/wiki/index.md` to jump directly to exact `L<start>-L<end>` line ranges.
- **Product Verticals**: Supports 5 full-stack sellable product categories: **Tours** (`tours`), **Activities** (`activities`), **Meals** (`meals`), **Rentals** (`rentals`), and **Merchandise** (`merchandise`), all synced to `Checkout.tsx`, `InventoryManager.tsx`, and the double-entry accounting ledger (`PluginContext.tsx`).

## God Nodes (Most Connected Abstractions)
1. `src/types.ts` (file) — **100 connections** | `src/types.ts` `L1-L754`
2. `src/lib/firebase.ts` (file) — **69 connections** | `src/lib/firebase.ts` `L1-L73`
3. `src/lib/utils.ts` (file) — **64 connections** | `src/lib/utils.ts` `L1-L269`
4. `Admin` (component) — **54 connections** | `src/pages/Admin.tsx` `L5200-L12307`
5. `src/pages/Admin.tsx` (file) — **52 connections** | `src/pages/Admin.tsx` `L1-L12308`
6. `firestore:bookings` (collection) — **50 connections** | `firestore.rules` 
7. `src/plugins/PluginContext.tsx` (file) — **32 connections** | `src/plugins/PluginContext.tsx` `L1-L1106`
8. `src/lib/SettingsContext.tsx` (file) — **31 connections** | `src/lib/SettingsContext.tsx` `L1-L119`
9. `server.ts` (file) — **30 connections** | `server.ts` `L1-L3598`
10. `firestore:tours` (collection) — **27 connections** | `firestore.rules` 
11. `firestore:users` (collection) — **25 connections** | `firestore.rules` 
12. `src/components/Admin/Accounting/accountingTypes.ts` (file) — **22 connections** | `src/components/Admin/Accounting/accountingTypes.ts` `L1-L208`
13. `InventoryManager` (component) — **22 connections** | `src/components/Admin/InventoryManager.tsx` `L205-L2628`
14. `AccountingPlugin` (component) — **21 connections** | `src/plugins/AccountingPlugin.tsx` `L186-L957`
15. `firestore:rfid_wristbands` (collection) — **20 connections** | `firestore.rules` 

## Community Hubs
### Community 0: Core & Entry Points (86 nodes, 4 files)
- `server.ts` (L1-L3598, 30 edges)
- `src/App.tsx` (L1-L227, 16 edges)
- `src/main.tsx` (L1-L27, 0 edges)
- `src/types.ts` (L1-L754, 100 edges)
### Community 1: Public Storefront & Catalog (Tours, Activities, Meals, Rentals, Merch) (101 nodes, 25 files)
- `src/pages/AIHub.tsx` (L1-L587, 7 edges)
- `src/pages/AIPlanner.tsx` (L1-L1198, 5 edges)
- `src/pages/About.tsx` (L1-L372, 4 edges)
- `src/pages/Activities.tsx` (L1-L19, 2 edges)
- `src/pages/Auth.tsx` (L1-L446, 5 edges)
- `src/pages/BlogArchive.tsx` (L1-L315, 6 edges)
- `src/pages/BlogPostDetail.tsx` (L1-L524, 9 edges)
- `src/pages/Contact.tsx` (L1-L365, 4 edges)
- `src/pages/Dashboard/DashboardLayout.tsx` (L1-L188, 7 edges)
- `src/pages/Dashboard/GoogleAnalytics.tsx` (L1-L699, 4 edges)
- `src/pages/Dashboard/MyPlans.tsx` (L1-L154, 3 edges)
- `src/pages/Dashboard/Overview.tsx` (L1-L258, 4 edges)
### Community 2: Checkout, Bookings & Accounting Sync (98 nodes, 11 files)
- `src/components/Admin/BookingDetailModal.tsx` (L1-L712, 9 edges)
- `src/components/Admin/BookingManager.tsx` (L1-L1720, 13 edges)
- `src/components/Admin/BookingReports.tsx` (L1-L363, 7 edges)
- `src/components/Admin/ImportBooking.tsx` (L1-L457, 8 edges)
- `src/components/Admin/ManualBookingModal.tsx` (L1-L1387, 10 edges)
- `src/components/Admin/RfidBookingDetailModal.tsx` (L1-L872, 9 edges)
- `src/components/TourDetails/BookingForm.tsx` (L1-L337, 8 edges)
- `src/pages/BookingSuccess.tsx` (L1-L427, 7 edges)
- `src/pages/BookingTracker.tsx` (L1-L262, 5 edges)
- `src/pages/Checkout.tsx` (L1-L3234, 14 edges)
- `src/pages/Dashboard/Bookings.tsx` (L1-L1020, 8 edges)
### Community 3: Admin Dashboard & Inventory Management (238 nodes, 24 files)
- `src/components/Admin/AIHubManager.tsx` (L1-L848, 5 edges)
- `src/components/Admin/Accounting/AccountingBanking.tsx` (L1-L508, 4 edges)
- `src/components/Admin/Accounting/AccountingDashboard.tsx` (L1-L425, 5 edges)
- `src/components/Admin/Accounting/AccountingItems.tsx` (L1-L302, 4 edges)
- `src/components/Admin/Accounting/AccountingPurchases.tsx` (L1-L470, 5 edges)
- `src/components/Admin/Accounting/AccountingReports.tsx` (L1-L370, 4 edges)
- `src/components/Admin/Accounting/AccountingSales.tsx` (L1-L521, 4 edges)
- `src/components/Admin/Accounting/accountingTypes.ts` (L1-L208, 22 edges)
- `src/components/Admin/BulkAvailabilityModal.tsx` (L1-L250, 6 edges)
- `src/components/Admin/CasplaActivityScanner.tsx` (L1-L421, 6 edges)
- `src/components/Admin/CasplaFastboatGate.tsx` (L1-L383, 5 edges)
- `src/components/Admin/CasplaReportingSuite.tsx` (L1-L317, 4 edges)
### Community 4: Enterprise Plugins (Accounting, POS, RFID, CRM, OTA) (88 nodes, 8 files)
- `src/plugins/AccountingPlugin.tsx` (L1-L958, 19 edges)
- `src/plugins/CRMPlugin.tsx` (L1-L1420, 11 edges)
- `src/plugins/KioskPlugin.tsx` (L1-L940, 7 edges)
- `src/plugins/OTAPlugin.tsx` (L1-L435, 7 edges)
- `src/plugins/POSPlugin.tsx` (L1-L784, 10 edges)
- `src/plugins/PluginContext.tsx` (L1-L1106, 32 edges)
- `src/plugins/PluginMarketplace.tsx` (L1-L689, 5 edges)
- `src/plugins/RFIDPlugin.tsx` (L1-L1288, 14 edges)
### Community 5: Firebase, Auth & Context Providers (149 nodes, 28 files)
- `src/lib/AuthContext.tsx` (L1-L67, 6 edges)
- `src/lib/CurrencyContext.tsx` (L1-L122, 7 edges)
- `src/lib/SettingsContext.tsx` (L1-L119, 31 edges)
- `src/lib/casplaConfig.ts` (L1-L133, 9 edges)
- `src/lib/cloudflare-images.ts` (L1-L72, 3 edges)
- `src/lib/emailService.ts` (L1-L46, 7 edges)
- `src/lib/firebase.ts` (L1-L73, 69 edges)
- `src/lib/firestore-utils.ts` (L1-L51, 3 edges)
- `src/lib/googleAnalytics.ts` (L1-L222, 12 edges)
- `src/lib/imgbb.ts` (L1-L188, 8 edges)
- `src/lib/pdfGenerator.ts` (L1-L247, 3 edges)
- `src/lib/seoUtils.ts` (L1-L103, 16 edges)
### Community 6: Shared UI Components & Modals (87 nodes, 24 files)
- `src/components/CatalogProductView.tsx` (L1-L592, 9 edges)
- `src/components/Chatbot.tsx` (L1-L226, 5 edges)
- `src/components/CurrencySwitcher.tsx` (L1-L122, 4 edges)
- `src/components/Footer.tsx` (L1-L91, 4 edges)
- `src/components/FormattedPrice.tsx` (L1-L20, 11 edges)
- `src/components/GlobalPopup.tsx` (L1-L130, 5 edges)
- `src/components/Header.tsx` (L1-L737, 7 edges)
- `src/components/Home/BlogSection.tsx` (L1-L227, 5 edges)
- `src/components/Home/MobileHomeHeader.tsx` (L1-L149, 6 edges)
- `src/components/Home/ReviewSlider.tsx` (L1-L231, 4 edges)
- `src/components/Home/SearchForm.tsx` (L1-L54, 3 edges)
- `src/components/Home/TopRatedTours.tsx` (L1-L175, 5 edges)
### Community 7: Firestore Collections & Security Schema (53 nodes, 0 files)


## Firestore Collections & Data Flow
- **`bookings`** (50 refs) — Writes: [src/components/Admin/BookingManager.tsx:L386, src/components/Admin/BookingManager.tsx:L410, src/components/Admin/BookingManager.tsx:L497, src/components/Admin/BookingManager.tsx:L546] | Reads: [src/components/Admin/BookingReports.tsx:L47, src/components/Admin/ImportBooking.tsx:L92, src/components/Admin/PayoutManager.tsx:L39, src/components/Admin/PayoutManager.tsx:L181]
- **`tours`** (27 refs) — Writes: [src/pages/Admin.tsx:L998, src/pages/Admin.tsx:L1041, src/pages/Admin.tsx:L1069, src/pages/Admin.tsx:L7142] | Reads: [src/components/Admin/GeneralSettings.tsx:L146, src/components/Admin/ImportBooking.tsx:L44, src/components/Home/TopRatedTours.tsx:L21, src/components/TourDetails/ReviewSection.tsx:L159]
- **`users`** (25 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L137, src/pages/Admin.tsx:L1513, src/pages/Admin.tsx:L1543, src/pages/Admin.tsx:L5261] | Reads: [src/components/Admin/BookingReports.tsx:L72, src/components/Admin/ManualBookingModal.tsx:L129, src/components/Admin/OtaImportModal.tsx:L101, src/components/Admin/PayoutManager.tsx:L90]
- **`rfid_wristbands`** (20 refs) — Writes: [src/components/Admin/CasplaActivityScanner.tsx:L83, src/components/Admin/CasplaTopupTerminal.tsx:L115, src/components/Admin/RfidBookingDetailModal.tsx:L154, src/components/Admin/RfidBookingDetailModal.tsx:L208] | Reads: [src/components/Admin/RfidBookingDetailModal.tsx:L70, src/plugins/POSPlugin.tsx:L209, src/plugins/RFIDPlugin.tsx:L142]
- **`settings`** (18 refs) — Writes: [src/components/Admin/GeneralSettings.tsx:L128, src/pages/Admin.tsx:L770, src/pages/Admin.tsx:L822, src/pages/Admin.tsx:L2174] | Reads: [src/components/Admin/GeneralSettings.tsx:L103, src/lib/SettingsContext.tsx:L45, src/lib/googleAnalytics.ts:L159, src/pages/AIPlanner.tsx:L122]
- **`reviews`** (10 refs) — Writes: [src/components/TourDetails/ReviewSection.tsx:L162, src/pages/Admin.tsx:L988, src/pages/Dashboard/Bookings.tsx:L204] | Reads: [src/components/Home/ReviewSlider.tsx:L19, src/components/TourDetails/ReviewSection.tsx:L65, src/pages/Admin.tsx:L950, src/pages/Admin.tsx:L991]
- **`posts`** (9 refs) — Writes: [src/pages/Admin.tsx:L7617, src/pages/Admin.tsx:L7630] | Reads: [src/components/Home/BlogSection.tsx:L20, src/pages/Admin.tsx:L5330, src/pages/Admin.tsx:L7590, src/pages/BlogArchive.tsx:L43]
- **`aiFaqs`** (8 refs) — Writes: [src/components/Admin/AIHubManager.tsx:L131, src/components/Admin/AIHubManager.tsx:L154, src/components/Admin/AIHubManager.tsx:L250] | Reads: [src/components/Admin/AIHubManager.tsx:L85, src/components/Admin/AIHubManager.tsx:L122, src/pages/AIHub.tsx:L89, src/pages/AIHub.tsx:L134]
- **`inventory`** (8 refs) — Writes: [src/components/Admin/GeneralSettings.tsx:L189, src/pages/Admin.tsx:L8400] | Reads: [src/components/Admin/BulkAvailabilityModal.tsx:L63, src/components/TourDetails/BookingForm.tsx:L37, src/pages/Admin.tsx:L8176, src/pages/Admin.tsx:L8233]
- **`nfc_transactions`** (8 refs) — Writes: [src/components/Admin/CasplaActivityScanner.tsx:L103, src/components/Admin/CasplaFastboatGate.tsx:L83, src/components/Admin/CasplaTopupTerminal.tsx:L139, src/components/Admin/CasplaTopupTerminal.tsx:L188] | Reads: [src/components/Admin/CasplaReportingSuite.tsx:L21, src/components/Admin/CasplaTopupTerminal.tsx:L68]
- **`agents`** (7 refs) — Writes: [src/components/Admin/ManualBookingModal.tsx:L496, src/components/Admin/OtaImportModal.tsx:L484, src/plugins/CRMPlugin.tsx:L481] | Reads: [src/components/Admin/ManualBookingModal.tsx:L128, src/components/Admin/OtaImportModal.tsx:L100, src/plugins/AccountingPlugin.tsx:L295, src/plugins/CRMPlugin.tsx:L268]
- **`rfid_logs`** (7 refs) — Writes: [src/components/Admin/RfidBookingDetailModal.tsx:L161, src/components/Admin/RfidHardwareWriterModal.tsx:L116, src/plugins/KioskPlugin.tsx:L330, src/plugins/POSPlugin.tsx:L319] | Reads: [src/plugins/RFIDPlugin.tsx:L156]
- **`accounting_transactions`** (7 refs) — Writes: [src/pages/Admin.tsx:L5996, src/plugins/AccountingPlugin.tsx:L221, src/plugins/AccountingPlugin.tsx:L770, src/plugins/AccountingPlugin.tsx:L797] | Reads: [src/plugins/AccountingPlugin.tsx:L263]
- **`aiTips`** (6 refs) — Writes: [src/components/Admin/AIHubManager.tsx:L178, src/components/Admin/AIHubManager.tsx:L199, src/components/Admin/AIHubManager.tsx:L271] | Reads: [src/components/Admin/AIHubManager.tsx:L92, src/components/Admin/AIHubManager.tsx:L170, src/pages/AIHub.tsx:L96]
- **`communicationSettings`** (6 refs) — Writes: [src/pages/Admin.tsx:L3998] | Reads: [src/components/Admin/BookingManager.tsx:L467, src/pages/Admin.tsx:L3925, src/pages/Admin.tsx:L6126, src/pages/Admin.tsx:L6424]
- **`activities`** (6 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L252, src/components/Admin/ManualBookingModal.tsx:L124, src/components/Admin/OtaImportModal.tsx:L96, src/plugins/AccountingPlugin.tsx:L300]
- **`meals`** (6 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L257, src/components/Admin/ManualBookingModal.tsx:L125, src/components/Admin/OtaImportModal.tsx:L97, src/plugins/AccountingPlugin.tsx:L305]
- **`rentals`** (6 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L262, src/components/Admin/ManualBookingModal.tsx:L126, src/components/Admin/OtaImportModal.tsx:L98, src/plugins/AccountingPlugin.tsx:L310]
- **`supportTickets`** (6 refs) — Writes: [src/components/Admin/TicketManager.tsx:L683, src/components/Admin/TicketManager.tsx:L701, src/pages/Dashboard/Tickets.tsx:L103, src/pages/Dashboard/Tickets.tsx:L132] | Reads: [src/components/Admin/TicketManager.tsx:L108, src/pages/Dashboard/Tickets.tsx:L33]
- **`inquiries`** (6 refs) — Writes: [src/pages/AIPlanner.tsx:L140, src/pages/Admin.tsx:L8477, src/pages/Admin.tsx:L8490, src/plugins/CRMPlugin.tsx:L1092] | Reads: [src/pages/Admin.tsx:L6043, src/plugins/CRMPlugin.tsx:L287]
- **`globalAddOns`** (6 refs) — Writes: [src/pages/Admin.tsx:L2622, src/pages/Admin.tsx:L2634] | Reads: [src/pages/Admin.tsx:L6080, src/pages/Dashboard/Bookings.tsx:L231, src/plugins/AccountingPlugin.tsx:L320, src/plugins/KioskPlugin.tsx:L117]
- **`accounting_bills`** (6 refs) — Writes: [src/pages/Admin.tsx:L5998, src/plugins/AccountingPlugin.tsx:L223, src/plugins/AccountingPlugin.tsx:L747, src/plugins/AccountingPlugin.tsx:L759] | Reads: [none]
- **`ota_channels`** (6 refs) — Writes: [src/plugins/OTAPlugin.tsx:L135, src/plugins/OTAPlugin.tsx:L144, src/plugins/OTAPlugin.tsx:L151, src/plugins/OTAPlugin.tsx:L162] | Reads: [src/plugins/OTAPlugin.tsx:L44, src/plugins/OTAPlugin.tsx:L85]
- **`merchandise`** (5 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L267, src/components/Admin/ManualBookingModal.tsx:L127, src/components/Admin/OtaImportModal.tsx:L99, src/plugins/AccountingPlugin.tsx:L315]
- **`crm_contacts`** (5 refs) — Writes: [src/plugins/CRMPlugin.tsx:L210, src/plugins/CRMPlugin.tsx:L455, src/plugins/PluginContext.tsx:L750] | Reads: [src/components/Admin/ManualBookingModal.tsx:L130, src/components/Admin/OtaImportModal.tsx:L102]
- **`categories`** (5 refs) — Writes: [none] | Reads: [src/components/Home/MobileHomeHeader.tsx:L31, src/pages/Admin.tsx:L6039, src/pages/Home.tsx:L532, src/pages/PriceList.tsx:L28]
- **`accounting_entries`** (5 refs) — Writes: [src/pages/Admin.tsx:L5995, src/plugins/AccountingPlugin.tsx:L220, src/plugins/CRMPlugin.tsx:L200, src/plugins/PluginContext.tsx:L454] | Reads: [none]
- **`guides`** (5 refs) — Writes: [src/pages/Admin.tsx:L8017, src/pages/Admin.tsx:L8039, src/pages/Admin.tsx:L8045] | Reads: [src/pages/Admin.tsx:L6099, src/pages/Admin.tsx:L7987]
- **`popups`** (4 refs) — Writes: [src/components/Admin/PopupManager.tsx:L74, src/components/Admin/PopupManager.tsx:L90] | Reads: [src/components/Admin/PopupManager.tsx:L45, src/components/GlobalPopup.tsx:L29]
- **`coupons`** (4 refs) — Writes: [src/pages/Admin.tsx:L421, src/pages/Admin.tsx:L444] | Reads: [src/pages/Admin.tsx:L6088, src/pages/Checkout.tsx:L800]
- **`urgencyPoints`** (4 refs) — Writes: [src/pages/Admin.tsx:L2508, src/pages/Admin.tsx:L2519] | Reads: [src/pages/Admin.tsx:L6092, src/pages/TourDetail.tsx:L133]
- **`globalTransports`** (4 refs) — Writes: [src/pages/Admin.tsx:L2753, src/pages/Admin.tsx:L2778] | Reads: [src/pages/Admin.tsx:L6084, src/pages/Checkout.tsx:L672]
- **`payouts`** (3 refs) — Writes: [src/components/Admin/GeneralSettings.tsx:L216] | Reads: [src/components/Admin/PayoutManager.tsx:L77, src/components/Admin/PayoutManager.tsx:L164]
- **`saved_itineraries`** (3 refs) — Writes: [src/pages/AIPlanner.tsx:L171, src/pages/Dashboard/MyPlans.tsx:L56] | Reads: [src/pages/Dashboard/MyPlans.tsx:L19]
- **`pages`** (3 refs) — Writes: [src/pages/Admin.tsx:L599, src/pages/Admin.tsx:L730] | Reads: [src/pages/Admin.tsx:L578]
- **`locationMeta`** (3 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L6076, src/pages/Destinations.tsx:L17, src/pages/Tours.tsx:L209]
- **`crm_deals`** (3 refs) — Writes: [src/plugins/CRMPlugin.tsx:L231, src/plugins/CRMPlugin.tsx:L497, src/plugins/CRMPlugin.tsx:L519] | Reads: [none]
- **`pos_orders`** (3 refs) — Writes: [src/plugins/POSPlugin.tsx:L301, src/plugins/POSPlugin.tsx:L387] | Reads: [src/plugins/POSPlugin.tsx:L195]
- **`caspla_nfc_transactions`** (2 refs) — Writes: [src/components/Admin/RfidBookingDetailModal.tsx:L309, src/components/Admin/RfidBookingDetailModal.tsx:L362] | Reads: [none]
- **`analytics_pageviews`** (2 refs) — Writes: [none] | Reads: [src/components/Admin/SimpleAnalyticsDashboard.tsx:L32, src/lib/simpleAnalytics.ts:L60]
- **`tourLabels`** (2 refs) — Writes: [none] | Reads: [src/lib/SettingsContext.tsx:L64, src/pages/Admin.tsx:L6122]
- **`accounting_items`** (2 refs) — Writes: [src/plugins/AccountingPlugin.tsx:L231, src/plugins/AccountingPlugin.tsx:L737] | Reads: [none]
- **`waivers`** (2 refs) — Writes: [src/plugins/KioskPlugin.tsx:L268] | Reads: [src/plugins/KioskPlugin.tsx:L144]
- **`accounting_accounts`** (2 refs) — Writes: [src/plugins/PluginContext.tsx:L1059] | Reads: [src/plugins/PluginContext.tsx:L1044]
- **`whatsapp_chats`** (1 refs) — Writes: [none] | Reads: [src/components/Admin/TicketManager.tsx:L524]
- **`whatsapp_messages`** (1 refs) — Writes: [none] | Reads: [src/components/Admin/TicketManager.tsx:L595]
- **`_connection_test`** (1 refs) — Writes: [none] | Reads: [src/lib/firebase.ts:L63]
- **`uploads`** (1 refs) — Writes: [src/lib/imgbb.ts:L165] | Reads: [none]
- **`email_logs`** (1 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L3621]
- **`tourTypes`** (1 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L6065]
- **`crm_automations`** (1 refs) — Writes: [src/plugins/CRMPlugin.tsx:L252] | Reads: [none]
- **`ota_sync_logs`** (1 refs) — Writes: [src/plugins/OTAPlugin.tsx:L57] | Reads: [none]
- **`pos_items`** (1 refs) — Writes: [none] | Reads: [src/plugins/POSPlugin.tsx:L112]

## Fast Line-Range Index for Large Files
- `Admin` (component, 7108 lines) -> `src/pages/Admin.tsx` **`L5200-L12307`**
- `InventoryManager` (component, 2424 lines) -> `src/components/Admin/InventoryManager.tsx` **`L205-L2628`**
- `BookingManager` (component, 1673 lines) -> `src/components/Admin/BookingManager.tsx` **`L47-L1719`**
- `CommunicationManager` (component, 1465 lines) -> `src/pages/Admin.tsx` **`L3590-L5054`**
- `ManualBookingModal` (component, 1354 lines) -> `src/components/Admin/ManualBookingModal.tsx` **`L33-L1386`**
- `CRMPlugin` (component, 1290 lines) -> `src/plugins/CRMPlugin.tsx` **`L130-L1419`**
- `RFIDPlugin` (component, 1188 lines) -> `src/plugins/RFIDPlugin.tsx` **`L100-L1287`**
- `OtaImportModal` (component, 1139 lines) -> `src/components/Admin/OtaImportModal.tsx` **`L32-L1170`**
- `GeneralSettings` (component, 1032 lines) -> `src/components/Admin/GeneralSettings.tsx` **`L68-L1099`**
- `KioskPlugin` (component, 888 lines) -> `src/plugins/KioskPlugin.tsx` **`L52-L939`**
- `TicketManager` (component, 861 lines) -> `src/components/Admin/TicketManager.tsx` **`L42-L902`**
- `RfidBookingDetailModal` (component, 842 lines) -> `src/components/Admin/RfidBookingDetailModal.tsx` **`L30-L871`**
- `AIHubManager` (component, 791 lines) -> `src/components/Admin/AIHubManager.tsx` **`L57-L847`**
- `CasplaTopupTerminal` (component, 777 lines) -> `src/components/Admin/CasplaTopupTerminal.tsx` **`L31-L807`**
- `AccountingPlugin` (component, 772 lines) -> `src/plugins/AccountingPlugin.tsx` **`L186-L957`**
- `POSPlugin` (component, 715 lines) -> `src/plugins/POSPlugin.tsx` **`L69-L783`**
- `UserManager` (component, 694 lines) -> `src/pages/Admin.tsx` **`L1441-L2134`**
- `BookingDetailModal` (component, 677 lines) -> `src/components/Admin/BookingDetailModal.tsx` **`L33-L709`**
- `PluginMarketplace` (component, 655 lines) -> `src/plugins/PluginMarketplace.tsx` **`L34-L688`**
- `BackupManager` (component, 610 lines) -> `src/pages/Admin.tsx` **`L2979-L3588`**
- `PayoutManager` (component, 588 lines) -> `src/components/Admin/PayoutManager.tsx` **`L16-L603`**
- `SimpleAnalyticsDashboard` (component, 541 lines) -> `src/components/Admin/SimpleAnalyticsDashboard.tsx` **`L24-L564`**
- `RfidHardwareWriterModal` (component, 519 lines) -> `src/components/Admin/RfidHardwareWriterModal.tsx` **`L25-L543`**
- `ReviewManager` (component, 513 lines) -> `src/pages/Admin.tsx` **`L929-L1441`**
- `AccountingSales` (component, 507 lines) -> `src/components/Admin/Accounting/AccountingSales.tsx` **`L14-L520`**
- `AccountingBanking` (component, 488 lines) -> `src/components/Admin/Accounting/AccountingBanking.tsx` **`L20-L507`**
- `AccountingPurchases` (component, 452 lines) -> `src/components/Admin/Accounting/AccountingPurchases.tsx` **`L18-L469`**
- `StatsDashboard` (component, 449 lines) -> `src/components/Admin/StatsDashboard.tsx` **`L21-L469`**
- `ImportBooking` (component, 440 lines) -> `src/components/Admin/ImportBooking.tsx` **`L17-L456`**
- `BlogManager` (component, 421 lines) -> `src/pages/Admin.tsx` **`L7552-L7972`**
- `CasplaActivityScanner` (component, 402 lines) -> `src/components/Admin/CasplaActivityScanner.tsx` **`L19-L420`**
- `AccountingDashboard` (component, 400 lines) -> `src/components/Admin/Accounting/AccountingDashboard.tsx` **`L25-L424`**
- `OTAPlugin` (component, 396 lines) -> `src/plugins/OTAPlugin.tsx` **`L39-L434`**
- `handlePrintManifest` (function, 370 lines) -> `src/pages/Admin.tsx` **`L6484-L6853`**
- `CasplaFastboatGate` (component, 364 lines) -> `src/components/Admin/CasplaFastboatGate.tsx` **`L19-L382`**
- `InquiryManager` (component, 358 lines) -> `src/pages/Admin.tsx` **`L8456-L8813`**
- `AccountingReports` (component, 350 lines) -> `src/components/Admin/Accounting/AccountingReports.tsx` **`L20-L369`**
- `PaymentManager` (component, 348 lines) -> `src/pages/Admin.tsx` **`L2136-L2483`**
- `issueRfidAndSyncBookingToLedger` (function, 344 lines) -> `src/plugins/PluginContext.tsx` **`L440-L783`**
- `BookingReports` (component, 328 lines) -> `src/components/Admin/BookingReports.tsx` **`L35-L362`**