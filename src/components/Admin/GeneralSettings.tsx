import React, { useState, useEffect } from 'react';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import { SiteSettings } from '../../types';
import { uploadImage } from '../../lib/imgbb';
import { 
  AlertCircle,
  Save, 
  Globe, 
  Palette, 
  Mail, 
  Phone, 
  MapPin,
  Type, 
  Search, 
  Image as ImageIcon,
  Loader2,
  Check,
  Video,
  Instagram,
  Facebook,
  Twitter,
  Music2,
  Bot,
  Layout,
  Zap,
  LayoutGrid,
  CreditCard,
  MessageSquare,
  Sparkles,
  ChevronRight,
  Upload,
  Trash2,
  ArrowUp,
  ArrowDown,
  Plus
} from 'lucide-react';
import { cn } from '../../lib/utils';
import OtaChannelsSettingsCard from './OtaChannelsSettingsCard';
import CompanySettingsCard from './CompanySettingsCard';
import { DEFAULT_OTA_CHANNELS } from '../../lib/otaChannels';

const THEME_OPTIONS = [
  { id: 'slideshow-atv', name: 'Bali ATV Slideshow', category: 'Specialty' },
  { id: 'airbnb-classic', name: 'Airbnb Classic', category: 'Airbnb' },
  { id: 'airbnb-fluid', name: 'Airbnb Modern', category: 'Airbnb' },
  { id: 'modern-dark', name: 'Modern Dark', category: 'Modern' },
  { id: 'modern-glass', name: 'Modern Glass', category: 'Modern' },
  { id: 'minimal-grid', name: 'Minimal Grid', category: 'Minimal' },
  { id: 'minimal-type', name: 'Minimal Typo', category: 'Minimal' },
  { id: 'premium-serif', name: 'Premium Serif', category: 'Premium' },
  { id: 'premium-full', name: 'Premium Full-bleed', category: 'Premium' },
  { id: 'saas-clean', name: 'SaaS Clean', category: 'SaaS' },
  { id: 'saas-dash', name: 'SaaS Dashboard', category: 'SaaS' },
];

const SECTIONS = [
  { id: 'topNav', name: 'Top Navigation' },
  { id: 'mainNav', name: 'Main Navigation' },
  { id: 'hero', name: 'Hero Section' },
  { id: 'featuredTours', name: 'Featured Tours' },
  { id: 'guestFavorites', name: 'Guest Favorites' },
  { id: 'reviews', name: 'Reviews' },
  { id: 'inspiration', name: 'Travel Inspiration' },
  { id: 'footer', name: 'Footer' },
  { id: 'aboutPage', name: 'About Us Page' },
  { id: 'contactPage', name: 'Contact Page' },
  { id: 'blogPage', name: 'Blog Page' },
];

export default function GeneralSettings() {
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingHero, setUploadingHero] = useState(false);
  const [uploadingHeroMultiple, setUploadingHeroMultiple] = useState(false);
  const [newImageUrl, setNewImageUrl] = useState('');

  const defaultSettings: SiteSettings = {
    siteName: 'Caspla Bali Group',
    siteDescription: 'Premium Bali Fastboat, Beach Club & Adventure Experiences',
    siteKeywords: 'bali, nusa penida, fastboat, beach club, caspla bali, tours',
    supportEmail: 'info@casplabaligroup.com',
    supportPhone: '+62 812-3456-7890',
    whatsappNumber: '+62 812-3456-7890',
    logoURL: '/images/brand/caspla-website-logo_cf2bd520.png',
    faviconURL: '',
    heroImage: '',
    officeAddress: 'Jl. Raya Ubud, Gianyar, Bali, Indonesia 80571',
    primaryColor: '#0F766E',
    secondaryColor: '#0F172A',
    bodyFont: 'Google Sans',
    headingFont: 'Google Sans',
    currency: 'IDR',
    language: 'en',
    companyLegalName: 'PT Caspla Bali Group',
    taxId: '',
    defaultPaymentMethod: 'bank_transfer',
    enabledPaymentMethods: ['bank_transfer', 'agent_invoice', 'cash_on_arrival'],
    otaChannels: DEFAULT_OTA_CHANNELS,
  };

  useEffect(() => {
    async function fetchSettings() {
      const docRef = doc(db, 'settings', 'general');
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        const merged = { ...defaultSettings, ...snap.data() } as SiteSettings;
        setSettings(merged);
        if (merged.currency) {
          localStorage.setItem('site_default_currency', merged.currency);
          localStorage.setItem('preferred_currency', merged.currency);
          window.dispatchEvent(new CustomEvent('site-currency-changed', { detail: merged.currency }));
        }
      } else {
        setSettings(defaultSettings);
      }
      setLoading(false);
    }
    fetchSettings();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setMessage(null);

    try {
      const cleanPayload: Record<string, any> = { updatedAt: new Date().toISOString() };
      for (const [key, value] of Object.entries(settings)) {
        if (value !== undefined) {
          cleanPayload[key] = value;
        }
      }
      await setDoc(doc(db, 'settings', 'general'), cleanPayload, { merge: true });
      if (settings.currency) {
        localStorage.setItem('site_default_currency', settings.currency);
        localStorage.setItem('preferred_currency', settings.currency);
        window.dispatchEvent(new CustomEvent('site-currency-changed', { detail: settings.currency }));
      }
      setMessage({ type: 'success', text: 'Settings saved successfully!' });
    } catch (err: any) {
      setMessage({ type: 'error', text: err?.message || 'Failed to save settings.' });
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="h-64 flex items-center justify-center"><Loader2 className="animate-spin h-8 w-8 text-primary" /></div>;

  return (
    <form onSubmit={handleSave} className="space-y-8 max-w-4xl pb-20">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">General Site Settings</h2>
          <p className="text-gray-500">Configure global branding and meta settings</p>
        </div>
        <button
          type="submit"
          disabled={saving}
          className="flex items-center gap-2 px-6 py-2.5 bg-primary text-white rounded-[10px] font-bold text-sm hover:brightness-90 transition-all disabled:opacity-50"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Save Changes
        </button>
      </div>

      {message && (
        <div className={cn(
          "p-4 rounded-[12px] flex items-center gap-3",
          message.type === 'success' ? "bg-emerald-50 text-emerald-800 border border-emerald-200" : "bg-red-50 text-red-700 border border-red-200"
        )}>
          {message.type === 'success' ? <Check className="h-5 w-5 shrink-0" /> : <AlertCircle className="h-5 w-5 shrink-0" />}
          <span className="font-semibold text-sm">{message.text}</span>
        </div>
      )}

      <CompanySettingsCard
        onChange={(draft) =>
          setSettings((s) => (s ? { ...s, ...draft } : null))
        }
        onSaved={(updated) =>
          setSettings((s) => (s ? { ...s, ...updated } : null))
        }
      />

      <OtaChannelsSettingsCard
        onSynced={(channels) =>
          setSettings((s) => (s ? { ...s, otaChannels: channels } : null))
        }
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        {/* Basic Info */}
        <div className="space-y-6 bg-white p-6 rounded-[24px] border border-gray-100">
          <h3 className="text-lg font-bold text-gray-900 border-b border-gray-50 pb-4 flex items-center gap-2">
            <Globe className="h-5 w-5 text-primary" />
            Branding
          </h3>
          <div className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Site Name</label>
              <input 
                type="text" 
                value={settings?.siteName}
                onChange={(e) => setSettings(s => s ? {...s, siteName: e.target.value} : null)}
                className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary"
              />
            </div>
            <div className="space-y-2">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Logo</label>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-center">
                <div className="md:col-span-1 h-16 bg-gray-50 border border-gray-100 rounded-xl flex items-center justify-center p-2 relative overflow-hidden">
                  {settings?.logoURL ? (
                    <img src={settings.logoURL} alt="Logo Preview" className="max-h-full max-w-full object-contain" />
                  ) : (
                    <span className="text-[10px] text-gray-400 font-bold uppercase tracking-wider">No Logo</span>
                  )}
                </div>
                <div className="md:col-span-3 space-y-2">
                  <div className="relative">
                    <ImageIcon className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                    <input 
                      type="text" 
                      value={settings?.logoURL || ''}
                      onChange={(e) => setSettings(s => s ? {...s, logoURL: e.target.value} : null)}
                      className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-28 py-3 text-sm focus:ring-2 focus:ring-primary"
                      placeholder="https://example.com/logo.png"
                    />
                    <label className="absolute right-2 top-1/2 -translate-y-1/2 px-3 py-1.5 bg-white border border-gray-100 hover:bg-gray-50 text-gray-600 rounded-lg text-xs font-bold cursor-pointer transition-colors flex items-center gap-1">
                      {uploadingLogo ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Upload className="h-3 w-3" />
                      )}
                      <span>Upload</span>
                      <input 
                        type="file" 
                        accept="image/*" 
                        className="hidden" 
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          setUploadingLogo(true);
                          try {
                            const url = await uploadImage(file);
                            setSettings(s => s ? {...s, logoURL: url} : null);
                          } catch (err) {
                            console.error(err);
                            alert("Failed to upload logo image");
                          } finally {
                            setUploadingLogo(false);
                          }
                        }}
                      />
                    </label>
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-4 border border-gray-100 rounded-[20px] p-6 bg-gray-50/50">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
                <div>
                  <h3 className="text-sm font-bold text-gray-800 uppercase tracking-wider pl-1">Hero Slideshow Images</h3>
                  <p className="text-[11px] text-gray-400 font-medium pl-1 mt-0.5">
                    Upload or paste URLs for multiple images to display in your home page slideshow.
                  </p>
                </div>
                <label className="px-4 py-2 bg-primary hover:bg-primary/90 text-white rounded-xl text-xs font-bold cursor-pointer transition-all flex items-center gap-1.5 shadow-sm shadow-primary/15 self-end sm:self-auto">
                  {uploadingHeroMultiple ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>Upload Image(s)</span>
                  <input 
                    type="file" 
                    accept="image/*" 
                    multiple
                    className="hidden" 
                    onChange={async (e) => {
                      const files = e.target.files;
                      if (!files || files.length === 0) return;
                      setUploadingHeroMultiple(true);
                      try {
                        const urls: string[] = [];
                        for (let i = 0; i < files.length; i++) {
                          const url = await uploadImage(files[i]);
                          urls.push(url);
                        }
                        setSettings(s => {
                          if (!s) return null;
                          const currentImages = s.heroImages || (s.heroImage ? [s.heroImage] : []);
                          const updatedImages = [...currentImages, ...urls];
                          return {
                            ...s,
                            heroImages: updatedImages,
                            heroImage: updatedImages[0] || ''
                          };
                        });
                      } catch (err) {
                        console.error(err);
                        alert("Failed to upload slideshow images");
                      } finally {
                        setUploadingHeroMultiple(false);
                      }
                    }}
                  />
                </label>
              </div>

              {/* Add URL Row */}
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <ImageIcon className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <input 
                    type="text" 
                    value={newImageUrl}
                    onChange={(e) => setNewImageUrl(e.target.value)}
                    className="w-full bg-white border border-gray-150 rounded-[12px] pl-12 pr-4 py-2.5 text-sm focus:ring-2 focus:ring-primary focus:border-transparent"
                    placeholder="Paste external image URL (e.g. https://example.com/banner.jpg)"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!newImageUrl.trim()) return;
                    setSettings(s => {
                      if (!s) return null;
                      const currentImages = s.heroImages || (s.heroImage ? [s.heroImage] : []);
                      const updatedImages = [...currentImages, newImageUrl.trim()];
                      return {
                        ...s,
                        heroImages: updatedImages,
                        heroImage: updatedImages[0] || ''
                      };
                    });
                    setNewImageUrl('');
                  }}
                  className="px-4 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold transition-colors flex items-center gap-1 flex-shrink-0 cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add URL</span>
                </button>
              </div>

              {/* Grid of images */}
              {settings?.heroImages && settings.heroImages.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 mt-4">
                  {settings.heroImages.map((img, idx) => (
                    <div key={idx} className="flex flex-col sm:flex-row items-start sm:items-center gap-4 bg-white p-3 border border-gray-100 rounded-xl hover:shadow-sm transition-shadow w-full">
                      {/* Thumbnail */}
                      <div className="h-16 w-24 rounded-lg bg-gray-50 border border-gray-100 overflow-hidden flex-shrink-0 flex items-center justify-center self-center sm:self-auto">
                        <img src={img} alt={`Slide ${idx + 1}`} className="h-full w-full object-cover" />
                      </div>
                      
                      {/* URL text input */}
                      <div className="flex-1 min-w-0 w-full">
                        <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block mb-1">Slide {idx + 1} Image URL</span>
                        <input
                          type="text"
                          value={img}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSettings(s => {
                              if (!s) return null;
                              const updated = [...(s.heroImages || [])];
                              updated[idx] = val;
                              return {
                                ...s,
                                heroImages: updated,
                                heroImage: updated[0] || ''
                              };
                            });
                          }}
                          className="w-full bg-gray-50 border-none rounded-lg px-3 py-1.5 text-xs focus:ring-1 focus:ring-primary truncate"
                        />
                      </div>

                      {/* Controls */}
                      <div className="flex items-center gap-1.5 flex-shrink-0 self-end sm:self-auto mt-2 sm:mt-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => {
                            if (idx === 0) return;
                            setSettings(s => {
                              if (!s) return null;
                              const updated = [...(s.heroImages || [])];
                              const temp = updated[idx];
                              updated[idx] = updated[idx - 1];
                              updated[idx - 1] = temp;
                              return {
                                ...s,
                                heroImages: updated,
                                heroImage: updated[0] || ''
                              };
                            });
                          }}
                          className="p-1.5 bg-gray-50 hover:bg-gray-100 disabled:opacity-30 text-gray-600 rounded-lg transition-colors"
                          title="Move Up"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === (settings.heroImages?.length || 0) - 1}
                          onClick={() => {
                            if (idx === (settings.heroImages?.length || 0) - 1) return;
                            setSettings(s => {
                              if (!s) return null;
                              const updated = [...(s.heroImages || [])];
                              const temp = updated[idx];
                              updated[idx] = updated[idx + 1];
                              updated[idx + 1] = temp;
                              return {
                                ...s,
                                heroImages: updated,
                                heroImage: updated[0] || ''
                              };
                            });
                          }}
                          className="p-1.5 bg-gray-50 hover:bg-gray-100 disabled:opacity-30 text-gray-600 rounded-lg transition-colors"
                          title="Move Down"
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSettings(s => {
                              if (!s) return null;
                              const updated = (s.heroImages || []).filter((_, i) => i !== idx);
                              return {
                                ...s,
                                heroImages: updated,
                                heroImage: updated[0] || ''
                              };
                            });
                          }}
                          className="p-1.5 bg-red-50 hover:bg-red-100 text-red-600 rounded-lg transition-colors ml-2"
                          title="Remove Image"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                settings?.heroImage ? (
                  <div className="flex items-center gap-4 bg-white p-3 border border-gray-100 rounded-xl">
                    <div className="h-16 w-24 rounded-lg bg-gray-50 border border-gray-100 overflow-hidden flex-shrink-0 flex items-center justify-center">
                      <img src={settings.heroImage} alt="Single Hero" className="h-full w-full object-cover" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block mb-1">Primary Hero Image (Migrate to slideshow)</span>
                      <p className="text-xs text-gray-600 truncate">{settings.heroImage}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSettings(s => {
                          if (!s) return null;
                          return {
                            ...s,
                            heroImages: [s.heroImage || ''],
                          };
                        });
                      }}
                      className="px-3 py-1.5 bg-primary hover:bg-primary/95 text-white rounded-lg text-xs font-bold transition-colors"
                    >
                      Convert to Slideshow
                    </button>
                  </div>
                ) : (
                  <div className="border-2 border-dashed border-gray-200 rounded-[15px] py-8 text-center text-gray-400">
                    <ImageIcon className="h-8 w-8 mx-auto mb-2 text-gray-300" />
                    <p className="text-xs font-bold uppercase tracking-wider">No Custom Slideshow Images</p>
                    <p className="text-[10px] text-gray-400 mt-1 px-4">Upload or paste image URLs to replace the default home page slideshow slides.</p>
                  </div>
                )
              )}
            </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Favicon URL</label>
                <div className="relative">
                  <ImageIcon className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <input 
                    type="text" 
                    value={settings?.faviconURL}
                    onChange={(e) => setSettings(s => s ? {...s, faviconURL: e.target.value} : null)}
                    className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                    placeholder="https://example.com/favicon.ico"
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Office Address</label>
                <div className="relative">
                  <MapPin className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <input 
                    type="text" 
                    value={settings?.officeAddress}
                    onChange={(e) => setSettings(s => s ? {...s, officeAddress: e.target.value} : null)}
                    className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                    placeholder="Jl. Raya Ubud, Bali..."
                  />
                </div>
              </div>
          </div>
        </div>

        {/* Contact Info */}
        <div className="space-y-6 bg-white p-6 rounded-[24px] border border-gray-100">
          <h3 className="text-lg font-bold text-gray-900 border-b border-gray-50 pb-4 flex items-center gap-2">
            <Mail className="h-5 w-5 text-primary" />
            Support & Integration
          </h3>
          <div className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Support Email</label>
              <div className="relative">
                <Mail className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="email" 
                  value={settings?.supportEmail}
                  onChange={(e) => setSettings(s => s ? {...s, supportEmail: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Support Phone</label>
              <div className="relative">
                <Phone className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.supportPhone}
                  onChange={(e) => setSettings(s => s ? {...s, supportPhone: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">WhatsApp Number</label>
              <div className="relative">
                <Phone className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.whatsappNumber}
                  onChange={(e) => setSettings(s => s ? {...s, whatsappNumber: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="+62..."
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-gray-50">
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Company Legal Name</label>
                <input 
                  type="text" 
                  value={settings?.companyLegalName || ''}
                  onChange={(e) => setSettings(s => s ? {...s, companyLegalName: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="PT Caspla Bali Group"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Tax / Registration ID (NPWP)</label>
                <input 
                  type="text" 
                  value={settings?.taxId || ''}
                  onChange={(e) => setSettings(s => s ? {...s, taxId: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="01.234.567.8-901.000"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-gray-50">
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Default Currency</label>
                <select
                  value={settings?.currency || 'USD'}
                  onChange={(e) => {
                    const nextCurr = e.target.value;
                    setSettings(s => s ? {...s, currency: nextCurr} : null);
                    localStorage.setItem('site_default_currency', nextCurr);
                    localStorage.setItem('preferred_currency', nextCurr);
                    window.dispatchEvent(new CustomEvent('site-currency-changed', { detail: nextCurr }));
                  }}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm font-bold text-gray-900 focus:ring-2 focus:ring-primary"
                >
                  <option value="USD">USD ($) — US Dollar</option>
                  <option value="IDR">IDR (Rp) — Indonesian Rupiah</option>
                  <option value="EUR">EUR (€) — Euro</option>
                  <option value="AUD">AUD (A$) — Australian Dollar</option>
                  <option value="GBP">GBP (£) — British Pound</option>
                  <option value="SGD">SGD (S$) — Singapore Dollar</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Default Language</label>
                <select
                  value={settings?.language || 'en'}
                  onChange={(e) => setSettings(s => s ? {...s, language: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm font-bold text-gray-900 focus:ring-2 focus:ring-primary"
                >
                  <option value="en">English (EN)</option>
                  <option value="id">Bahasa Indonesia (ID)</option>
                  <option value="zh">Chinese (ZH)</option>
                  <option value="ja">Japanese (JA)</option>
                  <option value="fr">French (FR)</option>
                  <option value="de">German (DE)</option>
                </select>
              </div>
            </div>
            <div className="space-y-2 pt-2 border-t border-gray-50">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1 flex items-center gap-1.5">
                <CreditCard className="h-3.5 w-3.5 text-primary" />
                Default Checkout Payment Method
              </label>
              <select
                value={settings?.defaultPaymentMethod || 'bank_transfer'}
                onChange={(e) => setSettings(s => s ? {...s, defaultPaymentMethod: e.target.value} : null)}
                className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm font-bold text-gray-900 focus:ring-2 focus:ring-primary"
              >
                <option value="bank_transfer">Direct Bank Transfer (BCA / Mandiri / Wise)</option>
                <option value="agent_invoice">Agent Invoice / Partner Credit</option>
                <option value="qris">QRIS / Indonesian E-Wallet</option>
                <option value="cash_on_arrival">Pay on Arrival / POS Counter</option>
              </select>
            </div>
          </div>
        </div>

        {/* Visuals */}
        <div className="space-y-6 bg-white p-6 rounded-[24px] border border-gray-100">
          <h3 className="text-lg font-bold text-gray-900 border-b border-gray-50 pb-4 flex items-center gap-2">
            <Palette className="h-5 w-5 text-primary" />
            Visual Identity
          </h3>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Primary Color</label>
              <div className="flex items-center gap-2">
                <input 
                  type="color" 
                  value={settings?.primaryColor}
                  onChange={(e) => setSettings(s => s ? {...s, primaryColor: e.target.value} : null)}
                  className="h-10 w-10 p-0 border-none bg-transparent cursor-pointer"
                />
                <input 
                  type="text" 
                  value={settings?.primaryColor}
                  onChange={(e) => setSettings(s => s ? {...s, primaryColor: e.target.value} : null)}
                  className="flex-1 bg-gray-50 border-none rounded-[12px] px-4 py-2.5 text-xs font-mono uppercase focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Secondary Color</label>
              <div className="flex items-center gap-2">
                <input 
                  type="color" 
                  value={settings?.secondaryColor}
                  onChange={(e) => setSettings(s => s ? {...s, secondaryColor: e.target.value} : null)}
                  className="h-10 w-10 p-0 border-none bg-transparent cursor-pointer"
                />
                <input 
                  type="text" 
                  value={settings?.secondaryColor}
                  onChange={(e) => setSettings(s => s ? {...s, secondaryColor: e.target.value} : null)}
                  className="flex-1 bg-gray-50 border-none rounded-[12px] px-4 py-2.5 text-xs font-mono uppercase focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>
          </div>
          <div className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Heading Font (Google Font)</label>
              <div className="relative">
                <Type className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.headingFont}
                  onChange={(e) => setSettings(s => s ? {...s, headingFont: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="Google Sans"
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Body Font (Google Font)</label>
              <div className="relative">
                <Type className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.bodyFont}
                  onChange={(e) => setSettings(s => s ? {...s, bodyFont: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="Google Sans"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Hero Section */}
        <div className="space-y-6 bg-white p-6 rounded-[24px] border border-gray-100">
          <h3 className="text-lg font-bold text-gray-900 border-b border-gray-50 pb-4 flex items-center gap-2">
            <Video className="h-5 w-5 text-primary" />
            Hero Content
          </h3>
          <div className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Hero YouTube URL</label>
              <div className="relative">
                <Video className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.heroYoutubeUrl || ''}
                  onChange={(e) => setSettings(s => s ? {...s, heroYoutubeUrl: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="https://www.youtube.com/watch?v=..."
                />
              </div>
              <p className="text-[10px] text-gray-400 font-medium pl-1 italic">
                If provided, this video will replace the static hero image on the home page.
              </p>
            </div>
          </div>
        </div>

        {/* SEO & Social */}
        <div className="space-y-6 bg-white p-6 rounded-[24px] border border-gray-100 col-span-1 md:col-span-2">
          <h3 className="text-lg font-bold text-gray-900 border-b border-gray-50 pb-4 flex items-center gap-2">
            <Search className="h-5 w-5 text-primary" />
            SEO & Generative Engine Optimization (GEO)
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="space-y-4">
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Default Meta Title</label>
                <input 
                  type="text" 
                  value={settings?.metaTitle || ''}
                  onChange={(e) => setSettings(s => s ? {...s, metaTitle: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="e.g. Best Adventure Tours in Bali"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Home Title Format</label>
                <input 
                  type="text" 
                  value={settings?.homeTitleFormat || '{{siteName}} - Adventure Tours in Bali'}
                  onChange={(e) => setSettings(s => s ? {...s, homeTitleFormat: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary font-mono"
                  placeholder="{{siteName}} - Your Slogan"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Page Title Format</label>
                <input 
                  type="text" 
                  value={settings?.pageTitleFormat || '{{title}} | {{siteName}}'}
                  onChange={(e) => setSettings(s => s ? {...s, pageTitleFormat: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary font-mono"
                  placeholder="{{title}} | {{siteName}}"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Tour Title Format</label>
                <input 
                  type="text" 
                  value={settings?.tourTitleFormat || '{{title}} | {{siteName}}'}
                  onChange={(e) => setSettings(s => s ? {...s, tourTitleFormat: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary font-mono"
                  placeholder="{{title}} | {{siteName}}"
                />
                <p className="text-[10px] text-gray-400 font-medium pl-1 italic">Use {"{{title}}"} and {"{{siteName}}"} placeholders.</p>
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Blog Title Format</label>
                <input 
                  type="text" 
                  value={settings?.blogTitleFormat || '{{title}} - {{siteName}}'}
                  onChange={(e) => setSettings(s => s ? {...s, blogTitleFormat: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary font-mono"
                  placeholder="{{title}} - {{siteName}}"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Global Meta Description</label>
                <textarea 
                  rows={4}
                  value={settings?.siteDescription}
                  onChange={(e) => setSettings(s => s ? {...s, siteDescription: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="Describe your travel agency for search engines and AI crawlers..."
                />
                <p className="text-[10px] text-gray-400 font-medium pl-1">Optimal length: 110-160 characters for standard SEO.</p>
              </div>
            </div>

            <div className="space-y-4">
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Keywords</label>
                <input 
                  type="text" 
                  value={settings?.siteKeywords}
                  onChange={(e) => setSettings(s => s ? {...s, siteKeywords: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] px-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="adventure, bali, tour, trekking..."
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Default Social Sharing (OG) Image URL</label>
                <div className="relative">
                  <ImageIcon className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                  <input 
                    type="text" 
                    value={settings?.ogImage || ''}
                    onChange={(e) => setSettings(s => s ? {...s, ogImage: e.target.value} : null)}
                    className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                    placeholder="https://example.com/social-preview.jpg"
                  />
                </div>
                <p className="text-[10px] text-gray-400 font-medium pl-1 italic">This image appears when your site is shared on WhatsApp, Facebook, or Twitter.</p>
              </div>
              
              <div className="pt-4 px-4 py-3 bg-orange-50/50 rounded-[16px] border border-orange-100/50">
                <div className="flex items-center justify-between">
                   <div className="flex items-center gap-3">
                      <Bot className="h-5 w-5 text-primary" />
                      <div>
                        <span className="block text-sm font-bold text-gray-900">AI Crawler Visibility</span>
                        <span className="block text-[10px] text-gray-500">Allow GPTBot, ChatGPT, and other AI models to index your site for GEO.</span>
                      </div>
                   </div>
                   <button 
                    type="button"
                    onClick={() => setSettings(s => s ? {...s, allowAICrawlers: !s.allowAICrawlers} : null)}
                    className={cn(
                      "relative inline-flex h-6 w-11 items-center rounded-full transition-colors",
                      settings?.allowAICrawlers ? "bg-primary" : "bg-gray-200"
                    )}
                   >
                     <span className={cn(
                       "inline-block h-4 w-4 transform rounded-full bg-white transition-transform",
                       settings?.allowAICrawlers ? "translate-x-6" : "translate-x-1"
                     )} />
                   </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Social Media Links */}
        <div className="space-y-6 bg-white p-6 rounded-[24px] border border-gray-100">
          <h3 className="text-lg font-bold text-gray-900 border-b border-gray-50 pb-4 flex items-center gap-2">
            <Globe className="h-5 w-5 text-primary" />
            Social Media Links
          </h3>
          <div className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Instagram URL</label>
              <div className="relative">
                <Instagram className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.instagramUrl || ''}
                  onChange={(e) => setSettings(s => s ? {...s, instagramUrl: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="https://instagram.com/..."
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Facebook URL</label>
              <div className="relative">
                <Facebook className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.facebookUrl || ''}
                  onChange={(e) => setSettings(s => s ? {...s, facebookUrl: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="https://facebook.com/..."
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">Twitter URL</label>
              <div className="relative">
                <Twitter className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.twitterUrl || ''}
                  onChange={(e) => setSettings(s => s ? {...s, twitterUrl: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="https://twitter.com/..."
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-gray-400 uppercase tracking-widest pl-1">TikTok URL</label>
              <div className="relative">
                <Music2 className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input 
                  type="text" 
                  value={settings?.tiktokUrl || ''}
                  onChange={(e) => setSettings(s => s ? {...s, tiktokUrl: e.target.value} : null)}
                  className="w-full bg-gray-50 border-none rounded-[12px] pl-12 pr-4 py-3 text-sm focus:ring-2 focus:ring-primary"
                  placeholder="https://tiktok.com/@..."
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Theme Customization Section */}
      <div id="theme-customization" className="space-y-6 bg-white rounded-xl p-6 lg:p-8 border border-slate-200 relative overflow-hidden">
        <div className="relative space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
            <div className="flex items-center gap-3.5">
              <div className="p-2.5 bg-brand-soft border border-brand-border rounded-lg">
                <Sparkles className="h-5 w-5 text-primary" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900 tracking-tight">Theme & Design System</h3>
                <p className="text-xs text-slate-500">Choose between default Swiss Minimalism or combine custom layout styles.</p>
              </div>
            </div>

            <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200 self-start sm:self-auto">
              <span className={cn(
                "text-xs font-semibold px-3.5 py-1.5 rounded-md transition-colors cursor-pointer",
                settings?.themeMode !== 'custom' ? "bg-primary text-white shadow-2xs" : "text-slate-600 hover:text-slate-900"
              )} onClick={() => setSettings(s => s ? {...s, themeMode: 'default'} : null)}>
                Default
              </span>
              <span className={cn(
                "text-xs font-semibold px-3.5 py-1.5 rounded-md transition-colors cursor-pointer",
                settings?.themeMode === 'custom' ? "bg-primary text-white shadow-2xs" : "text-slate-600 hover:text-slate-900"
              )} onClick={() => setSettings(s => s ? {...s, themeMode: 'custom'} : null)}>
                Custom
              </span>
            </div>
          </div>

          {settings?.themeMode === 'custom' && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {SECTIONS.map(section => (
                <div key={section.id} className="space-y-2 bg-slate-50 p-4 rounded-xl border border-slate-200 hover:border-brand-border transition-colors">
                  <label className="text-xs font-semibold text-primary block">
                    {section.name}
                  </label>
                  <select
                    value={settings?.sectionStyles?.[section.id as keyof typeof settings.sectionStyles] || ''}
                    onChange={(e) => {
                      const newStyles = { ...(settings?.sectionStyles || {}) };
                      (newStyles as any)[section.id] = e.target.value;
                      setSettings(s => s ? {...s, sectionStyles: newStyles} : null);
                    }}
                    className="w-full bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs font-semibold text-slate-800 focus:border-primary focus:outline-none"
                  >
                    <option value="">Current Default Style</option>
                    {THEME_OPTIONS.map(opt => (
                      <option key={opt.id} value={opt.id}>
                        [{opt.category}] {opt.name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          )}

          {settings?.themeMode === 'default' && (
            <div className="p-8 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-center">
              <p className="text-sm font-medium text-slate-600">The site is currently using the Caspla Bali Swiss Minimalist design system.</p>
              <button
                type="button"
                onClick={() => setSettings(s => s ? {...s, themeMode: 'custom'} : null)}
                className="mt-3 text-primary font-semibold text-xs hover:text-primary-hover transition-colors cursor-pointer"
              >
                Switch to Custom Builder →
              </button>
            </div>
          )}
        </div>
      </div>
    </form>
  );
}
