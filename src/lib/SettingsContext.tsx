import React, { createContext, useContext, useEffect, useState } from 'react';
import { doc, onSnapshot, getDoc, setDoc, collection, query, orderBy } from 'firebase/firestore';
import { db } from './firebase';
import { SiteSettings, TourLabel } from '../types';

interface SettingsContextType {
  settings: SiteSettings | null;
  labels: TourLabel[];
  loading: boolean;
}

const LEGACY_PLACEHOLDER_COLORS = new Set(['#FF7A00', '#00A651', '#10b981', '#10B981', '#C2410C', '#c2410c', '#D97706', '#d97706', '#F59E0B', '#f59e0b', '#0F766E', '#0f766e']);

const defaultSettings: SiteSettings = {
  siteName: 'Caspla Bali Group',
  siteDescription: 'Premium Nusa Penida Fastboat, Tours, Beach Club & Adventures',
  siteKeywords: 'caspla bali, nusa penida, fastboat, bali tours, beach club',
  supportEmail: 'baliadventours@gmail.com',
  supportPhone: '+62 812-3456-7890',
  whatsappNumber: '+62 812-3456-7890',
  logoURL: '/assets/aistudio/caspla-website-logo_cf2bd520.png',
  faviconURL: '',
  heroImage: '',
  heroImages: [],
  officeAddress: 'Jl. Raya Sanur, Denpasar Selatan, Bali',
  primaryColor: '#008C76',
  secondaryColor: '#181816',
  bodyFont: 'Google Sans',
  headingFont: 'Google Sans',
  currency: 'IDR'
};

const SettingsContext = createContext<SettingsContextType>({
  settings: null,
  labels: [],
  loading: true
});

export const useSettings = () => useContext(SettingsContext);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<SiteSettings | null>(null);
  const [labels, setLabels] = useState<TourLabel[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const docRef = doc(db, 'settings', 'general');
    
    // Listen for settings
    const unsubscribeSettings = onSnapshot(docRef, (snapshot) => {
      if (snapshot.exists()) {
        const raw = snapshot.data() as SiteSettings;
        const normalizedLogo =
          !raw.logoURL || raw.logoURL.includes('IMG_6607_382aab8b')
            ? defaultSettings.logoURL
            : raw.logoURL;
        const data: SiteSettings = { ...raw, logoURL: normalizedLogo };
        setSettings(data);
        applySettings(data);
      } else {
        setSettings(defaultSettings);
        applySettings(defaultSettings);
      }
    }, (error) => {
      console.warn("[SettingsContext] Failed to load settings, using fallback:", error);
      setSettings(defaultSettings);
      applySettings(defaultSettings);
    });

    // Listen for labels
    const unsubscribeLabels = onSnapshot(query(collection(db, 'tourLabels'), orderBy('name')), (snapshot) => {
      setLabels(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as TourLabel)));
      setLoading(false);
    }, (error) => {
      console.warn("[SettingsContext] Failed to load tour labels:", error);
      setLoading(false);
    });

    return () => {
      unsubscribeSettings();
      unsubscribeLabels();
    };
  }, []);

  const applySettings = (data: SiteSettings) => {
    // Sync default currency from General Settings
    if (data.currency) {
      localStorage.setItem('site_default_currency', data.currency);
      localStorage.setItem('preferred_currency', data.currency);
      window.dispatchEvent(new CustomEvent('site-currency-changed', { detail: data.currency }));
    }

    // Apply SEO metadata
    if (data.siteName) document.title = data.siteName;
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc && data.siteDescription) metaDesc.setAttribute('content', data.siteDescription);
    
    const metaKeywords = document.querySelector('meta[name="keywords"]');
    if (metaKeywords && data.siteKeywords) metaKeywords.setAttribute('content', data.siteKeywords);

    // Apply warm-stone & green primary palette
    const resolvedPrimary =
      data.primaryColor && !LEGACY_PLACEHOLDER_COLORS.has(data.primaryColor)
        ? data.primaryColor
        : '#008C76';
    document.documentElement.style.setProperty('--primary-color', resolvedPrimary);
    
    // Enforce unified single font family (Google Sans) across the entire system
    document.documentElement.style.setProperty('--font-heading', 'Google Sans');
    document.documentElement.style.setProperty('--font-body', 'Google Sans');

    // Apply favicon
    if (data.faviconURL) {
      let link = document.querySelector("link[rel~='icon']") as HTMLLinkElement;
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
      }
      link.href = data.faviconURL;
    }
  };

  return (
    <SettingsContext.Provider value={{ settings, labels, loading }}>
      {children}
    </SettingsContext.Provider>
  );
}
