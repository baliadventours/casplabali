import { useEffect, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import { DeletePermissionRequest, SystemLogEntry, UserProfile } from '../types';
import { normalizeRole } from './rbac';

export function toDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toMonthKey(date: Date = new Date()): string {
  return toDateKey(date).slice(0, 7);
}

export interface LogSystemEventInput {
  category: SystemLogEntry['category'];
  action: string;
  targetCollection?: string;
  entityType?: string;
  targetId?: string;
  entityId?: string;
  targetLabel?: string;
  details?: string;
  summary?: string;
  severity?: 'info' | 'warning' | 'critical';
  actorName?: string;
  actorProfile?: UserProfile | null;
}

export async function logSystemEvent(input: LogSystemEventInput): Promise<void> {
  try {
    const user = auth.currentUser;
    const now = new Date();
    const actorEmail =
      input.actorProfile?.email || user?.email || 'system@casplabali.com';
    const actorName =
      input.actorName ||
      input.actorProfile?.displayName ||
      user?.displayName ||
      actorEmail.split('@')[0] ||
      'System';
    const actorRole = normalizeRole(input.actorProfile?.role, actorEmail);
    const resolvedCollection = input.targetCollection || input.entityType;
    const resolvedTargetId = input.targetId || input.entityId;
    const resolvedDetails = input.details || input.summary;

    const payload: Omit<SystemLogEntry, 'id'> = {
      timestamp: now.toISOString(),
      dateKey: toDateKey(now),
      monthKey: toMonthKey(now),
      category: input.category,
      action: input.action,
      ...(resolvedCollection ? { targetCollection: resolvedCollection } : {}),
      ...(resolvedTargetId ? { targetId: resolvedTargetId } : {}),
      ...(input.targetLabel ? { targetLabel: input.targetLabel } : {}),
      ...(resolvedDetails ? { details: resolvedDetails.slice(0, 500) } : {}),
      severity: input.severity || 'info',
      actorUid: input.actorProfile?.uid || user?.uid || 'system',
      actorEmail,
      actorName,
      actorRole,
      createdAt: serverTimestamp(),
    };

    await addDoc(collection(db, 'system_logs'), payload);
  } catch (err) {
    // Non-blocking audit log
    console.warn('[SystemLogger] Failed to append audit event:', err);
  }
}

export interface SubmitDeleteRequestInput {
  targetCollection: string;
  targetId: string;
  targetLabel: string;
  reason: string;
  actorProfile?: UserProfile | null;
}

export async function submitDeletePermissionRequest(
  input: SubmitDeleteRequestInput
): Promise<string> {
  const user = auth.currentUser;
  const now = new Date();
  const actorEmail =
    input.actorProfile?.email || user?.email || 'staff@casplabali.com';
  const actorName =
    input.actorProfile?.displayName ||
    user?.displayName ||
    actorEmail.split('@')[0] ||
    'Staff';
  const actorRole = normalizeRole(input.actorProfile?.role, actorEmail);

  const payload: Omit<DeletePermissionRequest, 'id'> = {
    targetCollection: input.targetCollection,
    targetId: input.targetId,
    targetLabel: input.targetLabel,
    reason: input.reason.trim() || 'Requested deletion',
    status: 'pending',
    requestedByUid: input.actorProfile?.uid || user?.uid || 'unknown',
    requestedByEmail: actorEmail,
    requestedByName: actorName,
    requestedByRole: actorRole,
    timestamp: now.toISOString(),
    dateKey: toDateKey(now),
    monthKey: toMonthKey(now),
    createdAt: serverTimestamp(),
  };

  const docRef = await addDoc(collection(db, 'delete_requests'), payload);

  await logSystemEvent({
    category: 'delete_governance',
    action: 'DELETE_REQUESTED',
    targetCollection: input.targetCollection,
    targetId: input.targetId,
    targetLabel: input.targetLabel,
    details: `Reason: ${payload.reason}`,
    severity: 'warning',
    actorProfile: input.actorProfile,
  });

  return docRef.id;
}

export async function approveDeleteRequest(
  req: DeletePermissionRequest,
  reviewerProfile?: UserProfile | null,
  reviewNotes?: string
): Promise<void> {
  const user = auth.currentUser;
  const reviewerEmail = reviewerProfile?.email || user?.email || 'manager@casplabali.com';
  const reviewerName =
    reviewerProfile?.displayName ||
    user?.displayName ||
    reviewerEmail.split('@')[0] ||
    'Manager';
  const reviewerRole = normalizeRole(reviewerProfile?.role, reviewerEmail);

  // Execute the underlying delete first
  await deleteDoc(doc(db, req.targetCollection, req.targetId));

  // If booking is deleted, clean up optional companion docs safely
  if (req.targetCollection === 'bookings') {
    await Promise.allSettled([
      deleteDoc(doc(db, 'accounting_entries', `je_${req.targetId}`)),
      deleteDoc(doc(db, 'accounting_transactions', `tx_in_${req.targetId}`)),
      deleteDoc(doc(db, 'accounting_transactions', `tx_comm_${req.targetId}`)),
      deleteDoc(doc(db, 'accounting_bills', `bill_comm_${req.targetId}`)),
    ]);
  }

  await updateDoc(doc(db, 'delete_requests', req.id), {
    status: 'approved',
    reviewedByUid: reviewerProfile?.uid || user?.uid || 'manager',
    reviewedByName: reviewerName,
    reviewedByRole: reviewerRole,
    reviewedAt: new Date().toISOString(),
    ...(reviewNotes ? { reviewNotes: reviewNotes.trim() } : {}),
  });

  await logSystemEvent({
    category: 'delete_governance',
    action: 'DELETE_APPROVED',
    targetCollection: req.targetCollection,
    targetId: req.targetId,
    targetLabel: req.targetLabel,
    details: `Approved delete requested by ${req.requestedByName} (${req.requestedByRole}). Reason: ${req.reason}`,
    severity: 'critical',
    actorProfile: reviewerProfile,
  });
}

export async function rejectDeleteRequest(
  req: DeletePermissionRequest,
  reviewerProfile?: UserProfile | null,
  reviewNotes?: string
): Promise<void> {
  const user = auth.currentUser;
  const reviewerEmail = reviewerProfile?.email || user?.email || 'manager@casplabali.com';
  const reviewerName =
    reviewerProfile?.displayName ||
    user?.displayName ||
    reviewerEmail.split('@')[0] ||
    'Manager';
  const reviewerRole = normalizeRole(reviewerProfile?.role, reviewerEmail);

  await updateDoc(doc(db, 'delete_requests', req.id), {
    status: 'rejected',
    reviewedByUid: reviewerProfile?.uid || user?.uid || 'manager',
    reviewedByName: reviewerName,
    reviewedByRole: reviewerRole,
    reviewedAt: new Date().toISOString(),
    reviewNotes: reviewNotes?.trim() || 'Rejected by Manager',
  });

  await logSystemEvent({
    category: 'delete_governance',
    action: 'DELETE_REJECTED',
    targetCollection: req.targetCollection,
    targetId: req.targetId,
    targetLabel: req.targetLabel,
    details: `Rejected delete requested by ${req.requestedByName} (${req.requestedByRole}).`,
    severity: 'info',
    actorProfile: reviewerProfile,
  });
}

export function usePendingDeleteRequests(enabled: boolean) {
  const [pendingRequests, setPendingRequests] = useState<DeletePermissionRequest[]>([]);

  useEffect(() => {
    if (!enabled) {
      setPendingRequests([]);
      return;
    }

    const q = query(
      collection(db, 'delete_requests'),
      where('status', '==', 'pending')
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<DeletePermissionRequest, 'id'>) }))
          .sort(
            (a, b) =>
              new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime()
          );
        setPendingRequests(list);
      },
      () => {}
    );

    return () => unsub();
  }, [enabled]);

  return pendingRequests;
}
