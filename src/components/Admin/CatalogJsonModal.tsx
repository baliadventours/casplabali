import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileJson,
  Loader2,
  Sparkles,
  Upload,
  X,
  AlertTriangle,
} from 'lucide-react';
import {
  buildFullCatalogJsonBundle,
  CatalogCollectionName,
  downloadCatalogJsonFile,
  importCatalogBundleToFirestore,
  parseCatalogJsonInput,
  ParsedCatalogImport,
} from '../../lib/catalogJsonSync';
import {
  CASPLA_V31_PARSED_IMPORT,
  loadCasplaV31CatalogToFirestore,
} from '../../lib/casplaPdfCatalogData';
import { cn } from '../../lib/utils';

interface CatalogJsonModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultScope?: CatalogCollectionName | 'all' | 'all_products';
  initialMode?: 'export' | 'import';
}

export default function CatalogJsonModal({
  isOpen,
  onClose,
  defaultScope = 'all',
  initialMode = 'export',
}: CatalogJsonModalProps) {
  const [mode, setMode] = useState<'export' | 'import'>(initialMode);
  const [exportScope, setExportScope] = useState<'all' | 'tours' | 'all_products'>(
    defaultScope === 'tours' ? 'tours' : 'all'
  );
  const [isExporting, setIsExporting] = useState(false);

  // Import states
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [importMode, setImportMode] = useState<'upsert' | 'create_new'>('upsert');
  const [parsedImport, setParsedImport] = useState<ParsedCatalogImport | null>(null);
  const [fileName, setFileName] = useState('');
  const [isImporting, setIsImporting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setStatusMsg(null);
      setParsedImport(null);
      setFileName('');
    }
  }, [isOpen, initialMode]);

  if (!isOpen) return null;

  const handleExport = async (scope: 'all' | 'tours' | 'all_products') => {
    setIsExporting(true);
    setStatusMsg(null);
    try {
      const arg = scope === 'all' ? undefined : scope;
      const bundle = await buildFullCatalogJsonBundle(arg);
      const prefix =
        scope === 'tours'
          ? 'caspla-tours'
          : scope === 'all_products'
          ? 'caspla-products'
          : 'caspla-all-tours-products';
      downloadCatalogJsonFile(bundle, prefix);
      const total =
        bundle.counts.tours +
        bundle.counts.activities +
        bundle.counts.meals +
        bundle.counts.rentals +
        bundle.counts.merchandise;
      setStatusMsg({
        type: 'success',
        text: `Downloaded JSON with ${total} items (${bundle.counts.tours} Tours, ${bundle.counts.activities} Activities, ${bundle.counts.meals} Meals, ${bundle.counts.rentals} Rentals, ${bundle.counts.merchandise} Merch).`,
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'Could not export JSON.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setStatusMsg(null);
    setFileName(file.name);
    try {
      const text = await file.text();
      const parsed = parseCatalogJsonInput(
        text,
        defaultScope === 'all' || defaultScope === 'all_products' ? 'tours' : defaultScope
      );
      if (parsed.totalCount === 0) {
        setStatusMsg({
          type: 'error',
          text: 'No tours or products found inside this JSON file.',
        });
        setParsedImport(null);
      } else {
        setParsedImport(parsed);
      }
    } catch (err: any) {
      setParsedImport(null);
      setStatusMsg({
        type: 'error',
        text: `Invalid JSON file: ${err?.message || 'Parse error'}`,
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleRunImport = async () => {
    if (!parsedImport || parsedImport.totalCount === 0) return;
    setIsImporting(true);
    setStatusMsg(null);
    try {
      const res = await importCatalogBundleToFirestore(parsedImport, importMode);
      if (res.errors.length > 0 && res.created + res.updated === 0) {
        setStatusMsg({
          type: 'error',
          text: res.errors[0],
        });
      } else {
        setStatusMsg({
          type: 'success',
          text: `Import complete: ${res.created} added, ${res.updated} updated${
            res.errors.length > 0 ? ` (${res.errors.length} skipped)` : ''
          }.`,
        });
        setParsedImport(null);
        setFileName('');
      }
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'Import failed.',
      });
    } finally {
      setIsImporting(false);
    }
  };

  const handleLoadBuiltInV31Catalog = async () => {
    setIsImporting(true);
    setStatusMsg(null);
    try {
      const res = await loadCasplaV31CatalogToFirestore('upsert');
      if (res.errors.length > 0 && res.created + res.updated === 0) {
        setStatusMsg({
          type: 'error',
          text: res.errors[0],
        });
      } else {
        setStatusMsg({
          type: 'success',
          text: `Caspla V3.1 catalog synced: ${res.created} added, ${res.updated} updated (${CASPLA_V31_PARSED_IMPORT.tours.length} tours, ${CASPLA_V31_PARSED_IMPORT.activities.length} watersport activities).`,
        });
      }
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'Could not load Caspla V3.1 catalog.',
      });
    } finally {
      setIsImporting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[240] bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-[#F4F6F8] sm:rounded-[28px] rounded-t-[28px] p-4 sm:p-5 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-full bg-white flex items-center justify-center shadow-2xs">
              <FileJson className="h-4 w-4 text-primary" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Tours &amp; Products JSON
              </h3>
              <p className="text-xs text-slate-500">
                Export or import tours, activities, meals, rentals &amp; merch
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 rounded-full bg-white text-slate-600 hover:text-slate-900 flex items-center justify-center shadow-2xs cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Underline Mode Tabs */}
        <div className="bg-white rounded-[24px] border border-slate-200/70 p-4 sm:p-5 space-y-4 shadow-2xs">
          <div className="flex items-center gap-6 border-b border-slate-100 text-xs">
            <button
              type="button"
              onClick={() => {
                setMode('export');
                setStatusMsg(null);
              }}
              className={cn(
                'pb-2.5 -mb-px transition-colors cursor-pointer inline-flex items-center gap-1.5',
                mode === 'export'
                  ? 'border-b-2 border-slate-900 text-slate-900 font-bold'
                  : 'text-slate-400 font-medium hover:text-slate-700'
              )}
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('import');
                setStatusMsg(null);
              }}
              className={cn(
                'pb-2.5 -mb-px transition-colors cursor-pointer inline-flex items-center gap-1.5',
                mode === 'import'
                  ? 'border-b-2 border-slate-900 text-slate-900 font-bold'
                  : 'text-slate-400 font-medium hover:text-slate-700'
              )}
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Import JSON</span>
            </button>
          </div>

          {mode === 'export' ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-2">
                {[
                  {
                    id: 'all' as const,
                    title: 'All Tours & Products',
                    desc: 'Tours + Activities + Meals + Rentals + Merchandise',
                  },
                  {
                    id: 'tours' as const,
                    title: 'Tours Only',
                    desc: 'All published & draft tour packages',
                  },
                  {
                    id: 'all_products' as const,
                    title: 'Products Only',
                    desc: 'Activities, Meals, Rentals & Merchandise',
                  },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setExportScope(opt.id)}
                    className={cn(
                      'rounded-[16px] p-3.5 text-left transition-colors cursor-pointer flex items-center justify-between',
                      exportScope === opt.id
                        ? 'bg-slate-900 text-white'
                        : 'bg-[#F4F5F7] hover:bg-slate-200/70 text-slate-900'
                    )}
                  >
                    <div>
                      <p className="text-xs font-bold">{opt.title}</p>
                      <p
                        className={cn(
                          'text-[11px] mt-0.5',
                          exportScope === opt.id ? 'text-slate-300' : 'text-slate-500'
                        )}
                      >
                        {opt.desc}
                      </p>
                    </div>
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={isExporting}
                onClick={() => handleExport(exportScope)}
                className="w-full py-3.5 rounded-full bg-primary hover:bg-primary-hover text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {isExporting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
                <span>{isExporting ? 'Preparing JSON...' : 'Download JSON File'}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFilePick}
                className="hidden"
              />

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="w-full bg-[#F4F5F7] hover:bg-slate-200/70 rounded-[18px] p-5 text-center space-y-1.5 cursor-pointer transition-colors"
              >
                <Upload className="h-5 w-5 text-primary mx-auto" />
                <p className="text-xs font-bold text-slate-900">
                  {fileName ? fileName : 'Choose .json File to Import'}
                </p>
                <p className="text-[11px] text-slate-500">
                  Supports Caspla export files or an array of tours/products
                </p>
              </button>

              {!parsedImport && (
                <div className="bg-[#F4F5F7] rounded-[18px] p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                      <Sparkles className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span>Caspla V3.1 PDF Price Sheet</span>
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      {CASPLA_V31_PARSED_IMPORT.tours.length} tours + {CASPLA_V31_PARSED_IMPORT.activities.length} watersports
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={handleLoadBuiltInV31Catalog}
                    className="px-3.5 py-2 rounded-full bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold shrink-0 cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    {isImporting ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                    <span>{isImporting ? 'Syncing...' : 'Load V3.1'}</span>
                  </button>
                </div>
              )}

              {parsedImport && (
                <div className="bg-[#F4F5F7] rounded-[18px] p-3.5 space-y-3">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-900">Ready to Import</span>
                    <span className="font-mono font-bold text-primary">
                      {parsedImport.totalCount} items
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[11px]">
                    {[
                      { label: 'Tours', count: parsedImport.tours.length },
                      { label: 'Activities', count: parsedImport.activities.length },
                      { label: 'Meals', count: parsedImport.meals.length },
                      { label: 'Rentals', count: parsedImport.rentals.length },
                      { label: 'Merch', count: parsedImport.merchandise.length },
                    ]
                      .filter((x) => x.count > 0)
                      .map((x) => (
                        <div
                          key={x.label}
                          className="bg-white rounded-xl px-2.5 py-1.5 flex items-center justify-between"
                        >
                          <span className="text-slate-600">{x.label}</span>
                          <span className="font-bold text-slate-900 tabular-nums">{x.count}</span>
                        </div>
                      ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setImportMode('upsert')}
                      className={cn(
                        'py-2 px-3 rounded-full text-[11px] font-semibold cursor-pointer',
                        importMode === 'upsert'
                          ? 'bg-slate-900 text-white'
                          : 'bg-white text-slate-700'
                      )}
                    >
                      Update Existing + Add
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportMode('create_new')}
                      className={cn(
                        'py-2 px-3 rounded-full text-[11px] font-semibold cursor-pointer',
                        importMode === 'create_new'
                          ? 'bg-slate-900 text-white'
                          : 'bg-white text-slate-700'
                      )}
                    >
                      Always Create New
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={isImporting}
                    onClick={handleRunImport}
                    className="w-full py-3 rounded-full bg-primary hover:bg-primary-hover text-white text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    {isImporting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Upload className="h-4 w-4" />
                    )}
                    <span>
                      {isImporting
                        ? 'Importing to Database...'
                        : `Import ${parsedImport.totalCount} Items Now`}
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {statusMsg && (
            <div
              className={cn(
                'rounded-[16px] p-3 text-xs flex items-start gap-2',
                statusMsg.type === 'success'
                  ? 'bg-emerald-50 text-emerald-900'
                  : 'bg-rose-50 text-rose-900'
              )}
            >
              {statusMsg.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0 mt-0.5" />
              )}
              <span className="leading-relaxed">{statusMsg.text}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
