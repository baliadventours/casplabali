import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import { ConvexHttpClient } from 'convex/browser';
import { makeFunctionReference } from 'convex/server';
import { APP_COLLECTIONS } from '../convex/collections.js';

const batchUpsertRef = makeFunctionReference<'mutation'>('documents:batchUpsertDocuments');

function sanitizeFirestoreValue(value: any): any {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') {
    // Firestore Timestamp
    if (typeof value.toDate === 'function') {
      return value.toDate().toISOString();
    }
    // Firestore DocumentReference
    if (typeof value.path === 'string' && typeof value.id === 'string' && value.firestore) {
      return value.path;
    }
    // Firestore GeoPoint
    if (
      typeof value.latitude === 'number' &&
      typeof value.longitude === 'number' &&
      Object.keys(value).length <= 3
    ) {
      return { latitude: value.latitude, longitude: value.longitude };
    }
    if (Array.isArray(value)) {
      return value.map(sanitizeFirestoreValue);
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = sanitizeFirestoreValue(v);
      }
    }
    return out;
  }
  return value;
}

function initFirebaseAdminDb() {
  let projectId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '';
  let databaseId =
    process.env.FIREBASE_DATABASE_ID ||
    process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID ||
    '(default)';

  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      projectId = projectId || cfg.projectId || '';
      databaseId = cfg.firestoreDatabaseId || databaseId;
    } catch {
      // ignore invalid config JSON
    }
  }

  if (!admin.apps.length) {
    const rawSvc = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (rawSvc) {
      const parsed = JSON.parse(rawSvc);
      admin.initializeApp({
        credential: admin.credential.cert(parsed),
        projectId: projectId || parsed.project_id,
      });
    } else {
      admin.initializeApp({
        credential: admin.credential.applicationDefault(),
        ...(projectId ? { projectId } : {}),
      });
    }
  }

  return databaseId && databaseId !== '(default)'
    ? getFirestore(admin.app(), databaseId)
    : getFirestore(admin.app());
}

async function runMigration() {
  const convexUrl = (process.env.CONVEX_URL || process.env.VITE_CONVEX_URL || '').trim();
  const workerSecret = (process.env.CONVEX_WORKER_SECRET || '').trim();

  if (!convexUrl) {
    throw new Error('CONVEX_URL or VITE_CONVEX_URL environment variable is required.');
  }
  if (!workerSecret) {
    throw new Error(
      'CONVEX_WORKER_SECRET environment variable is required (must match Convex dashboard env).'
    );
  }

  const dryRun = process.argv.includes('--dry-run');
  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const targetCollections = onlyArg
    ? onlyArg
        .slice('--only='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [...APP_COLLECTIONS];

  console.log('==============================================================');
  console.log(' Caspla Bali Group — Firestore -> Convex Migration Utility');
  console.log(` Target Convex URL : ${convexUrl}`);
  console.log(` Collections       : ${targetCollections.length}`);
  console.log(` Mode              : ${dryRun ? 'DRY RUN (no writes)' : 'LIVE MIGRATION'}`);
  console.log('==============================================================');

  const firestoreDb = initFirebaseAdminDb();
  const convex = new ConvexHttpClient(convexUrl);

  let totalDocs = 0;
  let totalInserted = 0;
  let totalUpdated = 0;

  for (const collection of targetCollections) {
    const snap = await firestoreDb.collection(collection).get();
    if (snap.empty) {
      console.log(`- ${collection}: 0 documents (skipped)`);
      continue;
    }

    const docs = snap.docs.map((docSnap) => ({
      docId: docSnap.id,
      data: sanitizeFirestoreValue({ id: docSnap.id, ...docSnap.data() }),
    }));

    totalDocs += docs.length;
    if (dryRun) {
      console.log(`- ${collection}: ${docs.length} documents ready for transfer`);
      continue;
    }

    const CHUNK_SIZE = 40;
    let colInserted = 0;
    let colUpdated = 0;

    for (let i = 0; i < docs.length; i += CHUNK_SIZE) {
      const chunk = docs.slice(i, i + CHUNK_SIZE);
      const res = (await convex.mutation(batchUpsertRef, {
        workerSecret,
        collection,
        documents: chunk,
      })) as { inserted?: number; updated?: number };

      colInserted += res?.inserted || 0;
      colUpdated += res?.updated || 0;
    }

    totalInserted += colInserted;
    totalUpdated += colUpdated;
    console.log(
      `✓ ${collection}: ${docs.length} docs (inserted: ${colInserted}, updated: ${colUpdated})`
    );
  }

  console.log('--------------------------------------------------------------');
  console.log(
    `Migration Complete. Total processed: ${totalDocs}, Inserted: ${totalInserted}, Updated: ${totalUpdated}`
  );
}

runMigration().catch((err) => {
  console.error('Migration failed:', err?.message || err);
  process.exit(1);
});
