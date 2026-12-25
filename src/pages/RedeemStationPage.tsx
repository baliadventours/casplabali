import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { ArrowLeft, Lock, Maximize2, Minimize2 } from 'lucide-react';
import { db } from '../lib/firebase';
import { useAuth } from '../lib/AuthContext';
import { isStaffDashboardRole, normalizeRole } from '../lib/rbac';
import { Booking } from '../types';
import { StoredWristbandDoc } from '../components/Admin/nfcHubHelpers';
import UnifiedCounterStation from '../components/Admin/UnifiedCounterStation';

export default function RedeemStationPage() {
  const { user, profile, loading } = useAuth();
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [wristbands, setWristbands] = useState<StoredWristbandDoc[]>([]);
  const [isFullScreen, setIsFullScreen] = useState(false);

  const isStaff = Boolean(user && isStaffDashboardRole(profile?.role, user.email));
  const effectiveRole = normalizeRole(profile?.role, user?.email);

  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) {
        setIsFullScreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const handleToggleFullScreen = useCallback(async () => {
    const next = !isFullScreen;
    setIsFullScreen(next);
    try {
      if (next && !document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      } else if (!next && document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Graceful CSS fixed inset-0 fallback
    }
  }, [isFullScreen]);

  useEffect(() => {
    if (!isStaff) return;

    const unsubBands = onSnapshot(
      query(collection(db, 'rfid_wristbands'), orderBy('updatedAt', 'desc'), limit(1200)),
      (snap) => {
        setWristbands(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
        );
      },
      () => {
        onSnapshot(
          query(collection(db, 'rfid_wristbands'), limit(1200)),
          (snap) => {
            setWristbands(
              snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as StoredWristbandDoc))
            );
          },
          () => {}
        );
      }
    );

    const unsubBookings = onSnapshot(
      query(collection(db, 'bookings'), orderBy('createdAt', 'desc'), limit(600)),
      (snap) => {
        setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
      },
      () => {
        onSnapshot(
          query(collection(db, 'bookings'), limit(600)),
          (snap) => {
            setBookings(snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as Booking)));
          },
          () => {}
        );
      }
    );

    return () => {
      unsubBands();
      unsubBookings();
    };
  }, [isStaff]);

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#F8FAFC] text-[#0F172A]">
      <header className="shrink-0 bg-white border-b border-[#E2E8F0] px-4 h-12 flex items-center justify-between gap-4">
        <span className="text-sm font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
          Caspla Bali Station
        </span>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleToggleFullScreen}
            title={isFullScreen ? 'Exit Full Screen' : 'Full Screen'}
            aria-label={isFullScreen ? 'Exit Full Screen' : 'Enter Full Screen'}
            className="p-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-slate-100 text-[#475569] hover:text-[#0F172A] transition-colors cursor-pointer"
          >
            {isFullScreen ? (
              <Minimize2 className="h-4 w-4" />
            ) : (
              <Maximize2 className="h-4 w-4" />
            )}
          </button>
          <Link
            to="/admin?menu=plugin-pos"
            className="text-xs font-semibold text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors px-2.5 py-1.5 rounded-lg hover:bg-slate-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Admin</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 min-h-0 w-full flex flex-col overflow-hidden">
        {loading ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-white rounded-2xl border border-[#E2E8F0] p-8 text-center text-xs text-[#64748B]">
              Loading station...
            </div>
          </div>
        ) : !isStaff ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-white rounded-2xl border border-[#E2E8F0] p-8 text-center space-y-4">
              <div className="h-12 w-12 rounded-2xl bg-[#F0FDFA] text-[#0F766E] flex items-center justify-center mx-auto">
                <Lock className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h1 className="text-base font-bold text-[#0F172A]">Staff Sign-In Required</h1>
                <p className="text-xs text-[#64748B]">
                  Sign in with an authorized Caspla Bali staff account to operate POS, Top Up, and Redeem.
                </p>
              </div>
              <Link
                to="/login"
                className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-[#0F766E] hover:bg-[#115E59] text-white text-xs font-semibold transition-colors"
              >
                Sign In
              </Link>
            </div>
          </div>
        ) : (
          <UnifiedCounterStation
            bookings={bookings}
            wristbands={wristbands}
            effectiveRole={effectiveRole}
            currentUserProfile={profile}
            initialView="pos"
            mobileBottomDock
            fullScreenShell
            isFullScreen={isFullScreen}
            onToggleFullScreen={handleToggleFullScreen}
          />
        )}
      </main>
    </div>
  );
}
