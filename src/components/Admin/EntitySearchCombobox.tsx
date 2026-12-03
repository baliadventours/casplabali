import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface EntitySearchOption {
  id: string;
  label: string;
  sublabel?: string;
  category?: string;
  meta?: string;
  keywords?: string;
  disabled?: boolean;
  data?: any;
}

interface EntitySearchComboboxProps {
  options: EntitySearchOption[];
  value?: string;
  /** Optional text value when allowCustomValue is true */
  textValue?: string;
  onSelect: (option: EntitySearchOption | null) => void;
  onTextChange?: (text: string) => void;
  placeholder?: string;
  emptyLabel?: string;
  clearable?: boolean;
  disabled?: boolean;
  allowCustomValue?: boolean;
  size?: 'xs' | 'sm' | 'md';
  className?: string;
  inputClassName?: string;
  maxResults?: number;
  required?: boolean;
  ariaLabel?: string;
}

export default function EntitySearchCombobox({
  options,
  value = '',
  textValue,
  onSelect,
  onTextChange,
  placeholder = 'Search existing records...',
  emptyLabel = 'No matching records found',
  clearable = true,
  disabled = false,
  allowCustomValue = false,
  size = 'sm',
  className,
  inputClassName,
  maxResults = 60,
  required = false,
  ariaLabel,
}: EntitySearchComboboxProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selectedOption = useMemo(
    () => (value ? options.find((o) => o.id === value) || null : null),
    [options, value]
  );

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState<string>(
    allowCustomValue ? textValue ?? selectedOption?.label ?? '' : ''
  );
  const [highlightIndex, setHighlightIndex] = useState(0);

  // Sync external textValue when allowCustomValue is enabled
  useEffect(() => {
    if (allowCustomValue && textValue !== undefined) {
      setQuery(textValue);
    }
  }, [allowCustomValue, textValue]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        if (!allowCustomValue) {
          setQuery('');
        }
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [allowCustomValue]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options.slice(0, maxResults);
    const tokens = q.split(/\s+/).filter(Boolean);
    return options
      .filter((opt) => {
        const haystack = [
          opt.label,
          opt.sublabel,
          opt.category,
          opt.meta,
          opt.keywords,
          opt.id,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return tokens.every((tk) => haystack.includes(tk));
      })
      .slice(0, maxResults);
  }, [options, query, maxResults]);

  useEffect(() => {
    setHighlightIndex(0);
  }, [query, isOpen]);

  const handleChoose = (opt: EntitySearchOption) => {
    if (opt.disabled) return;
    onSelect(opt);
    if (allowCustomValue) {
      setQuery(opt.label);
      onTextChange?.(opt.label);
    } else {
      setQuery('');
    }
    setIsOpen(false);
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    setQuery('');
    onTextChange?.('');
    onSelect(null);
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
      } else if (filteredOptions.length > 0) {
        setHighlightIndex((prev) => (prev + 1) % filteredOptions.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (isOpen && filteredOptions.length > 0) {
        setHighlightIndex((prev) => (prev - 1 + filteredOptions.length) % filteredOptions.length);
      }
    } else if (e.key === 'Enter' && isOpen) {
      if (filteredOptions[highlightIndex] && !filteredOptions[highlightIndex].disabled) {
        e.preventDefault();
        handleChoose(filteredOptions[highlightIndex]);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
      if (!allowCustomValue) {
        setQuery('');
      }
    }
  };

  const displayInputValue = isOpen
    ? query
    : allowCustomValue
    ? textValue ?? query
    : selectedOption?.label ?? '';

  const showClear =
    clearable &&
    !disabled &&
    Boolean(allowCustomValue ? displayInputValue : selectedOption || query);

  const sizeStyles =
    size === 'xs'
      ? 'pl-7 pr-7 py-1.5 text-[11px] rounded-lg'
      : size === 'md'
      ? 'pl-9 pr-9 py-2.5 text-sm rounded-xl'
      : 'pl-8 pr-8 py-2 text-xs rounded-lg';

  const iconLeftPos = size === 'xs' ? 'left-2 h-3 w-3' : size === 'md' ? 'left-3 h-4 w-4' : 'left-2.5 h-3.5 w-3.5';

  return (
    <div ref={containerRef} className={cn('relative w-full', className)}>
      <div className="relative flex items-center">
        <Search
          className={cn(
            'pointer-events-none absolute top-1/2 -translate-y-1/2 text-slate-400',
            iconLeftPos
          )}
        />
        <input
          ref={inputRef}
          type="text"
          disabled={disabled}
          required={required}
          aria-label={ariaLabel || placeholder}
          role="combobox"
          aria-expanded={isOpen}
          autoComplete="off"
          value={displayInputValue}
          placeholder={placeholder}
          onFocus={() => {
            if (disabled) return;
            setIsOpen(true);
            if (!allowCustomValue) {
              setQuery('');
            }
          }}
          onChange={(e) => {
            if (disabled) return;
            const next = e.target.value;
            setQuery(next);
            setIsOpen(true);
            if (allowCustomValue) {
              onTextChange?.(next);
            }
          }}
          onKeyDown={handleKeyDown}
          className={cn(
            'w-full border border-slate-200 bg-white text-slate-900 font-medium placeholder:text-slate-400 outline-none transition-colors focus:border-primary',
            disabled && 'bg-slate-100 text-slate-600 cursor-not-allowed',
            sizeStyles,
            inputClassName
          )}
        />
        <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {showClear && (
            <button
              type="button"
              onClick={handleClear}
              title="Clear selection"
              className="p-0.5 text-slate-400 hover:text-slate-700 rounded cursor-pointer transition-colors"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          {!disabled && (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => {
                setIsOpen((prev) => !prev);
                if (!isOpen) inputRef.current?.focus();
              }}
              className="p-0.5 text-slate-400 hover:text-slate-700 rounded cursor-pointer transition-colors"
            >
              <ChevronDown
                className={cn('h-3.5 w-3.5 transition-transform duration-150', isOpen && 'rotate-180')}
              />
            </button>
          )}
        </div>
      </div>

      {isOpen && !disabled && (
        <div className="absolute left-0 right-0 mt-1 z-[140] bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
          <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-[10px] font-medium text-slate-500 tabular-nums">
            <span>
              {query.trim()
                ? `${filteredOptions.length} match${filteredOptions.length === 1 ? '' : 'es'}`
                : `${options.length} available`}
            </span>
            {allowCustomValue && query.trim() && (
              <span className="text-slate-400 truncate ml-2">Or keep typing custom name</span>
            )}
          </div>
          <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
            {filteredOptions.length === 0 ? (
              <div className="px-3.5 py-4 text-center text-xs text-slate-400">
                {allowCustomValue && query.trim()
                  ? `No existing match — "${query.trim()}" will be used as a new entry.`
                  : emptyLabel}
              </div>
            ) : (
              filteredOptions.map((opt, idx) => {
                const isSelected = Boolean(value && opt.id === value);
                const isHighlighted = idx === highlightIndex;
                return (
                  <button
                    key={opt.id + '-' + idx}
                    type="button"
                    disabled={opt.disabled}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleChoose(opt);
                    }}
                    className={cn(
                      'w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors text-xs',
                      opt.disabled
                        ? 'opacity-50 cursor-not-allowed bg-slate-50'
                        : isHighlighted
                        ? 'bg-brand-soft/60 text-slate-900 cursor-pointer'
                        : 'bg-white text-slate-800 hover:bg-slate-50 cursor-pointer'
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-semibold text-slate-900 truncate">{opt.label}</span>
                        {opt.category && (
                          <span className="text-[10px] font-medium text-slate-500 shrink-0">
                            · {opt.category}
                          </span>
                        )}
                      </div>
                      {(opt.sublabel || opt.meta) && (
                        <div className="text-[11px] text-slate-500 truncate mt-0.5 tabular-nums">
                          {opt.sublabel}
                          {opt.sublabel && opt.meta ? ' · ' : ''}
                          {opt.meta}
                        </div>
                      )}
                    </div>
                    {isSelected && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
