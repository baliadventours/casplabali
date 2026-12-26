# Graph Report - Bali Adventours Codebase (2026-12-26)

## Corpus Check
- **Total Source Files Indexed**: 197
- **Total Lines of Code**: 153,647
- **Total Graph Nodes**: 1951 (170 components, 1075 functions, 409 interfaces, 71 Firestore collections)
- **Total Graph Edges**: 3114 (100% AST-extracted with exact `L<start>-L<end>` line spans)

## Summary
- **Token Reduction Strategy**: Instead of scanning multi-thousand-line files like `src/pages/Admin.tsx` or `src/pages/Checkout.tsx`, read this report or `graphify-out/wiki/index.md` to jump directly to exact `L<start>-L<end>` line ranges.
- **Product Verticals**: Supports 5 full-stack sellable product categories: **Tours** (`tours`), **Activities** (`activities`), **Meals** (`meals`), **Rentals** (`rentals`), and **Merchandise** (`merchandise`), all synced to `Checkout.tsx`, `InventoryManager.tsx`, and the double-entry accounting ledger (`PluginContext.tsx`).

## God Nodes (Most Connected Abstractions)
1. `src/types.ts` (file) — **144 connections** | `src/types.ts` `L1-L993`
2. `src/lib/firebase.ts` (file) — **117 connections** | `src/lib/firebase.ts` `L1-L143`
3. `src/lib/utils.ts` (file) — **94 connections** | `src/lib/utils.ts` `L1-L269`
4. `src/components/Admin/nfcHubHelpers.ts` (file) — **82 connections** | `src/components/Admin/nfcHubHelpers.ts` `L1-L1337`
5. `src/pages/Admin.tsx` (file) — **81 connections** | `src/pages/Admin.tsx` `L1-L11811`
6. `firestore:bookings` (collection) — **72 connections** | `firestore.rules` 
7. `src/lib/rbac.ts` (file) — **69 connections** | `src/lib/rbac.ts` `L1-L1206`
8. `src/plugins/PluginContext.tsx` (file) — **67 connections** | `src/plugins/PluginContext.tsx` `L1-L2913`
9. `firestore:rfid_wristbands` (collection) — **55 connections** | `firestore.rules` 
10. `Admin` (component) — **55 connections** | `src/pages/Admin.tsx` `L5286-L11810`
11. `src/lib/firestoreD1Adapter.ts` (file) — **45 connections** | `src/lib/firestoreD1Adapter.ts` `L1-L814`
12. `src/lib/nfcEngine.ts` (file) — **45 connections** | `src/lib/nfcEngine.ts` `L1-L770`
13. `src/lib/erpBlueprintEngine.ts` (file) — **41 connections** | `src/lib/erpBlueprintEngine.ts` `L1-L1019`
14. `src/lib/commissionEngine.ts` (file) — **38 connections** | `src/lib/commissionEngine.ts` `L1-L745`
15. `server.ts` (file) — **36 connections** | `server.ts` `L1-L3805`

## Community Hubs
### Community 0: Core & Entry Points (105 nodes, 4 files)
- `server.ts` (L1-L3805, 36 edges)
- `src/App.tsx` (L1-L246, 17 edges)
- `src/main.tsx` (L1-L87, 2 edges)
- `src/types.ts` (L1-L993, 144 edges)
### Community 1: Public Storefront & Catalog (Tours, Activities, Meals, Rentals, Merch) (156 nodes, 30 files)
- `src/pages/AIHub.tsx` (L1-L587, 7 edges)
- `src/pages/AIPlanner.tsx` (L1-L1198, 5 edges)
- `src/pages/About.tsx` (L1-L371, 4 edges)
- `src/pages/Activities.tsx` (L1-L19, 2 edges)
- `src/pages/AgentPortal.tsx` (L1-L3660, 22 edges)
- `src/pages/Auth.tsx` (L1-L683, 10 edges)
- `src/pages/BlogArchive.tsx` (L1-L314, 6 edges)
- `src/pages/BlogPostDetail.tsx` (L1-L525, 10 edges)
- `src/pages/Contact.tsx` (L1-L353, 4 edges)
- `src/pages/Dashboard/DashboardLayout.tsx` (L1-L191, 7 edges)
- `src/pages/Dashboard/GoogleAnalytics.tsx` (L1-L558, 6 edges)
- `src/pages/Dashboard/MyPlans.tsx` (L1-L153, 3 edges)
### Community 2: Checkout, Bookings & Accounting Sync (137 nodes, 13 files)
- `src/components/Admin/BookingDetailModal.tsx` (L1-L2238, 14 edges)
- `src/components/Admin/BookingInvoiceModal.tsx` (L1-L762, 11 edges)
- `src/components/Admin/BookingManager.tsx` (L1-L3496, 25 edges)
- `src/components/Admin/BookingReports.tsx` (L1-L633, 15 edges)
- `src/components/Admin/ImportBooking.tsx` (L1-L487, 10 edges)
- `src/components/Admin/InvoiceHub.tsx` (L1-L626, 14 edges)
- `src/components/Admin/ManualBookingModal.tsx` (L1-L3060, 21 edges)
- `src/components/Admin/RfidBookingDetailModal.tsx` (L1-L959, 10 edges)
- `src/components/TourDetails/BookingForm.tsx` (L1-L337, 8 edges)
- `src/pages/BookingSuccess.tsx` (L1-L424, 7 edges)
- `src/pages/BookingTracker.tsx` (L1-L262, 5 edges)
- `src/pages/Checkout.tsx` (L1-L3252, 14 edges)
### Community 3: Admin Dashboard & Inventory Management (729 nodes, 63 files)
- `src/components/Admin/AIHubManager.tsx` (L1-L848, 5 edges)
- `src/components/Admin/Accounting/AccountingBanking.tsx` (L1-L626, 6 edges)
- `src/components/Admin/Accounting/AccountingDashboard.tsx` (L1-L527, 5 edges)
- `src/components/Admin/Accounting/AccountingItems.tsx` (L1-L397, 4 edges)
- `src/components/Admin/Accounting/AccountingPurchases.tsx` (L1-L546, 7 edges)
- `src/components/Admin/Accounting/AccountingReports.tsx` (L1-L438, 4 edges)
- `src/components/Admin/Accounting/AccountingSales.tsx` (L1-L771, 4 edges)
- `src/components/Admin/Accounting/accountingTypes.ts` (L1-L237, 35 edges)
- `src/components/Admin/AdminSidebar.tsx` (L1-L874, 10 edges)
- `src/components/Admin/AgentDetailDrawer.tsx` (L1-L2277, 20 edges)
- `src/components/Admin/AgentManagementHub.tsx` (L1-L1134, 12 edges)
- `src/components/Admin/BandRefillModal.tsx` (L1-L714, 11 edges)
### Community 4: Enterprise Plugins (Accounting, POS, RFID, CRM, OTA) (117 nodes, 8 files)
- `src/plugins/AccountingPlugin.tsx` (L1-L1662, 36 edges)
- `src/plugins/CRMPlugin.tsx` (L1-L2228, 15 edges)
- `src/plugins/KioskPlugin.tsx` (L1-L978, 8 edges)
- `src/plugins/OTAPlugin.tsx` (L1-L435, 7 edges)
- `src/plugins/POSPlugin.tsx` (L1-L2574, 18 edges)
- `src/plugins/PluginContext.tsx` (L1-L2913, 67 edges)
- `src/plugins/PluginMarketplace.tsx` (L1-L689, 5 edges)
- `src/plugins/RFIDPlugin.tsx` (L1-L1427, 17 edges)
### Community 5: Firebase, Auth & Context Providers (537 nodes, 51 files)
- `src/lib/AuthContext.tsx` (L1-L67, 11 edges)
- `src/lib/CurrencyContext.tsx` (L1-L122, 7 edges)
- `src/lib/SettingsContext.tsx` (L1-L130, 33 edges)
- `src/lib/authRedirect.ts` (L1-L294, 8 edges)
- `src/lib/bookingPayment.ts` (L1-L580, 32 edges)
- `src/lib/casplaConfig.ts` (L1-L24, 5 edges)
- `src/lib/casplaPdfCatalogData.ts` (L1-L1830, 13 edges)
- `src/lib/catalogJsonSync.ts` (L1-L392, 16 edges)
- `src/lib/categoryModules.ts` (L1-L409, 29 edges)
- `src/lib/cloudflare-images.ts` (L1-L72, 3 edges)
- `src/lib/commissionEngine.ts` (L1-L745, 38 edges)
- `src/lib/companySettings.ts` (L1-L196, 11 edges)
### Community 6: Shared UI Components & Modals (99 nodes, 28 files)
- `src/components/CatalogProductView.tsx` (L1-L592, 9 edges)
- `src/components/Chatbot.tsx` (L1-L234, 5 edges)
- `src/components/CurrencySwitcher.tsx` (L1-L122, 4 edges)
- `src/components/Footer.tsx` (L1-L91, 4 edges)
- `src/components/FormattedPrice.tsx` (L1-L20, 11 edges)
- `src/components/GlobalPopup.tsx` (L1-L147, 5 edges)
- `src/components/Header.tsx` (L1-L792, 8 edges)
- `src/components/Home/BlogSection.tsx` (L1-L227, 5 edges)
- `src/components/Home/MobileHomeHeader.tsx` (L1-L149, 6 edges)
- `src/components/Home/ReviewSlider.tsx` (L1-L231, 4 edges)
- `src/components/Home/SearchForm.tsx` (L1-L54, 3 edges)
- `src/components/Home/TopRatedTours.tsx` (L1-L174, 5 edges)
### Community 7: Firestore Collections & Security Schema (71 nodes, 0 files)


## Firestore Collections & Data Flow
- **`bookings`** (72 refs) — Writes: [src/components/Admin/BandReturnCleanModal.tsx:L533, src/components/Admin/BookingManager.tsx:L875, src/components/Admin/BookingManager.tsx:L903, src/components/Admin/BookingManager.tsx:L990] | Reads: [src/components/Admin/BookingReports.tsx:L101, src/components/Admin/DatabaseBackupResetManager.tsx:L828, src/components/Admin/ImportBooking.tsx:L95, src/components/Admin/ManualBookingModal.tsx:L524]
- **`rfid_wristbands`** (55 refs) — Writes: [src/components/Admin/BandRefillModal.tsx:L222, src/components/Admin/CasplaActivityScanner.tsx:L107, src/components/Admin/CasplaTopupTerminal.tsx:L122, src/components/Admin/CasplaTopupTerminal.tsx:L178] | Reads: [src/components/Admin/BandReturnCleanModal.tsx:L343, src/components/Admin/BookingReports.tsx:L112, src/components/Admin/ManualBookingModal.tsx:L525, src/components/Admin/PayoutManager.tsx:L199]
- **`users`** (31 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L559, src/components/Admin/RbacRoleManager.tsx:L160, src/components/Admin/RbacRoleManager.tsx:L300, src/components/Admin/RbacRoleManager.tsx:L466] | Reads: [src/components/Admin/ManualBookingModal.tsx:L522, src/components/Admin/OtaImportModal.tsx:L130, src/components/Admin/PayoutManager.tsx:L219, src/components/Admin/RbacRoleManager.tsx:L226]
- **`tours`** (30 refs) — Writes: [src/pages/Admin.tsx:L1182, src/pages/Admin.tsx:L1242, src/pages/Admin.tsx:L1270, src/pages/Admin.tsx:L7688] | Reads: [src/components/Admin/AgentDetailDrawer.tsx:L286, src/components/Admin/ImportBooking.tsx:L47, src/components/Admin/InventoryManager.tsx:L328, src/components/Admin/ManualBookingModal.tsx:L398]
- **`nfc_transactions`** (30 refs) — Writes: [src/components/Admin/BandRefillModal.tsx:L250, src/components/Admin/BandReturnCleanModal.tsx:L435, src/components/Admin/CasplaActivityScanner.tsx:L125, src/components/Admin/CasplaFastboatGate.tsx:L94] | Reads: [src/components/Admin/CasplaReportingSuite.tsx:L21, src/components/Admin/CasplaTopupTerminal.tsx:L67, src/components/Admin/PosTransactionsAndReport.tsx:L173, src/components/Admin/RoleHomeWorkspaces.tsx:L626]
- **`settings`** (28 refs) — Writes: [src/components/Admin/GeneralSettings.tsx:L131, src/components/Admin/RbacRoleManager.tsx:L369, src/lib/casplaPdfCatalogData.ts:L1793, src/lib/companySettings.ts:L136] | Reads: [src/components/Admin/GeneralSettings.tsx:L106, src/components/Admin/nfcHubHelpers.ts:L988, src/components/Admin/nfcHubHelpers.ts:L1065, src/lib/SettingsContext.tsx:L47]
- **`rfid_logs`** (23 refs) — Writes: [src/components/Admin/BandRefillModal.tsx:L280, src/components/Admin/BandReturnCleanModal.tsx:L465, src/components/Admin/BookingManager.tsx:L760, src/components/Admin/NfcWriteView.tsx:L931] | Reads: [src/components/Admin/PosTransactionsAndReport.tsx:L182, src/components/Admin/nfcHubHelpers.ts:L813, src/pages/Dashboard/GoogleAnalytics.tsx:L90, src/plugins/RFIDPlugin.tsx:L174]
- **`agents`** (20 refs) — Writes: [src/components/Admin/AgentDetailDrawer.tsx:L692, src/components/Admin/AgentDetailDrawer.tsx:L740, src/components/Admin/AgentManagementHub.tsx:L475, src/components/Admin/AgentManagementHub.tsx:L519] | Reads: [src/components/Admin/AgentManagementHub.tsx:L105, src/components/Admin/ManualBookingModal.tsx:L521, src/components/Admin/OtaImportModal.tsx:L129, src/components/Admin/PayoutManager.tsx:L209]
- **`accounting_transactions`** (14 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L665, src/lib/offlineOpsQueue.ts:L599, src/lib/systemLogger.ts:L160, src/pages/Admin.tsx:L6383] | Reads: [src/components/Admin/SuperadminBusinessDashboard.tsx:L327, src/plugins/AccountingPlugin.tsx:L300]
- **`accounting_journals`** (12 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L363, src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L554, src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L259, src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx:L296] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L148, src/components/Admin/SuperadminBusinessDashboard.tsx:L328]
- **`category_products`** (11 refs) — Writes: [src/components/Admin/CategoryModuleHub.tsx:L484, src/components/Admin/CategoryModuleHub.tsx:L501, src/components/Admin/CategoryModuleHub.tsx:L516, src/components/Admin/CategoryModuleHub.tsx:L598] | Reads: [src/components/Admin/AgentDetailDrawer.tsx:L275, src/components/Admin/CategoryModuleHub.tsx:L225, src/components/Admin/ManualBookingModal.tsx:L364, src/components/Admin/RedeemTopUpStation.tsx:L195]
- **`accounting_bills`** (11 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L640, src/lib/systemLogger.ts:L162, src/pages/Admin.tsx:L6385, src/plugins/AccountingPlugin.tsx:L260] | Reads: [src/components/Admin/PayoutManager.tsx:L232, src/components/Admin/SuperadminBusinessDashboard.tsx:L326, src/lib/useEntityDirectory.ts:L103]
- **`pos_orders`** (10 refs) — Writes: [src/lib/offlineOpsQueue.ts:L618, src/plugins/POSPlugin.tsx:L1085, src/plugins/POSPlugin.tsx:L1733] | Reads: [src/components/Admin/PosTransactionsAndReport.tsx:L164, src/components/Admin/RoleHomeWorkspaces.tsx:L627, src/components/Admin/SuperadminBusinessDashboard.tsx:L324, src/components/Admin/TransactionsHub.tsx:L196]
- **`accounting_entries`** (10 refs) — Writes: [src/components/Admin/RedeemTopUpStation.tsx:L1331, src/components/Admin/UnifiedCounterStation.tsx:L2099, src/lib/systemLogger.ts:L159, src/pages/Admin.tsx:L6382] | Reads: [none]
- **`reviews`** (10 refs) — Writes: [src/components/TourDetails/ReviewSection.tsx:L162, src/pages/Admin.tsx:L1172, src/pages/Dashboard/Bookings.tsx:L201] | Reads: [src/components/Home/ReviewSlider.tsx:L19, src/components/TourDetails/ReviewSection.tsx:L65, src/pages/Admin.tsx:L1134, src/pages/Admin.tsx:L1175]
- **`accounting_docs`** (9 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx:L331, src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx:L386, src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx:L434, src/lib/bookingPayment.ts:L258] | Reads: [src/components/Admin/AgentDetailDrawer.tsx:L294, src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L186, src/components/Admin/InvoiceHub.tsx:L98, src/pages/AgentPortal.tsx:L419]
- **`inventory`** (9 refs) — Writes: [src/pages/Admin.tsx:L9051] | Reads: [src/components/Admin/BulkAvailabilityModal.tsx:L64, src/components/TourDetails/BookingForm.tsx:L37, src/pages/Admin.tsx:L8820, src/pages/Admin.tsx:L8877]
- **`posts`** (9 refs) — Writes: [src/pages/Admin.tsx:L8207, src/pages/Admin.tsx:L8229] | Reads: [src/components/Home/BlogSection.tsx:L20, src/pages/Admin.tsx:L5438, src/pages/Admin.tsx:L8180, src/pages/BlogArchive.tsx:L43]
- **`aiFaqs`** (8 refs) — Writes: [src/components/Admin/AIHubManager.tsx:L131, src/components/Admin/AIHubManager.tsx:L154, src/components/Admin/AIHubManager.tsx:L250] | Reads: [src/components/Admin/AIHubManager.tsx:L85, src/components/Admin/AIHubManager.tsx:L122, src/pages/AIHub.tsx:L89, src/pages/AIHub.tsx:L134]
- **`crm_contacts`** (8 refs) — Writes: [src/plugins/CRMPlugin.tsx:L681] | Reads: [src/components/Admin/CustomerDatabaseView.tsx:L191, src/components/Admin/ManualBookingModal.tsx:L523, src/components/Admin/OtaImportModal.tsx:L131, src/lib/useEntityDirectory.ts:L66]
- **`erp_journals`** (7 refs) — Writes: [src/lib/erpBlueprintEngine.ts:L500] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L109, src/components/Admin/EnterpriseAccounting/accountingReset.ts:L161, src/components/Admin/SuperadminBusinessDashboard.tsx:L329, src/lib/erpBlueprintEngine.ts:L534]
- **`meals`** (7 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L341, src/components/Admin/ManualBookingModal.tsx:L518, src/components/Admin/OtaImportModal.tsx:L126, src/components/Admin/RoleHomeWorkspaces.tsx:L597]
- **`rentals`** (7 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L346, src/components/Admin/ManualBookingModal.tsx:L519, src/components/Admin/OtaImportModal.tsx:L127, src/components/Admin/RoleHomeWorkspaces.tsx:L598]
- **`aiTips`** (6 refs) — Writes: [src/components/Admin/AIHubManager.tsx:L178, src/components/Admin/AIHubManager.tsx:L199, src/components/Admin/AIHubManager.tsx:L271] | Reads: [src/components/Admin/AIHubManager.tsx:L92, src/components/Admin/AIHubManager.tsx:L170, src/pages/AIHub.tsx:L96]
- **`payouts`** (6 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L587, src/plugins/AccountingPlugin.tsx:L1380] | Reads: [src/components/Admin/AgentManagementHub.tsx:L117, src/components/Admin/PayoutManager.tsx:L253, src/lib/posAddonEngine.ts:L1169, src/pages/AgentPortal.tsx:L409]
- **`communicationSettings`** (6 refs) — Writes: [src/pages/Admin.tsx:L4127] | Reads: [src/components/Admin/BookingManager.tsx:L960, src/pages/Admin.tsx:L4054, src/pages/Admin.tsx:L6540, src/pages/Admin.tsx:L6892]
- **`activities`** (6 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L336, src/components/Admin/ManualBookingModal.tsx:L517, src/components/Admin/OtaImportModal.tsx:L125, src/plugins/AccountingPlugin.tsx:L363]
- **`merchandise`** (6 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L351, src/components/Admin/ManualBookingModal.tsx:L520, src/components/Admin/OtaImportModal.tsx:L128, src/components/Admin/RoleHomeWorkspaces.tsx:L599]
- **`supportTickets`** (6 refs) — Writes: [src/components/Admin/TicketManager.tsx:L683, src/components/Admin/TicketManager.tsx:L701, src/pages/Dashboard/Tickets.tsx:L103, src/pages/Dashboard/Tickets.tsx:L132] | Reads: [src/components/Admin/TicketManager.tsx:L108, src/pages/Dashboard/Tickets.tsx:L33]
- **`guides`** (6 refs) — Writes: [src/pages/Admin.tsx:L8613, src/pages/Admin.tsx:L8635, src/pages/Admin.tsx:L8650] | Reads: [src/lib/useEntityDirectory.ts:L113, src/pages/Admin.tsx:L6523, src/pages/Admin.tsx:L8592]
- **`inquiries`** (6 refs) — Writes: [src/pages/AIPlanner.tsx:L140, src/pages/Admin.tsx:L9138, src/pages/Admin.tsx:L9160, src/plugins/CRMPlugin.tsx:L1668] | Reads: [src/pages/Admin.tsx:L6461, src/plugins/CRMPlugin.tsx:L336]
- **`globalAddOns`** (6 refs) — Writes: [src/pages/Admin.tsx:L3325, src/pages/Admin.tsx:L3354] | Reads: [src/pages/Admin.tsx:L6507, src/pages/Dashboard/Bookings.tsx:L228, src/plugins/AccountingPlugin.tsx:L383, src/plugins/KioskPlugin.tsx:L124]
- **`ota_channels`** (6 refs) — Writes: [src/plugins/OTAPlugin.tsx:L135, src/plugins/OTAPlugin.tsx:L144, src/plugins/OTAPlugin.tsx:L151, src/plugins/OTAPlugin.tsx:L162] | Reads: [src/plugins/OTAPlugin.tsx:L44, src/plugins/OTAPlugin.tsx:L85]
- **`agent_payment_submissions`** (5 refs) — Writes: [src/components/Admin/AgentDetailDrawer.tsx:L881, src/components/Admin/AgentDetailDrawer.tsx:L904, src/pages/AgentPortal.tsx:L1162] | Reads: [src/components/Admin/AgentDetailDrawer.tsx:L306, src/pages/AgentPortal.tsx:L429]
- **`accounting_settings`** (5 refs) — Writes: [src/components/Admin/DatabaseBackupResetManager.tsx:L1273, src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L466, src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L326, src/components/Admin/EnterpriseAccounting/accountingReset.ts:L182] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L224]
- **`fixed_assets`** (5 refs) — Writes: [src/components/Admin/FixedAssetsDepreciation.tsx:L146, src/components/Admin/FixedAssetsDepreciation.tsx:L537] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L133, src/components/Admin/FixedAssetsDepreciation.tsx:L70, src/lib/erpBlueprintEngine.ts:L951]
- **`ingredients`** (5 refs) — Writes: [src/components/Admin/RestaurantFnbHub.tsx:L259, src/components/Admin/RestaurantFnbHub.tsx:L291] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L141, src/components/Admin/RestaurantFnbHub.tsx:L108, src/lib/erpBlueprintEngine.ts:L667]
- **`delete_requests`** (5 refs) — Writes: [src/lib/systemLogger.ts:L123, src/lib/systemLogger.ts:L166, src/lib/systemLogger.ts:L201] | Reads: [src/components/Admin/SystemLogsView.tsx:L90, src/lib/systemLogger.ts:L232]
- **`categories`** (5 refs) — Writes: [none] | Reads: [src/components/Home/MobileHomeHeader.tsx:L31, src/pages/Admin.tsx:L6457, src/pages/Home.tsx:L351, src/pages/PriceList.tsx:L28]
- **`popups`** (4 refs) — Writes: [src/components/Admin/PopupManager.tsx:L74, src/components/Admin/PopupManager.tsx:L90] | Reads: [src/components/Admin/PopupManager.tsx:L45, src/components/GlobalPopup.tsx:L46]
- **`coupons`** (4 refs) — Writes: [src/pages/Admin.tsx:L538, src/pages/Admin.tsx:L586] | Reads: [src/pages/Admin.tsx:L6515, src/pages/Checkout.tsx:L805]
- **`urgencyPoints`** (4 refs) — Writes: [src/pages/Admin.tsx:L3177, src/pages/Admin.tsx:L3205] | Reads: [src/pages/Admin.tsx:L6519, src/pages/TourDetail.tsx:L133]
- **`globalTransports`** (4 refs) — Writes: [src/pages/Admin.tsx:L3490, src/pages/Admin.tsx:L3532] | Reads: [src/pages/Admin.tsx:L6511, src/pages/Checkout.tsx:L677]
- **`crm_deals`** (4 refs) — Writes: [src/plugins/CRMPlugin.tsx:L799, src/plugins/CRMPlugin.tsx:L821, src/plugins/CRMPlugin.tsx:L838] | Reads: [src/plugins/CRMPlugin.tsx:L261]
- **`product_bundles`** (3 refs) — Writes: [src/components/Admin/DepartmentalAccountingSuite.tsx:L356, src/components/Admin/DepartmentalAccountingSuite.tsx:L1128] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L149]
- **`accounting_vouchers`** (3 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L519, src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L582] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L174]
- **`accounting_inventory_items`** (3 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L164, src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L221] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L198]
- **`pos_shifts`** (3 refs) — Writes: [src/components/Admin/PosShiftZReport.tsx:L323, src/components/Admin/PosShiftZReport.tsx:L369] | Reads: [src/components/Admin/PosShiftZReport.tsx:L250]
- **`restaurant_menus`** (3 refs) — Writes: [src/components/Admin/RestaurantFnbHub.tsx:L228, src/components/Admin/RestaurantFnbHub.tsx:L810] | Reads: [src/components/Admin/RestaurantFnbHub.tsx:L96]
- **`saved_itineraries`** (3 refs) — Writes: [src/pages/AIPlanner.tsx:L171, src/pages/Dashboard/MyPlans.tsx:L56] | Reads: [src/pages/Dashboard/MyPlans.tsx:L19]
- **`pages`** (3 refs) — Writes: [src/pages/Admin.tsx:L756, src/pages/Admin.tsx:L896] | Reads: [src/pages/Admin.tsx:L735]
- **`locationMeta`** (3 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L6503, src/pages/Destinations.tsx:L17, src/pages/Tours.tsx:L93]
- **`erp_accounts`** (2 refs) — Writes: [none] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L95, src/lib/erpBlueprintEngine.ts:L1004]
- **`nfc_tap_logs`** (2 refs) — Writes: [none] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L123, src/lib/erpBlueprintEngine.ts:L608]
- **`accounting_coa`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L316] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L141]
- **`accounting_currencies`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L410] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L160]
- **`accounting_budgets`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L441] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L167]
- **`accounting_inventory_moves`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L204] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L205]
- **`accounting_tax_records`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L294] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L217]
- **`analytics_pageviews`** (2 refs) — Writes: [none] | Reads: [src/components/Admin/SimpleAnalyticsDashboard.tsx:L29, src/lib/simpleAnalytics.ts:L60]
- **`system_logs`** (2 refs) — Writes: [src/lib/systemLogger.ts:L78] | Reads: [src/components/Admin/SystemLogsView.tsx:L63]
- **`tourLabels`** (2 refs) — Writes: [none] | Reads: [src/lib/SettingsContext.tsx:L71, src/pages/Admin.tsx:L6536]
- **`accounting_items`** (2 refs) — Writes: [src/plugins/AccountingPlugin.tsx:L268, src/plugins/AccountingPlugin.tsx:L1257] | Reads: [none]
- **`waivers`** (2 refs) — Writes: [src/plugins/KioskPlugin.tsx:L326] | Reads: [src/plugins/KioskPlugin.tsx:L151]
- **`accounting_accounts`** (2 refs) — Writes: [src/plugins/PluginContext.tsx:L2866] | Reads: [src/plugins/PluginContext.tsx:L2851]
- **`whatsapp_chats`** (1 refs) — Writes: [none] | Reads: [src/components/Admin/TicketManager.tsx:L524]
- **`whatsapp_messages`** (1 refs) — Writes: [none] | Reads: [src/components/Admin/TicketManager.tsx:L595]
- **`uploads`** (1 refs) — Writes: [src/lib/imgbb.ts:L167] | Reads: [none]
- **`email_logs`** (1 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L3750]
- **`tourTypes`** (1 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L6483]
- **`ota_sync_logs`** (1 refs) — Writes: [src/plugins/OTAPlugin.tsx:L57] | Reads: [none]

## Fast Line-Range Index for Large Files
- `Admin` (component, 6525 lines) -> `src/pages/Admin.tsx` **`L5286-L11810`**
- `UnifiedCounterStation` (component, 4369 lines) -> `src/components/Admin/UnifiedCounterStation.tsx` **`L240-L4608`**
- `RoleHomeWorkspaces` (component, 3706 lines) -> `src/components/Admin/RoleHomeWorkspaces.tsx` **`L513-L4218`**
- `BookingManager` (component, 3406 lines) -> `src/components/Admin/BookingManager.tsx` **`L90-L3495`**
- `InventoryManager` (component, 2813 lines) -> `src/components/Admin/InventoryManager.tsx` **`L260-L3072`**
- `ManualBookingModal` (component, 2811 lines) -> `src/components/Admin/ManualBookingModal.tsx` **`L249-L3059`**
- `NfcWriteView` (component, 2802 lines) -> `src/components/Admin/NfcWriteView.tsx` **`L114-L2915`**
- `POSPlugin` (component, 2441 lines) -> `src/plugins/POSPlugin.tsx` **`L133-L2573`**
- `DatabaseBackupResetManager` (component, 2337 lines) -> `src/components/Admin/DatabaseBackupResetManager.tsx` **`L532-L2868`**
- `RedeemTopUpStation` (component, 2226 lines) -> `src/components/Admin/RedeemTopUpStation.tsx` **`L176-L2401`**
- `BookingDetailModal` (component, 2170 lines) -> `src/components/Admin/BookingDetailModal.tsx` **`L66-L2235`**
- `AgentDetailDrawer` (component, 2110 lines) -> `src/components/Admin/AgentDetailDrawer.tsx` **`L167-L2276`**
- `CRMPlugin` (component, 2069 lines) -> `src/plugins/CRMPlugin.tsx` **`L159-L2227`**
- `SuperadminBusinessDashboard` (component, 1711 lines) -> `src/components/Admin/SuperadminBusinessDashboard.tsx` **`L238-L1948`**
- `AccountingSectionCore` (component, 1659 lines) -> `src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx` **`L80-L1738`**
- `OtaImportModal` (component, 1600 lines) -> `src/components/Admin/OtaImportModal.tsx` **`L52-L1651`**
- `PosTransactionsAndReport` (component, 1487 lines) -> `src/components/Admin/PosTransactionsAndReport.tsx` **`L111-L1597`**
- `CommunicationManager` (component, 1464 lines) -> `src/pages/Admin.tsx` **`L3719-L5182`**
- `AccountingPlugin` (component, 1448 lines) -> `src/plugins/AccountingPlugin.tsx` **`L214-L1661`**
- `CategoryModuleHub` (component, 1375 lines) -> `src/components/Admin/CategoryModuleHub.tsx` **`L160-L1534`**
- `AccountingSectionOpsTax` (component, 1339 lines) -> `src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx` **`L83-L1421`**
- `OperationalDashboard` (component, 1334 lines) -> `src/components/Admin/OperationalDashboard.tsx` **`L140-L1473`**
- `RFIDPlugin` (component, 1314 lines) -> `src/plugins/RFIDPlugin.tsx` **`L113-L1426`**
- `PayoutManager` (component, 1296 lines) -> `src/components/Admin/PayoutManager.tsx` **`L128-L1423`**
- `TransactionsHub` (component, 1218 lines) -> `src/components/Admin/TransactionsHub.tsx` **`L169-L1386`**
- `RbacRoleManager` (component, 1205 lines) -> `src/components/Admin/RbacRoleManager.tsx` **`L56-L1260`**
- `UserManager` (component, 1155 lines) -> `src/pages/Admin.tsx` **`L1642-L2796`**
- `RestaurantFnbHub` (component, 1143 lines) -> `src/components/Admin/RestaurantFnbHub.tsx` **`L53-L1195`**
- `DepartmentalAccountingSuite` (component, 1099 lines) -> `src/components/Admin/DepartmentalAccountingSuite.tsx` **`L58-L1156`**
- `AgentManagementHub` (component, 1081 lines) -> `src/components/Admin/AgentManagementHub.tsx` **`L53-L1133`**
- `GeneralSettings` (component, 923 lines) -> `src/components/Admin/GeneralSettings.tsx` **`L70-L992`**
- `RfidBookingDetailModal` (component, 919 lines) -> `src/components/Admin/RfidBookingDetailModal.tsx` **`L40-L958`**
- `KioskPlugin` (component, 919 lines) -> `src/plugins/KioskPlugin.tsx` **`L59-L977`**
- `BandReturnCleanModal` (component, 908 lines) -> `src/components/Admin/BandReturnCleanModal.tsx` **`L93-L1000`**
- `CustomerDatabaseView` (component, 882 lines) -> `src/components/Admin/CustomerDatabaseView.tsx` **`L171-L1052`**
- `TicketManager` (component, 861 lines) -> `src/components/Admin/TicketManager.tsx` **`L42-L902`**
- `CasplaTopupTerminal` (component, 816 lines) -> `src/components/Admin/CasplaTopupTerminal.tsx` **`L31-L846`**
- `AIHubManager` (component, 791 lines) -> `src/components/Admin/AIHubManager.tsx` **`L57-L847`**
- `AdminSidebar` (component, 758 lines) -> `src/components/Admin/AdminSidebar.tsx` **`L116-L873`**
- `AccountingSales` (component, 754 lines) -> `src/components/Admin/Accounting/AccountingSales.tsx` **`L17-L770`**