export type CanonicalBarcodeFormat =
  | 'code_128'
  | 'code_39'
  | 'qr_code'
  | 'data_matrix'
  | 'ean_13'
  | 'ean_8'
  | 'upc_a'
  | 'upc_e'
  | 'code_93'
  | 'itf';

/**
 * Supported formats in exact priority order.
 */
export const BARCODE_FORMAT_PRIORITY: readonly CanonicalBarcodeFormat[] = [
  'code_128',
  'code_39',
  'qr_code',
  'data_matrix',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_93',
  'itf',
];

const FORMAT_LABELS: Record<CanonicalBarcodeFormat, string> = {
  code_128: 'Code 128',
  code_39: 'Code 39',
  qr_code: 'QR Code',
  data_matrix: 'Data Matrix',
  ean_13: 'EAN-13',
  ean_8: 'EAN-8',
  upc_a: 'UPC-A',
  upc_e: 'UPC-E',
  code_93: 'Code 93',
  itf: 'ITF',
};

/**
 * Maps native BarcodeDetector format strings or ZXing-C++ canonical format names
 * to our unified CanonicalBarcodeFormat union.
 */
export function normalizeBarcodeFormat(rawFormat?: string): CanonicalBarcodeFormat | undefined {
  if (!rawFormat) return undefined;
  const key = rawFormat.toLowerCase().replace(/[\s_-]+/g, '');
  if (key.startsWith('code128')) return 'code_128';
  if (key.startsWith('code39')) return 'code_39';
  if (key.startsWith('qrcode') || key === 'qr' || key === 'microqrcode' || key === 'rmqrcode') {
    return 'qr_code';
  }
  if (key.startsWith('datamatrix')) return 'data_matrix';
  if (key === 'ean13') return 'ean_13';
  if (key === 'ean8') return 'ean_8';
  if (key === 'upca') return 'upc_a';
  if (key === 'upce') return 'upc_e';
  if (key.startsWith('code93')) return 'code_93';
  if (key === 'itf' || key === 'itf14') return 'itf';
  return undefined;
}

export function getFormatPriority(format?: string): number {
  const normalized = normalizeBarcodeFormat(format);
  if (!normalized) return BARCODE_FORMAT_PRIORITY.length;
  const idx = BARCODE_FORMAT_PRIORITY.indexOf(normalized);
  return idx === -1 ? BARCODE_FORMAT_PRIORITY.length : idx;
}

export function formatDisplayName(format?: string): string {
  const normalized = normalizeBarcodeFormat(format);
  if (normalized) return FORMAT_LABELS[normalized];
  return format ? format.replace(/_/g, ' ') : '';
}

export function is2DFormat(format?: string): boolean {
  const normalized = normalizeBarcodeFormat(format);
  return normalized === 'qr_code' || normalized === 'data_matrix';
}

export type ScannedCodeValidation =
  | { ok: true; value: string }
  | { ok: false; value: string; message: string };

/**
 * Strict validation for scanned codes:
 * - Trims leading/trailing whitespace and converts to uppercase ONLY.
 * - Never cuts, truncates, or auto-corrects characters (e.g. never strips leading 'I' or hyphens).
 * - Accepts 1 to 20 alphanumeric characters (A-Z, 0-9).
 */
export function validateScannedCode(raw: string): ScannedCodeValidation {
  const value = String(raw ?? '').trim().toUpperCase();
  if (!value) {
    return {
      ok: false,
      value,
      message: 'Empty barcode detected. Try aligning the code inside the frame.',
    };
  }
  if (value.length > 20) {
    const preview = `${value.slice(0, 20)}…`;
    return {
      ok: false,
      value,
      message: `Invalid code "${preview}" (${value.length} chars): must be 1–20 letters or numbers.`,
    };
  }
  if (!/^[A-Z0-9]{1,20}$/.test(value)) {
    return {
      ok: false,
      value,
      message: `Invalid code "${value}": only letters and numbers (A–Z, 0–9) are allowed.`,
    };
  }
  return { ok: true, value };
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
 * Acceptance tracker:
 * - 2D codes (QR Code, Data Matrix): accept on the first valid read.
 * - 1D barcodes: accept only after `required1DHits` (default 2) matching consecutive reads.
 */
export class ScanConsensus {
  private lastValue = '';
  private hits = 0;
  private lastTimestamp = 0;
  private readonly required1DHits: number;
  private readonly windowMs: number;

  constructor(required1DHits = 2, windowMs = 1600) {
    this.required1DHits = required1DHits;
    this.windowMs = windowMs;
  }

  push(
    value: string,
    format?: string,
    now = Date.now(),
  ): { confirmed: boolean; count: number; target: number } {
    if (is2DFormat(format)) {
      this.reset();
      return { confirmed: true, count: 1, target: 1 };
    }

    if (now - this.lastTimestamp > this.windowMs || value !== this.lastValue) {
      this.lastValue = value;
      this.hits = 1;
      this.lastTimestamp = now;
    } else {
      this.hits += 1;
      this.lastTimestamp = now;
    }

    return {
      confirmed: this.hits >= this.required1DHits,
      count: this.hits,
      target: this.required1DHits,
    };
  }

  reset(): void {
    this.lastValue = '';
    this.hits = 0;
    this.lastTimestamp = 0;
  }
}

export type CameraErrorKind =
  | 'in_app'
  | 'insecure'
  | 'unsupported'
  | 'permission'
  | 'not_found'
  | 'in_use'
  | 'unknown';

export interface CameraErrorInfo {
  kind: CameraErrorKind;
  title: string;
  message: string;
  canRetry: boolean;
}

const IN_APP_BROWSER_RE =
  /FBAN|FBAV|FB_IAB|Messenger|Instagram|Line\/|MicroMessenger|Twitter|LinkedInApp|TikTok|BytedanceWebview/i;

export function isInAppBrowser(userAgent?: string): boolean {
  const ua = userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return IN_APP_BROWSER_RE.test(ua);
}

export function detectCameraError(err: unknown): CameraErrorInfo {
  const error = err as { name?: string; message?: string } | null;
  const name = error?.name ?? '';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    if (isInAppBrowser()) {
      return {
        kind: 'in_app',
        title: 'In-app browser blocked camera',
        message: 'Open in Chrome or Safari to use live camera scanning, or use Scan from photo below.',
        canRetry: false,
      };
    }
    return {
      kind: 'permission',
      title: 'Camera permission denied',
      message: 'Allow camera access in your browser site settings, then tap Retry. You can also scan from a photo or type the VIN.',
      canRetry: true,
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return {
      kind: 'not_found',
      title: 'No camera found',
      message: 'No rear or built-in camera was detected on this device. Use Scan from photo or type the VIN manually.',
      canRetry: true,
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      kind: 'in_use',
      title: 'Camera is in use',
      message: 'Another app or browser tab is using the camera. Close it and tap Retry, or use Scan from photo.',
      canRetry: true,
    };
  }

  if (isInAppBrowser()) {
    return {
      kind: 'in_app',
      title: 'Unsupported in-app browser',
      message: 'Live camera scanning is blocked inside this app. Open in Chrome or Safari, or use Scan from photo.',
      canRetry: false,
    };
  }

  return {
    kind: 'unknown',
    title: 'Could not start camera',
    message: error?.message || 'Camera failed to initialize. Tap Retry, use Scan from photo, or type the VIN manually.',
    canRetry: true,
  };
}

let sharedAudioCtx: AudioContext | null = null;

/**
 * Unlocks Web Audio on a user gesture (required on iPhone Safari so the post-scan beep plays).
 */
export function unlockScanAudio(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
  } catch {
    // ignore audio playback restrictions
  }
}

export function playScanFeedback(kind: 'ok' | 'bad' = 'ok'): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(kind === 'ok' ? 50 : [60, 40, 60]);
    }
  } catch {
    // ignore unsupported vibration API
  }

  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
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
