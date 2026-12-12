import React, { useState, useEffect, useMemo } from 'react';
import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  onSnapshot,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../../lib/firebase';
import {
  Tour,
  Activity,
  Meal,
  Rental,
  Merchandise,
  Category,
  TourType,
  LocationMeta,
  TourLabel,
  AddOn,
  TransportOption,
  ProductPackage,
  ProductInclusionItem,
  PricingTier,
  ImportantInfoSection,
  UserProfile,
} from '../../types';
import {
  Globe,
  Compass,
  Utensils,
  Bike,
  ShoppingBag,
  Plus,
  Edit2,
  Trash2,
  X,
  Loader2,
  Image as ImageIcon,
  Upload,
  Clock,
  Layers,
  Info,
  FileText,
  Check,
  Search,
  Copy,
  MapPin,
  Tag,
  HelpCircle,
  ArrowLeft,
  Download,
  Users,
} from 'lucide-react';
import { uploadImage } from '../../lib/imgbb';
import { formatPrice, getCurrencySymbol, cn } from '../../lib/utils';
import { canDirectDelete } from '../../lib/rbac';
import { logSystemEvent } from '../../lib/systemLogger';
import { DeleteRequestTarget } from './DeleteRequestModal';
import CatalogJsonModal from './CatalogJsonModal';
import RedeemableInclusionsEditor, {
  buildDefaultRedeemableFromPlain,
} from './RedeemableInclusionsEditor';

export type InventoryCategoryTab = 'tours' | 'activities' | 'meals' | 'rentals' | 'merchandise';

interface InventoryManagerProps {
  initialTab?: InventoryCategoryTab;
  autoCreateNew?: boolean;
  currentUserProfile?: UserProfile | null;
  onRequestDelete?: (target: DeleteRequestTarget) => void;
  tourSupplierFilter?: string | null;
  onClearSupplierFilter?: () => void;
  categories?: Category[];
  locations?: LocationMeta[];
  tourTypes?: TourType[];
  labels?: TourLabel[];
  globalAddOns?: AddOn[];
  globalTransports?: TransportOption[];
  suppliers?: UserProfile[];
}

type EditorSection = 'basic' | 'gallery' | 'description' | 'availability' | 'packages' | 'importantInfo';

const DEFAULT_TIME_PRESETS = [
  '07:00',
  '08:00',
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
  '16:00',
  '17:00',
  '18:00',
  '19:00',
  'Flexible / Open Hours',
];

const DIETARY_PRESETS = [
  'Halal',
  'Vegan',
  'Vegetarian',
  'Gluten-Free',
  'Dairy-Free',
  'Nut-Free',
  'Pork-Free',
  'Seafood-Free',
];

const SIZE_PRESETS = ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'One Size'];

function createDefaultPackage(category: InventoryCategoryTab, basePrice: number = 0): ProductPackage {
  const defaultUnit =
    category === 'rentals'
      ? 'per day'
      : category === 'merchandise'
      ? 'per item'
      : 'per person';
  return {
    id: `pkg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name:
      category === 'tours' || category === 'activities'
        ? 'Standard Package'
        : category === 'meals'
        ? 'Standard Set Menu'
        : category === 'rentals'
        ? 'Daily Rental'
        : 'Standard Edition',
    details: '',
    pricingMode: 'flat',
    flatAdultPrice: basePrice,
    flatChildPrice: basePrice,
    unitLabel: defaultUnit,
    inclusions: [],
    exclusions: [],
    tiers: [
      {
        minParticipants: 1,
        maxParticipants: 2,
        adultPrice: basePrice,
        childPrice: basePrice,
      },
      {
        minParticipants: 3,
        maxParticipants: 10,
        adultPrice: Math.round(basePrice * 0.9),
        childPrice: Math.round(basePrice * 0.9),
      },
    ],
  };
}

function createEmptyItem(category: InventoryCategoryTab): Record<string, any> {
  const base: Record<string, any> = {
    title: '',
    subtitle: '',
    slug: '',
    description: '',
    highlights: [],
    inclusions: [],
    redeemableItems: [],
    exclusions: [],
    featuredImage: '',
    gallery: [],
    timeSlots: category === 'meals' ? ['12:00', '18:30'] : ['09:00', '14:00'],
    maxCapacity: 20,
    slotCapacity: 10,
    price: 0,
    discountPrice: 0,
    cogsIDR: 0,
    packages: [createDefaultPackage(category, 0)],
    importantInfo: '',
    infoSections: [
      { title: 'What to Bring', content: [] },
      { title: 'Important Information', content: [] },
    ],
    faqs: [],
    status: 'published',
  };

  if (category === 'tours') {
    return {
      ...base,
      duration: '1 Day',
      location: 'Nusa Penida / Bali',
      locationMapUrl: '',
      meetingPoint: 'Sanur Harbor Gate A',
      categoryId: '',
      tourTypeId: '',
      locationId: '',
      addOnIds: [],
      transportIds: [],
      addOns: [],
      transports: [],
      supplierId: '',
      supplierName: '',
      itinerary: [],
      languages: ['English', 'Indonesian'],
      regularPrice: 0,
    };
  }

  if (category === 'activities') {
    return {
      ...base,
      duration: '2 Hours',
      location: 'Nusa Penida / Bali',
      locationMapUrl: '',
      meetingPoint: 'Caspla Beach Club Basecamp',
      difficulty: 'Easy',
      minAge: '6+ Years',
      safetyRequirements: 'Life jacket / safety helmet provided and mandatory.',
    };
  }

  if (category === 'meals') {
    return {
      ...base,
      mealType: 'Set Menu',
      dietaryTags: ['Halal'],
      diningTimes: ['12:00', '18:30'],
      venueZone: 'Beachfront Restaurant',
      seatingDuration: '90 Minutes',
      menuCourses: [],
      location: 'Caspla Beach Club',
    };
  }

  if (category === 'rentals') {
    return {
      ...base,
      rentalType: 'Scooter',
      billingUnit: 'day',
      dailyRate: 0,
      hourlyRate: 0,
      depositAmount: 0,
      stockCount: 10,
      sizesAvailable: [],
      requirements: 'Valid ID / Passport copy required at counter.',
      location: 'Sanur / Nusa Penida Pier',
    };
  }

  return {
    ...base,
    sku: `SKU-${Math.floor(1000 + Math.random() * 9000)}`,
    stockCount: 25,
    sizesAvailable: ['S', 'M', 'L', 'XL'],
    colorsAvailable: ['Black', 'White'],
    material: '100% Organic Cotton',
    fulfillmentMode: 'Venue Pickup',
  };
}

export default function InventoryManager({
  initialTab,
  autoCreateNew = false,
  currentUserProfile,
  onRequestDelete,
  tourSupplierFilter,
  onClearSupplierFilter,
  categories = [],
  locations = [],
  tourTypes = [],
  globalAddOns = [],
  globalTransports = [],
  suppliers = [],
}: InventoryManagerProps) {
  const [activeTab, setActiveTab] = useState<InventoryCategoryTab>(initialTab || 'tours');
  const [activeEditorSection, setActiveEditorSection] = useState<EditorSection>('basic');

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
      if (autoCreateNew) {
        setCurrentItem(createEmptyItem(initialTab));
        setActiveEditorSection('basic');
        setIsEditing(true);
      } else {
        setIsEditing(false);
      }
    }
  }, [initialTab, autoCreateNew]);

  const [tours, setTours] = useState<Tour[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [meals, setMeals] = useState<Meal[]>([]);
  const [rentals, setRentals] = useState<Rental[]>([]);
  const [merchandise, setMerchandise] = useState<Merchandise[]>([]);

  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'published' | 'draft'>('all');

  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [currentItem, setCurrentItem] = useState<Record<string, any> | null>(null);
  const [uploadingGallery, setUploadingGallery] = useState(false);
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [customTimeInput, setCustomTimeInput] = useState('');
  const [currencyTick, setCurrencyTick] = useState(0);
  const [jsonModalMode, setJsonModalMode] = useState<'export' | 'import' | null>(null);

  // Temporary inputs for list builders
  const [highlightInput, setHighlightInput] = useState('');
  const [inclusionInput, setInclusionInput] = useState('');
  const [exclusionInput, setExclusionInput] = useState('');
  const [courseInput, setCourseInput] = useState('');
  const [colorInput, setColorInput] = useState('');
  const [customDietaryInput, setCustomDietaryInput] = useState('');

  useEffect(() => {
    const handleCurr = () => setCurrencyTick((t) => t + 1);
    window.addEventListener('site-currency-changed', handleCurr);
    return () => window.removeEventListener('site-currency-changed', handleCurr);
  }, []);

  const currencySymbol = useMemo(() => getCurrencySymbol(), [currencyTick]);

  useEffect(() => {
    const isSupplier = currentUserProfile?.role === 'supplier';
    const unsubs = [
      onSnapshot(
        collection(db, 'tours'),
        (snap) => {
          const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Tour));
          setTours(
            isSupplier && currentUserProfile?.uid
              ? docs.filter((t) => t.supplierId === currentUserProfile.uid)
              : docs
          );
        },
        (err) => console.warn('[InventoryManager] tours listener warning:', err)
      ),
      onSnapshot(
        collection(db, 'activities'),
        (snap) => setActivities(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Activity))),
        (err) => console.warn('[InventoryManager] activities listener warning:', err)
      ),
      onSnapshot(
        collection(db, 'meals'),
        (snap) => setMeals(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Meal))),
        (err) => console.warn('[InventoryManager] meals listener warning:', err)
      ),
      onSnapshot(
        collection(db, 'rentals'),
        (snap) => setRentals(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Rental))),
        (err) => console.warn('[InventoryManager] rentals listener warning:', err)
      ),
      onSnapshot(
        collection(db, 'merchandise'),
        (snap) => setMerchandise(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Merchandise))),
        (err) => console.warn('[InventoryManager] merchandise listener warning:', err)
      ),
    ];
    setLoading(false);
    return () => unsubs.forEach((u) => u());
  }, [currentUserProfile?.role, currentUserProfile?.uid]);

  const categoryMeta = useMemo(() => {
    switch (activeTab) {
      case 'tours':
        return {
          singular: 'Tour',
          plural: 'Tours',
          description: 'Day tours, island hopping packages, inclusions with band redeem checkpoints & tiered rates.',
          icon: Globe,
        };
      case 'activities':
        return {
          singular: 'Activity',
          plural: 'Activities',
          description: 'Water sports, island excursions, guided adventures & venue attractions.',
          icon: Compass,
        };
      case 'meals':
        return {
          singular: 'Meal / Dining Package',
          plural: 'Meals & Dining',
          description: 'Set menus, beach club dining, buffets, dietary packages & table reservations.',
          icon: Utensils,
        };
      case 'rentals':
        return {
          singular: 'Rental / Vehicle',
          plural: 'Rentals & Fleet',
          description: 'Scooters, ATVs, surfboards, e-bikes, cars & water equipment with hourly/daily rates.',
          icon: Bike,
        };
      case 'merchandise':
        return {
          singular: 'Merchandise Item',
          plural: 'Merchandise',
          description: 'Apparel, souvenirs, gift packs & retail items with sizes, colors and SKU tracking.',
          icon: ShoppingBag,
        };
    }
  }, [activeTab]);

  const rawItemsList = useMemo(() => {
    switch (activeTab) {
      case 'tours':
        return tourSupplierFilter
          ? tours.filter((t) => t.supplierId === tourSupplierFilter)
          : tours;
      case 'activities':
        return activities;
      case 'meals':
        return meals;
      case 'rentals':
        return rentals;
      case 'merchandise':
        return merchandise;
    }
  }, [activeTab, tours, tourSupplierFilter, activities, meals, rentals, merchandise]);

  const filteredItems = useMemo(() => {
    return rawItemsList.filter((item: any) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const titleMatch = String(item.title || '').toLowerCase().includes(q);
        const descMatch = String(item.description || '').toLowerCase().includes(q);
        const locMatch = String(item.location || item.sku || item.rentalType || '').toLowerCase().includes(q);
        return titleMatch || descMatch || locMatch;
      }
      return true;
    });
  }, [rawItemsList, statusFilter, searchQuery]);

  const openEditorForNew = () => {
    setCurrentItem(createEmptyItem(activeTab));
    setActiveEditorSection('basic');
    setIsEditing(true);
  };

  const openEditorForItem = (item: any) => {
    const fallbackBase = Number(item.price ?? item.regularPrice ?? item.dailyRate ?? 0);
    const existingPackages: ProductPackage[] =
      Array.isArray(item.packages) && item.packages.length > 0
        ? item.packages.map((p: any, idx: number) => ({
            id: p.id || `pkg_${idx}`,
            name: p.name || 'Standard Package',
            details: p.details || '',
            pricingMode: p.pricingMode || (Array.isArray(p.tiers) && p.tiers.length > 1 ? 'tiered' : 'flat'),
            flatAdultPrice: Number(p.flatAdultPrice ?? p.tiers?.[0]?.adultPrice ?? fallbackBase),
            flatChildPrice: Number(p.flatChildPrice ?? p.tiers?.[0]?.childPrice ?? fallbackBase),
            unitLabel:
              p.unitLabel ||
              (activeTab === 'rentals' ? 'per day' : activeTab === 'merchandise' ? 'per item' : 'per person'),
            inclusions: Array.isArray(p.inclusions) ? p.inclusions : [],
            redeemableItems:
              Array.isArray(p.redeemableItems) && p.redeemableItems.length > 0
                ? p.redeemableItems
                : buildDefaultRedeemableFromPlain(p.inclusions),
            exclusions: Array.isArray(p.exclusions) ? p.exclusions : [],
            tiers:
              Array.isArray(p.tiers) && p.tiers.length > 0
                ? p.tiers
                : [
                    {
                      minParticipants: 1,
                      maxParticipants: 10,
                      adultPrice: fallbackBase,
                      childPrice: fallbackBase,
                    },
                  ],
          }))
        : [createDefaultPackage(activeTab, fallbackBase)];

    const existingInfoSections: ImportantInfoSection[] =
      Array.isArray(item.infoSections) && item.infoSections.length > 0
        ? item.infoSections
        : item.importantInfo
        ? [{ title: 'Important Information', content: String(item.importantInfo).split('\n').filter(Boolean) }]
        : [
            { title: 'What to Bring', content: [] },
            { title: 'Important Information', content: [] },
          ];

    setCurrentItem({
      ...createEmptyItem(activeTab),
      ...item,
      price: fallbackBase,
      regularPrice: Number(item.regularPrice ?? fallbackBase),
      addOnIds: Array.isArray(item.addOnIds)
        ? item.addOnIds
        : Array.isArray(item.addOns)
        ? item.addOns.map((a: any) => a.id).filter(Boolean)
        : [],
      transportIds: Array.isArray(item.transportIds)
        ? item.transportIds
        : Array.isArray(item.transports)
        ? item.transports.map((t: any) => t.id).filter(Boolean)
        : [],
      timeSlots:
        Array.isArray(item.timeSlots) && item.timeSlots.length > 0
          ? item.timeSlots
          : Array.isArray(item.diningTimes) && item.diningTimes.length > 0
          ? item.diningTimes
          : ['09:00', '14:00'],
      packages: existingPackages,
      infoSections: existingInfoSections,
      highlights: Array.isArray(item.highlights) ? item.highlights : [],
      inclusions: Array.isArray(item.inclusions) ? item.inclusions : [],
      redeemableItems:
        Array.isArray(item.redeemableItems) && item.redeemableItems.length > 0
          ? item.redeemableItems
          : buildDefaultRedeemableFromPlain(item.inclusions),
      exclusions: Array.isArray(item.exclusions) ? item.exclusions : [],
      faqs: Array.isArray(item.faqs) ? item.faqs : [],
    });
    setActiveEditorSection('basic');
    setIsEditing(true);
  };

  const handleDuplicateItem = async (item: any) => {
    const copy = { ...item };
    delete copy.id;
    copy.title = `${item.title} (Copy)`;
    copy.status = 'draft';
    copy.createdAt = serverTimestamp();
    copy.updatedAt = serverTimestamp();
    const ref = await addDoc(collection(db, activeTab), copy);
    logSystemEvent({
      category: 'catalog',
      action: 'Product Cloned',
      summary: `Cloned ${activeTab} item "${item.title}"`,
      targetCollection: activeTab,
      targetId: ref.id,
    });
  };

  const handleDelete = async (id: string, title?: string) => {
    if (!canDirectDelete(currentUserProfile?.role, currentUserProfile?.email)) {
      if (onRequestDelete) {
        onRequestDelete({
          targetCollection: activeTab,
          targetId: id,
          targetLabel: title || id,
        });
      } else {
        window.alert('Permission Required: Deleting products requires Manager or Boss approval.');
      }
      return;
    }

    if (window.confirm('Delete this item permanently?')) {
      await deleteDoc(doc(db, activeTab, id));
      logSystemEvent({
        category: 'catalog',
        action: 'Product Deleted',
        summary: `Deleted ${activeTab} item "${title || id}"`,
        targetCollection: activeTab,
        targetId: id,
      });
    }
  };

  // Compute lowest starting price across packages if packages have prices
  const deriveStartingPrice = (item: Record<string, any>): number => {
    const manualPrice = Number(item.price ?? item.regularPrice ?? item.dailyRate ?? 0);
    const pkgs: ProductPackage[] = Array.isArray(item.packages) ? item.packages : [];
    const candidatePrices: number[] = [];

    pkgs.forEach((p) => {
      if (p.pricingMode === 'flat' && Number(p.flatAdultPrice) > 0) {
        candidatePrices.push(Number(p.flatAdultPrice));
      } else if (Array.isArray(p.tiers)) {
        p.tiers.forEach((t) => {
          if (Number(t.adultPrice) > 0) candidatePrices.push(Number(t.adultPrice));
        });
      }
      if (Number(p.flatAdultPrice) > 0) candidatePrices.push(Number(p.flatAdultPrice));
    });

    if (candidatePrices.length > 0) {
      return Math.min(...candidatePrices);
    }
    return manualPrice;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentItem?.title?.trim() || isSaving) return;

    setIsSaving(true);
    try {
      const colName = activeTab;
      const galleryList =
        Array.isArray(currentItem.gallery) && currentItem.gallery.length > 0
          ? currentItem.gallery.filter(Boolean)
          : currentItem.featuredImage
          ? [currentItem.featuredImage]
          : [];
      const featured = currentItem.featuredImage || galleryList[0] || '';
      const computedPrice = deriveStartingPrice(currentItem);

      const normalizedPackages: ProductPackage[] = (currentItem.packages || []).map((pkg: ProductPackage) => {
        const flatAdult = Number(pkg.flatAdultPrice || computedPrice || 0);
        const flatChild = Number(pkg.flatChildPrice ?? flatAdult);
        const normalizedTiers: PricingTier[] =
          pkg.pricingMode === 'flat'
            ? [
                {
                  minParticipants: 1,
                  maxParticipants: 99,
                  adultPrice: flatAdult,
                  childPrice: flatChild,
                },
              ]
            : Array.isArray(pkg.tiers) && pkg.tiers.length > 0
            ? pkg.tiers.map((t) => ({
                minParticipants: Math.max(1, Number(t.minParticipants || 1)),
                maxParticipants: Math.max(1, Number(t.maxParticipants || 10)),
                adultPrice: Number(t.adultPrice || 0),
                childPrice: Number(t.childPrice ?? t.adultPrice ?? 0),
              }))
            : [
                {
                  minParticipants: 1,
                  maxParticipants: 99,
                  adultPrice: flatAdult,
                  childPrice: flatChild,
                },
              ];

        return {
          ...pkg,
          name: String(pkg.name || 'Standard Package').trim(),
          pricingMode: pkg.pricingMode || 'flat',
          flatAdultPrice: flatAdult,
          flatChildPrice: flatChild,
          tiers: normalizedTiers,
          inclusions: Array.isArray(pkg.inclusions) ? pkg.inclusions.filter(Boolean) : [],
          redeemableItems: Array.isArray(pkg.redeemableItems)
            ? pkg.redeemableItems.filter((r) => r && r.label && r.label.trim() !== '')
            : [],
          exclusions: Array.isArray(pkg.exclusions) ? pkg.exclusions.filter(Boolean) : [],
        };
      });

      const slug =
        String(currentItem.slug || '').trim() ||
        String(currentItem.title)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '');

      const timeSlots = Array.isArray(currentItem.timeSlots)
        ? currentItem.timeSlots.filter(Boolean)
        : [];

      const infoSections: ImportantInfoSection[] = Array.isArray(currentItem.infoSections)
        ? currentItem.infoSections.filter((s: ImportantInfoSection) => s.title.trim() || s.content.length > 0)
        : [];

      const compiledImportantInfo =
        currentItem.importantInfo ||
        infoSections
          .map((s) => `${s.title}:\n${s.content.map((c) => `• ${c}`).join('\n')}`)
          .join('\n\n');

      const selectedAddOnIds: string[] = Array.isArray(currentItem.addOnIds) ? currentItem.addOnIds : [];
      const selectedTransportIds: string[] = Array.isArray(currentItem.transportIds) ? currentItem.transportIds : [];
      const hydratedAddOns =
        globalAddOns.length > 0
          ? globalAddOns.filter((a) => selectedAddOnIds.includes(a.id))
          : Array.isArray(currentItem.addOns)
          ? currentItem.addOns
          : [];
      const hydratedTransports =
        globalTransports.length > 0
          ? globalTransports.filter((t) => selectedTransportIds.includes(t.id))
          : Array.isArray(currentItem.transports)
          ? currentItem.transports
          : [];

      const isSupplier = currentUserProfile?.role === 'supplier';
      const rawData: Record<string, any> = {
        ...currentItem,
        ...(colName === 'tours' && isSupplier && currentUserProfile
          ? {
              supplierId: currentUserProfile.uid,
              supplierName: currentUserProfile.companyName || currentUserProfile.displayName,
              supplierEmail: currentUserProfile.email,
            }
          : {}),
        ...(colName === 'tours'
          ? {
              addOnIds: selectedAddOnIds,
              addOns: hydratedAddOns,
              transportIds: selectedTransportIds,
              transports: hydratedTransports,
            }
          : {}),
        title: String(currentItem.title).trim(),
        subtitle: String(currentItem.subtitle || '').trim(),
        slug,
        description: currentItem.description || '',
        highlights: Array.isArray(currentItem.highlights) ? currentItem.highlights.filter(Boolean) : [],
        inclusions: Array.isArray(currentItem.inclusions) ? currentItem.inclusions.filter(Boolean) : [],
        redeemableItems: Array.isArray(currentItem.redeemableItems)
          ? (currentItem.redeemableItems as ProductInclusionItem[])
              .filter((r) => r && r.label && r.label.trim() !== '')
              .map((r, idx) => ({
                ...r,
                label: r.label.trim(),
                order: idx + 1,
              }))
          : [],
        exclusions: Array.isArray(currentItem.exclusions) ? currentItem.exclusions.filter(Boolean) : [],
        timeSlots,
        diningTimes: activeTab === 'meals' ? timeSlots : currentItem.diningTimes || timeSlots,
        price: computedPrice,
        regularPrice: computedPrice,
        discountPrice: Number(currentItem.discountPrice || 0),
        cogsIDR: Math.max(0, Number(currentItem.cogsIDR || 0)),
        dailyRate: Number(currentItem.dailyRate || computedPrice || 0),
        hourlyRate: Number(currentItem.hourlyRate || 0),
        depositAmount: Number(currentItem.depositAmount || 0),
        stockCount:
          currentItem.stockCount !== undefined && currentItem.stockCount !== null && currentItem.stockCount !== ''
            ? Math.max(0, Number(currentItem.stockCount))
            : Number(currentItem.maxCapacity ?? 20),
        maxCapacity: Number(currentItem.maxCapacity || currentItem.stockCount || 20),
        slotCapacity: Number(currentItem.slotCapacity || currentItem.maxCapacity || 10),
        featuredImage: featured,
        gallery: galleryList,
        packages: normalizedPackages,
        infoSections,
        importantInfo: compiledImportantInfo,
        faqs: Array.isArray(currentItem.faqs) ? currentItem.faqs : [],
        status: currentItem.status || 'published',
        updatedAt: serverTimestamp(),
      };

      const itemId = rawData.id;
      delete rawData.id;
      Object.keys(rawData).forEach((k) => {
        if (rawData[k] === undefined) delete rawData[k];
      });

      if (itemId) {
        await updateDoc(doc(db, colName, itemId), rawData);
        logSystemEvent({
          category: 'catalog',
          action: 'Product Updated',
          summary: `Updated ${colName} item "${rawData.title}"`,
          targetCollection: colName,
          targetId: itemId,
        });
      } else {
        rawData.createdAt = serverTimestamp();
        const createdRef = await addDoc(collection(db, colName), rawData);
        logSystemEvent({
          category: 'catalog',
          action: 'Product Created',
          summary: `Created ${colName} item "${rawData.title}"`,
          targetCollection: colName,
          targetId: createdRef.id,
        });
      }

      setIsEditing(false);
      setCurrentItem(null);
    } catch (err: any) {
      console.error('[InventoryManager] Save error:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleGalleryUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setUploadingGallery(true);
    try {
      const fileArray = Array.from(files) as File[];
      const newUrls = await Promise.all(fileArray.map((f) => uploadImage(f)));
      setCurrentItem((prev: any) => ({
        ...prev,
        featuredImage: prev?.featuredImage || newUrls[0] || '',
        gallery: [...(prev?.gallery || []), ...newUrls],
      }));
    } catch (err: any) {
      console.error('[InventoryManager] Gallery upload error:', err);
    } finally {
      setUploadingGallery(false);
      e.target.value = '';
    }
  };

  const handleAddImageUrl = () => {
    const url = imageUrlInput.trim();
    if (!url) return;
    setCurrentItem((prev: any) => ({
      ...prev,
      featuredImage: prev?.featuredImage || url,
      gallery: [...(prev?.gallery || []), url],
    }));
    setImageUrlInput('');
  };

  // Package helper functions
  const updatePackage = (index: number, patch: Partial<ProductPackage>) => {
    if (!currentItem) return;
    const next = [...(currentItem.packages || [])];
    next[index] = { ...next[index], ...patch };
    setCurrentItem({ ...currentItem, packages: next });
  };

  const addPackage = () => {
    if (!currentItem) return;
    const basePrice = Number(currentItem.price || currentItem.dailyRate || 0);
    setCurrentItem({
      ...currentItem,
      packages: [
        ...(currentItem.packages || []),
        {
          ...createDefaultPackage(activeTab, basePrice),
          name: `Package Option ${(currentItem.packages?.length || 0) + 1}`,
        },
      ],
    });
  };

  const removePackage = (index: number) => {
    if (!currentItem) return;
    const next = (currentItem.packages || []).filter((_: any, i: number) => i !== index);
    setCurrentItem({ ...currentItem, packages: next });
  };

  const addTierToPackage = (pkgIndex: number) => {
    if (!currentItem) return;
    const pkg: ProductPackage = currentItem.packages[pkgIndex];
    const lastTier = pkg.tiers?.[pkg.tiers.length - 1];
    const nextMin = lastTier ? Number(lastTier.maxParticipants) + 1 : 1;
    const nextMax = nextMin + 3;
    const nextPrice = lastTier ? Number(lastTier.adultPrice) : Number(pkg.flatAdultPrice || currentItem.price || 0);
    updatePackage(pkgIndex, {
      tiers: [
        ...(pkg.tiers || []),
        {
          minParticipants: nextMin,
          maxParticipants: nextMax,
          adultPrice: nextPrice,
          childPrice: nextPrice,
        },
      ],
    });
  };

  const updateTierInPackage = (pkgIndex: number, tierIndex: number, patch: Partial<PricingTier>) => {
    if (!currentItem) return;
    const pkg: ProductPackage = currentItem.packages[pkgIndex];
    const nextTiers = [...(pkg.tiers || [])];
    nextTiers[tierIndex] = { ...nextTiers[tierIndex], ...patch };
    updatePackage(pkgIndex, { tiers: nextTiers });
  };

  const removeTierFromPackage = (pkgIndex: number, tierIndex: number) => {
    if (!currentItem) return;
    const pkg: ProductPackage = currentItem.packages[pkgIndex];
    const nextTiers = (pkg.tiers || []).filter((_: any, i: number) => i !== tierIndex);
    updatePackage(pkgIndex, { tiers: nextTiers });
  };

  // Important Info section helpers
  const addInfoSection = (presetTitle?: string) => {
    if (!currentItem) return;
    setCurrentItem({
      ...currentItem,
      infoSections: [
        ...(currentItem.infoSections || []),
        { title: presetTitle || 'Additional Information', content: [''] },
      ],
    });
  };

  const updateInfoSectionTitle = (secIdx: number, title: string) => {
    if (!currentItem) return;
    const next = [...(currentItem.infoSections || [])];
    next[secIdx] = { ...next[secIdx], title };
    setCurrentItem({ ...currentItem, infoSections: next });
  };

  const addInfoBullet = (secIdx: number) => {
    if (!currentItem) return;
    const next = [...(currentItem.infoSections || [])];
    next[secIdx] = { ...next[secIdx], content: [...(next[secIdx].content || []), ''] };
    setCurrentItem({ ...currentItem, infoSections: next });
  };

  const updateInfoBullet = (secIdx: number, bulletIdx: number, val: string) => {
    if (!currentItem) return;
    const next = [...(currentItem.infoSections || [])];
    const bullets = [...(next[secIdx].content || [])];
    bullets[bulletIdx] = val;
    next[secIdx] = { ...next[secIdx], content: bullets };
    setCurrentItem({ ...currentItem, infoSections: next });
  };

  const removeInfoBullet = (secIdx: number, bulletIdx: number) => {
    if (!currentItem) return;
    const next = [...(currentItem.infoSections || [])];
    next[secIdx] = {
      ...next[secIdx],
      content: (next[secIdx].content || []).filter((_: any, i: number) => i !== bulletIdx),
    };
    setCurrentItem({ ...currentItem, infoSections: next });
  };

  const removeInfoSection = (secIdx: number) => {
    if (!currentItem) return;
    setCurrentItem({
      ...currentItem,
      infoSections: (currentItem.infoSections || []).filter((_: any, i: number) => i !== secIdx),
    });
  };

  // Render full-page minimalist Product Builder when isEditing is true
  if (isEditing && currentItem) {
    const editorSections: { id: EditorSection; label: string; icon: any; badge?: string | number }[] = [
      { id: 'basic', label: '1. Overview & Specs', icon: FileText },
      { id: 'gallery', label: '2. Gallery & Media', icon: ImageIcon, badge: currentItem.gallery?.length || 0 },
      { id: 'description', label: '3. Description & Inclusions', icon: Layers },
      { id: 'availability', label: '4. Time Availability', icon: Clock, badge: currentItem.timeSlots?.length || 0 },
      { id: 'packages', label: '5. Packages & Tiered Pricing', icon: Tag, badge: currentItem.packages?.length || 0 },
      { id: 'importantInfo', label: '6. Important Info & FAQs', icon: Info, badge: currentItem.infoSections?.length || 0 },
    ];

    return (
      <div className="space-y-6 pb-20">
        {/* Top Bar */}
        <div className="bg-white border border-slate-200 rounded-lg px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setIsEditing(false);
                setCurrentItem(null);
              }}
              className="p-2 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors cursor-pointer"
              title="Back to catalog"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  {categoryMeta.plural} Studio
                </span>
                <span className="text-slate-300">/</span>
                <span className="text-[11px] font-medium text-slate-600">
                  {currentItem.id ? 'Edit Product' : 'New Product'}
                </span>
              </div>
              <h2 className="text-lg font-semibold text-slate-900 tracking-tight">
                {currentItem.title?.trim() || `Untitled ${categoryMeta.singular}`}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <select
              value={currentItem.status || 'published'}
              onChange={(e) => setCurrentItem({ ...currentItem, status: e.target.value })}
              className="h-9 px-3 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:border-slate-900"
            >
              <option value="published">Status: Published</option>
              <option value="draft">Status: Draft</option>
            </select>
            <button
              type="button"
              onClick={() => {
                setIsEditing(false);
                setCurrentItem(null);
              }}
              className="h-9 px-3.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={isSaving || !currentItem.title?.trim()}
              className="h-9 px-4 rounded-md bg-primary text-white text-xs font-medium hover:bg-primary-hover disabled:opacity-50 flex items-center gap-2 transition-colors cursor-pointer"
            >
              {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              <span>{currentItem.id ? 'Save Changes' : `Publish ${categoryMeta.singular}`}</span>
            </button>
          </div>
        </div>

        {/* Workspace Layout: Left Section Navigation + Right Active Section Content */}
        <form onSubmit={handleSave} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Section Nav */}
          <div className="lg:col-span-3 bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-2.5 space-y-1 lg:sticky lg:top-20">
            {editorSections.map((sec) => {
              const Icon = sec.icon;
              const active = activeEditorSection === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => setActiveEditorSection(sec.id)}
                  className={cn(
                    'w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs transition-colors text-left cursor-pointer',
                    active
                      ? 'bg-brand-soft text-primary font-semibold'
                      : 'text-slate-600 font-medium hover:bg-slate-100/70 hover:text-slate-900'
                  )}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    <Icon className={cn('h-3.5 w-3.5 shrink-0', active ? 'text-primary' : 'text-slate-400')} />
                    <span className="truncate">{sec.label}</span>
                  </span>
                  {sec.badge !== undefined && (
                    <span
                      className={cn(
                        'text-[10px] tabular-nums px-1.5 py-0.5 rounded font-bold',
                        active ? 'bg-white text-primary' : 'bg-slate-100 text-slate-600'
                      )}
                    >
                      {sec.badge}
                    </span>
                  )}
                </button>
              );
            })}

            <div className="pt-3 mt-3 border-t border-[#EEF2F6] px-3 py-2 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Starting Rate Preview</div>
              <div className="text-base font-bold font-mono tabular-nums text-primary">
                {formatPrice(deriveStartingPrice(currentItem))}
              </div>
              <div className="text-[11px] text-slate-500">
                {currentItem.packages?.length || 0} package(s) · {currentItem.timeSlots?.length || 0} time slot(s)
              </div>
            </div>
          </div>

          {/* Main Section Panel */}
          <div className="lg:col-span-9 bg-white border border-[#EEF2F6] rounded-2xl p-6 space-y-6">
            {/* SECTION 1: BASIC & CATEGORY-SPECIFIC SPECS */}
            {activeEditorSection === 'basic' && (
              <div className="space-y-6">
                <div className="border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-semibold text-slate-900">Overview & Category Specifications</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Configure product identity, base display pricing, and {categoryMeta.singular.toLowerCase()} operational attributes.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="md:col-span-2 space-y-1.5">
                    <label className="text-xs font-medium text-slate-700">
                      {categoryMeta.singular} Title <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={currentItem.title || ''}
                      onChange={(e) => setCurrentItem({ ...currentItem, title: e.target.value })}
                      placeholder={
                        activeTab === 'tours'
                          ? 'e.g. 1 Day Nusa Penida Snorkeling & West Island Tour'
                          : activeTab === 'activities'
                          ? 'e.g. Jet Ski Island Safari & Manta Bay Snorkeling'
                          : activeTab === 'meals'
                          ? 'e.g. Beachfront Sunset Seafood Grill & Set Menu'
                          : activeTab === 'rentals'
                          ? 'e.g. Yamaha NMAX 155cc Island Scooter Rental'
                          : 'e.g. Caspla Bali Signature UV Rashguard'
                      }
                      className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-700">Subtitle / Short Tagline</label>
                    <input
                      type="text"
                      value={currentItem.subtitle || ''}
                      onChange={(e) => setCurrentItem({ ...currentItem, subtitle: e.target.value })}
                      placeholder="Brief highlight shown on cards & booking summary"
                      className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-700">URL Slug</label>
                    <input
                      type="text"
                      value={currentItem.slug || ''}
                      onChange={(e) => setCurrentItem({ ...currentItem, slug: e.target.value })}
                      placeholder="auto-generated-from-title"
                      className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono text-slate-700 focus:outline-none focus:border-slate-900"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-700">
                      Base Display Price ({currencySymbol})
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={currentItem.price ?? 0}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setCurrentItem({
                          ...currentItem,
                          price: val,
                          dailyRate: activeTab === 'rentals' ? val : currentItem.dailyRate,
                        });
                      }}
                      className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                    />
                    <p className="text-[11px] text-slate-400">
                      Automatically syncs with your lowest package rate if packages are configured.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-700">
                      Promotional / Discount Price ({currencySymbol}, Optional)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={currentItem.discountPrice ?? 0}
                      onChange={(e) => setCurrentItem({ ...currentItem, discountPrice: Number(e.target.value) })}
                      className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                    />
                  </div>

                  <div className="space-y-1.5 sm:col-span-2">
                    <label className="text-xs font-medium text-slate-700">
                      Unit Cost / COGS (IDR, Optional — Syncs to Accounting Gross Profit)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1000"
                      placeholder="e.g. 150000"
                      value={currentItem.cogsIDR ?? 0}
                      onChange={(e) =>
                        setCurrentItem({ ...currentItem, cogsIDR: Math.max(0, Number(e.target.value)) })
                      }
                      className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                    />
                    <p className="text-[11px] text-slate-400">
                      Direct operator, fuel, F&amp;B, or stock cost per unit used in Accounting P&amp;L and Product Unit Economics.
                    </p>
                  </div>
                </div>

                {/* TAILORED FIELDS PER CATEGORY */}
                {activeTab === 'tours' && (
                  <div className="pt-4 border-t border-slate-100 space-y-4">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Tour Route, Category & Logistics
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Duration</label>
                        <input
                          type="text"
                          value={currentItem.duration || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, duration: e.target.value })}
                          placeholder="e.g. 1 Day (07:30 - 17:00)"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      {categories.length > 0 && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-slate-700">Tour Category</label>
                          <select
                            value={currentItem.categoryId || ''}
                            onChange={(e) => setCurrentItem({ ...currentItem, categoryId: e.target.value })}
                            className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                          >
                            <option value="">Select Category</option>
                            {categories.map((c) => (
                              <option key={c.id} value={c.id}>{c.name}</option>
                            ))}
                          </select>
                        </div>
                      )}
                      {locations.length > 0 && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-slate-700">Island / Location Zone</label>
                          <select
                            value={currentItem.locationId || ''}
                            onChange={(e) => setCurrentItem({ ...currentItem, locationId: e.target.value })}
                            className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                          >
                            <option value="">Select Zone</option>
                            {locations.map((loc) => (
                              <option key={loc.id} value={loc.id}>{loc.name}</option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Location Display Text</label>
                        <input
                          type="text"
                          value={currentItem.location || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, location: e.target.value })}
                          placeholder="e.g. Sanur & Nusa Penida"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Meeting / Check-In Gate Point</label>
                        <input
                          type="text"
                          value={currentItem.meetingPoint || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, meetingPoint: e.target.value })}
                          placeholder="e.g. Sanur Harbor Gate A"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {tourTypes.length > 0 && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-slate-700">Tour Type</label>
                          <select
                            value={currentItem.tourTypeId || ''}
                            onChange={(e) => setCurrentItem({ ...currentItem, tourTypeId: e.target.value })}
                            className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                          >
                            <option value="">Select Type</option>
                            {tourTypes.map((tt) => (
                              <option key={tt.id} value={tt.id}>{tt.name}</option>
                            ))}
                          </select>
                        </div>
                      )}
                      {currentUserProfile?.role !== 'supplier' && suppliers.length > 0 && (
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium text-slate-700">Assigned Supplier (Optional)</label>
                          <select
                            value={currentItem.supplierId || ''}
                            onChange={(e) => {
                              const sup = suppliers.find((s) => s.uid === e.target.value);
                              setCurrentItem({
                                ...currentItem,
                                supplierId: sup?.uid || '',
                                supplierName: sup ? (sup.companyName || sup.displayName) : '',
                                supplierEmail: sup?.email || '',
                              });
                            }}
                            className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                          >
                            <option value="">Caspla Direct Tour</option>
                            {suppliers.map((sup) => (
                              <option key={sup.uid} value={sup.uid}>
                                {sup.companyName || sup.displayName} ({sup.email})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {activeTab === 'activities' && (
                  <div className="pt-4 border-t border-slate-100 space-y-4">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Activity Operational Details
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Duration</label>
                        <input
                          type="text"
                          value={currentItem.duration || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, duration: e.target.value })}
                          placeholder="e.g. 2 Hours / Half Day"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Difficulty Level</label>
                        <select
                          value={currentItem.difficulty || 'Easy'}
                          onChange={(e) => setCurrentItem({ ...currentItem, difficulty: e.target.value })}
                          className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        >
                          <option value="Easy">Easy (All Ages)</option>
                          <option value="Moderate">Moderate</option>
                          <option value="Challenging">Challenging / Adventure</option>
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Minimum Age</label>
                        <input
                          type="text"
                          value={currentItem.minAge || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, minAge: e.target.value })}
                          placeholder="e.g. 6+ Years"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Location / Venue</label>
                        <input
                          type="text"
                          value={currentItem.location || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, location: e.target.value })}
                          placeholder="e.g. Caspla Beach Club, Nusa Penida"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Meeting / Pickup Point</label>
                        <input
                          type="text"
                          value={currentItem.meetingPoint || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, meetingPoint: e.target.value })}
                          placeholder="e.g. Meet at Basecamp or Hotel Pickup"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-slate-700">Safety & Equipment Notes</label>
                      <input
                        type="text"
                        value={currentItem.safetyRequirements || ''}
                        onChange={(e) => setCurrentItem({ ...currentItem, safetyRequirements: e.target.value })}
                        placeholder="e.g. Certified instructor, life vest, and insurance included"
                        className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                      />
                    </div>
                  </div>
                )}

                {activeTab === 'meals' && (
                  <div className="pt-4 border-t border-slate-100 space-y-4">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Dining, Dietary & Menu Details
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Meal / Dining Type</label>
                        <select
                          value={currentItem.mealType || 'Set Menu'}
                          onChange={(e) => setCurrentItem({ ...currentItem, mealType: e.target.value })}
                          className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        >
                          <option value="Set Menu">Set Menu</option>
                          <option value="Buffet">Buffet</option>
                          <option value="À La Carte">À La Carte Voucher</option>
                          <option value="Floating Breakfast">Floating Breakfast</option>
                          <option value="Day Pass">Beach Club Day Pass + F&B Credit</option>
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Dining Venue / Seating Zone</label>
                        <input
                          type="text"
                          value={currentItem.venueZone || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, venueZone: e.target.value })}
                          placeholder="e.g. Oceanfront Deck / Infinity Pool Lounge"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Seating Duration</label>
                        <input
                          type="text"
                          value={currentItem.seatingDuration || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, seatingDuration: e.target.value })}
                          placeholder="e.g. 90 Minutes / All Day"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                    </div>

                    {/* Dietary Tags */}
                    <div className="space-y-2">
                      <label className="text-xs font-medium text-slate-700">Dietary Tags</label>
                      <div className="flex flex-wrap gap-1.5">
                        {DIETARY_PRESETS.map((tag) => {
                          const selected = (currentItem.dietaryTags || []).includes(tag);
                          return (
                            <button
                              key={tag}
                              type="button"
                              onClick={() => {
                                const cur = currentItem.dietaryTags || [];
                                const next = selected ? cur.filter((t: string) => t !== tag) : [...cur, tag];
                                setCurrentItem({ ...currentItem, dietaryTags: next });
                              }}
                              className={cn(
                                'px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer',
                                selected
                                  ? 'bg-primary text-white border-primary'
                                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                              )}
                            >
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex gap-2 max-w-sm pt-1">
                        <input
                          type="text"
                          value={customDietaryInput}
                          onChange={(e) => setCustomDietaryInput(e.target.value)}
                          placeholder="Add custom dietary tag..."
                          className="flex-1 h-8 px-2.5 rounded-md border border-slate-200 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (!customDietaryInput.trim()) return;
                            setCurrentItem({
                              ...currentItem,
                              dietaryTags: [...(currentItem.dietaryTags || []), customDietaryInput.trim()],
                            });
                            setCustomDietaryInput('');
                          }}
                          className="px-3 h-8 rounded-md bg-slate-100 text-slate-700 text-xs font-medium hover:bg-slate-200 cursor-pointer"
                        >
                          Add
                        </button>
                      </div>
                    </div>

                    {/* Menu Courses */}
                    <div className="space-y-2">
                      <label className="text-xs font-medium text-slate-700">Sample Menu / Courses Included</label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={courseInput}
                          onChange={(e) => setCourseInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              if (!courseInput.trim()) return;
                              setCurrentItem({
                                ...currentItem,
                                menuCourses: [...(currentItem.menuCourses || []), courseInput.trim()],
                              });
                              setCourseInput('');
                            }
                          }}
                          placeholder="e.g. Starter: Balinese Tuna Sambal Matah"
                          className="flex-1 h-9 px-3 rounded-md border border-slate-200 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (!courseInput.trim()) return;
                            setCurrentItem({
                              ...currentItem,
                              menuCourses: [...(currentItem.menuCourses || []), courseInput.trim()],
                            });
                            setCourseInput('');
                          }}
                          className="px-3 h-9 rounded-md bg-primary hover:bg-primary-hover text-white text-xs font-medium cursor-pointer transition-colors"
                        >
                          Add Dish
                        </button>
                      </div>
                      {(currentItem.menuCourses || []).length > 0 && (
                        <div className="space-y-1 pt-1">
                          {(currentItem.menuCourses || []).map((course: string, idx: number) => (
                            <div
                              key={idx}
                              className="flex items-center justify-between px-3 py-1.5 rounded border border-slate-200 bg-slate-50/50 text-xs text-slate-700"
                            >
                              <span>{course}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setCurrentItem({
                                    ...currentItem,
                                    menuCourses: currentItem.menuCourses.filter((_: any, i: number) => i !== idx),
                                  })
                                }
                                className="text-slate-400 hover:text-red-600"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {activeTab === 'rentals' && (
                  <div className="pt-4 border-t border-slate-100 space-y-4">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Rental Fleet, Billing Unit & Deposit
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Rental Category</label>
                        <select
                          value={currentItem.rentalType || 'Scooter'}
                          onChange={(e) => setCurrentItem({ ...currentItem, rentalType: e.target.value })}
                          className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        >
                          <option value="Scooter">Scooter / Motorbike</option>
                          <option value="ATV">ATV Quad Bike</option>
                          <option value="Car">Private Car / Buggy</option>
                          <option value="Surfboard">Surfboard / Paddleboard</option>
                          <option value="E-Bike">Electric Bike</option>
                          <option value="Equipment">Snorkeling / Camera / Beach Gear</option>
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Primary Billing Unit</label>
                        <select
                          value={currentItem.billingUnit || 'day'}
                          onChange={(e) => setCurrentItem({ ...currentItem, billingUnit: e.target.value })}
                          className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        >
                          <option value="day">Per Day (24 Hours)</option>
                          <option value="hour">Per Hour</option>
                          <option value="session">Per Session</option>
                        </select>
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Available Fleet / Stock</label>
                        <input
                          type="number"
                          min="0"
                          value={currentItem.stockCount ?? 10}
                          onChange={(e) =>
                            setCurrentItem({
                              ...currentItem,
                              stockCount: Number(e.target.value),
                              maxCapacity: Number(e.target.value),
                            })
                          }
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">
                          Daily Rate ({currencySymbol})
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={currentItem.dailyRate ?? currentItem.price ?? 0}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            setCurrentItem({ ...currentItem, dailyRate: v, price: v });
                          }}
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">
                          Hourly Rate ({currencySymbol}, Optional)
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={currentItem.hourlyRate ?? 0}
                          onChange={(e) => setCurrentItem({ ...currentItem, hourlyRate: Number(e.target.value) })}
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">
                          Refundable Security Deposit ({currencySymbol})
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={currentItem.depositAmount ?? 0}
                          onChange={(e) => setCurrentItem({ ...currentItem, depositAmount: Number(e.target.value) })}
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium text-slate-700">Rental Requirements & Handover Notes</label>
                      <input
                        type="text"
                        value={currentItem.requirements || ''}
                        onChange={(e) => setCurrentItem({ ...currentItem, requirements: e.target.value })}
                        placeholder="e.g. Includes 2 SNI helmets, phone mount, and rain poncho."
                        className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                      />
                    </div>
                  </div>
                )}

                {activeTab === 'merchandise' && (
                  <div className="pt-4 border-t border-slate-100 space-y-4">
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      Merchandise SKU, Variants & Fulfillment
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">SKU Code</label>
                        <input
                          type="text"
                          value={currentItem.sku || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, sku: e.target.value })}
                          placeholder="SKU-001"
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Inventory Stock Count</label>
                        <input
                          type="number"
                          min="0"
                          value={currentItem.stockCount ?? 25}
                          onChange={(e) =>
                            setCurrentItem({
                              ...currentItem,
                              stockCount: Number(e.target.value),
                              maxCapacity: Number(e.target.value),
                            })
                          }
                          className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Fulfillment Mode</label>
                        <select
                          value={currentItem.fulfillmentMode || 'Venue Pickup'}
                          onChange={(e) => setCurrentItem({ ...currentItem, fulfillmentMode: e.target.value })}
                          className="w-full h-10 px-3 rounded-md border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                        >
                          <option value="Venue Pickup">Venue Counter Pickup</option>
                          <option value="Hotel Delivery">Local Bali Hotel Delivery</option>
                          <option value="Both">Venue Pickup or Hotel Delivery</option>
                        </select>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="text-xs font-medium text-slate-700">Available Sizes</label>
                      <div className="flex flex-wrap gap-1.5">
                        {SIZE_PRESETS.map((sz) => {
                          const selected = (currentItem.sizesAvailable || []).includes(sz);
                          return (
                            <button
                              key={sz}
                              type="button"
                              onClick={() => {
                                const cur = currentItem.sizesAvailable || [];
                                const next = selected ? cur.filter((s: string) => s !== sz) : [...cur, sz];
                                setCurrentItem({ ...currentItem, sizesAvailable: next });
                              }}
                              className={cn(
                                'px-3 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer',
                                selected
                                  ? 'bg-primary text-white border-primary'
                                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                              )}
                            >
                              {sz}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Colors Available</label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={colorInput}
                            onChange={(e) => setColorInput(e.target.value)}
                            placeholder="e.g. Ocean Navy"
                            className="flex-1 h-9 px-3 rounded-md border border-slate-200 text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              if (!colorInput.trim()) return;
                              setCurrentItem({
                                ...currentItem,
                                colorsAvailable: [...(currentItem.colorsAvailable || []), colorInput.trim()],
                              });
                              setColorInput('');
                            }}
                            className="px-3 h-9 rounded-md bg-primary hover:bg-primary-hover text-white text-xs font-medium cursor-pointer transition-colors"
                          >
                            Add
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {(currentItem.colorsAvailable || []).map((clr: string, idx: number) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-xs"
                            >
                              {clr}
                              <button
                                type="button"
                                onClick={() =>
                                  setCurrentItem({
                                    ...currentItem,
                                    colorsAvailable: currentItem.colorsAvailable.filter(
                                      (_: any, i: number) => i !== idx
                                    ),
                                  })
                                }
                                className="text-slate-400 hover:text-red-600"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="text-xs font-medium text-slate-700">Material & Specifications</label>
                        <input
                          type="text"
                          value={currentItem.material || ''}
                          onChange={(e) => setCurrentItem({ ...currentItem, material: e.target.value })}
                          placeholder="e.g. UPF 50+ Breathable Recycled Polyester"
                          className="w-full h-9 px-3 rounded-md border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* SECTION 2: GALLERY & MEDIA */}
            {activeEditorSection === 'gallery' && (
              <div className="space-y-6">
                <div className="border-b border-slate-100 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Product Gallery & Cover Media</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Upload high-resolution photos or paste image URLs. Click any image to set it as the primary cover.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-primary text-white text-xs font-medium hover:bg-primary-hover cursor-pointer shrink-0 transition-colors">
                    {uploadingGallery ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                    <span>{uploadingGallery ? 'Uploading...' : 'Upload Images'}</span>
                    <input
                      type="file"
                      multiple
                      accept="image/*"
                      onChange={handleGalleryUpload}
                      className="hidden"
                      disabled={uploadingGallery}
                    />
                  </label>
                </div>

                {/* Direct URL input */}
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={imageUrlInput}
                    onChange={(e) => setImageUrlInput(e.target.value)}
                    placeholder="Or paste direct image URL (https://...)"
                    className="flex-1 h-9 px-3 rounded-md border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-slate-900"
                  />
                  <button
                    type="button"
                    onClick={handleAddImageUrl}
                    className="px-3.5 h-9 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    Add URL
                  </button>
                </div>

                {/* Gallery Grid */}
                {(currentItem.gallery || []).length === 0 ? (
                  <div className="border border-dashed border-slate-200 rounded-lg p-12 text-center space-y-2">
                    <ImageIcon className="h-8 w-8 text-slate-300 mx-auto" />
                    <p className="text-xs font-medium text-slate-600">No gallery photos added yet</p>
                    <p className="text-[11px] text-slate-400">
                      Upload photos or add image URLs to showcase this {categoryMeta.singular.toLowerCase()} on the booking page.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {(currentItem.gallery || []).map((url: string, idx: number) => {
                      const isFeatured = currentItem.featuredImage === url || (!currentItem.featuredImage && idx === 0);
                      return (
                        <div
                          key={idx}
                          className={cn(
                            'group relative aspect-[4/3] rounded-md overflow-hidden border bg-slate-100',
                            isFeatured ? 'border-primary ring-2 ring-primary/15' : 'border-slate-200'
                          )}
                        >
                          <img src={url} alt="" className="w-full h-full object-cover" />
                          {isFeatured && (
                            <span className="absolute top-2 left-2 px-2 py-0.5 rounded bg-primary text-white text-[10px] font-medium">
                              Cover
                            </span>
                          )}
                          <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/70 via-black/30 to-transparent opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-between">
                            {!isFeatured ? (
                              <button
                                type="button"
                                onClick={() => setCurrentItem({ ...currentItem, featuredImage: url })}
                                className="text-[10px] font-medium text-white bg-white/20 backdrop-blur-xs px-2 py-0.5 rounded hover:bg-white/30 cursor-pointer"
                              >
                                Set Cover
                              </button>
                            ) : (
                              <span />
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const nextGallery = currentItem.gallery.filter((_: any, i: number) => i !== idx);
                                const nextFeatured =
                                  currentItem.featuredImage === url ? nextGallery[0] || '' : currentItem.featuredImage;
                                setCurrentItem({
                                  ...currentItem,
                                  gallery: nextGallery,
                                  featuredImage: nextFeatured,
                                });
                              }}
                              className="p-1 rounded bg-red-600/90 text-white hover:bg-red-600 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* SECTION 3: DESCRIPTION, HIGHLIGHTS & INCLUSIONS */}
            {activeEditorSection === 'description' && (
              <div className="space-y-6">
                <div className="border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-semibold text-slate-900">Description, Highlights & Inclusions</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Write a clear description and list key highlights, what is included, and what is excluded.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-700">Detailed Description</label>
                  <textarea
                    rows={5}
                    value={currentItem.description || ''}
                    onChange={(e) => setCurrentItem({ ...currentItem, description: e.target.value })}
                    placeholder="Describe the experience, itinerary flow, dining atmosphere, or equipment specs..."
                    className="w-full p-3 rounded-md border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-slate-900"
                  />
                </div>

                {/* Highlights */}
                <div className="space-y-2">
                  <label className="text-xs font-medium text-slate-700">Key Highlights</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={highlightInput}
                      onChange={(e) => setHighlightInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (!highlightInput.trim()) return;
                          setCurrentItem({
                            ...currentItem,
                            highlights: [...(currentItem.highlights || []), highlightInput.trim()],
                          });
                          setHighlightInput('');
                        }
                      }}
                      placeholder="e.g. Guided 45-minute ride along Crystal Bay cliffs"
                      className="flex-1 h-9 px-3 rounded-md border border-slate-200 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!highlightInput.trim()) return;
                        setCurrentItem({
                          ...currentItem,
                          highlights: [...(currentItem.highlights || []), highlightInput.trim()],
                        });
                        setHighlightInput('');
                      }}
                      className="px-3.5 h-9 rounded-md bg-primary hover:bg-primary-hover text-white text-xs font-medium cursor-pointer transition-colors"
                    >
                      Add Highlight
                    </button>
                  </div>
                  {(currentItem.highlights || []).length > 0 && (
                    <div className="space-y-1 pt-1">
                      {(currentItem.highlights || []).map((hl: string, idx: number) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between px-3 py-1.5 rounded border border-slate-200 bg-slate-50/50 text-xs text-slate-700"
                        >
                          <span>• {hl}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setCurrentItem({
                                ...currentItem,
                                highlights: currentItem.highlights.filter((_: any, i: number) => i !== idx),
                              })
                            }
                            className="text-slate-400 hover:text-red-600"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Inclusions & Exclusions */}
                <div className="space-y-6 pt-2 border-t border-slate-100">
                  <RedeemableInclusionsEditor
                    items={currentItem.redeemableItems}
                    plainInclusions={currentItem.inclusions}
                    onChange={(nextItems, nextPlain) =>
                      setCurrentItem((prev: Record<string, any>) => ({
                        ...prev,
                        redeemableItems: nextItems,
                        inclusions: nextPlain,
                      }))
                    }
                    title="What Is Included & Band Redeem Checkpoints"
                    subtitle="Mark checkpoints (e.g. Gate Check-In, Activity, Equipment Rental) as Redeem on Band so Field staff scan & redeem them in order."
                  />

                  <div className="space-y-2">
                    <label className="text-xs font-medium text-slate-700">Exclusions (Not Included)</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={exclusionInput}
                        onChange={(e) => setExclusionInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (!exclusionInput.trim()) return;
                            setCurrentItem({
                              ...currentItem,
                              exclusions: [...(currentItem.exclusions || []), exclusionInput.trim()],
                            });
                            setExclusionInput('');
                          }
                        }}
                        placeholder="e.g. Personal expenses, gratuities"
                        className="flex-1 h-9 px-3 rounded-md border border-slate-200 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (!exclusionInput.trim()) return;
                          setCurrentItem({
                            ...currentItem,
                            exclusions: [...(currentItem.exclusions || []), exclusionInput.trim()],
                          });
                          setExclusionInput('');
                        }}
                        className="px-3 h-9 rounded-md border border-slate-200 bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
                      >
                        Add
                      </button>
                    </div>
                    <div className="space-y-1">
                      {(currentItem.exclusions || []).map((exc: string, idx: number) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between px-2.5 py-1.5 rounded border border-slate-200 text-xs text-slate-600"
                        >
                          <span className="truncate">✕ {exc}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setCurrentItem({
                                ...currentItem,
                                exclusions: currentItem.exclusions.filter((_: any, i: number) => i !== idx),
                              })
                            }
                            className="text-slate-400 hover:text-red-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* SECTION 4: TIME AVAILABILITY & CAPACITY */}
            {activeEditorSection === 'availability' && (
              <div className="space-y-6">
                <div className="border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-semibold text-slate-900">Time Availability & Capacity</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Select available departure, dining, or pickup time slots and maximum capacity per slot/day.
                  </p>
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-medium text-slate-700">Available Time Slots</label>
                  <div className="flex flex-wrap gap-1.5">
                    {DEFAULT_TIME_PRESETS.map((slot) => {
                      const active = (currentItem.timeSlots || []).includes(slot);
                      return (
                        <button
                          key={slot}
                          type="button"
                          onClick={() => {
                            const cur = currentItem.timeSlots || [];
                            const next = active ? cur.filter((s: string) => s !== slot) : [...cur, slot];
                            setCurrentItem({ ...currentItem, timeSlots: next });
                          }}
                          className={cn(
                            'px-2.5 py-1.5 rounded-md text-xs tabular-nums border transition-colors cursor-pointer',
                            active
                              ? 'bg-primary text-white border-primary'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          )}
                        >
                          {slot}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex gap-2 max-w-sm pt-2">
                    <input
                      type="text"
                      value={customTimeInput}
                      onChange={(e) => setCustomTimeInput(e.target.value)}
                      placeholder="Add custom slot (e.g. 09:30 or Sunset 17:30)"
                      className="flex-1 h-9 px-3 rounded-md border border-slate-200 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (!customTimeInput.trim()) return;
                        setCurrentItem({
                          ...currentItem,
                          timeSlots: [...(currentItem.timeSlots || []), customTimeInput.trim()],
                        });
                        setCustomTimeInput('');
                      }}
                      className="px-3.5 h-9 rounded-md bg-primary hover:bg-primary-hover text-white text-xs font-medium cursor-pointer transition-colors"
                    >
                      Add Slot
                    </button>
                  </div>

                  {(currentItem.timeSlots || []).length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-2">
                      {(currentItem.timeSlots || []).map((slot: string, i: number) => (
                        <span
                          key={i}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-slate-100 text-slate-800 text-xs font-mono"
                        >
                          <Clock className="h-3 w-3 text-slate-500" />
                          {slot}
                          <button
                            type="button"
                            onClick={() =>
                              setCurrentItem({
                                ...currentItem,
                                timeSlots: currentItem.timeSlots.filter((_: any, idx: number) => idx !== i),
                              })
                            }
                            className="text-slate-400 hover:text-red-600"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-slate-100">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-700">Daily Maximum Capacity / Units</label>
                    <input
                      type="number"
                      min="1"
                      value={currentItem.maxCapacity ?? 20}
                      onChange={(e) =>
                        setCurrentItem({
                          ...currentItem,
                          maxCapacity: Number(e.target.value),
                          stockCount: Number(e.target.value),
                        })
                      }
                      className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-slate-700">Max Capacity Per Time Slot</label>
                    <input
                      type="number"
                      min="1"
                      value={currentItem.slotCapacity ?? 10}
                      onChange={(e) => setCurrentItem({ ...currentItem, slotCapacity: Number(e.target.value) })}
                      className="w-full h-10 px-3 rounded-md border border-slate-200 text-sm font-mono tabular-nums text-slate-900 focus:outline-none focus:border-slate-900"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* SECTION 5: PACKAGES / TYPES WITH TIERED OR NON-TIERED PRICING */}
            {activeEditorSection === 'packages' && (
              <div className="space-y-6">
                <div className="border-b border-slate-100 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Packages / Types & Pricing (Tiered or Flat Rate)
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Create multiple package options (e.g., Solo vs Tandem, Set Menu A vs VIP, Hourly vs Daily). Each package supports either Flat Rate or Pax Volume Tiered brackets.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addPackage}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-primary text-white text-xs font-medium hover:bg-primary-hover cursor-pointer shrink-0 transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Package / Type</span>
                  </button>
                </div>

                <div className="space-y-4">
                  {(currentItem.packages || []).map((pkg: ProductPackage, pkgIdx: number) => {
                    const isTiered = pkg.pricingMode === 'tiered';
                    return (
                      <div
                        key={pkg.id || pkgIdx}
                        className="border border-slate-200 rounded-lg p-4 space-y-4 bg-slate-50/30"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200/80">
                          <div className="flex items-center gap-2.5 flex-1">
                            <span className="h-6 w-6 rounded bg-primary text-white text-xs tabular-nums font-semibold flex items-center justify-center shrink-0">
                              {pkgIdx + 1}
                            </span>
                            <input
                              type="text"
                              value={pkg.name || ''}
                              onChange={(e) => updatePackage(pkgIdx, { name: e.target.value })}
                              placeholder="Package Name (e.g. Solo Rider / VIP Set Menu / 24h Rental)"
                              className="flex-1 h-9 px-3 rounded-md border border-slate-200 bg-white text-sm font-medium text-slate-900 focus:outline-none focus:border-primary"
                            />
                          </div>

                          <div className="flex items-center gap-2">
                            {/* Pricing Mode Switcher */}
                            <div className="inline-flex rounded-md border border-slate-200 bg-white p-0.5">
                              <button
                                type="button"
                                onClick={() => updatePackage(pkgIdx, { pricingMode: 'flat' })}
                                className={cn(
                                  'px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer',
                                  !isTiered ? 'bg-primary text-white' : 'text-slate-600 hover:text-slate-900'
                                )}
                              >
                                Non-Tiered (Flat)
                              </button>
                              <button
                                type="button"
                                onClick={() => updatePackage(pkgIdx, { pricingMode: 'tiered' })}
                                className={cn(
                                  'px-2.5 py-1 rounded text-xs font-medium transition-colors cursor-pointer',
                                  isTiered ? 'bg-primary text-white' : 'text-slate-600 hover:text-slate-900'
                                )}
                              >
                                Tiered (Volume Brackets)
                              </button>
                            </div>

                            {(currentItem.packages || []).length > 1 && (
                              <button
                                type="button"
                                onClick={() => removePackage(pkgIdx)}
                                className="p-2 rounded-md border border-slate-200 bg-white text-slate-400 hover:text-red-600 hover:border-red-200 cursor-pointer"
                                title="Remove package"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div className="sm:col-span-2 space-y-1">
                            <label className="text-[11px] font-medium text-slate-600">
                              Package Subtitle / Included Details
                            </label>
                            <input
                              type="text"
                              value={pkg.details || ''}
                              onChange={(e) => updatePackage(pkgIdx, { details: e.target.value })}
                              placeholder="e.g. Includes welcome drink, equipment, insurance & instructor"
                              className="w-full h-9 px-3 rounded-md border border-slate-200 bg-white text-xs text-slate-800"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-slate-600">Billing Unit Label</label>
                            <select
                              value={pkg.unitLabel || 'per person'}
                              onChange={(e) => updatePackage(pkgIdx, { unitLabel: e.target.value })}
                              className="w-full h-9 px-3 rounded-md border border-slate-200 bg-white text-xs text-slate-800"
                            >
                              <option value="per person">Per Person</option>
                              <option value="per couple">Per Couple (2 Pax)</option>
                              <option value="per group">Per Group / Private</option>
                              <option value="per day">Per Day</option>
                              <option value="per hour">Per Hour</option>
                              <option value="per item">Per Item / Unit</option>
                            </select>
                          </div>
                        </div>

                        {/* NON-TIERED (FLAT RATE) FIELDS */}
                        {!isTiered ? (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                            <div className="space-y-1">
                              <label className="text-[11px] font-medium text-slate-600">
                                Adult / Standard Unit Rate ({currencySymbol})
                              </label>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={pkg.flatAdultPrice ?? 0}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  updatePackage(pkgIdx, {
                                    flatAdultPrice: val,
                                    tiers: [
                                      {
                                        minParticipants: 1,
                                        maxParticipants: 99,
                                        adultPrice: val,
                                        childPrice: Number(pkg.flatChildPrice ?? val),
                                      },
                                    ],
                                  });
                                }}
                                className="w-full h-9 px-3 rounded-md border border-slate-200 bg-white text-xs font-mono tabular-nums text-slate-900"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[11px] font-medium text-slate-600">
                                Child Rate ({currencySymbol}, Optional)
                              </label>
                              <input
                                type="number"
                                min="0"
                                step="any"
                                value={pkg.flatChildPrice ?? pkg.flatAdultPrice ?? 0}
                                onChange={(e) => {
                                  const val = Number(e.target.value);
                                  updatePackage(pkgIdx, {
                                    flatChildPrice: val,
                                    tiers: [
                                      {
                                        minParticipants: 1,
                                        maxParticipants: 99,
                                        adultPrice: Number(pkg.flatAdultPrice ?? 0),
                                        childPrice: val,
                                      },
                                    ],
                                  });
                                }}
                                className="w-full h-9 px-3 rounded-md border border-slate-200 bg-white text-xs font-mono tabular-nums text-slate-900"
                              />
                            </div>
                          </div>
                        ) : (
                          /* TIERED VOLUME BRACKETS TABLE */
                          <div className="space-y-2 pt-2">
                            <div className="flex items-center justify-between">
                              <span className="text-[11px] font-medium text-slate-600">
                                Tiered Quantity / Pax Brackets ({currencySymbol})
                              </span>
                              <button
                                type="button"
                                onClick={() => addTierToPackage(pkgIdx)}
                                className="text-xs font-medium text-slate-900 hover:underline flex items-center gap-1 cursor-pointer"
                              >
                                <Plus className="h-3 w-3" /> Add Tier Bracket
                              </button>
                            </div>

                            <div className="border border-slate-200 rounded-md overflow-hidden bg-white">
                              <table className="w-full text-left border-collapse">
                                <thead>
                                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                                    <th className="py-2 px-3">Min Pax / Qty</th>
                                    <th className="py-2 px-3">Max Pax / Qty</th>
                                    <th className="py-2 px-3">Adult / Unit Price ({currencySymbol})</th>
                                    <th className="py-2 px-3">Child Price ({currencySymbol})</th>
                                    <th className="py-2 px-3 w-10"></th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 text-xs">
                                  {(pkg.tiers || []).map((tier, tIdx) => (
                                    <tr key={tIdx}>
                                      <td className="p-2">
                                        <input
                                          type="number"
                                          min="1"
                                          value={tier.minParticipants}
                                          onChange={(e) =>
                                            updateTierInPackage(pkgIdx, tIdx, {
                                              minParticipants: Number(e.target.value),
                                            })
                                          }
                                          className="w-20 h-8 px-2 rounded border border-slate-200 font-mono tabular-nums"
                                        />
                                      </td>
                                      <td className="p-2">
                                        <input
                                          type="number"
                                          min="1"
                                          value={tier.maxParticipants}
                                          onChange={(e) =>
                                            updateTierInPackage(pkgIdx, tIdx, {
                                              maxParticipants: Number(e.target.value),
                                            })
                                          }
                                          className="w-20 h-8 px-2 rounded border border-slate-200 font-mono tabular-nums"
                                        />
                                      </td>
                                      <td className="p-2">
                                        <input
                                          type="number"
                                          min="0"
                                          step="any"
                                          value={tier.adultPrice}
                                          onChange={(e) =>
                                            updateTierInPackage(pkgIdx, tIdx, {
                                              adultPrice: Number(e.target.value),
                                            })
                                          }
                                          className="w-full h-8 px-2.5 rounded border border-slate-200 font-mono tabular-nums"
                                        />
                                      </td>
                                      <td className="p-2">
                                        <input
                                          type="number"
                                          min="0"
                                          step="any"
                                          value={tier.childPrice}
                                          onChange={(e) =>
                                            updateTierInPackage(pkgIdx, tIdx, {
                                              childPrice: Number(e.target.value),
                                            })
                                          }
                                          className="w-full h-8 px-2.5 rounded border border-slate-200 font-mono tabular-nums"
                                        />
                                      </td>
                                      <td className="p-2 text-right">
                                        {(pkg.tiers || []).length > 1 && (
                                          <button
                                            type="button"
                                            onClick={() => removeTierFromPackage(pkgIdx, tIdx)}
                                            className="p-1 text-slate-400 hover:text-red-600"
                                          >
                                            <X className="h-3.5 w-3.5" />
                                          </button>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* OPTIONAL GLOBAL ADD-ONS & TRANSPORTS FOR TOURS */}
                {activeTab === 'tours' && (globalAddOns.length > 0 || globalTransports.length > 0) && (
                  <div className="pt-4 border-t border-slate-100 grid grid-cols-1 md:grid-cols-2 gap-4">
                    {globalAddOns.length > 0 && (
                      <div className="border border-slate-200 rounded-lg p-4 space-y-2.5 bg-slate-50/30">
                        <div className="text-xs font-semibold text-slate-800">Optional Extra Add-Ons</div>
                        <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                          {globalAddOns.map((addon) => {
                            const checked = (currentItem.addOnIds || []).includes(addon.id);
                            return (
                              <label
                                key={addon.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white border border-slate-200 text-xs cursor-pointer hover:border-primary/40"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      const cur: string[] = currentItem.addOnIds || [];
                                      const next = e.target.checked
                                        ? [...cur, addon.id]
                                        : cur.filter((id) => id !== addon.id);
                                      setCurrentItem({ ...currentItem, addOnIds: next });
                                    }}
                                    className="rounded border-slate-300 text-primary focus:ring-primary"
                                  />
                                  <span className="truncate font-medium text-slate-800">{addon.name}</span>
                                </span>
                                <span className="font-mono text-[11px] text-slate-500 shrink-0">
                                  {formatPrice(addon.price)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {globalTransports.length > 0 && (
                      <div className="border border-slate-200 rounded-lg p-4 space-y-2.5 bg-slate-50/30">
                        <div className="text-xs font-semibold text-slate-800">Fastboat & Transport Options</div>
                        <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                          {globalTransports.map((tr) => {
                            const checked = (currentItem.transportIds || []).includes(tr.id);
                            return (
                              <label
                                key={tr.id}
                                className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white border border-slate-200 text-xs cursor-pointer hover:border-primary/40"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => {
                                      const cur: string[] = currentItem.transportIds || [];
                                      const next = e.target.checked
                                        ? [...cur, tr.id]
                                        : cur.filter((id) => id !== tr.id);
                                      setCurrentItem({ ...currentItem, transportIds: next });
                                    }}
                                    className="rounded border-slate-300 text-primary focus:ring-primary"
                                  />
                                  <span className="truncate font-medium text-slate-800">{tr.name}</span>
                                </span>
                                <span className="font-mono text-[11px] text-slate-500 shrink-0">
                                  {formatPrice(tr.price)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* SECTION 6: IMPORTANT INFO & FAQS */}
            {activeEditorSection === 'importantInfo' && (
              <div className="space-y-6">
                <div className="border-b border-slate-100 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Important Info & Guest Policies</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Add structured sections like What to Bring, Before You Go, Cancellation Policy, and FAQs.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {['What to Bring', 'Before You Go', 'Cancellation Policy', 'Safety & Rules'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => addInfoSection(preset)}
                        className="px-2.5 py-1.5 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        + {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-4">
                  {(currentItem.infoSections || []).map((section: ImportantInfoSection, secIdx: number) => (
                    <div key={secIdx} className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50/30">
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          value={section.title}
                          onChange={(e) => updateInfoSectionTitle(secIdx, e.target.value)}
                          placeholder="Section Heading (e.g. What to Bring)"
                          className="flex-1 h-9 px-3 rounded-md border border-slate-200 bg-white text-xs font-semibold text-slate-900"
                        />
                        <button
                          type="button"
                          onClick={() => addInfoBullet(secIdx)}
                          className="px-2.5 h-9 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                        >
                          + Add Bullet
                        </button>
                        <button
                          type="button"
                          onClick={() => removeInfoSection(secIdx)}
                          className="p-2 text-slate-400 hover:text-red-600 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="space-y-2">
                        {(section.content || []).map((bullet: string, bIdx: number) => (
                          <div key={bIdx} className="flex items-center gap-2">
                            <span className="text-slate-400 text-xs">•</span>
                            <input
                              type="text"
                              value={bullet}
                              onChange={(e) => updateInfoBullet(secIdx, bIdx, e.target.value)}
                              placeholder="Enter important note or requirement..."
                              className="flex-1 h-8 px-2.5 rounded border border-slate-200 bg-white text-xs text-slate-800"
                            />
                            <button
                              type="button"
                              onClick={() => removeInfoBullet(secIdx, bIdx)}
                              className="text-slate-400 hover:text-red-600"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>

                {/* FAQs */}
                <div className="pt-4 border-t border-slate-100 space-y-3">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                      <HelpCircle className="h-3.5 w-3.5 text-slate-500" />
                      Frequently Asked Questions (Optional)
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setCurrentItem({
                          ...currentItem,
                          faqs: [...(currentItem.faqs || []), { question: '', answer: '' }],
                        })
                      }
                      className="text-xs font-medium text-slate-900 hover:underline cursor-pointer"
                    >
                      + Add FAQ
                    </button>
                  </div>

                  {(currentItem.faqs || []).map((faq: { question: string; answer: string }, fIdx: number) => (
                    <div key={fIdx} className="border border-slate-200 rounded-md p-3 space-y-2 bg-white">
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={faq.question}
                          onChange={(e) => {
                            const next = [...(currentItem.faqs || [])];
                            next[fIdx] = { ...next[fIdx], question: e.target.value };
                            setCurrentItem({ ...currentItem, faqs: next });
                          }}
                          placeholder="Question"
                          className="flex-1 h-8 px-2.5 rounded border border-slate-200 text-xs font-medium"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setCurrentItem({
                              ...currentItem,
                              faqs: currentItem.faqs.filter((_: any, i: number) => i !== fIdx),
                            })
                          }
                          className="text-slate-400 hover:text-red-600"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={faq.answer}
                        onChange={(e) => {
                          const next = [...(currentItem.faqs || [])];
                          next[fIdx] = { ...next[fIdx], answer: e.target.value };
                          setCurrentItem({ ...currentItem, faqs: next });
                        }}
                        placeholder="Answer"
                        className="w-full p-2.5 rounded border border-slate-200 text-xs"
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Bottom Navigation Bar inside Editor */}
            <div className="pt-4 border-t border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                {editorSections.map((s, idx) => {
                  const curIdx = editorSections.findIndex((es) => es.id === activeEditorSection);
                  if (idx === curIdx - 1) {
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setActiveEditorSection(s.id)}
                        className="h-9 px-3 rounded-md border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                      >
                        ← {s.label.split('. ')[1]}
                      </button>
                    );
                  }
                  return null;
                })}
              </div>

              <div className="flex items-center gap-2">
                {editorSections.map((s, idx) => {
                  const curIdx = editorSections.findIndex((es) => es.id === activeEditorSection);
                  if (idx === curIdx + 1) {
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setActiveEditorSection(s.id)}
                        className="h-9 px-3.5 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-900 hover:bg-slate-100 cursor-pointer"
                      >
                        Next: {s.label.split('. ')[1]} →
                      </button>
                    );
                  }
                  return null;
                })}
                <button
                  type="submit"
                  disabled={isSaving || !currentItem.title?.trim()}
                  className="h-9 px-4 rounded-md bg-primary text-white text-xs font-medium hover:bg-primary-hover disabled:opacity-50 flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  <span>Save {categoryMeta.singular}</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      </div>
    );
  }

  // CATALOG LIST VIEW
  return (
    <div className="space-y-6 pb-20">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900 tracking-tight">{categoryMeta.plural}</h2>
          <p className="text-xs text-slate-500 mt-0.5">{categoryMeta.description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setJsonModalMode('export')}
            className="h-9 px-3.5 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-slate-500" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() => setJsonModalMode('import')}
            className="h-9 px-3.5 rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5 text-slate-500" />
            <span>Import JSON</span>
          </button>
          <button
            type="button"
            onClick={openEditorForNew}
            className="h-9 px-4 rounded-md bg-primary text-white text-xs font-medium hover:bg-primary-hover flex items-center gap-2 transition-colors cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New {categoryMeta.singular}</span>
          </button>
        </div>
      </div>

      <CatalogJsonModal
        isOpen={jsonModalMode !== null}
        onClose={() => setJsonModalMode(null)}
        defaultScope="all"
        initialMode={jsonModalMode || 'export'}
      />

      {activeTab === 'tours' && tourSupplierFilter && (
        <div className="bg-brand-soft border border-brand-border p-3.5 rounded-xl flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 bg-white rounded-lg border border-brand-border flex items-center justify-center text-primary shrink-0">
              <Users className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-primary uppercase tracking-wider">Supplier Filter Active</p>
              <p className="text-xs font-semibold text-slate-900 truncate">
                {suppliers.find((s) => s.uid === tourSupplierFilter)?.companyName ||
                  suppliers.find((s) => s.uid === tourSupplierFilter)?.displayName ||
                  'Filtered Supplier'}
              </p>
            </div>
          </div>
          {onClearSupplierFilter && (
            <button
              type="button"
              onClick={onClearSupplierFilter}
              className="px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer shrink-0"
            >
              Clear Filter
            </button>
          )}
        </div>
      )}

      {/* Category Switcher + Search Filter Bar */}
      <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 bg-white border border-[#EEF2F6] p-1 rounded-xl">
          {[
            { id: 'tours', label: 'Tours', count: tours.length, icon: Globe },
            { id: 'activities', label: 'Activities', count: activities.length, icon: Compass },
            { id: 'meals', label: 'Meals & Dining', count: meals.length, icon: Utensils },
            { id: 'rentals', label: 'Rentals & Fleet', count: rentals.length, icon: Bike },
            { id: 'merchandise', label: 'Merchandise', count: merchandise.length, icon: ShoppingBag },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id as InventoryCategoryTab)}
                className={cn(
                  'px-3 py-1.5 rounded-lg text-xs flex items-center gap-2 transition-colors cursor-pointer',
                  active ? 'bg-brand-soft text-primary font-semibold' : 'text-slate-500 font-medium hover:text-slate-900'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tab.label}</span>
                <span className={cn(
                  'text-[10px] font-mono px-1.5 py-0.2 rounded',
                  active ? 'bg-white text-primary font-bold' : 'bg-slate-100 text-slate-600'
                )}>
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${categoryMeta.plural.toLowerCase()}...`}
              className="w-full h-9 pl-8 pr-3 rounded-xl bg-white border border-[#EEF2F6] text-xs text-slate-900 focus:outline-none focus:border-primary"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="h-9 px-3 rounded-xl border border-[#EEF2F6] bg-white text-xs text-slate-700"
          >
            <option value="all">All Status</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
          </select>
        </div>
      </div>

      {/* Minimalist Data Table */}
      {loading ? (
        <div className="py-16 flex justify-center">
          <Loader2 className="h-6 w-6 text-slate-400 animate-spin" />
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-2xl p-12 text-center space-y-3">
          <div className="h-10 w-10 rounded-full bg-brand-soft text-primary flex items-center justify-center mx-auto">
            <categoryMeta.icon className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">No {categoryMeta.plural} Found</h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Create your first {categoryMeta.singular.toLowerCase()} with multi-image gallery, time availability slots, and tiered or flat package pricing.
            </p>
          </div>
          <button
            type="button"
            onClick={openEditorForNew}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-white text-xs font-medium hover:bg-primary-hover cursor-pointer transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Create {categoryMeta.singular}</span>
          </button>
        </div>
      ) : (
        <div className="bg-white border border-[#EEF2F6] rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">Product</th>
                  <th className="py-3 px-4">Details & Specs</th>
                  <th className="py-3 px-4">Time Availability</th>
                  <th className="py-3 px-4">Packages & Pricing Mode</th>
                  <th className="py-3 px-4 text-right">From Price</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {filteredItems.map((item: any) => {
                  const pkgs: ProductPackage[] = Array.isArray(item.packages) ? item.packages : [];
                  const hasTiered = pkgs.some(
                    (p) => p.pricingMode === 'tiered' || (Array.isArray(p.tiers) && p.tiers.length > 1)
                  );
                  const slots: string[] = item.timeSlots || item.diningTimes || [];
                  const displayPrice = Number(item.price ?? item.regularPrice ?? item.dailyRate ?? 0);
                  const categoryName =
                    activeTab === 'tours' && item.categoryId
                      ? categories.find((c) => c.id === item.categoryId)?.name
                      : undefined;

                  return (
                    <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-12 rounded bg-slate-100 border border-slate-200 overflow-hidden shrink-0">
                            {item.featuredImage ? (
                              <img src={item.featuredImage} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-slate-300">
                                <ImageIcon className="h-4 w-4" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate max-w-[240px]">
                              {item.title}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate max-w-[240px]">
                              {item.subtitle || item.description || 'No description'}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-4 text-slate-600">
                        {activeTab === 'tours' && (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5 text-slate-800 font-medium">
                              <Clock className="h-3 w-3 text-slate-400" />
                              <span>{item.duration || '1 Day'}</span>
                              {categoryName && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-brand-soft text-primary font-semibold">
                                  {categoryName}
                                </span>
                              )}
                            </div>
                            {item.location && (
                              <div className="text-[11px] text-slate-500 flex items-center gap-1">
                                <MapPin className="h-3 w-3 text-slate-400" />
                                <span className="truncate max-w-[180px]">{item.location}</span>
                              </div>
                            )}
                          </div>
                        )}
                        {activeTab === 'activities' && (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1 text-slate-800 font-medium">
                              <Clock className="h-3 w-3 text-slate-400" />
                              <span>{item.duration || 'Flexible'}</span>
                              {item.difficulty && <span className="text-slate-400">· {item.difficulty}</span>}
                            </div>
                            {item.location && (
                              <div className="text-[11px] text-slate-500 flex items-center gap-1">
                                <MapPin className="h-3 w-3 text-slate-400" />
                                <span className="truncate max-w-[180px]">{item.location}</span>
                              </div>
                            )}
                          </div>
                        )}
                        {activeTab === 'meals' && (
                          <div className="space-y-0.5">
                            <div className="font-medium text-slate-800">{item.mealType || 'Set Menu'}</div>
                            <div className="text-[11px] text-slate-500">
                              {(item.dietaryTags || []).slice(0, 3).join(', ') || 'Standard menu'}
                            </div>
                          </div>
                        )}
                        {activeTab === 'rentals' && (
                          <div className="space-y-0.5">
                            <div className="font-medium text-slate-800">
                              {item.rentalType || 'Equipment'} · Per {item.billingUnit || 'day'}
                            </div>
                            <div className="text-[11px] text-slate-500 font-mono">
                              Stock: {item.stockCount ?? 0}
                              {Number(item.depositAmount) > 0 && ` · Dep: ${formatPrice(item.depositAmount)}`}
                            </div>
                          </div>
                        )}
                        {activeTab === 'merchandise' && (
                          <div className="space-y-0.5">
                            <div className="font-mono text-slate-800">{item.sku || 'NO-SKU'}</div>
                            <div className="text-[11px] text-slate-500">
                              Stock: {item.stockCount ?? 0} · Sizes: {(item.sizesAvailable || []).join(', ') || 'All'}
                            </div>
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        {slots.length > 0 ? (
                          <div className="flex flex-wrap gap-1 max-w-[180px]">
                            {slots.slice(0, 3).map((s: string, i: number) => (
                              <span
                                key={i}
                                className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px]"
                              >
                                {s}
                              </span>
                            ))}
                            {slots.length > 3 && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 font-mono text-[10px]">
                                +{slots.length - 3}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-slate-400 text-[11px]">Open / Flexible</span>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-700 font-medium text-[11px]">
                            {pkgs.length || 1} {pkgs.length === 1 ? 'Package' : 'Packages'}
                          </span>
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded text-[10px] font-medium',
                              hasTiered
                                ? 'bg-brand-soft text-primary-hover border border-brand-border'
                                : 'bg-slate-100 text-slate-600'
                            )}
                          >
                            {hasTiered ? 'Tiered Brackets' : 'Flat Rate'}
                          </span>
                        </div>
                        {pkgs[0]?.name && (
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate max-w-[200px]">
                            {pkgs.map((p) => p.name).join(', ')}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap font-mono tabular-nums">
                        <div className="font-semibold text-slate-900">{formatPrice(displayPrice)}</div>
                        {Number(item.discountPrice) > 0 && (
                          <div className="text-[10px] text-emerald-600">
                            Promo: {formatPrice(item.discountPrice)}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-medium',
                            item.status === 'published'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-600'
                          )}
                        >
                          <span
                            className={cn(
                              'h-1.5 w-1.5 rounded-full',
                              item.status === 'published' ? 'bg-emerald-500' : 'bg-slate-400'
                            )}
                          />
                          {item.status === 'published' ? 'Published' : 'Draft'}
                        </span>
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditorForItem(item)}
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                            title="Edit"
                          >
                            <Edit2 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDuplicateItem(item)}
                            className="p-1.5 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                            title="Duplicate"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(item.id, item.title)}
                            className="p-1.5 rounded border border-slate-200 text-slate-400 hover:bg-red-50 hover:text-red-600 hover:border-red-200 cursor-pointer"
                            title="Delete"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
