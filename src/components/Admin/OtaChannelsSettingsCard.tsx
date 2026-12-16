import React, { useState } from 'react';
import { Globe, Plus, Trash2, Loader2, RotateCcw, Check } from 'lucide-react';
import {
  buildOtaId,
  buildOtaSourceLabel,
  DEFAULT_OTA_CHANNELS,
  OtaChannelConfig,
  saveOtaChannelsToSettings,
  useOtaChannels,
} from '../../lib/otaChannels';
import { cn } from '../../lib/utils';

interface OtaChannelsSettingsCardProps {
  onSynced?: (channels: OtaChannelConfig[]) => void;
}

export default function OtaChannelsSettingsCard({
  onSynced,
}: OtaChannelsSettingsCardProps) {
  const { channels, loading } = useOtaChannels();
  const [newName, setNewName] = useState('');
  const [newComm, setNewComm] = useState('15');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const persistList = async (nextList: OtaChannelConfig[], successText: string) => {
    setSaving(true);
    setFeedback(null);
    try {
      const saved = await saveOtaChannelsToSettings(nextList);
      onSynced?.(saved);
      setFeedback({ type: 'success', text: successText });
    } catch (err: any) {
      setFeedback({
        type: 'error',
        text: err?.message || 'Unable to save OTA channels.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleAddOta = async () => {
    const clean = newName.trim().replace(/^ota\s*[-:]\s*/i, '').trim();
    if (!clean) return;
    const id = buildOtaId(clean);
    if (channels.some((c) => c.id.toLowerCase() === id.toLowerCase() || c.name.toLowerCase() === clean.toLowerCase())) {
      setFeedback({ type: 'error', text: `${clean} is already in your OTA list.` });
      return;
    }

    const commNum = Math.max(0, Math.min(100, Number(newComm) || 0));
    const nextList: OtaChannelConfig[] = [
      ...channels,
      {
        id,
        name: clean,
        sourceLabel: buildOtaSourceLabel(clean),
        defaultCommissionPct: commNum,
        enabled: true,
      },
    ];

    await persistList(nextList, `Added ${clean} (${commNum}% default comm) to Booking OTA list.`);
    setNewName('');
    setNewComm('15');
  };

  const handleToggleEnabled = async (id: string) => {
    const nextList = channels.map((c) =>
      c.id === id ? { ...c, enabled: !c.enabled } : c
    );
    await persistList(nextList, 'Updated OTA availability.');
  };

  const handleCommissionBlur = async (id: string, val: string) => {
    const pct = Math.max(0, Math.min(100, Number(val) || 0));
    const existing = channels.find((c) => c.id === id);
    if (!existing || existing.defaultCommissionPct === pct) return;
    const nextList = channels.map((c) =>
      c.id === id ? { ...c, defaultCommissionPct: pct } : c
    );
    await persistList(nextList, `Updated ${existing.name} default commission to ${pct}%.`);
  };

  const handleDelete = async (id: string, name: string) => {
    if (channels.length <= 1) {
      setFeedback({ type: 'error', text: 'At least one OTA channel must remain.' });
      return;
    }
    const nextList = channels.filter((c) => c.id !== id);
    await persistList(nextList, `Removed ${name} from OTA channels.`);
  };

  const handleRestoreDefaults = async () => {
    const existingIds = new Set(channels.map((c) => c.id.toLowerCase()));
    const missingDefaults = DEFAULT_OTA_CHANNELS.filter(
      (d) => !existingIds.has(d.id.toLowerCase())
    );
    const merged = [...channels.map((c) => ({ ...c, enabled: true })), ...missingDefaults];
    await persistList(merged, 'Restored all default OTA channels (Viator, Klook, GetYourGuide, Trip.com, Airbnb, Traveloka).');
  };

  return (
    <div className="bg-white p-6 rounded-2xl border border-slate-200 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-xl bg-[#F0FDFA] border border-[#99F6E4] flex items-center justify-center shrink-0">
            <Globe className="h-5 w-5 text-[#0F766E]" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-950">OTA Channels List</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Manage OTAs shown during booking creation &amp; OTA import (Viator, Klook, GetYourGuide, Trip.com, Airbnb, Traveloka, and custom channels).
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={handleRestoreDefaults}
          className="h-9 px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Restore Defaults</span>
        </button>
      </div>

      {feedback && (
        <div
          className={cn(
            'px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-2 border',
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          )}
        >
          <Check className="h-4 w-4 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Add New OTA Row */}
      <div className="bg-slate-50/80 border border-slate-200 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="flex-1 min-w-0">
          <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
            Add New OTA Name
          </label>
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddOta();
              }
            }}
            placeholder="e.g. Tiket.com, Expedia, Pelago..."
            className="w-full h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-medium text-slate-950 outline-none focus:border-[#0F766E]"
          />
        </div>
        <div className="w-full sm:w-36">
          <label className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1">
            Default Comm %
          </label>
          <input
            type="number"
            min={0}
            max={100}
            step="0.5"
            value={newComm}
            onChange={(e) => setNewComm(e.target.value)}
            className="w-full h-10 bg-white border border-slate-300 rounded-lg px-3 text-sm font-semibold tabular-nums text-slate-950 outline-none focus:border-[#0F766E]"
          />
        </div>
        <button
          type="button"
          disabled={saving || !newName.trim()}
          onClick={handleAddOta}
          className="h-10 px-4 rounded-lg bg-[#0F766E] hover:bg-[#115E59] disabled:opacity-40 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0 transition-colors"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
          <span>Add OTA</span>
        </button>
      </div>

      {/* OTA List Table */}
      {loading ? (
        <div className="py-8 flex items-center justify-center text-slate-400 text-xs">
          <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading OTA channels...
        </div>
      ) : (
        <div className="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100 tabular-nums">
          <div className="grid grid-cols-12 gap-2 px-4 py-2.5 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <div className="col-span-5">OTA Partner</div>
            <div className="col-span-3">Default Comm %</div>
            <div className="col-span-2 text-center">Booking Page</div>
            <div className="col-span-2 text-right">Remove</div>
          </div>
          {channels.map((ch) => (
            <div
              key={ch.id}
              className="grid grid-cols-12 gap-2 px-4 py-3 items-center text-sm hover:bg-slate-50/60 transition-colors"
            >
              <div className="col-span-5 min-w-0">
                <div className="font-semibold text-slate-950 truncate">{ch.name}</div>
                <div className="text-[11px] font-mono text-slate-400 truncate">{ch.sourceLabel}</div>
              </div>
              <div className="col-span-3">
                <div className="inline-flex items-center gap-1">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    defaultValue={ch.defaultCommissionPct}
                    onBlur={(e) => handleCommissionBlur(ch.id, e.target.value)}
                    aria-label={`${ch.name} default commission`}
                    className="w-16 h-8 bg-white border border-slate-200 rounded-md px-2 text-xs font-bold text-slate-900 outline-none focus:border-[#0F766E]"
                  />
                  <span className="text-xs text-slate-400">%</span>
                </div>
              </div>
              <div className="col-span-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => handleToggleEnabled(ch.id)}
                  className={cn(
                    'h-7 px-2.5 rounded-md text-xs font-semibold border transition-colors cursor-pointer',
                    ch.enabled
                      ? 'bg-[#F0FDFA] border-[#99F6E4] text-[#0F766E]'
                      : 'bg-slate-100 border-slate-200 text-slate-500'
                  )}
                >
                  {ch.enabled ? 'Shown' : 'Hidden'}
                </button>
              </div>
              <div className="col-span-2 flex justify-end">
                <button
                  type="button"
                  onClick={() => handleDelete(ch.id, ch.name)}
                  aria-label={`Remove ${ch.name}`}
                  className="h-8 w-8 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 inline-flex items-center justify-center transition-colors cursor-pointer"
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
