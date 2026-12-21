import { normalizeVin } from './inventory';

/**
 * Cleans raw decoded barcode strings commonly found on automotive VIN labels:
 * - Uppercases and strips whitespace/control characters
 * - Strips Code 39/OEM leading 'I' prefix when followed by a 17-character VIN
 * - Keeps standard alphanumeric chassis/VIN characters only
 */
export function cleanScannedVin(raw: string): string {
  const cleaned = normalizeVin(raw).replace(/[^A-Z0-9-]/g, '');
  // Many automotive Code 39 labels encode an 18-char string starting with 'I' (import indicator)
  if (cleaned.length === 18 && cleaned.startsWith('I')) {
    const rest = cleaned.slice(1);
    if (/^[A-HJ-NPR-Z0-9]{17}$/.test(rest)) {
      return rest;
    }
  }
  return cleaned;
}

const VIN_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2];
const VIN_TRANSLITERATION: Record<string, number> = {
  A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8,
  J: 1, K: 2, L: 3, M: 4, N: 5, P: 7, R: 9,
  S: 2, T: 3, U: 4, V: 5, W: 6, X: 7, Y: 8, Z: 9,
  '0': 0, '1': 1, '2': 2, '3': 3, '4': 4,
  '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
};

export function isStandardVin(value: string): boolean {
  return /^[A-HJ-NPR-Z0-9]{17}$/.test(value);
}

export function verifyVinCheckDigit(value: string): boolean {
  if (!isStandardVin(value)) return false;
  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const mapped = VIN_TRANSLITERATION[value[i]];
    if (mapped === undefined) return false;
    sum += mapped * VIN_WEIGHTS[i];
  }
  const remainder = sum % 11;
  const expected = remainder === 10 ? 'X' : String(remainder);
  return value[8] === expected;
}

/**
 * Multi-frame consensus tracker to reject single-frame barcode misreads
 * while keeping real scans near-instant.
 */
export class ScanConsensus {
  private lastValue = '';
  private hits = 0;
  private lastTimestamp = 0;
  private readonly requiredHits: number;
  private readonly windowMs: number;

  constructor(requiredHits = 2, windowMs = 1500) {
    this.requiredHits = requiredHits;
    this.windowMs = windowMs;
  }

  push(value: string, now = Date.now()): { confirmed: boolean; count: number; target: number } {
    if (now - this.lastTimestamp > this.windowMs || value !== this.lastValue) {
      this.lastValue = value;
      this.hits = 1;
      this.lastTimestamp = now;
    } else {
      this.hits += 1;
      this.lastTimestamp = now;
    }

    // Immediate confirm on mathematically verified 17-character ISO 3779 VIN
    if (verifyVinCheckDigit(value)) {
      return { confirmed: true, count: this.requiredHits, target: this.requiredHits };
    }

    // Standard 17-char VINs without check digit (non-NA markets) still confirm in 2 quick frames
    return {
      confirmed: this.hits >= this.requiredHits,
      count: this.hits,
      target: this.requiredHits,
    };
  }

  reset(): void {
    this.lastValue = '';
    this.hits = 0;
    this.lastTimestamp = 0;
  }
}

let sharedAudioCtx: AudioContext | null = null;

export function playScanFeedback(kind: 'ok' | 'bad' = 'ok'): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(kind === 'ok' ? 50 : [60, 40, 60]);
    }
  } catch {
    // ignore unsupported vibration API
  }

  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(kind === 'ok' ? 1046 : 320, sharedAudioCtx.currentTime);
    gain.gain.setValueAtTime(0.001, sharedAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, sharedAudioCtx.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + (kind === 'ok' ? 0.11 : 0.22));
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start();
    osc.stop(sharedAudioCtx.currentTime + (kind === 'ok' ? 0.12 : 0.24));
  } catch {
    // ignore audio playback restrictions
  }
}
