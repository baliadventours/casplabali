import { collection, doc, getDocs, limit, query, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, provisionAuthUserBySuperadmin } from './firebase';

export interface GeneratedAgentCredentials {
  status: 'created' | 'linked' | 'error';
  agentId: string;
  agentCode: string;
  agentName: string;
  companyName: string;
  email: string;
  password?: string;
  uid?: string;
  loginUrl: string;
  message?: string;
}

export interface DuplicateAgentMatch {
  field: 'email' | 'phone';
  value: string;
  existingId: string;
  existingName: string;
  source: 'agents' | 'users';
  message: string;
}

export function normalizeAgentEmail(raw?: string | null): string {
  return String(raw || '').trim().toLowerCase();
}

/**
 * Normalizes phone/WhatsApp strings to digits-only for reliable duplicate matching.
 * Converts Indonesian leading "0" numbers (e.g. 0812-xxx) to "62812xxx".
 */
export function normalizeAgentPhone(raw?: string | null): string {
  let digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('0') && digits.length >= 9) {
    digits = `62${digits.slice(1)}`;
  }
  return digits;
}

/**
 * Checks Firestore / D1 (`agents` and `users`) to ensure no other agent already uses
 * the same email address or phone/WhatsApp number.
 */
export async function findDuplicateAgent(params: {
  email?: string | null;
  phone?: string | null;
  excludeAgentId?: string | null;
  excludeUid?: string | null;
}): Promise<DuplicateAgentMatch | null> {
  const cleanEmail = normalizeAgentEmail(params.email);
  const cleanPhone = normalizeAgentPhone(params.phone);
  if (!cleanEmail && !cleanPhone) return null;

  const excludeAgentId = params.excludeAgentId ? String(params.excludeAgentId) : '';
  const excludeUid = params.excludeUid ? String(params.excludeUid) : '';

  const [agentsSnap, usersSnap] = await Promise.all([
    getDocs(query(collection(db, 'agents'), limit(1000))).catch(() => null),
    getDocs(query(collection(db, 'users'), limit(1000))).catch(() => null),
  ]);

  if (agentsSnap) {
    for (const d of agentsSnap.docs) {
      if (excludeAgentId && d.id === excludeAgentId) continue;
      const raw = d.data() as Record<string, any>;
      const existingName =
        String(raw.name || raw.companyName || raw.agencyName || raw.code || 'existing agent').trim();

      const existingEmails = [
        normalizeAgentEmail(raw.email),
        normalizeAgentEmail(raw.loginEmail),
      ].filter(Boolean);

      if (cleanEmail && existingEmails.includes(cleanEmail)) {
        return {
          field: 'email',
          value: cleanEmail,
          existingId: d.id,
          existingName,
          source: 'agents',
          message: `An agent with email "${cleanEmail}" already exists (${existingName}). Please use a different email or edit the existing agent.`,
        };
      }

      if (cleanPhone && cleanPhone.length >= 7) {
        const existingPhones = [
          normalizeAgentPhone(raw.phone),
          normalizeAgentPhone(raw.whatsapp),
        ].filter(Boolean);
        if (existingPhones.includes(cleanPhone)) {
          return {
            field: 'phone',
            value: String(params.phone || cleanPhone).trim(),
            existingId: d.id,
            existingName,
            source: 'agents',
            message: `An agent with phone number "${String(params.phone || cleanPhone).trim()}" already exists (${existingName}). Please use a different phone number or edit the existing agent.`,
          };
        }
      }
    }
  }

  if (usersSnap) {
    for (const d of usersSnap.docs) {
      if (excludeUid && d.id === excludeUid) continue;
      const raw = d.data() as Record<string, any>;
      // Skip user doc that already belongs to the agent currently being edited
      if (excludeAgentId && (d.id === excludeAgentId || String(raw.agentId || '') === excludeAgentId)) {
        continue;
      }

      const role = String(raw.role || '').trim().toLowerCase();
      const existingName =
        String(raw.displayName || raw.companyName || raw.email || 'existing account').trim();
      const existingEmail = normalizeAgentEmail(raw.email);

      if (cleanEmail && existingEmail === cleanEmail) {
        return {
          field: 'email',
          value: cleanEmail,
          existingId: d.id,
          existingName,
          source: 'users',
          message: `Email "${cleanEmail}" is already registered to another account (${existingName}${role ? ` · ${role}` : ''}). Please use a unique email address.`,
        };
      }

      if (cleanPhone && cleanPhone.length >= 7 && role === 'agent') {
        const existingPhones = [
          normalizeAgentPhone(raw.phoneNumber),
          normalizeAgentPhone(raw.phone),
          normalizeAgentPhone(raw.whatsapp),
        ].filter(Boolean);
        if (existingPhones.includes(cleanPhone)) {
          return {
            field: 'phone',
            value: String(params.phone || cleanPhone).trim(),
            existingId: d.id,
            existingName,
            source: 'users',
            message: `Phone number "${String(params.phone || cleanPhone).trim()}" is already registered to another agent account (${existingName}).`,
          };
        }
      }
    }
  }

  return null;
}

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '!@#$%&*';
const ALL_CHARS = UPPER + LOWER + DIGITS + SYMBOLS;

function secureRandomIndex(max: number): number {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % max;
}

/**
 * Generates a strong, readable temporary password using CSPRNG (`crypto.getRandomValues`).
 * Avoids ambiguous characters (0/O/1/l/I) so partners can type it easily from WhatsApp or email.
 */
export function generateSecureAgentPassword(length = 12): string {
  const safeLen = Math.max(10, Math.min(24, length));
  const chars: string[] = [
    UPPER[secureRandomIndex(UPPER.length)],
    LOWER[secureRandomIndex(LOWER.length)],
    DIGITS[secureRandomIndex(DIGITS.length)],
    SYMBOLS[secureRandomIndex(SYMBOLS.length)],
  ];
  while (chars.length < safeLen) {
    chars.push(ALL_CHARS[secureRandomIndex(ALL_CHARS.length)]);
  }
  // Fisher-Yates shuffle with CSPRNG
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = secureRandomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

/**
 * Generates a clean default login email from agent code/name when the admin doesn't enter one.
 */
export function deriveAgentLoginEmail(agentCode: string, agentName: string): string {
  const raw = (agentCode || agentName || 'agent')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
  const slug = raw || `agt-${Date.now().toString(36).slice(-5)}`;
  return `${slug}@agent.casplabali.com`;
}

export function getAgentLoginUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/agent/login`;
  }
  return '/agent/login';
}

export function buildAgentWelcomeMessage(creds: GeneratedAgentCredentials): string {
  const lines = [
    `Hello ${creds.agentName},`,
    '',
    `Your Caspla Partner Portal account is ready!`,
    `Company: ${creds.companyName}`,
    `Agent ID: ${creds.agentCode}`,
    '',
    `Agent Login URL: ${creds.loginUrl}`,
    `Email: ${creds.email}`,
  ];
  if (creds.password) {
    lines.push(`Temporary Password: ${creds.password}`);
  }
  lines.push(
    '',
    'Please sign in using the link above to submit bookings, view contract rates, and track payouts. We recommend changing your password after your first sign-in.'
  );
  return lines.join('\n');
}

/**
 * Provisions a real `agent` auth account without interrupting the active Admin session,
 * and links the `users/{uid}` document to the `agents/{agentId}` profile.
 * Never persists plaintext passwords in Firestore/D1 documents.
 */
export async function provisionAgentLoginAccount(params: {
  agentId: string;
  agentCode: string;
  agentName: string;
  companyName?: string;
  contactPerson?: string;
  email: string;
  phone?: string;
  password: string;
  commissionRatePct?: number;
  onSiteCommissionRatePct?: number;
}): Promise<GeneratedAgentCredentials> {
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.agentName.trim();
  const cleanCompany = (params.companyName || cleanName).trim();
  const loginUrl = getAgentLoginUrl();

  if (!cleanEmail || !cleanEmail.includes('@')) {
    return {
      status: 'error',
      agentId: params.agentId,
      agentCode: params.agentCode,
      agentName: cleanName,
      companyName: cleanCompany,
      email: cleanEmail,
      loginUrl,
      message: 'A valid email address is required to create an agent login.',
    };
  }

  try {
    const provisioned = await provisionAuthUserBySuperadmin({
      email: cleanEmail,
      password: params.password,
      displayName: cleanName,
      role: 'agent',
    });

    await setDoc(
      doc(db, 'users', provisioned.uid),
      {
        uid: provisioned.uid,
        email: cleanEmail,
        displayName: cleanName,
        companyName: cleanCompany,
        contactPerson: (params.contactPerson || cleanName).trim(),
        phoneNumber: (params.phone || '').trim(),
        role: 'agent',
        agentId: params.agentId,
        agentCode: params.agentCode,
        commissionRate: Number(params.commissionRatePct ?? 15),
        onSiteCommissionRatePct: Number(
          params.onSiteCommissionRatePct ?? params.commissionRatePct ?? 15
        ),
        discountRate: Number(params.commissionRatePct ?? 15),
        updatedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );

    // Link auth uid back onto agent record (never store password!)
    await setDoc(
      doc(db, 'agents', params.agentId),
      {
        loginUid: provisioned.uid,
        loginEmail: cleanEmail,
        hasLoginAccount: true,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    ).catch(() => {});

    return {
      status: 'created',
      agentId: params.agentId,
      agentCode: params.agentCode,
      agentName: cleanName,
      companyName: cleanCompany,
      email: cleanEmail,
      password: params.password,
      uid: provisioned.uid,
      loginUrl,
    };
  } catch (err: any) {
    const msg = String(err?.message || '').toLowerCase();
    const code = String(err?.code || err?.data?.code || '').toLowerCase();
    const alreadyExists =
      code.includes('email-already-in-use') ||
      msg.includes('already exists') ||
      msg.includes('already in use');

    if (alreadyExists) {
      return {
        status: 'error',
        agentId: params.agentId,
        agentCode: params.agentCode,
        agentName: cleanName,
        companyName: cleanCompany,
        email: cleanEmail,
        loginUrl,
        message: `Email "${cleanEmail}" is already registered to an existing account. Existing agent/user records were not modified or replaced.`,
      };
    }

    return {
      status: 'error',
      agentId: params.agentId,
      agentCode: params.agentCode,
      agentName: cleanName,
      companyName: cleanCompany,
      email: cleanEmail,
      loginUrl,
      message: err?.message || 'Agent profile saved, but login account could not be created.',
    };
  }
}
