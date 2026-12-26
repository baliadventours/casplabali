import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';

interface ModernDatePickerProps {
  value: string; // YYYY-MM-DD
  onChange: (value: string) => void;
  minDate?: string; // YYYY-MM-DD
  placeholder?: string;
  id?: string;
  ariaLabel?: string;
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function toYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseYmd(ymd: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function formatDisplayDate(ymd: string): string {
  const dt = parseYmd(ymd);
  if (!dt) return '';
  return `${dt.getDate()} ${MONTHS[dt.getMonth()].slice(0, 3)} ${dt.getFullYear()}`;
}

export default function ModernDatePicker({
  value,
  onChange,
  minDate,
  placeholder = 'Select date',
  id,
  ariaLabel = 'Select travel date',
}: ModernDatePickerProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const todayStr = useMemo(() => toYmd(new Date()), []);
  const tomorrowStr = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return toYmd(d);
  }, []);

  const initialView = useMemo(() => {
    const parsed = parseYmd(value) || parseYmd(minDate || '') || new Date();
    return { year: parsed.getFullYear(), month: parsed.getMonth() };
  }, [value, minDate]);

  const [viewYear, setViewYear] = useState(initialView.year);
  const [viewMonth, setViewMonth] = useState(initialView.month);

  useEffect(() => {
    if (open) {
      const parsed = parseYmd(value) || parseYmd(minDate || '') || new Date();
      setViewYear(parsed.getFullYear());
      setViewMonth(parsed.getMonth());
    }
  }, [open, value, minDate]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const handleClickOutside = (e: MouseEvent) => {
      if (
        window.innerWidth >= 640 &&
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', handleKey);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKey);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [open]);

  const calendarCells = useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    // Monday-first offset: JS Sunday=0 -> 6, Monday=1 -> 0
    const startOffset = (firstOfMonth.getDay() + 6) % 7;
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{ ymd: string; day: number; disabled: boolean } | null> = [];

    for (let i = 0; i < startOffset; i += 1) {
      cells.push(null);
    }
    for (let day = 1; day <= daysInMonth; day += 1) {
      const ymd = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(
        2,
        '0'
      )}`;
      const disabled = Boolean(minDate && ymd < minDate);
      cells.push({ ymd, day, disabled });
    }
    return cells;
  }, [viewYear, viewMonth, minDate]);

  const prevMonthDisabled = useMemo(() => {
    if (!minDate) return false;
    const min = parseYmd(minDate);
    if (!min) return false;
    return viewYear < min.getFullYear() || (viewYear === min.getFullYear() && viewMonth <= min.getMonth());
  }, [viewYear, viewMonth, minDate]);

  const goPrevMonth = () => {
    if (prevMonthDisabled) return;
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const handleSelect = (ymd: string) => {
    if (minDate && ymd < minDate) return;
    onChange(ymd);
    setOpen(false);
  };

  const displayText = formatDisplayDate(value);

  const calendarPanel = (
    <div className="space-y-3.5">
      {/* Quick Pill Shortcuts */}
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 p-1 bg-[#F1F5F9] rounded-full">
          <button
            type="button"
            disabled={Boolean(minDate && todayStr < minDate)}
            onClick={() => handleSelect(todayStr)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 ${
              value === todayStr
                ? 'bg-[#181816] text-white'
                : 'text-[#6E6C64] hover:text-[#181816]'
            }`}
          >
            Today
          </button>
          <button
            type="button"
            disabled={Boolean(minDate && tomorrowStr < minDate)}
            onClick={() => handleSelect(tomorrowStr)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer disabled:opacity-40 ${
              value === tomorrowStr
                ? 'bg-[#181816] text-white'
                : 'text-[#6E6C64] hover:text-[#181816]'
            }`}
          >
            Tomorrow
          </button>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close calendar"
          className="sm:hidden min-w-[36px] min-h-[36px] rounded-full text-[#6E6C64] hover:bg-[#EFECE6] flex items-center justify-center cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Month Navigation */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={goPrevMonth}
          disabled={prevMonthDisabled}
          aria-label="Previous month"
          className="min-w-[36px] min-h-[36px] rounded-full border border-[#E9E7E0] hover:bg-[#EFECE6] text-[#181816] flex items-center justify-center cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <div className="text-[15px] font-bold text-[#181816] tabular-nums">
          {MONTHS[viewMonth]} {viewYear}
        </div>
        <button
          type="button"
          onClick={goNextMonth}
          aria-label="Next month"
          className="min-w-[36px] min-h-[36px] rounded-full border border-[#E9E7E0] hover:bg-[#EFECE6] text-[#181816] flex items-center justify-center cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Weekday Labels */}
      <div className="grid grid-cols-7 gap-1 text-center">
        {WEEKDAYS.map((day) => (
          <div
            key={day}
            className="text-[11px] font-semibold uppercase tracking-wider text-[#6E6C64] py-1"
          >
            {day}
          </div>
        ))}
      </div>

      {/* Day Grid */}
      <div className="grid grid-cols-7 gap-1 tabular-nums">
        {calendarCells.map((cell, idx) => {
          if (!cell) {
            return <div key={`empty-${idx}`} className="h-10 sm:h-9" />;
          }
          const isSelected = cell.ymd === value;
          const isToday = cell.ymd === todayStr;
          return (
            <button
              key={cell.ymd}
              type="button"
              disabled={cell.disabled}
              onClick={() => handleSelect(cell.ymd)}
              aria-label={formatDisplayDate(cell.ymd)}
              aria-pressed={isSelected}
              className={`h-10 sm:h-9 rounded-full text-[13px] font-semibold flex items-center justify-center transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                isSelected
                  ? 'bg-[#181816] text-white font-bold shadow-xs'
                  : isToday
                  ? 'ring-1 ring-[#00A88F] text-[#00A88F] bg-[#00A88F]/8 hover:bg-[#00A88F]/15'
                  : 'text-[#181816] hover:bg-[#EFECE6]'
              }`}
            >
              {cell.day}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div ref={containerRef} className="relative w-full min-w-0">
      <button
        id={id}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`w-full min-w-0 min-h-[48px] px-4 rounded-2xl border flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
          open
            ? 'bg-white border-[#181816] ring-2 ring-[#181816]/8'
            : 'bg-[#F4F3EE] hover:bg-[#EFECE6] border-[#E9E7E0]'
        }`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Calendar className="w-4 h-4 text-[#00A88F] shrink-0 stroke-[2.2]" />
          <span
            className={`text-[15px] tabular-nums truncate ${
              displayText ? 'text-[#181816] font-bold' : 'text-[#929086] font-medium'
            }`}
          >
            {displayText || placeholder}
          </span>
        </span>
        <ChevronDown
          className={`w-4 h-4 text-[#6E6C64] shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {/* Desktop Dropdown Popover */}
      {open && (
        <>
          <div
            role="dialog"
            aria-label="Choose travel date"
            className="hidden sm:block absolute right-0 top-[calc(100%+0.5rem)] z-50 w-[316px] rounded-[24px] bg-white border border-[#E9E7E0] shadow-[0_14px_38px_rgba(24,24,22,0.12)] p-4"
          >
            {calendarPanel}
          </div>

          {/* Mobile Centered Sheet Modal */}
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Choose travel date"
            onClick={() => setOpen(false)}
            className="sm:hidden fixed inset-0 z-50 bg-[#181816]/40 backdrop-blur-[2px] flex items-end justify-center p-3 pb-[calc(1rem+env(safe-area-inset-bottom))]"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-[380px] rounded-[28px] bg-white border border-[#E9E7E0] shadow-2xl p-5"
            >
              {calendarPanel}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
