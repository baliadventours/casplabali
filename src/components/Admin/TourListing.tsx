import React, { useMemo, useState } from 'react';
import { Plus, Copy, Edit2, Trash2, LayoutGrid, List, Download, Upload, Search, X } from 'lucide-react';
import { Tour, Category } from '../../types';
import { cn, formatPrice } from '../../lib/utils';
import CatalogJsonModal from './CatalogJsonModal';

interface TourListingProps {
  tours: Tour[];
  categories: Category[];
  handleEdit: (tour: Tour) => void;
  handleDelete: (id: string) => Promise<void>;
  handleCloneTour: (tour: Tour) => void;
  resetForm: () => void;
  setActiveMenu: (menu: any) => void;
}

const TourListing = ({
  tours,
  categories,
  handleEdit,
  handleDelete,
  handleCloneTour,
  resetForm,
  setActiveMenu
}: TourListingProps) => {
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [jsonModalMode, setJsonModalMode] = useState<'export' | 'import' | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const filteredTours = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tours;
    return tours.filter((tour) => {
      const catName = categories.find((c) => c.id === tour.categoryId)?.name || '';
      return (
        (tour.title || '').toLowerCase().includes(q) ||
        (tour.location || '').toLowerCase().includes(q) ||
        (tour.supplierName || '').toLowerCase().includes(q) ||
        (tour.duration || '').toLowerCase().includes(q) ||
        catName.toLowerCase().includes(q)
      );
    });
  }, [tours, categories, searchQuery]);

  return (
    <div className="space-y-6 text-left">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Tour Catalog</h1>
          <p className="text-sm text-slate-500 mt-0.5">Manage and monitor all published experiences and packages.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search tour, supplier, category..."
              className="w-full pl-8 pr-8 py-2 bg-white border border-slate-200 rounded-xl text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:border-primary outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="bg-[#FAFBFD] border border-[#EEF2F6] p-1 rounded-xl flex gap-1">
            <button
              onClick={() => setViewMode('grid')}
              className={cn(
                'p-1.5 rounded-lg transition-colors cursor-pointer',
                viewMode === 'grid' ? 'bg-brand-soft text-primary' : 'text-slate-400 hover:text-slate-900'
              )}
              title="Grid View"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode('list')}
              className={cn(
                'p-1.5 rounded-lg transition-colors cursor-pointer',
                viewMode === 'list' ? 'bg-brand-soft text-primary' : 'text-slate-400 hover:text-slate-900'
              )}
              title="List View"
            >
              <List className="h-4 w-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setJsonModalMode('export')}
            className="bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 px-3.5 py-2 rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-slate-500" />
            <span>Export JSON</span>
          </button>
          <button
            type="button"
            onClick={() => setJsonModalMode('import')}
            className="bg-white hover:bg-slate-50 text-slate-800 border border-slate-200 px-3.5 py-2 rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5 text-slate-500" />
            <span>Import JSON</span>
          </button>
          <button
            onClick={() => { resetForm(); setActiveMenu('tours'); }}
            className="bg-primary hover:bg-primary-hover text-white px-4 py-2 rounded-xl font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="h-4 w-4" /> Add New Tour
          </button>
        </div>
      </div>

      <CatalogJsonModal
        isOpen={jsonModalMode !== null}
        onClose={() => setJsonModalMode(null)}
        defaultScope="all"
        initialMode={jsonModalMode || 'export'}
      />

      {viewMode === 'grid' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {filteredTours.map(tour => (
            <div key={tour.id} className="group relative overflow-hidden rounded-2xl border border-[#EEF2F6] bg-[#FAFBFD] transition-all hover:border-slate-200">
              <div className="aspect-[4/3] w-full overflow-hidden relative bg-slate-100">
                <img
                  src={tour.gallery?.[0] || 'https://picsum.photos/seed/placeholder/400/300'}
                  alt={tour.title}
                  className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                  referrerPolicy="no-referrer"
                />
                <div className="absolute top-3 right-3 flex gap-1.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity">
                  <button
                    onClick={() => handleCloneTour(tour)}
                    className="p-2 bg-white/95 rounded-xl text-primary border border-[#EEF2F6] shadow-xs hover:bg-primary hover:text-white transition-colors cursor-pointer"
                    title="Clone Tour"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => handleEdit(tour)}
                    className="p-2 bg-white/95 rounded-xl text-slate-700 border border-[#EEF2F6] shadow-xs hover:bg-primary hover:text-white transition-colors cursor-pointer"
                    title="Edit Tour"
                  >
                    <Edit2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => handleDelete(tour.id)}
                    className="p-2 bg-white/95 rounded-xl text-red-600 border border-[#EEF2F6] shadow-xs hover:bg-red-600 hover:text-white transition-colors cursor-pointer"
                    title="Delete Tour"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <div className="p-5">
                <div className="flex items-center justify-between gap-2 mb-2 text-[11px] font-semibold">
                  <span className="text-primary bg-brand-soft px-2.5 py-0.5 rounded-lg">
                    {categories.find(c => c.id === tour.categoryId)?.name || 'General'}
                  </span>
                  {tour.status && (
                    <span className={cn(
                      'capitalize',
                      tour.status === 'published' ? 'text-emerald-700' :
                      tour.status === 'pending' ? 'text-brand-amber' :
                      tour.status === 'draft' ? 'text-slate-500' :
                      'text-red-600'
                    )}>
                      {tour.status}
                    </span>
                  )}
                </div>
                <h3 className="font-bold text-slate-900 text-sm line-clamp-2 group-hover:text-primary transition-colors">{tour.title}</h3>
                {tour.supplierName && (
                  <p className="text-xs text-slate-500 mt-1">Vendor: {tour.supplierName}</p>
                )}
                <div className="flex items-center justify-between mt-4 pt-3 border-t border-[#EEF2F6]">
                  <div className="flex flex-col">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Starts From</span>
                    <span className="text-base font-bold text-primary tabular-nums mt-0.5">{formatPrice(tour.discountPrice || tour.regularPrice)}</span>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 block">Duration</span>
                    <span className="text-xs font-semibold text-slate-700 mt-0.5 block">{tour.duration}</span>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-[#EEF2F6] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#FAFBFD] border-b border-[#EEF2F6]">
                  <th className="px-5 py-3 text-xs font-semibold text-slate-500">Tour Details</th>
                  <th className="px-5 py-3 text-xs font-semibold text-slate-500">Category</th>
                  <th className="px-5 py-3 text-xs font-semibold text-slate-500">Status</th>
                  <th className="px-5 py-3 text-xs font-semibold text-slate-500">Vendor</th>
                  <th className="px-5 py-3 text-xs font-semibold text-slate-500 text-right">Price</th>
                  <th className="px-5 py-3 text-xs font-semibold text-slate-500 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredTours.map(tour => (
                  <tr key={tour.id} className="hover:bg-slate-50/70 transition-colors group">
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="h-10 w-10 rounded-lg overflow-hidden shrink-0 bg-slate-100">
                          <img
                            src={tour.gallery?.[0] || 'https://picsum.photos/seed/placeholder/400/300'}
                            className="h-full w-full object-cover"
                            alt={tour.title}
                            referrerPolicy="no-referrer"
                          />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-900 group-hover:text-primary transition-colors">{tour.title}</p>
                          <p className="text-[11px] text-slate-500">{tour.duration}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <span className="text-xs font-medium text-primary-hover px-2 py-0.5 bg-brand-soft border border-brand-border rounded">
                        {categories.find(c => c.id === tour.categoryId)?.name || 'General'}
                      </span>
                    </td>
                    <td className="px-5 py-3.5">
                      <span className={cn(
                        'text-xs font-semibold capitalize',
                        tour.status === 'published' ? 'text-emerald-700' :
                        tour.status === 'pending' ? 'text-brand-amber' :
                        tour.status === 'draft' ? 'text-slate-500' :
                        'text-red-600'
                      )}>
                        {tour.status || 'published'}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-slate-500">
                      {tour.supplierName || '-'}
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap">
                      <span className="text-xs font-bold text-slate-900 tabular-nums">{formatPrice(tour.discountPrice || tour.regularPrice)}</span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button onClick={() => handleCloneTour(tour)} className="p-1.5 text-primary hover:bg-brand-soft rounded-md transition-colors cursor-pointer" title="Clone"><Copy className="h-4 w-4" /></button>
                        <button onClick={() => handleEdit(tour)} className="p-1.5 text-slate-600 hover:bg-slate-100 rounded-md transition-colors cursor-pointer" title="Edit"><Edit2 className="h-4 w-4" /></button>
                        <button onClick={() => handleDelete(tour.id)} className="p-1.5 text-red-600 hover:bg-red-50 rounded-md transition-colors cursor-pointer" title="Delete"><Trash2 className="h-4 w-4" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default TourListing;
