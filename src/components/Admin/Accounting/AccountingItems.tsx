import React, { useState, useMemo } from 'react';
import * as Icons from 'lucide-react';
import {
  AccountingItem,
  AccountingCurrency,
  AccountingProductCategory,
  formatAccountingPrice,
} from './accountingTypes';

interface AccountingItemsProps {
  items: AccountingItem[];
  currency: AccountingCurrency;
  onAddItem: (item: Omit<AccountingItem, 'id' | 'salesCount'>) => Promise<void>;
  onUpdateItemCogs?: (item: AccountingItem, cogsIDR: number) => Promise<void>;
  onSyncFromCatalog: () => Promise<void>;
  isSyncing: boolean;
}

const CATEGORIES: ('All' | AccountingProductCategory)[] = [
  'All',
  'Tour Package',
  'Activity',
  'Meal',
  'Rental',
  'Merchandise',
  'Add-On / Custom',
];

export default function AccountingItems({
  items,
  currency,
  onAddItem,
  onUpdateItemCogs,
  onSyncFromCatalog,
  isSyncing,
}: AccountingItemsProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'All' | AccountingProductCategory>('All');
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingCogsItemId, setEditingCogsItemId] = useState<string | null>(null);
  const [editingCogsValue, setEditingCogsValue] = useState<string>('');
  const [savingCogsId, setSavingCogsId] = useState<string | null>(null);

  // Form state for adding custom accounting item
  const [formName, setFormName] = useState('');
  const [formCode, setFormCode] = useState('');
  const [formCategory, setFormCategory] = useState<AccountingProductCategory>('Tour Package');
  const [formSalePrice, setFormSalePrice] = useState<string>('');
  const [formCogs, setFormCogs] = useState<string>('');

  const handleSaveInlineCogs = async (item: AccountingItem) => {
    if (!onUpdateItemCogs) return;
    setSavingCogsId(item.id);
    try {
      await onUpdateItemCogs(item, Math.max(0, Number(editingCogsValue) || 0));
      setEditingCogsItemId(null);
      setEditingCogsValue('');
    } catch (err) {
      console.error('Failed to update item COGS:', err);
    } finally {
      setSavingCogsId(null);
    }
  };

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      const q = searchTerm.toLowerCase();
      const matchesSearch =
        item.name.toLowerCase().includes(q) ||
        item.code.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q);
      const matchesCategory = selectedCategory === 'All' || item.category === selectedCategory;
      return matchesSearch && matchesCategory;
    });
  }, [items, searchTerm, selectedCategory]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim() || !formCode.trim()) return;
    const salePriceIDR = Number(formSalePrice) || 0;
    const cogsIDR = Number(formCogs) || 0;

    try {
      await onAddItem({
        code: formCode.trim().toUpperCase(),
        name: formName.trim(),
        category: formCategory,
        salePriceIDR,
        salePriceUSD: Number((salePriceIDR / 15500).toFixed(2)),
        purchasePriceIDR: cogsIDR,
        taxRatePercent: 11,
        isActive: true,
      });
      setShowAddModal(false);
      setFormName('');
      setFormCode('');
      setFormSalePrice('');
      setFormCogs('');
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="space-y-4">
      {/* Compact Filter & Action Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {CATEGORIES.map((cat) => {
            const count =
              cat === 'All' ? items.length : items.filter((i) => i.category === cat).length;
            return (
              <button
                key={cat}
                onClick={() => setSelectedCategory(cat)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  selectedCategory === cat
                    ? 'bg-primary text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {cat} ({count})
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-56">
            <Icons.Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              placeholder="Search SKU, product title..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs outline-none focus:border-primary"
            />
          </div>

          <button
            onClick={onSyncFromCatalog}
            disabled={isSyncing}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Icons.RefreshCw className={`h-3.5 w-3.5 text-primary ${isSyncing ? 'animate-spin' : ''}`} />
            <span>Persist to Ledger</span>
          </button>

          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Icons.Plus className="h-3.5 w-3.5" />
            <span>Add Item</span>
          </button>
        </div>
      </div>

      {/* Unified Products Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold uppercase tracking-wider text-[10px]">
                <th className="py-2.5 px-3">SKU / Code</th>
                <th className="py-2.5 px-3">Product / Service Title</th>
                <th className="py-2.5 px-3">Category</th>
                <th className="py-2.5 px-3 text-right">Unit Price</th>
                <th className="py-2.5 px-3 text-right">Est. Cost (COGS)</th>
                <th className="py-2.5 px-3 text-center">Units Booked</th>
                <th className="py-2.5 px-3 text-right">Booked Revenue</th>
                <th className="py-2.5 px-3 text-center">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredItems.map((item) => {
                const revenueIDR = item.totalRevenueIDR ?? item.salePriceIDR * (item.salesCount || 0);
                const marginPct =
                  item.salePriceIDR > 0 && item.purchasePriceIDR > 0
                    ? Math.round(((item.salePriceIDR - item.purchasePriceIDR) / item.salePriceIDR) * 100)
                    : null;
                const isEditingCogs = editingCogsItemId === item.id;
                return (
                  <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 font-mono text-[11px] font-bold text-slate-700 whitespace-nowrap">
                      {item.code}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{item.name}</div>
                      {typeof item.stockCount === 'number' && (
                        <span
                          className={`inline-block mt-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded tabular-nums ${
                            item.stockCount <= 0
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : item.stockCount <= 5
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {item.stockCount <= 0 ? 'Out of stock' : `Stock: ${item.stockCount}`}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 whitespace-nowrap">
                        {item.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                      {formatAccountingPrice(item.salePriceIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap">
                      {isEditingCogs ? (
                        <div className="inline-flex items-center justify-end gap-1">
                          <input
                            type="number"
                            min="0"
                            step="1000"
                            value={editingCogsValue}
                            onChange={(e) => setEditingCogsValue(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleSaveInlineCogs(item);
                              if (e.key === 'Escape') setEditingCogsItemId(null);
                            }}
                            autoFocus
                            className="w-24 px-2 py-1 text-right text-xs font-mono bg-white border border-slate-300 rounded focus:border-slate-900 outline-none"
                          />
                          <button
                            type="button"
                            disabled={savingCogsId === item.id}
                            onClick={() => handleSaveInlineCogs(item)}
                            className="p-1 rounded bg-slate-900 text-white hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                            title="Save COGS"
                          >
                            <Icons.Check className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingCogsItemId(null)}
                            className="p-1 rounded bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer"
                            title="Cancel"
                          >
                            <Icons.X className="h-3 w-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (!onUpdateItemCogs) return;
                            setEditingCogsItemId(item.id);
                            setEditingCogsValue(String(item.purchasePriceIDR || 0));
                          }}
                          className={`inline-flex items-center gap-1.5 justify-end group ${
                            onUpdateItemCogs ? 'cursor-pointer hover:text-slate-900' : 'cursor-default'
                          }`}
                          title={onUpdateItemCogs ? 'Click to edit unit COGS (syncs to product catalog)' : undefined}
                        >
                          <span>{formatAccountingPrice(item.purchasePriceIDR, currency)}</span>
                          {marginPct !== null && (
                            <span className="text-[10px] font-sans font-semibold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700">
                              {marginPct}%
                            </span>
                          )}
                          {onUpdateItemCogs && (
                            <Icons.Pencil className="h-3 w-3 text-slate-300 group-hover:text-slate-600" />
                          )}
                        </button>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-800 tabular-nums">
                      {item.salesCount || 0}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-emerald-700 tabular-nums whitespace-nowrap">
                      {formatAccountingPrice(revenueIDR, currency)}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                        {item.sourceCollection || 'catalog'}
                      </span>
                    </td>
                  </tr>
                );
              })}

              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400 text-xs">
                    No catalog items match your filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Custom Item Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">Add Product / Service Item</h3>
              <button onClick={() => setShowAddModal(false)} className="text-slate-400 hover:text-slate-600">
                <Icons.X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-slate-700 block mb-1">Item Name</label>
                <input
                  type="text"
                  placeholder="Enter product or service name..."
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none focus:border-primary"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">SKU / Code</label>
                  <input
                    type="text"
                    placeholder="e.g. ACT-001"
                    value={formCode}
                    onChange={(e) => setFormCode(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg uppercase font-mono outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Category</label>
                  <select
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value as AccountingProductCategory)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg outline-none"
                  >
                    <option value="Tour Package">Tour Package</option>
                    <option value="Activity">Activity</option>
                    <option value="Meal">Meal</option>
                    <option value="Rental">Rental</option>
                    <option value="Merchandise">Merchandise</option>
                    <option value="Add-On / Custom">Add-On / Custom</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-bold text-slate-700 block mb-1">Sale Price (IDR)</label>
                  <input
                    type="number"
                    placeholder="e.g. 500000"
                    value={formSalePrice}
                    onChange={(e) => setFormSalePrice(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg font-mono outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="font-bold text-slate-700 block mb-1">COGS Cost (IDR)</label>
                  <input
                    type="number"
                    placeholder="e.g. 200000"
                    value={formCogs}
                    onChange={(e) => setFormCogs(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-lg font-mono outline-none"
                  />
                </div>
              </div>

              <div className="pt-2 flex justify-end gap-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 bg-primary hover:bg-primary-hover text-white rounded-lg font-semibold cursor-pointer transition-colors"
                >
                  Save Item
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
