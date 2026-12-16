import React, { useState } from 'react';
import { Download, Share, PlusSquare, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { cn } from '../lib/utils';

interface PWAInstallButtonProps {
  className?: string;
  compact?: boolean;
  showGuideFallback?: boolean;
  appName?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  className,
  compact = false,
  showGuideFallback = false,
  appName = 'Caspla Redeem & POS',
}) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  // Suppress button cleanly once running as an installed standalone PWA
  if (isInstalled) {
    return null;
  }

  // Chromium / Android / Desktop native install prompt
  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-lg bg-primary hover:bg-primary-hover text-white font-semibold transition-colors cursor-pointer shrink-0',
          compact ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-xs shadow-2xs',
          className
        )}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>Install App</span>
      </button>
    );
  }

  // iOS Safari & fallback browsers (macOS Safari, Firefox, Samsung Internet menu)
  if (isIOS || showGuideFallback) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuideModal(true)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-lg border border-brand-border bg-brand-soft hover:bg-[#CCFBF1] text-primary-hover font-semibold transition-colors cursor-pointer shrink-0',
            compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-xs',
            className
          )}
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0 text-primary" />
          <span>{isIOS ? 'Install on iOS' : 'Install App'}</span>
        </button>

        {showGuideModal && (
          <div
            className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-950/50 backdrop-blur-xs p-4"
            onClick={() => setShowGuideModal(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 p-5 shadow-xl space-y-4 text-left text-slate-900"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <img
                    src="/pwa-192x192.png"
                    alt={appName}
                    className="h-10 w-10 rounded-lg border border-slate-200 shrink-0"
                  />
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Install {appName}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {isIOS
                        ? 'Add to iPhone / iPad Home Screen'
                        : isAndroid
                        ? 'Install Android PWA'
                        : 'Install Desktop Web App'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuideModal(false)}
                  aria-label="Close install guide"
                  className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {isIOS ? (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2.5 text-xs text-slate-700">
                  <div className="flex items-start gap-2.5">
                    <span className="h-5 w-5 rounded-full bg-primary text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                      1
                    </span>
                    <p className="pt-0.5 leading-relaxed">
                      Tap the <strong className="inline-flex items-center gap-1 text-slate-900"><Share className="h-3.5 w-3.5 text-primary inline" /> Share</strong> button in Safari&apos;s toolbar.
                    </p>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <span className="h-5 w-5 rounded-full bg-primary text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                      2
                    </span>
                    <p className="pt-0.5 leading-relaxed">
                      Scroll down and tap <strong className="inline-flex items-center gap-1 text-slate-900"><PlusSquare className="h-3.5 w-3.5 text-primary inline" /> Add to Home Screen</strong>.
                    </p>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <span className="h-5 w-5 rounded-full bg-primary text-white text-[11px] font-bold flex items-center justify-center shrink-0">
                      3
                    </span>
                    <p className="pt-0.5 leading-relaxed">
                      Tap <strong className="text-slate-900">Add</strong> — launches fullscreen with offline support &amp; background NFC deep links.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2 text-xs text-slate-700 leading-relaxed">
                  <p>
                    Open your browser menu (<strong className="text-slate-900">⋮</strong> or address-bar install icon) and select{' '}
                    <strong className="text-slate-900">Install App / Add to Home Screen</strong>.
                  </p>
                  <p className="text-slate-500">
                    Tip: For native tap-to-write Web NFC on phones, open in Chrome or Edge on Android. External USB/Bluetooth NFC readers work on all OSes.
                  </p>
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="w-full rounded-lg bg-primary hover:bg-primary-hover py-2 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                Got It
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
