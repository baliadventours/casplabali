import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search, Upload, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  BUILTIN_REICON_PRESETS,
  convertPngFileToIconDataUrl,
  isSafePngDataUrl,
  parseReiconImportInput,
  parseSvgToSafeNodes,
  readAndSanitizeSvgFile,
  SafeSvgNode,
  sanitizeSvgString,
} from '../../lib/reiconUtils';
import { CategoryModuleKey, ItemIconKey } from '../../lib/categoryModules';

interface ReiconSearchItem {
  name: string;
  slug: string;
  outlineSvg: string | null;
  filledSvg: string | null;
}

function renderSafeSvgNode(node: SafeSvgNode, idx: number): React.ReactElement {
  const Tag = node.tag;
  return (
    <Tag key={idx} {...node.attrs}>
      {node.children.map((child, childIdx) => renderSafeSvgNode(child, childIdx))}
    </Tag>
  );
}

/**
 * Renders any sanitized Reicon SVG markup (via React SVG primitives) or validated uploaded PNG icon.
 */
export function SafeSvgIcon({
  svgMarkup,
  className = 'h-4 w-4',
}: {
  svgMarkup?: string | null;
  className?: string;
}) {
  const isPng = useMemo(() => isSafePngDataUrl(svgMarkup), [svgMarkup]);
  const parsed = useMemo(() => (isPng ? null : parseSvgToSafeNodes(svgMarkup)), [isPng, svgMarkup]);

  if (isPng && svgMarkup) {
    return (
      <img
        src={svgMarkup}
        alt=""
        className={cn('object-contain shrink-0', className)}
      />
    );
  }
  if (!parsed) return null;

  return (
    <svg
      viewBox={parsed.viewBox}
      fill={parsed.rootFill || 'none'}
      stroke={parsed.rootStroke}
      strokeWidth={parsed.rootStrokeWidth}
      className={className}
      aria-hidden="true"
    >
      {parsed.nodes.map((n, idx) => renderSafeSvgNode(n, idx))}
    </svg>
  );
}

const DOMAIN_FALLBACK_MAP: Array<{ match: RegExp; iconKey: ItemIconKey }> = [
  { match: /^(box|package|gift|bundle)/i, iconKey: 'package' },
  { match: /^(ship|anchor|boat|ferry|yacht)/i, iconKey: 'boat' },
  { match: /^(jetski|jet)/i, iconKey: 'jetski' },
  { match: /^(swim|wave|snorkel|dive|water)/i, iconKey: 'snorkel' },
  { match: /^(food|tray|pizza|cake|utensil|dining|meal|lunch)/i, iconKey: 'food' },
  { match: /^(hotdrink|cup|coffee|tea|drink|bar)/i, iconKey: 'drink' },
  { match: /^(car|bus|truck|van)/i, iconKey: 'car' },
];

export function inferItemIconKeyFromReicon(
  name?: string | null,
  categoryKey?: CategoryModuleKey | null
): ItemIconKey {
  if (name) {
    const hit = DOMAIN_FALLBACK_MAP.find((r) => r.match.test(name));
    if (hit) return hit.iconKey;
  }
  if (categoryKey === 'package') return 'package';
  if (categoryKey === 'boat') return 'boat';
  if (categoryKey === 'watersport') return 'jetski';
  if (categoryKey === 'fnb') return 'food';
  return 'tour';
}

interface ReiconPickerProps {
  categoryKey: CategoryModuleKey;
  iconKey: ItemIconKey;
  reiconName?: string;
  iconWeight?: 'Outline' | 'Filled';
  customIconSvg?: string;
  onChange: (next: {
    iconKey: ItemIconKey;
    reiconName: string;
    iconWeight: 'Outline' | 'Filled';
    customIconSvg: string;
  }) => void;
  compact?: boolean;
}

export default function ReiconPicker({
  categoryKey,
  reiconName = '',
  iconWeight = 'Outline',
  customIconSvg = '',
  onChange,
  compact = false,
}: ReiconPickerProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [apiResults, setApiResults] = useState<ReiconSearchItem[]>([]);
  const [loadingResults, setLoadingResults] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const trimmedQuery = searchQuery.trim();

  // Only query when the user actively searches (keeps default UI distraction-free)
  useEffect(() => {
    if (!trimmedQuery) {
      setApiResults([]);
      setLoadingResults(false);
      return;
    }

    const parsed = parseReiconImportInput(trimmedQuery);
    if (parsed.kind === 'svg' && parsed.svg) {
      onChangeRef.current({
        iconKey: inferItemIconKeyFromReicon(reiconName, categoryKey),
        reiconName: reiconName || 'CustomIcon',
        iconWeight,
        customIconSvg: parsed.svg,
      });
      setSearchQuery('');
      setErrorMsg(null);
      return;
    }

    const queryTerm = parsed.kind === 'name' && parsed.nameOrSlug ? parsed.nameOrSlug : trimmedQuery;
    let cancelled = false;

    const timer = window.setTimeout(async () => {
      setLoadingResults(true);
      try {
        const res = await fetch(
          `/api/reicons?q=${encodeURIComponent(queryTerm)}&limit=6`
        );
        if (!res.ok) throw new Error('Catalog unavailable');
        const data = await res.json();
        if (!cancelled && Array.isArray(data?.items)) {
          setApiResults(data.items.slice(0, 6));
        }
      } catch {
        if (!cancelled) {
          const q = queryTerm.toLowerCase();
          const filtered = BUILTIN_REICON_PRESETS.filter(
            (p) => p.name.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)
          )
            .slice(0, 6)
            .map((p) => ({
              name: p.name,
              slug: p.name.toLowerCase(),
              outlineSvg: p.svg,
              filledSvg: p.svg,
            }));
          setApiResults(filtered);
        }
      } finally {
        if (!cancelled) setLoadingResults(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedQuery, categoryKey, iconWeight, reiconName]);

  const handleSelectReiconItem = (item: ReiconSearchItem) => {
    const chosenSvg =
      iconWeight === 'Filled'
        ? item.filledSvg || item.outlineSvg || ''
        : item.outlineSvg || item.filledSvg || '';
    const sanitized = chosenSvg ? sanitizeSvgString(chosenSvg) || chosenSvg : '';
    onChange({
      iconKey: inferItemIconKeyFromReicon(item.name, categoryKey),
      reiconName: item.name,
      iconWeight,
      customIconSvg: sanitized,
    });
    setSearchQuery('');
    setApiResults([]);
    setErrorMsg(null);
  };

  const handleUploadIconFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    setUploadingFile(true);
    try {
      const lowerName = file.name.toLowerCase();
      const baseName = file.name.replace(/\.[^.]+$/, '').trim() || 'UploadedIcon';
      let iconPayload = '';

      if (file.type === 'image/svg+xml' || lowerName.endsWith('.svg')) {
        iconPayload = await readAndSanitizeSvgFile(file);
      } else if (file.type === 'image/png' || lowerName.endsWith('.png')) {
        iconPayload = await convertPngFileToIconDataUrl(file);
      } else {
        throw new Error('Please upload an .svg or .png file.');
      }

      onChange({
        iconKey: inferItemIconKeyFromReicon(baseName, categoryKey),
        reiconName: baseName,
        iconWeight,
        customIconSvg: iconPayload,
      });
      setSearchQuery('');
      setApiResults([]);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to upload icon.');
    } finally {
      setUploadingFile(false);
    }
  };

  const activePreviewSvg =
    customIconSvg ||
    BUILTIN_REICON_PRESETS.find((p) => p.name.toLowerCase() === (reiconName || '').toLowerCase())?.svg ||
    BUILTIN_REICON_PRESETS.find((p) => p.category === categoryKey)?.svg ||
    BUILTIN_REICON_PRESETS[0].svg;

  return (
    <div className="space-y-2">
      <input
        ref={fileInputRef}
        type="file"
        accept=".svg,.png,image/svg+xml,image/png"
        onChange={handleUploadIconFile}
        className="hidden"
      />

      {/* Minimal Single-Row Bar: Preview + Search + Upload */}
      <div className="flex items-center gap-2">
        <div
          title={reiconName || 'Selected icon'}
          className={cn(
            'rounded-lg border border-slate-200 bg-slate-50 text-[#0F766E] flex items-center justify-center shrink-0 overflow-hidden',
            compact ? 'h-8 w-8' : 'h-9.5 w-9.5'
          )}
        >
          <SafeSvgIcon
            svgMarkup={activePreviewSvg}
            className={compact ? 'h-4 w-4' : 'h-5 w-5'}
          />
        </div>

        <div className="relative flex-1 min-w-0">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setErrorMsg(null);
            }}
            placeholder="Search icon (ship, jetski, food) or paste reicon URL..."
            className={cn(
              'w-full pl-8 pr-7 rounded-lg border border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 outline-none focus:border-[#0F766E] focus:ring-2 focus:ring-[#0F766E]/10 transition-colors',
              compact ? 'py-1.5 text-xs' : 'py-2 text-sm'
            )}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setApiResults([]);
              }}
              aria-label="Clear icon search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={uploadingFile}
          onClick={() => {
            setErrorMsg(null);
            fileInputRef.current?.click();
          }}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 font-medium text-slate-700 cursor-pointer disabled:opacity-60 transition-colors whitespace-nowrap shrink-0',
            compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-2 text-xs'
          )}
        >
          {uploadingFile ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0F766E]" />
          ) : (
            <Upload className="h-3.5 w-3.5 text-[#0F766E]" />
          )}
          <span>Upload SVG / PNG</span>
        </button>
      </div>

      {errorMsg && <p className="text-xs text-red-600">{errorMsg}</p>}

      {/* Compact On-Demand Matches (max 6, only while searching) */}
      {trimmedQuery && (
        <div className="pt-0.5">
          {loadingResults ? (
            <div className="flex items-center gap-1.5 text-xs text-slate-500 py-1">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0F766E]" />
              <span>Searching...</span>
            </div>
          ) : apiResults.length === 0 ? (
            <p className="text-xs text-slate-500 py-1">
              No icon found for &ldquo;{trimmedQuery}&rdquo;. Click <span className="font-medium text-slate-700">Upload SVG / PNG</span> to use your own.
            </p>
          ) : (
            <div className="grid grid-cols-6 gap-1.5">
              {apiResults.map((item) => {
                const svg =
                  iconWeight === 'Filled'
                    ? item.filledSvg || item.outlineSvg
                    : item.outlineSvg || item.filledSvg;
                const isSelected = reiconName.toLowerCase() === item.name.toLowerCase();
                return (
                  <button
                    key={item.name}
                    type="button"
                    title={item.name}
                    onClick={() => handleSelectReiconItem(item)}
                    className={cn(
                      'h-9 rounded-lg border flex items-center justify-center transition-colors cursor-pointer',
                      isSelected
                        ? 'bg-[#0F766E] border-[#0F766E] text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-[#0F766E] hover:text-[#0F766E] hover:bg-[#F0FDFA]'
                    )}
                  >
                    <SafeSvgIcon svgMarkup={svg} className="h-4 w-4" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
