/**
 * Caspla Bali Group - NFC Wristband Serial & Code Utilities
 * All packages, activity items, and points are loaded live from Firestore.
 */

export function generateGTCode(prefix: string = 'CB'): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let result = prefix;
  for (let i = 0; i < 6; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

export function generateCasplaSerial(sequenceNum?: number): string {
  const seq = sequenceNum || Math.floor(1 + Math.random() * 999);
  const serialBase = Math.floor(700000 + Math.random() * 99999);
  return `CB ${serialBase} / ${String(seq).padStart(4, '0')}`;
}

export function resolveCasplaPoints(_packageName?: string, _tourTitle?: string): number {
  return 0;
}
