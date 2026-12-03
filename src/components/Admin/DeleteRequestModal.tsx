import React, { useState } from 'react';
import { ShieldAlert, X, Send, CheckCircle2 } from 'lucide-react';
import { UserProfile } from '../../types';
import { submitDeletePermissionRequest } from '../../lib/systemLogger';

export interface DeleteRequestTarget {
  targetCollection: string;
  targetId: string;
  targetLabel: string;
}

interface DeleteRequestModalProps {
  target: DeleteRequestTarget | null;
  actorProfile?: UserProfile | null;
  onClose: () => void;
  onSubmitted?: (message: string) => void;
}

export default function DeleteRequestModal({
  target,
  actorProfile,
  onClose,
  onSubmitted,
}: DeleteRequestModalProps) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  if (!target) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reason.trim() || submitting) return;
    setSubmitting(true);
    try {
      await submitDeletePermissionRequest({
        targetCollection: target.targetCollection,
        targetId: target.targetId,
        targetLabel: target.targetLabel,
        reason: reason.trim(),
        actorProfile,
      });
      setDone(true);
      onSubmitted?.(`Delete permission request sent to Manager for "${target.targetLabel}".`);
      setTimeout(() => {
        setDone(false);
        setReason('');
        onClose();
      }, 1200);
    } catch (err) {
      console.error('Failed to submit delete request:', err);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[260] bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-[24px] border border-[#EEF2F6] max-w-md w-full p-6 shadow-2xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-amber-50 text-amber-700 border border-amber-200 flex items-center justify-center shrink-0">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Manager Permission Required
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                All delete operations require approval from a Manager or Boss.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-full bg-[#F4F5F7] text-slate-500 hover:text-slate-900 flex items-center justify-center cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {done ? (
          <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex items-center gap-3 text-emerald-900 text-xs font-semibold">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
            <span>Delete request queued for Manager approval.</span>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl p-3.5 text-xs">
              <span className="text-[11px] font-medium text-slate-400 block">
                Item to Delete ({target.targetCollection})
              </span>
              <p className="font-bold text-slate-900 mt-0.5 truncate">
                {target.targetLabel}
              </p>
              <span className="text-[11px] font-mono text-slate-400">
                ID: {target.targetId}
              </span>
            </div>

            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1.5">
                Reason for deletion <span className="text-rose-600">*</span>
              </label>
              <textarea
                required
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Explain why this record should be removed (e.g., duplicate entry, cancelled by guest)..."
                className="w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs text-slate-900 focus:border-primary focus:ring-2 focus:ring-primary/15 outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !reason.trim()}
                className="px-4 py-2.5 rounded-xl bg-primary hover:bg-primary-hover text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{submitting ? 'Sending...' : 'Request Manager Approval'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
