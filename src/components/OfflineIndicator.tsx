import React from 'react';
import { WifiOff, RefreshCw } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

interface OfflineIndicatorProps {
  pendingQueueCount?: number;
}

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({ pendingQueueCount = 0 }) => {
  const isOnline = useOnlineStatus();

  if (isOnline && pendingQueueCount === 0) return null;

  if (!isOnline) {
    return (
      <div className="fixed bottom-4 left-4 z-[180] flex items-center gap-2 rounded-lg bg-brand-amber px-3 py-2 text-xs font-semibold text-white shadow-lg border border-amber-700/30 tabular-nums">
        <WifiOff className="h-3.5 w-3.5 shrink-0" />
        <span>
          Offline Mode · Cached data active
          {pendingQueueCount > 0 ? ` · ${pendingQueueCount} NFC ops queued` : ''}
        </span>
      </div>
    );
  }

  return (
    <div className="fixed bottom-4 left-4 z-[180] flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-white shadow-lg tabular-nums">
      <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin" />
      <span>Syncing {pendingQueueCount} queued NFC operation(s)...</span>
    </div>
  );
};
