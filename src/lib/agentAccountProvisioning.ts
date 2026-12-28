import { collection, doc, getDocs, query, serverTimestamp, setDoc, where } from 'firebase/firestore';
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
      try {
        const snap = await getDocs(
          query(collection(db, 'users'), where('email', '==', cleanEmail))
        );
        const existingDoc = snap.docs[0];
        if (existingDoc) {
          await setDoc(
            doc(db, 'users', existingDoc.id),
            {
              agentId: params.agentId,
              agentCode: params.agentCode,
              companyName: cleanCompany,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
          await setDoc(
            doc(db, 'agents', params.agentId),
            {
              loginUid: existingDoc.id,
              loginEmail: cleanEmail,
              hasLoginAccount: true,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => {});

          return {
            status: 'linked',
            agentId: params.agentId,
            agentCode: params.agentCode,
            agentName: cleanName,
            companyName: cleanCompany,
            email: cleanEmail,
            uid: existingDoc.id,
            loginUrl,
            message:
              'An account with this email already exists. It has been linked to this agent profile (existing password unchanged).',
          };
        }
      } catch {
        // fall through to message below
      }

      return {
        status: 'linked',
        agentId: params.agentId,
        agentCode: params.agentCode,
        agentName: cleanName,
        companyName: cleanCompany,
        email: cleanEmail,
        loginUrl,
        message:
          'An account with this email already exists. The agent profile was saved; use Forgot Password on Agent Login if they need a reset.',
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
