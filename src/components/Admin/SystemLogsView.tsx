import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import { DeletePermissionRequest, SystemLogEntry, UserProfile } from '../../types';
import { cn } from '../../lib/utils';
import { escapeCsvCell } from '../../lib/security';
import { isManagerOrBoss, ALL_ROLE_BADGE_MAP } from '../../lib/rbac';
import {
  approveDeleteRequest,
  rejectDeleteRequest,
  toDateKey,
  toMonthKey,
} from '../../lib/systemLogger';

interface SystemLogsViewProps {
  currentUserProfile?: UserProfile | null;
}

const LOG_PAGE_SIZE = 50;

export default function SystemLogsView({ currentUserProfile }: SystemLogsViewProps) {
  const authorized = isManagerOrBoss(currentUserProfile?.role, currentUserProfile?.email);

  const [activeTab, setActiveTab] = useState<'logs' | 'approvals'>('logs');
  const [logs, setLogs] = useState<SystemLogEntry[]>([]);
  const [deleteRequests, setDeleteRequests] = useState<DeletePermissionRequest[]>([]);
  const [processingReqId, setProcessingReqId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [dateFilterMode, setDateFilterMode] = useState<'all' | 'date' | 'month'>('all');
  const [selectedDate, setSelectedDate] = useState<string>(() => toDateKey());
  const [selectedMonth, setSelectedMonth] = useState<string>(() => toMonthKey());
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (!authorized) return;

    let unsubLogsFallback: (() => void) | null = null;
    const unsubLogs = onSnapshot(
      query(collection(db, 'system_logs'), orderBy('timestamp', 'desc'), limit(1500)),
      (snap) => {
        setLogs(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SystemLogEntry, 'id'>),
          }))
        );
      },
      () => {
        unsubLogsFallback = onSnapshot(
          query(collection(db, 'system_logs'), limit(1000)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<SystemLogEntry, 'id'>) }))
              .sort(
                (a, b) =>
                  new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime()
              );
            setLogs(list);
          },
          () => {}
        );
      }
    );

    const unsubReqs = onSnapshot(
      query(collection(db, 'delete_requests'), limit(400)),
      (snap) => {
        const list = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<DeletePermissionRequest, 'id'>),
          }))
          .sort((a, b) => {
            if (a.status === 'pending' && b.status !== 'pending') return -1;
            if (a.status !== 'pending' && b.status === 'pending') return 1;
            return new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime();
          });
        setDeleteRequests(list);
      },
      () => {}
    );

    return () => {
      unsubLogs();
      unsubReqs();
      unsubLogsFallback?.();
    };
  }, [authorized]);

  const pendingReqs = useMemo(
    () => deleteRequests.filter((r) => r.status === 'pending'),
    [deleteRequests]
  );

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (categoryFilter !== 'ALL' && entry.category !== categoryFilter) return false;
      if (dateFilterMode === 'date' && entry.dateKey !== selectedDate) return false;
      if (dateFilterMode === 'month' && entry.monthKey !== selectedMonth) return false;
      if (!q) return true;
      return (
        (entry.action || '').toLowerCase().includes(q) ||
        (entry.actorName || '').toLowerCase().includes(q) ||
        (entry.actorEmail || '').toLowerCase().includes(q) ||
        (entry.actorRole || '').toLowerCase().includes(q) ||
        (entry.targetLabel || '').toLowerCase().includes(q) ||
        (entry.details || '').toLowerCase().includes(q)
      );
    });
  }, [logs, categoryFilter, dateFilterMode, selectedDate, selectedMonth, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredLogs.length / LOG_PAGE_SIZE));
  const pagedLogs = useMemo(() => {
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * LOG_PAGE_SIZE;
    return filteredLogs.slice(start, start + LOG_PAGE_SIZE);
  }, [filteredLogs, page, totalPages]);

  if (!authorized) {
    return (
      <div className="bg-white rounded-2xl border border-[#EEF2F6] p-10 text-center space-y-2">
        <ShieldAlert className="h-8 w-8 text-rose-600 mx-auto" />
        <h3 className="text-base font-bold text-slate-900">Restricted Access</h3>
        <p className="text-xs text-slate-500">
          System &amp; User Audit Logs are readable only by Manager and Superadmin accounts.
        </p>
      </div>
    );
  }

  const handleApprove = async (req: DeletePermissionRequest) => {
    setProcessingReqId(req.id);
    setFeedback(null);
    try {
      await approveDeleteRequest(req, currentUserProfile);
      setFeedback({
        type: 'ok',
        text: `Approved and deleted "${req.targetLabel}" (${req.targetCollection}).`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: err?.message || 'Failed to approve & delete record.',
      });
    } finally {
      setProcessingReqId(null);
    }
  };

  const handleReject = async (req: DeletePermissionRequest) => {
    setProcessingReqId(req.id);
    setFeedback(null);
    try {
      await rejectDeleteRequest(req, currentUserProfile);
      setFeedback({
        type: 'ok',
        text: `Rejected delete request for "${req.targetLabel}". Record kept intact.`,
      });
    } catch (err: any) {
      setFeedback({
        type: 'err',
        text: err?.message || 'Failed to reject request.',
      });
    } finally {
      setProcessingReqId(null);
    }
  };

  const exportCsv = () => {
    const rows = [
      ['Timestamp', 'Category', 'Action', 'Actor Name', 'Actor Email', 'Actor Role', 'Target', 'Details'],
      ...filteredLogs.map((l) => [
        l.timestamp,
        l.category,
        l.action,
        l.actorName,
        l.actorEmail,
        l.actorRole,
        l.targetLabel || l.targetId || '',
        l.details || '',
      ]),
    ];
    const csv = rows
      .map((r) => r.map(escapeCsvCell).join(','))
      .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `caspla-system-logs-${toDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5 tabular-nums text-left">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-[#EEF2F6] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#F0FDFA] text-primary flex items-center justify-center shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base sm:text-lg font-bold text-slate-900">
              System &amp; User Audit Logs
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Readable strictly by Manager &amp; Superadmin. Tracks system actions and delete approvals.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-[#F4F6F8] p-1 border border-[#EEF2F6]">
            <button
              type="button"
              onClick={() => setActiveTab('logs')}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors flex items-center gap-1.5',
                activeTab === 'logs' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
              )}
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Activity Log ({logs.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('approvals')}
              className={cn(
                'px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors flex items-center gap-1.5',
                activeTab === 'approvals' ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-500'
              )}
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete Approvals</span>
              {pendingReqs.length > 0 && (
                <span className="px-1.5 py-0.2 rounded bg-primary text-white text-[10px] font-bold">
                  {pendingReqs.length}
                </span>
              )}
            </button>
          </div>

          {activeTab === 'logs' && (
            <button
              type="button"
              onClick={exportCsv}
              disabled={filteredLogs.length === 0}
              className="h-9 px-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export</span>
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={cn(
            'rounded-xl border px-4 py-3 text-xs font-semibold flex items-center justify-between gap-2',
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          )}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="cursor-pointer opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {activeTab === 'approvals' ? (
        <div className="bg-white rounded-2xl border border-[#EEF2F6] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#EEF2F6] flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">
              Manager Delete Permission Queue
            </h3>
            <span className="text-xs text-slate-400">
              {pendingReqs.length} pending · {deleteRequests.length} total
            </span>
          </div>

          <div className="divide-y divide-[#EEF2F6]">
            {deleteRequests.map((req) => {
              const isPending = req.status === 'pending';
              const roleBadge = ALL_ROLE_BADGE_MAP[req.requestedByRole] || {
                label: req.requestedByRole,
                badgeClass: 'bg-slate-100 text-slate-700',
              };
              return (
                <div
                  key={req.id}
                  className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#FAFBFD]"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'text-[11px] font-semibold px-2 py-0.5 rounded-md',
                          req.status === 'pending'
                            ? 'bg-red-50 text-red-700 border border-red-200'
                            : req.status === 'approved'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-rose-50 text-rose-700'
                        )}
                      >
                        {req.status === 'pending'
                          ? 'Pending Approval'
                          : req.status === 'approved'
                          ? 'Approved & Deleted'
                          : 'Rejected'}
                      </span>
                      <span className="text-xs font-bold text-slate-900 truncate">
                        {req.targetLabel}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        ({req.targetCollection})
                      </span>
                    </div>

                    <p className="text-xs text-slate-600">
                      <span className="font-semibold">Reason:</span> {req.reason}
                    </p>

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span>Requested by {req.requestedByName}</span>
                      <span className={cn('px-1.5 py-0.5 rounded text-[10px] font-semibold', roleBadge.badgeClass)}>
                        {roleBadge.label}
                      </span>
                      <span>· {new Date(req.timestamp).toLocaleString()}</span>
                      {req.reviewedByName && (
                        <span>· Reviewed by {req.reviewedByName}</span>
                      )}
                    </div>
                  </div>

                  {isPending && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={processingReqId === req.id}
                        onClick={() => handleReject(req)}
                        className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={processingReqId === req.id}
                        onClick={() => handleApprove(req)}
                        className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>{processingReqId === req.id ? 'Deleting...' : 'Approve & Delete'}</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}

            {deleteRequests.length === 0 && (
              <div className="p-12 text-center space-y-1.5">
                <CheckCircle2 className="h-7 w-7 text-emerald-500 mx-auto" />
                <p className="text-xs font-semibold text-slate-700">
                  No delete permission requests yet
                </p>
                <p className="text-[11px] text-slate-400">
                  Requests from Accounting, Tour Ops, Reservation, or Field staff appear here.
                </p>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-[#EEF2F6] overflow-hidden">
          {/* Filters */}
          <div className="p-4 sm:p-5 border-b border-[#EEF2F6] flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search user, action, target..."
                  className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl pl-8 pr-3 py-1.5 text-xs outline-none focus:border-primary w-52 sm:w-64"
                />
              </div>

              <select
                value={categoryFilter}
                onChange={(e) => {
                  setCategoryFilter(e.target.value);
                  setPage(1);
                }}
                className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl px-3 py-1.5 text-xs font-medium text-slate-700 outline-none"
              >
                <option value="ALL">All Modules</option>
                <option value="booking">Booking</option>
                <option value="nfc">NFC Hub</option>
                <option value="tour">Tours</option>
                <option value="product">Products</option>
                <option value="accounting">Accounting</option>
                <option value="user">Users &amp; Roles</option>
                <option value="delete_governance">Delete Approvals</option>
                <option value="auth">Authentication</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={dateFilterMode}
                onChange={(e) => {
                  setDateFilterMode(e.target.value as any);
                  setPage(1);
                }}
                className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl px-3 py-1.5 text-xs font-medium text-slate-700 outline-none"
              >
                <option value="all">All Dates</option>
                <option value="date">By Date</option>
                <option value="month">By Month</option>
              </select>

              {dateFilterMode === 'date' && (
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => {
                    if (e.target.value) {
                      setSelectedDate(e.target.value);
                      setPage(1);
                    }
                  }}
                  className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-800 outline-none"
                />
              )}
              {dateFilterMode === 'month' && (
                <input
                  type="month"
                  value={selectedMonth}
                  onChange={(e) => {
                    if (e.target.value) {
                      setSelectedMonth(e.target.value);
                      setPage(1);
                    }
                  }}
                  className="bg-[#FAFBFD] border border-[#EEF2F6] rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-800 outline-none"
                />
              )}
            </div>
          </div>

          {/* Log Stream */}
          <div className="divide-y divide-[#EEF2F6]">
            {pagedLogs.map((entry) => {
              const roleMeta = ALL_ROLE_BADGE_MAP[entry.actorRole] || {
                label: entry.actorRole,
                badgeClass: 'bg-slate-100 text-slate-700',
              };
              return (
                <div
                  key={entry.id}
                  className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-[#FAFBFD]"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.severity === 'critical' ? (
                        <ShieldAlert className="h-3.5 w-3.5 text-rose-600 shrink-0" />
                      ) : entry.severity === 'warning' ? (
                        <AlertTriangle className="h-3.5 w-3.5 text-red-600 shrink-0" />
                      ) : (
                        <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      )}
                      <span className="text-xs font-bold text-slate-900">
                        {entry.action}
                      </span>
                      {entry.targetLabel && (
                        <span className="text-xs text-slate-700 truncate">
                          · {entry.targetLabel}
                        </span>
                      )}
                      <span className="text-[11px] font-medium text-slate-400 capitalize">
                        [{entry.category.replace('_', ' ')}]
                      </span>
                    </div>

                    {entry.details && (
                      <p className="text-xs text-slate-500 pl-5 truncate">{entry.details}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pl-5 text-[11px] text-slate-500">
                      <span className="font-medium text-slate-700">{entry.actorName}</span>
                      <span className="text-slate-400">({entry.actorEmail})</span>
                      <span className={cn('px-1.5 py-0.2 rounded text-[10px] font-semibold', roleMeta.badgeClass)}>
                        {roleMeta.label}
                      </span>
                    </div>
                  </div>

                  <div className="text-[11px] text-slate-400 shrink-0 sm:text-right pl-5 sm:pl-0">
                    <div>{entry.dateKey}</div>
                    <div>
                      {new Date(entry.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </div>
                  </div>
                </div>
              );
            })}

            {pagedLogs.length === 0 && (
              <div className="p-12 text-center text-xs text-slate-400">
                No system log entries match the current filter.
              </div>
            )}
          </div>

          {totalPages > 1 && (
            <div className="px-5 py-3 border-t border-[#EEF2F6] bg-[#FAFBFD] flex items-center justify-between text-xs">
              <span className="text-slate-500">
                Page {page} of {totalPages} ({filteredLogs.length.toLocaleString()} entries)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded-lg bg-white border border-[#EEF2F6] text-slate-700 font-semibold disabled:opacity-40 cursor-pointer flex items-center gap-1"
                >
                  <ArrowLeft className="h-3 w-3" /> Prev
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1 rounded-lg bg-white border border-[#EEF2F6] text-slate-700 font-semibold disabled:opacity-40 cursor-pointer flex items-center gap-1"
                >
                  Next <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
