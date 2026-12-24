import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { ArrowLeft, Lock } from 'lucide-react';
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

  const isStaff = Boolean(user && isStaffDashboardRole(profile?.role, user.email));
  const effectiveRole = normalizeRole(profile?.role, user?.email);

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
    <div className="min-h-screen bg-[#F7F6F2] text-[#0F172A]">
      <header className="bg-white border-b border-[#EBE9E2] px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
        <span className="text-sm font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0">
          Caspla Bali Station
        </span>
        <Link
          to="/admin?menu=plugin-pos"
          className="text-xs font-semibold text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Admin</span>
        </Link>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-6">
        {loading ? (
          <div className="max-w-md mx-auto bg-white rounded-2xl border border-[#EBE9E2] p-8 text-center text-xs text-[#64748B]">
            Loading station...
          </div>
        ) : !isStaff ? (
          <div className="max-w-md mx-auto bg-white rounded-2xl border border-[#EBE9E2] p-8 text-center space-y-4">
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
        ) : (
          <UnifiedCounterStation
            bookings={bookings}
            wristbands={wristbands}
            effectiveRole={effectiveRole}
            currentUserProfile={profile}
            initialView="launcher"
          />
        )}
      </main>
    </div>
  );
}
