import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  CatalogImportResult,
  CatalogJsonBundle,
  importCatalogBundleToFirestore,
  ParsedCatalogImport,
} from './catalogJsonSync';

const IMG_PENIDA_WEST =
  'https://images.unsplash.com/photo-1537996194471-e657df975ab4?auto=format&fit=crop&w=1400&q=80';
const IMG_PENIDA_EAST =
  'https://images.unsplash.com/photo-1518548419070-2c61b179ad65?auto=format&fit=crop&w=1400&q=80';
const IMG_WATERSPORTS =
  'https://images.unsplash.com/photo-1544644181-1484b3fdfc62?auto=format&fit=crop&w=1400&q=80';
const IMG_LEMBONGAN =
  'https://images.unsplash.com/photo-1555400038-63f5ba517a47?auto=format&fit=crop&w=1400&q=80';
const IMG_SNORKELING =
  'https://images.unsplash.com/photo-1573790387438-4da905039392?auto=format&fit=crop&w=1400&q=80';

const DEFAULT_PENIDA_EXCLUSIONS = [
  'Hotel pickup and drop-off on the Bali mainland (Denpasar/Kuta/Seminyak areas).',
  'Nusa Penida regional tourism retribution fee (IDR 25,000 / per person).',
  'Personal expenses (dinner, laundry, souvenirs) or optional upgrade services.',
];

const DEFAULT_LEMBONGAN_EXCLUSIONS = [
  'Personal expenses or optional activity upgrades.',
  'Hotel pickup and drop-off on the Bali mainland (Denpasar/Kuta/Seminyak areas).',
];

const DEFAULT_WHAT_TO_BRING = [
  'Comfortable walking shoes or sandals with good grip.',
  'Swimwear, rash guard, and a change of dry clothes.',
  'Marine-safe sunscreen, sun hat, and sunglasses.',
  'Camera, GoPro, or smartphone with waterproof pouch.',
  'Sufficient cash for personal expenses or island retribution fee.',
];

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

interface PdfTourSpec {
  id: string;
  title: string;
  group: string;
  location: string;
  duration: string;
  publishAdult: number;
  publishChild: number;
  netAdult: number;
  netChild: number;
  minPax?: number;
  ageRange?: string;
  notRecommendedFor?: string[];
  featuredImage: string;
  gallery?: string[];
  description: string;
  highlights: string[];
  inclusions: string[];
  exclusions?: string[];
  whatToBring?: string[];
  itinerary: Array<{ day: number; title: string; description: string }>;
  importantInfo?: string;
}

export interface BundledRedeemableCheckpoint {
  id: string;
  label: string;
  redeemable: boolean;
  category: 'Gate' | 'Activity' | 'Equipment' | 'Meal' | 'Transport' | 'Add-On';
  order: number;
}

export function deriveBundledRedeemableItems(
  title: string,
  inclusions?: string[]
): BundledRedeemableCheckpoint[] {
  const cleanTitle = (title || '').trim();
  const lowerTitle = cleanTitle.toLowerCase();
  const incText = (inclusions || []).join(' | ').toLowerCase();
  const combined = `${lowerTitle} | ${incText}`;

  const rawItems: Array<{
    label: string;
    category: BundledRedeemableCheckpoint['category'];
  }> = [];

  // Exact match for Package D1: Nusa Penida Snorkeling with Lunch
  if (lowerTitle.includes('package d1') || lowerTitle.includes('snorkeling with lunch')) {
    rawItems.push(
      { label: 'Boarding Pass Bali - Nusa Penida', category: 'Gate' },
      { label: 'Boarding Pass Nusa Penida - Bali', category: 'Gate' },
      { label: 'Buffet Lunch', category: 'Meal' },
      { label: 'Snorkeling with equipment', category: 'Activity' }
    );
  } else {
    const isIslandPackage =
      combined.includes('fast boat') ||
      combined.includes('boarding pass') ||
      combined.includes('nusa penida') ||
      combined.includes('lembongan') ||
      combined.includes('sanur');

    if (isIslandPackage) {
      if (lowerTitle.includes('lembongan') && !lowerTitle.includes('penida')) {
        rawItems.push(
          { label: 'Boarding Pass Bali - Nusa Lembongan', category: 'Gate' },
          { label: 'Boarding Pass Nusa Lembongan - Bali', category: 'Gate' }
        );
      } else {
        rawItems.push(
          { label: 'Boarding Pass Bali - Nusa Penida', category: 'Gate' },
          { label: 'Boarding Pass Nusa Penida - Bali', category: 'Gate' }
        );
      }
    }

    if (
      combined.includes('lunch') ||
      combined.includes('buffet') ||
      combined.includes('set menu')
    ) {
      rawItems.push({ label: 'Buffet Lunch', category: 'Meal' });
    }

    if (
      lowerTitle.includes('2d1n') ||
      lowerTitle.includes('3d2n') ||
      combined.includes('hotel accommodation')
    ) {
      rawItems.push({ label: 'Island Hotel Stay & Breakfast', category: 'Activity' });
    }

    // Land tours
    const hasWest = lowerTitle.includes('west');
    const hasEast = lowerTitle.includes('east');
    if (hasWest && hasEast) {
      rawItems.push(
        {
          label: "West Nusa Penida Tour (Kelingking, Broken Beach, Angel's Billabong)",
          category: 'Activity',
        },
        {
          label: 'East Nusa Penida Tour (Diamond Beach, Atuh Beach, Tree House)',
          category: 'Activity',
        }
      );
    } else if (hasWest) {
      rawItems.push({
        label: "West Nusa Penida Tour (Kelingking, Broken Beach, Angel's Billabong)",
        category: 'Activity',
      });
    } else if (hasEast) {
      rawItems.push({
        label: 'East Nusa Penida Tour (Diamond Beach, Atuh Beach, Tree House)',
        category: 'Activity',
      });
    } else if (
      lowerTitle.includes('watersport tour penida') ||
      combined.includes('island sightseeing')
    ) {
      rawItems.push({
        label: 'Nusa Penida Island Sightseeing Tour',
        category: 'Activity',
      });
    }

    if (lowerTitle.includes('lembongan')) {
      rawItems.push({
        label: "Nusa Lembongan Island Tour (Dream Beach, Devil's Tear, Yellow Bridge)",
        category: 'Activity',
      });
    }
    if (combined.includes('mangrove')) {
      rawItems.push({
        label: 'Mangrove Forest Tour with Gondola Boat',
        category: 'Activity',
      });
    }

    // Watersports & Snorkeling activities
    if (combined.includes('seawalker')) {
      rawItems.push({ label: 'Seawalker with Marine Helmet', category: 'Activity' });
    }
    if (combined.includes('jet ski') || combined.includes('jetski')) {
      rawItems.push({ label: 'Jet Ski Ride', category: 'Activity' });
    }
    if (combined.includes('banana boat')) {
      rawItems.push({ label: 'Banana Boat', category: 'Activity' });
    }
    if (combined.includes('donut boat')) {
      rawItems.push({ label: 'Donut Boat', category: 'Activity' });
    }
    if (combined.includes('flyfish')) {
      rawItems.push({ label: 'Flyfish', category: 'Activity' });
    }
    if (combined.includes('canoe')) {
      rawItems.push({ label: 'Canoe', category: 'Activity' });
    }
    if (combined.includes('4-point') || lowerTitle.includes('snorkeling safari')) {
      rawItems.push({
        label: '4-Point Snorkeling Safari with equipment',
        category: 'Activity',
      });
    } else if (combined.includes('snorkeling')) {
      rawItems.push({
        label: 'Snorkeling with equipment',
        category: 'Activity',
      });
    }
  }

  // Fallback for custom products with plain inclusions
  if (rawItems.length === 0 && Array.isArray(inclusions) && inclusions.length > 0) {
    inclusions.forEach((inc) => {
      const clean = String(inc || '').trim();
      if (!clean || /^full insurance/i.test(clean)) return;
      rawItems.push({
        label: clean,
        category: /lunch|meal|buffet|drink/i.test(clean)
          ? 'Meal'
          : /banana|donut|doughnut|flyfish|fly\s*fish|flying\s*fish|sofa\s*boat|glass\s*bottom|jetski|jet\s*ski|snorkel|kayak|canoe|watersport|water\s*sport|seawalker|parasail/i.test(clean)
          ? 'Activity'
          : /boarding|gate|boat|check-in/i.test(clean)
          ? 'Gate'
          : 'Activity',
      });
    });
  }

  if (rawItems.length === 0) {
    rawItems.push(
      { label: 'Boarding Pass Bali - Nusa Penida', category: 'Gate' },
      { label: 'Boarding Pass Nusa Penida - Bali', category: 'Gate' },
      { label: 'Buffet Lunch', category: 'Meal' },
      { label: cleanTitle || 'Snorkeling with equipment', category: 'Activity' }
    );
  }

  return rawItems.map((it, idx) => ({
    id: `bundle_${idx + 1}_${slugify(it.label).slice(0, 24)}`,
    label: it.label,
    redeemable: true,
    category: it.category,
    order: idx + 1,
  }));
}

function buildTourRecord(spec: PdfTourSpec): Record<string, any> {
  const minParticipants = spec.minPax ?? 1;
  const ageRangeLabel = spec.ageRange || 'Adult 11–98 yrs · Child 3–10 yrs (recommended fit 3–65 yrs)';
  const notRecList = spec.notRecommendedFor || [
    'Infants under minimum age limit',
    'Pregnant women',
    'Guests with severe mobility, heart, or respiratory conditions',
    'Visitors with recent back, knee, or leg injuries',
  ];
  const bundledRedeemableItems = deriveBundledRedeemableItems(spec.title, spec.inclusions);
  const bundledInclusionLabels = bundledRedeemableItems.map((r) => r.label);

  return {
    id: spec.id,
    slug: slugify(spec.title),
    title: spec.title,
    catalogVersion: 'V3.1',
    catalogGroup: spec.group,
    description: spec.description,
    location: spec.location,
    locationMapUrl:
      spec.location.toLowerCase().includes('lembongan')
        ? 'https://maps.google.com/?q=Nusa+Lembongan,+Bali'
        : 'https://maps.google.com/?q=Caspla+Bali+Beach+Club,+Nusa+Penida',
    duration: spec.duration,
    featuredImage: spec.featuredImage,
    gallery: spec.gallery || [spec.featuredImage],
    regularPrice: spec.publishAdult,
    childPrice: spec.publishChild,
    netAdultPrice: spec.netAdult,
    netChildPrice: spec.netChild,
    minParticipants,
    maxCapacity: 40,
    status: 'published',
    isPopular:
      spec.id.includes('d1') ||
      spec.id.includes('west-nusa-penida') ||
      spec.id.includes('3d2n') ||
      spec.id.includes('deluxe') ||
      spec.id.includes('package-p'),
    languages: ['English', 'Indonesian'],
    timeSlots: ['07:30', '08:00'],
    meetingPoint: 'Sanur Harbor / Pemelisan (Caspla Fast Boat Gate)',
    highlights: spec.highlights,
    inclusions: bundledInclusionLabels.length > 0 ? bundledInclusionLabels : spec.inclusions,
    redeemableItems: bundledRedeemableItems,
    exclusions: spec.exclusions || DEFAULT_PENIDA_EXCLUSIONS,
    itinerary: spec.itinerary,
    importantInfo:
      spec.importantInfo ||
      `Adult Rate: 11–98 yrs (IDR ${spec.publishAdult.toLocaleString('id-ID')}) | Child Rate: 3–10 yrs (IDR ${spec.publishChild.toLocaleString('id-ID')}). Recommended participant age: ${ageRangeLabel}.${
        minParticipants > 1 ? ` Minimum booking ${minParticipants} pax.` : ''
      }`,
    infoSections: [
      {
        title: 'Age & Participant Policy',
        content: [
          'Ticket Age Tier — Adult: 11–98 yrs · Child: 3–10 yrs',
          `Recommended Physical Age Range: ${ageRangeLabel}`,
          minParticipants > 1
            ? `Minimum Order: ${minParticipants} persons per booking`
            : 'Minimum Order: 1 person',
          `Net / Agent Contract Rate: Adult IDR ${spec.netAdult.toLocaleString('id-ID')} · Child IDR ${spec.netChild.toLocaleString('id-ID')}`,
        ],
      },
      {
        title: 'What to Bring',
        content: spec.whatToBring || DEFAULT_WHAT_TO_BRING,
      },
      {
        title: 'Not Recommended For',
        content: notRecList,
      },
    ],
    packages: [
      {
        id: `${spec.id}_pkg_std`,
        name: 'Standard Publish Package',
        details: `${spec.title} — All-inclusive island package per Caspla V3.1 schedule.`,
        pricingMode: 'flat',
        flatAdultPrice: spec.publishAdult,
        flatChildPrice: spec.publishChild,
        netAdultPrice: spec.netAdult,
        netChildPrice: spec.netChild,
        unitLabel: 'per person',
        inclusions: bundledInclusionLabels.length > 0 ? bundledInclusionLabels : spec.inclusions,
        redeemableItems: bundledRedeemableItems,
        exclusions: spec.exclusions || DEFAULT_PENIDA_EXCLUSIONS,
        meetingPoint: 'Sanur Harbor / Pemelisan (Caspla Gate)',
        meetingPointType: 'Meeting Point',
        tiers: [
          {
            minParticipants,
            maxParticipants: 99,
            adultPrice: spec.publishAdult,
            childPrice: spec.publishChild,
          },
        ],
      },
    ],
    faqs: [
      {
        question: 'Where is check-in for the fast boat?',
        answer: 'Check-in starts at 07:30 AM at Sanur Harbor / Pemelisan (Caspla Gate). Boat departs at 08:00 AM.',
      },
      {
        question: 'What is the child vs adult ticket age?',
        answer: 'Child tickets apply for guests aged 3–10 years; Adult tickets apply for guests aged 11–98 years.',
      },
    ],
  };
}

const PDF_TOURS_SPECS: PdfTourSpec[] = [
  // =========================================================================
  // PACKAGE D1: NUSA PENIDA SNORKELING WITH LUNCH
  // =========================================================================
  {
    id: 'caspla_tour_pkg_d1_snorkeling_lunch',
    title: 'Package D1: Nusa Penida Snorkeling with Lunch',
    group: 'Group 1 · 1D Nusa Penida Tours',
    location: 'Nusa Penida & Caspla Bali Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1105000,
    publishChild: 990000,
    netAdult: 805000,
    netChild: 690000,
    ageRange: '3–65 years old',
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING, IMG_LEMBONGAN],
    description:
      'All-inclusive 1-Day Nusa Penida Snorkeling package with return Fast Boat boarding passes (Bali – Nusa Penida – Bali), Buffet Lunch, and Snorkeling with complete equipment.',
    highlights: [
      'Boarding Pass Bali - Nusa Penida',
      'Boarding Pass Nusa Penida - Bali',
      'Buffet Lunch at Caspla Bali Beach Club',
      'Snorkeling with equipment',
    ],
    inclusions: [
      'Boarding Pass Bali - Nusa Penida',
      'Boarding Pass Nusa Penida - Bali',
      'Buffet Lunch',
      'Snorkeling with equipment',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Package D1: Nusa Penida Snorkeling with Lunch',
        description:
          '07:30 AM Boarding Pass Bali - Nusa Penida check-in • 09:30 AM Snorkeling with equipment • 12:30 PM Buffet Lunch • 04:30 PM Boarding Pass Nusa Penida - Bali return.',
      },
    ],
  },
  // =========================================================================
  // GROUP 1: 1D NUSA PENIDA TOURS
  // =========================================================================
  {
    id: 'caspla_tour_1d_west_penida',
    title: '1D Ultimate West Nusa Penida Adventure',
    group: 'Group 1 · 1D Nusa Penida Tours',
    location: 'West Nusa Penida',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1095000,
    publishChild: 980000,
    netAdult: 795000,
    netChild: 680000,
    ageRange: '3–65 years old (fit physical condition)',
    featuredImage: IMG_PENIDA_WEST,
    gallery: [IMG_PENIDA_WEST, IMG_LEMBONGAN],
    description:
      'Discover the magic of West Nusa Penida with Caspla Bali Group. Explore the iconic Kelingking "T-Rex" Beach, Broken Beach, Angel’s Billabong, and Crystal Bay on a premium all-inclusive day trip.',
    highlights: [
      'Kelingking Beach (T-Rex Bay) iconic cliffside panorama',
      'Broken Beach (Pasih Uug) natural limestone coastal arch',
      'Angel’s Billabong emerald crystal-clear natural rock lagoon',
      'Crystal Bay white-sand beach swim & relaxation stop',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Air-Conditioned Sharing Transport in Nusa Penida',
      'Professional English-Speaking Driver/Guide (doubles as photographer)',
      'Indonesian Set Menu Lunch & Mineral Water',
      'Full Insurance Coverage',
    ],
    exclusions: [
      'Private Car upgrade',
      'Watersport activities',
      'Mainland Bali hotel pickup & drop-off (Denpasar/Kuta/Seminyak)',
      'Nusa Penida regional tourism retribution fee (IDR 25,000 / person)',
    ],
    itinerary: [
      {
        day: 1,
        title: 'West Nusa Penida Highlights',
        description:
          '07:30 AM Check-in at Sanur Harbor/Pemelisan (Caspla Gate) • 08:00 AM Fast boat departure • 09:00 AM Arrive Nusa Penida • 10:30 AM Kelingking Beach & Paluang Cliff • 12:30 PM Indonesian Set Lunch • 01:30 PM Broken Beach & Angel’s Billabong • 03:00 PM Crystal Bay swim • 04:30 PM Return fast boat to Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_1d_east_penida',
    title: '1D Ultimate East Nusa Penida Adventure',
    group: 'Group 1 · 1D Nusa Penida Tours',
    location: 'East Nusa Penida',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1165000,
    publishChild: 1050000,
    netAdult: 865000,
    netChild: 750000,
    ageRange: '3–65 years old (fit physical condition)',
    featuredImage: IMG_PENIDA_EAST,
    gallery: [IMG_PENIDA_EAST, IMG_PENIDA_WEST],
    description:
      'Journey to the dramatic eastern coastline of Nusa Penida with Caspla Bali Group. Visit Diamond Beach, Atuh Beach, Rumah Pohon Tree House, and the Thousand Island panoramic viewpoint.',
    highlights: [
      'Diamond Beach dramatic cliffside staircase & white sand',
      'Atuh Beach secluded emerald bay & natural rock arch',
      'Tree House (Rumah Pohon) coastal overlook',
      'Thousand Island (Pulau Seribu) panoramic ocean lookout',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Air-Conditioned Sharing Transport in Nusa Penida',
      'Professional English-Speaking Driver/Guide',
      'Indonesian Set Menu Lunch & Mineral Water',
      'Full Insurance Coverage',
    ],
    exclusions: [
      'Private Car upgrade & optional photo spot entrance fees',
      'Watersport activities',
      'Mainland Bali hotel pickup & drop-off',
      'Nusa Penida regional tourism retribution fee (IDR 25,000 / person)',
    ],
    itinerary: [
      {
        day: 1,
        title: 'East Nusa Penida Highlights',
        description:
          '07:30 AM Check-in Sanur (Caspla Gate) • 08:00 AM Fast boat departure • 09:00 AM Arrive Nusa Penida • 10:30 AM Thousand Island Viewpoint & Tree House (Rumah Pohon) • 12:30 PM Indonesian Set Lunch • 01:30 PM Diamond Beach & Atuh Beach • 04:00 PM Harbor check-in • 04:30 PM Return fast boat to Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_1d_mix_east_west_penida',
    title: '1D Ultimate Mix East & West Nusa Penida Adventure',
    group: 'Group 1 · 1D Nusa Penida Tours',
    location: 'West & East Nusa Penida',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1220000,
    publishChild: 1105000,
    netAdult: 920000,
    netChild: 805000,
    ageRange: '3–65 years old (fit physical condition)',
    featuredImage: IMG_PENIDA_WEST,
    gallery: [IMG_PENIDA_WEST, IMG_PENIDA_EAST],
    description:
      'Conquer the best of both East and West Nusa Penida in one seamless full-day adventure, covering Diamond Beach, Atuh Beach, Kelingking Beach, Broken Beach, and Angel’s Billabong.',
    highlights: [
      'Diamond Beach & Atuh Beach (East Coast)',
      'Kelingking "T-Rex" Cliff (West Coast)',
      'Broken Beach & Angel’s Billabong',
      'All-inclusive fast boat, island transport & lunch',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Air-Conditioned Island Transport for East & West combo route',
      'Professional English-Speaking Driver/Guide',
      'Indonesian Set Menu Lunch & Mineral Water',
      'Full Insurance Coverage',
    ],
    itinerary: [
      {
        day: 1,
        title: 'East & West Combo Expedition',
        description:
          '07:30 AM Sanur Gate check-in • 08:00 AM Depart for Nusa Penida • 09:00 AM Island arrival & East Coast tour (Diamond Beach & Atuh Beach) • 12:30 PM Local restaurant lunch • 01:45 PM West Coast tour (Kelingking Beach, Broken Beach, Angel’s Billabong) • 04:30 PM Return boat to Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_1d_combine_west_watersports',
    title: '1D Ultimate Combine Tour West + Water Sports Nusa Penida Adventure',
    group: 'Group 1 · 1D Nusa Penida Tours',
    location: 'West Nusa Penida & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1095000,
    publishChild: 980000,
    netAdult: 795000,
    netChild: 680000,
    ageRange: '5–65 years old',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_PENIDA_WEST],
    description:
      'Combine iconic West Nusa Penida sightseeing at Kelingking, Broken Beach, and Angel’s Billabong with Caspla Bali Beach Club watersports and oceanic pool snorkeling in one value-packed day.',
    highlights: [
      'West Penida sightseeing: Kelingking, Broken Beach, Angel’s Billabong',
      'Caspla Bali Beach Club watersports & Oceanic Pool access',
      'Return fast boat from Sanur & set menu lunch included',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Island AC Transport & Beach Club shuttle transfers',
      'Beach Club Watersports & Snorkeling at Caspla Oceanic Pool',
      'English-Speaking Driver/Guide, Safety Gear & Instructors',
      'Indonesian Set Menu Lunch & Mineral Water + Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'West Coast Sightseeing + Beach Club Watersports',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Depart fast boat • 09:00 AM West Penida sightseeing tour • 12:30 PM Lunch at Caspla Bali Beach Club • 01:30 PM Watersports & Unlimited Oceanic Pool Snorkeling • 04:00 PM Harbor check-in • 04:30 PM Return fast boat to Sanur.',
      },
    ],
  },

  // =========================================================================
  // GROUP 2: 2D1N PACKAGES
  // =========================================================================
  {
    id: 'caspla_tour_2d1n_regular',
    title: '2D1N Regular Tour West & East + Water Sports Nusa Penida Adventure',
    group: 'Group 2 · 2D1N Island Packages',
    location: 'West & East Nusa Penida',
    duration: '2 Days 1 Night',
    publishAdult: 2230000,
    publishChild: 2055000,
    netAdult: 1930000,
    netChild: 1755000,
    ageRange: '3–65 years old (fit physical condition)',
    featuredImage: IMG_PENIDA_EAST,
    gallery: [IMG_PENIDA_EAST, IMG_PENIDA_WEST],
    description:
      'Discover the complete beauty of Nusa Penida with Caspla Bali Group on a relaxed 2D1N Regular Escape across 5 iconic West and East island landmarks with an overnight stay in a Standard/Regular Room.',
    highlights: [
      '1 Night Accommodation in Standard/Regular Room (Breakfast included)',
      'Day 1 East Coast: Diamond Beach, Atuh Beach & scenic viewpoints',
      'Day 2 West Coast: Kelingking Beach, Paluang Cliff, Broken Beach & Angel’s Billabong',
      'Return fast boat, AC sharing transport & lunches across both days',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      '1 Night Accommodation in a Standard/Regular Room (Including Breakfast)',
      'Air-Conditioned Sharing Transport for all island transfers and land tours',
      'Professional English-Speaking Driver/Guide (doubles as photographer)',
      'Set Menu Lunch & Mineral Water during the tours',
      'Full Insurance Coverage',
    ],
    exclusions: [
      'Private Car upgrade (available upon request)',
      'Optional add-on watersports & snorkeling activities',
      'Mainland Bali hotel pickup & drop-off (Denpasar/Kuta/Seminyak)',
      'Nusa Penida regional tourism retribution fee (IDR 25,000 / person)',
      'Personal expenses (dinner, laundry, souvenirs)',
    ],
    itinerary: [
      {
        day: 1,
        title: 'East Island Highlights',
        description:
          '07:30 AM Check-in Sanur (Caspla Gate) • 08:00 AM Fast boat • 09:00 AM Join shared vehicle • 10:30 AM Diamond Beach & Atuh Beach • 12:30 PM Indonesian Set Lunch • 02:00 PM Nearby viewpoints • 05:00 PM Hotel check-in.',
      },
      {
        day: 2,
        title: 'West Island Highlights',
        description:
          '08:00 AM Breakfast & check-out • 09:30 AM West tour • 10:30 AM Kelingking Beach & Paluang Cliff • 12:30 PM Set Lunch • 01:30 PM Broken Beach & Angel’s Billabong • 04:00 PM Harbor check-in • 04:30 PM Return fast boat to Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_2d1n_deluxe',
    title: '2D1N Deluxe Tour West & East + Water Sports Nusa Penida Adventure',
    group: 'Group 2 · 2D1N Island Packages',
    location: 'Nusa Penida & Caspla Bali Beach Club',
    duration: '2 Days 1 Night',
    publishAdult: 2430000,
    publishChild: 2255000,
    netAdult: 2130000,
    netChild: 1955000,
    minPax: 2,
    ageRange: '7–60 years old (due to Seawalker helmet requirements)',
    notRecommendedFor: [
      'Infants and children under 7 years old',
      'Pregnant women',
      'Guests with ear problems, sinus infections, asthma, respiratory or heart conditions',
      'Visitors with recent back, knee, or leg injuries',
    ],
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_PENIDA_WEST, IMG_PENIDA_EAST],
    description:
      'The Ultimate 2D1N Deluxe Land & Sea Adventure combining 5 iconic East and West landmarks on Day 1 with private AC transport and full Day 2 deluxe watersports at Caspla Bali Beach Club.',
    highlights: [
      '1 Night Deluxe Room accommodation with breakfast',
      'Day 1 Private AC Transport across Diamond, Atuh, Kelingking, Broken & Angel’s Billabong',
      'Day 2 Full Watersports: Seawalker, Jet Ski, Banana Boat, Donut Boat & Canoe',
      'Unlimited Snorkeling at Caspla Bali Oceanic Pool + Buffet Lunch',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      '1 Night Accommodation in a Deluxe Room (Including Breakfast)',
      'Private Air-Conditioned Transport for Day 1 land tours',
      'Complete Day 2 Watersports: Seawalker, Jet Ski, Banana Boat, Donut Boat & Canoe',
      'Unlimited Snorkeling at Caspla Bali Oceanic Pool',
      'Set Menu/Buffet Lunch, Mineral Water, Instructors & Full Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Grand West & East Island Tour',
        description:
          '07:30 AM Sanur Gate check-in • 08:00 AM Fast boat • 09:00 AM Meet private AC transport • 10:30 AM East Island (Diamond & Atuh Beach) • 12:30 PM Lunch • 01:30 PM West Island (Kelingking, Broken Beach, Angel’s Billabong) • 05:30 PM Deluxe hotel check-in.',
      },
      {
        day: 2,
        title: 'Premium Deluxe Watersports Day',
        description:
          '08:00 AM Breakfast & check-out • 09:30 AM Caspla Beach Club briefing • 10:00 AM Seawalker, Jet Ski, Banana Boat, Donut Boat & Canoe • 11:30 AM–02:00 PM Unlimited Oceanic Pool Snorkeling & Buffet Lunch • 04:00 PM Harbor check-in • 04:30 PM Return to Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_2d1n_island_a',
    title: '2D1N Ultimate Tour Island East & West Nusa Penida Adventure (A)',
    group: 'Group 2 · 2D1N Island Packages',
    location: 'West & East Nusa Penida',
    duration: '2 Days 1 Night',
    publishAdult: 2230000,
    publishChild: 2055000,
    netAdult: 1930000,
    netChild: 1755000,
    minPax: 2,
    ageRange: '3–65 years old (fit physical condition)',
    featuredImage: IMG_PENIDA_WEST,
    gallery: [IMG_PENIDA_WEST, IMG_PENIDA_EAST],
    description:
      'Complete overland exploration of Nusa Penida across 8 major viewpoints: 4 West Coast icons on Day 1 and 4 scenic East Coast landmarks on Day 2 with Private AC Transport and overnight Island Room.',
    highlights: [
      'Day 1 West Coast (4 pts): Kelingking, Angel’s Billabong, Broken Beach, Crystal Bay',
      'Day 2 East Coast (4 pts): Thousand Island, Tree House, Diamond Beach, Atuh Beach',
      'Private AC Transport throughout (no sharing) + 1 Night Island Room & Breakfast',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      '1 Night Accommodation in an Island Room (Including Breakfast)',
      'Private Air-Conditioned Transport for all island tours',
      'Professional English-Speaking Driver/Guide',
      'Indonesian Set Menu Lunch & Mineral Water on both days',
      'Full Insurance Coverage',
    ],
    exclusions: [
      'Watersports and snorkeling activities',
      'Mainland Bali hotel pickup & drop-off',
      'Nusa Penida regional tourism retribution fee (IDR 25,000 / person)',
      'Personal expenses (dinner, laundry, souvenirs)',
    ],
    itinerary: [
      {
        day: 1,
        title: 'West Island Exploration',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:00 AM Meet private AC driver • 10:30 AM Kelingking & Paluang Cliff • 12:30 PM Lunch • 01:30 PM Broken Beach & Angel’s Billabong • 03:30 PM Crystal Bay • 05:30 PM Hotel check-in.',
      },
      {
        day: 2,
        title: 'East Island Exploration',
        description:
          '08:00 AM Breakfast & check-out • 09:00 AM Depart East tour • 10:30 AM Thousand Island & Tree House • 12:00 PM Diamond Beach & Atuh Beach • 01:30 PM Lunch • 04:00 PM Harbor check-in • 04:30 PM Return fast boat.',
      },
    ],
  },
  {
    id: 'caspla_tour_2d1n_island_b',
    title: '2D1N Ultimate Tour Island West, East Nusa Penida & Lembongan + Water Sports (B)',
    group: 'Group 2 · 2D1N Island Packages',
    location: 'Nusa Lembongan & Nusa Penida',
    duration: '2 Days 1 Night',
    publishAdult: 2425000,
    publishChild: 2250000,
    netAdult: 2125000,
    netChild: 1950000,
    minPax: 2,
    ageRange: '5–65 years old (towable watersports minimum)',
    featuredImage: IMG_LEMBONGAN,
    gallery: [IMG_LEMBONGAN, IMG_PENIDA_WEST, IMG_WATERSPORTS],
    description:
      'Dual-island 2D1N escape uniting Nusa Lembongan highlights & watersports on Day 1 (Banana Boat, Donut Boat, Canoe, Unlimited Snorkeling) with East & West Nusa Penida cliffs on Day 2.',
    highlights: [
      'Day 1 Lembongan: Devil’s Tears, Dream Beach, Yellow Bridge + Watersports',
      'Included Watersports: Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Day 2 Nusa Penida: Diamond Beach, Atuh Beach, Kelingking, Broken Beach & Angel’s Billabong',
      '1 Night Island Room, all inter-island boat transfers & Private AC Transport',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Islands – Sanur) + Inter-island transfers',
      '1 Night Accommodation in an Island Room (Including Breakfast)',
      'Private Air-Conditioned Transport in Nusa Lembongan & Nusa Penida',
      'Day 1 Watersports: Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Set Menu/Buffet Lunch & Mineral Water on both days + Full Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Nusa Lembongan Exploration & Watersports',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:30 AM Arrive Caspla Beach Club • 10:00 AM Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling • 12:30 PM Buffet lunch • 01:30 PM Devil’s Tears, Dream Beach, Yellow Bridge • 05:00 PM Check-in accommodation.',
      },
      {
        day: 2,
        title: 'Grand Nusa Penida Sightseeing Tour',
        description:
          '08:00 AM Breakfast & check-out • 08:45 AM Boat transfer to Nusa Penida • 09:30 AM East Coast (Diamond & Atuh Beach) • 12:30 PM Lunch • 01:30 PM West Coast (Kelingking, Broken Beach, Angel’s Billabong) • 04:00 PM Penida harbor check-in • 04:30 PM Return fast boat to Sanur.',
      },
    ],
  },

  // =========================================================================
  // GROUP 3: 3D2N GRAND PACKAGES
  // =========================================================================
  {
    id: 'caspla_tour_3d2n_safari_snorkeling',
    title: '3D2N Ultimate Safari Tour West & Tour East + Watersport + Snorkeling Safari',
    group: 'Group 3 · 3D2N Grand Safari Packages',
    location: 'Nusa Penida & Caspla Bali Beach Club',
    duration: '3 Days 2 Nights',
    publishAdult: 3725000,
    publishChild: 3550000,
    netAdult: 3425000,
    netChild: 3250000,
    ageRange: '3–65 years old (fit physical condition)',
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING, IMG_PENIDA_WEST, IMG_WATERSPORTS],
    description:
      'The complete 3-day Nusa Penida Safari: swim with Manta Rays on a 4-point Snorkeling Safari on Day 1, conquer 5 West & East cliff highlights on Day 2, and enjoy full Beach Club Watersports on Day 3.',
    highlights: [
      'Day 1 4-Point Snorkeling Safari: Manta Bay, Gamat Bay, Crystal Bay & Wall Point',
      'Day 2 5-Point Grand Land Tour: Diamond, Atuh, Kelingking, Broken Beach & Angel’s Billabong',
      'Day 3 Adrenaline Watersports: Seawalker, Banana Boat, Donut Boat, Jet Ski, Canoe & Unlimited Snorkeling',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Island Accommodation (Including Breakfast)',
      'Air-Conditioned Transport for all island transfers and land tours',
      'Day 1 4-Point Snorkeling Safari (boat, gear & guides)',
      'Day 3 Full Watersports (Seawalker, Banana, Donut, Jet Ski, Canoe, Unlimited Pool Snorkeling)',
      'English-Speaking Driver/Guide, Set Menu Lunches & Full Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Snorkeling Safari & Coral Discovery',
        description:
          '07:30 AM Check-in Sanur (Caspla Gate) • 08:00 AM Fast boat • 09:00 AM Shuttle to snorkeling boat • 10:00 AM 4-Point Snorkeling Safari (Manta Bay, Gamat Bay, Crystal Bay, Wall Point) • 01:00 PM Lunch • 03:00 PM Accommodation check-in.',
      },
      {
        day: 2,
        title: 'Grand West & East Coast Tour',
        description:
          '08:00 AM Breakfast & check-out • 09:30 AM Start 5-point expedition • 10:30 AM Diamond Beach & Atuh Beach • 12:30 PM Lunch • 01:30 PM Kelingking Beach, Broken Beach & Angel’s Billabong • 05:30 PM Evening accommodation check-in.',
      },
      {
        day: 3,
        title: 'Adrenaline Watersports & Beach Club',
        description:
          '09:00 AM Arrive Caspla Bali Beach Club • 10:00 AM Seawalker, Banana Boat, Donut Boat, Jet Ski & Canoe • 11:30 AM–02:00 PM Unlimited Oceanic Pool Snorkeling & Buffet Lunch • 04:00 PM Harbor check-in • 04:30 PM Return fast boat to Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_3d2n_dual_island',
    title: '3D2N Ultimate Tour Island West, East Nusa Penida & Lembongan + Water Sports',
    group: 'Group 3 · 3D2N Grand Safari Packages',
    location: 'Nusa Lembongan & Nusa Penida',
    duration: '3 Days 2 Nights',
    publishAdult: 3525000,
    publishChild: 3350000,
    netAdult: 3225000,
    netChild: 3050000,
    minPax: 2,
    ageRange: '7–60 years old (Seawalker helmet requirements)',
    featuredImage: IMG_LEMBONGAN,
    gallery: [IMG_LEMBONGAN, IMG_PENIDA_EAST, IMG_WATERSPORTS],
    description:
      'Immerse yourself in the Ultimate Dual-Island 3D2N Grand Safari spanning Nusa Lembongan coastal landmarks, a full East & West Nusa Penida overland expedition, and a full Watersports Day with 2 nights stay on Nusa Penida.',
    highlights: [
      'Day 1 Nusa Lembongan: Devil’s Tears, Dream Beach & Yellow Bridge',
      'Day 2 Nusa Penida West & East: Diamond, Atuh, Kelingking, Broken Beach & Angel’s Billabong',
      'Day 3 Watersports Day: Seawalker, Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Pool Snorkeling',
      '2 Nights Island Accommodation in Nusa Penida (Breakfast included)',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Islands – Sanur) + all inter-island transfers',
      '2 Nights Accommodation in an Island Room in Nusa Penida (Including Breakfast)',
      'Private AC Transport in both Nusa Lembongan and Nusa Penida',
      'Day 3 Complete Watersports (Seawalker, Jet Ski, Banana Boat, Donut Boat, Canoe, Unlimited Snorkeling)',
      'All Set Menu/Buffet Lunches, Mineral Water, Instructors & Full Travel Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Nusa Lembongan Coastal Tour',
        description:
          '07:30 AM Sanur check-in • 08:00 AM Fast boat • 09:30 AM Lembongan arrival • 10:30 AM Devil’s Tears • 12:00 PM Dream Beach • 01:30 PM Lunch • 03:00 PM Yellow Bridge • 04:30 PM Boat transfer to Nusa Penida hotel check-in.',
      },
      {
        day: 2,
        title: 'Grand Nusa Penida West & East Mix Tour',
        description:
          '08:00 AM Breakfast • 09:00 AM Private driver depart East Coast • 10:30 AM Diamond Beach & Atuh Beach • 12:30 PM Lunch • 01:30 PM Kelingking Beach • 03:30 PM Broken Beach & Angel’s Billabong • 05:30 PM Return to hotel.',
      },
      {
        day: 3,
        title: 'Premium Beach Club Watersports Day',
        description:
          '08:00 AM Breakfast & check-out • 09:30 AM Caspla Beach Club safety briefing • 10:00 AM Seawalker, Jet Ski, Banana Boat, Donut Boat & Canoe • 11:30 AM–02:00 PM Unlimited Oceanic Pool Snorkeling & Buffet Lunch • 04:00 PM Harbor check-in • 04:30 PM Return to Sanur.',
      },
    ],
  },

  // =========================================================================
  // GROUP 4: 1D WATERSPORT TOUR LEMBONGAN (A, B, C, D, Q)
  // =========================================================================
  {
    id: 'caspla_tour_lembongan_a',
    title: '1D Watersport Tour Lembongan Packages A',
    group: 'Group 4 · 1D Watersport + Tour Lembongan',
    location: 'Nusa Lembongan & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1220000,
    publishChild: 1105000,
    netAdult: 920000,
    netChild: 805000,
    minPax: 2,
    ageRange: '5–65 years old (towable watersports minimum)',
    featuredImage: IMG_LEMBONGAN,
    gallery: [IMG_LEMBONGAN, IMG_WATERSPORTS],
    description:
      'Combine Nusa Lembongan scenic sightseeing (Devil’s Tears, Dream Beach, Yellow Bridge) with thrilling towable watersports and unlimited pool snorkeling at Caspla Bali Beach Club.',
    highlights: [
      'Lembongan Sightseeing: Devil’s Tears, Dream Beach & Yellow Bridge',
      'Watersports Included: Banana Boat, Donut Boat & Canoe',
      'Unlimited Snorkeling at Caspla Oceanic Pool + Buffet Lunch',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Lembongan – Sanur)',
      'Private AC Transport for Nusa Lembongan land tour + Driver/Guide',
      'Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Safety equipment, life jackets, Buffet Lunch & Mineral Water',
      'Full Travel Insurance Coverage',
    ],
    exclusions: DEFAULT_LEMBONGAN_EXCLUSIONS,
    itinerary: [
      {
        day: 1,
        title: 'Lembongan Sightseeing + Package A Watersports',
        description:
          '07:30 AM Sanur check-in • 08:00 AM Fast boat • 09:15 AM Arrive Lembongan • 09:45 AM Devil’s Tears, Dream Beach, Yellow Bridge • 12:00 PM Arrive Caspla Beach Club • 12:15 PM Buffet Lunch • 01:15 PM Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_lembongan_b',
    title: '1D Watersports Tour Lembongan Packages B',
    group: 'Group 4 · 1D Watersport + Tour Lembongan',
    location: 'Nusa Lembongan & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1280000,
    publishChild: 1165000,
    netAdult: 980000,
    netChild: 865000,
    minPax: 2,
    ageRange: '8–60 years old (Jet Ski safety age minimum)',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_LEMBONGAN],
    description:
      'Upgrade your Lembongan adventure with a high-powered Jet Ski ride alongside Banana Boat, Donut Boat, Canoe, Unlimited Oceanic Pool Snorkeling, and the overland Lembongan coastal tour.',
    highlights: [
      'Jet Ski high-speed ocean ride included',
      'Banana Boat, Donut Boat, Canoe & Unlimited Pool Snorkeling',
      'Lembongan Tour: Devil’s Tears, Dream Beach & Yellow Bridge',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Lembongan – Sanur)',
      'Private AC Transport for Nusa Lembongan land tour + Driver/Guide',
      'Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Certified instructors, safety gear, Buffet Lunch & Full Insurance',
    ],
    exclusions: DEFAULT_LEMBONGAN_EXCLUSIONS,
    itinerary: [
      {
        day: 1,
        title: 'Lembongan Sightseeing + Package B Watersports (with Jet Ski)',
        description:
          '07:30 AM Sanur check-in • 08:00 AM Fast boat • 09:45 AM Devil’s Tears, Dream Beach, Yellow Bridge • 12:15 PM Buffet Lunch at Caspla Beach Club • 01:15 PM Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_lembongan_c',
    title: '1D Watersports Tour Lembongan Packages C',
    group: 'Group 4 · 1D Watersport + Tour Lembongan',
    location: 'Nusa Lembongan & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1280000,
    publishChild: 1165000,
    netAdult: 980000,
    netChild: 865000,
    minPax: 2,
    ageRange: '7–60 years old (Seawalker helmet requirements)',
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING, IMG_LEMBONGAN],
    description:
      'Combine Nusa Lembongan’s top coastal viewpoints with our signature underwater Seawalker adventure alongside Banana Boat, Donut Boat, Canoe, and Unlimited Oceanic Pool Snorkeling.',
    highlights: [
      'Signature Seawalker ocean-floor walk (no diving skills needed)',
      'Banana Boat, Donut Boat, Canoe & Unlimited Pool Snorkeling',
      'Lembongan Tour: Devil’s Tears, Dream Beach & Yellow Bridge',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Lembongan – Sanur)',
      'Private AC Transport for Nusa Lembongan land tour + Driver/Guide',
      'Seawalker, Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Certified instructors, full Seawalker helmet gear, Buffet Lunch & Full Insurance',
    ],
    exclusions: DEFAULT_LEMBONGAN_EXCLUSIONS,
    itinerary: [
      {
        day: 1,
        title: 'Lembongan Sightseeing + Package C Watersports (with Seawalker)',
        description:
          '07:30 AM Sanur check-in • 08:00 AM Fast boat • 09:45 AM Devil’s Tears, Dream Beach, Yellow Bridge • 12:15 PM Buffet Lunch at Caspla Beach Club • 01:15 PM Seawalker, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_lembongan_d',
    title: '1D Watersports Tour Lembongan Packages D',
    group: 'Group 4 · 1D Watersport + Tour Lembongan',
    location: 'Nusa Lembongan & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1395000,
    publishChild: 1280000,
    netAdult: 1095000,
    netChild: 980000,
    minPax: 2,
    ageRange: '8–60 years old (Jet Ski & Seawalker minimum)',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_SNORKELING],
    description:
      'The ultimate all-inclusive Lembongan land & sea combo: BOTH Jet Ski and Seawalker plus Banana Boat, Donut Boat, Canoe, Unlimited Oceanic Pool Snorkeling, and the full Lembongan overland tour.',
    highlights: [
      'Full VIP Watersports: Jet Ski + Seawalker + Banana + Donut + Canoe',
      'Unlimited Oceanic Pool Snorkeling & Buffet Lunch',
      'Lembongan Land Tour: Devil’s Tears, Dream Beach & Yellow Bridge',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Lembongan – Sanur)',
      'Private AC Transport for Nusa Lembongan land tour + Driver/Guide',
      'Jet Ski, Seawalker, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling',
      'Certified instructors, gear, Buffet Lunch & Full Insurance',
    ],
    exclusions: DEFAULT_LEMBONGAN_EXCLUSIONS,
    itinerary: [
      {
        day: 1,
        title: 'Lembongan Sightseeing + Full Package D Watersports',
        description:
          '07:30 AM Sanur check-in • 08:00 AM Fast boat • 09:45 AM Devil’s Tears, Dream Beach, Yellow Bridge • 12:15 PM Buffet Lunch • 01:15 PM Jet Ski, Seawalker, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_lembongan_q',
    title: '1D Watersport Tour Lembongan Packages Q',
    group: 'Group 4 · 1D Watersport + Tour Lembongan',
    location: 'Nusa Lembongan & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1165000,
    publishChild: 1050000,
    netAdult: 865000,
    netChild: 750000,
    minPax: 2,
    ageRange: '3–65 years old (fit for island stairs)',
    featuredImage: IMG_LEMBONGAN,
    gallery: [IMG_LEMBONGAN, IMG_SNORKELING],
    description:
      'Relaxed budget-friendly Lembongan day package combining Devil’s Tears, Dream Beach, and Yellow Bridge sightseeing with shoreline Canoeing and Unlimited Oceanic Pool Snorkeling.',
    highlights: [
      'Lembongan Tour: Devil’s Tears, Dream Beach & Yellow Bridge',
      'Canoe shoreline paddle & Unlimited Oceanic Pool Snorkeling',
      'Private AC island transport + Buffet Lunch & Fast Boat',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Lembongan – Sanur)',
      'Private AC Transport for Nusa Lembongan land tour + Driver/Guide',
      'Canoe gear, life jacket & Unlimited Oceanic Pool Snorkeling',
      'Set Menu/Buffet Lunch & Mineral Water + Full Insurance',
    ],
    exclusions: DEFAULT_LEMBONGAN_EXCLUSIONS,
    itinerary: [
      {
        day: 1,
        title: 'Lembongan Sightseeing + Canoe & Snorkeling (Package Q)',
        description:
          '07:30 AM Sanur check-in • 08:00 AM Fast boat • 09:45 AM Devil’s Tears, Dream Beach, Yellow Bridge • 12:15 PM Lunch at Beach Club • 01:15 PM Canoe & Unlimited Oceanic Pool Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },

  // =========================================================================
  // GROUP 5: 1D NUSA PENIDA WATERSPORTS PACKAGES (L, M, N, O, P)
  // =========================================================================
  {
    id: 'caspla_tour_penida_ws_l',
    title: '1D Nusa Penida Watersports Packages L',
    group: 'Group 5 · 1D Nusa Penida Watersports',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 850000,
    publishChild: 760000,
    netAdult: 550000,
    netChild: 460000,
    minPax: 2,
    ageRange: '3–65 years old',
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING, IMG_WATERSPORTS],
    description:
      'Relaxing pure aquatic day trip at Caspla Bali Beach Club with Canoeing along the turquoise shore and Unlimited Oceanic Pool Snorkeling—ideal for travelers skipping long cliff drives.',
    highlights: [
      'Canoe paddle along Caspla Beach Club shoreline',
      'Unlimited Snorkeling at Caspla Oceanic Pool',
      'Round-trip Fast Boat & Indonesian Set Menu Lunch included',
    ],
    inclusions: [
      'Round-trip Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Direct transfer & full access to Caspla Bali Beach Club facilities',
      'Canoe rental, Unlimited Oceanic Pool Snorkeling & life jackets',
      'Indonesian Set Menu Lunch & Full Insurance Coverage',
    ],
    exclusions: [
      'Overland island tour to cliff viewpoints',
      ...DEFAULT_PENIDA_EXCLUSIONS,
    ],
    itinerary: [
      {
        day: 1,
        title: 'Caspla Beach Club Relaxation — Package L',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:00 AM Transfer to Caspla Beach Club • 10:00 AM Canoe & Unlimited Oceanic Pool Snorkeling • 12:30 PM Set Menu Lunch • 01:30 PM Beach Club pool & lounge free time • 04:00 PM Harbor check-in • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_penida_ws_m',
    title: '1D Nusa Penida Watersports Packages M',
    group: 'Group 5 · 1D Nusa Penida Watersports',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 990000,
    publishChild: 875000,
    netAdult: 690000,
    netChild: 575000,
    minPax: 2,
    ageRange: '5–65 years old (high-speed towable rides)',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_SNORKELING],
    description:
      'Action-packed multi-activity sea day trip at Caspla Bali Beach Club pairing Banana Boat and Donut Boat towable rides with Canoeing and Unlimited Oceanic Pool Snorkeling.',
    highlights: [
      'Banana Boat & Donut Boat thrilling towable rides',
      'Canoe shoreline session & Unlimited Oceanic Pool Snorkeling',
      'Round-trip Fast Boat, Beach Club access & Set Menu Lunch',
    ],
    inclusions: [
      'Round-trip Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Access to Caspla Bali Beach Club facilities & shuttle',
      'Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Safety gear, guides, Set Menu Lunch & Full Insurance Coverage',
    ],
    exclusions: [
      'Overland island tour to cliff viewpoints',
      ...DEFAULT_PENIDA_EXCLUSIONS,
    ],
    itinerary: [
      {
        day: 1,
        title: 'Beach Club Towables & Snorkeling — Package M',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:30 AM Briefing • 10:00 AM Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 12:30 PM Set Menu Lunch • 01:30 PM Pool & beach relaxation • 04:00 PM Harbor check-in • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_penida_ws_n',
    title: '1D Nusa Penida Watersports Packages N',
    group: 'Group 5 · 1D Nusa Penida Watersports',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1150000,
    publishChild: 1035000,
    netAdult: 850000,
    netChild: 735000,
    minPax: 2,
    ageRange: '8–65 years old (Jet Ski minimum)',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_LEMBONGAN],
    description:
      'Ultimate speed and splash day trip at Caspla Bali Beach Club combining a high-powered Jet Ski session with Banana Boat, Donut Boat, Canoe, and Unlimited Oceanic Pool Snorkeling.',
    highlights: [
      'Motorized Jet Ski ride across turquoise Penida waters',
      'Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Round-trip Fast Boat & Indonesian Set Menu Lunch included',
    ],
    inclusions: [
      'Round-trip Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Access to Caspla Bali Beach Club facilities',
      'Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Safety equipment, professional instructors, Lunch & Full Insurance',
    ],
    exclusions: [
      'Overland island tour to cliff viewpoints',
      ...DEFAULT_PENIDA_EXCLUSIONS,
    ],
    itinerary: [
      {
        day: 1,
        title: 'Jet Ski & Towables Day Trip — Package N',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:30 AM Gear & safety briefing • 10:00 AM Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 12:30 PM Set Menu Lunch • 01:30 PM Pool & lounge free time • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_penida_ws_o',
    title: '1D Nusa Penida Watersports Packages O',
    group: 'Group 5 · 1D Nusa Penida Watersports',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1150000,
    publishChild: 1035000,
    netAdult: 850000,
    netChild: 735000,
    minPax: 2,
    ageRange: '7–60 years old (Seawalker helmet requirements)',
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING, IMG_WATERSPORTS],
    description:
      'Underwater exploration package at Caspla Bali Beach Club featuring our signature Seawalker seabed walk—no diving certification needed—alongside Banana Boat, Donut Boat, Canoe, and Unlimited Snorkeling.',
    highlights: [
      'Signature Seawalker seabed walk surrounded by tropical fish',
      'Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Round-trip Fast Boat & Indonesian Set Menu Lunch included',
    ],
    inclusions: [
      'Round-trip Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Access to Caspla Bali Beach Club facilities',
      'Seawalker, Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Specialized Seawalker helmet gear, certified dive guides, Lunch & Insurance',
    ],
    exclusions: [
      'Overland island tour to cliff viewpoints',
      ...DEFAULT_PENIDA_EXCLUSIONS,
    ],
    itinerary: [
      {
        day: 1,
        title: 'Seawalker & Towables Day Trip — Package O',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:30 AM Gear & safety orientation • 10:00 AM Seawalker, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 12:30 PM Set Menu Lunch • 01:30 PM Beach Club relaxation • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_penida_ws_p',
    title: '1D Nusa Penida Watersports Package P',
    group: 'Group 5 · 1D Nusa Penida Watersports',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1200000,
    publishChild: 1085000,
    netAdult: 900000,
    netChild: 785000,
    minPax: 2,
    ageRange: '8–60 years old (Jet Ski & Seawalker requirements)',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_SNORKELING],
    description:
      'The ultimate all-access marine sports combo at Caspla Bali Beach Club: Seawalker, Jet Ski, Banana Boat, Donut Boat, Canoe, and Unlimited Oceanic Pool Snorkeling in a single non-stop day trip.',
    highlights: [
      'Complete Marine Access: Seawalker + Jet Ski + Banana + Donut + Canoe',
      'Unlimited Oceanic Pool Snorkeling & Beach Club Facilities',
      'Round-trip Fast Boat & Set Menu Lunch with Zero Compromises',
    ],
    inclusions: [
      'Round-trip Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Access to Caspla Bali Beach Club facilities',
      'Seawalker, Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling',
      'Certified dive & watersport instructors, Set Menu Lunch & Full Insurance',
    ],
    exclusions: [
      'Overland island tour to cliff viewpoints',
      ...DEFAULT_PENIDA_EXCLUSIONS,
    ],
    itinerary: [
      {
        day: 1,
        title: 'Ultimate Full-Access Watersports — Package P',
        description:
          '07:30 AM Sanur check-in • 08:00 AM Fast boat • 09:00 AM Direct Beach Club transfer • 10:00 AM Seawalker, Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 12:30 PM Set Menu Lunch • 01:30 PM Afternoon pool snorkeling & lounge • 04:30 PM Return Sanur.',
      },
    ],
  },

  // =========================================================================
  // GROUP 6: 1D WATERSPORT TOUR PENIDA PACKAGES (F, G, H, I, J)
  // =========================================================================
  {
    id: 'caspla_tour_penida_tour_ws_f',
    title: '1D Watersport Tour Penida Packages F',
    group: 'Group 6 · 1D Watersport + Tour Penida',
    location: 'Nusa Penida & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1220000,
    publishChild: 1005000,
    netAdult: 920000,
    netChild: 805000,
    minPax: 2,
    ageRange: '3–65 years old',
    featuredImage: IMG_PENIDA_WEST,
    gallery: [IMG_PENIDA_WEST, IMG_SNORKELING],
    description:
      'Value-focused 1-Day Nusa Penida Tour + Watersports combo pairing iconic island sightseeing with Canoeing and Unlimited Oceanic Pool Snorkeling at Caspla Bali Beach Club.',
    highlights: [
      'Nusa Penida iconic coastal tour with English-speaking driver',
      'Canoe shoreline paddle & Unlimited Oceanic Pool Snorkeling',
      'Return fast boat, island AC transport & set menu lunch',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Air-Conditioned Island Transport & English-Speaking Driver/Guide',
      'Canoe & Unlimited Snorkeling at Caspla Bali Oceanic Pool',
      'Indonesian Set Menu Lunch, Mineral Water & Full Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Nusa Penida Sightseeing + Canoe & Snorkeling (Package F)',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:15 AM Nusa Penida land tour highlights • 12:30 PM Lunch at Caspla Bali Beach Club • 01:30 PM Canoe & Unlimited Oceanic Pool Snorkeling • 04:00 PM Harbor check-in • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_penida_tour_ws_g',
    title: '1D Watersport Tour Penida Packages G',
    group: 'Group 6 · 1D Watersport + Tour Penida',
    location: 'Nusa Penida & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1250000,
    publishChild: 1035000,
    netAdult: 950000,
    netChild: 835000,
    minPax: 2,
    ageRange: '5–65 years old (towable watersports minimum)',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_PENIDA_WEST],
    description:
      'Combine iconic Nusa Penida cliff sightseeing with thrilling towable watersports (Banana Boat, Donut Boat), Canoeing, and Unlimited Oceanic Pool Snorkeling at Caspla Bali Beach Club.',
    highlights: [
      'Nusa Penida scenic tour + Caspla Beach Club access',
      'Banana Boat, Donut Boat, Canoe & Unlimited Pool Snorkeling',
      'Return fast boat, island transport & set menu lunch',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Air-Conditioned Island Transport & English-Speaking Driver/Guide',
      'Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Set Menu Lunch, Safety Gear, Mineral Water & Full Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Nusa Penida Sightseeing + Towable Watersports (Package G)',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:15 AM Nusa Penida land tour • 12:30 PM Lunch at Beach Club • 01:30 PM Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_penida_tour_ws_h',
    title: '1D Watersport Tour Penida Packages H',
    group: 'Group 6 · 1D Watersport + Tour Penida',
    location: 'Nusa Penida & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1425000,
    publishChild: 1310000,
    netAdult: 1125000,
    netChild: 1010000,
    minPax: 2,
    ageRange: '8–60 years old (Jet Ski safety age minimum)',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_PENIDA_EAST],
    description:
      'High-energy Nusa Penida Land Tour + Motorized Jet Ski combo with Banana Boat, Donut Boat, Canoe, and Unlimited Oceanic Pool Snorkeling at Caspla Bali Beach Club.',
    highlights: [
      'Nusa Penida Tour + High-Powered Jet Ski ocean session',
      'Banana Boat, Donut Boat, Canoe & Unlimited Pool Snorkeling',
      'Return fast boat, AC island transport & lunch included',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Air-Conditioned Island Transport & English-Speaking Driver/Guide',
      'Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Set Menu Lunch, Certified Instructors, Safety Gear & Full Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Nusa Penida Sightseeing + Jet Ski Watersports (Package H)',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:15 AM Nusa Penida sightseeing tour • 12:30 PM Lunch at Beach Club • 01:30 PM Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_penida_tour_ws_i',
    title: '1D Watersport Tour Penida Packages I',
    group: 'Group 6 · 1D Watersport + Tour Penida',
    location: 'Nusa Penida & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1425000,
    publishChild: 1310000,
    netAdult: 1125000,
    netChild: 1010000,
    minPax: 2,
    ageRange: '7–60 years old (Seawalker helmet requirements)',
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING, IMG_PENIDA_WEST],
    description:
      'Combine iconic Nusa Penida cliff views with our signature underwater Seawalker adventure plus Banana Boat, Donut Boat, Canoe, and Unlimited Oceanic Pool Snorkeling.',
    highlights: [
      'Nusa Penida Tour + Signature Seawalker underwater walk',
      'Banana Boat, Donut Boat, Canoe & Unlimited Pool Snorkeling',
      'Return fast boat, AC island transport & set menu lunch',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Air-Conditioned Island Transport & English-Speaking Driver/Guide',
      'Seawalker, Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Set Menu Lunch, Dive Guides, Helmet Gear & Full Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Nusa Penida Sightseeing + Seawalker Watersports (Package I)',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:15 AM Nusa Penida sightseeing tour • 12:30 PM Lunch at Beach Club • 01:30 PM Seawalker, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_penida_tour_ws_j',
    title: '1D Watersport Tour Penida Packages J',
    group: 'Group 6 · 1D Watersport + Tour Penida',
    location: 'Nusa Penida & Caspla Beach Club',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1625000,
    publishChild: 1510000,
    netAdult: 1325000,
    netChild: 1210000,
    minPax: 2,
    ageRange: '8–60 years old (Jet Ski & Seawalker requirements)',
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS, IMG_PENIDA_WEST, IMG_SNORKELING],
    description:
      'Our flagship 1-Day all-in Nusa Penida Package combining island sightseeing with the COMPLETE premium watersports suite: Seawalker + Jet Ski + Banana Boat + Donut Boat + Canoe + Unlimited Snorkeling.',
    highlights: [
      'Nusa Penida Tour + Full VIP Marine Watersports Suite',
      'Includes BOTH Seawalker & Jet Ski plus Banana Boat, Donut Boat & Canoe',
      'Unlimited Oceanic Pool Snorkeling, Fast Boat & Set Menu Lunch',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Air-Conditioned Island Transport & English-Speaking Driver/Guide',
      'Seawalker, Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Oceanic Pool Snorkeling',
      'Set Menu Lunch, All Instructors, Safety Equipment & Full Insurance',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Nusa Penida Sightseeing + Full VIP Watersports (Package J)',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:15 AM Nusa Penida sightseeing tour • 12:30 PM Lunch at Beach Club • 01:30 PM Seawalker, Jet Ski, Banana Boat, Donut Boat, Canoe & Unlimited Snorkeling • 04:00 PM Harbor • 04:30 PM Return Sanur.',
      },
    ],
  },

  // =========================================================================
  // GROUP 7: 1D SNORKELING SAFARI PENIDA
  // =========================================================================
  {
    id: 'caspla_tour_1d_snorkeling_safari',
    title: '1D Snorkeling Safari Penida',
    group: 'Group 7 · 1D Snorkeling Safari Penida',
    location: 'Manta Bay, Gamat Bay, Crystal Bay & Wall Point',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1105000,
    publishChild: 990000,
    netAdult: 805000,
    netChild: 690000,
    ageRange: '5–65 years old (comfortable in open sea)',
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING, IMG_LEMBONGAN],
    description:
      'Embark on an unforgettable 4-point marine safari around Nusa Penida’s premier reefs: swim with majestic Manta Rays at Manta Bay and explore Gamat Bay, Crystal Bay, and Wall Point.',
    highlights: [
      '4 Legendary Snorkeling Points: Manta Bay, Gamat Bay, Crystal Bay & Wall Point',
      'Private or shared snorkeling boat with experienced marine guides',
      'Complete mask, fins, life jacket & return Sanur Fast Boat + Lunch',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      '4-Point Snorkeling Safari Boat (Manta Bay, Gamat Bay, Crystal Bay, Wall Point)',
      'Full Snorkeling Equipment (Mask, Snorkel, Fins, Life Jacket) & Guides',
      'Harbor shuttle transfers, Indonesian Set Menu Lunch & Mineral Water',
      'Full Insurance Coverage',
    ],
    itinerary: [
      {
        day: 1,
        title: '4-Point Nusa Penida Marine Snorkeling Safari',
        description:
          '07:30 AM Check-in Sanur (Caspla Gate) • 08:00 AM Depart via Caspla Fast Boat • 09:00 AM Arrive Nusa Penida & transfer to snorkeling boat • 10:00 AM Snorkel Manta Bay, Gamat Bay, Crystal Bay & Wall Point • 01:00 PM Set Menu Lunch ashore • 04:00 PM Harbor check-in • 04:30 PM Return Sanur.',
      },
    ],
  },
  {
    id: 'caspla_tour_1d_snorkeling_safari_west',
    title: '1D Snorkeling Safari Tour West Penida',
    group: 'Group 7 · 1D Snorkeling Safari Penida',
    location: 'West Nusa Penida & 4-Point Marine Safari',
    duration: '1 Day (07:30 AM – 04:30 PM)',
    publishAdult: 1335000,
    publishChild: 1165000,
    netAdult: 1035000,
    netChild: 865000,
    ageRange: '5–65 years old (fit for cliff stairs & open water)',
    featuredImage: IMG_PENIDA_WEST,
    gallery: [IMG_PENIDA_WEST, IMG_SNORKELING],
    description:
      'Best of sea and land in one day: morning 4-Point Snorkeling Safari (Manta Bay, Gamat Bay, Crystal Bay, Wall Point) followed by West Nusa Penida’s iconic Kelingking Beach, Broken Beach, and Angel’s Billabong.',
    highlights: [
      'Morning 4-Point Snorkeling Safari (Manta Bay, Gamat Bay, Crystal Bay, Wall Point)',
      'Afternoon West Penida Land Tour: Kelingking Beach, Broken Beach & Angel’s Billabong',
      'Return Sanur Fast Boat, AC Island Transport & Set Menu Lunch included',
    ],
    inclusions: [
      'Return Fast Boat Tickets (Sanur – Nusa Penida – Sanur)',
      'Morning 4-Point Snorkeling Safari with boat, gear & marine guides',
      'Afternoon AC Transport + Driver/Guide for West Penida Land Tour',
      'Indonesian Set Menu Lunch, Mineral Water & Full Insurance Coverage',
    ],
    itinerary: [
      {
        day: 1,
        title: 'Morning Snorkeling Safari + Afternoon West Penida Tour',
        description:
          '07:30 AM Check-in Sanur • 08:00 AM Fast boat • 09:30 AM 4-Point Snorkeling Safari (Manta Bay, Gamat Bay, Crystal Bay, Wall Point) • 12:30 PM Indonesian Set Lunch • 01:45 PM West Penida tour (Kelingking Beach, Broken Beach, Angel’s Billabong) • 04:00 PM Harbor check-in • 04:30 PM Return Sanur.',
      },
    ],
  },
];

const PDF_ACTIVITIES_LIST: Array<Record<string, any>> = [
  {
    id: 'caspla_act_ufo_submarine',
    slug: 'ufo-submarine',
    title: 'UFO Submarine',
    subtitle: 'Additional Watersports Activity',
    description:
      'Signature Caspla Bali Beach Club underwater UFO Submarine ride allowing guests to experience marine views without full scuba certification.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '20–30 Mins',
    price: 2400000,
    regularPrice: 2400000,
    netPrice: 1680000,
    maxCapacity: 20,
    minAge: '7+',
    difficulty: 'Easy',
    timeSlots: ['09:30', '10:30', '11:30', '13:30', '14:30'],
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING],
    highlights: ['Underwater submarine experience', 'Full instructor guidance', 'No diving license needed'],
    inclusions: ['Certified Marine Instructor', 'Full Safety Equipment', 'Beach Club Locker & Shower Access', 'Insurance'],
    exclusions: ['Fast boat tickets from Sanur', 'Photos/Videos (optional)'],
    status: 'published',
  },
  {
    id: 'caspla_act_fun_diving_oceanic_pool',
    slug: 'fun-diving-at-caspla-oceanic-pool',
    title: 'Fun Diving at Caspla Oceanic Pool',
    subtitle: 'Additional Watersports Activity',
    description:
      'Guided introductory scuba fun dive inside the exclusive Caspla Bali Oceanic Pool among vibrant coral reefs and tropical fish.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '45 Mins',
    price: 1750000,
    regularPrice: 1750000,
    netPrice: 1225000,
    maxCapacity: 16,
    minAge: '10+',
    difficulty: 'Moderate',
    timeSlots: ['09:30', '11:00', '13:30', '15:00'],
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING],
    highlights: ['Complete scuba tank & regulator kit', 'Protected oceanic pool reef', 'Professional dive master'],
    inclusions: ['Complete Scuba Gear', 'Certified Dive Instructor', 'Briefing & Insurance'],
    exclusions: ['Fast boat tickets from Sanur'],
    status: 'published',
  },
  {
    id: 'caspla_act_seawalker',
    slug: 'seawalker',
    title: 'Seawalker',
    subtitle: 'Additional Watersports Activity',
    description:
      'Walk comfortably along the ocean floor breathing naturally inside a custom marine helmet while surrounded by tropical reef fish.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '30 Mins',
    price: 1575000,
    regularPrice: 1575000,
    netPrice: 1102500,
    maxCapacity: 24,
    minAge: '7–60 years old',
    difficulty: 'Easy',
    timeSlots: ['09:30', '10:30', '11:30', '13:30', '14:30'],
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING, IMG_WATERSPORTS],
    highlights: ['No swimming or diving skills required', 'Glasses/contacts friendly helmet', 'Fish feeding experience'],
    inclusions: ['Specialized Seawalker Marine Helmet', 'Certified Dive Guides', 'Safety Briefing & Insurance'],
    exclusions: ['Fast boat tickets from Sanur'],
    status: 'published',
  },
  {
    id: 'caspla_act_flyboard',
    slug: 'flyboard',
    title: 'Flyboard',
    subtitle: 'Additional Watersports Activity (Currently Unavailable)',
    description:
      'Hydro-flight jetpack water experience hovering above the ocean at Caspla Bali Beach Club. Currently marked Unavailable in V3.1 rate sheet.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '15–20 Mins',
    price: 1750000,
    regularPrice: 1750000,
    netPrice: 1225000,
    maxCapacity: 10,
    minAge: '12+',
    difficulty: 'Challenging',
    timeSlots: ['10:00', '11:30', '14:00'],
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS],
    highlights: ['Hydro-flight propulsion ride', 'Certified instructor control'],
    inclusions: ['Flyboard & Jet Ski Propulsion Unit', 'Helmet, Life Jacket & Instructor'],
    exclusions: ['Currently Unavailable — Draft status per V3.1 schedule'],
    status: 'draft',
  },
  {
    id: 'caspla_act_jetski',
    slug: 'jetski',
    title: 'Jetski',
    subtitle: 'Additional Watersports Activity',
    description:
      'High-octane ocean Jet Ski ride across the turquoise waters off Caspla Bali Beach Club in Nusa Penida.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '15 Mins',
    price: 875000,
    regularPrice: 875000,
    netPrice: 612500,
    maxCapacity: 20,
    minAge: '8–65 years old',
    difficulty: 'Moderate',
    timeSlots: ['09:30', '10:30', '11:30', '13:30', '14:30'],
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS],
    highlights: ['High-powered personal watercraft', 'Guided or solo ride options', 'Safety vest included'],
    inclusions: ['Jet Ski Unit & Fuel', 'Life Jacket & Safety Briefing', 'Instructor Escort'],
    exclusions: ['Fast boat tickets from Sanur'],
    status: 'published',
  },
  {
    id: 'caspla_act_flyfish',
    slug: 'flyfish',
    title: 'Flyfish',
    subtitle: 'Additional Watersports Activity',
    description:
      'Thrilling airborne inflatable boat ride towed behind a high-speed boat, lifting flyers up above the waves.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '15 Mins',
    price: 875000,
    regularPrice: 875000,
    netPrice: 612500,
    maxCapacity: 20,
    minAge: '10+',
    difficulty: 'Moderate',
    timeSlots: ['09:30', '10:30', '11:30', '13:30', '14:30'],
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS],
    highlights: ['Adrenaline-packed airborne towable ride', 'Speedboat & safety crew included'],
    inclusions: ['Flyfish Inflatable Ride & Speedboat', 'Life Jacket, Helmet & Insurance'],
    exclusions: ['Fast boat tickets from Sanur'],
    status: 'published',
  },
  {
    id: 'caspla_act_banana_boat',
    slug: 'banana-boat',
    title: 'Banana Boat',
    subtitle: 'Additional Watersports Activity',
    description:
      'Classic high-speed group inflatable banana boat ride splashing across the waves at Caspla Bali Beach Club.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '15 Mins',
    price: 525000,
    regularPrice: 525000,
    netPrice: 367500,
    maxCapacity: 40,
    minAge: '5+',
    difficulty: 'Easy',
    timeSlots: ['09:30', '10:30', '11:30', '13:30', '14:30'],
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS],
    highlights: ['Fun group splash ride', 'Ideal for families & friends'],
    inclusions: ['Banana Boat & Speedboat Tow', 'Life Jacket, Boat Crew & Insurance'],
    exclusions: ['Fast boat tickets from Sanur'],
    status: 'published',
  },
  {
    id: 'caspla_act_donut_boat',
    slug: 'donut-boat',
    title: 'Donut Boat',
    subtitle: 'Additional Watersports Activity',
    description:
      'Exhilarating spinning inflatable donut raft ride towed behind our speedboat off Nusa Penida.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '15 Mins',
    price: 525000,
    regularPrice: 525000,
    netPrice: 367500,
    maxCapacity: 40,
    minAge: '5+',
    difficulty: 'Easy',
    timeSlots: ['09:30', '10:30', '11:30', '13:30', '14:30'],
    featuredImage: IMG_WATERSPORTS,
    gallery: [IMG_WATERSPORTS],
    highlights: ['Exciting spinning raft ride', 'Safe & comfortable back support'],
    inclusions: ['Donut Raft & Speedboat Tow', 'Life Jacket, Boat Crew & Insurance'],
    exclusions: ['Fast boat tickets from Sanur'],
    status: 'published',
  },
  {
    id: 'caspla_act_snorkeling_oceanic_pool',
    slug: 'snorkeling-at-caspla-oceanic-pool',
    title: 'Snorkeling at Caspla Oceanic Pool',
    subtitle: 'Additional Watersports Activity',
    description:
      'Swim alongside colorful tropical fish and vibrant coral reefs in Caspla Bali Beach Club’s exclusive protected Oceanic Pool.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: 'Open Session (Unlimited Window)',
    price: 262500,
    regularPrice: 262500,
    netPrice: 183750,
    maxCapacity: 60,
    minAge: '3+',
    difficulty: 'Easy',
    timeSlots: ['09:00', '10:00', '11:30', '13:30', '15:00'],
    featuredImage: IMG_SNORKELING,
    gallery: [IMG_SNORKELING],
    highlights: ['Calm protected reef pool', 'Great for beginners & children', 'Mask, snorkel & vest included'],
    inclusions: ['Snorkeling Mask, Snorkel & Life Jacket', 'Oceanic Pool Access & Shower'],
    exclusions: ['Fast boat tickets from Sanur'],
    status: 'published',
  },
  {
    id: 'caspla_act_canoe',
    slug: 'canoe',
    title: 'Canoe',
    subtitle: 'Additional Watersports Activity',
    description:
      'Paddle along the calm turquoise shoreline of Caspla Bali Beach Club at your own leisurely pace.',
    location: 'Caspla Bali Beach Club, Nusa Penida',
    duration: '30–60 Mins',
    price: 262500,
    regularPrice: 262500,
    netPrice: 183750,
    maxCapacity: 30,
    minAge: '3+',
    difficulty: 'Easy',
    timeSlots: ['09:00', '10:00', '11:00', '13:30', '15:00'],
    featuredImage: IMG_LEMBONGAN,
    gallery: [IMG_LEMBONGAN],
    highlights: ['Scenic turquoise bay paddle', 'Life jackets & paddles included'],
    inclusions: ['Canoe & Paddle Rental', 'Life Jacket & Beach Club Access'],
    exclusions: ['Fast boat tickets from Sanur'],
    status: 'published',
  },
];

export const CASPLA_V31_PARSED_IMPORT: ParsedCatalogImport = {
  tours: PDF_TOURS_SPECS.map(buildTourRecord),
  activities: PDF_ACTIVITIES_LIST,
  meals: [],
  rentals: [],
  merchandise: [],
  totalCount: PDF_TOURS_SPECS.length + PDF_ACTIVITIES_LIST.length,
};

export const CASPLA_V31_CATALOG_BUNDLE: CatalogJsonBundle = {
  schema: 'caspla-catalog-v1',
  exportedAt: '2026-12-01T00:00:00.000Z',
  counts: {
    tours: CASPLA_V31_PARSED_IMPORT.tours.length,
    activities: CASPLA_V31_PARSED_IMPORT.activities.length,
    meals: 0,
    rentals: 0,
    merchandise: 0,
  },
  tours: CASPLA_V31_PARSED_IMPORT.tours,
  products: {
    activities: CASPLA_V31_PARSED_IMPORT.activities,
    meals: [],
    rentals: [],
    merchandise: [],
  },
};

export async function loadCasplaV31CatalogToFirestore(
  mode: 'upsert' | 'create_new' = 'upsert'
): Promise<CatalogImportResult> {
  const res = await importCatalogBundleToFirestore(CASPLA_V31_PARSED_IMPORT, mode);
  try {
    await setDoc(
      doc(db, 'settings', 'catalog_seed_v3_1'),
      {
        version: '3.1',
        toursCount: CASPLA_V31_PARSED_IMPORT.tours.length,
        activitiesCount: CASPLA_V31_PARSED_IMPORT.activities.length,
        created: res.created,
        updated: res.updated,
        syncedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/catalog_seed_v3_1');
  }
  return res;
}

/**
 * Automatically imports the official Caspla V3.1 catalog into Firestore once when
 * an authenticated admin opens the dashboard and `settings/catalog_seed_v3_1` is absent.
 */
export async function syncCasplaV31CatalogIfNeeded(): Promise<CatalogImportResult | null> {
  const seedRef = doc(db, 'settings', 'catalog_seed_v3_1');
  let seedSnap;
  try {
    seedSnap = await getDoc(seedRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'settings/catalog_seed_v3_1');
    return null;
  }

  if (seedSnap.exists()) {
    return null;
  }

  return await loadCasplaV31CatalogToFirestore('upsert');
}
