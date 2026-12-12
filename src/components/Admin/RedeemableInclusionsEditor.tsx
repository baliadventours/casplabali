import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ListChecks,
  Plus,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import { ProductInclusionItem, RedeemCheckpointCategory } from '../../types';
import { cn } from '../../lib/utils';

interface RedeemableInclusionsEditorProps {
  items?: ProductInclusionItem[];
  plainInclusions?: string[];
  onChange: (nextItems: ProductInclusionItem[], nextPlainStrings: string[]) => void;
  title?: string;
  subtitle?: string;
  compact?: boolean;
}

const CHECKPOINT_CATEGORIES: RedeemCheckpointCategory[] = [
  'Gate',
  'Activity',
  'Equipment',
  'Meal',
  'Transport',
  'Add-On',
];

const SNORKELING_EXAMPLE_ITEMS: Omit<ProductInclusionItem, 'id'>[] = [
  {
    label: 'Gate check in Sanur',
    redeemable: true,
    category: 'Gate',
    order: 1,
  },
  {
    label: 'Snorkeling',
    redeemable: true,
    category: 'Activity',
    order: 2,
  },
  {
    label: 'Snorkeling Equipment',
    redeemable: true,
    category: 'Equipment',
    order: 3,
  },
  {
    label: 'Gate Check Out in Nusa Penida',
    redeemable: true,
    category: 'Gate',
    order: 4,
  },
];

export function buildDefaultRedeemableFromPlain(
  plainList?: string[]
): ProductInclusionItem[] {
  if (!Array.isArray(plainList) || plainList.length === 0) return [];
  return plainList
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .map((label, idx) => ({
      id: `inc_${idx + 1}_${label.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 20)}`,
      label,
      redeemable: true,
      category: inferCheckpointCategory(label),
      order: idx + 1,
    }));
}

export function inferCheckpointCategory(label: string): RedeemCheckpointCategory {
  const lower = label.toLowerCase();
  if (/gate|check[\s-]?in|check[\s-]?out|harbor|pier|sanur|penida|boarding/.test(lower)) {
    return 'Gate';
  }
  if (/gear|equipment|mask|snorkel|fin|vest|towel|locker|kayak|board/.test(lower)) {
    return 'Equipment';
  }
  if (/lunch|meal|dinner|breakfast|drink|buffet|snack|food|beverage/.test(lower)) {
    return 'Meal';
  }
  if (/boat|transfer|pickup|shuttle|transport|ferry|car|driver/.test(lower)) {
    return 'Transport';
  }
  if (/extra|photo|massage|vip|upgrade/.test(lower)) {
    return 'Add-On';
  }
  return 'Activity';
}

export default function RedeemableInclusionsEditor({
  items,
  plainInclusions,
  onChange,
  title = 'Included Items & Band Redeem Checkpoints',
  subtitle = 'Define what is included in this product. Items marked "Redeem on Band" become ordered scan checkpoints for Field staff.',
  compact = false,
}: RedeemableInclusionsEditorProps) {
  const [newLabel, setNewLabel] = useState('');
  const [newCategory, setNewCategory] = useState<RedeemCheckpointCategory>('Activity');
  const [newRedeemable, setNewRedeemable] = useState(true);

  const normalizedItems: ProductInclusionItem[] =
    Array.isArray(items) && items.length > 0
      ? items.map((it, idx) => ({
          ...it,
          id: it.id || `inc_${idx + 1}`,
          order: idx + 1,
        }))
      : buildDefaultRedeemableFromPlain(plainInclusions);

  // Sync automatically if plain strings exist but structured items haven't been hydrated yet
  useEffect(() => {
    if ((!items || items.length === 0) && Array.isArray(plainInclusions) && plainInclusions.length > 0) {
      const hydrated = buildDefaultRedeemableFromPlain(plainInclusions);
      if (hydrated.length > 0) {
        onChange(hydrated, hydrated.map((i) => i.label));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = (list: ProductInclusionItem[]) => {
    const ordered = list.map((it, idx) => ({
      ...it,
      order: idx + 1,
    }));
    const plain = ordered.map((i) => i.label.trim()).filter(Boolean);
    onChange(ordered, plain);
  };

  const handleAdd = () => {
    const clean = newLabel.trim();
    if (!clean) return;
    const item: ProductInclusionItem = {
      id: `inc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      label: clean,
      redeemable: newRedeemable,
      category: newCategory,
      order: normalizedItems.length + 1,
    };
    commit([...normalizedItems, item]);
    setNewLabel('');
  };

  const handleLoadExample = () => {
    const seeded: ProductInclusionItem[] = SNORKELING_EXAMPLE_ITEMS.map((ex, idx) => ({
      id: `inc_ex_${idx + 1}_${Date.now().toString(36)}`,
      ...ex,
    }));
    commit(seeded);
  };

  const handleUpdate = (idx: number, patch: Partial<ProductInclusionItem>) => {
    const copy = [...normalizedItems];
    copy[idx] = { ...copy[idx], ...patch };
    commit(copy);
  };

  const handleMove = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= normalizedItems.length) return;
    const copy = [...normalizedItems];
    const [moved] = copy.splice(idx, 1);
    copy.splice(target, 0, moved);
    commit(copy);
  };

  const handleRemove = (idx: number) => {
    commit(normalizedItems.filter((_, i) => i !== idx));
  };

  const redeemableCount = normalizedItems.filter((i) => i.redeemable).length;

  return (
    <div
      className={cn(
        'rounded-xl border border-slate-200 bg-white overflow-hidden tabular-nums',
        compact ? 'p-3.5 space-y-3' : 'p-5 space-y-4'
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <ListChecks className="h-4 w-4 text-primary shrink-0" />
            <h4 className="text-sm font-bold text-slate-950">{title}</h4>
            <span className="px-2 py-0.5 rounded-md bg-brand-soft border border-brand-border text-primary-hover text-[11px] font-bold">
              {redeemableCount} Redeem on Band
            </span>
          </div>
          {subtitle && (
            <p className="text-xs text-slate-500 leading-relaxed">{subtitle}</p>
          )}
        </div>

        <button
          type="button"
          onClick={handleLoadExample}
          className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-brand-soft hover:border-brand-border text-xs font-semibold text-slate-700 hover:text-primary-hover inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
          title="Load 4-step Snorkeling Tour checkpoint preset"
        >
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          <span>Load Snorkeling Example</span>
        </button>
      </div>

      {/* Quick Add Input Row */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200">
        <input
          type="text"
          value={newLabel}
          onChange={(e) => {
            const val = e.target.value;
            setNewLabel(val);
            if (val.trim().length >= 3) {
              setNewCategory(inferCheckpointCategory(val));
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAdd();
            }
          }}
          placeholder="e.g. Gate check in Sanur, Snorkeling Equipment..."
          className="flex-1 h-9 px-3 rounded-md border border-slate-200 bg-white text-xs font-medium text-slate-950 placeholder:text-slate-400 outline-none focus:border-primary"
        />

        <select
          value={newCategory}
          onChange={(e) => setNewCategory(e.target.value as RedeemCheckpointCategory)}
          className="h-9 px-2.5 rounded-md border border-slate-200 bg-white text-xs font-semibold text-slate-800 outline-none focus:border-primary cursor-pointer"
        >
          {CHECKPOINT_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => setNewRedeemable((v) => !v)}
          className={cn(
            'h-9 px-3 rounded-md border text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors shrink-0',
            newRedeemable
              ? 'bg-brand-soft border-brand-border text-primary-hover'
              : 'bg-white border-slate-200 text-slate-600'
          )}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>{newRedeemable ? 'Redeem on Band' : 'Info Only'}</span>
        </button>

        <button
          type="button"
          onClick={handleAdd}
          disabled={!newLabel.trim()}
          className="h-9 px-3.5 rounded-md bg-primary hover:bg-primary-hover text-white text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors disabled:opacity-45 shrink-0"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Add</span>
        </button>
      </div>

      {/* Items List */}
      {normalizedItems.length === 0 ? (
        <div className="py-5 px-4 text-center rounded-lg border border-dashed border-slate-200 text-xs text-slate-500">
          No inclusions added yet. Add checkpoints above or click{' '}
          <button
            type="button"
            onClick={handleLoadExample}
            className="font-bold text-primary hover:underline cursor-pointer"
          >
            Load Snorkeling Example
          </button>
          .
        </div>
      ) : (
        <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 bg-white">
          {normalizedItems.map((item, idx) => (
            <div
              key={item.id}
              className="px-3 py-2 flex flex-wrap sm:flex-nowrap items-center gap-2 hover:bg-slate-50/70 transition-colors"
            >
              <span className="h-6 w-6 rounded-md bg-slate-100 text-slate-700 font-mono text-[11px] font-bold flex items-center justify-center shrink-0">
                {idx + 1}
              </span>

              <input
                type="text"
                value={item.label}
                onChange={(e) => handleUpdate(idx, { label: e.target.value })}
                className="flex-1 min-w-[160px] h-8 px-2 rounded border border-transparent hover:border-slate-200 focus:border-primary focus:bg-white bg-transparent text-xs font-semibold text-slate-900 outline-none"
              />

              <select
                value={item.category}
                onChange={(e) =>
                  handleUpdate(idx, {
                    category: e.target.value as RedeemCheckpointCategory,
                  })
                }
                className="h-8 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-semibold text-slate-700 outline-none focus:border-primary cursor-pointer shrink-0"
              >
                {CHECKPOINT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => handleUpdate(idx, { redeemable: !item.redeemable })}
                className={cn(
                  'h-8 px-2.5 rounded-md border text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition-colors shrink-0',
                  item.redeemable
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100/70'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                )}
                title={
                  item.redeemable
                    ? 'Staff can scan and redeem this step on the guest wristband'
                    : 'Displayed as included info only (not a scan checkpoint)'
                }
              >
                <Tag className="h-3 w-3" />
                <span>{item.redeemable ? 'Redeemable' : 'Info Only'}</span>
              </button>

              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => handleMove(idx, -1)}
                  className="h-7 w-7 rounded hover:bg-slate-100 text-slate-500 hover:text-slate-900 disabled:opacity-30 flex items-center justify-center cursor-pointer"
                  title="Move up"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={idx === normalizedItems.length - 1}
                  onClick={() => handleMove(idx, 1)}
                  className="h-7 w-7 rounded hover:bg-slate-100 text-slate-500 hover:text-slate-900 disabled:opacity-30 flex items-center justify-center cursor-pointer"
                  title="Move down"
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleRemove(idx)}
                  className="h-7 w-7 rounded hover:bg-rose-50 text-slate-400 hover:text-rose-600 flex items-center justify-center cursor-pointer"
                  title="Remove item"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
