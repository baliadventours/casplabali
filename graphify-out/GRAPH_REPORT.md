# Graph Report - Bali Adventours Codebase (2026-12-14)

## Corpus Check
- **Total Source Files Indexed**: 181
- **Total Lines of Code**: 135,138
- **Total Graph Nodes**: 1669 (165 components, 870 functions, 355 interfaces, 70 Firestore collections)
- **Total Graph Edges**: 2751 (100% AST-extracted with exact `L<start>-L<end>` line spans)

## Summary
- **Token Reduction Strategy**: Instead of scanning multi-thousand-line files like `src/pages/Admin.tsx` or `src/pages/Checkout.tsx`, read this report or `graphify-out/wiki/index.md` to jump directly to exact `L<start>-L<end>` line ranges.
- **Product Verticals**: Supports 5 full-stack sellable product categories: **Tours** (`tours`), **Activities** (`activities`), **Meals** (`meals`), **Rentals** (`rentals`), and **Merchandise** (`merchandise`), all synced to `Checkout.tsx`, `InventoryManager.tsx`, and the double-entry accounting ledger (`PluginContext.tsx`).

## God Nodes (Most Connected Abstractions)
1. `src/types.ts` (file) — **139 connections** | `src/types.ts` `L1-L979`
2. `src/lib/firebase.ts` (file) — **109 connections** | `src/lib/firebase.ts` `L1-L142`
3. `src/lib/utils.ts` (file) — **91 connections** | `src/lib/utils.ts` `L1-L269`
4. `src/pages/Admin.tsx` (file) — **80 connections** | `src/pages/Admin.tsx` `L1-L11966`
5. `src/components/Admin/nfcHubHelpers.ts` (file) — **74 connections** | `src/components/Admin/nfcHubHelpers.ts` `L1-L1176`
6. `firestore:bookings` (collection) — **71 connections** | `firestore.rules` 
7. `src/plugins/PluginContext.tsx` (file) — **62 connections** | `src/plugins/PluginContext.tsx` `L1-L2732`
8. `src/lib/rbac.ts` (file) — **57 connections** | `src/lib/rbac.ts` `L1-L1115`
9. `Admin` (component) — **57 connections** | `src/pages/Admin.tsx` `L5446-L11965`
10. `firestore:rfid_wristbands` (collection) — **54 connections** | `firestore.rules` 
11. `src/lib/nfcEngine.ts` (file) — **43 connections** | `src/lib/nfcEngine.ts` `L1-L770`
12. `src/lib/erpBlueprintEngine.ts` (file) — **39 connections** | `src/lib/erpBlueprintEngine.ts` `L1-L1037`
13. `src/lib/commissionEngine.ts` (file) — **38 connections** | `src/lib/commissionEngine.ts` `L1-L745`
14. `src/plugins/AccountingPlugin.tsx` (file) — **36 connections** | `src/plugins/AccountingPlugin.tsx` `L1-L1662`
15. `server.ts` (file) — **35 connections** | `server.ts` `L1-L3741`

## Community Hubs
### Community 0: Core & Entry Points (101 nodes, 4 files)
- `server.ts` (L1-L3741, 35 edges)
- `src/App.tsx` (L1-L241, 17 edges)
- `src/main.tsx` (L1-L31, 0 edges)
- `src/types.ts` (L1-L979, 139 edges)
### Community 1: Public Storefront & Catalog (Tours, Activities, Meals, Rentals, Merch) (131 nodes, 28 files)
- `src/pages/AIHub.tsx` (L1-L587, 7 edges)
- `src/pages/AIPlanner.tsx` (L1-L1198, 5 edges)
- `src/pages/About.tsx` (L1-L371, 4 edges)
- `src/pages/Activities.tsx` (L1-L19, 2 edges)
- `src/pages/Auth.tsx` (L1-L480, 8 edges)
- `src/pages/BlogArchive.tsx` (L1-L314, 6 edges)
- `src/pages/BlogPostDetail.tsx` (L1-L524, 9 edges)
- `src/pages/Contact.tsx` (L1-L353, 4 edges)
- `src/pages/Dashboard/DashboardLayout.tsx` (L1-L191, 7 edges)
- `src/pages/Dashboard/GoogleAnalytics.tsx` (L1-L558, 6 edges)
- `src/pages/Dashboard/MyPlans.tsx` (L1-L153, 3 edges)
- `src/pages/Dashboard/Overview.tsx` (L1-L264, 4 edges)
### Community 2: Checkout, Bookings & Accounting Sync (117 nodes, 11 files)
- `src/components/Admin/BookingDetailModal.tsx` (L1-L2068, 14 edges)
- `src/components/Admin/BookingManager.tsx` (L1-L3274, 24 edges)
- `src/components/Admin/BookingReports.tsx` (L1-L633, 15 edges)
- `src/components/Admin/ImportBooking.tsx` (L1-L487, 10 edges)
- `src/components/Admin/ManualBookingModal.tsx` (L1-L3108, 21 edges)
- `src/components/Admin/RfidBookingDetailModal.tsx` (L1-L959, 10 edges)
- `src/components/TourDetails/BookingForm.tsx` (L1-L337, 8 edges)
- `src/pages/BookingSuccess.tsx` (L1-L424, 7 edges)
- `src/pages/BookingTracker.tsx` (L1-L262, 5 edges)
- `src/pages/Checkout.tsx` (L1-L3252, 14 edges)
- `src/pages/Dashboard/Bookings.tsx` (L1-L1025, 8 edges)
### Community 3: Admin Dashboard & Inventory Management (636 nodes, 58 files)
- `src/components/Admin/AIHubManager.tsx` (L1-L848, 5 edges)
- `src/components/Admin/Accounting/AccountingBanking.tsx` (L1-L626, 6 edges)
- `src/components/Admin/Accounting/AccountingDashboard.tsx` (L1-L527, 5 edges)
- `src/components/Admin/Accounting/AccountingItems.tsx` (L1-L397, 4 edges)
- `src/components/Admin/Accounting/AccountingPurchases.tsx` (L1-L546, 7 edges)
- `src/components/Admin/Accounting/AccountingReports.tsx` (L1-L438, 4 edges)
- `src/components/Admin/Accounting/AccountingSales.tsx` (L1-L771, 4 edges)
- `src/components/Admin/Accounting/accountingTypes.ts` (L1-L237, 35 edges)
- `src/components/Admin/AdminSidebar.tsx` (L1-L744, 10 edges)
- `src/components/Admin/AgentDetailDrawer.tsx` (L1-L1537, 18 edges)
- `src/components/Admin/AgentManagementHub.tsx` (L1-L1061, 12 edges)
- `src/components/Admin/BandRefillModal.tsx` (L1-L714, 11 edges)
### Community 4: Enterprise Plugins (Accounting, POS, RFID, CRM, OTA) (114 nodes, 8 files)
- `src/plugins/AccountingPlugin.tsx` (L1-L1662, 36 edges)
- `src/plugins/CRMPlugin.tsx` (L1-L2228, 15 edges)
- `src/plugins/KioskPlugin.tsx` (L1-L978, 8 edges)
- `src/plugins/OTAPlugin.tsx` (L1-L435, 7 edges)
- `src/plugins/POSPlugin.tsx` (L1-L2574, 18 edges)
- `src/plugins/PluginContext.tsx` (L1-L2732, 62 edges)
- `src/plugins/PluginMarketplace.tsx` (L1-L689, 5 edges)
- `src/plugins/RFIDPlugin.tsx` (L1-L1427, 17 edges)
### Community 5: Firebase, Auth & Context Providers (386 nodes, 42 files)
- `src/lib/AuthContext.tsx` (L1-L67, 10 edges)
- `src/lib/CurrencyContext.tsx` (L1-L122, 7 edges)
- `src/lib/SettingsContext.tsx` (L1-L125, 32 edges)
- `src/lib/authRedirect.ts` (L1-L274, 8 edges)
- `src/lib/bookingPayment.ts` (L1-L566, 28 edges)
- `src/lib/casplaConfig.ts` (L1-L24, 5 edges)
- `src/lib/casplaPdfCatalogData.ts` (L1-L1830, 13 edges)
- `src/lib/catalogJsonSync.ts` (L1-L392, 16 edges)
- `src/lib/categoryModules.ts` (L1-L412, 26 edges)
- `src/lib/cloudflare-images.ts` (L1-L72, 3 edges)
- `src/lib/commissionEngine.ts` (L1-L745, 38 edges)
- `src/lib/emailService.ts` (L1-L46, 7 edges)
### Community 6: Shared UI Components & Modals (114 nodes, 30 files)
- `src/components/CatalogProductView.tsx` (L1-L592, 9 edges)
- `src/components/Chatbot.tsx` (L1-L234, 5 edges)
- `src/components/CurrencySwitcher.tsx` (L1-L122, 4 edges)
- `src/components/Footer.tsx` (L1-L91, 4 edges)
- `src/components/FormattedPrice.tsx` (L1-L20, 11 edges)
- `src/components/GlobalPopup.tsx` (L1-L147, 5 edges)
- `src/components/Header.tsx` (L1-L794, 8 edges)
- `src/components/Home/BlogSection.tsx` (L1-L227, 5 edges)
- `src/components/Home/MobileHomeHeader.tsx` (L1-L149, 6 edges)
- `src/components/Home/ReviewSlider.tsx` (L1-L231, 4 edges)
- `src/components/Home/SearchForm.tsx` (L1-L54, 3 edges)
- `src/components/Home/TopRatedTours.tsx` (L1-L174, 5 edges)
### Community 7: Firestore Collections & Security Schema (70 nodes, 0 files)


## Firestore Collections & Data Flow
- **`bookings`** (71 refs) — Writes: [src/components/Admin/BandReturnCleanModal.tsx:L533, src/components/Admin/BookingManager.tsx:L846, src/components/Admin/BookingManager.tsx:L874, src/components/Admin/BookingManager.tsx:L961] | Reads: [src/components/Admin/BookingReports.tsx:L101, src/components/Admin/DatabaseBackupResetManager.tsx:L801, src/components/Admin/ImportBooking.tsx:L95, src/components/Admin/ManualBookingModal.tsx:L520]
- **`rfid_wristbands`** (54 refs) — Writes: [src/components/Admin/BandRefillModal.tsx:L222, src/components/Admin/CasplaActivityScanner.tsx:L107, src/components/Admin/CasplaTopupTerminal.tsx:L122, src/components/Admin/CasplaTopupTerminal.tsx:L178] | Reads: [src/components/Admin/BandReturnCleanModal.tsx:L343, src/components/Admin/BookingReports.tsx:L112, src/components/Admin/ManualBookingModal.tsx:L521, src/components/Admin/PayoutManager.tsx:L199]
- **`tours`** (31 refs) — Writes: [src/lib/authRedirect.ts:L141, src/pages/Admin.tsx:L1174, src/pages/Admin.tsx:L1234, src/pages/Admin.tsx:L1262] | Reads: [src/components/Admin/AgentDetailDrawer.tsx:L222, src/components/Admin/ImportBooking.tsx:L47, src/components/Admin/InventoryManager.tsx:L329, src/components/Admin/ManualBookingModal.tsx:L394]
- **`users`** (31 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L559, src/components/Admin/RbacRoleManager.tsx:L140, src/components/Admin/RbacRoleManager.tsx:L253, src/components/Admin/RbacRoleManager.tsx:L387] | Reads: [src/components/Admin/ManualBookingModal.tsx:L518, src/components/Admin/OtaImportModal.tsx:L130, src/components/Admin/PayoutManager.tsx:L219, src/components/Admin/RbacRoleManager.tsx:L192]
- **`nfc_transactions`** (27 refs) — Writes: [src/components/Admin/BandRefillModal.tsx:L250, src/components/Admin/BandReturnCleanModal.tsx:L435, src/components/Admin/CasplaActivityScanner.tsx:L125, src/components/Admin/CasplaFastboatGate.tsx:L94] | Reads: [src/components/Admin/CasplaReportingSuite.tsx:L21, src/components/Admin/CasplaTopupTerminal.tsx:L67, src/components/Admin/RoleHomeWorkspaces.tsx:L626, src/components/Admin/SuperadminBusinessDashboard.tsx:L259]
- **`settings`** (26 refs) — Writes: [src/components/Admin/GeneralSettings.tsx:L130, src/components/Admin/RbacRoleManager.tsx:L316, src/lib/casplaPdfCatalogData.ts:L1793, src/lib/otaChannels.ts:L114] | Reads: [src/components/Admin/GeneralSettings.tsx:L105, src/components/Admin/nfcHubHelpers.ts:L827, src/components/Admin/nfcHubHelpers.ts:L904, src/lib/SettingsContext.tsx:L47]
- **`rfid_logs`** (25 refs) — Writes: [src/components/Admin/BandRefillModal.tsx:L280, src/components/Admin/BandReturnCleanModal.tsx:L465, src/components/Admin/BookingManager.tsx:L731, src/components/Admin/NfcWriteView.tsx:L707] | Reads: [src/components/Admin/nfcHubHelpers.ts:L675, src/pages/Dashboard/GoogleAnalytics.tsx:L90, src/pages/MobileBandReader.tsx:L421, src/plugins/RFIDPlugin.tsx:L174]
- **`agents`** (17 refs) — Writes: [src/components/Admin/AgentDetailDrawer.tsx:L576, src/components/Admin/AgentDetailDrawer.tsx:L628, src/components/Admin/AgentManagementHub.tsx:L438, src/components/Admin/AgentManagementHub.tsx:L481] | Reads: [src/components/Admin/AgentManagementHub.tsx:L101, src/components/Admin/ManualBookingModal.tsx:L517, src/components/Admin/OtaImportModal.tsx:L129, src/components/Admin/PayoutManager.tsx:L209]
- **`accounting_transactions`** (13 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L665, src/lib/offlineOpsQueue.ts:L599, src/lib/systemLogger.ts:L160, src/pages/Admin.tsx:L6567] | Reads: [src/plugins/AccountingPlugin.tsx:L300]
- **`category_products`** (10 refs) — Writes: [src/components/Admin/CategoryModuleHub.tsx:L463, src/components/Admin/CategoryModuleHub.tsx:L480, src/components/Admin/CategoryModuleHub.tsx:L495] | Reads: [src/components/Admin/AgentDetailDrawer.tsx:L211, src/components/Admin/CategoryModuleHub.tsx:L204, src/components/Admin/ManualBookingModal.tsx:L360, src/components/Admin/RedeemTopUpStation.tsx:L175]
- **`accounting_journals`** (10 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L363, src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L554, src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L250, src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx:L290] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L120]
- **`accounting_bills`** (10 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L640, src/lib/systemLogger.ts:L162, src/pages/Admin.tsx:L6569, src/plugins/AccountingPlugin.tsx:L260] | Reads: [src/components/Admin/PayoutManager.tsx:L232, src/lib/useEntityDirectory.ts:L103]
- **`reviews`** (10 refs) — Writes: [src/components/TourDetails/ReviewSection.tsx:L162, src/pages/Admin.tsx:L1164, src/pages/Dashboard/Bookings.tsx:L204] | Reads: [src/components/Home/ReviewSlider.tsx:L19, src/components/TourDetails/ReviewSection.tsx:L65, src/pages/Admin.tsx:L1126, src/pages/Admin.tsx:L1167]
- **`inventory`** (9 refs) — Writes: [src/pages/Admin.tsx:L9249] | Reads: [src/components/Admin/BulkAvailabilityModal.tsx:L64, src/components/TourDetails/BookingForm.tsx:L37, src/pages/Admin.tsx:L9018, src/pages/Admin.tsx:L9075]
- **`accounting_entries`** (9 refs) — Writes: [src/components/Admin/RedeemTopUpStation.tsx:L1331, src/lib/systemLogger.ts:L159, src/pages/Admin.tsx:L6566, src/plugins/AccountingPlugin.tsx:L257] | Reads: [none]
- **`posts`** (9 refs) — Writes: [src/pages/Admin.tsx:L8392, src/pages/Admin.tsx:L8414] | Reads: [src/components/Home/BlogSection.tsx:L20, src/pages/Admin.tsx:L5595, src/pages/Admin.tsx:L8365, src/pages/BlogArchive.tsx:L43]
- **`aiFaqs`** (8 refs) — Writes: [src/components/Admin/AIHubManager.tsx:L131, src/components/Admin/AIHubManager.tsx:L154, src/components/Admin/AIHubManager.tsx:L250] | Reads: [src/components/Admin/AIHubManager.tsx:L85, src/components/Admin/AIHubManager.tsx:L122, src/pages/AIHub.tsx:L89, src/pages/AIHub.tsx:L134]
- **`crm_contacts`** (8 refs) — Writes: [src/plugins/CRMPlugin.tsx:L681] | Reads: [src/components/Admin/CustomerDatabaseView.tsx:L191, src/components/Admin/ManualBookingModal.tsx:L519, src/components/Admin/OtaImportModal.tsx:L131, src/lib/useEntityDirectory.ts:L66]
- **`pos_orders`** (8 refs) — Writes: [src/components/RedeemPwa/RedeemPosCatalogView.tsx:L405, src/lib/offlineOpsQueue.ts:L618, src/plugins/POSPlugin.tsx:L1085, src/plugins/POSPlugin.tsx:L1733] | Reads: [src/components/Admin/RoleHomeWorkspaces.tsx:L627, src/components/Admin/SuperadminBusinessDashboard.tsx:L260, src/pages/MobileBandReader.tsx:L401, src/plugins/POSPlugin.tsx:L315]
- **`accounting_docs`** (7 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx:L325, src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx:L380, src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx:L428, src/lib/bookingPayment.ts:L244] | Reads: [src/components/Admin/AgentDetailDrawer.tsx:L230, src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L158]
- **`meals`** (7 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L346, src/components/Admin/ManualBookingModal.tsx:L514, src/components/Admin/OtaImportModal.tsx:L126, src/components/Admin/RoleHomeWorkspaces.tsx:L597]
- **`rentals`** (7 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L351, src/components/Admin/ManualBookingModal.tsx:L515, src/components/Admin/OtaImportModal.tsx:L127, src/components/Admin/RoleHomeWorkspaces.tsx:L598]
- **`aiTips`** (6 refs) — Writes: [src/components/Admin/AIHubManager.tsx:L178, src/components/Admin/AIHubManager.tsx:L199, src/components/Admin/AIHubManager.tsx:L271] | Reads: [src/components/Admin/AIHubManager.tsx:L92, src/components/Admin/AIHubManager.tsx:L170, src/pages/AIHub.tsx:L96]
- **`communicationSettings`** (6 refs) — Writes: [src/pages/Admin.tsx:L4245] | Reads: [src/components/Admin/BookingManager.tsx:L931, src/pages/Admin.tsx:L4172, src/pages/Admin.tsx:L6708, src/pages/Admin.tsx:L7071]
- **`activities`** (6 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L341, src/components/Admin/ManualBookingModal.tsx:L513, src/components/Admin/OtaImportModal.tsx:L125, src/plugins/AccountingPlugin.tsx:L363]
- **`merchandise`** (6 refs) — Writes: [none] | Reads: [src/components/Admin/InventoryManager.tsx:L356, src/components/Admin/ManualBookingModal.tsx:L516, src/components/Admin/OtaImportModal.tsx:L128, src/components/Admin/RoleHomeWorkspaces.tsx:L599]
- **`supportTickets`** (6 refs) — Writes: [src/components/Admin/TicketManager.tsx:L683, src/components/Admin/TicketManager.tsx:L701, src/pages/Dashboard/Tickets.tsx:L103, src/pages/Dashboard/Tickets.tsx:L132] | Reads: [src/components/Admin/TicketManager.tsx:L108, src/pages/Dashboard/Tickets.tsx:L33]
- **`guides`** (6 refs) — Writes: [src/pages/Admin.tsx:L8811, src/pages/Admin.tsx:L8833, src/pages/Admin.tsx:L8848] | Reads: [src/lib/useEntityDirectory.ts:L113, src/pages/Admin.tsx:L6681, src/pages/Admin.tsx:L8781]
- **`inquiries`** (6 refs) — Writes: [src/pages/AIPlanner.tsx:L140, src/pages/Admin.tsx:L9336, src/pages/Admin.tsx:L9358, src/plugins/CRMPlugin.tsx:L1668] | Reads: [src/pages/Admin.tsx:L6616, src/plugins/CRMPlugin.tsx:L336]
- **`globalAddOns`** (6 refs) — Writes: [src/pages/Admin.tsx:L3443, src/pages/Admin.tsx:L3472] | Reads: [src/pages/Admin.tsx:L6662, src/pages/Dashboard/Bookings.tsx:L231, src/plugins/AccountingPlugin.tsx:L383, src/plugins/KioskPlugin.tsx:L124]
- **`ota_channels`** (6 refs) — Writes: [src/plugins/OTAPlugin.tsx:L135, src/plugins/OTAPlugin.tsx:L144, src/plugins/OTAPlugin.tsx:L151, src/plugins/OTAPlugin.tsx:L162] | Reads: [src/plugins/OTAPlugin.tsx:L44, src/plugins/OTAPlugin.tsx:L85]
- **`erp_journals`** (5 refs) — Writes: [src/lib/erpBlueprintEngine.ts:L498] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L109, src/lib/erpBlueprintEngine.ts:L532, src/lib/erpBlueprintEngine.ts:L818, src/lib/erpBlueprintEngine.ts:L970]
- **`fixed_assets`** (5 refs) — Writes: [src/components/Admin/FixedAssetsDepreciation.tsx:L146, src/components/Admin/FixedAssetsDepreciation.tsx:L537] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L133, src/components/Admin/FixedAssetsDepreciation.tsx:L70, src/lib/erpBlueprintEngine.ts:L969]
- **`ingredients`** (5 refs) — Writes: [src/components/Admin/RestaurantFnbHub.tsx:L259, src/components/Admin/RestaurantFnbHub.tsx:L291] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L141, src/components/Admin/RestaurantFnbHub.tsx:L108, src/lib/erpBlueprintEngine.ts:L665]
- **`delete_requests`** (5 refs) — Writes: [src/lib/systemLogger.ts:L123, src/lib/systemLogger.ts:L166, src/lib/systemLogger.ts:L201] | Reads: [src/components/Admin/SystemLogsView.tsx:L90, src/lib/systemLogger.ts:L232]
- **`categories`** (5 refs) — Writes: [none] | Reads: [src/components/Home/MobileHomeHeader.tsx:L31, src/pages/Admin.tsx:L6612, src/pages/Home.tsx:L351, src/pages/PriceList.tsx:L28]
- **`payouts`** (4 refs) — Writes: [src/components/Admin/PayoutManager.tsx:L587, src/plugins/AccountingPlugin.tsx:L1380] | Reads: [src/components/Admin/AgentManagementHub.tsx:L113, src/components/Admin/PayoutManager.tsx:L253]
- **`popups`** (4 refs) — Writes: [src/components/Admin/PopupManager.tsx:L74, src/components/Admin/PopupManager.tsx:L90] | Reads: [src/components/Admin/PopupManager.tsx:L45, src/components/GlobalPopup.tsx:L46]
- **`coupons`** (4 refs) — Writes: [src/pages/Admin.tsx:L530, src/pages/Admin.tsx:L578] | Reads: [src/pages/Admin.tsx:L6670, src/pages/Checkout.tsx:L805]
- **`urgencyPoints`** (4 refs) — Writes: [src/pages/Admin.tsx:L3295, src/pages/Admin.tsx:L3323] | Reads: [src/pages/Admin.tsx:L6674, src/pages/TourDetail.tsx:L133]
- **`globalTransports`** (4 refs) — Writes: [src/pages/Admin.tsx:L3608, src/pages/Admin.tsx:L3650] | Reads: [src/pages/Admin.tsx:L6666, src/pages/Checkout.tsx:L677]
- **`crm_deals`** (4 refs) — Writes: [src/plugins/CRMPlugin.tsx:L799, src/plugins/CRMPlugin.tsx:L821, src/plugins/CRMPlugin.tsx:L838] | Reads: [src/plugins/CRMPlugin.tsx:L261]
- **`product_bundles`** (3 refs) — Writes: [src/components/Admin/DepartmentalAccountingSuite.tsx:L356, src/components/Admin/DepartmentalAccountingSuite.tsx:L1128] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L149]
- **`accounting_settings`** (3 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L466, src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L317] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L196]
- **`accounting_vouchers`** (3 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L519, src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L582] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L146]
- **`accounting_inventory_items`** (3 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L155, src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L212] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L170]
- **`restaurant_menus`** (3 refs) — Writes: [src/components/Admin/RestaurantFnbHub.tsx:L228, src/components/Admin/RestaurantFnbHub.tsx:L810] | Reads: [src/components/Admin/RestaurantFnbHub.tsx:L96]
- **`saved_itineraries`** (3 refs) — Writes: [src/pages/AIPlanner.tsx:L171, src/pages/Dashboard/MyPlans.tsx:L56] | Reads: [src/pages/Dashboard/MyPlans.tsx:L19]
- **`pages`** (3 refs) — Writes: [src/pages/Admin.tsx:L748, src/pages/Admin.tsx:L888] | Reads: [src/pages/Admin.tsx:L727]
- **`locationMeta`** (3 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L6658, src/pages/Destinations.tsx:L17, src/pages/Tours.tsx:L93]
- **`erp_accounts`** (2 refs) — Writes: [none] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L95, src/lib/erpBlueprintEngine.ts:L1022]
- **`nfc_tap_logs`** (2 refs) — Writes: [none] | Reads: [src/components/Admin/DepartmentalAccountingSuite.tsx:L123, src/lib/erpBlueprintEngine.ts:L606]
- **`accounting_coa`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L316] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L113]
- **`accounting_currencies`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L410] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L132]
- **`accounting_budgets`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx:L441] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L139]
- **`accounting_inventory_moves`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L195] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L177]
- **`accounting_tax_records`** (2 refs) — Writes: [src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx:L285] | Reads: [src/components/Admin/EnterpriseAccounting/EnterpriseAccountingHub.tsx:L189]
- **`analytics_pageviews`** (2 refs) — Writes: [none] | Reads: [src/components/Admin/SimpleAnalyticsDashboard.tsx:L29, src/lib/simpleAnalytics.ts:L60]
- **`system_logs`** (2 refs) — Writes: [src/lib/systemLogger.ts:L78] | Reads: [src/components/Admin/SystemLogsView.tsx:L63]
- **`tourLabels`** (2 refs) — Writes: [none] | Reads: [src/lib/SettingsContext.tsx:L66, src/pages/Admin.tsx:L6704]
- **`accounting_items`** (2 refs) — Writes: [src/plugins/AccountingPlugin.tsx:L268, src/plugins/AccountingPlugin.tsx:L1257] | Reads: [none]
- **`waivers`** (2 refs) — Writes: [src/plugins/KioskPlugin.tsx:L326] | Reads: [src/plugins/KioskPlugin.tsx:L151]
- **`accounting_accounts`** (2 refs) — Writes: [src/plugins/PluginContext.tsx:L2685] | Reads: [src/plugins/PluginContext.tsx:L2670]
- **`whatsapp_chats`** (1 refs) — Writes: [none] | Reads: [src/components/Admin/TicketManager.tsx:L524]
- **`whatsapp_messages`** (1 refs) — Writes: [none] | Reads: [src/components/Admin/TicketManager.tsx:L595]
- **`_connection_test`** (1 refs) — Writes: [none] | Reads: [src/lib/firebase.ts:L132]
- **`uploads`** (1 refs) — Writes: [src/lib/imgbb.ts:L165] | Reads: [none]
- **`email_logs`** (1 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L3868]
- **`tourTypes`** (1 refs) — Writes: [none] | Reads: [src/pages/Admin.tsx:L6638]
- **`ota_sync_logs`** (1 refs) — Writes: [src/plugins/OTAPlugin.tsx:L57] | Reads: [none]

## Fast Line-Range Index for Large Files
- `Admin` (component, 6520 lines) -> `src/pages/Admin.tsx` **`L5446-L11965`**
- `RoleHomeWorkspaces` (component, 3659 lines) -> `src/components/Admin/RoleHomeWorkspaces.tsx` **`L513-L4171`**
- `BookingManager` (component, 3194 lines) -> `src/components/Admin/BookingManager.tsx` **`L80-L3273`**
- `ManualBookingModal` (component, 2858 lines) -> `src/components/Admin/ManualBookingModal.tsx` **`L250-L3107`**
- `InventoryManager` (component, 2826 lines) -> `src/components/Admin/InventoryManager.tsx` **`L260-L3085`**
- `POSPlugin` (component, 2441 lines) -> `src/plugins/POSPlugin.tsx` **`L133-L2573`**
- `DatabaseBackupResetManager` (component, 2293 lines) -> `src/components/Admin/DatabaseBackupResetManager.tsx` **`L505-L2797`**
- `RedeemTopUpStation` (component, 2222 lines) -> `src/components/Admin/RedeemTopUpStation.tsx` **`L158-L2379`**
- `CRMPlugin` (component, 2069 lines) -> `src/plugins/CRMPlugin.tsx` **`L159-L2227`**
- `NfcWriteView` (component, 2022 lines) -> `src/components/Admin/NfcWriteView.tsx` **`L107-L2128`**
- `BookingDetailModal` (component, 2013 lines) -> `src/components/Admin/BookingDetailModal.tsx` **`L53-L2065`**
- `SuperadminBusinessDashboard` (component, 1709 lines) -> `src/components/Admin/SuperadminBusinessDashboard.tsx` **`L198-L1906`**
- `AccountingSectionCore` (component, 1659 lines) -> `src/components/Admin/EnterpriseAccounting/AccountingSectionCore.tsx` **`L80-L1738`**
- `OtaImportModal` (component, 1600 lines) -> `src/components/Admin/OtaImportModal.tsx` **`L52-L1651`**
- `CommunicationManager` (component, 1464 lines) -> `src/pages/Admin.tsx` **`L3837-L5300`**
- `AccountingPlugin` (component, 1448 lines) -> `src/plugins/AccountingPlugin.tsx` **`L214-L1661`**
- `AgentDetailDrawer` (component, 1385 lines) -> `src/components/Admin/AgentDetailDrawer.tsx` **`L152-L1536`**
- `OperationalDashboard` (component, 1334 lines) -> `src/components/Admin/OperationalDashboard.tsx` **`L140-L1473`**
- `RFIDPlugin` (component, 1314 lines) -> `src/plugins/RFIDPlugin.tsx` **`L113-L1426`**
- `AccountingSectionOpsTax` (component, 1312 lines) -> `src/components/Admin/EnterpriseAccounting/AccountingSectionOpsTax.tsx` **`L80-L1391`**
- `PayoutManager` (component, 1296 lines) -> `src/components/Admin/PayoutManager.tsx` **`L128-L1423`**
- `UserManager` (component, 1281 lines) -> `src/pages/Admin.tsx` **`L1634-L2914`**
- `NfcBandInventoryView` (component, 1196 lines) -> `src/components/Admin/NfcBandInventoryView.tsx` **`L59-L1254`**
- `RestaurantFnbHub` (component, 1143 lines) -> `src/components/Admin/RestaurantFnbHub.tsx` **`L53-L1195`**
- `DepartmentalAccountingSuite` (component, 1099 lines) -> `src/components/Admin/DepartmentalAccountingSuite.tsx` **`L58-L1156`**
- `RbacRoleManager` (component, 1093 lines) -> `src/components/Admin/RbacRoleManager.tsx` **`L52-L1144`**
- `CategoryModuleHub` (component, 1067 lines) -> `src/components/Admin/CategoryModuleHub.tsx` **`L151-L1217`**
- `AgentManagementHub` (component, 1008 lines) -> `src/components/Admin/AgentManagementHub.tsx` **`L53-L1060`**
- `RfidBookingDetailModal` (component, 919 lines) -> `src/components/Admin/RfidBookingDetailModal.tsx` **`L40-L958`**
- `KioskPlugin` (component, 919 lines) -> `src/plugins/KioskPlugin.tsx` **`L59-L977`**
- `GeneralSettings` (component, 917 lines) -> `src/components/Admin/GeneralSettings.tsx` **`L69-L985`**
- `BandReturnCleanModal` (component, 908 lines) -> `src/components/Admin/BandReturnCleanModal.tsx` **`L93-L1000`**
- `CustomerDatabaseView` (component, 882 lines) -> `src/components/Admin/CustomerDatabaseView.tsx` **`L171-L1052`**
- `TicketManager` (component, 861 lines) -> `src/components/Admin/TicketManager.tsx` **`L42-L902`**
- `RoleScopedPOS` (component, 828 lines) -> `src/components/Admin/RoleScopedPOS.tsx` **`L85-L912`**
- `CasplaTopupTerminal` (component, 816 lines) -> `src/components/Admin/CasplaTopupTerminal.tsx` **`L31-L846`**
- `AIHubManager` (component, 791 lines) -> `src/components/Admin/AIHubManager.tsx` **`L57-L847`**
- `AccountingSales` (component, 754 lines) -> `src/components/Admin/Accounting/AccountingSales.tsx` **`L17-L770`**
- `AccountingSectionTrade` (component, 669 lines) -> `src/components/Admin/EnterpriseAccounting/AccountingSectionTrade.tsx` **`L103-L771`**
- `NfcScanActivityView` (component, 667 lines) -> `src/components/Admin/NfcScanActivityView.tsx` **`L91-L757`**