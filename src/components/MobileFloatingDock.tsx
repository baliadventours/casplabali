import React from 'react';
import { cn } from '../lib/utils';

export interface MobileDockItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active?: boolean;
  badgeDot?: boolean;
  onClick: () => void;
}

export interface MobileDockFab {
  ariaLabel: string;
  title?: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
}

interface MobileFloatingDockProps {
  items: MobileDockItem[];
  fab?: MobileDockFab;
  ariaLabel?: string;
  /** Tailwind class controlling when to hide on larger screens (default 'md:hidden') */
  hideAboveClass?: string;
  className?: string;
}

/**
 * Shared warm-stone floating pill bottom navigation matching the Agent Portal mobile design.
 * Renders a white rounded-full pill dock on the left with up to 4 items and an optional
 * detached round charcoal action FAB on the right.
 */
export default function MobileFloatingDock({
  items,
  fab,
  ariaLabel = 'Mobile navigation',
  hideAboveClass = 'md:hidden',
  className,
}: MobileFloatingDockProps) {
  return (
    <nav
      aria-label={ariaLabel}
      className={cn(
        'fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom))] inset-x-3.5 z-40 flex items-center justify-center gap-2.5 pointer-events-none no-print',
        hideAboveClass,
        className
      )}
    >
      {/* Floating Pill Dock */}
      <div
        className={cn(
          'flex-1 h-[64px] bg-white/95 backdrop-blur-md border border-[#E9E7E0] rounded-full shadow-[0_8px_28px_rgba(24,24,22,0.10)] px-1.5 flex items-center justify-between gap-0.5 pointer-events-auto',
          fab ? 'max-w-[310px]' : 'max-w-[390px]'
        )}
      >
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              aria-current={item.active ? 'page' : undefined}
              className={cn(
                'relative flex-1 min-w-0 h-[52px] rounded-full flex flex-col items-center justify-center gap-0.5 cursor-pointer transition-all',
                item.active
                  ? 'bg-[#ECEAE3] text-[#181816]'
                  : 'text-[#6E6C64] hover:text-[#181816]'
              )}
            >
              <span className="relative inline-flex">
                <Icon
                  className={cn(
                    'w-[20px] h-[20px]',
                    item.active ? 'stroke-[2.4]' : 'stroke-[1.9]'
                  )}
                />
                {item.badgeDot && (
                  <span
                    aria-hidden="true"
                    className="absolute -top-0.5 -right-1.5 w-2.5 h-2.5 rounded-full bg-[#00A88F] ring-2 ring-white"
                  />
                )}
              </span>
              <span
                className={cn(
                  'text-[10.5px] leading-none truncate max-w-full px-1',
                  item.active ? 'font-extrabold text-[#181816]' : 'font-semibold text-[#6E6C64]'
                )}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </div>

      {/* Detached Round Dark Action FAB */}
      {fab && (
        <button
          type="button"
          onClick={fab.onClick}
          aria-label={fab.ariaLabel}
          title={fab.title || fab.ariaLabel}
          className="w-[62px] h-[62px] rounded-full bg-[#181816] hover:bg-[#2A2A27] text-white shadow-[0_10px_28px_rgba(24,24,22,0.24)] flex items-center justify-center shrink-0 cursor-pointer active:scale-95 transition-transform pointer-events-auto"
        >
          <fab.icon className="w-6 h-6 stroke-[2.3]" />
        </button>
      )}
    </nav>
  );
}
