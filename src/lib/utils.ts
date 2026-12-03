import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  IDR: 'Rp',
  EUR: '€',
  GBP: '£',
  AUD: 'A$',
  CAD: 'C$',
  JPY: '¥',
  CNY: '¥',
  SGD: 'S$',
  CHF: 'Fr',
};

export function getActiveCurrencyCode(): string {
  if (typeof window === 'undefined') return 'IDR';
  return (
    localStorage.getItem('site_default_currency') ||
    localStorage.getItem('preferred_currency') ||
    'IDR'
  ).toUpperCase();
}

export function getCurrencySymbol(currencyCode?: string): string {
  const code = (currencyCode || getActiveCurrencyCode()).toUpperCase();
  return CURRENCY_SYMBOLS[code] || '$';
}

export function formatPrice(amount: number, currencyOverride?: string) {
  const safeAmount = Number(amount || 0);
  const code = (currencyOverride || getActiveCurrencyCode()).toUpperCase();
  const symbol = getCurrencySymbol(code);

  if (code === 'IDR') {
    return `Rp\u00A0${new Intl.NumberFormat('id-ID', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(Math.round(safeAmount))}`;
  }

  if (code === 'JPY') {
    return `${symbol}${new Intl.NumberFormat('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(Math.round(safeAmount))}`;
  }

  return `${symbol}${new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safeAmount)}`;
}

export function resolvePackagePricing(
  pkg: any | undefined,
  quantityOrPax: number,
  fallbackBasePrice: number = 0,
  adultsCount?: number,
  childrenCount?: number
): { adultPrice: number; childPrice: number; pricingMode: 'flat' | 'tiered'; matchedTierLabel?: string } {
  const pax = Math.max(1, Number(quantityOrPax || 1));
  const effectiveAdults = adultsCount !== undefined ? Math.max(1, Number(adultsCount || 1)) : pax;
  const effectiveChildren = childrenCount !== undefined ? Math.max(0, Number(childrenCount || 0)) : 0;

  if (!pkg) {
    const base = Number(fallbackBasePrice || 0);
    return { adultPrice: base, childPrice: base, pricingMode: 'flat' };
  }

  const tiers = Array.isArray(pkg.tiers) ? pkg.tiers : [];
  const mode: 'flat' | 'tiered' =
    pkg.pricingMode ||
    (tiers.length > 1 ||
    (tiers.length === 1 && (Number(tiers[0].minParticipants) > 1 || Number(tiers[0].maxParticipants) < 50))
      ? 'tiered'
      : 'flat');

  if (mode === 'flat' && pkg.flatAdultPrice !== undefined && Number(pkg.flatAdultPrice) > 0 && tiers.length === 0) {
    const adult = Number(pkg.flatAdultPrice);
    const child =
      pkg.flatChildPrice !== undefined && Number(pkg.flatChildPrice) >= 0
        ? Number(pkg.flatChildPrice)
        : adult;
    return { adultPrice: adult, childPrice: child, pricingMode: 'flat' };
  }

  if (tiers.length > 0) {
    // Match adult tier based on adult count (matching Checkout.tsx & Admin.tsx)
    const adultTier =
      tiers.find(
        (t: any) =>
          effectiveAdults >= Number(t.minParticipants || 1) &&
          effectiveAdults <= Number(t.maxParticipants || 999)
      ) ||
      (effectiveAdults < Number(tiers[0]?.minParticipants || 1)
        ? tiers[0]
        : tiers[tiers.length - 1]);

    // Match child tier based on children count when > 0, or fallback to adultTier / first tier with childPrice
    const childTier =
      effectiveChildren > 0
        ? tiers.find(
            (t: any) =>
              effectiveChildren >= Number(t.minParticipants || 1) &&
              effectiveChildren <= Number(t.maxParticipants || 999)
          ) ||
          (effectiveChildren < Number(tiers[0]?.minParticipants || 1)
            ? tiers[0]
            : tiers[tiers.length - 1])
        : adultTier;

    const adult = Number(
      adultTier?.adultPrice ??
        (pkg.flatAdultPrice !== undefined && Number(pkg.flatAdultPrice) > 0
          ? pkg.flatAdultPrice
          : fallbackBasePrice) ??
        0
    );

    // Resolve child price from childTier, adultTier, or flatChildPrice
    const childFromChildTier =
      childTier?.childPrice !== undefined ? Number(childTier.childPrice) : undefined;
    const childFromAdultTier =
      adultTier?.childPrice !== undefined ? Number(adultTier.childPrice) : undefined;
    const childFromFlat =
      pkg.flatChildPrice !== undefined ? Number(pkg.flatChildPrice) : undefined;

    let child = adult;
    if (childFromChildTier !== undefined && childFromChildTier > 0) {
      child = childFromChildTier;
    } else if (childFromAdultTier !== undefined && childFromAdultTier > 0) {
      child = childFromAdultTier;
    } else if (childFromFlat !== undefined && childFromFlat > 0) {
      child = childFromFlat;
    } else if (childFromChildTier === 0 || childFromAdultTier === 0 || childFromFlat === 0) {
      child = 0;
    }

    const matchedTierLabel =
      tiers.length > 1 || Number(adultTier?.minParticipants) > 1
        ? `${adultTier.minParticipants}–${adultTier.maxParticipants} pax`
        : undefined;

    return {
      adultPrice: adult,
      childPrice: child,
      pricingMode: mode,
      matchedTierLabel,
    };
  }

  const fallback = Number(pkg.flatAdultPrice ?? fallbackBasePrice ?? 0);
  return {
    adultPrice: fallback,
    childPrice: Number(pkg.flatChildPrice ?? fallback),
    pricingMode: 'flat',
  };
}

export function sanitizeImageUrl(url: string | undefined): string {
  if (!url) return '';
  let clean = url.trim();
  if (clean.includes('firebasestorage.googleapis.com')) {
    const match = clean.match(/\/v0\/b\/([^/]+)\/v0\/b\/\1\//);
    if (match) {
      const duplicateSegment = `/v0/b/${match[1]}/v0/b/${match[1]}/`;
      const correctSegment = `/v0/b/${match[1]}/`;
      clean = clean.replace(duplicateSegment, correctSegment);
    }
  }
  return clean;
}

export function getSafeImageUrl(url?: string) {
  if (!url) return '';
  return sanitizeImageUrl(url);
}

export interface MeetingPointDetails {
  venue: string;
  address: string;
  url: string;
}

export function parseMeetingPoint(text: string | null | undefined): MeetingPointDetails {
  const defaultVenue = "Gorilla ATV Adventure";
  const defaultAddress = "Jl. Raya Payangan No.199, Puhu, Kec. Payangan, Kabupaten Gianyar, Bali 80572";
  const defaultUrl = "https://maps.app.goo.gl/nM2C85Qdv4BQ4BgE6";

  if (!text) {
    return { venue: defaultVenue, address: defaultAddress, url: defaultUrl };
  }

  const cleanText = text.trim();
  if (
    cleanText === "" ||
    cleanText.toLowerCase().includes("meet directly at our") ||
    cleanText.toLowerCase().includes("meet directly at main") ||
    cleanText.toLowerCase().includes("meet directly at the") ||
    cleanText.toLowerCase().includes("adventure basecamp") ||
    cleanText.toLowerCase().includes("operation basecamp") ||
    cleanText.toLowerCase().includes("operation center")
  ) {
    return { venue: defaultVenue, address: defaultAddress, url: defaultUrl };
  }

  // Extract URL if any
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const match = cleanText.match(urlRegex);
  const url = match ? match[0] : null;

  // Remove URL from text
  let remaining = cleanText.replace(urlRegex, "").trim();
  // Remove trailing/leading punctuation/spaces/dashes
  remaining = remaining.replace(/^[\s\-,.:;]+|[\s\-,.:;]+$/g, "").trim();

  if (!remaining) {
    if (url && url.includes("nM2C85Qdv4BQ4BgE6")) {
      return {
        venue: defaultVenue,
        address: defaultAddress,
        url: url
      };
    }
    return {
      venue: "Google Maps Location",
      address: url || "",
      url: url || defaultUrl
    };
  }

  let venue = remaining;
  let address = "";

  const splitters = ["\n", " - ", " – ", " | ", " @ "];
  for (const splitter of splitters) {
    if (remaining.includes(splitter)) {
      const parts = remaining.split(splitter);
      const possibleVenue = parts[0].trim();
      const possibleAddress = parts.slice(1).join(splitter).trim();
      if (possibleVenue && possibleAddress) {
        venue = possibleVenue;
        address = possibleAddress;
        break;
      }
    }
  }

  if (venue === remaining && remaining.includes(",")) {
    const parts = remaining.split(",");
    const possibleVenue = parts[0].trim();
    if (possibleVenue.length < 40 && parts.length > 1) {
      venue = possibleVenue;
      address = parts.slice(1).join(",").trim();
    }
  }

  const finalUrl = url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(remaining)}`;

  return { venue, address, url: finalUrl };
}

