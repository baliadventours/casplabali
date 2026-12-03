import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db } from './firebase';

export type CatalogCollectionName =
  | 'tours'
  | 'activities'
  | 'meals'
  | 'rentals'
  | 'merchandise';

export interface CatalogJsonBundle {
  schema: 'caspla-catalog-v1';
  exportedAt: string;
  counts: Record<CatalogCollectionName, number>;
  tours: Array<Record<string, any>>;
  products: {
    activities: Array<Record<string, any>>;
    meals: Array<Record<string, any>>;
    rentals: Array<Record<string, any>>;
    merchandise: Array<Record<string, any>>;
  };
}

export interface ParsedCatalogImport {
  tours: Array<Record<string, any>>;
  activities: Array<Record<string, any>>;
  meals: Array<Record<string, any>>;
  rentals: Array<Record<string, any>>;
  merchandise: Array<Record<string, any>>;
  totalCount: number;
}

export interface CatalogImportResult {
  created: number;
  updated: number;
  skipped: number;
  errors: string[];
}

function serializeFirestoreValue(val: any): any {
  if (val === null || val === undefined) return val;
  if (typeof val === 'object') {
    if (typeof val.toDate === 'function') {
      try {
        return val.toDate().toISOString();
      } catch {
        return null;
      }
    }
    if (typeof val.seconds === 'number' && typeof val.nanoseconds === 'number') {
      return new Date(val.seconds * 1000).toISOString();
    }
    if (Array.isArray(val)) {
      return val.map(serializeFirestoreValue);
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = serializeFirestoreValue(v);
    }
    return out;
  }
  return val;
}

function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

async function fetchCollectionDocs(colName: CatalogCollectionName): Promise<Array<Record<string, any>>> {
  const snap = await getDocs(collection(db, colName));
  return snap.docs.map((d) =>
    serializeFirestoreValue({
      id: d.id,
      ...d.data(),
    })
  );
}

export async function buildFullCatalogJsonBundle(
  onlyCollection?: CatalogCollectionName | 'all_products'
): Promise<CatalogJsonBundle> {
  const fetchList: CatalogCollectionName[] =
    onlyCollection === 'all_products'
      ? ['activities', 'meals', 'rentals', 'merchandise']
      : onlyCollection
      ? [onlyCollection]
      : ['tours', 'activities', 'meals', 'rentals', 'merchandise'];

  const results: Record<CatalogCollectionName, Array<Record<string, any>>> = {
    tours: [],
    activities: [],
    meals: [],
    rentals: [],
    merchandise: [],
  };

  await Promise.all(
    fetchList.map(async (col) => {
      results[col] = await fetchCollectionDocs(col);
    })
  );

  return {
    schema: 'caspla-catalog-v1',
    exportedAt: new Date().toISOString(),
    counts: {
      tours: results.tours.length,
      activities: results.activities.length,
      meals: results.meals.length,
      rentals: results.rentals.length,
      merchandise: results.merchandise.length,
    },
    tours: results.tours,
    products: {
      activities: results.activities,
      meals: results.meals,
      rentals: results.rentals,
      merchandise: results.merchandise,
    },
  };
}

export function downloadCatalogJsonFile(bundle: CatalogJsonBundle, filenamePrefix = 'caspla-tours-products') {
  const dateStamp = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${filenamePrefix}-${dateStamp}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function detectCollectionForItem(
  item: Record<string, any>,
  fallback: CatalogCollectionName
): CatalogCollectionName {
  const rawCol = String(
    item.collection || item.sourceCollection || item.productType || item.type || ''
  )
    .toLowerCase()
    .trim();

  if (rawCol === 'tour' || rawCol === 'tours') return 'tours';
  if (rawCol === 'activity' || rawCol === 'activities') return 'activities';
  if (rawCol === 'meal' || rawCol === 'meals' || rawCol === 'dining') return 'meals';
  if (rawCol === 'rental' || rawCol === 'rentals') return 'rentals';
  if (rawCol === 'merchandise' || rawCol === 'merch') return 'merchandise';

  if (item.rentalType || item.dailyRate !== undefined || item.hourlyRate !== undefined) return 'rentals';
  if (item.mealType || item.dietaryTags || item.menuCourses) return 'meals';
  if (item.sku || item.material || item.fulfillmentMode) return 'merchandise';
  if (item.regularPrice !== undefined || item.itinerary) return 'tours';

  return fallback;
}

export function parseCatalogJsonInput(
  rawText: string,
  fallbackCollection: CatalogCollectionName = 'tours'
): ParsedCatalogImport {
  const parsed = JSON.parse(rawText);

  const out: ParsedCatalogImport = {
    tours: [],
    activities: [],
    meals: [],
    rentals: [],
    merchandise: [],
    totalCount: 0,
  };

  const pushArray = (col: CatalogCollectionName, arr: any) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (item && typeof item === 'object') {
        out[col].push(item);
      }
    }
  };

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (item && typeof item === 'object') {
        const target = detectCollectionForItem(item, fallbackCollection);
        out[target].push(item);
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    // Support backup format ({ data: { tours: [...], ... } })
    const root = parsed.data && typeof parsed.data === 'object' ? parsed.data : parsed;

    pushArray('tours', root.tours);
    pushArray('activities', root.activities || root.products?.activities);
    pushArray('meals', root.meals || root.products?.meals);
    pushArray('rentals', root.rentals || root.products?.rentals);
    pushArray('merchandise', root.merchandise || root.products?.merchandise);

    // Support flat products array under root.products
    if (Array.isArray(root.products)) {
      for (const item of root.products) {
        if (item && typeof item === 'object') {
          const target = detectCollectionForItem(
            item,
            fallbackCollection === 'tours' ? 'activities' : fallbackCollection
          );
          out[target].push(item);
        }
      }
    }
  } else {
    throw new Error('JSON must be an object or array of tours/products.');
  }

  out.totalCount =
    out.tours.length +
    out.activities.length +
    out.meals.length +
    out.rentals.length +
    out.merchandise.length;

  return out;
}

function sanitizeImportedRecord(
  raw: Record<string, any>,
  col: CatalogCollectionName
): { id?: string; payload: Record<string, any> } {
  const copy: Record<string, any> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'id' || k === 'createdAt' || k === 'updatedAt' || k === 'collection' || k === 'sourceCollection') {
      continue;
    }
    if (v !== undefined) {
      copy[k] = v;
    }
  }

  const title = String(copy.title || copy.name || 'Untitled Item').trim().slice(0, 200);
  copy.title = title;
  if (!copy.slug) {
    copy.slug = slugifyTitle(title) || `item-${Date.now()}`;
  }

  if (col === 'tours') {
    // Firestore rule isValidTour checks:
    // title is non-empty string <= 200, location is string <= 200, regularPrice is number >= 0, updatedAt == request.time
    copy.location = String(copy.location || 'Bali').trim().slice(0, 200);
    copy.duration = String(copy.duration || 'Full Day');
    copy.regularPrice = Math.max(0, Number(copy.regularPrice ?? copy.price ?? 0) || 0);
    if (copy.discountPrice !== undefined) {
      copy.discountPrice = Math.max(0, Number(copy.discountPrice) || 0);
    }
    if (!copy.status) copy.status = 'published';
    if (!Array.isArray(copy.highlights)) copy.highlights = [];
    if (!Array.isArray(copy.inclusions)) copy.inclusions = [];
    if (!Array.isArray(copy.exclusions)) copy.exclusions = [];
    if (!Array.isArray(copy.gallery)) copy.gallery = [];
    if (!Array.isArray(copy.packages)) copy.packages = [];
    if (!Array.isArray(copy.itinerary)) copy.itinerary = [];
    if (!Array.isArray(copy.infoSections)) copy.infoSections = [];
    if (!Array.isArray(copy.languages)) copy.languages = ['English', 'Indonesian'];
    if (!Array.isArray(copy.faqs)) copy.faqs = [];
    if (!Array.isArray(copy.timeSlots)) copy.timeSlots = ['07:30', '08:00'];
  } else {
    copy.price = Math.max(0, Number(copy.price ?? copy.dailyRate ?? copy.regularPrice ?? 0) || 0);
    if (copy.discountPrice !== undefined) {
      copy.discountPrice = Math.max(0, Number(copy.discountPrice) || 0);
    }
    if (col === 'rentals') {
      copy.dailyRate = Math.max(0, Number(copy.dailyRate ?? copy.price ?? 0) || 0);
    }
    if (!copy.status) copy.status = 'published';
    if (!Array.isArray(copy.inclusions)) copy.inclusions = [];
    if (!Array.isArray(copy.exclusions)) copy.exclusions = [];
    if (!Array.isArray(copy.highlights)) copy.highlights = [];
    if (!Array.isArray(copy.gallery)) copy.gallery = [];
    if (!Array.isArray(copy.timeSlots)) copy.timeSlots = ['09:00', '10:00', '13:00'];
  }

  const existingId =
    typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.id.trim())
      ? raw.id.trim()
      : undefined;

  return { id: existingId, payload: copy };
}

export async function importCatalogBundleToFirestore(
  parsed: ParsedCatalogImport,
  mode: 'upsert' | 'create_new' = 'upsert'
): Promise<CatalogImportResult> {
  const result: CatalogImportResult = {
    created: 0,
    updated: 0,
    skipped: 0,
    errors: [],
  };

  const collections: CatalogCollectionName[] = [
    'tours',
    'activities',
    'meals',
    'rentals',
    'merchandise',
  ];

  for (const col of collections) {
    const rows = parsed[col];
    if (!rows || rows.length === 0) continue;

    // Load existing docs by slug/title so re-imports match cleanly even without exact IDs
    const existingSnap = await getDocs(collection(db, col));
    const slugToId = new Map<string, string>();
    const titleToId = new Map<string, string>();
    existingSnap.docs.forEach((d) => {
      const data = d.data() as any;
      if (data?.slug) slugToId.set(String(data.slug).toLowerCase(), d.id);
      if (data?.title) titleToId.set(String(data.title).trim().toLowerCase(), d.id);
    });

    for (const rawItem of rows) {
      try {
        const { id, payload } = sanitizeImportedRecord(rawItem, col);
        if (!payload.title) {
          result.skipped++;
          continue;
        }

        let targetExistingId: string | undefined;
        if (mode === 'upsert') {
          if (id) {
            const snap = await getDoc(doc(db, col, id));
            if (snap.exists()) {
              targetExistingId = id;
            }
          }
          if (!targetExistingId && payload.slug) {
            targetExistingId = slugToId.get(String(payload.slug).toLowerCase());
          }
          if (!targetExistingId) {
            targetExistingId = titleToId.get(String(payload.title).trim().toLowerCase());
          }
        }

        if (targetExistingId) {
          await updateDoc(doc(db, col, targetExistingId), {
            ...payload,
            updatedAt: serverTimestamp(),
          });
          result.updated++;
        } else if (mode === 'upsert' && id) {
          await setDoc(doc(db, col, id), {
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          result.created++;
        } else {
          await addDoc(collection(db, col), {
            ...payload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          result.created++;
        }
      } catch (err: any) {
        result.errors.push(
          `${col} ("${rawItem?.title || rawItem?.id || 'item'}"): ${err?.message || 'Save failed'}`
        );
      }
    }
  }

  return result;
}
