import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Building2,
  Check,
  FileText,
  Globe,
  Image as ImageIcon,
  Landmark,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  CompanyProfileSettings,
  compressLogoToDataUrl,
  DEFAULT_COMPANY_PROFILE,
  saveCompanySettings,
  useCompanySettings,
} from '../../lib/companySettings';
import { uploadImage } from '../../lib/imgbb';
import { cn } from '../../lib/utils';

interface CompanySettingsCardProps {
  onSaved?: (updated: CompanyProfileSettings) => void;
  onChange?: (draft: CompanyProfileSettings) => void;
}

export default function CompanySettingsCard({ onSaved, onChange }: CompanySettingsCardProps) {
  const { company, loading } = useCompanySettings();
  const [form, setForm] = useState<CompanyProfileSettings>(DEFAULT_COMPANY_PROFILE);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!dirty && !loading) {
      setForm(company);
    }
  }, [company, loading, dirty]);

  const updateField = <K extends keyof CompanyProfileSettings>(
    key: K,
    value: CompanyProfileSettings[K]
  ) => {
    setDirty(true);
    setFeedback(null);
    const next = { ...form, [key]: value };
    setForm(next);
    onChange?.(next);
  };

  const activeLogoPreview = (form.invoiceLogoURL || form.logoURL || '').trim();

  const handleLogoUpload = async (file: File) => {
    setUploadingLogo(true);
    setFeedback(null);
    try {
      let nextLogoUrl = '';
      try {
        nextLogoUrl = await uploadImage(file);
      } catch {
        nextLogoUrl = await compressLogoToDataUrl(file);
      }
      setDirty(true);
      const next = {
        ...form,
        logoURL: nextLogoUrl,
        invoiceLogoURL: nextLogoUrl,
      };
      setForm(next);
      onChange?.(next);
      setFeedback({
        type: 'success',
        text: 'Logo uploaded. Click Save Company Info to persist across invoices & portal.',
      });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Unable to process logo image.',
      });
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const payload: CompanyProfileSettings = {
        ...form,
        companyLegalName: form.companyLegalName.trim() || DEFAULT_COMPANY_PROFILE.companyLegalName,
        siteName: form.siteName.trim() || form.companyLegalName.trim() || DEFAULT_COMPANY_PROFILE.siteName,
        invoicePaymentTermsDays: Math.max(0, Math.round(Number(form.invoicePaymentTermsDays) || 0)),
      };
      const persisted = await saveCompanySettings(payload);
      setForm(persisted);
      setDirty(false);
      onSaved?.(persisted);
      setFeedback({
        type: 'success',
        text: 'Company information & invoice branding saved to the database.',
      });
    } catch (err: any) {
      console.error('[CompanySettingsCard] Save failed:', err);
      setFeedback({
        type: 'error',
        text: err?.message || 'Failed to save company information to the database.',
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 flex items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-[#0F766E]" />
      </div>
    );
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden tabular-nums">
      {/* Header */}
      <div className="px-6 py-4 border-b border-slate-200 bg-slate-50/60 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-lg bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] flex items-center justify-center shrink-0">
            <Building2 className="h-4.5 w-4.5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-bold text-slate-950">Company Information &amp; Invoice Profile</h3>
            <p className="text-xs text-slate-500">
              Logo, legal entity, NPWP, contact details, and bank transfer info printed on all invoices
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={handleSave}
          className="h-9 px-4 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          <span>{saving ? 'Saving...' : 'Save Company Info'}</span>
        </button>
      </div>

      <div className="p-6 space-y-6">
        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={cn(
              'rounded-lg px-4 py-2.5 border text-xs font-semibold flex items-center gap-2',
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-700'
            )}
          >
            {feedback.type === 'success' ? (
              <Check className="h-4 w-4 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Section 1: Company Logo & Brand Identity */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pb-6 border-b border-slate-100">
          <div className="lg:col-span-4 space-y-2.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
              Company / Invoice Logo
            </label>
            <div className="h-28 rounded-xl border border-dashed border-slate-300 bg-slate-50/70 flex items-center justify-center p-4 overflow-hidden">
              {activeLogoPreview ? (
                <img
                  src={activeLogoPreview}
                  alt="Company Logo Preview"
                  className="max-h-20 max-w-full object-contain"
                />
              ) : (
                <div className="text-center text-slate-400">
                  <ImageIcon className="h-6 w-6 mx-auto mb-1 opacity-70" />
                  <span className="text-xs font-medium block">No logo set</span>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <label className="flex-1 h-9 px-3 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors">
                {uploadingLogo ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                )}
                <span>{uploadingLogo ? 'Processing...' : 'Upload Logo'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleLogoUpload(file);
                    e.target.value = '';
                  }}
                />
              </label>
              {activeLogoPreview && (
                <button
                  type="button"
                  onClick={() => {
                    setDirty(true);
                    const next = { ...form, logoURL: '', invoiceLogoURL: '' };
                    setForm(next);
                    onChange?.(next);
                  }}
                  title="Remove logo"
                  aria-label="Remove company logo"
                  className="h-9 w-9 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 text-slate-500 hover:text-rose-600 inline-flex items-center justify-center cursor-pointer transition-colors"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <input
              type="text"
              value={form.invoiceLogoURL || form.logoURL}
              onChange={(e) => {
                const value = e.target.value;
                setDirty(true);
                const next = {
                  ...form,
                  logoURL: value,
                  invoiceLogoURL: value,
                };
                setForm(next);
                onChange?.(next);
              }}
              placeholder="Or paste logo image URL..."
              className="w-full h-9 rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-800 placeholder:text-slate-400 outline-none focus:border-[#0F766E]"
            />
          </div>

          <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Legal Company Name
              </label>
              <input
                type="text"
                value={form.companyLegalName}
                onChange={(e) => updateField('companyLegalName', e.target.value)}
                placeholder="PT Caspla Bali Group"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-950 outline-none focus:border-[#0F766E]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Brand / Display Name
              </label>
              <input
                type="text"
                value={form.siteName}
                onChange={(e) => updateField('siteName', e.target.value)}
                placeholder="Caspla Bali Group"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-950 outline-none focus:border-[#0F766E]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Business Tagline / Subtitle
              </label>
              <input
                type="text"
                value={form.companyTagline}
                onChange={(e) => updateField('companyTagline', e.target.value)}
                placeholder="Fastboat, Beach Club & Nusa Penida Tours"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Tax ID / NPWP
              </label>
              <input
                type="text"
                value={form.taxId}
                onChange={(e) => updateField('taxId', e.target.value)}
                placeholder="01.234.567.8-901.000"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-mono text-slate-950 outline-none focus:border-[#0F766E]"
              />
            </div>

            <div className="sm:col-span-2 space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Office Street Address
              </label>
              <div className="relative">
                <MapPin className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={form.officeAddress}
                  onChange={(e) => updateField('officeAddress', e.target.value)}
                  placeholder="Jl. Pantai Matahari Terbit, Sanur, Denpasar"
                  className="w-full h-10 rounded-lg border border-slate-200 bg-white pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                City &amp; Province
              </label>
              <input
                type="text"
                value={form.companyCity}
                onChange={(e) => updateField('companyCity', e.target.value)}
                placeholder="Denpasar, Bali"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                Country
              </label>
              <input
                type="text"
                value={form.companyCountry}
                onChange={(e) => updateField('companyCountry', e.target.value)}
                placeholder="Indonesia"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
          </div>
        </div>

        {/* Section 2: Contact & Channels */}
        <div className="space-y-3 pb-6 border-b border-slate-100">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <Phone className="h-3.5 w-3.5 text-[#0F766E]" />
            <span>Contact &amp; Billing Channels</span>
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">Office Phone</label>
              <input
                type="text"
                value={form.supportPhone}
                onChange={(e) => updateField('supportPhone', e.target.value)}
                placeholder="+62 812-3456-7890"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">WhatsApp Hotline</label>
              <input
                type="text"
                value={form.whatsappNumber}
                onChange={(e) => updateField('whatsappNumber', e.target.value)}
                placeholder="+62 812-3456-7890"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">Billing / Finance Email</label>
              <div className="relative">
                <Mail className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="email"
                  value={form.billingEmail}
                  onChange={(e) => updateField('billingEmail', e.target.value)}
                  placeholder="finance@casplabaligroup.com"
                  className="w-full h-10 rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">Website</label>
              <div className="relative">
                <Globe className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={form.companyWebsite}
                  onChange={(e) => updateField('companyWebsite', e.target.value)}
                  placeholder="https://casplabaligroup.com"
                  className="w-full h-10 rounded-lg border border-slate-200 bg-white pl-8 pr-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Section 3: Bank Transfer Details for Invoices */}
        <div className="space-y-3 pb-6 border-b border-slate-100">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <Landmark className="h-3.5 w-3.5 text-[#0F766E]" />
            <span>Invoice Bank Transfer Details</span>
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="space-y-1 lg:col-span-2">
              <label className="text-[11px] font-semibold text-slate-600 block">Bank Name</label>
              <input
                type="text"
                value={form.bankName}
                onChange={(e) => updateField('bankName', e.target.value)}
                placeholder="Bank Central Asia (BCA)"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">Account Number</label>
              <input
                type="text"
                value={form.bankAccountNumber}
                onChange={(e) => updateField('bankAccountNumber', e.target.value)}
                placeholder="7720-8899-10"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-mono font-semibold text-slate-950 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1 lg:col-span-2">
              <label className="text-[11px] font-semibold text-slate-600 block">Account Holder Name</label>
              <input
                type="text"
                value={form.bankAccountHolder}
                onChange={(e) => updateField('bankAccountHolder', e.target.value)}
                placeholder="PT Caspla Bali Group"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1 lg:col-span-3">
              <label className="text-[11px] font-semibold text-slate-600 block">Branch (Optional)</label>
              <input
                type="text"
                value={form.bankBranch}
                onChange={(e) => updateField('bankBranch', e.target.value)}
                placeholder="KCU Denpasar, Bali"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1 lg:col-span-2">
              <label className="text-[11px] font-semibold text-slate-600 block">SWIFT / BIC Code (Optional)</label>
              <input
                type="text"
                value={form.swiftCode}
                onChange={(e) => updateField('swiftCode', e.target.value.toUpperCase())}
                placeholder="CENAIDJA"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-mono uppercase text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
          </div>
        </div>

        {/* Section 4: Invoice Formatting & Signatory */}
        <div className="space-y-3">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
            <FileText className="h-3.5 w-3.5 text-[#0F766E]" />
            <span>Invoice Preferences &amp; Footer</span>
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">Invoice Prefix</label>
              <input
                type="text"
                value={form.invoicePrefix}
                onChange={(e) => updateField('invoicePrefix', e.target.value.toUpperCase())}
                placeholder="INV-CBG"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-mono font-semibold text-slate-950 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">Default Payment Terms (Days)</label>
              <input
                type="number"
                min={0}
                max={180}
                value={form.invoicePaymentTermsDays}
                onChange={(e) => updateField('invoicePaymentTermsDays', Number(e.target.value) || 0)}
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-950 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">Signatory Name</label>
              <input
                type="text"
                value={form.invoiceSignatureName}
                onChange={(e) => updateField('invoiceSignatureName', e.target.value)}
                placeholder="Finance & Accounting Department"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">Signatory Title</label>
              <input
                type="text"
                value={form.invoiceSignatureTitle}
                onChange={(e) => updateField('invoiceSignatureTitle', e.target.value)}
                placeholder="PT Caspla Bali Group"
                className="w-full h-10 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
            <div className="sm:col-span-2 lg:col-span-4 space-y-1">
              <label className="text-[11px] font-semibold text-slate-600 block">
                Invoice Payment Instructions / Footer Note
              </label>
              <textarea
                rows={2}
                value={form.invoiceFooterNote}
                onChange={(e) => updateField('invoiceFooterNote', e.target.value)}
                placeholder="Thank you for your business. Please include the Invoice Number in your bank transfer reference."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-[#0F766E]"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
