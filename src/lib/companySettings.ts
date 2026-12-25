import { useEffect, useState } from 'react';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { DEFAULT_ACCOUNTING_SETTINGS } from '../components/Admin/EnterpriseAccounting/accountingSchema';

export interface CompanyProfileSettings {
  companyLegalName: string;
  siteName: string;
  companyTagline: string;
  logoURL: string;
  invoiceLogoURL: string;
  taxId: string;
  officeAddress: string;
  companyCity: string;
  companyCountry: string;
  supportPhone: string;
  whatsappNumber: string;
  supportEmail: string;
  billingEmail: string;
  companyWebsite: string;
  bankName: string;
  bankAccountNumber: string;
  bankAccountHolder: string;
  bankBranch: string;
  swiftCode: string;
  invoicePrefix: string;
  invoicePaymentTermsDays: number;
  invoiceFooterNote: string;
  invoiceSignatureName: string;
  invoiceSignatureTitle: string;
}

export const DEFAULT_COMPANY_PROFILE: CompanyProfileSettings = {
  companyLegalName: DEFAULT_ACCOUNTING_SETTINGS.companyName || 'PT Caspla Bali Group',
  siteName: 'Caspla Bali Group',
  companyTagline: 'Fastboat, Beach Club, Watersport & Nusa Penida Tours',
  logoURL: '/assets/aistudio/caspla-website-logo_cf2bd520.png',
  invoiceLogoURL: '',
  taxId: DEFAULT_ACCOUNTING_SETTINGS.npwp || '01.234.567.8-901.000',
  officeAddress: DEFAULT_ACCOUNTING_SETTINGS.address || 'Jl. Pantai Matahari Terbit, Sanur, Denpasar, Bali 80227',
  companyCity: 'Denpasar, Bali',
  companyCountry: 'Indonesia',
  supportPhone: '+62 812-3456-7890',
  whatsappNumber: '+62 812-3456-7890',
  supportEmail: 'info@casplabaligroup.com',
  billingEmail: 'finance@casplabaligroup.com',
  companyWebsite: 'https://casplabaligroup.com',
  bankName: 'Bank Central Asia (BCA)',
  bankAccountNumber: '7720-8899-10',
  bankAccountHolder: 'PT Caspla Bali Group',
  bankBranch: 'KCU Denpasar, Bali',
  swiftCode: 'CENAIDJA',
  invoicePrefix: 'INV-CBG',
  invoicePaymentTermsDays: 14,
  invoiceFooterNote:
    'Please include the Invoice Number as your transfer reference and send payment confirmation to our Finance team.',
  invoiceSignatureName: 'Finance & Accounting Department',
  invoiceSignatureTitle: 'PT Caspla Bali Group',
};

export function resolveCompanyLogo(company: Partial<CompanyProfileSettings> | null | undefined): string {
  return (company?.invoiceLogoURL || company?.logoURL || '').trim();
}

export function normalizeCompanySettings(raw?: Record<string, any> | null): CompanyProfileSettings {
  if (!raw) return { ...DEFAULT_COMPANY_PROFILE };
  return {
    companyLegalName: String(raw.companyLegalName ?? DEFAULT_COMPANY_PROFILE.companyLegalName),
    siteName: String(raw.siteName ?? DEFAULT_COMPANY_PROFILE.siteName),
    companyTagline: String(raw.companyTagline ?? DEFAULT_COMPANY_PROFILE.companyTagline),
    logoURL:
      !raw.logoURL || String(raw.logoURL).includes('IMG_6607_382aab8b')
        ? DEFAULT_COMPANY_PROFILE.logoURL
        : String(raw.logoURL),
    invoiceLogoURL:
      raw.invoiceLogoURL && !String(raw.invoiceLogoURL).includes('IMG_6607_382aab8b')
        ? String(raw.invoiceLogoURL)
        : '',
    taxId: String(raw.taxId ?? DEFAULT_COMPANY_PROFILE.taxId),
    officeAddress: String(raw.officeAddress ?? DEFAULT_COMPANY_PROFILE.officeAddress),
    companyCity: String(raw.companyCity ?? DEFAULT_COMPANY_PROFILE.companyCity),
    companyCountry: String(raw.companyCountry ?? DEFAULT_COMPANY_PROFILE.companyCountry),
    supportPhone: String(raw.supportPhone ?? DEFAULT_COMPANY_PROFILE.supportPhone),
    whatsappNumber: String(raw.whatsappNumber ?? DEFAULT_COMPANY_PROFILE.whatsappNumber),
    supportEmail: String(raw.supportEmail ?? DEFAULT_COMPANY_PROFILE.supportEmail),
    billingEmail: String(raw.billingEmail ?? raw.supportEmail ?? DEFAULT_COMPANY_PROFILE.billingEmail),
    companyWebsite: String(raw.companyWebsite ?? DEFAULT_COMPANY_PROFILE.companyWebsite),
    bankName: String(raw.bankName ?? DEFAULT_COMPANY_PROFILE.bankName),
    bankAccountNumber: String(raw.bankAccountNumber ?? DEFAULT_COMPANY_PROFILE.bankAccountNumber),
    bankAccountHolder: String(raw.bankAccountHolder ?? DEFAULT_COMPANY_PROFILE.bankAccountHolder),
    bankBranch: String(raw.bankBranch ?? DEFAULT_COMPANY_PROFILE.bankBranch),
    swiftCode: String(raw.swiftCode ?? DEFAULT_COMPANY_PROFILE.swiftCode),
    invoicePrefix: String(raw.invoicePrefix ?? DEFAULT_COMPANY_PROFILE.invoicePrefix),
    invoicePaymentTermsDays: Math.max(
      0,
      Number(raw.invoicePaymentTermsDays ?? DEFAULT_COMPANY_PROFILE.invoicePaymentTermsDays) || 14
    ),
    invoiceFooterNote: String(raw.invoiceFooterNote ?? DEFAULT_COMPANY_PROFILE.invoiceFooterNote),
    invoiceSignatureName: String(raw.invoiceSignatureName ?? DEFAULT_COMPANY_PROFILE.invoiceSignatureName),
    invoiceSignatureTitle: String(raw.invoiceSignatureTitle ?? DEFAULT_COMPANY_PROFILE.invoiceSignatureTitle),
  };
}

export function useCompanySettings(): {
  company: CompanyProfileSettings;
  loading: boolean;
} {
  const [company, setCompany] = useState<CompanyProfileSettings>(DEFAULT_COMPANY_PROFILE);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const docRef = doc(db, 'settings', 'general');
    const unsub = onSnapshot(
      docRef,
      (snap) => {
        if (snap.exists()) {
          setCompany(normalizeCompanySettings(snap.data() as Record<string, any>));
        } else {
          setCompany({ ...DEFAULT_COMPANY_PROFILE });
        }
        setLoading(false);
      },
      () => {
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  return { company, loading };
}

export async function saveCompanySettings(
  patch: Partial<CompanyProfileSettings>
): Promise<void> {
  await setDoc(doc(db, 'settings', 'general'), patch, { merge: true });
}

/**
 * Resizes and encodes an uploaded logo file into a crisp, lightweight data URL
 * so logos work immediately across browsers and A4 print dialogs without external CDN CORS issues.
 */
export function compressLogoToDataUrl(
  file: File,
  maxWidth = 640,
  maxHeight = 240
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please select a valid image file (PNG, JPG, WebP, or SVG).'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const result = String(reader.result || '');
      if (file.type === 'image/svg+xml' && result.length < 180_000) {
        resolve(result);
        return;
      }

      const img = new Image();
      img.onerror = () => reject(new Error('Unable to decode image file.'));
      img.onload = () => {
        const scale = Math.min(1, maxWidth / img.width, maxHeight / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(result);
          return;
        }
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        try {
          // Preserve transparency for PNG/WebP logos
          const output = canvas.toDataURL('image/png');
          if (output.length > 320_000) {
            resolve(canvas.toDataURL('image/webp', 0.88));
          } else {
            resolve(output);
          }
        } catch {
          resolve(result);
        }
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
  });
}
