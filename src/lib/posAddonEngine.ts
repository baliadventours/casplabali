import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { d1Request, emitD1Mutation, isD1BackendEnabled } from './d1Client';
import {
  CATEGORY_MODULE_BY_KEY,
  CategoryModuleKey,
  ItemIconKey,
} from './categoryModules';
import {
  DivisionCode,
  executeAtomicNfcTap,
  getDivisionRevenueAccount,
  postDoubleEntryJournal,
  resolveDivisionFromCategory,
  todayLocalYmd,
} from './erpBlueprintEngine';
import {
  formatBandBookingCode,
  getBandCoinBalance,
  idrToNfcCoins,
  NFC_COIN_VALUE_IDR,
  recordBandUsageInInventory,
  StoredWristbandDoc,
} from '../components/Admin/nfcHubHelpers';
import { parsePhysicalBandId } from './nfcEngine';
import { Booking } from '../types';
import { RfidEntitlementItem } from '../plugins/PluginContext';

// ============================================================================
// CLOSED-LOOP WRISTBAND POINTS, ADD-ON ENTITLEMENT & DEFERRED REVENUE ENGINE
// ============================================================================
// Stage 1 (Top-Up):      Dr Cash/Bank (1-00-01/02)  | Cr NFC Point Deposit (2-00-02)       [Revenue = 0]
// Stage 2 (POS Add-On):  Dr NFC Point Deposit       | Cr Unearned Revenue (2-00-05/2-00-01) [Revenue = 0]
//                        + Atomic point deduction & per-unit entitlement append on rfid_wristbands
//                        + Agent Commission (if guest belongs to agent) stored as pending_redeem
// Stage 3 (Redeem):      Dr Unearned Revenue        | Cr Division Final Revenue (4-0X-01)
//                        + If agent attached: Dr Agent Comm Expense (5-04-01) | Cr Agent Comm Payable (2-00-06)
//                        + Creates pending payout record for Agent Details -> Payout

export interface AgentDirectoryEntry {
  id: string;
  name: string;
  contractMode?: 'commission' | 'net_rate';
  commissionRatePct?: number;
  commissionRate?: number;
  onSiteCommissionRatePct?: number;
  productContracts?: Record<
    string,
    {
      productId?: string;
      productName?: string;
      commissionPct?: number;
      netRateIdr?: number;
    }
  >;
}

export interface ResolvedBandAgent {
  agentId: string;
  agentName: string;
  defaultOnSiteCommissionPct: number;
  contractMode: 'commission' | 'net_rate';
  productContracts?: AgentDirectoryEntry['productContracts'];
}

export interface PosAddonLineInput {
  productId: string; // Display SKU / ID
  docId: string; // Firestore product doc ID
  name: string;
  categoryKey: CategoryModuleKey;
  divisionCode?: string;
  unitPriceIdr: number; // Strictly Published Rate (no Net Rate on POS)
  unitPointPrice?: number;
  qty: number;
  iconKey?: ItemIconKey;
  reiconName?: string;
  customIconSvg?: string;
}

export type PosPaymentTender = 'band_points' | 'cash' | 'qris' | 'card';

export const POS_PAYMENT_TENDER_LABELS: Record<PosPaymentTender, string> = {
  band_points: 'Band Points',
  cash: 'Cash (IDR)',
  qris: 'QRIS',
  card: 'Card / EDC',
};

export interface PosAddonCheckoutResult {
  orderId: string;
  orderRef: string;
  timestamp: string;
  guestName: string;
  bandCode: string;
  paymentTender: PosPaymentTender;
  paymentMethod: string;
  instantRedeemed: boolean;
  remainingPoints: number;
  totalPoints: number;
  totalAmountIdr: number;
  totalUnits: number;
  entitlementIds: string[];
  agentId?: string;
  agentName?: string;
  totalCommissionIDR: number;
  items: Array<{
    productId: string;
    docId: string;
    name: string;
    categoryKey: CategoryModuleKey;
    divisionCode: DivisionCode;
    qty: number;
    unitPrice: number;
    unitPoints: number;
    subtotal: number;
    commissionPct: number;
    commissionIDR: number;
  }>;
}

const DIVISION_REVENUE_LABEL: Record<DivisionCode, { code: string; name: string }> = {
  '00': { code: '4-04-01', name: 'Pendapatan Divisi Tour & Package' },
  '01': { code: '4-01-01', name: 'Pendapatan Divisi Boat & Fastboat' },
  '02': { code: '4-02-01', name: 'Pendapatan Divisi F&B / Restoran' },
  '03': { code: '4-03-01', name: 'Pendapatan Divisi Watersport' },
  '04': { code: '4-04-01', name: 'Pendapatan Divisi Tour & Package' },
};

function normalizeDivisionCode(raw?: string, categoryKey?: CategoryModuleKey, label?: string): DivisionCode {
  if (raw === '01' || raw === '02' || raw === '03' || raw === '04') return raw;
  if (categoryKey && CATEGORY_MODULE_BY_KEY[categoryKey]?.divisionCode) {
    const d = CATEGORY_MODULE_BY_KEY[categoryKey].divisionCode;
    if (d === '01' || d === '02' || d === '03' || d === '04') return d;
  }
  return resolveDivisionFromCategory(label || categoryKey || 'tour');
}

function mapCategoryKeyToCheckpoint(
  categoryKey: CategoryModuleKey
): 'Activity' | 'Add-On' | 'Extra' | 'Transport' | 'Meal' {
  if (categoryKey === 'fnb') return 'Meal';
  if (categoryKey === 'boat') return 'Transport';
  return 'Activity';
}

/**
 * Resolves the Travel Agent attached to a guest's wristband (directly on the band doc,
 * or inherited from its linked pre-booking) along with their On-Site POS commission schedule.
 * OTA channels (names starting with "OTA -") are excluded.
 */
export function resolveBandAgentAttribution(
  band: StoredWristbandDoc | null | undefined,
  linkedBooking: Partial<Booking> | null | undefined,
  agents: AgentDirectoryEntry[]
): ResolvedBandAgent | null {
  if (!band && !linkedBooking) return null;

  const rawAgentId = (band?.agentId || linkedBooking?.agentId || '').trim();
  const rawAgentName = (band?.agentName || linkedBooking?.agentName || '').trim();
  const isOtaName = /^ota\s*-/i.test(rawAgentName);
  if (!rawAgentId && (!rawAgentName || isOtaName)) return null;

  const matched = agents.find(
    (a) =>
      (rawAgentId && a.id === rawAgentId) ||
      (rawAgentName && !isOtaName && a.name.trim().toLowerCase() === rawAgentName.toLowerCase())
  );

  const defaultOnSitePct = Math.max(
    0,
    Math.min(
      100,
      Number(
        matched?.onSiteCommissionRatePct ??
          matched?.commissionRatePct ??
          matched?.commissionRate ??
          (linkedBooking as any)?.agentCommissionPercent ??
          10
      )
    )
  );

  return {
    agentId: matched?.id || rawAgentId || `agent_${rawAgentName.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
    agentName: matched?.name || rawAgentName || 'Travel Agent',
    defaultOnSiteCommissionPct: defaultOnSitePct,
    contractMode: matched?.contractMode === 'net_rate' ? 'net_rate' : 'commission',
    productContracts: matched?.productContracts,
  };
}

/**
 * Resolves the exact Commission % for an on-site POS add-on item.
 * On-site POS is ALWAYS Published Rate + Commission Only (never Net Rate).
 */
export function resolveAgentOnSiteCommissionPct(
  agent: ResolvedBandAgent | null,
  productDocId: string,
  productName?: string
): number {
  if (!agent) return 0;
  const contracts = agent.productContracts;
  if (contracts && typeof contracts === 'object') {
    const direct = contracts[productDocId];
    if (direct && typeof direct.commissionPct === 'number' && !Number.isNaN(direct.commissionPct)) {
      return Math.max(0, Math.min(100, Number(direct.commissionPct)));
    }
    if (productName) {
      const lower = productName.trim().toLowerCase();
      const byName = Object.values(contracts).find(
        (c) => c?.productName && c.productName.trim().toLowerCase() === lower
      );
      if (byName && typeof byName.commissionPct === 'number' && !Number.isNaN(byName.commissionPct)) {
        return Math.max(0, Math.min(100, Number(byName.commissionPct)));
      }
    }
  }
  return Math.max(0, Math.min(100, Number(agent.defaultOnSiteCommissionPct || 0)));
}

export async function d1PosAtomicCommitClient(payload: {
  mode: 'checkout' | 'topup' | 'redeem';
  bandDocId: string;
  pointsDelta?: number;
  bandPatch?: Record<string, any>;
  appendEntitlements?: any[];
  prependHistory?: Record<string, any> | null;
  prependPurchases?: any[];
  redeemedEntitlementId?: string;
  redeemPatch?: {
    entitlementId: string;
    scannedAt: string;
    scannedBy: string;
    itemLabel?: string;
    redeemLocation?: string;
  };
  posOrderRedeemSync?: {
    posOrderId?: string;
    posOrderRef?: string;
    lastRedeemedAt: string;
    lastRedeemedBy: string;
  };
  extraWrites?: Array<{
    collection: string;
    docId: string;
    data: Record<string, any>;
  }>;
}): Promise<{
  success: boolean;
  bandDocId: string;
  livePointsBefore: number;
  pointsBalanceAfter: number;
  walletBalanceAfter: number;
  writtenCollections: string[];
}> {
  const res = await d1Request<{
    success: boolean;
    bandDocId: string;
    livePointsBefore: number;
    pointsBalanceAfter: number;
    walletBalanceAfter: number;
    writtenCollections: string[];
  }>('/api/pos/atomic-commit', {
    method: 'POST',
    body: payload,
  });
  for (const col of res.writtenCollections || ['rfid_wristbands']) {
    emitD1Mutation(col, col === 'rfid_wristbands' ? payload.bandDocId : undefined);
  }
  return res;
}

/**
 * Executes an On-Site POS Add-On purchase linked to an active guest wristband (ZERO physical chip rewrite):
 * 1. When paymentTender === 'band_points' (default): verifies live wristband balance and deducts Points atomically.
 *    When paymentTender === 'cash' | 'qris' | 'card': takes direct payment without touching point balance.
 * 2. Expands qty > 1 into individual 1-tap redeemable entitlements (source: 'pos_addon')
 *    and appends them directly to rfid_wristbands.entitlements.
 * 3. Creates pos_orders and posts Stage 2 Liability / Cash entry.
 * 4. If instantRedeem === true (e.g., Restaurant/Bar F&B counter delivery):
 *    immediately marks appended entitlements redeemed and triggers Stage 3 Final Division Revenue
 *    (+ Agent Commission Payable if attached) so staff don't scan twice.
 *    Otherwise leaves items active for field/operator redemption (ZERO Final Revenue until redeemed).
 */
export async function executePointsOnlyAddonCheckout(params: {
  attachedBand: StoredWristbandDoc;
  lines: PosAddonLineInput[];
  guestNameOverride?: string;
  agent?: ResolvedBandAgent | null;
  staffEmail?: string;
  stationLabel?: string;
  paymentTender?: PosPaymentTender;
  instantRedeem?: boolean;
}): Promise<PosAddonCheckoutResult> {
  const {
    attachedBand,
    lines,
    guestNameOverride,
    agent,
    staffEmail,
    stationLabel,
    paymentTender = 'band_points',
    instantRedeem = false,
  } = params;
  if (!attachedBand?.id) {
    throw new Error('Scan or attach an active guest wristband first so the add-on links to the guest profile.');
  }
  const validLines = lines.filter((l) => Number(l.qty || 0) > 0);
  if (validLines.length === 0) {
    throw new Error('Add at least one product to checkout.');
  }

  const isBandPoints = paymentTender === 'band_points';
  const paymentMethodLabel = POS_PAYMENT_TENDER_LABELS[paymentTender] || 'Band Points';
  const nowIso = new Date().toISOString();
  const todayStr = todayLocalYmd();
  const refCode = `POS-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  const orderDocRef = doc(collection(db, 'pos_orders'));
  const orderId = orderDocRef.id;
  const operatorEmail = auth.currentUser?.email || staffEmail || 'counter-pos';
  const resolvedGuest = (guestNameOverride || '').trim() || attachedBand.guestName || 'Caspla Guest';
  const bandCode =
    attachedBand.bandCode ||
    formatBandBookingCode(attachedBand.bookingId || 'CASPLA', attachedBand.bandSuffix || 'A1');
  const bandBookingId =
    attachedBand.bandBookingId || `${attachedBand.bookingId || 'CASPLA'}-${attachedBand.bandSuffix || 'A1'}`;

  let totalAmountIdr = 0;
  let totalPoints = 0;
  let totalUnits = 0;
  let totalCommissionIDR = 0;

  const computedItems = validLines.map((l) => {
    const qty = Math.max(1, Math.round(Number(l.qty || 1)));
    const unitPrice = Math.max(0, Math.round(Number(l.unitPriceIdr || 0)));
    const unitPoints = Math.max(0, Math.round(Number(l.unitPointPrice ?? idrToNfcCoins(unitPrice))));
    const subtotal = unitPrice * qty;
    const divisionCode = normalizeDivisionCode(l.divisionCode, l.categoryKey, l.name);
    const commissionPct = resolveAgentOnSiteCommissionPct(agent || null, l.docId, l.name);
    const unitCommissionIDR = agent ? Math.round((unitPrice * commissionPct) / 100) : 0;
    const commissionIDR = unitCommissionIDR * qty;

    totalAmountIdr += subtotal;
    totalPoints += unitPoints * qty;
    totalUnits += qty;
    totalCommissionIDR += commissionIDR;

    return {
      ...l,
      qty,
      unitPrice,
      unitPoints,
      subtotal,
      divisionCode,
      commissionPct,
      unitCommissionIDR,
      commissionIDR,
    };
  });

  const pointsCharged = isBandPoints ? totalPoints : 0;
  const primaryItem = computedItems[0];
  const summaryTitle =
    computedItems.length === 1
      ? `${primaryItem.name}${primaryItem.qty > 1 ? ` ×${primaryItem.qty}` : ''}`
      : `${primaryItem.name} + ${computedItems.length - 1} more`;

  const createdEntitlements: Array<{
    entId: string;
    itemName: string;
    categoryKey: CategoryModuleKey;
    divisionCode: DivisionCode;
    allocatedRevenueIDR: number;
    commissionPct: number;
    allocatedCommissionIDR: number;
  }> = [];
  let remainingPointsAfter = 0;

  const buildEntitlements = (startSeq: number) => {
    let seqCursor = startSeq;
    const newlyAppendedEnts: RfidEntitlementItem[] = [];
    createdEntitlements.length = 0;

    computedItems.forEach((line, lineIdx) => {
      const checkpointCat = mapCategoryKeyToCheckpoint(line.categoryKey);
      for (let u = 1; u <= line.qty; u++) {
        seqCursor += 1;
        const unitLabel = line.qty > 1 ? `${u} of ${line.qty}` : undefined;
        const entId = `pos_${refCode}_${lineIdx + 1}_${u}`;
        const entName = line.qty > 1 ? `${line.name} (${u}/${line.qty})` : line.name;

        createdEntitlements.push({
          entId,
          itemName: entName,
          categoryKey: line.categoryKey,
          divisionCode: line.divisionCode,
          allocatedRevenueIDR: line.unitPrice,
          commissionPct: line.commissionPct,
          allocatedCommissionIDR: line.unitCommissionIDR,
        });

        const ent: RfidEntitlementItem = {
          id: entId,
          name: entName,
          category: checkpointCat,
          checkpointCategory: checkpointCat,
          categoryKey: line.categoryKey === 'package' ? 'tour' : line.categoryKey,
          divisionCode: line.divisionCode,
          ...(line.iconKey ? { iconKey: line.iconKey } : {}),
          ...(line.reiconName ? { reiconName: line.reiconName } : {}),
          ...(line.customIconSvg ? { customIconSvg: line.customIconSvg } : {}),
          sequence: seqCursor,
          quantity: 1,
          allocatedRevenue: line.unitPrice,
          source: 'pos_addon',
          posOrderId: orderId,
          posOrderRef: refCode,
          productId: line.productId,
          productDocId: line.docId,
          ...(unitLabel ? { unitLabel } : {}),
          pointsPaid: isBandPoints ? line.unitPoints : 0,
          ...(agent
            ? {
                agentId: agent.agentId,
                agentName: agent.agentName,
                commissionPct: line.commissionPct,
                allocatedCommissionIDR: line.unitCommissionIDR,
              }
            : {}),
          active: !instantRedeem,
          status: instantRedeem ? 'inactive' : 'active',
          purchasedAt: nowIso,
          ...(instantRedeem
            ? {
                scannedAt: nowIso,
                redeemedAt: nowIso,
                redeemedBy: operatorEmail,
                redeemLocation: stationLabel || 'Counter POS',
              }
            : {}),
        };
        newlyAppendedEnts.push(ent);
      }
    });
    return newlyAppendedEnts;
  };

  const newPurchases = computedItems.map((line, i) => ({
    id: `${refCode}_${i + 1}`,
    itemId: line.docId,
    name: `${line.name}${line.qty > 1 ? ` ×${line.qty}` : ''}`,
    category: CATEGORY_MODULE_BY_KEY[line.categoryKey]?.label || line.categoryKey,
    pointsCost: isBandPoints ? line.unitPoints * line.qty : 0,
    priceIdr: line.subtotal,
    paymentMethod: paymentMethodLabel,
    purchasedAt: nowIso,
    staffName: operatorEmail,
  }));

  const summaryTag = isBandPoints ? `-${totalPoints} Pts` : paymentMethodLabel;
  const tenderLogSummary = isBandPoints ? `-${totalPoints} Pts` : paymentMethodLabel;
  const hasAgentComm = Boolean(agent) && totalCommissionIDR > 0;
  const historyBase = {
    id: `pos_pts_${Date.now()}`,
    timestamp: nowIso,
    bandDocId: attachedBand.id,
    bandBookingId,
    bandSuffix: attachedBand.bandSuffix || 'A1',
    uid: attachedBand.uid,
    bookingId: attachedBand.bookingId || refCode,
    slotIndex: Number(attachedBand.slotIndex || 1),
    slotLabel: attachedBand.slotLabel || 'Guest #1',
    actionType: 'POINTS_PURCHASE' as const,
    title: instantRedeem ? `POS Instant Redeem: ${summaryTitle}` : `POS Add-On: ${summaryTitle}`,
    details: `${stationLabel || 'Counter POS'} (${refCode}) · ${paymentMethodLabel} · ${totalUnits} ticket${totalUnits > 1 ? 's' : ''} ${
      instantRedeem ? 'delivered & redeemed immediately' : 'added to band (no rewrite needed)'
    }`,
    pointsDelta: isBandPoints ? -totalPoints : 0,
    staffName: operatorEmail,
  };

  let createdEntitlementIds: string[] = [];

  if (isD1BackendEnabled()) {
    // FAST PATH: Single-call atomic D1 batch (~40ms) — verifies balance server-side & writes band + order + logs + journal together
    const startSeq = Array.isArray(attachedBand.entitlements) ? attachedBand.entitlements.length : 0;
    const newlyAppendedEnts = buildEntitlements(startSeq);
    createdEntitlementIds = createdEntitlements.map((e) => e.entId);

    const orderPayload: Record<string, any> = {
      id: orderId,
      orderRef: refCode,
      customerName: resolvedGuest,
      paymentMethod: paymentMethodLabel,
      paymentTender,
      pricingMode: 'PUBLISHED_COMMISSION_ONLY',
      instantRedeemed: Boolean(instantRedeem),
      bandDocId: attachedBand.id,
      bandUid: attachedBand.uid || '',
      bandCode,
      bandBookingId,
      bookingId: attachedBand.bookingId || '',
      items: computedItems.map((l) => ({
        productId: l.productId,
        docId: l.docId,
        name: l.name,
        categoryKey: l.categoryKey,
        divisionCode: l.divisionCode,
        qty: l.qty,
        unitPrice: l.unitPrice,
        unitPoints: l.unitPoints,
        subtotal: l.subtotal,
        commissionPct: l.commissionPct,
        commissionIDR: l.commissionIDR,
      })),
      entitlementIds: createdEntitlementIds,
      totalItems: totalUnits,
      totalUnits,
      redeemedUnits: instantRedeem ? totalUnits : 0,
      totalAmount: totalAmountIdr,
      totalPoints: pointsCharged,
      recognizedRevenueIDR: instantRedeem ? totalAmountIdr : 0,
      revenueStatus: instantRedeem ? 'redeemed' : 'unearned',
      status: instantRedeem ? 'completed' : 'pending_redeem',
      ...(instantRedeem ? { lastRedeemedAt: nowIso, lastRedeemedBy: operatorEmail } : {}),
      ...(agent
        ? {
            agentId: agent.agentId,
            agentName: agent.agentName,
            totalCommissionIDR,
            recognizedCommissionIDR: instantRedeem ? totalCommissionIDR : 0,
            commissionStatus: !hasAgentComm
              ? 'none'
              : instantRedeem
              ? 'payable'
              : 'pending_redeem',
          }
        : {
            agentId: null,
            agentName: null,
            totalCommissionIDR: 0,
            recognizedCommissionIDR: 0,
            commissionStatus: 'none',
          }),
      cashierEmail: operatorEmail,
      stationLabel: stationLabel || 'Counter POS',
      createdAt: nowIso,
    };

    const entDebitAccount = isBandPoints
      ? { code: '2-00-02', name: 'Deposit Gelang NFC Tamu (Unearned Points)' }
      : paymentTender === 'cash'
      ? { code: '1-00-01', name: 'Kas Operasional (Cash on Hand)' }
      : { code: '1-00-02', name: 'Bank BCA Operasional / QRIS / EDC' };
    const debitMemo = isBandPoints
      ? `Potong point ${bandCode} (-${totalPoints} Pts) · ${refCode}`
      : `Pembayaran langsung ${paymentMethodLabel} (${bandCode}) · ${refCode}`;

    const extraWrites: Array<{ collection: string; docId: string; data: Record<string, any> }> = [
      { collection: 'pos_orders', docId: orderId, data: orderPayload },
      {
        collection: 'rfid_logs',
        docId: `log_${refCode}_${Date.now()}`,
        data: {
          uid: attachedBand.uid,
          bandDocId: attachedBand.id,
          bandBookingId,
          bandCode,
          bookingId: attachedBand.bookingId || refCode,
          guestName: resolvedGuest,
          action: instantRedeem
            ? `POS Instant Redeem: ${summaryTitle} (${tenderLogSummary})`
            : `POS Add-On: ${summaryTitle} (${tenderLogSummary} · Added to Band)`,
          location: stationLabel || 'Counter POS',
          timestamp: nowIso,
          amount: isBandPoints ? -totalPoints : 0,
          amountIdr: totalAmountIdr,
          status: 'success',
          category: primaryItem.categoryKey,
          operatorEmail,
        },
      },
      {
        collection: 'nfc_transactions',
        docId: `ntx_${refCode}_${Date.now()}`,
        data: {
          refCode,
          type: 'PURCHASE_ADDON',
          uid: attachedBand.uid,
          bandDocId: attachedBand.id,
          bandCode,
          bookingId: attachedBand.bookingId || '',
          guestName: resolvedGuest,
          pointsDelta: isBandPoints ? -totalPoints : 0,
          amountIdr: totalAmountIdr,
          paymentMethod: paymentMethodLabel,
          paymentTender,
          instantRedeemed: Boolean(instantRedeem),
          agentId: agent?.agentId || null,
          agentName: agent?.agentName || null,
          pendingCommissionIDR: totalCommissionIDR,
          operatorEmail,
          createdAt: nowIso,
        },
      },
    ];

    if (totalAmountIdr > 0) {
      extraWrites.push({
        collection: 'accounting_journals',
        docId: `jv_pos_unearned_${refCode}`,
        data: {
          entryNo: `JV-${refCode}`,
          date: todayStr,
          reference: refCode,
          description: `POS Add-On Unearned · ${summaryTitle} (${resolvedGuest}) — ${paymentMethodLabel}`,
          source: 'POS_UNEARNED',
          status: 'posted',
          totalDebit: totalAmountIdr,
          totalCredit: totalAmountIdr,
          lines: [
            {
              accountCode: entDebitAccount.code,
              accountName: entDebitAccount.name,
              divisionCode: '00',
              debit: totalAmountIdr,
              credit: 0,
              memo: debitMemo,
            },
            {
              accountCode: '2-00-05',
              accountName: 'Pendapatan Diterima di Muka (Unearned Package & POS)',
              divisionCode: '00',
              debit: 0,
              credit: totalAmountIdr,
              memo: `Deferred POS Add-On · ${summaryTitle}`,
            },
          ],
          createdBy: operatorEmail,
          createdAt: nowIso,
        },
      });
    }

    try {
      const commitRes = await d1PosAtomicCommitClient({
        mode: 'checkout',
        bandDocId: attachedBand.id,
        pointsDelta: isBandPoints ? -totalPoints : 0,
        bandPatch: {
          ...(instantRedeem ? {} : { redeemed: false }),
          lastActionAt: nowIso,
          lastActionSummary: instantRedeem
            ? `POS Delivered & Redeemed: ${summaryTitle} (${summaryTag})`
            : `POS Add-On: ${summaryTitle} (${summaryTag} · Ready to Redeem)`,
          ...(agent && !attachedBand.agentId
            ? { agentId: agent.agentId, agentName: agent.agentName }
            : {}),
        },
        appendEntitlements: newlyAppendedEnts,
        prependHistory: historyBase,
        prependPurchases: newPurchases,
        extraWrites,
      });
      remainingPointsAfter = commitRes.pointsBalanceAfter;
    } catch (err: any) {
      if (
        err?.code === 'INSUFFICIENT_POINTS' ||
        err?.status === 409 ||
        String(err?.message || '').includes('INSUFFICIENT_POINTS')
      ) {
        const typedErr: any = new Error(err?.message || 'INSUFFICIENT_POINTS');
        typedErr.code = 'INSUFFICIENT_POINTS';
        typedErr.requiredPoints = totalPoints;
        throw typedErr;
      }
      throw err;
    }

    // Optional ERP ledger & instant-redeem final revenue sync in background (non-blocking)
    const bgTasks: Array<Promise<unknown>> = [];
    if (totalAmountIdr > 0) {
      const erpDebitAccount = isBandPoints
        ? { id: '2-00-02', name: 'Liabilitas Point Gelang NFC' }
        : { id: '1-00-01', name: 'Kas & Bank Operasional' };
      bgTasks.push(
        postDoubleEntryJournal({
          journalId: `jrn_pos_unearned_${refCode}`,
          journalDate: todayStr,
          sourceType: 'POS_SALE',
          sourceId: orderId,
          description: `POS Add-On Unearned (${refCode}): ${summaryTitle} · ${resolvedGuest} (${paymentMethodLabel})`,
          lines: [
            {
              accountId: erpDebitAccount.id,
              accountName: erpDebitAccount.name,
              divisionCode: '00',
              debit: totalAmountIdr,
              credit: 0,
              memo: debitMemo,
            },
            {
              accountId: '2-00-01',
              accountName: 'Pendapatan Diterima di Muka (Unearned)',
              divisionCode: '00',
              debit: 0,
              credit: totalAmountIdr,
              memo: `Unearned POS Add-On · ${summaryTitle}`,
            },
          ],
        }).catch(() => {})
      );
    }
    if (instantRedeem) {
      createdEntitlements.forEach((ent) => {
        bgTasks.push(
          recognizeItemRedemptionFinalRevenue({
            bandDocId: attachedBand.id,
            bandUid: attachedBand.uid || bandCode,
            bandCode,
            guestName: resolvedGuest,
            bookingId: attachedBand.bookingId || refCode,
            entitlementId: ent.entId,
            itemName: ent.itemName,
            categoryKey: ent.categoryKey,
            divisionCode: ent.divisionCode,
            allocatedRevenueIDR: ent.allocatedRevenueIDR,
            source: 'pos_addon',
            posOrderId: orderId,
            posOrderRef: refCode,
            agentId: agent?.agentId,
            agentName: agent?.agentName,
            commissionPct: ent.commissionPct,
            allocatedCommissionIDR: ent.allocatedCommissionIDR,
            staffEmail: operatorEmail,
            skipOrderProgressUpdate: true,
          }).catch(() => {})
        );
      });
    }
    if (bgTasks.length > 0) void Promise.allSettled(bgTasks);
  } else {
    // FIRESTORE FALLBACK PATH: Atomic Transaction + Order Write + Parallel Background Logs
    const bandRef = doc(db, 'rfid_wristbands', attachedBand.id);
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(bandRef);
      if (!snap.exists()) throw new Error('Wristband record not found.');
      const data = snap.data() as any;
      const liveCoins = getBandCoinBalance({ id: snap.id, ...data });

      if (isBandPoints && (liveCoins < totalPoints || totalPoints <= 0)) {
        const err: any = new Error(
          `INSUFFICIENT_POINTS: Needs ${totalPoints.toLocaleString()} Pts, band has ${liveCoins.toLocaleString()} Pts. Transaction cancelled automatically.`
        );
        err.code = 'INSUFFICIENT_POINTS';
        err.requiredPoints = totalPoints;
        err.availablePoints = liveCoins;
        throw err;
      }

      const nextCoins = isBandPoints ? Math.max(0, liveCoins - totalPoints) : liveCoins;
      remainingPointsAfter = nextCoins;
      const nextWalletIdr = nextCoins * NFC_COIN_VALUE_IDR;

      const existingEnts: RfidEntitlementItem[] = Array.isArray(data.entitlements)
        ? [...data.entitlements]
        : [];
      const newlyAppendedEnts = buildEntitlements(existingEnts.length);
      const prevHistory = Array.isArray(data.bandHistory) ? data.bandHistory : [];
      const prevPurchases = Array.isArray(data.purchases) ? data.purchases : [];

      const bandUpdates: Record<string, any> = {
        pointsBalance: nextCoins,
        walletBalance: nextWalletIdr,
        balance: nextCoins,
        entitlements: [...existingEnts, ...newlyAppendedEnts],
        purchases: [...newPurchases, ...prevPurchases].slice(0, 60),
        bandHistory: [{ ...historyBase, balanceAfter: nextCoins }, ...prevHistory].slice(0, 60),
        ...(instantRedeem ? {} : { redeemed: false }),
        lastActionAt: nowIso,
        lastActionSummary: instantRedeem
          ? `POS Delivered & Redeemed: ${summaryTitle} (${summaryTag})`
          : `POS Add-On: ${summaryTitle} (${summaryTag} · Ready to Redeem)`,
        updatedAt: serverTimestamp(),
      };

      if (agent && !data.agentId) {
        bandUpdates.agentId = agent.agentId;
        bandUpdates.agentName = agent.agentName;
      }

      tx.update(bandRef, bandUpdates);
    });

    createdEntitlementIds = createdEntitlements.map((e) => e.entId);

    await setDoc(orderDocRef, {
      orderRef: refCode,
      customerName: resolvedGuest,
      paymentMethod: paymentMethodLabel,
      paymentTender,
      pricingMode: 'PUBLISHED_COMMISSION_ONLY',
      instantRedeemed: Boolean(instantRedeem),
      bandDocId: attachedBand.id,
      bandUid: attachedBand.uid || '',
      bandCode,
      bandBookingId,
      bookingId: attachedBand.bookingId || '',
      items: computedItems.map((l) => ({
        productId: l.productId,
        docId: l.docId,
        name: l.name,
        categoryKey: l.categoryKey,
        divisionCode: l.divisionCode,
        qty: l.qty,
        unitPrice: l.unitPrice,
        unitPoints: l.unitPoints,
        subtotal: l.subtotal,
        commissionPct: l.commissionPct,
        commissionIDR: l.commissionIDR,
      })),
      entitlementIds: createdEntitlementIds,
      totalItems: totalUnits,
      totalUnits,
      redeemedUnits: instantRedeem ? totalUnits : 0,
      totalAmount: totalAmountIdr,
      totalPoints: pointsCharged,
      recognizedRevenueIDR: instantRedeem ? totalAmountIdr : 0,
      revenueStatus: instantRedeem ? 'redeemed' : 'unearned',
      status: instantRedeem ? 'completed' : 'pending_redeem',
      ...(instantRedeem ? { lastRedeemedAt: nowIso, lastRedeemedBy: operatorEmail } : {}),
      ...(agent
        ? {
            agentId: agent.agentId,
            agentName: agent.agentName,
            totalCommissionIDR,
            recognizedCommissionIDR: instantRedeem ? totalCommissionIDR : 0,
            commissionStatus: !hasAgentComm
              ? 'none'
              : instantRedeem
              ? 'payable'
              : 'pending_redeem',
          }
        : {
            agentId: null,
            agentName: null,
            totalCommissionIDR: 0,
            recognizedCommissionIDR: 0,
            commissionStatus: 'none',
          }),
      cashierEmail: operatorEmail,
      stationLabel: stationLabel || 'Counter POS',
      createdAt: nowIso,
      serverCreatedAt: serverTimestamp(),
    });

    const backgroundTasks: Array<Promise<unknown>> = [
      addDoc(collection(db, 'rfid_logs'), {
        uid: attachedBand.uid,
        bandDocId: attachedBand.id,
        bandBookingId,
        bandCode,
        bookingId: attachedBand.bookingId || refCode,
        guestName: resolvedGuest,
        action: instantRedeem
          ? `POS Instant Redeem: ${summaryTitle} (${tenderLogSummary})`
          : `POS Add-On: ${summaryTitle} (${tenderLogSummary} · Added to Band)`,
        location: stationLabel || 'Counter POS',
        timestamp: nowIso,
        amount: isBandPoints ? -totalPoints : 0,
        amountIdr: totalAmountIdr,
        status: 'success',
        category: primaryItem.categoryKey,
        operatorEmail,
      }).catch(() => {}),
      addDoc(collection(db, 'nfc_transactions'), {
        refCode,
        type: 'PURCHASE_ADDON',
        uid: attachedBand.uid,
        bandDocId: attachedBand.id,
        bandCode,
        bookingId: attachedBand.bookingId || '',
        guestName: resolvedGuest,
        pointsDelta: isBandPoints ? -totalPoints : 0,
        amountIdr: totalAmountIdr,
        balanceAfter: remainingPointsAfter,
        paymentMethod: paymentMethodLabel,
        paymentTender,
        instantRedeemed: Boolean(instantRedeem),
        agentId: agent?.agentId || null,
        agentName: agent?.agentName || null,
        pendingCommissionIDR: totalCommissionIDR,
        operatorEmail,
        createdAt: nowIso,
        serverCreatedAt: serverTimestamp(),
      }).catch(() => {}),
    ];

    if (totalAmountIdr > 0) {
      const erpDebitAccount = isBandPoints
        ? { id: '2-00-02', name: 'Liabilitas Point Gelang NFC' }
        : { id: '1-00-01', name: 'Kas & Bank Operasional' };
      const entDebitAccount = isBandPoints
        ? { code: '2-00-02', name: 'Deposit Gelang NFC Tamu (Unearned Points)' }
        : paymentTender === 'cash'
        ? { code: '1-00-01', name: 'Kas Operasional (Cash on Hand)' }
        : { code: '1-00-02', name: 'Bank BCA Operasional / QRIS / EDC' };
      const debitMemo = isBandPoints
        ? `Potong point ${bandCode} (-${totalPoints} Pts) · ${refCode}`
        : `Pembayaran langsung ${paymentMethodLabel} (${bandCode}) · ${refCode}`;

      backgroundTasks.push(
        postDoubleEntryJournal({
          journalId: `jrn_pos_unearned_${refCode}`,
          journalDate: todayStr,
          sourceType: 'POS_SALE',
          sourceId: orderId,
          description: `POS Add-On Unearned (${refCode}): ${summaryTitle} · ${resolvedGuest} (${paymentMethodLabel})`,
          lines: [
            {
              accountId: erpDebitAccount.id,
              accountName: erpDebitAccount.name,
              divisionCode: '00',
              debit: totalAmountIdr,
              credit: 0,
              memo: debitMemo,
            },
            {
              accountId: '2-00-01',
              accountName: 'Pendapatan Diterima di Muka (Unearned)',
              divisionCode: '00',
              debit: 0,
              credit: totalAmountIdr,
              memo: `Unearned POS Add-On · ${summaryTitle}`,
            },
          ],
        }).catch(() => {}),
        setDoc(doc(db, 'accounting_journals', `jv_pos_unearned_${refCode}`), {
          entryNo: `JV-${refCode}`,
          date: todayStr,
          reference: refCode,
          description: `POS Add-On Unearned · ${summaryTitle} (${resolvedGuest}) — ${paymentMethodLabel}`,
          source: 'POS_UNEARNED',
          status: 'posted',
          totalDebit: totalAmountIdr,
          totalCredit: totalAmountIdr,
          lines: [
            {
              accountCode: entDebitAccount.code,
              accountName: entDebitAccount.name,
              divisionCode: '00',
              debit: totalAmountIdr,
              credit: 0,
              memo: debitMemo,
            },
            {
              accountCode: '2-00-05',
              accountName: 'Pendapatan Diterima di Muka (Unearned Package & POS)',
              divisionCode: '00',
              debit: 0,
              credit: totalAmountIdr,
              memo: `Deferred POS Add-On · ${summaryTitle}`,
            },
          ],
          createdBy: operatorEmail,
          createdAt: serverTimestamp(),
        }).catch(() => {})
      );
    }

    if (instantRedeem) {
      createdEntitlements.forEach((ent) => {
        backgroundTasks.push(
          recognizeItemRedemptionFinalRevenue({
            bandDocId: attachedBand.id,
            bandUid: attachedBand.uid || bandCode,
            bandCode,
            guestName: resolvedGuest,
            bookingId: attachedBand.bookingId || refCode,
            entitlementId: ent.entId,
            itemName: ent.itemName,
            categoryKey: ent.categoryKey,
            divisionCode: ent.divisionCode,
            allocatedRevenueIDR: ent.allocatedRevenueIDR,
            source: 'pos_addon',
            posOrderId: orderId,
            posOrderRef: refCode,
            agentId: agent?.agentId,
            agentName: agent?.agentName,
            commissionPct: ent.commissionPct,
            allocatedCommissionIDR: ent.allocatedCommissionIDR,
            staffEmail: operatorEmail,
            skipOrderProgressUpdate: true,
          }).catch(() => {})
        );
      });
    }

    void Promise.allSettled(backgroundTasks);
  }

  return {
    orderId,
    orderRef: refCode,
    timestamp: nowIso,
    guestName: resolvedGuest,
    bandCode,
    paymentTender,
    paymentMethod: paymentMethodLabel,
    instantRedeemed: Boolean(instantRedeem),
    remainingPoints: remainingPointsAfter,
    totalPoints: pointsCharged,
    totalAmountIdr,
    totalUnits,
    entitlementIds: createdEntitlementIds,
    agentId: agent?.agentId,
    agentName: agent?.agentName,
    totalCommissionIDR,
    items: computedItems.map((l) => ({
      productId: l.productId,
      docId: l.docId,
      name: l.name,
      categoryKey: l.categoryKey,
      divisionCode: l.divisionCode,
      qty: l.qty,
      unitPrice: l.unitPrice,
      unitPoints: l.unitPoints,
      subtotal: l.subtotal,
      commissionPct: l.commissionPct,
      commissionIDR: l.commissionIDR,
    })),
  };
}

/**
 * Stage 3: Final Revenue & Agent Commission Recognition ONLY Upon Physical Redemption.
 * Idempotent per (bandDocId, entitlementId) via nfc_tap_logs.
 */
export async function recognizeItemRedemptionFinalRevenue(params: {
  bandDocId: string;
  bandUid: string;
  bandCode: string;
  guestName: string;
  bookingId?: string;
  entitlementId: string;
  itemName: string;
  categoryKey: CategoryModuleKey;
  divisionCode?: string;
  allocatedRevenueIDR: number;
  source: 'package' | 'pos_addon';
  posOrderId?: string;
  posOrderRef?: string;
  agentId?: string;
  agentName?: string;
  commissionPct?: number;
  allocatedCommissionIDR?: number;
  staffEmail: string;
  skipOrderProgressUpdate?: boolean;
}): Promise<{ alreadyProcessed: boolean; recognizedIDR: number; commissionIDR: number }> {
  const safeEntKey = `${params.bandDocId}_${params.entitlementId}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 95);
  const idempotencyKey = `redeem_${safeEntKey}`;
  const divCode = normalizeDivisionCode(params.divisionCode, params.categoryKey, params.itemName);
  // Bundled package items are already recorded as one single package price on the booking/invoice.
  // Only standalone POS add-ons post independent per-item revenue upon redemption.
  const revAmount =
    params.source === 'pos_addon'
      ? Math.max(0, Math.round(Number(params.allocatedRevenueIDR || 0)))
      : 0;
  const commAmount =
    params.source === 'pos_addon' && params.agentId
      ? Math.max(0, Math.round(Number(params.allocatedCommissionIDR || 0)))
      : 0;
  const todayStr = todayLocalYmd();
  const nowIso = new Date().toISOString();

  // 1. Atomic idempotent ERP tap log + Departmental Final Revenue journal (Dr 2-00-01 / Cr 4-0X-01)
  const tapResult = await executeAtomicNfcTap({
    idempotencyKey,
    nfcUid: params.bandUid || params.bandCode,
    bandDocId: params.bandDocId,
    bookingId: params.bookingId || params.posOrderRef || '',
    divisionCode: divCode,
    tapMode: 'REDEEM_ITEM',
    itemName: params.itemName,
    qty: 1,
    amountIDR: revAmount,
    deductBandBalanceInTransaction: false,
    staffName: params.staffEmail,
  });

  if (tapResult.alreadyProcessed) {
    // Still ensure linked pos_orders stays synced even if a previous attempt crashed after creating tap log
    if (params.source === 'pos_addon' && params.posOrderId && !params.skipOrderProgressUpdate) {
      await reconcilePosOrderFromBand({
        posOrderId: params.posOrderId,
        posOrderRef: params.posOrderRef,
        bandDocId: params.bandDocId,
        staffEmail: params.staffEmail,
      }).catch((err) => console.warn('[posAddonEngine] repair pos_orders failed:', err));
    }
    return { alreadyProcessed: true, recognizedIDR: 0, commissionIDR: 0 };
  }

  // 2, 3 & 4. Run Enterprise journal, parent pos_orders update & Agent Commission writes in parallel
  const revMeta = DIVISION_REVENUE_LABEL[divCode] || DIVISION_REVENUE_LABEL['04'];
  const revAccountCode = getDivisionRevenueAccount(divCode);
  const parallelWrites: Array<Promise<unknown>> = [];

  if (revAmount > 0) {
    parallelWrites.push(
      setDoc(doc(db, 'accounting_journals', `jv_redeem_${safeEntKey}`), {
        entryNo: `JV-RDM-${safeEntKey.slice(-6).toUpperCase()}`,
        date: todayStr,
        reference: params.posOrderRef || params.bookingId || params.bandCode,
        description: `Final Revenue (${params.source === 'pos_addon' ? 'POS Add-On' : 'Package'} Redeemed): ${params.itemName} · ${params.guestName}`,
        source: params.source === 'pos_addon' ? 'POS_REDEEM_FINAL' : 'PACKAGE_REDEEM_FINAL',
        status: 'posted',
        totalDebit: revAmount,
        totalCredit: revAmount,
        lines: [
          {
            accountCode: '2-00-05',
            accountName: 'Pendapatan Diterima di Muka (Unearned Package & POS)',
            divisionCode: '00',
            debit: revAmount,
            credit: 0,
            memo: `Release Unearned on Redeem · ${params.bandCode}`,
          },
          {
            accountCode: revAccountCode,
            accountName: revMeta.name,
            divisionCode: divCode,
            debit: 0,
            credit: revAmount,
            memo: `Final Revenue Div ${divCode} · ${params.itemName}`,
          },
        ],
        createdBy: params.staffEmail,
        createdAt: serverTimestamp(),
      }).catch((err) => console.warn('[posAddonEngine] accounting_journals redeem write failed:', err))
    );
  }

  if (params.source === 'pos_addon' && params.posOrderId && !params.skipOrderProgressUpdate) {
    parallelWrites.push(
      reconcilePosOrderFromBand({
        posOrderId: params.posOrderId,
        posOrderRef: params.posOrderRef,
        bandDocId: params.bandDocId,
        fallbackRedeemedAt: nowIso,
        staffEmail: params.staffEmail,
      }).catch((err) => console.warn('[posAddonEngine] pos_orders reconcile failed:', err))
    );
  }

  if (params.source === 'pos_addon' && params.agentId && commAmount > 0) {
    const payoutDocId = `pos_comm_${safeEntKey}`;
    const payoutRef = doc(db, 'payouts', payoutDocId);
    parallelWrites.push(
      (async () => {
        const existingPayout = await getDoc(payoutRef);
        if (!existingPayout.exists()) {
          await setDoc(payoutRef, {
            type: 'agent_commission',
            source: 'pos_addon',
            agentId: params.agentId,
            agentName: params.agentName || 'Travel Agent',
            bookingId: params.bookingId || params.posOrderRef || '',
            posOrderId: params.posOrderId || '',
            posOrderRef: params.posOrderRef || '',
            bandCode: params.bandCode,
            guestName: params.guestName,
            itemName: params.itemName,
            itemLabel: params.itemName,
            divisionCode: divCode,
            grossAmount: revAmount,
            commissionPct: Number(params.commissionPct || 0),
            amount: commAmount,
            amountIDR: commAmount,
            currency: 'IDR',
            status: 'pending',
            paymentMethod: 'Bank Transfer',
            referenceNote: `POS Add-On ${params.posOrderRef || params.bandCode}: ${params.itemName}`,
            notes: `On-Site POS Add-On (${params.posOrderRef || params.bandCode}): ${params.itemName} · ${Number(params.commissionPct || 0)}% Comm (Redeemed)`,
            redeemedAt: nowIso,
            redeemedBy: params.staffEmail,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      })().catch(() => {}),
      postDoubleEntryJournal({
        journalId: `jrn_pos_comm_${safeEntKey}`,
        journalDate: todayStr,
        sourceType: 'NFC_TAP',
        sourceId: payoutDocId,
        description: `Agent Commission Payable (POS Add-On Redeemed): ${params.agentName || params.agentId} · ${params.itemName}`,
        lines: [
          {
            accountId: '5-04-01',
            accountName: 'HPP Operasional Tour & Guide',
            divisionCode: divCode,
            debit: commAmount,
            credit: 0,
            memo: `Komisi Agent ${params.agentName || ''} (${params.commissionPct || 0}%) · ${params.itemName}`,
          },
          {
            accountId: '2-00-06',
            accountName: 'Utang Komisi Agent (Commission Payable)',
            divisionCode: '00',
            debit: 0,
            credit: commAmount,
            memo: `Utang Komisi POS Add-On ${params.posOrderRef || params.bandCode}`,
          },
        ],
      }).catch(() => {}),
      setDoc(doc(db, 'accounting_journals', `jv_pos_comm_${safeEntKey}`), {
        entryNo: `JV-COM-${safeEntKey.slice(-6).toUpperCase()}`,
        date: todayStr,
        reference: params.posOrderRef || params.bandCode,
        description: `Agent POS Add-On Commission Payable · ${params.agentName || params.agentId} (${params.itemName})`,
        source: 'AGENT_POS_COMMISSION',
        status: 'posted',
        totalDebit: commAmount,
        totalCredit: commAmount,
        lines: [
          {
            accountCode: '5-04-01',
            accountName: 'Komisi Agent & Biaya Transport Tour',
            divisionCode: divCode,
            debit: commAmount,
            credit: 0,
            memo: `Commission ${params.commissionPct || 0}% on ${params.itemName}`,
          },
          {
            accountCode: '2-00-06',
            accountName: 'Utang Komisi Agent (Commission Payable)',
            divisionCode: '00',
            debit: 0,
            credit: commAmount,
            memo: `Payable to ${params.agentName || params.agentId}`,
          },
        ],
        createdBy: params.staffEmail,
        createdAt: serverTimestamp(),
      }).catch(() => {})
    );
  }

  await Promise.allSettled(parallelWrites);

  return { alreadyProcessed: false, recognizedIDR: revAmount, commissionIDR: commAmount };
}

export interface PosOrderRedeemSnapshot {
  totalUnits: number;
  redeemedUnits: number;
  recognizedRevenueIDR: number;
  pendingRevenueIDR: number;
  recognizedCommissionIDR: number;
  revenueStatus: 'unearned' | 'partial_redeemed' | 'redeemed';
  status: 'pending_redeem' | 'partial_redeemed' | 'completed';
  commissionStatus: 'none' | 'pending_redeem' | 'partial_payable' | 'payable';
  lastRedeemedAt?: string;
  matchedEntitlementCount: number;
}

/**
 * Pure helper: computes exact redemption progress for a pos_orders record directly
 * from a wristband's entitlements & redeemedEntitlements array (zero +1 drift, zero double-count).
 */
export function computePosOrderRedeemSnapshot(
  order: Record<string, any>,
  band: {
    id?: string;
    entitlements?: any[];
    redeemedEntitlements?: string[];
  } | null | undefined
): PosOrderRedeemSnapshot | null {
  if (!order || !band) return null;
  const orderId = String(order.id || '').trim();
  const orderRefUpper = String(order.orderRef || order.refCode || '').trim().toUpperCase();
  const entIdSet = new Set<string>(
    Array.isArray(order.entitlementIds)
      ? order.entitlementIds.map((id: any) => String(id || '').trim()).filter(Boolean)
      : []
  );
  const bandRedeemedSet = new Set<string>(
    Array.isArray(band.redeemedEntitlements)
      ? band.redeemedEntitlements.map((id: any) => String(id || '').trim()).filter(Boolean)
      : []
  );
  const ents = Array.isArray(band.entitlements) ? band.entitlements : [];
  const matchingEnts = ents.filter((e: any) => {
    if (!e) return false;
    const eid = String(e.id || '').trim();
    if (eid && entIdSet.has(eid)) return true;
    if (orderId && String(e.posOrderId || '').trim() === orderId) return true;
    if (orderRefUpper && String(e.posOrderRef || '').trim().toUpperCase() === orderRefUpper) return true;
    return false;
  });

  if (matchingEnts.length === 0) return null;

  const isEntRedeemed = (e: any): boolean =>
    e?.active === false ||
    String(e?.status || '').toLowerCase() === 'inactive' ||
    String(e?.status || '').toLowerCase() === 'redeemed' ||
    bandRedeemedSet.has(String(e?.id || '').trim());

  const totalUnits = Math.max(
    1,
    Number(order.totalUnits || order.totalItems || matchingEnts.length || 1)
  );
  const totalAmt = Math.max(0, Number(order.totalAmount || 0));
  const totalComm = Math.max(0, Number(order.totalCommissionIDR || 0));
  const redeemedEnts = matchingEnts.filter(isEntRedeemed);
  const redeemedUnits = Math.min(totalUnits, redeemedEnts.length);
  const sumRev = redeemedEnts.reduce(
    (sum: number, e: any) => sum + Math.max(0, Math.round(Number(e?.allocatedRevenue || 0))),
    0
  );
  const sumComm = redeemedEnts.reduce(
    (sum: number, e: any) => sum + Math.max(0, Math.round(Number(e?.allocatedCommissionIDR || 0))),
    0
  );
  const allDone = redeemedUnits >= totalUnits;
  const recognizedRevenueIDR = allDone
    ? totalAmt
    : Math.min(
        totalAmt,
        sumRev > 0 ? sumRev : Math.round((totalAmt * redeemedUnits) / totalUnits)
      );
  const recognizedCommissionIDR = allDone ? totalComm : Math.min(totalComm, sumComm);
  const latestScannedAt = redeemedEnts
    .map((e: any) => String(e?.redeemedAt || e?.scannedAt || '').trim())
    .filter(Boolean)
    .sort()
    .pop();

  return {
    totalUnits,
    redeemedUnits,
    recognizedRevenueIDR,
    pendingRevenueIDR: Math.max(0, totalAmt - recognizedRevenueIDR),
    recognizedCommissionIDR,
    revenueStatus: allDone ? 'redeemed' : redeemedUnits > 0 ? 'partial_redeemed' : 'unearned',
    status: allDone ? 'completed' : redeemedUnits > 0 ? 'partial_redeemed' : 'pending_redeem',
    commissionStatus:
      totalComm <= 0
        ? 'none'
        : allDone
        ? 'payable'
        : redeemedUnits > 0
        ? 'partial_payable'
        : 'pending_redeem',
    ...(latestScannedAt ? { lastRedeemedAt: latestScannedAt } : {}),
    matchedEntitlementCount: matchingEnts.length,
  };
}

/**
 * Reconciles and persists a pos_orders record directly from its linked rfid_wristbands document.
 * Safe and idempotent to call after redeem, on retry, or from Transactions sync repair.
 */
export async function reconcilePosOrderFromBand(params: {
  posOrderId?: string;
  posOrderRef?: string;
  bandDocId?: string;
  bandSnapshot?: {
    id?: string;
    uid?: string;
    bandCode?: string;
    guestName?: string;
    bookingId?: string;
    entitlements?: any[];
    redeemedEntitlements?: string[];
  } | null;
  orderSnapshot?: Record<string, any> | null;
  fallbackRedeemedAt?: string;
  staffEmail?: string;
  alsoPostMissingRevenueJournals?: boolean;
}): Promise<{ updated: boolean; snapshot: PosOrderRedeemSnapshot | null; posOrderId?: string }> {
  let orderId = String(params.posOrderId || params.orderSnapshot?.id || '').trim();
  let orderData: Record<string, any> | null = params.orderSnapshot ? { ...params.orderSnapshot } : null;

  if (!orderData && orderId) {
    const snap = await getDoc(doc(db, 'pos_orders', orderId));
    if (snap.exists()) orderData = { id: snap.id, ...(snap.data() as any) };
  }
  if (!orderData && params.posOrderRef) {
    const refUpper = params.posOrderRef.trim().toUpperCase();
    const listSnap = await getDocs(query(collection(db, 'pos_orders'), limit(400)));
    const found = listSnap.docs.find((d) => {
      const data = d.data() as any;
      return String(data?.orderRef || data?.refCode || '').trim().toUpperCase() === refUpper;
    });
    if (found) {
      orderId = found.id;
      orderData = { id: found.id, ...(found.data() as any) };
    }
  }
  if (!orderData || !orderId) return { updated: false, snapshot: null };

  const bandId = String(params.bandDocId || orderData.bandDocId || params.bandSnapshot?.id || '').trim();
  let bandData: Record<string, any> | null = params.bandSnapshot ? { ...params.bandSnapshot } : null;
  if (!bandData && bandId) {
    const bandSnap = await getDoc(doc(db, 'rfid_wristbands', bandId));
    if (bandSnap.exists()) bandData = { id: bandSnap.id, ...(bandSnap.data() as any) };
  }
  if (!bandData) return { updated: false, snapshot: null, posOrderId: orderId };

  const snapshot = computePosOrderRedeemSnapshot({ ...orderData, id: orderId }, bandData);
  if (!snapshot) return { updated: false, snapshot: null, posOrderId: orderId };

  const nowIso = new Date().toISOString();
  const actorEmail = params.staffEmail || auth.currentUser?.email || 'system-sync';
  const isChanged =
    Number(orderData.redeemedUnits || 0) !== snapshot.redeemedUnits ||
    Number(orderData.recognizedRevenueIDR || 0) !== snapshot.recognizedRevenueIDR ||
    String(orderData.revenueStatus || '') !== snapshot.revenueStatus ||
    String(orderData.status || '') !== snapshot.status ||
    Number(orderData.recognizedCommissionIDR || 0) !== snapshot.recognizedCommissionIDR;

  if (isChanged) {
    await setDoc(
      doc(db, 'pos_orders', orderId),
      {
        redeemedUnits: snapshot.redeemedUnits,
        recognizedRevenueIDR: snapshot.recognizedRevenueIDR,
        revenueStatus: snapshot.revenueStatus,
        status: snapshot.status,
        recognizedCommissionIDR: snapshot.recognizedCommissionIDR,
        commissionStatus: snapshot.commissionStatus,
        ...(snapshot.lastRedeemedAt || params.fallbackRedeemedAt
          ? { lastRedeemedAt: snapshot.lastRedeemedAt || params.fallbackRedeemedAt }
          : {}),
        lastRedeemedBy: orderData.lastRedeemedBy || actorEmail,
        updatedAt: nowIso,
      },
      { merge: true }
    );
  }

  // Optionally backfill missing final-revenue ERP/Accounting journals when repairing past desynced redeems
  if (params.alsoPostMissingRevenueJournals && snapshot.redeemedUnits > 0 && bandId) {
    const orderRefUpper = String(orderData.orderRef || orderData.refCode || '').trim().toUpperCase();
    const entIdSet = new Set<string>(
      Array.isArray(orderData.entitlementIds)
        ? orderData.entitlementIds.map((id: any) => String(id || '').trim()).filter(Boolean)
        : []
    );
    const bandRedeemedSet = new Set<string>(
      Array.isArray(bandData.redeemedEntitlements)
        ? bandData.redeemedEntitlements.map((id: any) => String(id || '').trim()).filter(Boolean)
        : []
    );
    const ents = Array.isArray(bandData.entitlements) ? bandData.entitlements : [];
    const redeemedEnts = ents.filter((e: any) => {
      if (!e) return false;
      const eid = String(e.id || '').trim();
      const matchesOrder =
        (eid && entIdSet.has(eid)) ||
        String(e.posOrderId || '').trim() === orderId ||
        (orderRefUpper && String(e.posOrderRef || '').trim().toUpperCase() === orderRefUpper);
      if (!matchesOrder) return false;
      return (
        e?.active === false ||
        String(e?.status || '').toLowerCase() === 'inactive' ||
        String(e?.status || '').toLowerCase() === 'redeemed' ||
        bandRedeemedSet.has(eid)
      );
    });

    await Promise.allSettled(
      redeemedEnts.map((ent: any) =>
        recognizeItemRedemptionFinalRevenue({
          bandDocId: bandId,
          bandUid: String(bandData?.uid || orderData?.bandUid || orderData?.bandCode || bandId),
          bandCode: String(bandData?.bandCode || orderData?.bandCode || bandId),
          guestName: String(bandData?.guestName || orderData?.customerName || 'Guest'),
          bookingId: String(bandData?.bookingId || orderData?.bookingId || orderData?.orderRef || ''),
          entitlementId: String(ent.id),
          itemName: String(ent.name || 'Add-On'),
          categoryKey: (ent.categoryKey || 'watersport') as CategoryModuleKey,
          divisionCode: ent.divisionCode,
          allocatedRevenueIDR: Number(ent.allocatedRevenue || 0),
          source: 'pos_addon',
          posOrderId: orderId,
          posOrderRef: String(orderData?.orderRef || orderData?.refCode || ''),
          agentId: ent.agentId || orderData?.agentId || undefined,
          agentName: ent.agentName || orderData?.agentName || undefined,
          commissionPct: Number(ent.commissionPct || 0),
          allocatedCommissionIDR: Number(ent.allocatedCommissionIDR || 0),
          staffEmail: actorEmail,
          skipOrderProgressUpdate: true,
        })
      )
    );
  }

  return { updated: isChanged, snapshot, posOrderId: orderId };
}

/**
 * Quick 1-step Walk-In Band Issuance + Initial Point Top-Up at Counter.
 * Pairs a physical strap (from Ready stock or scanned UID) once in Firestore,
 * optionally attaches a referring Travel Agent, and loads starting points via Cash/QRIS/Card/Transfer.
 */
export async function issueWalkInBandWithTopUp(params: {
  physicalUid: string;
  guestName: string;
  guestPhone?: string;
  initialPoints: number;
  tender: 'Cash (IDR)' | 'QRIS' | 'Card / EDC' | 'Bank Transfer';
  agent?: { id: string; name: string } | null;
  staffEmail?: string;
}): Promise<{
  bandDocId: string;
  bandCode: string;
  uid: string;
  pointsBalance: number;
  amountIdr: number;
}> {
  const cleanUid = params.physicalUid.trim().toUpperCase();
  if (!cleanUid) throw new Error('Scan or select a physical wristband ID first.');
  const cleanGuest = params.guestName.trim() || 'Walk-In Guest';
  const points = Math.max(0, Math.round(Number(params.initialPoints || 0)));
  const amountIdr = points * NFC_COIN_VALUE_IDR;
  const nowIso = new Date().toISOString();
  const todayStr = todayLocalYmd();
  const walkInRef = `WLK-${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
  const bandBookingId = `${walkInRef}-A1`;
  const bandCode = `#${walkInRef}-A1`;
  const bandDocId = `rfid_${bandBookingId}`;
  const operatorEmail = auth.currentUser?.email || params.staffEmail || 'counter-staff';
  const parsed = parsePhysicalBandId(cleanUid);

  const historyEntry = {
    id: `walkin_init_${Date.now()}`,
    timestamp: nowIso,
    bandDocId,
    bandBookingId,
    bandSuffix: 'A1',
    uid: parsed.canonical || cleanUid,
    bookingId: walkInRef,
    slotIndex: 1,
    slotLabel: 'Guest #1',
    actionType: points > 0 ? ('POINTS_TOPUP' as const) : ('WRISTBAND_ENCODED' as const),
    title: points > 0 ? `Walk-In Band + Top-Up (+${points.toLocaleString()} Pts)` : 'Walk-In Band Issued',
    details: `${params.tender}${params.agent ? ` · Agent: ${params.agent.name}` : ''}`,
    pointsDelta: points,
    balanceAfter: points,
    staffName: operatorEmail,
  };

  await setDoc(doc(db, 'rfid_wristbands', bandDocId), {
    uid: parsed.canonical || cleanUid,
    ...(parsed.chipUid ? { chipUid: parsed.chipUid } : {}),
    ...(parsed.chipColonHex ? { chipColonHex: parsed.chipColonHex } : {}),
    ...(parsed.bandNumber ? { bandNumber: parsed.bandNumber } : {}),
    bookingId: walkInRef,
    bandBookingId,
    bandSuffix: 'A1',
    bandCode,
    slotIndex: 1,
    totalSlots: 1,
    guestType: 'Adult',
    slotLabel: 'Guest #1',
    bookingSource: params.agent ? 'Agent - Walk-In' : 'Walk-In / Counter',
    isWalkIn: !params.agent,
    agentId: params.agent?.id || null,
    agentName: params.agent?.name || null,
    guestName: cleanGuest,
    guestPhone: (params.guestPhone || '').trim(),
    tourTitle: 'Walk-In Points Band',
    packageName: 'On-Site Points Pass',
    bookingDate: todayStr,
    paxCount: 1,
    pointsBalance: points,
    walletBalance: amountIdr,
    balance: points,
    packagePoints: 0,
    lockerNumber: 'COUNTER',
    status: 'active',
    physicallyWritten: true,
    rfidWriteMethod: 'manual',
    entitlements: [],
    purchases: [],
    bandHistory: [historyEntry],
    lastActionAt: nowIso,
    lastActionSummary: historyEntry.title,
    issuedAt: nowIso,
    updatedAt: serverTimestamp(),
  });

  await recordBandUsageInInventory(parsed.canonical || cleanUid, {
    bookingId: walkInRef,
    bandBookingId,
    bandCode,
    guestName: cleanGuest,
  }).catch(() => {});

  if (points > 0) {
    const debitCode = params.tender === 'Cash (IDR)' ? '1-00-01' : '1-00-02';
    const debitName = params.tender === 'Cash (IDR)' ? 'Kas Operasional (Cash on Hand)' : 'Bank BCA Operasional / QRIS / EDC';

    await addDoc(collection(db, 'nfc_transactions'), {
      refCode: walkInRef,
      type: 'TOPUP',
      uid: parsed.canonical || cleanUid,
      bandDocId,
      bandCode,
      bookingId: walkInRef,
      guestName: cleanGuest,
      pointsDelta: points,
      amountIdr,
      balanceAfter: points,
      paymentMethod: params.tender,
      operatorEmail,
      createdAt: nowIso,
      serverCreatedAt: serverTimestamp(),
    }).catch(() => {});

    try {
      await postDoubleEntryJournal({
        journalId: `jrn_topup_${walkInRef}`,
        journalDate: todayStr,
        sourceType: 'NFC_TAP',
        sourceId: walkInRef,
        description: `Walk-In Band Top-Up ${bandCode} (+${points} Pts via ${params.tender})`,
        lines: [
          {
            accountId: '1-00-01',
            accountName: 'Kas & Bank Operasional',
            divisionCode: '00',
            debit: amountIdr,
            credit: 0,
            memo: `Top-Up ${bandCode} (${params.tender})`,
          },
          {
            accountId: '2-00-02',
            accountName: 'Liabilitas Point Gelang NFC',
            divisionCode: '00',
            debit: 0,
            credit: amountIdr,
            memo: `Deposit Point ${cleanGuest}`,
          },
        ],
      });
    } catch {
      // Non-blocking ERP sync
    }

    try {
      await setDoc(doc(db, 'accounting_journals', `jv_topup_${walkInRef}`), {
        entryNo: `JV-${walkInRef}`,
        date: todayStr,
        reference: walkInRef,
        description: `Walk-In Band Top-Up ${bandCode} (+${points} Pts via ${params.tender})`,
        source: 'NFC_TOPUP',
        status: 'posted',
        totalDebit: amountIdr,
        totalCredit: amountIdr,
        lines: [
          {
            accountCode: debitCode,
            accountName: debitName,
            divisionCode: '00',
            debit: amountIdr,
            credit: 0,
            memo: `Top-Up ${bandCode} (${params.tender})`,
          },
          {
            accountCode: '2-00-02',
            accountName: 'Deposit Gelang NFC Tamu (Unearned Points)',
            divisionCode: '00',
            debit: 0,
            credit: amountIdr,
            memo: `Guest Deposit ${cleanGuest}`,
          },
        ],
        createdBy: operatorEmail,
        createdAt: serverTimestamp(),
      });
    } catch {
      // Non-blocking enterprise journal sync
    }
  }

  return {
    bandDocId,
    bandCode,
    uid: parsed.canonical || cleanUid,
    pointsBalance: points,
    amountIdr,
  };
}
