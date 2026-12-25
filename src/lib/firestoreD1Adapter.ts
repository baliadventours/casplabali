import {
  d1Request,
  emitD1Mutation,
  subscribeD1AuthRefresh,
  subscribeD1Mutations,
} from './d1Client';

const SENTINEL_KEY = '__firestoreSentinel';

export class Timestamp {
  readonly seconds: number;
  readonly nanoseconds: number;

  constructor(seconds: number, nanoseconds = 0) {
    this.seconds = Math.floor(seconds);
    this.nanoseconds = Math.floor(nanoseconds);
  }

  static now(): Timestamp {
    return Timestamp.fromMillis(Date.now());
  }

  static fromDate(date: Date): Timestamp {
    return Timestamp.fromMillis(date.getTime());
  }

  static fromMillis(milliseconds: number): Timestamp {
    const seconds = Math.floor(milliseconds / 1000);
    const nanoseconds = (milliseconds % 1000) * 1_000_000;
    return new Timestamp(seconds, nanoseconds);
  }

  toDate(): Date {
    return new Date(this.toMillis());
  }

  toMillis(): number {
    return this.seconds * 1000 + Math.floor(this.nanoseconds / 1_000_000);
  }

  isEqual(other: Timestamp): boolean {
    return (
      other instanceof Timestamp &&
      this.seconds === other.seconds &&
      this.nanoseconds === other.nanoseconds
    );
  }

  toJSON() {
    return {
      __d1Type: 'Timestamp',
      seconds: this.seconds,
      nanoseconds: this.nanoseconds,
    };
  }

  toString(): string {
    return this.toDate().toISOString();
  }

  valueOf(): string {
    return this.toDate().toISOString();
  }
}

export class FieldPath {
  constructor(readonly segments: string[]) {}
}

export function documentId(): FieldPath {
  return new FieldPath(['__name__']);
}

export function serverTimestamp() {
  return { [SENTINEL_KEY]: 'serverTimestamp' };
}

export function increment(n: number) {
  return { [SENTINEL_KEY]: 'increment', value: n };
}

export function arrayUnion(...elements: any[]) {
  return { [SENTINEL_KEY]: 'arrayUnion', elements };
}

export function arrayRemove(...elements: any[]) {
  return { [SENTINEL_KEY]: 'arrayRemove', elements };
}

export interface DocumentReference {
  __kind: 'doc';
  db: any;
  collectionName: string;
  id: string;
  path: string;
}

export interface CollectionReference {
  __kind: 'collection';
  db: any;
  collectionName: string;
  id: string;
  path: string;
  isGroup?: boolean;
}

export type QueryConstraint =
  | { type: 'where'; field: string | FieldPath; op: string; value: any }
  | { type: 'orderBy'; field: string | FieldPath; direction: 'asc' | 'desc' }
  | { type: 'limit'; count: number };

export interface QueryRef {
  __kind: 'query';
  db: any;
  collectionName: string;
  isGroup?: boolean;
  constraints: QueryConstraint[];
}

const SKIP_COLLECTIONS = new Set(['_connection_test', 'test']);

function generateAutoId(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  const randomBytes = new Uint8Array(20);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(randomBytes);
    for (let i = 0; i < 20; i++) {
      id += chars.charAt(randomBytes[i] % chars.length);
    }
  } else {
    for (let i = 0; i < 20; i++) {
      id += chars.charAt(Math.floor(Math.random() * chars.length));
    }
  }
  return id;
}

export function initializeFirestore(app: any, _settings?: any, databaseId?: string) {
  return { __kind: 'd1Firestore', app, databaseId };
}

export function getFirestore(app?: any, databaseId?: string) {
  return { __kind: 'd1Firestore', app, databaseId };
}

export function collection(dbOrRef: any, path: string, ...segments: string[]): CollectionReference {
  const fullPath = [path, ...segments].filter(Boolean).join('/');
  const parts = fullPath.split('/').filter(Boolean);
  const collectionName = parts[parts.length - 1] || fullPath;
  return {
    __kind: 'collection',
    db: dbOrRef?.__kind === 'd1Firestore' ? dbOrRef : dbOrRef?.db,
    collectionName,
    id: collectionName,
    path: fullPath,
  };
}

export function collectionGroup(db: any, collectionId: string): CollectionReference {
  return {
    __kind: 'collection',
    db,
    collectionName: collectionId,
    id: collectionId,
    path: collectionId,
    isGroup: true,
  };
}

export function doc(
  dbOrCollectionRef: any,
  pathOrId?: string,
  ...segments: string[]
): DocumentReference {
  if (dbOrCollectionRef?.__kind === 'collection') {
    const id = pathOrId || generateAutoId();
    return {
      __kind: 'doc',
      db: dbOrCollectionRef.db,
      collectionName: dbOrCollectionRef.collectionName,
      id,
      path: `${dbOrCollectionRef.path}/${id}`,
    };
  }

  const allParts = [pathOrId, ...segments]
    .filter((s): s is string => typeof s === 'string' && s.length > 0)
    .flatMap((s) => s.split('/'))
    .filter(Boolean);

  if (allParts.length % 2 === 1) {
    allParts.push(generateAutoId());
  }

  const id = allParts[allParts.length - 1] || generateAutoId();
  const collectionName = allParts[allParts.length - 2] || 'settings';
  return {
    __kind: 'doc',
    db: dbOrCollectionRef,
    collectionName,
    id,
    path: allParts.join('/'),
  };
}

export function where(field: string | FieldPath, op: string, value: any): QueryConstraint {
  return { type: 'where', field, op, value };
}

export function orderBy(
  field: string | FieldPath,
  direction: 'asc' | 'desc' = 'asc'
): QueryConstraint {
  return { type: 'orderBy', field, direction };
}

export function limit(count: number): QueryConstraint {
  return { type: 'limit', count };
}

export function query(
  target: CollectionReference | QueryRef,
  ...constraints: QueryConstraint[]
): QueryRef {
  if (target.__kind === 'query') {
    return {
      ...target,
      constraints: [...target.constraints, ...constraints],
    };
  }
  return {
    __kind: 'query',
    db: target.db,
    collectionName: target.collectionName,
    isGroup: target.isGroup,
    constraints,
  };
}

function rehydrateFromD1(val: any): any {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.map(rehydrateFromD1);
  if (typeof val === 'object') {
    if (
      (val.__d1Type === 'Timestamp' || val.__convexType === 'Timestamp') &&
      typeof val.seconds === 'number'
    ) {
      return new Timestamp(val.seconds, val.nanoseconds || 0);
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = rehydrateFromD1(v);
    }
    return out;
  }
  return val;
}

function getNestedValue(obj: any, fieldPath: string | FieldPath, docId: string): any {
  if (fieldPath instanceof FieldPath && fieldPath.segments[0] === '__name__') {
    return docId;
  }
  const pathStr = fieldPath instanceof FieldPath ? fieldPath.segments.join('.') : fieldPath;
  if (pathStr === '__name__') return docId;
  return pathStr.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
}

function setNestedValue(target: Record<string, any>, dotPath: string, value: any) {
  const parts = dotPath.split('.');
  let curr: Record<string, any> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (!curr[key] || typeof curr[key] !== 'object' || Array.isArray(curr[key])) {
      curr[key] = {};
    } else {
      curr[key] = { ...curr[key] };
    }
    curr = curr[key];
  }
  curr[parts[parts.length - 1]] = value;
}

function serializeValue(val: any, existingVal: any): any {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (val instanceof Timestamp) {
    return val.toJSON();
  }
  if (val instanceof Date) {
    return Timestamp.fromDate(val).toJSON();
  }
  if (typeof val === 'object' && val[SENTINEL_KEY]) {
    const kind = val[SENTINEL_KEY];
    if (kind === 'serverTimestamp') {
      return Timestamp.now().toJSON();
    }
    if (kind === 'increment') {
      const base = typeof existingVal === 'number' ? existingVal : 0;
      return base + Number(val.value || 0);
    }
    if (kind === 'arrayUnion') {
      const base = Array.isArray(existingVal) ? [...existingVal] : [];
      for (const el of val.elements || []) {
        const serializedEl = serializeValue(el, undefined);
        if (!base.some((x) => JSON.stringify(x) === JSON.stringify(serializedEl))) {
          base.push(serializedEl);
        }
      }
      return base;
    }
    if (kind === 'arrayRemove') {
      const base = Array.isArray(existingVal) ? existingVal : [];
      const toRemove = (val.elements || []).map((el: any) =>
        JSON.stringify(serializeValue(el, undefined))
      );
      return base.filter((x) => !toRemove.includes(JSON.stringify(x)));
    }
  }
  if (Array.isArray(val)) {
    return val.map((item) => serializeValue(item, undefined));
  }
  if (typeof val === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        out[k] = serializeValue(v, existingVal?.[k]);
      }
    }
    return out;
  }
  return val;
}

function comparableVal(v: any): any {
  if (v instanceof Timestamp) return v.toMillis();
  if (v && typeof v === 'object' && typeof v.seconds === 'number') {
    return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1_000_000);
  }
  if (v instanceof Date) return v.getTime();
  return v;
}

function matchesWhere(
  docData: any,
  docId: string,
  c: Extract<QueryConstraint, { type: 'where' }>
): boolean {
  const rawLeft = getNestedValue(docData, c.field, docId);
  const left = comparableVal(rawLeft);
  const right = comparableVal(c.value);

  switch (c.op) {
    case '==':
      return left === right;
    case '!=':
      return left !== right;
    case '<':
      return left !== undefined && left < right;
    case '<=':
      return left !== undefined && left <= right;
    case '>':
      return left !== undefined && left > right;
    case '>=':
      return left !== undefined && left >= right;
    case 'in':
      return Array.isArray(c.value) && c.value.map(comparableVal).includes(left);
    case 'not-in':
      return Array.isArray(c.value) && !c.value.map(comparableVal).includes(left);
    case 'array-contains':
      return Array.isArray(rawLeft) && rawLeft.includes(c.value);
    case 'array-contains-any':
      return (
        Array.isArray(rawLeft) &&
        Array.isArray(c.value) &&
        c.value.some((item) => rawLeft.includes(item))
      );
    default:
      return true;
  }
}

function applyQueryConstraints(rows: any[], constraints: QueryConstraint[]): any[] {
  const wheres = constraints.filter(
    (c): c is Extract<QueryConstraint, { type: 'where' }> => c.type === 'where'
  );
  const orders = constraints.filter(
    (c): c is Extract<QueryConstraint, { type: 'orderBy' }> => c.type === 'orderBy'
  );
  const limits = constraints.filter(
    (c): c is Extract<QueryConstraint, { type: 'limit' }> => c.type === 'limit'
  );

  let filtered = rows.filter((row) => wheres.every((w) => matchesWhere(row, row.id, w)));

  if (orders.length > 0) {
    filtered = [...filtered].sort((a, b) => {
      for (const ord of orders) {
        const av = comparableVal(getNestedValue(a, ord.field, a.id));
        const bv = comparableVal(getNestedValue(b, ord.field, b.id));
        if (av === bv) continue;
        if (av === undefined || av === null) return ord.direction === 'asc' ? -1 : 1;
        if (bv === undefined || bv === null) return ord.direction === 'asc' ? 1 : -1;
        if (av < bv) return ord.direction === 'asc' ? -1 : 1;
        if (av > bv) return ord.direction === 'asc' ? 1 : -1;
      }
      return 0;
    });
  }

  if (limits.length > 0) {
    const minLimit = Math.min(...limits.map((l) => l.count));
    filtered = filtered.slice(0, minLimit);
  }

  return filtered;
}

function extractD1QueryArgs(collectionName: string, constraints: QueryConstraint[]) {
  const args: Record<string, any> = {
    collection: collectionName,
    limit: 2000,
  };
  for (const c of constraints) {
    if (c.type === 'where' && c.op === '==') {
      const f = typeof c.field === 'string' ? c.field : '';
      if (f === 'status' && typeof c.value === 'string') args.status = c.value;
      if (f === 'userId' && typeof c.value === 'string') args.userId = c.value;
      if (f === 'bookingId' && typeof c.value === 'string') args.bookingId = c.value;
      if (f === 'chatId' && typeof c.value === 'string') args.chatId = c.value;
      if (f === 'email' && typeof c.value === 'string') args.email = c.value;
    }
  }
  return args;
}

function makeDocSnapshot(ref: DocumentReference, raw: any) {
  const existsFlag = raw != null;
  const rehydrated = existsFlag ? rehydrateFromD1(raw) : undefined;
  return {
    id: ref.id,
    ref,
    exists: () => existsFlag,
    data: () => (rehydrated ? { ...rehydrated } : undefined),
    get: (field: string) =>
      rehydrated ? getNestedValue(rehydrated, field, ref.id) : undefined,
  };
}

function makeQuerySnapshot(collectionName: string, db: any, rawDocs: any[]) {
  const docs = rawDocs.map((item) => {
    const id = String(item.id || '');
    const ref: DocumentReference = {
      __kind: 'doc',
      db,
      collectionName,
      id,
      path: `${collectionName}/${id}`,
    };
    return makeDocSnapshot(ref, item);
  });

  return {
    docs,
    empty: docs.length === 0,
    size: docs.length,
    forEach: (cb: (d: any) => void) => docs.forEach(cb),
    docChanges: () =>
      docs.map((d, index) => ({
        type: 'added' as const,
        doc: d,
        oldIndex: -1,
        newIndex: index,
      })),
  };
}

// Deduplicate concurrent identical reads across components mounting simultaneously
const inFlightReads = new Map<string, Promise<any>>();

function dedupFetch<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const existing = inFlightReads.get(key);
  if (existing) return existing as Promise<T>;
  const promise = fetcher().finally(() => {
    inFlightReads.delete(key);
  });
  inFlightReads.set(key, promise);
  return promise;
}

async function fetchRawDoc(collectionName: string, docId: string): Promise<any | null> {
  const key = `get:${collectionName}:${docId}`;
  return dedupFetch(key, async () => {
    const res = await d1Request<{ data: any | null }>('/api/d1/get', {
      method: 'POST',
      body: { collection: collectionName, docId },
    });
    return res?.data ?? null;
  });
}

async function fetchRawList(queryArgs: Record<string, any>): Promise<any[]> {
  const key = `list:${JSON.stringify(queryArgs)}`;
  return dedupFetch(key, async () => {
    const res = await d1Request<{ data: any[] }>('/api/d1/list', {
      method: 'POST',
      body: queryArgs,
    });
    return Array.isArray(res?.data) ? res.data : [];
  });
}

export async function getDoc(ref: DocumentReference) {
  if (SKIP_COLLECTIONS.has(ref.collectionName)) {
    return makeDocSnapshot(ref, null);
  }
  const data = await fetchRawDoc(ref.collectionName, ref.id);
  return makeDocSnapshot(ref, data);
}

export async function getDocFromServer(ref: DocumentReference) {
  return getDoc(ref);
}

export async function getDocs(target: CollectionReference | QueryRef) {
  const collectionName = target.collectionName;
  if (SKIP_COLLECTIONS.has(collectionName)) {
    return makeQuerySnapshot(collectionName, target.db, []);
  }
  const constraints = target.__kind === 'query' ? target.constraints : [];
  const rows = await fetchRawList(extractD1QueryArgs(collectionName, constraints));
  const processed = applyQueryConstraints(rows, constraints);
  return makeQuerySnapshot(collectionName, target.db, processed);
}

export async function getCountFromServer(target: CollectionReference | QueryRef) {
  const snap = await getDocs(target);
  return {
    data: () => ({ count: snap.size }),
  };
}

async function resolveDataWithExisting(
  ref: DocumentReference,
  incoming: Record<string, any>,
  hasDotPaths = false
) {
  let existingData: Record<string, any> = {};
  const serializedIncoming = JSON.stringify(incoming);
  const needsExisting =
    hasDotPaths ||
    (serializedIncoming.includes(SENTINEL_KEY) &&
      (serializedIncoming.includes('"increment"') ||
        serializedIncoming.includes('"arrayUnion"') ||
        serializedIncoming.includes('"arrayRemove"')));

  if (needsExisting) {
    try {
      const snap = await getDoc(ref);
      if (snap.exists()) {
        existingData = snap.data() || {};
      }
    } catch {
      // proceed with empty base
    }
  }

  const out: Record<string, any> = hasDotPaths ? { ...existingData } : {};
  for (const [k, v] of Object.entries(incoming)) {
    if (k.includes('.')) {
      const prev = getNestedValue(existingData, k, ref.id);
      setNestedValue(out, k, serializeValue(v, prev));
    } else {
      const serialized = serializeValue(v, existingData?.[k]);
      if (serialized !== undefined) {
        out[k] = serialized;
      }
    }
  }
  return out;
}

export async function setDoc(
  ref: DocumentReference,
  data: Record<string, any>,
  options?: { merge?: boolean }
) {
  if (SKIP_COLLECTIONS.has(ref.collectionName)) return;
  const resolved = await resolveDataWithExisting(ref, data, false);
  await d1Request('/api/d1/upsert', {
    method: 'POST',
    body: {
      collection: ref.collectionName,
      docId: ref.id,
      data: resolved,
      merge: Boolean(options?.merge),
    },
  });
  emitD1Mutation(ref.collectionName, ref.id);
}

export async function addDoc(colRef: CollectionReference, data: Record<string, any>) {
  const newRef = doc(colRef);
  await setDoc(newRef, { ...data, id: data.id || newRef.id }, { merge: false });
  return newRef;
}

export async function updateDoc(ref: DocumentReference, data: Record<string, any>) {
  if (SKIP_COLLECTIONS.has(ref.collectionName)) return;
  const hasDots = Object.keys(data).some((k) => k.includes('.'));
  const resolved = await resolveDataWithExisting(ref, data, hasDots);
  await d1Request('/api/d1/upsert', {
    method: 'POST',
    body: {
      collection: ref.collectionName,
      docId: ref.id,
      data: resolved,
      merge: true,
    },
  });
  emitD1Mutation(ref.collectionName, ref.id);
}

export async function deleteDoc(ref: DocumentReference) {
  if (SKIP_COLLECTIONS.has(ref.collectionName)) return;
  await d1Request('/api/d1/delete', {
    method: 'POST',
    body: {
      collection: ref.collectionName,
      docId: ref.id,
    },
  });
  emitD1Mutation(ref.collectionName, ref.id);
}

const POLL_INTERVAL_MS = 15_000;

export function onSnapshot(
  target: DocumentReference | CollectionReference | QueryRef,
  ...rest: any[]
): () => void {
  let onNext: (snap: any) => void = () => {};
  let onError: (err: any) => void = (err) => console.error('[D1 onSnapshot]', err);

  if (typeof rest[0] === 'function') {
    onNext = rest[0];
    if (typeof rest[1] === 'function') onError = rest[1];
  } else if (rest[0] && typeof rest[0] === 'object') {
    if (typeof rest[0].next === 'function') {
      onNext = rest[0].next;
      if (typeof rest[0].error === 'function') onError = rest[0].error;
    } else if (typeof rest[1] === 'function') {
      onNext = rest[1];
      if (typeof rest[2] === 'function') onError = rest[2];
    }
  }

  const collectionName = target.collectionName;
  if (SKIP_COLLECTIONS.has(collectionName)) {
    if (target.__kind === 'doc') {
      onNext(makeDocSnapshot(target, null));
    } else {
      onNext(makeQuerySnapshot(collectionName, target.db, []));
    }
    return () => {};
  }

  let active = true;
  let lastSerialized: string | null = null;
  let running = false;

  const runFetch = async (forceEmit = false) => {
    if (!active || running) return;
    running = true;
    try {
      if (target.__kind === 'doc') {
        const raw = await fetchRawDoc(collectionName, target.id);
        if (!active) return;
        const serialized = JSON.stringify(raw ?? null);
        if (forceEmit || serialized !== lastSerialized) {
          lastSerialized = serialized;
          onNext(makeDocSnapshot(target, raw));
        }
      } else {
        const constraints = target.__kind === 'query' ? target.constraints : [];
        const queryArgs = extractD1QueryArgs(collectionName, constraints);
        const rows = await fetchRawList(queryArgs);
        if (!active) return;
        const processed = applyQueryConstraints(rows, constraints);
        const serialized = JSON.stringify(processed);
        if (forceEmit || serialized !== lastSerialized) {
          lastSerialized = serialized;
          onNext(makeQuerySnapshot(collectionName, target.db, processed));
        }
      }
    } catch (err) {
      if (active) onError(err);
    } finally {
      running = false;
    }
  };

  // 1. Initial load
  void runFetch(true);

  // 2. Instant refresh when any mutation touches this collection/doc
  const unsubMutation = subscribeD1Mutations((mutatedCol, mutatedId) => {
    if (mutatedCol !== collectionName) return;
    if (target.__kind === 'doc' && mutatedId && mutatedId !== target.id) return;
    void runFetch(false);
  });

  // 3. Refresh when auth state changes (e.g. after sign-in/sign-out)
  const unsubAuth = subscribeD1AuthRefresh(() => {
    lastSerialized = null;
    void runFetch(true);
  });

  // 4. Low-overhead background polling (only while tab is visible & online)
  const intervalId =
    typeof window !== 'undefined'
      ? window.setInterval(() => {
          if (
            document.visibilityState === 'visible' &&
            (typeof navigator === 'undefined' || navigator.onLine !== false)
          ) {
            void runFetch(false);
          }
        }, POLL_INTERVAL_MS)
      : null;

  const handleFocusOrVisible = () => {
    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      void runFetch(false);
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', handleFocusOrVisible);
    window.addEventListener('online', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);
  }

  return () => {
    active = false;
    unsubMutation();
    unsubAuth();
    if (intervalId !== null && typeof window !== 'undefined') {
      window.clearInterval(intervalId);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', handleFocusOrVisible);
      window.removeEventListener('online', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    }
  };
}

export function writeBatch(_db: any) {
  const ops: Array<() => Promise<void>> = [];
  return {
    set(ref: DocumentReference, data: Record<string, any>, options?: { merge?: boolean }) {
      ops.push(() => setDoc(ref, data, options));
      return this;
    },
    update(ref: DocumentReference, data: Record<string, any>) {
      ops.push(() => updateDoc(ref, data));
      return this;
    },
    delete(ref: DocumentReference) {
      ops.push(() => deleteDoc(ref));
      return this;
    },
    async commit() {
      await Promise.all(ops.map((op) => op()));
    },
  };
}

export async function runTransaction<T>(
  _db: any,
  updateFunction: (transaction: {
    get: (ref: DocumentReference) => Promise<any>;
    set: (ref: DocumentReference, data: Record<string, any>, options?: { merge?: boolean }) => any;
    update: (ref: DocumentReference, data: Record<string, any>) => any;
    delete: (ref: DocumentReference) => any;
  }) => Promise<T>
): Promise<T> {
  const staged: Array<() => Promise<void>> = [];
  const tx = {
    get(ref: DocumentReference) {
      return getDoc(ref);
    },
    set(ref: DocumentReference, data: Record<string, any>, options?: { merge?: boolean }) {
      staged.push(() => setDoc(ref, data, options));
      return tx;
    },
    update(ref: DocumentReference, data: Record<string, any>) {
      staged.push(() => updateDoc(ref, data));
      return tx;
    },
    delete(ref: DocumentReference) {
      staged.push(() => deleteDoc(ref));
      return tx;
    },
  };

  const result = await updateFunction(tx);
  for (const op of staged) {
    await op();
  }
  return result;
}
