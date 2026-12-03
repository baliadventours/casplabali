import React, { useState } from 'react';
import {
  Blocks,
  Calculator,
  Users,
  Tablet,
  Radio,
  ShoppingBag,
  Globe2,
  CheckCircle2,
  Settings2,
  ExternalLink,
  RefreshCw,
  ArrowRight,
  ShieldCheck,
  Database,
  X,
  Save,
} from 'lucide-react';
import {
  ENTERPRISE_PLUGINS,
  PluginDefinition,
  PluginId,
  usePlugins,
} from './PluginContext';
import { Booking, Tour } from '../types';

interface PluginMarketplaceProps {
  bookings: Booking[];
  tours: Tour[];
  onNavigate: (menuId: string) => void;
}

export default function PluginMarketplace({
  bookings,
  tours,
  onNavigate,
}: PluginMarketplaceProps) {
  const {
    pluginSettings,
    isPluginEnabled,
    togglePlugin,
    updatePluginSettings,
    syncCoreBookingsToPlugins,
    isSyncingPlugins,
    lastSyncSummary,
  } = usePlugins();

  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [configuringPlugin, setConfiguringPlugin] = useState<PluginDefinition | null>(null);
  const [localSettings, setLocalSettings] = useState(pluginSettings);
  const [savingConfig, setSavingConfig] = useState(false);

  const categories = [
    'All',
    'Back-Office & Finance',
    'Guest Lifecycle',
    'On-Site Hardware',
    'Global Distribution',
  ];

  const getPluginIcon = (id: PluginId) => {
    switch (id) {
      case 'accounting':
        return <Calculator className="w-5 h-5 text-emerald-600" />;
      case 'crm':
        return <Users className="w-5 h-5 text-blue-600" />;
      case 'kiosk':
        return <Tablet className="w-5 h-5 text-amber-600" />;
      case 'rfid':
        return <Radio className="w-5 h-5 text-purple-600" />;
      case 'pos':
        return <ShoppingBag className="w-5 h-5 text-rose-600" />;
      case 'ota':
        return <Globe2 className="w-5 h-5 text-teal-600" />;
    }
  };

  const enabledCount = ENTERPRISE_PLUGINS.filter((p) => isPluginEnabled(p.id)).length;

  const filteredPlugins =
    selectedCategory === 'All'
      ? ENTERPRISE_PLUGINS
      : ENTERPRISE_PLUGINS.filter((p) => p.category === selectedCategory);

  const openConfigModal = (plugin: PluginDefinition) => {
    setLocalSettings(pluginSettings);
    setConfiguringPlugin(plugin);
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      await updatePluginSettings(localSettings);
      setConfiguringPlugin(null);
    } finally {
      setSavingConfig(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-[#FAFBFD] text-slate-900 rounded-2xl p-6 md:p-8 border border-[#EEF2F6]">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="flex items-center gap-2 text-primary text-[11px] font-semibold uppercase tracking-wider">
              <Blocks className="w-4 h-4" />
              <span>Enterprise Module Collection & Module Controller</span>
            </div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-slate-900">
              Enterprise Module Collection & Controller
            </h1>
            <p className="text-sm text-slate-500 leading-relaxed">
              Centralized switchboard for all specialized enterprise capabilities. Activate RFID Smart Venue turnstiles,
              Double-Entry Accounting, Omnichannel CRM, Arrival Kiosks, Offline POS, and OTA Channel Manager with instant toggles.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0">
            <div className="bg-white border border-[#EEF2F6] rounded-2xl px-5 py-3.5 text-left">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Active Modules</div>
              <div className="text-xl font-bold tabular-nums text-primary mt-1">
                {enabledCount} / {ENTERPRISE_PLUGINS.length} Enabled
              </div>
              <div className="text-[11px] text-emerald-600 flex items-center gap-1 mt-1 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" /> Core Booking Engine Isolated
              </div>
            </div>

            <button
              onClick={() => syncCoreBookingsToPlugins(bookings, tours)}
              disabled={isSyncingPlugins}
              className="flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-primary hover:bg-primary-hover text-white font-semibold text-sm transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 ${isSyncingPlugins ? 'animate-spin' : ''}`} />
              <span>{isSyncingPlugins ? 'Syncing Event Bus...' : 'Sync Core Bookings to Plugins'}</span>
            </button>
          </div>
        </div>

        {lastSyncSummary && (
          <div className="mt-4 pt-4 border-t border-[#EEF2F6] flex items-center justify-between text-xs text-emerald-700">
            <span className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              {lastSyncSummary}
            </span>
            <span className="text-slate-500 tabular-nums">
              Source Bookings: {bookings.length} · Active Tours: {tours.length}
            </span>
          </div>
        )}
      </div>

      {/* Category Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-[#FAFBFD] p-4 rounded-2xl border border-[#EEF2F6]">
        <div className="flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`px-3.5 py-2 rounded-xl text-xs transition-colors whitespace-nowrap cursor-pointer ${
                selectedCategory === cat
                  ? 'bg-brand-soft text-primary font-semibold'
                  : 'text-slate-500 font-medium hover:bg-slate-100/70 hover:text-slate-900'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="text-xs text-slate-500 tabular-nums">
          Event Bus: <span className="text-emerald-600 font-semibold">ONLINE</span> · 13 Plugin Collections Active
        </div>
      </div>

      {/* Plugin Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
        {filteredPlugins.map((plugin) => {
          const enabled = isPluginEnabled(plugin.id);
          return (
            <div
              key={plugin.id}
              className={`flex flex-col justify-between rounded-2xl border transition-all p-6 ${
                enabled
                  ? 'border-[#EEF2F6] bg-[#FAFBFD] hover:border-brand-border'
                  : 'border-[#EEF2F6] opacity-75 bg-slate-50/40'
              }`}
            >
              <div>
                {/* Top Row: Icon, Meta, Toggle */}
                <div className="flex items-start justify-between gap-4 mb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-xl bg-white border border-[#EEF2F6] flex items-center justify-center shrink-0">
                      {getPluginIcon(plugin.id)}
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-base font-bold text-slate-900">{plugin.name}</h3>
                      </div>
                      <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                        v{plugin.version} · {plugin.category}
                      </p>
                    </div>
                  </div>

                  {/* Enable/Disable Switch */}
                  <button
                    type="button"
                    onClick={() => togglePlugin(plugin.id)}
                    aria-label={`Toggle ${plugin.name}`}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out ${
                      enabled ? 'bg-primary' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition duration-200 ease-in-out ${
                        enabled ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                {/* Description */}
                <p className="text-xs text-slate-600 leading-relaxed mb-4">{plugin.description}</p>

                {/* Key Features List */}
                <div className="space-y-1.5 mb-5 border-t border-slate-100 pt-3.5">
                  {plugin.features.map((feat, idx) => (
                    <div key={idx} className="flex items-center gap-2 text-xs text-slate-700">
                      <CheckCircle2
                        className={`w-3.5 h-3.5 shrink-0 ${
                          enabled ? 'text-emerald-600' : 'text-slate-400'
                        }`}
                      />
                      <span>{feat}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Footer: Collections & Actions */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono">
                  <span className="flex items-center gap-1.5 truncate">
                    <Database className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    {plugin.collections.join(' · ')}
                  </span>
                  <span
                    className={`font-semibold ${
                      enabled ? 'text-emerald-600' : 'text-slate-400'
                    }`}
                  >
                    {enabled ? 'ACTIVE' : 'DISABLED'}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!enabled}
                    onClick={() => onNavigate(plugin.adminMenuId)}
                    className="flex-1 flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-primary hover:bg-primary-hover disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span>Open Module</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>

                  {plugin.terminalRoute && enabled && (
                    <a
                      href={plugin.terminalRoute}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors whitespace-nowrap"
                      title="Open Fullscreen Hardware Terminal"
                    >
                      <span>Terminal</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={() => openConfigModal(plugin)}
                    className="p-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-600 transition-colors cursor-pointer"
                    title="Configure Plugin Settings"
                  >
                    <Settings2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Plugin Settings Modal */}
      {configuringPlugin && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full overflow-hidden shadow-xl">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                {getPluginIcon(configuringPlugin.id)}
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {configuringPlugin.name} — Settings
                  </h3>
                  <p className="text-xs text-slate-500">
                    Configure isolated module rules & automation parameters
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfiguringPlugin(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveConfig} className="p-6 space-y-4">
              {configuringPlugin.id === 'accounting' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        VAT / Tax Rate (%)
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        value={localSettings.accountingConfig.taxRatePercent}
                        onChange={(e) =>
                          setLocalSettings({
                            ...localSettings,
                            accountingConfig: {
                              ...localSettings.accountingConfig,
                              taxRatePercent: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Service Charge (%)
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        value={localSettings.accountingConfig.serviceChargePercent}
                        onChange={(e) =>
                          setLocalSettings({
                            ...localSettings,
                            accountingConfig: {
                              ...localSettings.accountingConfig,
                              serviceChargePercent: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Guide COGS / Pax ($)
                      </label>
                      <input
                        type="number"
                        value={localSettings.accountingConfig.defaultGuideCostPerPax}
                        onChange={(e) =>
                          setLocalSettings({
                            ...localSettings,
                            accountingConfig: {
                              ...localSettings.accountingConfig,
                              defaultGuideCostPerPax: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Transport / Booking ($)
                      </label>
                      <input
                        type="number"
                        value={localSettings.accountingConfig.defaultTransportCostPerBooking}
                        onChange={(e) =>
                          setLocalSettings({
                            ...localSettings,
                            accountingConfig: {
                              ...localSettings.accountingConfig,
                              defaultTransportCostPerBooking: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Meal & Gear / Pax ($)
                      </label>
                      <input
                        type="number"
                        value={localSettings.accountingConfig.defaultMealGearCostPerPax}
                        onChange={(e) =>
                          setLocalSettings({
                            ...localSettings,
                            accountingConfig: {
                              ...localSettings.accountingConfig,
                              defaultMealGearCostPerPax: Number(e.target.value),
                            },
                          })
                        }
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                      />
                    </div>
                  </div>
                </div>
              )}

              {configuringPlugin.id === 'crm' && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      VIP Tier Minimum Lifetime Spend ($)
                    </label>
                    <input
                      type="number"
                      value={localSettings.crmConfig.vipThresholdAmount}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          crmConfig: {
                            ...localSettings.crmConfig,
                            vipThresholdAmount: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Pre-Arrival Digital Waiver Trigger (Hours Before Tour)
                    </label>
                    <input
                      type="number"
                      value={localSettings.crmConfig.autoPreArrivalWaiverHours}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          crmConfig: {
                            ...localSettings.crmConfig,
                            autoPreArrivalWaiverHours: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                    />
                  </div>
                </div>
              )}

              {configuringPlugin.id === 'kiosk' && (
                <div className="space-y-3">
                  <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                    <span className="text-xs font-semibold text-slate-700">
                      Require Digital Liability Waiver Signature
                    </span>
                    <input
                      type="checkbox"
                      checked={localSettings.kioskConfig.requireWaiverSignature}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          kioskConfig: {
                            ...localSettings.kioskConfig,
                            requireWaiverSignature: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-600"
                    />
                  </label>
                  <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                    <span className="text-xs font-semibold text-slate-700">
                      Enable Walk-In Self-Service Ticket Sales
                    </span>
                    <input
                      type="checkbox"
                      checked={localSettings.kioskConfig.enableWalkInTicketing}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          kioskConfig: {
                            ...localSettings.kioskConfig,
                            enableWalkInTicketing: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-600"
                    />
                  </label>
                  <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                    <span className="text-xs font-semibold text-slate-700">
                      Enable 1-Tap RFID Wristband Pairing Step
                    </span>
                    <input
                      type="checkbox"
                      checked={localSettings.kioskConfig.enableRfidPairingStep}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          kioskConfig: {
                            ...localSettings.kioskConfig,
                            enableRfidPairingStep: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-600"
                    />
                  </label>
                </div>
              )}

              {configuringPlugin.id === 'rfid' && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Refundable Wristband Deposit ($)
                    </label>
                    <input
                      type="number"
                      value={localSettings.rfidConfig.refundableBandDeposit}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          rfidConfig: {
                            ...localSettings.rfidConfig,
                            refundableBandDeposit: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                    />
                  </div>
                  <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                    <span className="text-xs font-semibold text-slate-700">
                      Auto-Tag Action Photos on Scenic Waterfall RFID Tap
                    </span>
                    <input
                      type="checkbox"
                      checked={localSettings.rfidConfig.enablePhotoTapAutoTag}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          rfidConfig: {
                            ...localSettings.rfidConfig,
                            enablePhotoTapAutoTag: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-600"
                    />
                  </label>
                </div>
              )}

              {configuringPlugin.id === 'pos' && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Default On-Site POS Tax (%)
                    </label>
                    <input
                      type="number"
                      value={localSettings.posConfig.defaultPosTaxPercent}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          posConfig: {
                            ...localSettings.posConfig,
                            defaultPosTaxPercent: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                    />
                  </div>
                  <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                    <span className="text-xs font-semibold text-slate-700">
                      Allow Cashless RFID Wristband Tap Tender at Register
                    </span>
                    <input
                      type="checkbox"
                      checked={localSettings.posConfig.allowRfidWalletTender}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          posConfig: {
                            ...localSettings.posConfig,
                            allowRfidWalletTender: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-600"
                    />
                  </label>
                </div>
              )}

              {configuringPlugin.id === 'ota' && (
                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Rate Parity Alert Tolerance (%)
                    </label>
                    <input
                      type="number"
                      value={localSettings.otaConfig.rateParityTolerancePercent}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          otaConfig: {
                            ...localSettings.otaConfig,
                            rateParityTolerancePercent: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-sm font-mono"
                    />
                  </div>
                  <label className="flex items-center justify-between p-3 rounded-xl border border-slate-200">
                    <span className="text-xs font-semibold text-slate-700">
                      Automatically Deduct Shared Pool Allotment on Incoming OTA Webhook
                    </span>
                    <input
                      type="checkbox"
                      checked={localSettings.otaConfig.autoLockSharedInventory}
                      onChange={(e) =>
                        setLocalSettings({
                          ...localSettings,
                          otaConfig: {
                            ...localSettings.otaConfig,
                            autoLockSharedInventory: e.target.checked,
                          },
                        })
                      }
                      className="w-4 h-4 accent-emerald-600"
                    />
                  </label>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setConfiguringPlugin(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary hover:bg-primary-hover text-white text-xs font-semibold cursor-pointer transition-colors"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingConfig ? 'Saving...' : 'Save Configuration'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
