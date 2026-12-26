import { jsPDF } from 'jspdf';

export type StaffLedgerEntryType = 'POS_SALE' | 'TOP_UP' | 'REDEEM';

export interface StaffLedgerEntry {
  id: string;
  timestamp: string;
  dateYmd: string;
  type: StaffLedgerEntryType;
  refCode: string;
  guestName: string;
  bandCode: string;
  summary: string;
  category: string;
  paymentMethod: string;
  amountIdr: number;
  pointsDelta: number;
  operatorEmail: string;
  stationLabel: string;
  status: string;
}

export interface ShiftReconciliationSummary {
  shiftId: string;
  status: 'open' | 'closed';
  stationName: string;
  staffName: string;
  staffEmail: string;
  openedAt: string;
  closedAt?: string;
  openingFloatIdr: number;
  cashCollectedIdr: number;
  qrisCollectedIdr: number;
  cardCollectedIdr: number;
  transferCollectedIdr: number;
  bandWalletSpentIdr: number;
  expectedCashIdr: number;
  actualCashCountedIdr?: number;
  varianceIdr?: number;
  handoverNote?: string;
}

export interface RedeemTrackerExportRow {
  itemLabel: string;
  category: string;
  toRedeem: number;
  redeemed: number;
  remaining: number;
}

export interface UnredeemedBandExportRow {
  serviceDateYmd: string;
  bandCode: string;
  guestName: string;
  itemLabel: string;
  category: string;
  reason: string;
  note?: string;
  updatedBy?: string;
}

export interface StaffReportSummary {
  companyName: string;
  staffLabel: string;
  dateRangeLabel: string;
  generatedAtLabel: string;
  isRedeemOnlyStation?: boolean;
  totalCashInIdr: number;
  totalPosSalesIdr: number;
  totalPosPointsUsed: number;
  totalTopUpIdr: number;
  totalTopUpPoints: number;
  posOrderCount: number;
  topUpCount: number;
  redeemCount: number;
  tenderBreakdown: Array<{ method: string; count: number; amountIdr: number }>;
  categoryBreakdown: Array<{ category: string; count: number; amountIdr: number }>;
  redeemTracker?: RedeemTrackerExportRow[];
  unredeemedBands?: UnredeemedBandExportRow[];
  shiftReconciliation?: ShiftReconciliationSummary;
}

const fmtIdr = (v: number) => `Rp ${Math.round(Number(v || 0)).toLocaleString('id-ID')}`;

function escapeXml(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Exports a clean multi-worksheet Excel workbook (.xls SpreadsheetML)
 * containing Summary, Shift Cash Reconciliation (if Z-Report), Payment Tenders, and Itemized Transactions.
 */
export function exportStaffReportToExcel(
  summary: StaffReportSummary,
  entries: StaffLedgerEntry[]
) {
  const safeDate = summary.dateRangeLabel.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32);
  const rec = summary.shiftReconciliation;

  const shiftRows: Array<Array<string | number>> = rec
    ? [
        ['Cash Drawer Reconciliation (Z-Report)', ''],
        ['Shift ID', rec.shiftId],
        ['Station', rec.stationName],
        ['Status', rec.status.toUpperCase()],
        ['Opened At', new Date(rec.openedAt).toLocaleString('en-GB')],
        ['Closed At', rec.closedAt ? new Date(rec.closedAt).toLocaleString('en-GB') : 'In Progress'],
        ['Opening Cash Float (IDR)', Math.round(rec.openingFloatIdr)],
        ['Cash Sales & Top-Ups (IDR)', Math.round(rec.cashCollectedIdr)],
        ['Expected Cash in Drawer (IDR)', Math.round(rec.expectedCashIdr)],
        [
          'Actual Cash Counted (IDR)',
          rec.actualCashCountedIdr !== undefined ? Math.round(rec.actualCashCountedIdr) : 'Pending',
        ],
        [
          'Cash Variance Over / Short (IDR)',
          rec.varianceIdr !== undefined ? Math.round(rec.varianceIdr) : 0,
        ],
        ['QRIS Collected (IDR)', Math.round(rec.qrisCollectedIdr)],
        ['Card / EDC Collected (IDR)', Math.round(rec.cardCollectedIdr)],
        ['Bank Transfer Collected (IDR)', Math.round(rec.transferCollectedIdr)],
        ['Band Wallet Spent (IDR)', Math.round(rec.bandWalletSpentIdr)],
        ['Handover Note', rec.handoverNote || '-'],
        ['', ''],
      ]
    : [];

  const trackerRows: Array<Array<string | number>> =
    summary.redeemTracker && summary.redeemTracker.length > 0
      ? [
          ['Redeem Tracker', 'Category', 'To Redeem', 'Redeemed', 'Not Redeemed'],
          ...summary.redeemTracker.map((r) => [
            r.itemLabel,
            r.category,
            r.toRedeem,
            r.redeemed,
            r.remaining,
          ]),
          ['', ''],
        ]
      : [];

  const monetarySummaryRows: Array<Array<string | number>> = summary.isRedeemOnlyStation
    ? [
        ['Metric', 'Value'],
        ['Item Redemptions Count', summary.redeemCount],
        [
          'Total Scheduled (To Redeem)',
          (summary.redeemTracker || []).reduce((acc, r) => acc + r.toRedeem, 0),
        ],
        [
          'Total Redeemed',
          (summary.redeemTracker || []).reduce((acc, r) => acc + r.redeemed, 0),
        ],
        [
          'Total Not Redeemed',
          (summary.redeemTracker || []).reduce((acc, r) => acc + r.remaining, 0),
        ],
        ['', ''],
      ]
    : [
        ['Metric', 'Value'],
        ['Total Cash / Non-Points Collected (IDR)', summary.totalCashInIdr],
        ['POS Add-On Sales (IDR Value)', summary.totalPosSalesIdr],
        ['POS Band Points Deducted (Pts)', summary.totalPosPointsUsed],
        ['Counter Top-Up Deposits (IDR)', summary.totalTopUpIdr],
        ['Counter Top-Up Points Issued (Pts)', summary.totalTopUpPoints],
        ['POS Orders Count', summary.posOrderCount],
        ['Top-Up Count', summary.topUpCount],
        ['Item Redemptions Count', summary.redeemCount],
        ['', ''],
        ['Payment Tender Breakdown', 'Count', 'Amount (IDR)'],
        ...summary.tenderBreakdown.map((t) => [t.method, t.count, t.amountIdr]),
        ['', ''],
        ['Category Breakdown', 'Count', 'Amount (IDR)'],
        ...summary.categoryBreakdown.map((c) => [c.category, c.count, c.amountIdr]),
        ['', ''],
      ];

  const summaryRows: Array<Array<string | number>> = [
    [
      rec
        ? 'Caspla Bali Group — Staff Shift Close Z-Report'
        : summary.isRedeemOnlyStation
        ? 'Caspla Bali Group — Station Redeem Report'
        : 'Caspla Bali Group — Staff POS & Counter Shift Report',
      '',
    ],
    ['Generated At', summary.generatedAtLabel],
    ['Staff / Scope', summary.staffLabel],
    ['Period', summary.dateRangeLabel],
    ['', ''],
    ...shiftRows,
    ...monetarySummaryRows,
    ...trackerRows,
  ];

  const unredeemedHeader = [
    'Service Date',
    'Band Code',
    'Guest Name',
    'Unredeemed Item',
    'Category',
    'Reason',
    'Extra Note',
    'Updated By',
  ];

  const unredeemedRows = (summary.unredeemedBands || []).map((u) => [
    u.serviceDateYmd || '-',
    u.bandCode || '-',
    u.guestName || 'Guest',
    u.itemLabel || '-',
    u.category || '-',
    u.reason || 'Not Specified',
    u.note || '',
    u.updatedBy || '',
  ]);

  const txHeader = [
    'Date & Time',
    'Type',
    'Reference',
    'Band Code',
    'Guest Name',
    'Details',
    'Category',
    'Payment Method',
    'Amount (IDR)',
    'Points',
    'Staff',
  ];

  const txRows = entries.map((e) => [
    e.timestamp ? new Date(e.timestamp).toLocaleString('en-GB') : e.dateYmd,
    e.type === 'POS_SALE' ? 'POS Sale' : e.type === 'TOP_UP' ? 'Top Up' : 'Redeem',
    e.refCode,
    e.bandCode,
    e.guestName,
    e.summary,
    e.category,
    e.paymentMethod,
    Math.round(e.amountIdr || 0),
    Math.round(e.pointsDelta || 0),
    e.operatorEmail,
  ]);

  const renderRowsXml = (rows: Array<Array<string | number>>, isHeaderFirst = false) =>
    rows
      .map((row, rIdx) => {
        const styleAttr = isHeaderFirst && rIdx === 0 ? ' ss:StyleID="Header"' : '';
        const cells = row
          .map((cell) => {
            const isNum = typeof cell === 'number' && Number.isFinite(cell);
            return `<Cell${styleAttr}><Data ss:Type="${isNum ? 'Number' : 'String'}">${escapeXml(
              cell
            )}</Data></Cell>`;
          })
          .join('');
        return `<Row>${cells}</Row>`;
      })
      .join('\n');

  const unredeemedSheetXml =
    summary.unredeemedBands !== undefined
      ? `
  <Worksheet ss:Name="Unredeemed Bands">
    <Table>
      ${renderRowsXml([unredeemedHeader, ...unredeemedRows], true)}
    </Table>
  </Worksheet>`
      : '';

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Font ss:FontName="Calibri" ss:Size="10" ss:Color="#0F172A"/>
    </Style>
    <Style ss:ID="Header">
      <Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#0F766E" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="Shift Summary">
    <Table>
      ${renderRowsXml(summaryRows, false)}
    </Table>
  </Worksheet>${unredeemedSheetXml}
  <Worksheet ss:Name="Transactions">
    <Table>
      ${renderRowsXml([txHeader, ...txRows], true)}
    </Table>
  </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  triggerDownload(blob, `caspla-staff-report-${safeDate}.xls`);
}

/**
 * Exports a clean A4 Staff POS Shift Report PDF using jsPDF.
 */
export function exportStaffReportToPdf(
  summary: StaffReportSummary,
  entries: StaffLedgerEntry[]
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  let y = 16;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 16) {
      doc.addPage();
      y = 16;
    }
  };

  // Brand Header Band
  doc.setFillColor(15, 118, 110); // Coastal Lagoon Teal #0F766E
  doc.rect(0, 0, pageWidth, 26, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(summary.companyName || 'Caspla Bali Group', margin, 11);
  const rec = summary.shiftReconciliation;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    rec
      ? 'Staff Shift Close Cash Handover (Z-Report)'
      : summary.isRedeemOnlyStation
      ? 'Station Redeem Tracker & Unredeemed Bands Report'
      : 'Staff POS, Top Up & Redeem Shift Report',
    margin,
    17.5
  );
  doc.setFontSize(8.5);
  doc.text(`Generated: ${summary.generatedAtLabel}`, pageWidth - margin, 11, { align: 'right' });
  doc.text(`Period: ${summary.dateRangeLabel}`, pageWidth - margin, 17.5, { align: 'right' });

  y = 34;
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(`Staff Scope: ${summary.staffLabel}`, margin, y);
  y += 6;

  // Optional Shift Cash Drawer Reconciliation (Z-Report)
  if (rec) {
    doc.setFillColor(240, 253, 250);
    doc.setDrawColor(153, 246, 228);
    doc.roundedRect(margin, y, pageWidth - margin * 2, 34, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(15, 118, 110);
    doc.text(
      `CASH DRAWER RECONCILIATION · ${rec.stationName.toUpperCase()} (${rec.status.toUpperCase()})`,
      margin + 4,
      y + 6
    );
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Opened: ${new Date(rec.openedAt).toLocaleString('en-GB')}${
        rec.closedAt ? `  |  Closed: ${new Date(rec.closedAt).toLocaleString('en-GB')}` : ''
      }`,
      margin + 4,
      y + 11
    );

    const colW = (pageWidth - margin * 2 - 8) / 4;
    const drawerCols = [
      { label: 'Opening Float', val: fmtIdr(rec.openingFloatIdr) },
      { label: 'Cash Sales & Top-Up', val: fmtIdr(rec.cashCollectedIdr) },
      { label: 'Expected Cash', val: fmtIdr(rec.expectedCashIdr) },
      {
        label: 'Actual Counted',
        val:
          rec.actualCashCountedIdr !== undefined ? fmtIdr(rec.actualCashCountedIdr) : 'Pending',
      },
    ];
    drawerCols.forEach((c, idx) => {
      const cx = margin + 4 + idx * colW;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(c.label, cx, y + 17.5);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(15, 23, 42);
      doc.text(c.val, cx, y + 23);
    });

    const variance = Number(rec.varianceIdr ?? 0);
    const varianceLabel =
      rec.actualCashCountedIdr === undefined
        ? 'Variance: Pending Count'
        : variance === 0
        ? 'Variance: EXACT MATCH (Rp 0)'
        : variance > 0
        ? `Variance: OVER +${fmtIdr(variance)}`
        : `Variance: SHORT ${fmtIdr(variance)}`;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    if (variance < 0) doc.setTextColor(220, 38, 38);
    else doc.setTextColor(5, 150, 105);
    doc.text(varianceLabel, margin + 4, y + 30);

    if (rec.handoverNote) {
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(`Note: ${rec.handoverNote.slice(0, 68)}`, pageWidth - margin - 4, y + 30, {
        align: 'right',
      });
    }

    y += 39;
  }

  // KPI Grid
  const trackerList = summary.redeemTracker || [];
  const totalScheduled = trackerList.reduce((acc, r) => acc + r.toRedeem, 0);
  const totalTrackerRedeemed = trackerList.reduce((acc, r) => acc + r.redeemed, 0);
  const totalTrackerRemaining = trackerList.reduce((acc, r) => acc + r.remaining, 0);

  if (summary.isRedeemOnlyStation) {
    const boxW = (pageWidth - margin * 2 - 6) / 3;
    const redeemKpis = [
      { label: 'To Redeem (Scheduled)', value: String(totalScheduled) },
      { label: 'Redeemed', value: String(totalTrackerRedeemed) },
      { label: 'Not Redeemed (Remaining)', value: String(totalTrackerRemaining) },
    ];
    redeemKpis.forEach((k, idx) => {
      const x = margin + idx * (boxW + 3);
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(x, y, boxW, 18, 2, 2, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(k.label, x + 3, y + 6);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.setTextColor(idx === 1 ? 15 : 15, idx === 1 ? 118 : 23, idx === 1 ? 110 : 42);
      doc.text(k.value, x + 3, y + 13.5);
    });
    y += 24;
  } else {
    const boxW = (pageWidth - margin * 2 - 9) / 4;
    const kpis = [
      { label: 'Cash / Card / QRIS In', value: fmtIdr(summary.totalCashInIdr) },
      { label: 'POS Sales Value', value: fmtIdr(summary.totalPosSalesIdr) },
      { label: 'Top-Up Deposits', value: fmtIdr(summary.totalTopUpIdr) },
      {
        label: 'Operations Count',
        value: `${summary.posOrderCount} POS · ${summary.topUpCount} TopUp · ${summary.redeemCount} Red`,
      },
    ];

    kpis.forEach((k, idx) => {
      const x = margin + idx * (boxW + 3);
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(226, 232, 240);
      doc.roundedRect(x, y, boxW, 18, 2, 2, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(k.label, x + 3, y + 6);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(idx === 3 ? 7.5 : 9.5);
      doc.setTextColor(15, 23, 42);
      doc.text(k.value, x + 3, y + 13.5, { maxWidth: boxW - 6 });
    });
    y += 24;

    // Payment Tender Breakdown
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text('Payment Tender Breakdown', margin, y);
    y += 4;

    doc.setFillColor(241, 245, 249);
    doc.rect(margin, y, pageWidth - margin * 2, 6.5, 'F');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text('Tender / Method', margin + 3, y + 4.4);
    doc.text('Transactions', margin + 100, y + 4.4, { align: 'right' });
    doc.text('Amount (IDR)', pageWidth - margin - 3, y + 4.4, { align: 'right' });
    y += 7;

    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    if (summary.tenderBreakdown.length === 0) {
      doc.text('No monetary transactions recorded in this period.', margin + 3, y + 4);
      y += 7;
    } else {
      summary.tenderBreakdown.forEach((row) => {
        ensureSpace(7);
        doc.text(row.method, margin + 3, y + 4);
        doc.text(String(row.count), margin + 100, y + 4, { align: 'right' });
        doc.text(fmtIdr(row.amountIdr), pageWidth - margin - 3, y + 4, { align: 'right' });
        doc.setDrawColor(241, 245, 249);
        doc.line(margin, y + 6, pageWidth - margin, y + 6);
        y += 6.5;
      });
    }

    y += 6;
  }

  // Redeem Tracker Table (To Redeem vs Redeemed vs Remaining)
  const tableW = pageWidth - margin * 2;
  if (trackerList.length > 0) {
    ensureSpace(24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text('Redeem Tracker (To Redeem vs Redeemed)', margin, y);
    y += 3.5;

    const drawTrackerHeader = () => {
      doc.setFillColor(15, 118, 110);
      doc.rect(margin, y, tableW, 7, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(255, 255, 255);
      doc.text('Item / Activity', margin + 3, y + 4.7);
      doc.text('Category', margin + 84, y + 4.7);
      doc.text('To Redeem', margin + 128, y + 4.7, { align: 'right' });
      doc.text('Redeemed', margin + 153, y + 4.7, { align: 'right' });
      doc.text('Not Redeemed', pageWidth - margin - 3, y + 4.7, { align: 'right' });
      y += 7;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(15, 23, 42);
    };

    drawTrackerHeader();

    trackerList.forEach((row, idx) => {
      if (y + 6.5 > pageHeight - 16) {
        doc.addPage();
        y = 16;
        drawTrackerHeader();
      }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, tableW, 6.5, 'F');
      }
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      doc.text(row.itemLabel.slice(0, 42), margin + 3, y + 4.4);
      doc.text(row.category.slice(0, 14), margin + 84, y + 4.4);
      doc.text(String(row.toRedeem), margin + 128, y + 4.4, { align: 'right' });
      doc.text(String(row.redeemed), margin + 153, y + 4.4, { align: 'right' });
      doc.text(String(row.remaining), pageWidth - margin - 3, y + 4.4, { align: 'right' });
      doc.setDrawColor(241, 245, 249);
      doc.line(margin, y + 6.5, pageWidth - margin, y + 6.5);
      y += 6.5;
    });

    y += 7;
  }

  // Unredeemed Bands & Extra Information / Reasons Table
  const unredeemedList = summary.unredeemedBands || [];
  if (unredeemedList.length > 0) {
    ensureSpace(24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(15, 23, 42);
    doc.text(`Unredeemed Bands & Reasons (${unredeemedList.length})`, margin, y);
    y += 3.5;

    const drawUnredeemedHeader = () => {
      doc.setFillColor(51, 65, 85);
      doc.rect(margin, y, tableW, 7, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(255, 255, 255);
      doc.text('Date', margin + 2.5, y + 4.7);
      doc.text('Band / Guest', margin + 20, y + 4.7);
      doc.text('Unredeemed Item', margin + 74, y + 4.7);
      doc.text('Reason / Extra Information', margin + 126, y + 4.7);
      y += 7;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(15, 23, 42);
    };

    drawUnredeemedHeader();

    unredeemedList.slice(0, 220).forEach((item, idx) => {
      if (y + 6.5 > pageHeight - 16) {
        doc.addPage();
        y = 16;
        drawUnredeemedHeader();
      }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, tableW, 6.5, 'F');
      }
      const dateStr = (item.serviceDateYmd || '-').slice(5);
      const guestCell = `${item.bandCode || '-'} ${item.guestName || ''}`.trim().slice(0, 26);
      const itemCell = (item.itemLabel || '-').slice(0, 27);
      const reasonText = item.reason
        ? item.note
          ? `${item.reason} (${item.note})`
          : item.reason
        : 'Not specified';

      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(dateStr, margin + 2.5, y + 4.4);
      doc.text(guestCell, margin + 20, y + 4.4);
      doc.text(itemCell, margin + 74, y + 4.4);
      doc.text(reasonText.slice(0, 34), margin + 126, y + 4.4);
      doc.setDrawColor(241, 245, 249);
      doc.line(margin, y + 6.5, pageWidth - margin, y + 6.5);
      y += 6.5;
    });

    y += 7;
  }

  // Transaction Ledger Table
  ensureSpace(22);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(`Itemized Shift Log (${entries.length})`, margin, y);
  y += 3.5;

  const drawLedgerHeader = () => {
    doc.setFillColor(15, 23, 42);
    doc.rect(margin, y, tableW, 7, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(255, 255, 255);
    doc.text('Time', margin + 2.5, y + 4.7);
    doc.text('Type', margin + 20, y + 4.7);
    doc.text('Band / Guest', margin + 38, y + 4.7);
    doc.text('Details', margin + 84, y + 4.7);
    doc.text('Tender', margin + 138, y + 4.7);
    doc.text('Amount', pageWidth - margin - 2.5, y + 4.7, { align: 'right' });
    y += 7;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
  };

  drawLedgerHeader();

  if (entries.length === 0) {
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No shift log entries recorded in this period.', margin + 2.5, y + 4.6);
    y += 7;
  } else {
    entries.slice(0, 220).forEach((entry, index) => {
      if (y + 6.5 > pageHeight - 16) {
        doc.addPage();
        y = 16;
        drawLedgerHeader();
      }
      if (index % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, tableW, 6.5, 'F');
      }
      const timeStr = entry.timestamp
        ? new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : entry.dateYmd;
      const typeLabel =
        entry.type === 'POS_SALE' ? 'POS' : entry.type === 'TOP_UP' ? 'Top Up' : 'Redeem';
      const guestCell = `${entry.bandCode || '-'} ${entry.guestName || ''}`.trim().slice(0, 24);
      const detailCell = (entry.summary || '-').slice(0, 32);
      const tenderCell = (entry.paymentMethod || '-').slice(0, 14);
      const amountCell =
        entry.amountIdr > 0
          ? fmtIdr(entry.amountIdr)
          : entry.pointsDelta !== 0
          ? `${entry.pointsDelta > 0 ? '+' : ''}${entry.pointsDelta} Pts`
          : '—';

      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(timeStr, margin + 2.5, y + 4.4);
      doc.text(typeLabel, margin + 20, y + 4.4);
      doc.text(guestCell, margin + 38, y + 4.4);
      doc.text(detailCell, margin + 84, y + 4.4);
      doc.text(tenderCell, margin + 138, y + 4.4);
      doc.text(amountCell, pageWidth - margin - 2.5, y + 4.4, { align: 'right' });
      doc.setDrawColor(241, 245, 249);
      doc.line(margin, y + 6.5, pageWidth - margin, y + 6.5);
      y += 6.5;
    });
  }

  // Footer signature line
  if (y > pageHeight - 24) {
    doc.addPage();
    y = 24;
  } else {
    y += 8;
  }
  doc.setDrawColor(203, 213, 225);
  doc.line(margin, y + 8, margin + 55, y + 8);
  doc.line(pageWidth - margin - 55, y + 8, pageWidth - margin, y + 8);
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('Prepared by (Station Staff)', margin, y + 13);
  doc.text('Verified by (Supervisor / Finance)', pageWidth - margin - 55, y + 13);

  const safeDate = summary.dateRangeLabel.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32);
  doc.save(`caspla-staff-report-${safeDate}.pdf`);
}
