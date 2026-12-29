import crypto from "crypto";
import {
  rawGetDocument,
  rawListCollection,
  rawUpsertDocument,
  resolveActorFromToken,
} from "../../worker/d1Engine.js";
import { getLocalSqliteD1 } from "../../worker/localSqliteD1.js";

function readField(obj: any, fieldPath: string): any {
  if (!obj || typeof obj !== "object") return undefined;
  return fieldPath.split(".").reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
}

function normalizeTimestampValue(val: any): any {
  if (val && typeof val === "object" && val.__serverTimestamp) {
    return new Date().toISOString();
  }
  return val;
}

function sanitizeDataForD1(data: any): Record<string, any> {
  const out: Record<string, any> = {};
  if (!data || typeof data !== "object") return out;
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v instanceof Date) {
      out[k] = v.toISOString();
    } else if (v && typeof v === "object" && (v as any).__serverTimestamp) {
      out[k] = new Date().toISOString();
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) => normalizeTimestampValue(item));
    } else if (v && typeof v === "object") {
      out[k] = sanitizeDataForD1(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function makeDocSnapshot(collectionName: string, id: string, data: Record<string, any> | null) {
  return {
    id,
    ref: makeDocRef(collectionName, id),
    exists: Boolean(data),
    data: (): any => (data ? { ...data } : undefined),
  };
}

function makeDocRef(collectionName: string, docId: string) {
  const d1 = getLocalSqliteD1();
  return {
    id: docId,
    path: `${collectionName}/${docId}`,
    async get() {
      const data = await rawGetDocument(d1, collectionName, docId);
      return makeDocSnapshot(collectionName, docId, data);
    },
    async set(data: Record<string, any>, options?: { merge?: boolean }) {
      const clean = sanitizeDataForD1(data);
      const merge = Boolean(options?.merge);
      await rawUpsertDocument(d1, collectionName, docId, { ...clean, id: docId }, merge);
    },
    async update(data: Record<string, any>) {
      const clean = sanitizeDataForD1(data);
      await rawUpsertDocument(d1, collectionName, docId, clean, true);
    },
    async delete() {
      await d1
        .prepare("DELETE FROM documents WHERE collection = ? AND doc_id = ?")
        .bind(collectionName, docId)
        .run();
    },
  };
}

interface FilterSpec {
  field: string;
  op: string;
  value: any;
}

function matchesFilter(doc: Record<string, any>, filter: FilterSpec): boolean {
  const actual = readField(doc, filter.field);
  switch (filter.op) {
    case "==":
      return actual === filter.value;
    case "!=":
      return actual !== filter.value;
    case "in":
      return Array.isArray(filter.value) && filter.value.includes(actual);
    case "not-in":
      return Array.isArray(filter.value) && !filter.value.includes(actual);
    case ">":
      return actual > filter.value;
    case ">=":
      return actual >= filter.value;
    case "<":
      return actual < filter.value;
    case "<=":
      return actual <= filter.value;
    default:
      return false;
  }
}

function toSortable(val: any): string | number {
  if (val == null) return "";
  if (typeof val === "number") return val;
  if (val instanceof Date) return val.getTime();
  if (typeof val === "object" && typeof val.toMillis === "function") return val.toMillis();
  const str = String(val);
  const parsed = Date.parse(str);
  return Number.isNaN(parsed) ? str.toLowerCase() : parsed;
}

function makeQuery(
  collectionName: string,
  filters: FilterSpec[] = [],
  orderings: Array<{ field: string; dir: "asc" | "desc" }> = [],
  limitCount?: number
) {
  return {
    where(field: string, op: string, value: any) {
      return makeQuery(collectionName, [...filters, { field, op, value }], orderings, limitCount);
    },
    orderBy(field: string, dir: "asc" | "desc" = "asc") {
      return makeQuery(collectionName, filters, [...orderings, { field, dir }], limitCount);
    },
    limit(count: number) {
      return makeQuery(collectionName, filters, orderings, count);
    },
    async get() {
      const d1 = getLocalSqliteD1();
      const rows = await rawListCollection(d1, {
        collection: collectionName,
        limit: 5000,
      });

      let filtered = rows.filter((row) => filters.every((f) => matchesFilter(row, f)));

      if (orderings.length > 0) {
        filtered = [...filtered].sort((a, b) => {
          for (const ord of orderings) {
            const av = toSortable(readField(a, ord.field));
            const bv = toSortable(readField(b, ord.field));
            if (av < bv) return ord.dir === "desc" ? 1 : -1;
            if (av > bv) return ord.dir === "desc" ? -1 : 1;
          }
          return 0;
        });
      }

      if (typeof limitCount === "number" && limitCount >= 0) {
        filtered = filtered.slice(0, limitCount);
      }

      const docs = filtered.map((row) => {
        const docId = String(row.id || "");
        return makeDocSnapshot(collectionName, docId, row);
      });

      return {
        empty: docs.length === 0,
        size: docs.length,
        docs,
        forEach(cb: (doc: ReturnType<typeof makeDocSnapshot>) => void) {
          docs.forEach(cb);
        },
      };
    },
  };
}

const backendDbInstance = {
  collection(collectionName: string) {
    const q = makeQuery(collectionName);
    return {
      ...q,
      doc(docId?: string) {
        const id = docId || `${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`;
        return makeDocRef(collectionName, id);
      },
      async add(data: Record<string, any>) {
        const id = `${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`;
        const ref = makeDocRef(collectionName, id);
        await ref.set(data);
        return ref;
      },
    };
  },
};

export function getBackendDb() {
  return backendDbInstance;
}

export async function getDocViaD1(collectionName: string, docId: string): Promise<any> {
  try {
    return await rawGetDocument(getLocalSqliteD1(), collectionName, docId);
  } catch (err: any) {
    console.warn(`[D1 Backend] Failed to fetch ${collectionName}/${docId}:`, err?.message || err);
    return null;
  }
}

export async function createDocViaD1(collectionName: string, data: Record<string, any>): Promise<{ id: string; data: Record<string, any> } | null> {
  try {
    const id = String(data?.id || `${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`);
    const clean = { ...sanitizeDataForD1(data), id };
    await rawUpsertDocument(getLocalSqliteD1(), collectionName, id, clean, false);
    return { id, data: clean };
  } catch (err: any) {
    console.warn(`[D1 Backend] Failed to create doc in ${collectionName}:`, err?.message || err);
    return null;
  }
}

let cachedGeminiKey = "";
let cachedGeminiKeyTs = 0;

export async function getStoredGeminiApiKey(): Promise<string> {
  const now = Date.now();
  if (cachedGeminiKey && now - cachedGeminiKeyTs < 60000) {
    return cachedGeminiKey;
  }
  try {
    const commDoc = await getDocViaD1("communicationSettings", "global");
    if (commDoc?.geminiApiKey && typeof commDoc.geminiApiKey === "string" && commDoc.geminiApiKey.trim()) {
      cachedGeminiKey = commDoc.geminiApiKey.trim();
      cachedGeminiKeyTs = now;
      return cachedGeminiKey;
    }
  } catch {
    // ignore
  }
  return "";
}

export async function resolveAllGeminiApiKeys(providedKey?: string, _req?: any): Promise<string[]> {
  const dbKey = await getStoredGeminiApiKey();
  const cleanProvided = providedKey?.trim() || "";
  const envKey = process.env.GEMINI_API_KEY?.trim() || "";
  return Array.from(new Set([cleanProvided, dbKey, envKey].filter(Boolean)));
}

export async function resolveGeminiApiKey(providedKey?: string, req?: any): Promise<string> {
  const keys = await resolveAllGeminiApiKeys(providedKey, req);
  return keys[0] || "";
}

export async function verifySessionToken(idToken: string): Promise<{
  uid: string;
  email: string;
  role: string;
  isBoss: boolean;
  isManagerOrBoss: boolean;
  isStaff: boolean;
  email_verified: boolean;
}> {
  if (!idToken || typeof idToken !== "string") {
    throw new Error("Missing authentication token.");
  }
  const actor = await resolveActorFromToken(
    getLocalSqliteD1(),
    idToken,
    process.env.ADMIN_EMAIL || "baliadventours@gmail.com"
  );
  if (!actor.authenticated || !actor.uid) {
    throw new Error("Invalid or expired session token.");
  }
  return {
    uid: actor.uid,
    email: actor.email || "",
    role: actor.role,
    isBoss: actor.isBoss,
    isManagerOrBoss: actor.isManagerOrBoss,
    isStaff: actor.isStaff,
    email_verified: true,
  };
}

export async function verifyAdmin(idToken?: string) {
  if (!idToken) {
    return { isAdmin: false, error: "No authentication token provided." };
  }
  try {
    const decodedToken = await verifySessionToken(idToken);
    if (!decodedToken.isManagerOrBoss && decodedToken.role !== "admin" && decodedToken.role !== "boss" && decodedToken.role !== "superadmin") {
      return { isAdmin: false, error: "Access denied. Admin privileges required." };
    }
    return { isAdmin: true, decodedToken };
  } catch {
    return { isAdmin: false, error: "Token verification failed." };
  }
}

export async function verifyUser(idToken?: string, userId?: string) {
  if (!idToken) return false;
  try {
    const decodedToken = await verifySessionToken(idToken);
    if (decodedToken.isManagerOrBoss || decodedToken.role === "admin" || decodedToken.role === "boss" || decodedToken.role === "superadmin") {
      return true;
    }
    return Boolean(userId && decodedToken.uid === userId);
  } catch {
    return false;
  }
}
