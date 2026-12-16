import { useEffect, useState } from 'react';
import { doc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './firebase';

export interface OtaChannelConfig {
  id: string;
  name: string;
  sourceLabel: string;
  defaultCommissionPct: number;
  enabled: boolean;
}

export const DEFAULT_OTA_CHANNELS: OtaChannelConfig[] = [
  {
    id: 'viator',
    name: 'Viator',
    sourceLabel: 'OTA - Viator',
    defaultCommissionPct: 20,
    enabled: true,
  },
  {
    id: 'klook',
    name: 'Klook',
    sourceLabel: 'OTA - Klook',
    defaultCommissionPct: 18,
    enabled: true,
  },
  {
    id: 'getyourguide',
    name: 'GetYourGuide',
    sourceLabel: 'OTA - GetYourGuide',
    defaultCommissionPct: 22,
    enabled: true,
  },
  {
    id: 'tripcom',
    name: 'Trip.com',
    sourceLabel: 'OTA - Trip.com',
    defaultCommissionPct: 15,
    enabled: true,
  },
  {
    id: 'airbnb',
    name: 'Airbnb',
    sourceLabel: 'OTA - Airbnb',
    defaultCommissionPct: 20,
    enabled: true,
  },
  {
    id: 'traveloka',
    name: 'Traveloka',
    sourceLabel: 'OTA - Traveloka',
    defaultCommissionPct: 15,
    enabled: true,
  },
];

export function buildOtaSourceLabel(rawName: string): string {
  const clean = rawName
    .trim()
    .replace(/^ota\s*[-:]\s*/i, '')
    .trim();
  return clean ? `OTA - ${clean}` : 'OTA - Custom';
}

export function buildOtaId(rawName: string): string {
  return (
    rawName
      .trim()
      .toLowerCase()
      .replace(/^ota\s*[-:]\s*/i, '')
      .replace(/[^a-z0-9]+/g, '') || `ota_${Date.now().toString(36)}`
  );
}

export function normalizeOtaChannels(rawList?: unknown): OtaChannelConfig[] {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return DEFAULT_OTA_CHANNELS;
  }

  const seen = new Set<string>();
  const result: OtaChannelConfig[] = [];

  rawList.forEach((item: any) => {
    const rawName = String(item?.name || '').trim();
    if (!rawName) return;
    const id = String(item?.id || buildOtaId(rawName));
    const key = id.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);

    result.push({
      id,
      name: rawName.replace(/^ota\s*[-:]\s*/i, '').trim() || rawName,
      sourceLabel: item?.sourceLabel
        ? buildOtaSourceLabel(String(item.sourceLabel))
        : buildOtaSourceLabel(rawName),
      defaultCommissionPct: Math.max(
        0,
        Math.min(100, Number(item?.defaultCommissionPct ?? 15) || 0)
      ),
      enabled: item?.enabled !== false,
    });
  });

  return result.length > 0 ? result : DEFAULT_OTA_CHANNELS;
}

export async function saveOtaChannelsToSettings(
  channels: OtaChannelConfig[]
): Promise<OtaChannelConfig[]> {
  const normalized = normalizeOtaChannels(channels);
  await setDoc(
    doc(db, 'settings', 'general'),
    {
      otaChannels: normalized,
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
  return normalized;
}

export function useOtaChannels() {
  const [channels, setChannels] = useState<OtaChannelConfig[]>(DEFAULT_OTA_CHANNELS);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const unsub = onSnapshot(
      doc(db, 'settings', 'general'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as { otaChannels?: unknown };
          setChannels(normalizeOtaChannels(data?.otaChannels));
        } else {
          setChannels(DEFAULT_OTA_CHANNELS);
        }
        setLoading(false);
      },
      () => {
        setChannels(DEFAULT_OTA_CHANNELS);
        setLoading(false);
      }
    );
    return () => unsub();
  }, []);

  const activeChannels = channels.filter((c) => c.enabled);

  return {
    channels,
    activeChannels: activeChannels.length > 0 ? activeChannels : channels,
    loading,
  };
}
