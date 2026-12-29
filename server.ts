import express from "express";
import http from "http";
import path from "path";
import fs from "fs";
import dns from "dns/promises";
import crypto from "crypto";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import compression from "compression";
import axios from "axios";
import multer from "multer";
import admin from "firebase-admin";
import { getAdminApp, getAdminDb, safeVerifyIdToken, verifyAdmin, verifyUser, getDocViaRest, createDocViaRest, resolveGeminiApiKey, resolveAllGeminiApiKeys } from "./src/services/firebaseAdmin.js";
import { handleSendEmail } from "./src/services/emailHandler.js";
import { sendWhatsAppMessage, formatWhatsAppMessage, sendWhatsAppTemplateMessage } from "./src/services/whatsappHandler.js";
import { generateVoucherPdf } from "./src/services/email/voucherGenerator.js";
import { generateManifestPdf } from "./src/services/email/manifestGenerator.js";
import { resolveEmailConfig } from "./src/services/email/recipientResolver.js";
import { handleChatbotRequest } from "./src/services/chatbotHandler.js";
import { fallbackHtmlTemplate } from "./src/indexHtmlFallback.js";
import { registerLocalD1Routes } from "./worker/expressD1Routes.js";
import { resolveActorFromToken } from "./worker/d1Engine.js";
import { getLocalSqliteD1 } from "./worker/localSqliteD1.js";
import {
  escapeHtml,
  escapeJsonForHtmlScript,
  isBlockedIpOrHostname,
  isSafeExternalHttpUrl,
  isSafeStorageId,
  SAFE_IMAGE_MIME_TYPES,
} from "./src/lib/security.js";

function extractExpressToken(req: any): string | null {
  const authHeader = String(req.headers?.authorization || "");
  if (authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice(7).trim();
    if (bearer && bearer !== "undefined" && bearer !== "null") return bearer;
  }
  const cookieHeader = String(req.headers?.cookie || "");
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === "caspla_session") {
      const val = part.slice(eq + 1).trim();
      if (!val) return null;
      try {
        return decodeURIComponent(val);
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function resolveExpressActor(req: any) {
  const token = extractExpressToken(req);
  if (token) {
    try {
      const actor = await resolveActorFromToken(
        getLocalSqliteD1(),
        token,
        process.env.ADMIN_EMAIL || "baliadventours@gmail.com"
      );
      if (actor.authenticated) return actor;
    } catch {
      // ignore and fall back to Firebase check
    }
  }
  if (token) {
    const adminCheck = await verifyAdmin(token).catch(() => null);
    if (adminCheck?.isAdmin) {
      return {
        authenticated: true,
        isStaff: true,
        isManagerOrBoss: true,
        isBoss: true,
        uid: adminCheck.decodedToken?.uid || "admin",
        email: adminCheck.decodedToken?.email || "",
        role: "boss",
      };
    }
    try {
      const decoded = await safeVerifyIdToken(token);
      if (decoded?.uid) {
        return {
          authenticated: true,
          isStaff: false,
          isManagerOrBoss: false,
          isBoss: false,
          uid: decoded.uid,
          email: decoded.email || "",
          role: "customer",
        };
      }
    } catch {
      // unauthenticated
    }
  }
  return { authenticated: false, isStaff: false, isManagerOrBoss: false, isBoss: false, uid: null, email: null, role: "guest" };
}

function detectNodeImageMime(buf: Buffer): string | null {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return "image/png";
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "image/gif";
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return "image/webp";
  if (buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70) {
    const brand = buf.subarray(8, 12).toString("ascii");
    if (brand === "avif" || brand === "avis" || brand === "mif1") return "image/avif";
  }
  return null;
}

const expressRateBuckets = new Map<string, { count: number; resetAt: number }>();
function checkExpressRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = expressRateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    expressRateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

dotenv.config();

// const db = getAdminDb();

// Test environment variables
console.log("[Server] Checking environment variables...");
console.log(`[Server] GEMINI_API_KEY: ${process.env.GEMINI_API_KEY ? "CONFIGURED" : "MISSING"}`);
console.log(`[Server] FIREBASE_PROJECT_ID: ${process.env.VITE_FIREBASE_PROJECT_ID ? "CONFIGURED" : "MISSING"}`);
console.log(`[Server] OPENWA_API_KEY: ${process.env.OPENWA_API_KEY || process.env.WHAPI_TOKEN ? "CONFIGURED" : "MISSING"}`);
console.log(`[Server] RESEND_API_KEY: ${process.env.RESEND_API_KEY ? "CONFIGURED" : "MISSING"}`);
console.log(`[Server] SENDER_EMAIL: ${process.env.SENDER_EMAIL || "NOT SET (will use fallback)"}`);

// --- CONVERSANT FIRESTORE REST API HELPERS (BYPASS GCP ADC CONSTRAINTS FOR PREVIEWS) ---
function parseRestValue(value: any): any {
  if (!value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return parseInt(value.integerValue, 10);
  if ('doubleValue' in value) return parseFloat(value.doubleValue);
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) {
    const values = value.arrayValue.values || [];
    return values.map((v: any) => parseRestValue(v));
  }
  if ('mapValue' in value) {
    const fields = value.mapValue.fields || {};
    const res: any = {};
    for (const [k, v] of Object.entries(fields)) {
      res[k] = parseRestValue(v);
    }
    return res;
  }
  if ('nullValue' in value) return null;
  return value;
}

function parseRestDocument(doc: any) {
  if (!doc || !doc.fields) return null;
  const idStr = doc.name ? doc.name.split('/').pop() : '';
  const parsed: any = { id: idStr };
  for (const [key, val] of Object.entries(doc.fields)) {
    parsed[key] = parseRestValue(val);
  }
  return parsed;
}

async function fetchFromREST(
  collectionName: string,
  docId?: string,
  queryOptions?: { 
    whereFilters?: Array<{ field: string; op: 'EQUAL' | 'IN'; value: any }>;
    orderByField?: string;
    direction?: 'ASCENDING' | 'DESCENDING';
    limit?: number;
  }
) {
  let projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || 'gen-lang-client-0785892115';
  let databaseId = process.env.FIREBASE_DATABASE_ID || process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID || '(default)';
  let apiKey = '';

  try {
    const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
    if (fs.existsSync(configPath)) {
      const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
      projectId = config.projectId || projectId;
      databaseId = config.firestoreDatabaseId || databaseId;
      apiKey = config.apiKey || apiKey;
    }
  } catch (e) {}

  if (docId) {
    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/${collectionName}/${docId}${apiKey ? `?key=${apiKey}` : ''}`;
    const res = await axios.get(url);
    return parseRestDocument(res.data);
  } else {
    const structuredQuery: any = {
      from: [{ collectionId: collectionName }]
    };

    if (queryOptions?.whereFilters && queryOptions.whereFilters.length > 0) {
      if (queryOptions.whereFilters.length === 1) {
        const filter = queryOptions.whereFilters[0];
        structuredQuery.where = {
          fieldFilter: {
            field: { fieldPath: filter.field },
            op: filter.op,
            value: typeof filter.value === 'string' 
              ? { stringValue: filter.value }
              : (Array.isArray(filter.value) 
                ? { arrayValue: { values: filter.value.map(v => ({ stringValue: v })) } }
                : { booleanValue: filter.value })
          }
        };
      } else {
        structuredQuery.where = {
          compositeFilter: {
            op: 'AND',
            filters: queryOptions.whereFilters.map(f => ({
              fieldFilter: {
                field: { fieldPath: f.field },
                op: f.op,
                value: typeof f.value === 'string'
                  ? { stringValue: f.value }
                  : (Array.isArray(f.value)
                    ? { arrayValue: { values: f.value.map(v => ({ stringValue: v })) } }
                    : { booleanValue: f.value })
              }
            }))
          }
        };
      }
    }

    if (queryOptions?.orderByField) {
      structuredQuery.orderBy = [{
        field: { fieldPath: queryOptions.orderByField },
        direction: queryOptions.direction || 'ASCENDING'
      }];
    }

    if (queryOptions?.limit) {
      structuredQuery.limit = queryOptions.limit;
    }

    const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents:runQuery${apiKey ? `?key=${apiKey}` : ''}`;
    const res = await axios.post(url, { structuredQuery });
    
    const documents = (res.data || [])
      .map((item: any) => item.document ? parseRestDocument(item.document) : null)
      .filter(Boolean);
    
    return documents;
  }
}

// Robust Gemini API helper that uses verified active free-tier models with strict timeout & multi-key fallback protection.
export async function generateContentWithFallback(ai: any, params: any) {
  const modelsToTry = ["gemini-3.1-flash-lite", "gemini-4-hydrogen"];
  const requestedModel = params.model || "gemini-3.1-flash-lite";
  const deprecatedOrSlowModels = new Set([
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
    "gemini-1.5-flash",
    "gemini-flash-latest",
    "gemini-3-flash-preview",
    "gemini-3.8-flash",
    "gemini-3.5-flash-lite"
  ]);
  const initialModel = deprecatedOrSlowModels.has(requestedModel) ? "gemini-3.1-flash-lite" : requestedModel;
  const uniqueModels = Array.from(new Set([initialModel, ...modelsToTry]));

  // Build candidate AI clients from all available keys (Firestore key + env key)
  const { GoogleGenAI } = await import("@google/genai");
  const candidateKeys = await resolveAllGeminiApiKeys();
  const aiClients: any[] = [ai];
  for (const k of candidateKeys) {
    aiClients.push(
      new GoogleGenAI({
        apiKey: k,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } }
      })
    );
  }

  const callWithTimeout = async (client: any, callParams: any, timeoutMs = 20000) => {
    return await Promise.race([
      client.models.generateContent(callParams),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Gemini generation timed out after ${timeoutMs}ms`)), timeoutMs)
      )
    ]);
  };

  let lastError: any = null;
  for (const client of aiClients) {
    for (const model of uniqueModels) {
      try {
        console.log(`[Gemini Fallback Router] Attempting generation with model: ${model}`);
        const response = await callWithTimeout(client, {
          ...params,
          model: model
        });
        console.log(`[Gemini Fallback Router] Successfully generated content using model: ${model}`);
        return response;
      } catch (err: any) {
        lastError = err;
        const msg = String(err?.message || err || "");
        console.warn(`[Gemini Fallback Router] Failed with model ${model}:`, msg.slice(0, 200));

        // If this key has depleted prepayment credits (402) or is invalid (400/403), break model loop and try next API key client immediately!
        if (msg.includes("402") || msg.includes("prepayment credits") || msg.includes("API_KEY_INVALID")) {
          break;
        }

        if (params.config?.tools || params.tools) {
          try {
            console.log(`[Gemini Fallback Router] Retrying model ${model} without tools...`);
            const cleanParams = { ...params };
            if (cleanParams.config) {
              cleanParams.config = { ...cleanParams.config };
              delete cleanParams.config.tools;
            }
            delete cleanParams.tools;
            
            const response = await callWithTimeout(client, {
              ...cleanParams,
              model: model
            });
            console.log(`[Gemini Fallback Router] Successfully generated content (sans tools) using model: ${model}`);
            return response;
          } catch (retryErr: any) {
            console.warn(`[Gemini Fallback Router] Retry without tools also failed for ${model}:`, retryErr.message || retryErr);
          }
        }
      }
    }
  }
  throw lastError;
}

const MAX_UPLOADS_CACHE_ENTRIES = 50;
const MAX_UPLOADS_CACHE_BYTES = 25 * 1024 * 1024;
const uploadsMemoryCache = new Map<string, { buffer: Buffer; mimetype: string; name: string }>();
let uploadsMemoryCacheBytes = 0;

function setBoundedUploadCache(id: string, entry: { buffer: Buffer; mimetype: string; name: string }) {
  const existing = uploadsMemoryCache.get(id);
  if (existing) {
    uploadsMemoryCacheBytes -= existing.buffer.length;
    uploadsMemoryCache.delete(id);
  }
  if (entry.buffer.length > 5 * 1024 * 1024) {
    return;
  }
  uploadsMemoryCache.set(id, entry);
  uploadsMemoryCacheBytes += entry.buffer.length;
  while (
    uploadsMemoryCache.size > MAX_UPLOADS_CACHE_ENTRIES ||
    uploadsMemoryCacheBytes > MAX_UPLOADS_CACHE_BYTES
  ) {
    const oldestKey = uploadsMemoryCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = uploadsMemoryCache.get(oldestKey);
    if (oldest) uploadsMemoryCacheBytes -= oldest.buffer.length;
    uploadsMemoryCache.delete(oldestKey);
  }
}

function verifyExpressCsrfForCookieMutation(req: any): boolean {
  const authHeader = String(req.headers?.authorization || "");
  if (authHeader.startsWith("Bearer ") && authHeader.length > 7) {
    return true;
  }
  if (req.headers?.["x-requested-with"]) {
    return true;
  }
  const originHeader = String(req.headers?.origin || "").trim();
  if (!originHeader) {
    return false;
  }
  try {
    const originHost = new URL(originHeader).host.toLowerCase();
    const expectedHosts = new Set<string>();
    const forwardedHost = String(req.headers?.["x-forwarded-host"] || "").split(",")[0].trim().toLowerCase();
    const hostHeader = String(req.headers?.host || "").trim().toLowerCase();
    if (forwardedHost) expectedHosts.add(forwardedHost);
    if (hostHeader) expectedHosts.add(hostHeader);
    if (process.env.APP_URL) {
      try {
        expectedHosts.add(new URL(process.env.APP_URL).host.toLowerCase());
      } catch {}
    }
    return expectedHosts.has(originHost);
  } catch {
    return false;
  }
}

function resolveListenPort(): number {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--port=")) {
      const n = Number(arg.split("=")[1]);
      if (Number.isFinite(n) && n > 0) return n;
    } else if ((arg === "--port" || arg === "-p") && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  const envPort = Number(process.env.PORT);
  const isDev = process.env.NODE_ENV !== "production";
  // In Cloud Run dev containers, PORT=8080 may be set for the front proxy (nginx),
  // while the Node/Vite backend must listen on 3000 unless explicitly overridden.
  if (Number.isFinite(envPort) && envPort > 0 && !(isDev && envPort === 8080)) {
    return envPort;
  }
  return 3000;
}

function resolveListenHost(): string {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--host=")) {
      const h = arg.split("=")[1]?.trim();
      if (h) return h;
    } else if (arg === "--host" && argv[i + 1]) {
      const h = argv[i + 1].trim();
      if (h) return h;
    }
  }
  return process.env.HOST || "0.0.0.0";
}

// Start of server logic
export async function createServer() {
  let db: any = null;
  try {
    db = getAdminDb();
  } catch (err) {
    console.warn("[Server] Firebase Admin initialization skipped on startup:", (err as any)?.message || err);
  }
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "geolocation=(), microphone=()");
    if (req.secure || req.headers["x-forwarded-proto"] === "https") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });
  const httpServer = http.createServer(app);
  const PORT = resolveListenPort();

  app.get("/api/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      runtime: "node-express",
      database: "cloudflare-d1-local-sqlite",
      auth: "d1-native",
      port: PORT,
      uptime: Math.round(process.uptime()),
    });
  });

  app.set("trust proxy", 1);

  app.get("/api/runtime-config", (_req, res) => {
    res.status(200).json({
      runtime: "node-express",
      database: "d1",
    });
  });

  // --- REICON.DEV CATALOG SEARCH & ICON SVG API (READS FROM INSTALLED reicon-react) ---
  const reiconIconsDir = path.resolve(process.cwd(), "node_modules/reicon-react/icons");
  let cachedReiconIndex: Array<{ name: string; slug: string; search: string }> | null = null;

  const toReiconSlug = (pascalName: string): string =>
    pascalName
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/([A-Za-z])([0-9])/g, "$1-$2")
      .toLowerCase();

  const getReiconIndex = () => {
    if (cachedReiconIndex) return cachedReiconIndex;
    try {
      if (!fs.existsSync(reiconIconsDir)) {
        cachedReiconIndex = [];
        return cachedReiconIndex;
      }
      const files = fs.readdirSync(reiconIconsDir);
      cachedReiconIndex = files
        .filter((f) => f.endsWith(".js"))
        .map((f) => {
          const name = f.slice(0, -3);
          const slug = toReiconSlug(name);
          return {
            name,
            slug,
            search: `${name.toLowerCase()} ${slug.replace(/-/g, " ")}`,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
      return cachedReiconIndex;
    } catch {
      return [];
    }
  };

  const readReiconIconPayload = (iconName: string) => {
    if (!/^[A-Za-z0-9]+$/.test(iconName)) return null;
    const filePath = path.join(reiconIconsDir, `${iconName}.js`);
    if (!fs.existsSync(filePath)) return null;
    const content = fs.readFileSync(filePath, "utf-8");
    const slugMatch = content.match(/https:\/\/reicon\.dev\/icons\/([a-z0-9-]+)/i);
    const oMatch = content.match(/\bO:\s*`([\s\S]*?)`/);
    const fMatch = content.match(/\bF:\s*`([\s\S]*?)`/);
    const wrapSvg = (inner?: string | null) =>
      inner
        ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">${inner.trim()}</svg>`
        : null;
    return {
      name: iconName,
      slug: slugMatch?.[1] || toReiconSlug(iconName),
      outlineSvg: wrapSvg(oMatch?.[1]),
      filledSvg: wrapSvg(fMatch?.[1]),
    };
  };

  app.get("/api/reicons", (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase();
    const limitNum = Math.min(60, Math.max(1, Number(req.query.limit) || 32));
    const idx = getReiconIndex();

    const defaultFeatured = [
      "Box", "Package", "Gift", "Compass", "Map", "MapPoint", "Ship", "Anchor",
      "Waves", "WavePulse", "Swimming", "WaterSun", "Sun", "FoodTray", "CupHot",
      "HotDrink", "Coffee", "PizzaSlice", "Car", "Bus", "Camera", "TicketStar",
      "Crown", "Star", "Flag", "ShoppingBag", "Sparkles", "Mountain", "Globe",
      "BagHappy", "MaskHappy", "Calendar",
    ];

    let matches = idx;
    if (q) {
      const normalizedQ = q.replace(/https?:\/\/reicon\.dev\/icons\//gi, "").replace(/[^a-z0-9-\s]/gi, " ").trim();
      const terms = normalizedQ.split(/[\s-]+/).filter(Boolean);
      matches = idx.filter((item) => terms.every((t) => item.search.includes(t)));
    } else {
      const byName = new Map(idx.map((it) => [it.name.toLowerCase(), it]));
      const picked = defaultFeatured
        .map((n) => byName.get(n.toLowerCase()))
        .filter((x): x is { name: string; slug: string; search: string } => Boolean(x));
      matches = picked.length > 0 ? picked : idx.slice(0, limitNum);
    }

    const items = matches
      .slice(0, limitNum)
      .map((m) => readReiconIconPayload(m.name))
      .filter(Boolean);

    res.status(200).json({ total: idx.length, count: items.length, items });
  });

  app.get("/api/reicons/icon/:name", (req, res) => {
    const raw = String(req.params.name || "")
      .replace(/https?:\/\/reicon\.dev\/icons\//gi, "")
      .trim();
    const cleanedSlug = raw.toLowerCase().replace(/[^a-z0-9-]/g, "");
    const idx = getReiconIndex();
    const found =
      idx.find((it) => it.name.toLowerCase() === raw.toLowerCase()) ||
      idx.find((it) => it.slug === cleanedSlug) ||
      idx.find((it) => it.name.toLowerCase() === cleanedSlug.replace(/-/g, ""));

    if (!found) {
      return res.status(404).json({ error: `Icon "${raw}" not found in Reicon catalog.` });
    }
    const payload = readReiconIconPayload(found.name);
    if (!payload) {
      return res.status(404).json({ error: `Unable to read icon "${found.name}".` });
    }
    res.status(200).json(payload);
  });

  app.use(compression());
  app.use(express.json({ limit: "10mb" }));
  registerLocalD1Routes(app, {
    sendEmail: (payload) => handleSendEmail(payload as any),
  });

  // Configure multer for in-memory file uploads (max 10MB)
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 10 * 1024 * 1024,
    },
  });

  // API Route: Safe Image Upload Proxy (stores in Firestore uploads collection + memory/disk cache)
  app.post("/api/upload", upload.single("image"), async (req: any, res: any) => {
    try {
      if (!verifyExpressCsrfForCookieMutation(req)) {
        return res.status(403).json({ error: "Forbidden: Invalid request origin." });
      }
      const actor = await resolveExpressActor(req);
      if (!actor.authenticated) {
        return res.status(401).json({ error: "Unauthorized: Sign in required to upload files." });
      }
      if (!req.file) {
        return res.status(400).json({ error: "No file uploaded" });
      }

      const file = req.file;
      const normalizedMime = String(file.mimetype || "").toLowerCase().split(";")[0].trim();
      const detectedMime = detectNodeImageMime(file.buffer);
      if (!detectedMime || !SAFE_IMAGE_MIME_TYPES.has(normalizedMime)) {
        return res.status(415).json({ error: "Unsupported or invalid image file. Only genuine JPEG, PNG, WebP, GIF, and AVIF images are allowed." });
      }
      file.mimetype = detectedMime;
      const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9_.-]/g, "_");
      const base64Data = file.buffer.toString("base64");

      // 1. Primary path: Store in Firestore `uploads` collection via REST (persists in Firebase database)
      if (file.buffer.length < 750000) {
        try {
          const restData = await createDocViaRest("uploads", {
            name: sanitizedName,
            mimetype: file.mimetype || "image/webp",
            base64: base64Data,
            createdAt: new Date().toISOString()
          }, req);

          if (restData && restData.name) {
            const docId = restData.name.split("/").pop();
            if (docId) {
              setBoundedUploadCache(docId, {
                buffer: file.buffer,
                mimetype: file.mimetype || "image/webp",
                name: sanitizedName
              });
              const downloadUrl = `/api/uploads/${docId}`;
              console.log("[Server Upload] Firestore upload successful! URL:", downloadUrl);
              return res.json({ success: true, url: downloadUrl });
            }
          }
        } catch (restErr: any) {
          console.warn("[Server Upload] Firestore REST upload warning:", restErr.message || restErr);
        }
      }

      // 2. Resilient fallback: Store in local disk + memory cache and serve via /api/uploads/:id
      const localId = `img_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
      setBoundedUploadCache(localId, {
        buffer: file.buffer,
        mimetype: file.mimetype || "image/webp",
        name: sanitizedName
      });

      try {
        const uploadsDir = path.resolve(process.cwd(), "public", "uploads");
        if (!fs.existsSync(uploadsDir)) {
          fs.mkdirSync(uploadsDir, { recursive: true });
        }
        fs.writeFileSync(path.join(uploadsDir, localId), file.buffer);
        fs.writeFileSync(path.join(uploadsDir, `${localId}.meta.json`), JSON.stringify({
          mimetype: file.mimetype || "image/webp",
          name: sanitizedName
        }));
      } catch (diskErr) {
        // Ignore disk write issues if read-only fs
      }

      const downloadUrl = `/api/uploads/${localId}`;
      console.log("[Server Upload] Local/Memory upload successful! URL:", downloadUrl);
      return res.json({ success: true, url: downloadUrl });
    } catch (error: any) {
      console.error("[Server Upload] Critical error:", error);
      res.status(500).json({ error: "Failed to upload image" });
    }
  });

  // API Route: Serve files from memory cache, disk cache, or Firestore uploads collection
  app.get("/api/uploads/:id", async (req: any, res: any) => {
    try {
      const id = String(req.params.id || "").trim();
      if (!isSafeStorageId(id)) {
        return res.status(400).send("Invalid file identifier");
      }

      // 1. Check in-memory cache first (0ms)
      const cached = uploadsMemoryCache.get(id);
      if (cached) {
        const safeMime = SAFE_IMAGE_MIME_TYPES.has(String(cached.mimetype || "").toLowerCase())
          ? cached.mimetype
          : "image/webp";
        res.setHeader("Content-Type", safeMime);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Disposition", "inline");
        res.setHeader("Cache-Control", "public, max-age=31536000");
        return res.end(cached.buffer);
      }

      // 2. Check local disk cache if present (strictly confined inside public/uploads)
      const uploadsDir = path.resolve(process.cwd(), "public", "uploads");
      const diskPath = path.resolve(uploadsDir, id);
      if (!diskPath.startsWith(uploadsDir + path.sep)) {
        return res.status(400).send("Invalid file path");
      }
      if (fs.existsSync(diskPath)) {
        let mimetype = "image/webp";
        const metaPath = `${diskPath}.meta.json`;
        if (fs.existsSync(metaPath)) {
          try {
            const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
            if (SAFE_IMAGE_MIME_TYPES.has(String(meta.mimetype || "").toLowerCase())) {
              mimetype = meta.mimetype;
            }
          } catch (e) {}
        }
        const buffer = fs.readFileSync(diskPath);
        setBoundedUploadCache(id, { buffer, mimetype, name: id });
        res.setHeader("Content-Type", mimetype);
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Content-Disposition", "inline");
        res.setHeader("Cache-Control", "public, max-age=31536000");
        return res.end(buffer);
      }

      // 3. Fetch from Firestore `uploads` collection via REST (fast, no Admin SDK gRPC timeout)
      let data: any = await getDocViaRest("uploads", id, undefined, req);
      if (!data) {
        try {
          const adminDb = getAdminDb();
          const docSnap = await adminDb.collection("uploads").doc(id).get();
          if (docSnap.exists) {
            data = docSnap.data();
          }
        } catch (e) {}
      }

      if (!data || !data.base64) {
        return res.status(404).send("File not found");
      }

      const buffer = Buffer.from(data.base64, "base64");
      const mimetype = SAFE_IMAGE_MIME_TYPES.has(String(data.mimetype || "").toLowerCase())
        ? data.mimetype
        : "application/octet-stream";
      setBoundedUploadCache(id, { buffer, mimetype, name: data.name || id });
      res.setHeader("Content-Type", mimetype);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "public, max-age=31536000");
      return res.end(buffer);
    } catch (error: any) {
      console.error("[Serve File Error]:", error);
      return res.status(500).send("Error serving file");
    }
  });

  // API Route: Send Email
  app.post("/api/send-email", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      console.log(`[API /api/send-email] Request received. To: ${req.body.to}, Type: ${req.body.type}`);
      
      const result = await handleSendEmail(req.body, authHeader);
      console.log(`[API /api/send-email] Success:`, result);
      res.json(result);
    } catch (error: any) {
      console.error("[Email Proxy Error]:", error);
      res.status(500).json({ 
        error: error.message || "Internal server error"
      });
    }
  });

  // API Route: Image Proxy to bypass Hotlinking/Referer protections on ImgBB and other CDNs
  app.get("/api/image-proxy", async (req, res) => {
    try {
      const clientIp = String(req.ip || req.socket?.remoteAddress || "unknown");
      if (!checkExpressRateLimit(`imgproxy:${clientIp}`, 60, 60 * 1000)) {
        return res.status(429).send("Too many requests");
      }

      const imageUrl = String(req.query.url || "").trim();
      if (!imageUrl) {
        return res.status(400).send("url query parameter is required");
      }

      const ALLOWED_RASTER = new Set([
        "image/jpeg",
        "image/png",
        "image/webp",
        "image/gif",
        "image/avif",
      ]);

      let currentCheck = isSafeExternalHttpUrl(imageUrl);
      if (!currentCheck.safe || !currentCheck.parsed) {
        return res.status(400).send(currentCheck.reason || "Blocked URL");
      }
      let currentUrl = currentCheck.parsed;
      let finalResponse: any = null;

      for (let hop = 0; hop <= 3; hop += 1) {
        const hostname = currentUrl.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
        if (isBlockedIpOrHostname(hostname)) {
          return res.status(403).send("Blocked host");
        }
        try {
          const resolved = await dns.lookup(hostname, { all: true });
          if (!resolved.length || resolved.some((r) => isBlockedIpOrHostname(r.address))) {
            return res.status(403).send("Blocked resolved IP address");
          }
        } catch {
          return res.status(502).send("Unable to resolve host");
        }

        const resp = await axios.get(currentUrl.toString(), {
          responseType: "arraybuffer",
          maxContentLength: 10 * 1024 * 1024,
          maxRedirects: 0,
          validateStatus: (s) => s >= 200 && s < 400,
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Referer": `${currentUrl.protocol}//${currentUrl.host}/`,
            "Accept": "image/avif,image/webp,image/png,image/jpeg,image/gif",
          },
          timeout: 10000,
        });

        if (resp.status >= 300 && resp.status < 400) {
          const loc = String(resp.headers["location"] || "").trim();
          if (!loc || hop === 3) {
            return res.status(400).send("Too many or invalid redirects");
          }
          const resolvedRedirect = new URL(loc, currentUrl).toString();
          currentCheck = isSafeExternalHttpUrl(resolvedRedirect);
          if (!currentCheck.safe || !currentCheck.parsed) {
            return res.status(403).send("Blocked redirect target");
          }
          currentUrl = currentCheck.parsed;
          continue;
        }

        finalResponse = resp;
        break;
      }

      if (!finalResponse) {
        return res.status(502).send("Error proxying image");
      }

      const rawContentType = typeof finalResponse.headers["content-type"] === "string"
        ? finalResponse.headers["content-type"].split(";")[0].trim().toLowerCase()
        : "";
      if (!ALLOWED_RASTER.has(rawContentType)) {
        return res.status(415).send("Proxied resource is not a supported raster image");
      }

      res.setHeader("Content-Type", rawContentType);
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Cache-Control", "public, max-age=2592000");

      res.send(Buffer.from(finalResponse.data));
    } catch (error: any) {
      console.error("[Image Proxy Error]:", error.message || error);
      res.status(500).send("Error proxying image");
    }
  });

  // API Route: Email Diagnostic (Admin Only)
  app.get("/api/admin/email-diagnostic", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith("Bearer ") ? authHeader.split("Bearer ")[1] : undefined;
      const authResult = await verifyAdmin(idToken);
      if (!authResult.isAdmin) {
        return res.status(403).json({ error: "Unauthorized: Admin access required." });
      }
      // Use the safe resolver which handles Admin SDK and REST fallbacks
      const resolvedConfig = await resolveEmailConfig();

      // Fetch email_logs via Admin SDK first
      let logs: any[] = [];
      let firestoreConfigFound = false;

      try {
        const db = getAdminDb();
        const logsSnap = await db.collection("email_logs").orderBy("createdAt", "desc").limit(30).get();
        firestoreConfigFound = true;
        if (!logsSnap.empty) {
          logs = logsSnap.docs.map((doc: any) => {
            const data = doc.data() || {};
            return {
              id: doc.id,
              ...data,
              createdAt: data.createdAt ? (typeof data.createdAt.toDate === 'function' ? data.createdAt.toDate().toISOString() : data.createdAt) : undefined
            };
          });
        }
      } catch (sdkErr: any) {
        console.warn("[Diagnostic Admin SDK logs fetch failed, trying REST fallback]:", sdkErr.message);
        
        // Fetch email_logs via REST API as fallback
        const rootPath = process.cwd();
        const configPath = path.resolve(rootPath, "firebase-applet-config.json");

        if (fs.existsSync(configPath)) {
          firestoreConfigFound = true;
          const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
          const projectId = config.projectId;
          const databaseId = config.firestoreDatabaseId || "(default)";
          const apiKey = config.apiKey;
          const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents/email_logs?key=${apiKey}&pageSize=30`;
          
          try {
            const restRes = await axios.get(url);
            if (restRes.data && restRes.data.documents) {
              logs = restRes.data.documents.map((doc: any) => {
                const fields = doc.fields || {};
                const mapped: Record<string, any> = {};
                for (const [key, val] of Object.entries(fields)) {
                  const v = val as any;
                  if ('stringValue' in v) mapped[key] = v.stringValue;
                  else if ('booleanValue' in v) mapped[key] = v.booleanValue;
                  else if ('integerValue' in v) mapped[key] = parseInt(v.integerValue, 10);
                  else if ('doubleValue' in v) mapped[key] = parseFloat(v.doubleValue);
                }
                return {
                  id: doc.name.split("/").pop(),
                  ...mapped,
                  createdAt: doc.createTime
                };
              });
            }
          } catch (restErr: any) {
            console.warn("[Diagnostic REST logs fetch failed]:", restErr.message);
          }
        }
      }

      // Safely mask secret values
      const maskSecret = (val: string) => {
        if (!val) return "undefined/empty";
        const trimmed = val.trim();
        if (trimmed.length < 8) return `present (length: ${trimmed.length})`;
        return `${trimmed.substring(0, 4)}...${trimmed.substring(trimmed.length - 4)} (length: ${trimmed.length})`;
      };

      res.json({
        success: true,
        firestoreConfigFound,
        activeEnvironment: {
          NODE_ENV: process.env.NODE_ENV,
          DEFAULT_EMAIL_PROVIDER: process.env.DEFAULT_EMAIL_PROVIDER,
          MAILJET_API_KEY_ENV_EXISTS: !!process.env.MAILJET_API_KEY,
          MAILJET_API_SECRET_ENV_EXISTS: !!process.env.MAILJET_API_SECRET,
          RESEND_API_KEY_ENV_EXISTS: !!process.env.RESEND_API_KEY,
        },
        resolvedConfiguration: {
          emailProvider: resolvedConfig.emailProvider,
          senderEmail: resolvedConfig.senderEmail,
          senderName: resolvedConfig.senderName,
          adminNotificationEmail: resolvedConfig.adminNotificationEmail,
          emailApiKey_masked: maskSecret(resolvedConfig.emailApiKey),
          emailApiKey_has_colon: resolvedConfig.emailApiKey ? resolvedConfig.emailApiKey.includes(":") : false
        },
        recentLogs: logs
      });
    } catch (err: any) {
      console.error("[Email Diagnostic Error]:", err);
      res.status(500).json({ error: err.message || "Diagnostic check failed" });
    }
  });

  // API Routes: Legacy Admin SDK Backup/Restore retired in favor of Boss-only direct Firestore engine
  app.get("/api/admin/backup", async (req, res) => {
    const authHeader = req.headers.authorization;
    const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
    const authResult = await verifyAdmin(idToken);
    if (!authResult.isAdmin) {
      return res.status(403).json({ error: "Unauthorized: Boss (Superadmin) access required." });
    }
    return res.status(410).json({
      error: "This legacy endpoint has been replaced by the direct Firestore Backup, Restore & Reset console in Admin Settings.",
    });
  });

  app.post("/api/admin/restore", async (req, res) => {
    const authHeader = req.headers.authorization;
    const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
    const authResult = await verifyAdmin(idToken);
    if (!authResult.isAdmin) {
      return res.status(403).json({ error: "Unauthorized: Boss (Superadmin) access required." });
    }
    return res.status(410).json({
      error: "This legacy endpoint has been replaced by the direct Firestore Backup, Restore & Reset console in Admin Settings.",
    });
  });

  // API Route: AI Hub Content Generator (Admin Only)
  app.post("/api/admin/generate-ai-hub", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;

      const adminAuth = await verifyAdmin(idToken);
      if (!adminAuth.isAdmin) {
        return res.status(403).json({ error: "Unauthorized: Admin access required for content generation." });
      }

      const { type, prompt, category, apiKey: bodyApiKey } = req.body;
      if (!type || !prompt || !category) {
        return res.status(400).json({ error: "Missing required fields: type, prompt, category." });
      }

      const apiKey = await resolveGeminiApiKey(bodyApiKey, req);
      if (!apiKey) {
        return res.status(400).json({ error: "Gemini API Key is not configured on the server." });
      }

      const { GoogleGenAI, Type } = await import("@google/genai");
      const ai = new GoogleGenAI({ apiKey });

      if (type === 'faq') {
        const response = await generateContentWithFallback(ai, {
          model: "gemini-3.1-flash-lite",
          contents: `Create exactly 3 relevant, highly human questions and highly detailed, expert answers about: "${prompt}" in the category: "${category}".
          For Bali Tourism SEO, provide informative responses containing specific Balinese words (like "Kulkul", "Warung", "Santi", "Sari", "Pura") with exact explanations. Keep the language natural, helpful, and highly detailed.
          Respond in JSON format complying with the schema.`,
          config: {
            systemInstruction: "You are an expert Bali SEO content generator for Bali Adventours. You generate helpful travel FAQs that search engines love.",
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  question: { type: Type.STRING },
                  answer: { type: Type.STRING }
                },
                required: ["question", "answer"]
              }
            }
          }
        });

        const text = response.text || "";
        res.status(200).json({ data: JSON.parse(text) });
      } else {
        // Tips
        const response = await generateContentWithFallback(ai, {
          model: "gemini-3.1-flash-lite",
          contents: `Create a single highly actionable, incredibly detailed, specific Travel Tip about: "${prompt}" under the category: "${category}".
          Write a short title and paragraph-length content containing local Balinese terms or culture insights. Avoid generic ideas.
          Respond in JSON format complying with the schema.`,
          config: {
            systemInstruction: "You are an expert Bali Travel Advisor for Bali Adventours. You generate premium travel tips and insights.",
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                content: { type: Type.STRING }
              },
              required: ["title", "content"]
            }
          }
        });

        const text = response.text || "";
        res.status(200).json({ data: JSON.parse(text) });
      }

    } catch (error: any) {
      console.error("[AI Content Gen Error]:", error);
      res.status(500).json({ error: error.message || "Failed to generate AI contents." });
    }
  });

  // API Route: AI Grounded Concierge Search & Chat (Public, rate-limited)
  app.post("/api/gemini/ask-concierge", async (req, res) => {
    try {
      if (!checkExpressRateLimit(`ai:${req.ip}`, 15, 10 * 60 * 1000)) {
        return res.status(429).json({ error: "Too many concierge requests. Please wait a few minutes." });
      }
      const { query } = req.body;
      if (!query || typeof query !== 'string') {
        return res.status(400).json({ error: "Missing query or invalid input." });
      }

      const apiKey = await resolveGeminiApiKey(undefined, req);
      if (!apiKey) {
        return res.status(400).json({ error: "Gemini API service is currently not configured on this server." });
      }

      const { GoogleGenAI } = await import("@google/genai");
      const ai = new GoogleGenAI({ apiKey });

      let response;
      let fellBack = false;

      try {
        response = await generateContentWithFallback(ai, {
          model: "gemini-3.1-flash-lite",
          contents: query,
          config: {
            systemInstruction: `You are the Grounded AI Travel Concierge for "Bali Adventours", an ultra-premium tour operator, private driver service, and local adventure curator in Bali, Indonesia. 
            Your goal is to answer tourist questions with absolute accuracy, providing real-world context gathered from search results.
            
            STYLE & GUIDELINES:
            - Use a warm, authentic, local-expert Balinese-friendly tone (e.g. "Suksma!", "Selamat Siang!").
            - Avoid generic or vague advice. Quote prices in Indonesian Rupiah (IDR) where appropriate.
            - Structure your answer cleanly with paragraphs. Do not use complex tables.
            - Keep your response friendly and highly informative.`,
            tools: [{ googleSearch: {} }]
          }
        });
      } catch (err: any) {
        const errMsg = (err.message || "").toLowerCase();
        // If the query exceeds quota, rate limits (429), or says resource is exhausted, fall back to core AI model
        if (
          errMsg.includes("quota") || 
          errMsg.includes("exhausted") || 
          errMsg.includes("rate") || 
          errMsg.includes("429") || 
          errMsg.includes("limit") ||
          errMsg.includes("experiencing high demand") ||
          errMsg.includes("unavailable")
        ) {
          console.warn("[Grounded Concierge Warning] Google Search Grounding quota or access limited. Falling back to Core Knowledge AI generation...");
          fellBack = true;

          response = await generateContentWithFallback(ai, {
            model: "gemini-2.5-flash",
            contents: query,
            config: {
              systemInstruction: `You are the AI Travel Concierge for "Bali Adventours", an ultra-premium tour operator, private driver service, and local adventure curator in Bali, Indonesia. 
              Your goal is to answer tourist questions with absolute accuracy, using your core knowledge.
              
              STYLE & GUIDELINES:
              - Use a warm, authentic, local-expert Balinese-friendly tone (e.g. "Suksma!", "Selamat Siang!").
              - Avoid generic or vague advice. Quote prices in Indonesian Rupiah (IDR) where appropriate.
              - Structure your answer cleanly with paragraphs. Do not use complex tables.
              - Keep your response friendly and highly informative.`
            }
          });
        } else {
          // If it is another kind of error entirely, bubble it
          throw err;
        }
      }

      // Extract the answer content
      const answer = response.text || "I was unable to search for this information. Please try rephrasing.";

      // Extract search grounding metadata sources/citations if present
      const sources: { title: string; url: string }[] = [];
      const candidate = response.candidates?.[0];
      const groundingMetadata = candidate?.groundingMetadata;
      const groundingChunks = groundingMetadata?.groundingChunks;

      if (Array.isArray(groundingChunks)) {
        groundingChunks.forEach(chunk => {
          const web = chunk.web;
          if (web && web.uri) {
            sources.push({
              title: web.title || "Reference Source",
              url: web.uri
            });
          }
        });
      }

      // De-duplicate sources
      const uniqueSources = Array.from(new Map(sources.map(item => [item.url, item])).values());

      res.status(200).json({ 
        answer,
        sources: uniqueSources,
        fellBack
      });

    } catch (error: any) {
      console.error("[Grounded Concierge Error]:", error);
      res.status(500).json({ error: error.message || "Failed to process chat consultation." });
    }
  });

  // API Route: Generate Tour Data (Staff/Admin only)
  app.post("/api/gemini/generate-tour", async (req, res) => {
    try {
      const actor = await resolveExpressActor(req);
      if (!actor.isStaff) {
        return res.status(403).json({ error: "Unauthorized: Staff access required." });
      }
      const { prompt } = req.body;
      if (!prompt) {
        return res.status(400).json({ error: "Missing required field: prompt" });
      }

      const finalKey = await resolveGeminiApiKey(undefined, req);
      if (!finalKey) {
        return res.status(400).json({ error: "Gemini API Key is not configured on the server." });
      }

      const { GoogleGenAI, Type } = await import("@google/genai");
      const ai = new GoogleGenAI({
        apiKey: finalKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const response = await generateContentWithFallback(ai, {
        model: "gemini-3.1-flash-lite",
        contents: prompt,
        config: {
          systemInstruction: `You are a professional travel tour designer for a luxury tour company in Bali called "Bali Adventours".
Your task is to take a rough prompt or itinerary list and transform it into a highly detailed, professional tour description.

VOICE & STYLE:
- Avoid "corporate" or overly polished "marketing" speak.
- Use a storytelling, authentic, and conversational tone, as if a local friend is explaining the experience.
- Focus on the sensory details—the sounds, sights, and feelings—of the experience.
- Keep the language inviting and warm, not just a list of facts.

ITINERARY RULES:
- The first item in the itinerary MUST ALWAYS be "Pick up from the hotel" with a professional description of the meeting and transport.
- The last item in the itinerary MUST ALWAYS be "Back to hotel" with a description of the return journey and drop-off.
- Ensure the middle items flow logically like a real day's adventure.

The output MUST be in valid JSON format according to the schema provided.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: "Catchy and professional tour title" },
              description: { type: Type.STRING, description: "Detailed and engaging tour description" },
              duration: { type: Type.STRING, description: "Estimated duration e.g. '8 Hours' or 'Full Day'" },
              highlights: { 
                type: Type.ARRAY, 
                items: { type: Type.STRING },
                description: "Top 4-6 key features or highlights of the tour"
              },
              inclusions: { 
                type: Type.ARRAY, 
                items: { type: Type.STRING },
                description: "What's included (e.g. Private transport, Entrance fees, Mineral water)"
              },
              exclusions: { 
                type: Type.ARRAY, 
                items: { type: Type.STRING },
                description: "What's NOT included (e.g. Personal expenses, Tips, Lunch)"
              },
              itinerary: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    day: { type: Type.NUMBER },
                    title: { type: Type.STRING },
                    description: { type: Type.STRING }
                  },
                  required: ["day", "title", "description"]
                },
                description: "Chronological list of activities"
              },
              importantInfo: { type: Type.STRING, description: "Brief important notes for the traveler" }
            },
            required: ["title", "description", "duration", "highlights", "inclusions", "exclusions", "itinerary"]
          }
        }
      });

      let text = response.text || "";
      if (text.includes("```json")) {
        text = text.split("```json")[1].split("```")[0].trim();
      } else if (text.includes("```")) {
        text = text.split("```")[1].split("```")[0].trim();
      }

      res.json(JSON.parse(text));
    } catch (error: any) {
      console.error("[Generate Tour Server Error]:", error);
      res.status(500).json({ error: error.message || "Failed to generate tour" });
    }
  });

  // API Route: Generate Inventory Item (Staff/Admin only)
  app.post("/api/gemini/generate-inventory", async (req, res) => {
    try {
      const actor = await resolveExpressActor(req);
      if (!actor.isStaff) {
        return res.status(403).json({ error: "Unauthorized: Staff access required." });
      }
      const { prompt, category, title } = req.body;
      if (!prompt && !title) {
        return res.status(400).json({ error: "Missing required field: prompt or title" });
      }

      const finalKey = await resolveGeminiApiKey(undefined, req);
      if (!finalKey) {
        return res.status(400).json({ error: "Gemini API Key is not configured on the server." });
      }

      const { GoogleGenAI, Type } = await import("@google/genai");
      const ai = new GoogleGenAI({
        apiKey: finalKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const itemType = category ? String(category).replace(/s$/, '') : 'inventory item';
      const userPrompt = prompt?.trim()
        ? `Item Category: ${itemType}\nCurrent Title: ${title || 'Not set'}\nInstructions: ${prompt.trim()}`
        : `Write a compelling commercial description, duration/schedule, and key inclusions for a Bali ${itemType} titled "${title}".`;

      const response = await generateContentWithFallback(ai, {
        model: "gemini-3.1-flash-lite",
        contents: userPrompt,
        config: {
          systemInstruction: `You are an expert product copywriter for "Caspla Bali Group / Bali Adventours".
Create an inviting, authentic, and conversion-focused description, suggested title, duration/schedule, and 3-5 inclusions for the requested Bali ${itemType} (Activity, Meal, Rental, or Merchandise).
Respond strictly in valid JSON matching the schema.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: "Catchy product title" },
              description: { type: Type.STRING, description: "Engaging 2-3 paragraph product description" },
              duration: { type: Type.STRING, description: "Duration or schedule e.g. '4 Hours', 'Lunch / Dinner', or '24 Hours'" },
              inclusions: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: "3 to 5 key inclusions or features"
              }
            },
            required: ["title", "description", "duration", "inclusions"]
          }
        }
      });

      let text = response.text || "";
      if (text.includes("```json")) {
        text = text.split("```json")[1].split("```")[0].trim();
      } else if (text.includes("```")) {
        text = text.split("```")[1].split("```")[0].trim();
      }

      res.json(JSON.parse(text));
    } catch (error: any) {
      console.error("[Generate Inventory Server Error]:", error);
      res.status(500).json({ error: error.message || "Failed to generate inventory description" });
    }
  });

  // API Route: Generate Blog Post Data (Staff/Admin only)
  app.post("/api/gemini/generate-blog", async (req, res) => {
    try {
      const actor = await resolveExpressActor(req);
      if (!actor.isStaff) {
        return res.status(403).json({ error: "Unauthorized: Staff access required." });
      }
      const { prompt } = req.body;
      if (!prompt) {
        return res.status(400).json({ error: "Missing required field: prompt" });
      }

      const finalKey = await resolveGeminiApiKey(undefined, req);
      if (!finalKey) {
        return res.status(400).json({ error: "Gemini API Key is not configured on the server." });
      }

      const { GoogleGenAI, Type } = await import("@google/genai");
      const ai = new GoogleGenAI({
        apiKey: finalKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const response = await generateContentWithFallback(ai, {
        model: "gemini-3.1-flash-lite",
        contents: prompt,
        config: {
          systemInstruction: `You are a professional travel blogger and SEO expert writing for "Bali Adventours".
Your task is to write high-quality, engaging, and SEO-optimized blog posts about Bali and travel.

VOICE & STYLE:
- Use an inspiring, adventurous, yet helpful tone.
- Write in English but feel free to use local Balinese/Indonesian terms with brief explanations where appropriate (e.g., "Canang Sari").
- The content should be informative, providing real value to travelers (tips, hidden gems, cultural etiquette).
- Use proper HTML formatting inside the 'content' field (h2, h3, p, ul, li) for readability.
- The content should be at least 600-800 words long.

The output MUST be in valid JSON format including title, excerpt, full HTML content, category, and tags.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING, description: "Captivating SEO-friendly blog title" },
              excerpt: { type: Type.STRING, description: "A short, intriguing 2-sentence summary to encourage clicks" },
              content: { type: Type.STRING, description: "Full blog post content with HTML tags (h2, h3, p, ul, li)" },
              category: { type: Type.STRING, description: "Best matching category (e.g., Adventure, Culture, Food, Guide, News)" },
              tags: { 
                type: Type.ARRAY, 
                items: { type: Type.STRING },
                description: "4-6 relevant SEO tags"
              }
            },
            required: ["title", "excerpt", "content", "category", "tags"]
          }
        }
      });

      let text = response.text || "";
      if (text.includes("```json")) {
        text = text.split("```json")[1].split("```")[0].trim();
      } else if (text.includes("```")) {
        text = text.split("```")[1].split("```")[0].trim();
      }

      res.json(JSON.parse(text));
    } catch (error: any) {
      console.error("[Generate Blog Server Error]:", error);
      res.status(500).json({ error: error.message || "Failed to generate blog post" });
    }
  });

  // API Route: Generate Itinerary (Public/Admin proxy)
  app.post("/api/gemini/generate-itinerary", async (req, res) => {
    try {
      const { userData, apiKey } = req.body;
      if (!userData) {
        return res.status(400).json({ error: "Missing required field: userData" });
      }

      const finalKey = await resolveGeminiApiKey(apiKey, req);
      if (!finalKey) {
        return res.status(400).json({ error: "Gemini API Key is not configured on the server." });
      }

      // Fetch active tours context from REST (fast, avoids Admin SDK timeout)
      let availableTours: any[] = [];
      try {
        const toursRest = await fetchFromREST('tours', undefined, {
          whereFilters: [{ field: 'status', op: 'EQUAL', value: 'active' }],
          limit: 20
        });
        availableTours = (toursRest || []).map((t: any) => ({
          id: t.id,
          title: t.title,
          slug: t.slug,
          category: t.category,
          highlights: Array.isArray(t.highlights) ? t.highlights.join(', ') : ''
        }));
      } catch (restErr: any) {
        console.warn("[Itinerary Fetch REST warning]:", restErr.message);
      }

      const { GoogleGenAI, Type } = await import("@google/genai");
      const ai = new GoogleGenAI({
        apiKey: finalKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const prompt = `
        Create a detailed Bali travel itinerary for:
        Name: ${userData.name}
        From: ${userData.from}
        Dates/Trip Timing: ${userData.tripTiming}
        Duration: ${userData.duration} Days
        Travelers: ${userData.persons} Persons
        Interests: ${userData.interests}
        Preferred Places: ${userData.places}
        Food Preferences: ${userData.food}
        Must-visit Spots: ${userData.hotspots}
        Experience Type: ${userData.experience}
        Hotel Preference: ${userData.hotelType}
        Budget Range: ${userData.budget}

        Context - Available Tours from Bali Adventours:
        ${JSON.stringify(availableTours)}

        Please design a realistic, high-quality, and personalized itinerary from airport pickup to airport drop-off.
        Recommend specific hotels that match their preference.
        Match their interests with our existing tours listed above where appropriate.
        Provide a day-by-day breakdown with various activity types (activity, hotel, meal, transport).
      `;

      const response = await generateContentWithFallback(ai, {
        model: "gemini-3.1-flash-lite",
        contents: prompt,
        config: {
          systemInstruction: `You are "Didi", the expert AI Travel Planner for Bali Adventours. 
Your goal is to create a dream Bali vacation plan that feels authentic, luxurious, and perfectly tailored.

RULES:
1. Use a warm, professional, yet adventurous tone.
2. Ensure the flow of the trip makes geographical sense (e.g., don't jump from South Bali to North Bali twice in one day).
3. Recommend our actual tours (from the provided list) where they fit the user's interests.
4. Include estimated budgets in the local currency (IDR) or USD if more appropriate for the user's origin.
5. The output MUST be valid JSON.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              planTitle: { type: Type.STRING },
              summary: { type: Type.STRING },
              dailyPlans: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    day: { type: Type.NUMBER },
                    title: { type: Type.STRING },
                    activities: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          time: { type: Type.STRING },
                          title: { type: Type.STRING },
                          description: { type: Type.STRING },
                          type: { type: Type.STRING, enum: ['activity', 'hotel', 'meal', 'transport'] }
                        },
                        required: ["time", "title", "description", "type"]
                      }
                    },
                    accommodationRecommendation: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING },
                        reason: { type: Type.STRING },
                        estimatedPrice: { type: Type.STRING }
                      },
                      required: ["name", "reason"]
                    }
                  },
                  required: ["day", "title", "activities", "accommodationRecommendation"]
                }
              },
              recommendedTours: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    tourId: { type: Type.STRING },
                    title: { type: Type.STRING },
                    reason: { type: Type.STRING },
                    slug: { type: Type.STRING }
                  }
                }
              },
              estimatedTotalBudget: {
                type: Type.OBJECT,
                properties: {
                  amount: { type: Type.STRING },
                  breakdown: { type: Type.STRING }
                }
              },
              travelTips: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              }
            },
            required: ["planTitle", "summary", "dailyPlans", "recommendedTours", "estimatedTotalBudget", "travelTips"]
          }
        }
      });

      let text = response.text || "";
      if (text.includes("```json")) {
        text = text.split("```json")[1].split("```")[0].trim();
      } else if (text.includes("```")) {
        text = text.split("```")[1].split("```")[0].trim();
      }

      res.json(JSON.parse(text));
    } catch (error: any) {
      console.error("[Generate Itinerary Server Error]:", error);
      res.status(500).json({ error: error.message || "Failed to generate itinerary" });
    }
  });

  // API Route: Extract Booking From Email (Staff/Admin only)
  app.post("/api/gemini/extract-booking", async (req, res) => {
    try {
      const actor = await resolveExpressActor(req);
      if (!actor.isStaff) {
        return res.status(403).json({ error: "Unauthorized: Staff access required." });
      }
      const { emailText } = req.body;
      if (!emailText) {
        return res.status(400).json({ error: "Missing required field: emailText" });
      }

      const finalKey = await resolveGeminiApiKey(undefined, req);
      if (!finalKey) {
        return res.status(400).json({ error: "Gemini API Key is not configured on the server." });
      }

      const { GoogleGenAI, Type } = await import("@google/genai");
      const ai = new GoogleGenAI({
        apiKey: finalKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const response = await generateContentWithFallback(ai, { 
        model: "gemini-3.1-flash-lite",
        contents: `EXTRACT BOOKING DATA FROM THE FOLLOWING VOUCHER, MESSAGE, OR EMAIL TEXT.
        
        TEXT:
        """
        ${emailText}
        """
        
        INSTRUCTIONS:
        - Identify the customer name, email, phone, and country/nationality if mentioned.
        - Identify the primary tour title / activity name, plus any additional activities, meals, rentals, or merchandise items booked.
        - Identify the booking date (format: YYYY-MM-DD). Use today's year if not specified.
        - Identify the number of adults and children.
        - Identify the gross total amount paid, currency, agent/OTA commission percentage (commissionPercent), commission amount (commissionAmount), and net payout amount (netAmount).
        - Identify if an Agent referred the guest (agentName, agentAgencyName) or if the guest is a Walk-In without an agent (isWalkIn).
        - Identify the booking source platform (Viator, GetYourGuide, Klook, Agent, Walk-In, Direct, etc.).
        
        Output MUST be valid JSON matching the schema provided.`,
        config: {
          systemInstruction: `You are a specialized booking and voucher extractor for Caspla Bali Group / Bali Adventours.
          You extract structured booking details from OTA vouchers (Viator, GetYourGuide, Klook), B2B travel agent messages, WhatsApp bookings, and walk-in receipts.
          Extract every detail accurately, including agent attribution, commission percentage/amount, net settlement, and all booked items across Tours, Activities, Meals, Rentals, and Merchandise.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              customerName: { type: Type.STRING },
              customerEmail: { type: Type.STRING },
              customerPhone: { type: Type.STRING },
              customerCountry: { type: Type.STRING },
              tourTitle: { type: Type.STRING },
              date: { type: Type.STRING, description: "Format: YYYY-MM-DD" },
              time: { type: Type.STRING },
              adults: { type: Type.NUMBER },
              children: { type: Type.NUMBER },
              totalAmount: { type: Type.NUMBER },
              currency: { type: Type.STRING },
              packageName: { type: Type.STRING },
              specialRequirements: { type: Type.STRING },
              bookingReference: { type: Type.STRING },
              source: { type: Type.STRING, description: "Platform or source (e.g., Viator, GetYourGuide, Klook, Agent, Walk-In, Direct)" },
              agentName: { type: Type.STRING, description: "Referring agent or agency name if applicable" },
              agentAgencyName: { type: Type.STRING },
              isWalkIn: { type: Type.BOOLEAN, description: "True if walk-in guest without an agent" },
              commissionPercent: { type: Type.NUMBER, description: "Agent or OTA commission percentage (0-100)" },
              commissionAmount: { type: Type.NUMBER, description: "Commission amount deducted" },
              netAmount: { type: Type.NUMBER, description: "Net amount after commission" },
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    category: { type: Type.STRING, enum: ["tour", "activity", "meal", "rental", "merchandise"] },
                    title: { type: Type.STRING },
                    quantity: { type: Type.NUMBER },
                    unitPrice: { type: Type.NUMBER }
                  },
                  required: ["category", "title"]
                }
              }
            },
            required: ["customerName", "tourTitle", "date", "adults", "totalAmount", "source"]
          }
        }
      });

      let text = response.text || "";
      if (text.includes("```json")) {
        text = text.split("```json")[1].split("```")[0].trim();
      } else if (text.includes("```")) {
        text = text.split("```")[1].split("```")[0].trim();
      }

      res.json(JSON.parse(text));
    } catch (error: any) {
      console.error("[Extract Booking Server Error]:", error);
      res.status(500).json({ error: "Failed to extract booking data" });
    }
  });

  // API Route: Chatbot Endpoint
  app.post("/api/chatbot", async (req, res) => {
    try {
      const clientIp = String(req.ip || req.socket?.remoteAddress || "unknown");
      if (!checkExpressRateLimit(`chatbot:${clientIp}`, 30, 10 * 60 * 1000)) {
        return res.status(429).json({ error: "Too many chat requests. Please wait a moment." });
      }
      const rawMessages = req.body?.messages;
      if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
        return res.status(400).json({ error: "Messages array is required." });
      }
      const messages = rawMessages.slice(-30).map((m: any) => ({
        ...m,
        role: m?.role === "assistant" || m?.role === "model" ? m.role : "user",
        ...(typeof m?.content === "string" ? { content: m.content.slice(0, 4000) } : {}),
        ...(typeof m?.text === "string" ? { text: m.text.slice(0, 4000) } : {}),
      }));
      const hostHeader = String(req.headers.host || "").trim();
      const origin = process.env.APP_URL || (hostHeader ? `https://${hostHeader}` : "");
      const result = await handleChatbotRequest(messages, origin);
      res.json(result);
    } catch (error: any) {
      console.error("[Server Chatbot API Error]:", error);
      res.status(500).json({ error: "Failed to process chatbot request" });
    }
  });

  // API Route: Send WhatsApp
  app.post("/api/send-whatsapp", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
      const { 
        type, 
        booking, 
        customMessage, 
        message: fallbackMessage, 
        receiver, 
        sessionId, 
        token, 
        baseUrl, 
        provider, 
        file, 
        filename, 
        attachManifest, 
        attachVoucher,
        wabaAccessToken,
        wabaPhoneNumberId,
        wabaTemplateName,
        wabaLanguageCode
      } = req.body;
      const finalMessageContent = customMessage || fallbackMessage;

      console.log(`[API /api/send-whatsapp] Request received. Type: ${type}, Receiver: ${receiver || booking?.customerData?.phone}, attachManifest: ${attachManifest}, attachVoucher: ${attachVoucher}`);

      const clientIp = String(req.ip || req.socket?.remoteAddress || "unknown");
      if (!checkExpressRateLimit(`wa:${clientIp}`, 20, 10 * 60 * 1000)) {
        return res.status(429).json({ error: "Too many WhatsApp requests. Please wait." });
      }

      // SECURITY: Verify user is authorized using persisted DB booking (never trust client userId === 'anonymous')
      const authResult = await verifyAdmin(idToken);
      const isCustomRequest = Boolean(finalMessageContent || file || attachManifest || attachVoucher || receiver || baseUrl || token || provider || sessionId || wabaAccessToken || wabaPhoneNumberId);
      const guestAllowedTypes = ['booking_confirmation', 'admin_notification', 'booking_status_updated'];

      if (isCustomRequest && !authResult.isAdmin) {
        return res.status(403).json({ error: "Forbidden: Custom WhatsApp messages and overrides require admin access." });
      }

      let dbBooking: any = null;
      if (!authResult.isAdmin) {
        if (!guestAllowedTypes.includes(type)) {
          return res.status(403).json({ error: "Forbidden: You are not authorized to send this notification." });
        }
        const bookingId = String(booking?.id || "").trim();
        if (!bookingId) {
          return res.status(403).json({ error: "Forbidden: Valid booking reference required." });
        }
        const bookingDoc = await db.collection('bookings').doc(bookingId).get();
        if (!bookingDoc.exists) {
          return res.status(403).json({ error: "Forbidden: Booking not found." });
        }
        dbBooking = { id: bookingDoc.id, ...bookingDoc.data() };
        const isOwner = await verifyUser(idToken, dbBooking.userId);
        if (dbBooking.userId && dbBooking.userId !== 'anonymous' && !isOwner) {
          return res.status(403).json({ error: "Forbidden: You do not own this booking." });
        }
      }

      // Fetch communication settings from Firestore with fallback
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp Proxy Error] DB Fetch failed:", dbErr);
      }
      
      const isEnabled = settings.hasOwnProperty('whatsappEnabled') ? settings.whatsappEnabled : true;
      if (!isEnabled && !finalMessageContent && !file && !attachManifest && !attachVoucher) {
        return res.json({ success: false, error: 'WhatsApp is disabled in settings' });
      }

      let message = '';
      let targetNumber = receiver || booking?.customerData?.phone;

      if (finalMessageContent) {
        message = finalMessageContent;
      } else if (type === 'booking_confirmation') {
        const template = settings.whatsappTemplates?.booking_confirmation?.message || 
          "Halo {{customerName}}, booking anda untuk {{tourTitle}} pada tanggal {{date}} telah dikonfirmasi. Booking ID: {{bookingId}}";
        message = formatWhatsAppMessage(template, booking);
      } else if (type === 'admin_notification') {
        const template = settings.whatsappTemplates?.admin_notification?.message || 
          "New Booking Alert! {{customerName}} booked {{tourTitle}} for {{date}}. Total: {{totalAmount}}";
        message = formatWhatsAppMessage(template, booking);
        targetNumber = settings.adminNotificationPhone;
      } else if (type === 'booking_status_updated') {
        const template = settings.whatsappTemplates?.booking_status_updated?.message || 
          "Halo {{customerName}}, status booking anda {{bookingId}} telah diperbarui menjadi: {{status}}";
        message = formatWhatsAppMessage(template, booking);
      }

      if (!targetNumber) {
        return res.status(400).json({ success: false, error: 'No receiver number provided' });
      }

      let fileToSend = file;
      let filenameToSend = filename;

      if (!fileToSend && booking) {
        if (attachManifest) {
          try {
            const config = await resolveEmailConfig();
            const pdfBuffer = await generateManifestPdf(booking, config);
            fileToSend = `data:application/pdf;base64,${pdfBuffer.toString('base64')}`;
            filenameToSend = filename || `Tour-Manifest-${booking.id.substring(0, 8).toUpperCase()}.pdf`;
            console.log(`[API /api/send-whatsapp] Automatically generated Manifest PDF for booking ${booking.id}`);
          } catch (manifestErr: any) {
            console.error(`[API /api/send-whatsapp] Failed to auto-generate Manifest PDF:`, manifestErr);
          }
        } else if (attachVoucher) {
          try {
            const config = await resolveEmailConfig();
            const pdfBuffer = await generateVoucherPdf(booking, config);
            fileToSend = `data:application/pdf;base64,${pdfBuffer.toString('base64')}`;
            filenameToSend = filename || `Tour-Voucher-${booking.id.substring(0, 8).toUpperCase()}.pdf`;
            console.log(`[API /api/send-whatsapp] Automatically generated Tour Voucher PDF for booking ${booking.id}`);
          } catch (voucherErr: any) {
            console.error(`[API /api/send-whatsapp] Failed to auto-generate Tour Voucher PDF:`, voucherErr);
          }
        }
      }

      // Only authenticated admins may override provider credentials or endpoint URLs.
      const allowOverrides = Boolean(authResult.isAdmin);
      const finalProvider = (allowOverrides && provider) || settings.whatsappProvider || 'openwa';

      const finalWabaConfig = {
        accessToken: (allowOverrides && wabaAccessToken) || settings.wabaAccessToken,
        phoneNumberId: (allowOverrides && wabaPhoneNumberId) || settings.wabaPhoneNumberId,
        templateName: (allowOverrides && wabaTemplateName) || settings.wabaTemplateName,
        languageCode: (allowOverrides && wabaLanguageCode) || settings.wabaLanguageCode || 'en',
        booking: booking,
        type: type
      };

      const finalToken = (allowOverrides && token) || settings.openwaApiKey;
      const finalBaseUrl = (allowOverrides && baseUrl) || settings.openwaBaseUrl;
      const finalSessionId = String((allowOverrides && sessionId) || settings.openwaSessionId || 'baliadventours').trim();
      const finalWabaPhoneId = String(finalWabaConfig.phoneNumberId || '').trim();

      if (finalProvider === 'openwa' && finalBaseUrl) {
        const baseCheck = isSafeExternalHttpUrl(String(finalBaseUrl));
        if (!baseCheck.safe || baseCheck.parsed?.protocol !== 'https:') {
          return res.status(400).json({ error: "Invalid WhatsApp gateway URL (must be public HTTPS)." });
        }
        if (allowOverrides && baseUrl && !token) {
          return res.status(400).json({ error: "Explicit token required when overriding gateway URL." });
        }
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(finalSessionId)) {
          return res.status(400).json({ error: "Invalid WhatsApp session ID." });
        }
      }
      if (finalProvider === 'waba' && finalWabaPhoneId && !/^\d{5,30}$/.test(finalWabaPhoneId)) {
        return res.status(400).json({ error: "Invalid WABA phone number ID." });
      }
      
      const result = await sendWhatsAppMessage({
        number: authResult.isAdmin ? targetNumber : (type === 'admin_notification' ? (settings.adminNotificationPhone || '') : (dbBooking?.customerData?.phone || '')),
        message: message,
        file: fileToSend,
        filename: filenameToSend
      }, finalToken, finalBaseUrl, finalSessionId, finalProvider, finalWabaConfig);

      res.json(result);
    } catch (error: any) {
      console.error("[WhatsApp Proxy Error]:", error);
      res.status(500).json({ error: error.message || "Internal server error" });
    }
  });

  // Helper to log all incoming and outgoing WhatsApp messages recursively into Firestore for robust CRM syncing
  const logMessageToFirestore = async (msg: {
    id: string;
    chatId: string;
    from: string;
    to: string;
    body: string;
    direction: 'incoming' | 'outgoing';
    timestamp: any;
    fromMe?: boolean;
    senderName?: string;
    session?: string;
  }) => {
    try {
      const chatId = msg.chatId;
      if (!chatId) return;

      const msgDocId = msg.id || `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      const messageRef = db.collection('whatsapp_messages').doc(msgDocId);

      // Declare epoch seconds timestamp standard
      let ts = typeof msg.timestamp === 'number' ? msg.timestamp : Math.floor(Date.now() / 1000);
      if (ts > 9999999999) { // convert millisecond epoch to second epoch
        ts = Math.floor(ts / 1000);
      }

      const payload = {
        id: msgDocId,
        chatId: chatId,
        from: msg.from,
        to: msg.to,
        body: msg.body || '',
        direction: msg.direction,
        fromMe: msg.fromMe ?? (msg.direction === 'outgoing'),
        timestamp: ts,
        createdAt: new Date().toISOString(),
        session: msg.session || 'baliadventours'
      };

      await messageRef.set(payload, { merge: true });

      // Update or Create the Chat/Contact record in Firestore so the chat list shows it
      const chatRef = db.collection('whatsapp_chats').doc(chatId);
      const chatSnap = await chatRef.get();
      
      const chatName = msg.senderName || chatId.split('@')[0];

      const chatPayload = {
        chatId: chatId,
        name: chatName,
        updatedAt: new Date().toISOString(),
        session: msg.session || 'baliadventours',
        lastMessage: {
          id: payload.id,
          body: payload.body,
          fromMe: payload.fromMe,
          timestamp: payload.timestamp,
          direction: payload.direction,
          createdAt: payload.createdAt
        }
      };

      if (!chatSnap.exists) {
        await chatRef.set(chatPayload);
      } else {
        const currentData = chatSnap.data();
        const currentTS = currentData?.lastMessage?.timestamp || 0;
        if (payload.timestamp >= currentTS) {
          await chatRef.update({
            updatedAt: chatPayload.updatedAt,
            lastMessage: chatPayload.lastMessage,
            session: msg.session || 'baliadventours'
          });
        }
      }
    } catch (err) {
      console.error("[logMessageToFirestore Error]:", err);
    }
  };

  // Helper to find session key case-insensitively in any JSON object hierarchy
  const findSessionIdCaseInsensitive = (obj: any): string | undefined => {
    if (!obj || typeof obj !== 'object') return undefined;
    
    // Check keys of the current object level
    const keys = Object.keys(obj);
    for (const key of keys) {
      const lowerKey = key.toLowerCase();
      if (lowerKey === 'session' || 
          lowerKey === 'sessionid' || 
          lowerKey === 'sessionname' || 
          lowerKey === 'session_id') {
        const val = obj[key];
        if (val && typeof val === 'string') return val.trim();
        if (val && typeof val === 'number') return String(val).trim();
      }
    }

    // Recursively check common sub-structures (avoid infinite loops by choosing specific keys)
    const candidates = ['data', 'payload', 'message', 'object'];
    for (const cand of candidates) {
      if (obj[cand]) {
        const result = findSessionIdCaseInsensitive(obj[cand]);
        if (result) return result;
      }
    }

    return undefined;
  };

  // API Route: Webhook verification handshake for Meta WABA (WhatsApp Cloud API)
  app.get("/api/whatsapp/webhook", async (req, res) => {
    try {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      const challenge = req.query['hub.challenge'];

      console.log(`[WhatsApp Webhook GET] Verification handshake requested. Mode: ${mode}, Token: ${token}`);

      if (mode && token) {
        if (mode === 'subscribe') {
          let settings: any = {};
          try {
            const settingsDoc = await db.collection('communicationSettings').doc('global').get();
            if (settingsDoc.exists) {
              settings = settingsDoc.data();
            }
          } catch (dbErr) {
            console.error("[WhatsApp Webhook GET] Settings DB Fetch failed:", dbErr);
          }

          const expectedVerifyToken = String(process.env.WABA_VERIFY_TOKEN || settings.wabaVerifyToken || '').trim();
          if (!expectedVerifyToken) {
            return res.status(503).type('text/plain').send("Webhook verify token not configured");
          }

          if (token === expectedVerifyToken) {
            console.log("[WhatsApp Webhook GET] Handshake SUCCESSFUL!");
            return res.status(200).type('text/plain').send(String(challenge || ''));
          } else {
            return res.status(403).type('text/plain').send("Forbidden: Verification token mismatch");
          }
        }
      }
      return res.status(400).type('text/plain').send("Bad Request: Missing hub.mode or hub.verify_token");
    } catch (error: any) {
      console.error("[WhatsApp Webhook GET Error]:", error);
      return res.status(500).type('text/plain').send("Internal Server Error");
    }
  });

  // API Route: Webhook receiver for OpenWA gateway events (capture any inbound and outbound messages live)
  app.post("/api/whatsapp/webhook", async (req, res) => {
    try {
      const appSecret = String(process.env.WABA_APP_SECRET || '').trim();
      if (!appSecret) {
        return res.status(503).json({ error: "Webhook signing secret not configured" });
      }
      const sigHeader = String(req.headers['x-hub-signature-256'] || '');
      const rawPayload = Buffer.isBuffer((req as any).rawBody)
        ? (req as any).rawBody
        : Buffer.from(JSON.stringify(req.body || {}));
      const expectedSig = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawPayload).digest('hex');
      const sigBuf = Buffer.from(sigHeader);
      const expBuf = Buffer.from(expectedSig);
      if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
        return res.status(401).json({ error: "Invalid webhook signature" });
      }
      if (req.body?.object === "whatsapp_business_account" && req.body?.entry) {
        console.log("[WhatsApp Webhook] WABA Cloud API Event triggered:", JSON.stringify(req.body).substring(0, 600));
        const entries = req.body.entry;
        for (const entry of entries) {
          const changes = entry.changes;
          if (!changes) continue;
          for (const change of changes) {
            if (change.field === "messages") {
              const value = change.value;
              if (value && value.messages && value.messages.length > 0) {
                const message = value.messages[0];
                const fromPhone = message.from;
                const msgId = message.id;
                const contact = value.contacts?.[0];
                const senderName = contact?.profile?.name || "Customer";
                let textBody = "";

                if (message.type === "text" && message.text) {
                  textBody = message.text.body;
                } else if (message.type === "interactive") {
                  const interactive = message.interactive;
                  if (interactive.type === "button_reply") {
                    textBody = interactive.button_reply?.title || "";
                  } else if (interactive.type === "list_reply") {
                    textBody = interactive.list_reply?.title || "";
                  }
                } else {
                  textBody = `[Received ${message.type} message]`;
                }

                console.log(`[WhatsApp WABA Webhook] Message from +${fromPhone} (${senderName}): ${textBody}`);
                
                try {
                  await db.collection('email_logs').add({
                    type: 'WABA Message Received',
                    to: `+${fromPhone} (${senderName})`,
                    provider: 'waba',
                    status: 'success',
                    createdAt: new Date(),
                    errorMessage: `Incoming WhatsApp: "${textBody}" (Message ID: ${msgId})`
                  });
                } catch (logErr: any) {
                  console.error("[WhatsApp Webhook] Logging received message to firestore failed:", logErr.message);
                }
              } else if (value && value.statuses && value.statuses.length > 0) {
                const status = value.statuses[0];
                console.log(`[WhatsApp WABA Webhook] Message status update. Recipient: ${status.recipient_id}, Status: ${status.status}, ID: ${status.id}`);
                
                try {
                  await db.collection('email_logs').add({
                    type: `WABA Delivery Status: ${status.status.toUpperCase()}`,
                    to: `+${status.recipient_id}`,
                    provider: 'waba',
                    status: status.status === 'failed' ? 'skipped' : 'success',
                    createdAt: new Date(),
                    errorMessage: `Status ID: ${status.id}`
                  });
                } catch (logErr: any) {
                  console.error("[WhatsApp Webhook] Logging status update to firestore failed:", logErr.message);
                }
              }
            }
          }
        }
        return res.status(200).json({ success: true, message: "WABA webhook processed successfully" });
      }

      console.log("[WhatsApp Webhook] Event triggered:", req.body?.event, JSON.stringify(req.body).substring(0, 400));
      
      // Look up our active setup session
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp Webhook] Settings DB Fetch failed:", dbErr);
      }
      const activeSession = settings.openwaSessionId || 'baliadventours';

      // Load active session metadata to get its UUID on the gateway for webhook validation
      let activeSessionId = settings.resolvedSessionId || '';
      const baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
      const token = settings.openwaApiKey;
      if (!activeSessionId && token) {
        try {
          const resolved = await resolveOpenWaSession(baseUrl, token, activeSession);
          if (resolved && resolved.id) {
            activeSessionId = String(resolved.id).trim();
          }
        } catch (resolveErr: any) {
          console.log(`[WhatsApp Webhook] Active session UUID resolve failed: ${resolveErr.message}`);
        }
      }

      // Extract incoming session ID case-insensitively and defensively
      let incomingSession = findSessionIdCaseInsensitive(req.body) || '';
      
      // Fallback searches in query or headers
      if (!incomingSession) {
        incomingSession = String(
          req.query?.session || 
          req.query?.sessionId || 
          req.headers?.['x-session-id'] || 
          req.headers?.['session'] || 
          ''
        ).trim();
      }

      const cleanIncoming = incomingSession.trim().toLowerCase();
      const cleanActiveName = activeSession.trim().toLowerCase();
      const cleanActiveId = activeSessionId.trim().toLowerCase();

      // Verify the incoming session to filter out noise from other instances on the shared gateway url
      if (cleanIncoming && cleanActiveName) {
        const matchesName = cleanIncoming === cleanActiveName;
        const matchesId = cleanActiveId ? (cleanIncoming === cleanActiveId) : false;
        
        if (!matchesName && !matchesId) {
          console.log(`[WhatsApp Webhook] Ignored event for session "${incomingSession}". Configured: name="${activeSession}", id="${activeSessionId}".`);
          return res.status(200).json({ success: true, message: `Ignored message from foreign session: ${incomingSession}` });
        }
      }

      let msgData = req.body;
      if (req.body?.data) {
        msgData = req.body.data;
      } else if (req.body?.payload) {
        msgData = req.body.payload;
      } else if (req.body?.message) {
        msgData = req.body.message;
      }

      const from = msgData.from || msgData.senderId || msgData.chatId || msgData.from_jid || 'unknown';
      const to = msgData.to || msgData.receiverId || msgData.to_jid || 'unknown';
      const body = msgData.body || msgData.text || msgData.message || msgData.payload || '';
      const id = msgData.id || msgData.messageId || msgData.msg_id || `msg-${Date.now()}`;
      const fromMe = msgData.fromMe ?? msgData.from_me ?? (msgData.direction === 'outgoing') ?? false;
      const senderName = msgData.sender?.name || msgData.sender?.formattedName || msgData.sender?.pushname || msgData.contact?.name || msgData.pushname;

      let chatId = msgData.chatId || msgData.chat?.id || (fromMe ? to : from);
      if (chatId) {
        chatId = String(chatId);
        if (!chatId.includes('@') && /^\d+$/.test(chatId)) {
          chatId = `${chatId}@c.us`;
        }
      }

      if (chatId && chatId !== 'unknown' && body) {
        // WhatsApp CRM is disabled at user's request. Bypass storing to Firestore entirely to conserve quota.
        console.log(`[WhatsApp Webhook] CRM is disabled. Bypassing Firestore writes for JID: ${chatId}`);
        return res.status(200).json({ success: true, message: "CRM is disabled, database write bypassed." });
      }

      res.status(200).json({ success: true, message: "Webhook payload processed securely" });
    } catch (err: any) {
      console.error("[WhatsApp Webhook Router Error]:", err.message);
      res.status(200).json({ success: false, error: err.message });
    }
  });

  // Helper for resolving friendly session names to UUIDs on OpenWA
  const resolveOpenWaSession = async (baseUrl: string, token: string, sessionNameOrId: string) => {
    const cleanToken = token.replace('Bearer ', '').trim();
    const headers = {
      'Authorization': `Bearer ${cleanToken}`,
      'X-API-Key': cleanToken,
      'X-Api-Key': cleanToken,
      'api-key': cleanToken,
      'Content-Type': 'application/json'
    };

    // 1. Get List of all active sessions
    const response = await axios.get(`${baseUrl.replace(/\/$/, '')}/api/sessions`, {
      headers,
      timeout: 5000
    });

    if (Array.isArray(response.data)) {
      // 2. Locate by name or database UUID id case-insensitively
      const match = response.data.find((s: any) => {
        const sName = String(s.name || '').trim().toLowerCase();
        const sId = String(s.id || '').trim().toLowerCase();
        const searchVal = String(sessionNameOrId || '').trim().toLowerCase();
        return sName === searchVal || sId === searchVal;
      });
      if (match) {
        console.log(`[WhatsApp Server Resolve] Resolved "${sessionNameOrId}" to UUID "${match.id}" with status "${match.status}"`);
        // Silently persist the resolved UUID for hot-path webhook checks
        db.collection('communicationSettings').doc('global').get().then(doc => {
          if (doc.exists) {
            const data = doc.data();
            if (data && data.openwaSessionId === sessionNameOrId && data.resolvedSessionId !== match.id) {
              db.collection('communicationSettings').doc('global').update({
                resolvedSessionId: match.id,
                resolvedSessionStatus: match.status || 'unknown'
              }).catch(dbErr => console.error("[resolveOpenWaSession Cache Save Error]:", dbErr));
            }
          }
        }).catch(() => {});
        return match;
      }
    }
    
    // Fallback to direct GET call if not found in list
    const fallbackRes = await axios.get(`${baseUrl.replace(/\/$/, '')}/api/sessions/${sessionNameOrId}`, {
      headers,
      timeout: 5000
    });
    const fallbackData = fallbackRes.data;
    if (fallbackData && fallbackData.id) {
      // Silently persist session in fallback case too
      db.collection('communicationSettings').doc('global').get().then(doc => {
        if (doc.exists) {
          const data = doc.data();
          if (data && data.openwaSessionId === sessionNameOrId && data.resolvedSessionId !== fallbackData.id) {
            db.collection('communicationSettings').doc('global').update({
              resolvedSessionId: fallbackData.id,
              resolvedSessionStatus: fallbackData.status || 'unknown'
            }).catch(dbErr => console.error("[resolveOpenWaSession Fallback Cache Save Error]:", dbErr));
          }
        }
      }).catch(() => {});
    }
    return fallbackData;
  };

  // Helper to dynamically align OpenWA Webhook to our running backend instance
  const registerWebhookOnGateway = async (baseUrl: string, token: string, sessionNameOrId: string, reqHost: string) => {
    try {
      const cleanToken = token.replace('Bearer ', '').trim();
      const headers = {
        'Authorization': `Bearer ${cleanToken}`,
        'X-API-Key': cleanToken,
        'X-Api-Key': cleanToken,
        'api-key': cleanToken,
        'Content-Type': 'application/json'
      };

      let uuid = sessionNameOrId;
      try {
        const resolved = await resolveOpenWaSession(baseUrl, token, sessionNameOrId);
        uuid = resolved.id || sessionNameOrId;
      } catch (err: any) {
        console.log(`[WhatsApp Webhook Register] Session resolve warning during registration: ${err.message}`);
      }

      const protocol = reqHost.includes('localhost') || reqHost.includes('127.0.0.1') ? 'http' : 'https';
      const currentWebhookUrl = `${protocol}://${reqHost}/api/whatsapp/webhook`;
      console.log(`[WhatsApp Webhook Register] Harmonizing gateway to push events to: "${currentWebhookUrl}" on session: "${uuid}"`);

      const methodPath = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}`;
      let setSuccess = false;

      // Pathway 1: setWebhook RPC invocation
      try {
        const resRPC = await axios.post(methodPath, {
          method: "setWebhook",
          args: [currentWebhookUrl]
        }, { headers, timeout: 5000 });
        console.log(`[WhatsApp Webhook Register] Pathway 1 (setWebhook RPC) response status: ${resRPC.status}`);
        setSuccess = true;
      } catch (err1: any) {
        console.log(`[WhatsApp Webhook Register] Pathway 1 failed: ${err1.message}`);
      }

      // Pathway 2: Configure route
      if (!setSuccess) {
        try {
          const resConfig = await axios.post(`${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/configure`, {
            webhookUrl: currentWebhookUrl
          }, { headers, timeout: 5000 });
          console.log(`[WhatsApp Webhook Register] Pathway 2 (/configure) response status: ${resConfig.status}`);
          setSuccess = true;
        } catch (err2: any) {
          console.log(`[WhatsApp Webhook Register] Pathway 2 failed: ${err2.message}`);
        }
      }

      // Pathway 3: Webhooks list
      if (!setSuccess) {
        try {
          const resWebhooks = await axios.post(`${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/webhooks`, {
            url: currentWebhookUrl
          }, { headers, timeout: 5000 });
          console.log(`[WhatsApp Webhook Register] Pathway 3 (/webhooks) response status: ${resWebhooks.status}`);
          setSuccess = true;
        } catch (err3: any) {
          console.log(`[WhatsApp Webhook Register] Pathway 3 failed: ${err3.message}`);
        }
      }

      if (setSuccess) {
        console.log(`[WhatsApp Webhook Register] Successfully synchronized webhook alignment on Gateway to point to: "${currentWebhookUrl}"`);
      } else {
        console.warn(`[WhatsApp Webhook Register] Alignment warning: Webhook registration could not be fully reconciled.`);
      }
    } catch (gErr: any) {
      console.error("[WhatsApp Webhook Register Global Error]:", gErr.message);
    }
  };

  // API Route: Get WhatsApp Session Status
  app.get("/api/whatsapp-status", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
      const authResult = await verifyAdmin(idToken);
      if (!authResult.isAdmin) {
        return res.status(403).json({ error: "Forbidden: Admin access required." });
      }

      // Fetch settings
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp Status Error] DB Fetch failed:", dbErr);
      }

      const baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
      const session = settings.openwaSessionId || 'baliadventours';
      const token = settings.openwaApiKey;

      if (!token) {
        return res.json({ success: false, error: "OpenWA API Token is not configured in settings." });
      }

      const resolved = await resolveOpenWaSession(baseUrl, token, session);

      // Register / Align webhook dynamically under high reliability
      const reqHost = req.get('host');
      if (reqHost) {
        registerWebhookOnGateway(baseUrl, token, session, reqHost).catch(autoErr => {
          console.error("[WhatsApp Status] Auto register webhook error:", autoErr.message);
        });
      }

      res.json({ success: true, data: resolved });
    } catch (error: any) {
      console.error("[WhatsApp Status Proxy Error]:", error.response?.data || error.message);
      res.json({ 
        success: false, 
        error: error.response?.data?.message || error.message || "Failed to fetch status" 
      });
    }
  });

  // API Route: Get WhatsApp Messages
  app.get("/api/whatsapp-messages", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
      const authResult = await verifyAdmin(idToken);
      if (!authResult.isAdmin) {
        return res.status(403).json({ error: "Forbidden: Admin access required." });
      }

      // Fetch settings
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp Messages Proxy Error] DB Fetch failed:", dbErr);
      }

      const baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
      const session = settings.openwaSessionId || 'baliadventours';
      const token = settings.openwaApiKey;

      if (!token) {
        return res.json({ success: false, error: "OpenWA API Token is not configured in settings." });
      }

      const cleanToken = token.replace('Bearer ', '').trim();
      const headers = {
        'Authorization': `Bearer ${cleanToken}`,
        'X-API-Key': cleanToken,
        'X-Api-Key': cleanToken,
        'api-key': cleanToken,
        'Content-Type': 'application/json'
      };

      let uuid = session;
      try {
        const resolved = await resolveOpenWaSession(baseUrl, token, session);
        uuid = resolved.id || session;
      } catch (err: any) {
        console.log(`[WhatsApp Messages] Session resolve failed for "${session}": ${err.message}`);
      }

      const { chatId, limit, offset } = req.query;
      const queryLimit = limit ? Number(limit) : 100;
      let liveMessages: any[] = [];

      if (chatId) {
        console.log(`[WhatsApp Messages] Specific chat messages requested for JID: ${chatId}`);
        let formattedChatId = String(chatId);
        if (!formattedChatId.includes('@') && /^\d+$/.test(formattedChatId)) {
          formattedChatId = `${formattedChatId}@c.us`;
        }

        const methodPath = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}`;
        
        let response;
        try {
          console.log(`[WhatsApp Messages] Strategy 1: getMessages for JID on ${methodPath}`);
          response = await axios.post(methodPath, {
            method: "getMessages",
            args: [formattedChatId, { limit: queryLimit }]
          }, { headers, timeout: 6000 });
        } catch (err1: any) {
          console.log(`[WhatsApp Messages] Strategy 1 failed: ${err1.message}. Trying Strategy 2: getAllMessagesInChat...`);
          try {
            response = await axios.post(methodPath, {
              method: "getAllMessagesInChat",
              args: [formattedChatId, true, true]
            }, { headers, timeout: 6000 });
          } catch (err2: any) {
            console.log(`[WhatsApp Messages] Strategy 2 failed: ${err2.message}. Trying Strategy 3: chats/messages path...`);
            try {
              const pathFallback1 = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/chats/${formattedChatId}/messages`;
              response = await axios.get(pathFallback1, { headers, timeout: 6000 });
            } catch (err3: any) {
              console.log(`[WhatsApp Messages] Strategy 3 failed: ${err3.message}. Trying Strategy 4: /messages ...`);
              try {
                const pathGlobal = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/messages`;
                response = await axios.get(pathGlobal, {
                  headers,
                  params: { chatId: formattedChatId, limit: queryLimit },
                  timeout: 6000
                });
              } catch (err4: any) {
                console.log(`[WhatsApp Messages] Live gateway fetch warning: ${err4.message}`);
              }
            }
          }
        }

        if (response && response.data) {
          const dataNode = response.data;
          let messagesArray = Array.isArray(dataNode) ? dataNode : (dataNode?.response || dataNode?.data || dataNode?.messages || dataNode?.result);
          if (!messagesArray && dataNode && typeof dataNode === 'object') {
            const arrayProp = Object.values(dataNode).find(Array.isArray);
            if (arrayProp) {
              messagesArray = arrayProp;
            }
          }
          if (messagesArray && Array.isArray(messagesArray)) {
            liveMessages = messagesArray;
            // Persist newly retrieved live messages to Firestore cache
            for (const m of liveMessages) {
              const msgId = m.id || m.messageId || `sync-msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
              const fromStr = getJidString(m.from);
              const toStr = getJidString(m.to);
              
              const isSelf = m.fromMe === true || 
                             String(m.fromMe) === 'true' || 
                             m.from_me === true || 
                             String(m.from_me) === 'true' || 
                             m.direction === 'outgoing' ||
                             m.isSelf === true ||
                             String(m.isSelf) === 'true' ||
                             m.sender?.isMe === true ||
                             String(m.sender?.isMe) === 'true';

              const direction = isSelf ? 'outgoing' : 'incoming';
              const bodyText = m.body || m.text || m.message || '';

              if (bodyText) {
                await logMessageToFirestore({
                  id: String(msgId),
                  chatId: formattedChatId,
                  from: fromStr || (isSelf ? 'user' : formattedChatId),
                  to: toStr || (isSelf ? formattedChatId : 'user'),
                  body: bodyText,
                  direction,
                  timestamp: m.timestamp || m.time || Math.floor(Date.now() / 1000),
                  fromMe: isSelf,
                  senderName: m.sender?.name || m.contact?.name || formattedChatId.split('@')[0],
                  session: session
                }).catch(err => console.error("[WhatsApp Messages] Firestore cache log failed:", err));
              }
            }
          }
        }

        // Fetch local archived messages from Firestore
        let localMessages: any[] = [];
        try {
          const snap = await db.collection('whatsapp_messages')
            .where('chatId', '==', formattedChatId)
            .limit(queryLimit)
            .get();
          snap.forEach(docSnap => {
            localMessages.push(docSnap.data());
          });
          // Filter local messages in memory per session and exclude the foreign spam number
          localMessages = localMessages.filter((msg: any) => {
            const mSess = String(msg.session || '').trim().toLowerCase();
            const configSess = String(session || '').trim().toLowerCase();
            const resolvedSess = String(uuid || '').trim().toLowerCase();
            const matchesSession = !msg.session || mSess === configSess || mSess === resolvedSess;
            return matchesSession && 
              msg.chatId !== "32246832590961@c.us" && 
              msg.from !== "32246832590961@c.us";
          });
          console.log(`[WhatsApp Messages] Retrieved ${localMessages.length} archived messages from Firestore for session "${session}".`);
        } catch (dbErr) {
          console.error(`[WhatsApp Messages] Firestore query failed:`, dbErr);
        }

        // Merge messages smoothly by unique ID
        const mergedMap = new Map<string, any>();

        // 1. Put Firestore messages
        localMessages.forEach((msg) => {
          const msgId = msg.id || msg.messageId;
          if (msgId) {
            mergedMap.set(String(msgId), msg);
          }
        });

        // 2. Put Gateway messages
        liveMessages.forEach((msg) => {
          const msgId = msg.id || msg.messageId;
          if (msgId) {
            const currentObj = mergedMap.get(String(msgId)) || {};
            mergedMap.set(String(msgId), {
              ...currentObj,
              ...msg,
              id: msgId,
              chatId: formattedChatId
            });
          }
        });

        const mergedList = Array.from(mergedMap.values())
          .filter((msg: any) => {
            const jid = String(msg.chatId || msg.from || '').toLowerCase();
            const isGroup = jid.endsWith('@g.us') || jid.endsWith('@g.id') || jid.endsWith('@temp');
            const isBroadcast = jid.includes('broadcast') || jid.includes('status');
            const isBelgiumSpam = jid.includes('32246832590961');
            return !isGroup && !isBroadcast && !isBelgiumSpam;
          })
          .sort((a, b) => {
            const timeA = new Date(a.createdAt || (a.timestamp ? a.timestamp * 1000 : 0)).getTime();
            const timeB = new Date(b.createdAt || (b.timestamp ? b.timestamp * 1000 : 0)).getTime();
            return timeA - timeB; // ascending chronological order
          });

        return res.json({ success: true, data: mergedList });
      } else {
        // Global timeline sequence requested
        let limitNum = limit ? Number(limit) : 100;
        let response;
        try {
          let path = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/messages`;
          response = await axios.get(path, {
            headers,
            params: { limit: limitNum, offset: offset ? Number(offset) : 0 },
            timeout: 6000
          });
        } catch (err: any) {
          console.log(`[WhatsApp Messages] Global fetch failed: ${err.message}. Trying get-all-messages...`);
          try {
            const pathFallbackAll = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/get-all-messages`;
            response = await axios.get(pathFallbackAll, { headers, timeout: 6000 });
          } catch (errAll: any) {
            console.log(`[WhatsApp Messages] Live global timeline failed: ${errAll.message}`);
          }
        }

        if (response && response.data) {
          const dataNode = response.data;
          let messagesArray = Array.isArray(dataNode) ? dataNode : (dataNode?.response || dataNode?.data || dataNode?.messages || dataNode?.result);
          if (!messagesArray && dataNode && typeof dataNode === 'object') {
            const arrayProp = Object.values(dataNode).find(Array.isArray);
            if (arrayProp) {
              messagesArray = arrayProp;
            }
          }
          if (messagesArray && Array.isArray(messagesArray)) {
            liveMessages = messagesArray;
            // Persist global timeline messages to Firestore cache
            for (const m of liveMessages) {
              const msgId = m.id || m.messageId || `sync-msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
              const fromStr = getJidString(m.from);
              const toStr = getJidString(m.to);
              const msgChatId = getJidString(m.chatId || m.chat?.id || fromStr);
              if (!msgChatId) continue;

              const isSelf = m.fromMe === true || 
                             String(m.fromMe) === 'true' || 
                             m.from_me === true || 
                             String(m.from_me) === 'true' || 
                             m.direction === 'outgoing' ||
                             m.isSelf === true ||
                             String(m.isSelf) === 'true' ||
                             m.sender?.isMe === true ||
                             String(m.sender?.isMe) === 'true';

              const direction = isSelf ? 'outgoing' : 'incoming';
              const bodyText = m.body || m.text || m.message || '';

              if (bodyText) {
                await logMessageToFirestore({
                  id: String(msgId),
                  chatId: msgChatId,
                  from: fromStr || (isSelf ? 'user' : msgChatId),
                  to: toStr || (isSelf ? msgChatId : 'user'),
                  body: bodyText,
                  direction,
                  timestamp: m.timestamp || m.time || Math.floor(Date.now() / 1000),
                  fromMe: isSelf,
                  senderName: m.sender?.name || m.contact?.name || msgChatId.split('@')[0],
                  session: session
                }).catch(err => console.error("[WhatsApp Global] Firestore cache log failed:", err));
              }
            }
          }
        }

        // Fetch latest messages from Firestore
        let localMessages: any[] = [];
        try {
          const dbSnap = await db.collection('whatsapp_messages')
            .orderBy('createdAt', 'desc')
            .limit(limitNum)
            .get();
          dbSnap.forEach(docSnap => {
            localMessages.push(docSnap.data());
          });
          // Filter local messages in memory per session and exclude the foreign spam number
          localMessages = localMessages.filter((msg: any) => {
            const mSess = String(msg.session || '').trim().toLowerCase();
            const configSess = String(session || '').trim().toLowerCase();
            const resolvedSess = String(uuid || '').trim().toLowerCase();
            const matchesSession = !msg.session || mSess === configSess || mSess === resolvedSess;
            return matchesSession && 
              msg.chatId !== "32246832590961@c.us" && 
              msg.from !== "32246832590961@c.us";
          });
        } catch (dbErr) {
          console.error(`[WhatsApp Global Messages] Firestore fetch failed:`, dbErr);
        }

        // Merge global history
        const mergedMap = new Map<string, any>();
        localMessages.forEach((msg) => {
          const msgId = msg.id || msg.messageId;
          if (msgId) {
            mergedMap.set(String(msgId), msg);
          }
        });
        liveMessages.forEach((msg) => {
          const msgId = msg.id || msg.messageId;
          if (msgId) {
            const currentObj = mergedMap.get(String(msgId)) || {};
            mergedMap.set(String(msgId), {
              ...currentObj,
              ...msg,
              id: msgId
            });
          }
        });

        const mergedList = Array.from(mergedMap.values())
          .filter((msg: any) => {
            const jid = String(msg.chatId || msg.from || '').toLowerCase();
            const isGroup = jid.endsWith('@g.us') || jid.endsWith('@g.id') || jid.endsWith('@temp');
            const isBroadcast = jid.includes('broadcast') || jid.includes('status');
            const isBelgiumSpam = jid.includes('32246832590961');
            return !isGroup && !isBroadcast && !isBelgiumSpam;
          })
          .sort((a, b) => {
            const timeA = new Date(a.createdAt || (a.timestamp ? a.timestamp * 1000 : 0)).getTime();
            const timeB = new Date(b.createdAt || (b.timestamp ? b.timestamp * 1000 : 0)).getTime();
            return timeB - timeA; // descending chronological order for timeline feeds
          });

        return res.json({ success: true, data: mergedList });
      }
    } catch (error: any) {
      console.error("[WhatsApp Messages Proxy Error]:", error.response?.data || error.message);
      res.json({ 
        success: false, 
        error: error.response?.data?.message || error.message || "Failed to fetch messages" 
      });
    }
  });

  // API Route: Get WhatsApp Chats (Live from gateway merged with Firestore archives)
  app.get("/api/whatsapp-chats", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
      const authResult = await verifyAdmin(idToken);
      if (!authResult.isAdmin) {
        return res.status(403).json({ error: "Forbidden: Admin access required." });
      }

      // WhatsApp CRM is disabled at user's request to prioritize Firestore quota
      return res.json({ success: true, data: [] });
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp Chats Proxy Error] DB Fetch failed:", dbErr);
      }

      const baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
      const session = settings.openwaSessionId || 'baliadventours';
      const token = settings.openwaApiKey;

      if (!token) {
        return res.json({ success: false, error: "OpenWA API Token is not configured in settings." });
      }

      const cleanToken = token.replace('Bearer ', '').trim();
      const headers = {
        'Authorization': `Bearer ${cleanToken}`,
        'X-API-Key': cleanToken,
        'X-Api-Key': cleanToken,
        'api-key': cleanToken,
        'Content-Type': 'application/json'
      };

      let uuid = session;
      try {
        const resolved = await resolveOpenWaSession(baseUrl, token, session);
        uuid = resolved.id || session;
      } catch (err: any) {
        console.log(`[WhatsApp Chats] Session resolve failed for "${session}": ${err.message}`);
      }

      const path1 = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/chats`;
      const path2 = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/get-chats`;

      let response;
      let liveChats: any[] = [];
      try {
        response = await axios.get(path1, { headers, timeout: 6000 });
      } catch (err: any) {
        console.log(`[WhatsApp Chats] Path ${path1} failed: ${err.message}. Trying Strategy 2...`);
        try {
          response = await axios.get(path2, { headers, timeout: 6000 });
        } catch (fallbackErr: any) {
          console.log(`[WhatsApp Chats] Strategy 2 failed: ${fallbackErr.message}. Trying Strategy 3...`);
          try {
            const fallbackPath = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}`;
            response = await axios.post(fallbackPath, { method: "getChats" }, { headers, timeout: 6000 });
          } catch (errAll) {
            console.log(`[WhatsApp Chats] Live fetch from gateway warning:`, errAll);
          }
        }
      }

      if (response && response.data) {
        const dataNode = response.data;
        let arr = Array.isArray(dataNode) ? dataNode : (dataNode?.response || dataNode?.data || dataNode?.chats || dataNode?.result);
        if (!arr && dataNode && typeof dataNode === 'object') {
          const arrayProp = Object.values(dataNode).find(Array.isArray);
          if (arrayProp) arr = arrayProp;
        }
        if (arr && Array.isArray(arr)) {
          liveChats = arr;
        }
      }

      // Safe cleanup of any leftover strange Belgium numbers in Firestore cache
      try {
        const queryChatId = "32246832590961@c.us";
        const cleanChatsSnap = await db.collection('whatsapp_chats').where('chatId', '==', queryChatId).get();
        for (const docSnap of cleanChatsSnap.docs) {
          await docSnap.ref.delete();
          console.log(`[WhatsApp Backend Cleanup] Deleted cached foreign chat document ${docSnap.id}`);
        }

        const cleanMessagesSnap = await db.collection('whatsapp_messages').where('chatId', '==', queryChatId).get();
        for (const docSnap of cleanMessagesSnap.docs) {
          await docSnap.ref.delete();
          console.log(`[WhatsApp Backend Cleanup] Deleted cached foreign message document ${docSnap.id}`);
        }
      } catch (cleanErr: any) {
        console.error(`[WhatsApp Backend Cleanup Error]:`, cleanErr.message);
      }

      // Fetch Firestore cached chats
      let localChats: any[] = [];
      try {
        const dbSnap = await db.collection('whatsapp_chats').get();
        dbSnap.forEach(docSnap => {
          localChats.push(docSnap.data());
        });
        // Filter local chats in memory per session and exclude the foreign spam number
        localChats = localChats.filter((chat: any) => {
          const cSess = String(chat.session || '').trim().toLowerCase();
          const configSess = String(session || '').trim().toLowerCase();
          const resolvedSess = String(uuid || '').trim().toLowerCase();
          const matchesSession = !chat.session || cSess === configSess || cSess === resolvedSess;
          return matchesSession && 
            chat.chatId !== "32246832590961@c.us" && 
            chat.id !== "32246832590961@c.us";
        });
        console.log(`[WhatsApp Chats] Loaded ${localChats.length} cached chats from Firestore for session "${session}".`);
      } catch (dbErr) {
        console.error(`[WhatsApp Chats] Firestore fetch failed:`, dbErr);
      }

      // Merge chats cleanly by JID (chatId)
      const chatsMap = new Map<string, any>();

      // 1. Add Firestore cached chats
      localChats.forEach((chat) => {
        const jid = chat.chatId || chat.id;
        if (jid) {
          chatsMap.set(String(jid), {
            id: jid,
            chatId: jid,
            name: chat.name,
            lastMessage: chat.lastMessage,
            updatedAt: chat.updatedAt
          });
        }
      });

      // 2. Add Live Gateway chats
      liveChats.forEach((chat) => {
        const jid = chat.id || chat.chatId || chat.jid;
        if (jid) {
          const jidStr = String(jid);
          const currentRecord = chatsMap.get(jidStr) || {};
          
          let lastMsg = chat.lastMessage || chat.last_message;
          if (!lastMsg && chat.messages && chat.messages.length > 0) {
            lastMsg = chat.messages[chat.messages.length - 1];
          }

          const chatName = chat.name || chat.formattedTitle || chat.contact?.name || currentRecord.name || jidStr.split('@')[0];

          chatsMap.set(jidStr, {
            ...currentRecord,
            ...chat,
            id: jidStr,
            chatId: jidStr,
            name: chatName,
            lastMessage: lastMsg || currentRecord.lastMessage
          });

          // Background persist to Firestore cache to ensure real-time CRM updates
          if (lastMsg) {
            const bodyText = lastMsg.body || lastMsg.text || 'Media / Info message';
            const isSelf = lastMsg.fromMe === true || 
                           String(lastMsg.fromMe) === 'true' || 
                           lastMsg.from_me === true || 
                           String(lastMsg.from_me) === 'true' || 
                           lastMsg.direction === 'outgoing' ||
                           lastMsg.isSelf === true ||
                           String(lastMsg.isSelf) === 'true' ||
                           lastMsg.sender?.isMe === true ||
                           String(lastMsg.sender?.isMe) === 'true';

            const direction = isSelf ? 'outgoing' : 'incoming';
            const msgId = lastMsg.id || lastMsg.messageId || `sync-msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

            logMessageToFirestore({
              id: String(msgId),
              chatId: jidStr,
              from: getJidString(lastMsg.from) || (isSelf ? 'user' : jidStr),
              to: getJidString(lastMsg.to) || (isSelf ? jidStr : 'user'),
              body: bodyText,
              direction,
              timestamp: lastMsg.timestamp || lastMsg.time || Math.floor(Date.now() / 1000),
              fromMe: isSelf,
              senderName: chatName,
              session: session
            }).catch(extErr => console.error("[whatsapp-chats-bg] Sync warning:", extErr.message));
          }
        }
      });

      const mergedChats = Array.from(chatsMap.values())
        .filter((chat: any) => {
          const jid = String(chat.chatId || chat.id || '').toLowerCase();
          const isGroup = jid.endsWith('@g.us') || jid.endsWith('@g.id') || jid.endsWith('@temp');
          const isBroadcast = jid.includes('broadcast') || jid.includes('status');
          const isBelgiumSpam = jid.includes('32246832590961');
          return !isGroup && !isBroadcast && !isBelgiumSpam;
        })
        .sort((a, b) => {
          const timeA = new Date(a.updatedAt || (a.lastMessage?.createdAt) || (a.lastMessage?.timestamp ? a.lastMessage.timestamp * 1000 : 0)).getTime();
          const timeB = new Date(b.updatedAt || (b.lastMessage?.createdAt) || (b.lastMessage?.timestamp ? b.lastMessage.timestamp * 1000 : 0)).getTime();
          return timeB - timeA; // Descending order (newest chat activity at top)
        });

      res.json({ success: true, data: mergedChats });
    } catch (error: any) {
      console.error("[WhatsApp Chats Proxy Error]:", error.response?.data || error.message);
      res.json({ 
        success: false, 
        error: error.response?.data?.message || error.message || "Failed to fetch chats" 
      });
    }
  });

  const getJidString = (val: any): string => {
    if (!val) return '';
    if (typeof val === 'string') return val;
    if (typeof val === 'object') {
      return val._serialized || val.id || val.jid || val.user || '';
    }
    return String(val);
  };

  // API Route: Deep sync WhatsApp Inbox (pull chats and recent messages from gateway into Firestore)
  app.post("/api/whatsapp-sync", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
      const authResult = await verifyAdmin(idToken);
      if (!authResult.isAdmin) {
        return res.status(403).json({ error: "Forbidden: Admin access required." });
      }

      // WhatsApp CRM is disabled at user's request to prioritize Firestore quota
      return res.json({ success: true, chatsSynced: 0, messagesSynced: 0, message: "WhatsApp CRM is disabled" });
      // Fetch communication settings
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp Sync Error] DB Fetch failed:", dbErr);
      }

      const baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
      const session = settings.openwaSessionId || 'baliadventours';
      const token = settings.openwaApiKey;

      if (!token) {
        return res.json({ success: false, error: "OpenWA API Token is not configured in settings." });
      }

      const cleanToken = token.replace('Bearer ', '').trim();
      const headers = {
        'Authorization': `Bearer ${cleanToken}`,
        'X-API-Key': cleanToken,
        'X-Api-Key': cleanToken,
        'api-key': cleanToken,
        'Content-Type': 'application/json'
      };

      let uuid = session;
      try {
        const resolved = await resolveOpenWaSession(baseUrl, token, session);
        uuid = resolved.id || session;
      } catch (err: any) {
        console.log(`[WhatsApp Sync] Session resolve failed for "${session}": ${err.message}`);
      }

      console.log(`[WhatsApp Sync] Starting Deep Inbox Sync on session: ${uuid}`);

      // Automatically register/align the webhook when syncing to ensure real-time messages are delivered
      const reqHost = req.get('host');
      if (reqHost) {
        await registerWebhookOnGateway(baseUrl, token, session, reqHost);
      }

      // 1. Fetch live chats from physical device
      const path1 = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/chats`;
      const path2 = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/get-chats`;

      let response;
      let liveChats: any[] = [];
      try {
        response = await axios.get(path1, { headers, timeout: 8000 });
      } catch (err: any) {
        console.log(`[WhatsApp Sync] Path ${path1} failed: ${err.message}. Trying Strategy 2...`);
        try {
          response = await axios.get(path2, { headers, timeout: 8000 });
        } catch (fallbackErr: any) {
          console.log(`[WhatsApp Sync] Strategy 2 failed: ${fallbackErr.message}. Trying Strategy 3...`);
          try {
            const fallbackPath = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}`;
            response = await axios.post(fallbackPath, { method: "getChats" }, { headers, timeout: 8000 });
          } catch (errAll) {
            console.log(`[WhatsApp Sync] Live chats query failed:`, errAll);
          }
        }
      }

      if (response && response.data) {
        const dataNode = response.data;
        let arr = Array.isArray(dataNode) ? dataNode : (dataNode?.response || dataNode?.data || dataNode?.chats || dataNode?.result);
        if (!arr && dataNode && typeof dataNode === 'object') {
          const arrayProp = Object.values(dataNode).find(Array.isArray);
          if (arrayProp) arr = arrayProp;
        }
        if (arr && Array.isArray(arr)) {
          liveChats = arr;
        }
      }

      // Filter and pick the top active chats
      const filteredChats = liveChats.filter((chat: any) => {
        const jid = String(chat.id || chat.chatId || chat.jid || '').toLowerCase();
        const isGroup = jid.endsWith('@g.us') || jid.endsWith('@g.id') || jid.endsWith('@temp');
        const isBroadcast = jid.includes('broadcast') || jid.includes('status');
        const isBelgiumSpam = jid.includes('32246832590961');
        return !isGroup && !isBroadcast && !isBelgiumSpam;
      });

      console.log(`[WhatsApp Sync] Found ${filteredChats.length} active chats to sync. Syncing recent messages for top 12 active ones...`);

      // Sync top 12 active chats (with limited concurrency to prevent rate limit blocks)
      const topChats = filteredChats.slice(0, 12);
      let totalChatsSynced = 0;
      let totalMessagesSynced = 0;

      for (const chat of topChats) {
        const chatId = chat.id || chat.chatId || chat.jid;
        if (!chatId) continue;

        const formattedChatId = String(chatId);
        let lastMsg = chat.lastMessage || chat.last_message;
        if (!lastMsg && chat.messages && chat.messages.length > 0) {
          lastMsg = chat.messages[chat.messages.length - 1];
        }

        const chatName = chat.name || chat.formattedTitle || chat.contact?.name || chat.contact?.formattedName || formattedChatId.split('@')[0];

        // Ensure chat metadata itself is saved to Firestore
        try {
          const chatRef = db.collection('whatsapp_chats').doc(formattedChatId);
          await chatRef.set({
            chatId: formattedChatId,
            name: chatName,
            updatedAt: new Date().toISOString(),
            session: session,
            lastMessage: lastMsg ? {
              id: lastMsg.id || `msg-${Date.now()}`,
              body: lastMsg.body || lastMsg.text || 'Media / Info message',
              fromMe: lastMsg.fromMe ?? (lastMsg.direction === 'outgoing'),
              timestamp: lastMsg.timestamp || Math.floor(Date.now() / 1000),
              direction: lastMsg.direction || (lastMsg.fromMe ? 'outgoing' : 'incoming'),
              createdAt: new Date().toISOString()
            } : null
          }, { merge: true });
          totalChatsSynced++;
        } catch (chatSaveErr) {
          console.warn(`[WhatsApp Sync] Failed to save chat entry for ${formattedChatId}:`, chatSaveErr);
        }

        // Now, fetch last 20 messages for this contact from physical phone
        const methodPath = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}`;
        let msgResponse;
        try {
          msgResponse = await axios.post(methodPath, {
            method: "getMessages",
            args: [formattedChatId, { limit: 20 }]
          }, { headers, timeout: 6000 });
        } catch (errFetchMsg) {
          console.log(`[WhatsApp Sync] getMessages for ${formattedChatId} failed, trying getAllMessagesInChat...`);
          try {
            msgResponse = await axios.post(methodPath, {
              method: "getAllMessagesInChat",
              args: [formattedChatId, true, true]
            }, { headers, timeout: 6000 });
          } catch (errFallbackMsg) {
            console.log(`[WhatsApp Sync] Message fetching failed for chat ${formattedChatId}:`, errFallbackMsg.message);
          }
        }

        if (msgResponse && msgResponse.data) {
          const mNode = msgResponse.data;
          let msgsArr = Array.isArray(mNode) ? mNode : (mNode?.response || mNode?.data || mNode?.messages || mNode?.result);
          if (!msgsArr && mNode && typeof mNode === 'object') {
            const arrayProp = Object.values(mNode).find(Array.isArray);
            if (arrayProp) msgsArr = arrayProp;
          }

          if (msgsArr && Array.isArray(msgsArr)) {
            // Log each retrieved message to Firestore cache
            for (const m of msgsArr) {
              const msgId = m.id || m.messageId || `sync-msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
              const fromStr = getJidString(m.from);
              const toStr = getJidString(m.to);
              const isSelf = m.fromMe === true || 
                             String(m.fromMe) === 'true' || 
                             m.from_me === true || 
                             String(m.from_me) === 'true' || 
                             m.direction === 'outgoing' ||
                             m.isSelf === true ||
                             String(m.isSelf) === 'true' ||
                             m.sender?.isMe === true ||
                             String(m.sender?.isMe) === 'true';

              const direction = isSelf ? 'outgoing' : 'incoming';
              const bodyText = m.body || m.text || m.message || '';

              if (bodyText) {
                await logMessageToFirestore({
                  id: String(msgId),
                  chatId: formattedChatId,
                  from: fromStr || (isSelf ? 'me' : formattedChatId),
                  to: toStr || (isSelf ? formattedChatId : 'me'),
                  body: bodyText,
                  direction,
                  timestamp: m.timestamp || m.time || Math.floor(Date.now() / 1000),
                  fromMe: isSelf,
                  senderName: m.sender?.name || m.contact?.name || chatName,
                  session: session
                });
                totalMessagesSynced++;
              }
            }
          }
        }
      }

      console.log(`[WhatsApp Sync] Successfully completed inbox sync! Saved ${totalChatsSynced} conversations & ${totalMessagesSynced} messages.`);
      res.json({
        success: true,
        message: "Successfully synchronized live inbox with local CRM.",
        chatsSynced: totalChatsSynced,
        messagesSynced: totalMessagesSynced
      });
    } catch (error: any) {
      console.error("[WhatsApp CRM Sync Error]:", error.response?.data || error.message);
      res.json({ 
        success: false, 
        error: error.response?.data?.message || error.message || "Failed to fully synchronize WhatsApp Inbox." 
      });
    }
  });

  // API Route: Send Direct WhatsApp Message
  app.post("/api/whatsapp-send", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
      const authResult = await verifyAdmin(idToken);
      if (!authResult.isAdmin) {
        return res.status(403).json({ error: "Forbidden: Admin access required." });
      }

      // Fetch settings
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp Send Proxy Error] DB Fetch failed:", dbErr);
      }

      const baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
      const session = settings.openwaSessionId || 'baliadventours';
      const token = settings.openwaApiKey;

      if (!token) {
        return res.json({ success: false, error: "OpenWA API Token is not configured in settings." });
      }

      const cleanToken = token.replace('Bearer ', '').trim();
      const headers = {
        'Authorization': `Bearer ${cleanToken}`,
        'X-API-Key': cleanToken,
        'X-Api-Key': cleanToken,
        'api-key': cleanToken,
        'Content-Type': 'application/json'
      };

      let uuid = session;
      try {
        const resolved = await resolveOpenWaSession(baseUrl, token, session);
        uuid = resolved.id || session;
      } catch (err: any) {
        console.log(`[WhatsApp Send] Session resolve failed for "${session}": ${err.message}`);
      }

      const { chatId, text } = req.body;
      if (!chatId || !text) {
        return res.status(400).json({ error: "chatId and text are required fields." });
      }

      let path = `${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/messages/send-text`;

      const response = await axios.post(path, { chatId, text }, {
        headers,
        timeout: 10000
      });

      // Log sent message to Firestore to guarantee immediate display on CRM reload/sync
      try {
        let sentId = response?.data?.id || response?.data?.response?.id || response?.data?.result?.id || `msg-${Date.now()}`;
        if (typeof sentId === 'object') {
          sentId = sentId._serialized || sentId.id || `msg-${Date.now()}`;
        }
        await logMessageToFirestore({
          id: String(sentId),
          chatId: chatId,
          from: 'me',
          to: chatId,
          body: text,
          direction: 'outgoing',
          timestamp: Math.floor(Date.now() / 1000),
          fromMe: true,
          session: session
        });
      } catch (logErr: any) {
        console.error("[WhatsApp Send] Firestore logging warning:", logErr.message);
      }

      res.json({ success: true, data: response.data });
    } catch (error: any) {
      console.error("[WhatsApp Send Proxy Error]:", error.response?.data || error.message);
      res.json({ 
        success: false, 
        error: error.response?.data?.message || error.message || "Failed to send message" 
      });
    }
  });

  // API Route: Start WhatsApp Session
  app.post("/api/whatsapp-start", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
      const authResult = await verifyAdmin(idToken);
      if (!authResult.isAdmin) {
        return res.status(403).json({ error: "Forbidden: Admin access required." });
      }

      // Fetch settings
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp Start Error] DB Fetch failed:", dbErr);
      }

      const baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
      const session = settings.openwaSessionId || 'baliadventours';
      const token = settings.openwaApiKey;

      if (!token) {
        return res.json({ success: false, error: "OpenWA API Token is not configured in settings." });
      }

      const cleanToken = token.replace('Bearer ', '').trim();
      const headers = {
        'Authorization': `Bearer ${cleanToken}`,
        'X-API-Key': cleanToken,
        'X-Api-Key': cleanToken,
        'api-key': cleanToken,
        'Content-Type': 'application/json'
      };

      let uuid = session;
      try {
        const resolved = await resolveOpenWaSession(baseUrl, token, session);
        uuid = resolved.id || session;
      } catch (err: any) {
        console.log(`[WhatsApp Start] Direct metadata lookup failed for "${session}". Will try inline start/create.`);
      }
      
      try {
        console.log(`[WhatsApp Start] Attempting start using UUID: "${uuid}"...`);
        const response = await axios.post(`${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/start`, {}, {
          headers: headers,
          timeout: 10000
        });

        const reqHost = req.get('host');
        if (reqHost) {
          registerWebhookOnGateway(baseUrl, token, session, reqHost).catch(() => {});
        }

        return res.json({ success: true, data: response.data });
      } catch (startErr: any) {
        const status = startErr.response?.status;
        const msg = startErr.response?.data?.message || startErr.message || "";
        console.log(`[WhatsApp Start] Direct start failed for UUID "${uuid}". Status: ${status}, Msg: ${msg}`);

        // If not found, attempt to create it
        if (status === 404 || msg.toLowerCase().includes("not found")) {
          console.log(`[WhatsApp Start] Session "${session}" not found. Attempting auto-creation...`);
          try {
            const createRes = await axios.post(`${baseUrl.replace(/\/$/, '')}/api/sessions`, { name: session }, {
              headers: headers,
              timeout: 10000
            });
            uuid = createRes.data?.id || uuid;
            console.log(`[WhatsApp Start] Session created. New UUID: "${uuid}". Booting...`);
          } catch (createErr: any) {
            const createStatus = createErr.response?.status;
            // 409 Conflict means the session/name already exists, which is safe to proceed
            if (createStatus !== 409) {
              throw createErr;
            }
          }

          // Try starting again
          const response = await axios.post(`${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/start`, {}, {
            headers: headers,
            timeout: 10000
          });

          const reqHost = req.get('host');
          if (reqHost) {
            registerWebhookOnGateway(baseUrl, token, session, reqHost).catch(() => {});
          }

          return res.json({ success: true, data: response.data });
        } else {
          // If already started, it might return 400 "session already started"
          if (status === 400 && msg.toLowerCase().includes("already")) {
            const reqHost = req.get('host');
            if (reqHost) {
              registerWebhookOnGateway(baseUrl, token, session, reqHost).catch(() => {});
            }
            return res.json({ success: true, message: "Session already active/started", status: "ready" });
          }
          throw startErr;
        }
      }
    } catch (error: any) {
      console.error("[WhatsApp Start Proxy Error]:", error.response?.data || error.message);
      res.json({ 
        success: false, 
        error: error.response?.data?.message || error.message || "Failed to start session" 
      });
    }
  });

  // API Route: Get WhatsApp Session QR Code
  app.get("/api/whatsapp-qr", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const idToken = authHeader?.startsWith('Bearer ') ? authHeader.split('Bearer ')[1] : undefined;
      const authResult = await verifyAdmin(idToken);
      if (!authResult.isAdmin) {
        return res.status(403).json({ error: "Forbidden: Admin access required." });
      }

      // Fetch settings
      let settings: any = {};
      try {
        const settingsDoc = await db.collection('communicationSettings').doc('global').get();
        if (settingsDoc.exists) {
          settings = settingsDoc.data();
        }
      } catch (dbErr) {
        console.error("[WhatsApp QR Error] DB Fetch failed:", dbErr);
      }

      const baseUrl = settings.openwaBaseUrl || 'https://openwa-dashboard-production-b24e.up.railway.app';
      const session = settings.openwaSessionId || 'baliadventours';
      const token = settings.openwaApiKey;

      if (!token) {
        return res.json({ success: false, error: "OpenWA API Token is not configured in settings." });
      }

      const cleanToken = token.replace('Bearer ', '').trim();
      let uuid = session;
      try {
        const resolved = await resolveOpenWaSession(baseUrl, token, session);
        uuid = resolved.id || session;
      } catch (err: any) {
        console.log(`[WhatsApp QR] Direct metadata lookup failed for "${session}". Trying fallback QR fetch.`);
      }
      
      const response = await axios.get(`${baseUrl.replace(/\/$/, '')}/api/sessions/${uuid}/qr`, {
        headers: {
          'Authorization': `Bearer ${cleanToken}`,
          'X-API-Key': cleanToken,
          'X-Api-Key': cleanToken,
          'api-key': cleanToken
        },
        timeout: 5000
      });

      res.json({ success: true, data: response.data });
    } catch (error: any) {
      console.error("[WhatsApp QR Proxy Error]:", error.response?.data || error.message);
      res.json({ 
        success: false, 
        error: error.response?.data?.message || error.message || "Failed to fetch QR code" 
      });
    }
  });

  // --- ROBUST SEO ENGINE (PERMISSION-PROOF) ---
  const getSEOContent = async (reqPath: string, type?: 'tour' | 'blog') => {
    // 1. Core Defaults (The "Zero-Failure" Layer)
    let siteName = 'Bali Adventours';
    let siteDescription = 'Book Tour and Adventours in Bali - Bali Adventours';
    try {
      const metaPath = path.join(process.cwd(), 'metadata.json');
      if (fs.existsSync(metaPath)) {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
        siteName = meta.name || siteName;
        siteDescription = meta.description || siteDescription;
      }
    } catch (e) {}

    const seo = {
      title: siteName,
      description: siteDescription,
      image: 'https://i.ibb.co.com/pvLCVYkM/ALAS-HARUM8-optimized.webp',
      siteName: siteName,
      isProduct: false,
      isArticle: false,
      status: 'default',
      preloadedData: null as any,
      keywords: ''
    };

    // 2. Specialized Logic (The "Known Pages" Layer)
    const segments = reqPath.split('/').filter(Boolean);
    const slug = segments.length > 0 ? segments[segments.length - 1] : '';
    
    // Explicit mappings for main dynamic-static pages
    const pageMappings: Record<string, { title: string; desc: string }> = {
      'tours': { 
        title: `Experience Tours with ${siteName}`, 
        desc: `Discover Bali's most extraordinary expeditions. Explore our curated collection of premium tours from majestic peaks to coastal sanctuaries.`
      },
      'blog': { 
        title: `Adventure Stories & Travel Guides | ${siteName}`, 
        desc: `Read our latest travel guides, tips and stories about exploring the beautiful island of Bali.`
      },
      'about': { 
        title: `About us | ${siteName}`, 
        desc: `Learn about our mission to provide the most authentic and premium experiences in Bali.`
      },
      'contact': { 
        title: `Contact Us | ${siteName}`, 
        desc: `Have questions? We're here to help you plan your perfect Bali adventure.`
      },
      'destinations': { 
        title: `Explore Bali Destinations | ${siteName}`, 
        desc: `Discover the best places to visit in Bali, from Ubud to Canggu and beyond.`
      },
      'planner': { 
        title: `AI-Powered Bali Trip Planner | ${siteName}`, 
        desc: `Create your personalized Bali itinerary in seconds with our advanced AI travel planner.`
      },
      'ai-hub': { 
        title: `AI Bali Travel Hub & Search-Grounded FAQs | ${siteName}`, 
        desc: `Consult our grounded AI Bali Concierge, browse semantic FAQs and smart packing/culture traveler tips compiled by local travel experts.`
      }
    };

    if (pageMappings[slug]) {
        seo.title = pageMappings[slug].title;
        seo.description = pageMappings[slug].desc;
        seo.status = 'static-page-mapped';
    } else if (slug && (type || segments.length > 0)) {
       const pretty = slug.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
       seo.title = `${pretty} | ${siteName}`;
       seo.description = `Experience ${pretty} with ${siteName}. Special offers and easy booking available.`;
       seo.status = 'slug-parsed';
    }

    if (reqPath === '/') {
       seo.title = `Book Tour and Adventours in Bali - ${siteName}`;
       seo.description = siteDescription;
       seo.status = 'home-default';
    }

    // 3. Database Fetch (The "Gold Standard" Layer - with resilient permission-proof REST fallback)
    let settings: any = null;
    try {
      // Fetch site-wide settings first
      const settingsSnap = await db.collection('settings').doc('general').get();
      if (settingsSnap.exists) {
        settings = settingsSnap.data() || {};
        console.log("[SEO Admin] Successfully fetched general settings via Admin SDK");
      }
    } catch (e: any) {
      try {
        settings = await fetchFromREST('settings', 'general');
        if (settings) {
          console.log("[SEO Channel] Successfully matched general settings");
        }
      } catch (restErr: any) {
        // Fallback silently to defaults
      }
    }

    if (settings) {
      seo.siteName = settings.siteName || seo.siteName;
      seo.image = settings.ogImage || seo.image;
      if (settings.siteKeywords) {
        seo.keywords = settings.siteKeywords;
      }
      if (reqPath === '/') {
        let derivedTitle = settings.metaTitle;
        if (!derivedTitle && settings.homeTitleFormat) {
          derivedTitle = settings.homeTitleFormat.replace(/\{\{siteName\}\}/gi, seo.siteName);
        }
        seo.title = derivedTitle || seo.title;
        seo.description = settings.siteDescription || settings.metaDescription || seo.description;
      }
    }

    try {
      // Determine content type and collection
      let collection = '';
      let isSingleDoc = false;

      if (reqPath.startsWith('/tour/')) {
        collection = 'tours';
        isSingleDoc = true;
      } else if (reqPath.startsWith('/blog/')) {
        collection = 'posts';
        isSingleDoc = true;
      } else if (reqPath === '/') {
        // PRELOAD HOME CONTENT: Fetch featured tours and categories for the home page
        let featured: any[] = [];
        let categories: any[] = [];
        
        const pruneTour = (t: any) => {
          if (!t) return null;
          return {
            id: t.id,
            slug: t.slug || "",
            title: t.title || "",
            duration: t.duration || "",
            regularPrice: t.regularPrice || 0,
            discountPrice: t.discountPrice || null,
            featuredImage: t.featuredImage || "",
            gallery: Array.isArray(t.gallery) && t.gallery.length > 0 ? [t.gallery[0]] : [],
            imageLabelId: t.imageLabelId || null,
            belowTitleLabelId: t.belowTitleLabelId || null,
            priceLabelId: t.priceLabelId || null,
            location: t.location || "",
            rating: t.rating ?? null,
            reviewsCount: t.reviewsCount ?? null,
            status: t.status || null,
            createdAt: t.createdAt || null
          };
        };

        try {
          const [featuredToursSnap, categoriesSnap] = await Promise.all([
            db.collection('tours')
              .where('status', 'in', ['published', 'active'])
              .orderBy('createdAt', 'desc')
              .limit(12)
              .get(),
            db.collection('categories').orderBy('name', 'asc').get()
          ]);
          
          featured = featuredToursSnap.docs.map(doc => pruneTour({ id: doc.id, ...doc.data() })).filter(Boolean);
          categories = categoriesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
          console.log("[SEO Admin] Successfully preloaded and pruned home content via Admin SDK");
        } catch (adminHomeErr: any) {
          try {
            const [featuredRest, categoriesRest] = await Promise.all([
              fetchFromREST('tours', undefined, {
                whereFilters: [{ field: 'status', op: 'IN', value: ['published', 'active'] }],
                orderByField: 'createdAt',
                direction: 'DESCENDING',
                limit: 12
              }),
              fetchFromREST('categories', undefined, {
                orderByField: 'name',
                direction: 'ASCENDING'
              })
            ]);
            featured = (featuredRest || []).map(pruneTour).filter(Boolean);
            categories = categoriesRest || [];
            console.log("[SEO Channel] Successfully preloaded and pruned dynamic home content list");
          } catch (restHomeErr: any) {
            // Silently fallback to standard empty arrays
          }
        }
        
        seo.preloadedData = { 
          featuredTours: featured,
          categories: categories
        };
        seo.status = 'db-home-hydrated';
      }

      if (isSingleDoc && slug) {
        let docData: any = null;
        try {
          const querySnap = await db.collection(collection).where('slug', '==', slug).limit(1).get();
          if (!querySnap.empty) {
            docData = { id: querySnap.docs[0].id, ...querySnap.docs[0].data() };
            console.log(`[SEO Admin] Successfully fetched single doc (${collection}/${slug}) via Admin SDK`);
          }
        } catch (adminDocErr: any) {
          try {
            // Retrieve the resource strictly by slug, matching the equivalent Admin SDK query.
            // This prevents mismatching statuses where tours use 'active' and posts use 'published'.
            const docsList = await fetchFromREST(collection, undefined, {
              whereFilters: [
                { field: 'slug', op: 'EQUAL', value: slug }
              ],
              limit: 1
            });
            if (docsList && docsList.length > 0) {
              docData = docsList[0];
              console.log(`[SEO Channel] Successfully matched single resource: ${collection}/${slug}`);
            }
          } catch (restDocErr: any) {
            // Silently fallback
          }
        }

        if (docData) {
          seo.preloadedData = docData;

          // 3a. Use Explicit SEO fields if they exist
          if (docData.seo) {
            seo.title = docData.seo.title || (docData.title + ' | ' + seo.siteName);
            seo.description = docData.seo.description || docData.excerpt || docData.description || seo.description;
            seo.image = docData.seo.ogImage || docData.featuredImage || (docData.gallery && docData.gallery[0]) || seo.image;
          } else {
            // Fallback to basic fields
            seo.title = docData.title + ' | ' + seo.siteName;
            seo.description = docData.excerpt || docData.description || seo.description;
            seo.image = docData.featuredImage || (docData.gallery && docData.gallery[0]) || seo.image;
          }

          seo.isProduct = collection === 'tours';
          seo.isArticle = collection === 'posts';
          seo.status = 'db-verified-hydrated';
        }
      }
    } catch (dbErr: any) {
      // Quiet fallback
    }

    return seo;
  };

  const applySEO = (html: string, seo: any, reqPath?: string) => {
    const isRedeemPwaRoute = Boolean(
      reqPath && (reqPath === '/redeem' || reqPath.startsWith('/redeem/') || reqPath === '/reader' || reqPath.startsWith('/reader/'))
    );
    const resolvedTitle = isRedeemPwaRoute
      ? 'Caspla Redeem & POS — Mobile Cashier & Wristband Station'
      : (seo.title || seo.siteName);
    const resolvedDesc = isRedeemPwaRoute
      ? 'Installable mobile PWA for NFC wristband redemption, top-up, and onsite Cashier POS checkout.'
      : (seo.description || '');
    const safeTitle = escapeHtml(resolvedTitle || 'Caspla Bali Group');
    const safeDesc = escapeHtml(resolvedDesc);
    const safeKeywords = escapeHtml(seo.keywords || '');
    const safeSiteName = escapeHtml(isRedeemPwaRoute ? 'Caspla Redeem & POS' : (seo.siteName || 'Caspla Bali Group'));
    const safeStatus = escapeHtml(seo.status || 'ok');
    const debugTag = `\n    <!-- SEO INJECTED BY SERVER (${safeStatus}) - ${new Date().toISOString()} -->\n    <meta name="seo-engine" content="express-ssr-v3" />\n    <meta name="seo-status" content="${safeStatus}" />`;

    // Data injection for hydration (HTML-escaped to prevent script-tag breakout XSS)
    const dataScript = seo.preloadedData ? `\n    <script id="preloaded-data" type="application/json">${escapeJsonForHtmlScript(seo.preloadedData)}</script>\n    <script>window.__PRELOADED_DATA__ = JSON.parse(document.getElementById('preloaded-data').textContent || 'null');</script>` : '';

    const rawOgImage = isRedeemPwaRoute ? '/pwa-512x512.png' : String(seo.image || '');
    const safeOgImage = escapeHtml(rawOgImage);

    // Preload critical assets
    const preloadTags = `
    ${!isRedeemPwaRoute && rawOgImage ? `\n    <link rel="preload" as="image" href="${safeOgImage}" />` : ''}`;

    let modified = html;

    // Swap manifest to dedicated /redeem PWA manifest so sharing /redeem installs straight to /redeem
    if (isRedeemPwaRoute) {
      if (/<link[^>]*rel="manifest"[^>]*>/i.test(modified)) {
        modified = modified.replace(
          /<link[^>]*rel="manifest"[^>]*>/i,
          () => '<link rel="manifest" href="/redeem-manifest.webmanifest" />'
        );
      } else {
        modified = modified.replace(
          '</head>',
          () => '    <link rel="manifest" href="/redeem-manifest.webmanifest" />\n  </head>'
        );
      }
      modified = modified.replace(
        /<meta\s+name="apple-mobile-web-app-title"\s+content="[^"]*"\s*\/?>/i,
        () => '<meta name="apple-mobile-web-app-title" content="Caspla POS" />'
      );
    }

    // Remove pre-existing duplicate/fallback open graph, twitter, and keywords tags in template
    modified = modified.replace(/<meta\s+[^>]*property="og:[^"]*"[^>]*\/?>/gi, '');
    modified = modified.replace(/<meta\s+[^>]*name="twitter:[^"]*"[^>]*\/?>/gi, '');
    modified = modified.replace(/<meta\s+[^>]*name="keywords"[^>]*\/?>/gi, '');
    
    // Replace Title
    if (modified.includes('<title>')) {
      modified = modified.replace(/<title>.*?<\/title>/i, () => `<title>${safeTitle}</title>`);
    } else {
      modified = modified.replace('</head>', () => `<title>${safeTitle}</title></head>`);
    }

    // Replace Description
    if (modified.includes('name="description"')) {
      modified = modified.replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i, () => `<meta name="description" content="${safeDesc}" />`);
    } else {
      modified = modified.replace('</head>', () => `<meta name="description" content="${safeDesc}" /></head>`);
    }

    // Inject OG & Keywords Tags
    const ogTags = `
    <meta name="keywords" content="${safeKeywords}" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${safeDesc}" />
    <meta property="og:image" content="${safeOgImage}" />
    <meta property="og:type" content="${seo.isProduct ? 'product' : (seo.isArticle ? 'article' : 'website')}" />
    <meta property="og:site_name" content="${safeSiteName}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${safeTitle}" />
    <meta name="twitter:description" content="${safeDesc}" />
    <meta name="twitter:image" content="${safeOgImage}" />${dataScript}${preloadTags}${debugTag}`;

    return modified.replace('</head>', () => `${ogTags}</head>`);
  };

  const isProd = 
    process.env.NODE_ENV === "production" || 
    (typeof __filename !== "undefined" && (__filename.includes("server.cjs") || __filename.includes("dist"))) ||
    (typeof import.meta !== "undefined" && import.meta.url && (import.meta.url.includes("server.cjs") || import.meta.url.includes("dist")));

  // Block direct HTTP access to internal config/source files in both dev and production
  app.use((req, res, next) => {
    let reqPath = '';
    try {
      reqPath = decodeURIComponent(req.path || '').toLowerCase();
    } catch {
      return res.status(400).set({ 'Content-Type': 'text/plain' }).send('Bad Request');
    }
    const blockedExactOrSuffix = [
      '/firebase-applet-config.json',
      '/firebase-blueprint.json',
      '/firebase.json',
      '/firestore.rules',
      '/package.json',
      '/package-lock.json',
      '/bun.lock',
      '/tsconfig.json',
      '/vite.config.ts',
      '/server.ts',
      '/metadata.json',
    ];
    const isBlocked =
      blockedExactOrSuffix.some((p) => reqPath === p || reqPath.endsWith(p)) ||
      reqPath.includes('/.env') ||
      reqPath.includes('/.git') ||
      reqPath.endsWith('.env');
    if (isBlocked) {
      return res.status(404).set({ 'Content-Type': 'text/plain' }).send('Not Found');
    }
    return next();
  });

  if (!isProd) {
    const isHmrDisabled = process.env.DISABLE_HMR === 'true';
    const disableHmrClientWsPlugin = isHmrDisabled
      ? [
          {
            name: "disable-hmr-client-ws",
            enforce: "post" as const,
            transform(code: string, id: string) {
              const normalizedId = id.replace(/\\/g, "/");
              if (!normalizedId.endsWith("/vite/dist/client/client.mjs")) {
                return null;
              }
              let patched = code.replace(
                /const transport = normalizeModuleRunnerTransport\([\s\S]*?\n\);\s*\nlet willUnload = false;/,
                `const transport = normalizeModuleRunnerTransport({\n  async connect() {},\n  async disconnect() {},\n  send() {}\n});\nlet willUnload = false;`
              );
              patched = patched.replace(
                /transport\.connect\(createHMRHandler\(handleMessage\)\);/,
                "/* HMR WebSocket connection disabled via DISABLE_HMR=true */"
              );
              return patched === code ? null : { code: patched, map: null };
            },
          },
        ]
      : [];

    // Initialize Vite asynchronously so httpServer binds port 3000 immediately
    // without triggering platform dev-server startup timeouts.
    const viteReady = import("vite").then(({ createServer: createViteServer }) =>
      createViteServer({
        plugins: disableHmrClientWsPlugin,
        server: {
          middlewareMode: true,
          ...(isHmrDisabled ? { ws: false, hmr: false } : { hmr: { server: httpServer } }),
        },
        appType: "spa",
      })
    );

    viteReady.catch((err) => {
      console.error("[Server] Vite initialization failed:", err);
    });

    // Mount Vite development middleware FIRST (awaiting initialization only if still warming up)
    app.use(async (req, res, next) => {
      try {
        const vite = await viteReady;
        return vite.middlewares(req, res, next);
      } catch (err) {
        return next(err);
      }
    });

    app.get('*', async (req, res, next) => {
      // Skip API and logic for file extensions (images, scripts, etc)
      if (req.path.startsWith('/api/') || (req.path.includes('.') && !req.path.endsWith('.html'))) {
        return next();
      }

      const vite = await viteReady;
      try {
        const url = req.originalUrl;
        let template = await fs.promises.readFile(path.join(process.cwd(), 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({
          'Content-Type': 'text/html',
          'X-SEO-Engine': 'vite-dev-spa',
        }).end(template);
      } catch (e: any) {
        vite.ssrFixStacktrace(e);
        next(e);
      }
    });
  } else {
    let distPath = path.join(process.cwd(), 'dist');
    
    // Auto-detect correct dist folder in serverless or standard container environments
    const hasIndexFile = (dir: string) => fs.existsSync(path.join(dir, 'index.html')) || fs.existsSync(path.join(dir, 'index.template.html'));
    
    if (!fs.existsSync(distPath) || !hasIndexFile(distPath)) {
      const currentFilename = typeof import.meta !== 'undefined' && import.meta.url ? fileURLToPath(import.meta.url) : (typeof __filename !== 'undefined' ? __filename : '');
      const currentDirname = currentFilename ? path.dirname(currentFilename) : (typeof __dirname !== 'undefined' ? __dirname : '');
      const candidates = [
        path.resolve(currentDirname, 'dist'),
        path.resolve(currentDirname, '..', 'dist'),
        path.resolve(currentDirname, '..', '..', 'dist'),
        '/var/task/dist',
        '/var/task/app/dist',
        path.resolve(process.cwd(), 'dist'),
      ];
      for (const cand of candidates) {
        if (fs.existsSync(cand) && hasIndexFile(cand)) {
          distPath = cand;
          break;
        }
      }
    }

    app.use('/assets', express.static(path.join(distPath, 'assets'), {
      maxAge: '1y',
      immutable: true
    }));

    app.get('*', async (req, res, next) => {
      // 1. Fast protection against malicious bot scanners probing WordPress or other server exploits.
      // This saves massive network traffic (solving 5GB/12hr bandwidth spikes) and prevents useless database lookups.
      const lowercasePath = req.path.toLowerCase();
      const isBotProbe = 
        lowercasePath.includes('/wp-') ||
        lowercasePath.includes('/xmlrpc') ||
        lowercasePath.includes('/administrator') ||
        lowercasePath.includes('/phpmyadmin') ||
        lowercasePath.includes('/cgi-bin') ||
        lowercasePath.includes('/.env') ||
        lowercasePath.includes('/.git') ||
        lowercasePath.endsWith('.php') ||
        lowercasePath.endsWith('.asp') ||
        lowercasePath.endsWith('.aspx') ||
        lowercasePath.endsWith('.jsp') ||
        lowercasePath.endsWith('.ini') ||
        lowercasePath.endsWith('.sql') ||
        lowercasePath.endsWith('.env') ||
        lowercasePath.endsWith('.yml') ||
        lowercasePath.endsWith('.yaml') ||
        lowercasePath.endsWith('.bak');

      if (isBotProbe) {
        return res.status(404).set({
          'Content-Type': 'text/plain',
          'Cache-Control': 'public, max-age=86400' // cache bad paths at Vercel edge for 1 day
        }).send('Not Found');
      }

      // Skip API and files (images, fonts, etc)
      if (req.path.startsWith('/api/') || (req.path.includes('.') && !req.path.endsWith('.html'))) {
        return next();
      }

      try {
        let type: 'tour' | 'blog' | undefined;
        if (req.path.startsWith('/tour/')) type = 'tour';
        if (req.path.startsWith('/blog/')) type = 'blog';

        const seo = await getSEOContent(req.path, type);
        
        // Find correct index.template.html or index.html path resolving dynamically
        let htmlPath = path.join(distPath, 'index.template.html');
        if (!fs.existsSync(htmlPath)) {
          htmlPath = path.join(distPath, 'index.html');
        }
        
        if (!fs.existsSync(htmlPath)) {
          const currentFilename = typeof import.meta !== 'undefined' && import.meta.url ? fileURLToPath(import.meta.url) : (typeof __filename !== 'undefined' ? __filename : '');
          const currentDirname = currentFilename ? path.dirname(currentFilename) : (typeof __dirname !== 'undefined' ? __dirname : '');
          const htmlCandidates = [
            path.resolve(process.cwd(), 'dist', 'index.template.html'),
            path.resolve(process.cwd(), 'dist', 'index.html'),
            path.resolve(currentDirname, 'dist', 'index.template.html'),
            path.resolve(currentDirname, 'dist', 'index.html'),
            path.resolve(currentDirname, '..', 'dist', 'index.template.html'),
            path.resolve(currentDirname, '..', 'dist', 'index.html'),
            path.resolve(currentDirname, '..', '..', 'dist', 'index.template.html'),
            path.resolve(currentDirname, '..', '..', 'dist', 'index.html'),
            '/var/task/dist/index.template.html',
            '/var/task/dist/index.html',
            '/var/task/app/dist/index.template.html',
            '/var/task/app/dist/index.html'
          ];
          for (const cand of htmlCandidates) {
            if (fs.existsSync(cand)) {
              htmlPath = cand;
              break;
            }
          }
        }

        // Calculate optimized Cache-Control header for Edge CDN caching of public user-facing routes.
        // This ensures pages are served instantly by the CDN with 0% database or CPU overhead on subsequent hits.
        let cacheHeader = 'no-store, no-cache, must-revalidate, proxy-revalidate';
        const isPublicPage = req.path === '/' || 
                             req.path.startsWith('/tour/') || 
                             req.path.startsWith('/blog/') || 
                             ['/tours', '/blog', '/about', '/contact', '/destinations', '/planner', '/ai-hub', '/price-list', '/track-booking'].includes(req.path);
        
        if (isPublicPage) {
          cacheHeader = 'public, max-age=0, s-maxage=600, stale-while-revalidate=1200';
        }

        if (fs.existsSync(htmlPath)) {
          const template = await fs.promises.readFile(htmlPath, 'utf-8');
          const html = applySEO(template, seo, req.path);
          res.status(200).set({ 
            'Content-Type': 'text/html',
            'Cache-Control': cacheHeader,
            'X-SEO-Engine': 'express-ssr',
            'X-SEO-Status': seo.status 
          }).send(html);
        } else {
          // If index.html is still missing in compilation bundle, send a compliant inline HTML from fallback template.
          // This keeps client-side SPA routing entirely functioning and loads correct bundle files.
          const html = applySEO(fallbackHtmlTemplate, seo, req.path);
          res.status(200).set({ 
            'Content-Type': 'text/html',
            'Cache-Control': cacheHeader,
            'X-SEO-Engine': 'express-ssr-inline-fallback',
            'X-SEO-Status': 'fallback' 
          }).send(html);
        }
      } catch (error) {
        console.error("[SEO Prod Error]:", error);
        try {
          res.status(500).set({
            'Content-Type': 'text/html',
            'Cache-Control': 'no-store, no-cache, must-revalidate'
          });
          const fallbackPath = fs.existsSync(path.join(distPath, 'index.template.html'))
            ? path.join(distPath, 'index.template.html')
            : path.join(distPath, 'index.html');
          res.sendFile(fallbackPath);
        } catch (sendErr) {
          res.status(200).set({
            'Content-Type': 'text/html',
            'Cache-Control': 'no-store, no-cache, must-revalidate'
          }).send(fallbackHtmlTemplate);
        }
      }
    });

    app.use(express.static(distPath, {
      index: false,
      maxAge: '1h'
    }));
  }


  return { app, httpServer };
}

// Start the server
createServer().then(({ httpServer }) => {
  const PORT = resolveListenPort();
  const HOST = resolveListenHost();
  httpServer.on("error", (err: any) => {
    console.error(`[Server] Failed to bind ${HOST}:${PORT}:`, err);
    process.exit(1);
  });
  httpServer.listen(PORT, HOST, () => {
    console.log(`Server running on http://${HOST}:${PORT}`);
  });
}).catch(err => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
