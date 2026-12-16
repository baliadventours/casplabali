import { jsPDF } from 'jspdf';

export function generateSoftwareProposalPdf(): void {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageWidth = 210;
  const pageHeight = 297;
  const margin = 15;
  const contentWidth = pageWidth - margin * 2;

  const slate900 = '#0F172A';
  const slate600 = '#475569';
  const slate400 = '#94A3B8';
  const tealPrimary = '#0F766E';

  // --- Header ---
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.text('CASPLA CORE™ ENTERPRISE', margin, 20);

  doc.setFontSize(10);
  doc.setTextColor(tealPrimary);
  doc.text('SOFTWARE DEVELOPMENT & LONG-TERM MAINTENANCE PROPOSAL', margin, 26);

  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.4);
  doc.line(margin, 32, pageWidth - margin, 32);

  let currentY = 40;

  // --- Meta Info ---
  doc.setFontSize(8);
  doc.setTextColor(slate400);
  doc.setFont('helvetica', 'bold');
  doc.text('PREPARED FOR:', margin, currentY);
  doc.text('DATE:', pageWidth - margin - 40, currentY);

  currentY += 5;
  doc.setFontSize(9);
  doc.setTextColor(slate900);
  doc.setFont('helvetica', 'bold');
  doc.text('PT Caspla Bali Wisata (Caspla Bali Group)', margin, currentY);
  doc.setFont('helvetica', 'normal');
  doc.text('December 15, 2026', pageWidth - margin - 40, currentY);

  currentY += 12;

  // --- Section 1: Executive Summary ---
  doc.setFontSize(10);
  doc.setTextColor(tealPrimary);
  doc.setFont('helvetica', 'bold');
  doc.text('1. EXECUTIVE SUMMARY', margin, currentY);
  currentY += 6;

  doc.setFontSize(8.5);
  doc.setTextColor(slate600);
  doc.setFont('helvetica', 'normal');
  const summaryText =
    'Caspla Bali Group operates a high-volume multi-divisional tourist enterprise spanning fast boat transfers between Sanur and Nusa Penida, land tours, watersports, and beachfront dining. This proposal outlines the complete development, deployment, and ongoing maintenance of Caspla Core™—a unified cloud and offline-resilient NFC wristband operations platform designed to eliminate revenue leakage, streamline pier check-ins, and automate Indonesian PSAK accounting.';
  const summaryLines = doc.splitTextToSize(summaryText, contentWidth);
  doc.text(summaryLines, margin, currentY);
  currentY += summaryLines.length * 4.5 + 8;

  // --- Section 2: Scope of Work & Customization ---
  doc.setFontSize(10);
  doc.setTextColor(tealPrimary);
  doc.setFont('helvetica', 'bold');
  doc.text('2. SYSTEM SCOPE & DELIVERABLES', margin, currentY);
  currentY += 6;

  const deliverables = [
    'Fast Boat & Tour Ticketing: QR/NFC manifest syncing across Sanur and Nusa Penida piers.',
    'Cashless NFC Wristbands: Top-ups, real-time balance checks, and instant checkpoint redemptions.',
    'Beach Club & Pier POS: Offline-resilient point-of-sale for F&B, rentals, and retail.',
    'Agent CRM & OTA Feeds: Commission tracking for travel partner agents and automated Viator/Klook sync.',
    'Indonesian ERP & Accounting: Double-entry journal vouchers for every fast boat trip and sale.',
  ];

  deliverables.forEach((item) => {
    doc.setTextColor(slate900);
    doc.setFont('helvetica', 'bold');
    doc.text('•', margin + 2, currentY);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(slate600);
    const lines = doc.splitTextToSize(item, contentWidth - 8);
    doc.text(lines, margin + 6, currentY);
    currentY += lines.length * 4.5 + 2;
  });

  currentY += 6;

  // --- Section 3: Investment & Pricing Model ---
  doc.setFontSize(10);
  doc.setTextColor(tealPrimary);
  doc.setFont('helvetica', 'bold');
  doc.text('3. INVESTMENT & PRICING MODEL', margin, currentY);
  currentY += 6;

  // Table Header
  doc.setFillColor(241, 245, 249);
  doc.rect(margin, currentY, contentWidth, 7, 'F');
  doc.setTextColor(slate900);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('Milestone / Description', margin + 3, currentY + 4.5);
  doc.text('Amount (IDR)', pageWidth - margin - 35, currentY + 4.5);
  currentY += 7;

  const pricingRows = [
    ['Phase 1: Architecture, Multi-Division Setup & Data Migration', 'IDR 30,000,000'],
    ['Phase 2: NFC Hardware Integration, Pier UAT & Staff Training', 'IDR 35,000,000'],
    ['Phase 3: Final Go-Live & 30-Day Hypercare Support', 'IDR 35,000,000'],
    ['Total Customization & Development Investment', 'IDR 100,000,000'],
    ['Monthly SaaS & Long-Term Maintenance Retainer (Post-Launch)', 'IDR 7,500,000 / mo'],
  ];

  pricingRows.forEach((row, idx) => {
    doc.setFillColor(idx === 3 ? 240 : 255, idx === 3 ? 253 : 255, idx === 3 ? 250 : 255);
    doc.rect(margin, currentY, contentWidth, 7, 'F');
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, currentY + 7, pageWidth - margin, currentY + 7);

    doc.setFont('helvetica', idx === 3 ? 'bold' : 'normal');
    doc.setTextColor(idx === 3 ? tealPrimary : slate900);
    doc.text(row[0], margin + 3, currentY + 4.5);
    doc.text(row[1], pageWidth - margin - 35, currentY + 4.5);
    currentY += 7;
  });

  currentY += 10;

  // --- Section 4: Service Level Agreement (SLA) ---
  doc.setFontSize(10);
  doc.setTextColor(tealPrimary);
  doc.setFont('helvetica', 'bold');
  doc.text('4. SERVICE LEVEL AGREEMENT & MAINTENANCE', margin, currentY);
  currentY += 6;

  const slaText =
    '• System Uptime: 99.5% server and database availability.\n• Critical Support (Pier/POS outage): 30-minute response time, 2-hour resolution.\n• Data Ownership: 100% of customer databases, accounting ledgers, and booking records remain the exclusive property of Caspla Bali Group.\n• Security: Zero data sharing with third parties, fully encrypted cloud infrastructure.';
  const slaLines = doc.splitTextToSize(slaText, contentWidth);
  doc.setTextColor(slate600);
  doc.setFont('helvetica', 'normal');
  doc.text(slaLines, margin, currentY);
  currentY += slaLines.length * 4.5 + 12;

  // --- Signatures ---
  if (currentY > pageHeight - 45) {
    doc.addPage();
    currentY = 25;
  }

  doc.setFontSize(8.5);
  doc.setTextColor(slate400);
  doc.setFont('helvetica', 'bold');
  doc.text('ACCEPTED & AGREED BY:', margin, currentY);
  doc.text('DEVELOPER:', pageWidth - margin - 60, currentY);

  currentY += 18;
  doc.setDrawColor(148, 163, 184);
  doc.line(margin, currentY, margin + 65, currentY);
  doc.line(pageWidth - margin - 65, currentY, pageWidth - margin, currentY);

  currentY += 4;
  doc.setFontSize(8);
  doc.setTextColor(slate900);
  doc.text('PT Caspla Bali Wisata Management', margin, currentY);
  doc.text('Lead Software Engineer', pageWidth - margin - 65, currentY);

  // Save PDF
  doc.save('Caspla_Core_Software_Proposal.pdf');
}
