import React, { useEffect, useState } from 'react';
import { ArrowLeft, Coins, ShoppingCart } from 'lucide-react';
import { NormalizedRole } from '../../lib/rbac';
import { UserProfile } from '../../types';
import { StoredWristbandDoc } from './nfcHubHelpers';
import RoleScopedPOS from './RoleScopedPOS';
import CounterTopUpPage from './CounterTopUpPage';

type HubView = 'launcher' | 'pos' | 'topup';

interface PosAndTopUpHubProps {
  effectiveRole: NormalizedRole;
  wristbands?: StoredWristbandDoc[];
  currentUserProfile?: UserProfile | null;
  initialBandId?: string;
  resetToken?: number;
  onConsumeInitialBand?: () => void;
}

export default function PosAndTopUpHub({
  effectiveRole,
  wristbands = [],
  currentUserProfile,
  initialBandId = '',
  resetToken = 0,
  onConsumeInitialBand,
}: PosAndTopUpHubProps) {
  const [view, setView] = useState<HubView>(initialBandId ? 'pos' : 'launcher');
  const [activeBandId, setActiveBandId] = useState<string>(initialBandId);

  useEffect(() => {
    if (initialBandId) {
      setActiveBandId(initialBandId);
      setView('pos');
      onConsumeInitialBand?.();
    }
  }, [initialBandId, onConsumeInitialBand]);

  useEffect(() => {
    if (resetToken > 0) {
      setView('launcher');
    }
  }, [resetToken]);

  if (view === 'launcher') {
    return (
      <div className="min-h-[68vh] flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-2xl grid grid-cols-1 sm:grid-cols-2 gap-6">
          <button
            type="button"
            onClick={() => setView('pos')}
            className="group bg-white border border-[#EBE9E2] hover:border-[#0F766E] rounded-3xl p-10 flex flex-col items-center justify-center gap-5 shadow-xs hover:shadow-md transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-[#0F766E]"
          >
            <div className="w-20 h-20 rounded-2xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] group-hover:bg-[#0F766E] group-hover:text-white group-hover:border-[#0F766E] flex items-center justify-center transition-colors">
              <ShoppingCart className="w-9 h-9" />
            </div>
            <span className="text-lg font-bold text-slate-900 tracking-tight">
              Point of Sales
            </span>
          </button>

          <button
            type="button"
            onClick={() => setView('topup')}
            className="group bg-white border border-[#EBE9E2] hover:border-[#0F766E] rounded-3xl p-10 flex flex-col items-center justify-center gap-5 shadow-xs hover:shadow-md transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-[#0F766E]"
          >
            <div className="w-20 h-20 rounded-2xl bg-[#F0FDFA] border border-[#99F6E4] text-[#0F766E] group-hover:bg-[#0F766E] group-hover:text-white group-hover:border-[#0F766E] flex items-center justify-center transition-colors">
              <Coins className="w-9 h-9" />
            </div>
            <span className="text-lg font-bold text-slate-900 tracking-tight">
              Top Up Point
            </span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => setView('launcher')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back</span>
        </button>

        <button
          type="button"
          onClick={() => setView(view === 'pos' ? 'topup' : 'pos')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#99F6E4] bg-[#F0FDFA] hover:bg-[#CCFBF1] text-xs font-semibold text-[#0F766E] transition-colors cursor-pointer"
        >
          {view === 'pos' ? (
            <>
              <Coins className="w-3.5 h-3.5" />
              <span>Top Up Point</span>
            </>
          ) : (
            <>
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>Point of Sales</span>
            </>
          )}
        </button>
      </div>

      {view === 'pos' ? (
        <RoleScopedPOS
          effectiveRole={effectiveRole}
          wristbands={wristbands}
          currentUserProfile={currentUserProfile}
          initialBandId={activeBandId}
        />
      ) : (
        <CounterTopUpPage
          wristbands={wristbands}
          currentUserProfile={currentUserProfile}
          initialBandId={activeBandId}
          onGoToPosWithBand={(bandId) => {
            setActiveBandId(bandId);
            setView('pos');
          }}
        />
      )}
    </div>
  );
}
