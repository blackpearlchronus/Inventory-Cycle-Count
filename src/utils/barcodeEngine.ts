import {
  prepareZXingModule,
  readBarcodes,
  type ReadInputBarcodeFormat,
  type ReaderOptions,
} from 'zxing-wasm/reader';
import zxingWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import {
  BARCODE_FORMAT_PRIORITY,
  getFormatPriority,
  normalizeBarcodeFormat,
  type CanonicalBarcodeFormat,
} from './vinScanner';

interface NativeDetectedBarcode {
  rawValue?: string;
  format?: string;
}

interface NativeBarcodeDetector {
  detect: (source: ImageBitmapSource) => Promise<NativeDetectedBarcode[]>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

export interface DecodedBarcode {
  rawValue: string;
  format?: CanonicalBarcodeFormat;
  rawFormat?: string;
}

export type ScannerEngineType = 'native' | 'wasm';

export interface ScannerEngine {
  type: ScannerEngineType;
  decodeCanvas: (canvas: HTMLCanvasElement) => Promise<DecodedBarcode[]>;
  decodeFile: (file: File) => Promise<DecodedBarcode[]>;
}

const NATIVE_REQUIRED_FORMATS: readonly string[] = [...BARCODE_FORMAT_PRIORITY];

const ZXING_REQUIRED_FORMATS: ReadInputBarcodeFormat[] = [
  'Code128',
  'Code39',
  'QRCode',
  'DataMatrix',
  'EAN13',
  'EAN8',
  'UPCA',
  'UPCE',
  'Code93',
  'ITF',
];

const ZXING_LIVE_OPTIONS: ReaderOptions = {
  formats: ZXING_REQUIRED_FORMATS,
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  downscaleFactor: 2,
  downscaleThreshold: 600,
  maxNumberOfSymbols: 4,
  textMode: 'Plain',
};

const ZXING_FILE_OPTIONS: ReaderOptions = {
  formats: ZXING_REQUIRED_FORMATS,
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: true,
  downscaleFactor: 2,
  downscaleThreshold: 500,
  maxNumberOfSymbols: 8,
  textMode: 'Plain',
};

let zxingInitPromise: Promise<unknown> | null = null;

function ensureZXingReady(): Promise<unknown> {
  if (!zxingInitPromise) {
    zxingInitPromise = prepareZXingModule({
      overrides: {
        locateFile: (path: string, prefix: string) => {
          if (path.endsWith('.wasm')) return zxingWasmUrl;
          return `${prefix}${path}`;
        },
      },
      fireImmediately: true,
    }).catch((err) => {
      zxingInitPromise = null;
      throw err;
    });
  }
  return zxingInitPromise;
}

function sortByPriority(results: DecodedBarcode[]): DecodedBarcode[] {
  return [...results].sort(
    (a, b) => getFormatPriority(a.format ?? a.rawFormat) - getFormatPriority(b.format ?? b.rawFormat),
  );
}

async function tryCreateNativeDetector(): Promise<NativeBarcodeDetector | null> {
  if (typeof window === 'undefined') return null;
  const NativeCtor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor })
    .BarcodeDetector;
  if (!NativeCtor || typeof NativeCtor.getSupportedFormats !== 'function') {
    return null;
  }

  try {
    const supported = await NativeCtor.getSupportedFormats();
    const supportedSet = new Set(supported.map((f) => f.toLowerCase()));
    // Only use native BarcodeDetector when ALL 10 required formats are supported.
    const hasAllFormats = NATIVE_REQUIRED_FORMATS.every((f) => supportedSet.has(f));
    if (!hasAllFormats) {
      return null;
    }
    return new NativeCtor({ formats: [...NATIVE_REQUIRED_FORMATS] });
  } catch {
    return null;
  }
}

async function decodeCanvasWithWasm(canvas: HTMLCanvasElement): Promise<DecodedBarcode[]> {
  if (!canvas.width || !canvas.height) return [];
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const results = await readBarcodes(imageData, ZXING_LIVE_OPTIONS);
  const decoded: DecodedBarcode[] = [];
  for (const r of results) {
    if (!r.isValid || !r.text) continue;
    decoded.push({
      rawValue: r.text,
      format: normalizeBarcodeFormat(r.format),
      rawFormat: r.format,
    });
  }
  return sortByPriority(decoded);
}

async function decodeFileWithWasm(file: File): Promise<DecodedBarcode[]> {
  await ensureZXingReady();
  const results = await readBarcodes(file, ZXING_FILE_OPTIONS);
  const decoded: DecodedBarcode[] = [];
  for (const r of results) {
    if (!r.isValid || !r.text) continue;
    decoded.push({
      rawValue: r.text,
      format: normalizeBarcodeFormat(r.format),
      rawFormat: r.format,
    });
  }
  return sortByPriority(decoded);
}

/**
 * Decodes an uploaded or captured photo file using ZXing-C++ WASM (or native when passed).
 * Always works even when live camera access is unavailable or blocked.
 */
export async function decodeImageFile(
  file: File,
  nativeDetector?: NativeBarcodeDetector | null,
): Promise<DecodedBarcode[]> {
  if (nativeDetector && typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file);
      const codes = await nativeDetector.detect(bitmap);
      const decoded: DecodedBarcode[] = [];
      for (const c of codes) {
        if (!c.rawValue) continue;
        decoded.push({
          rawValue: c.rawValue,
          format: normalizeBarcodeFormat(c.format),
          rawFormat: c.format,
        });
      }
      if (decoded.length > 0) return sortByPriority(decoded);
    } catch {
      // Fall through to ZXing-C++ WASM on any native photo decode error
    } finally {
      bitmap?.close();
    }
  }
  return decodeFileWithWasm(file);
}

/**
 * Creates the fastest accurate scanner engine supported by the current browser:
 * - Native BarcodeDetector when all 10 required formats are supported.
 * - Bundled ZXing-C++ WebAssembly otherwise (including iPhone Safari & Firefox).
 */
export async function createScannerEngine(): Promise<ScannerEngine> {
  const nativeDetector = await tryCreateNativeDetector();

  if (nativeDetector) {
    return {
      type: 'native',
      decodeCanvas: async (canvas: HTMLCanvasElement) => {
        if (!canvas.width || !canvas.height) return [];
        const codes = await nativeDetector.detect(canvas);
        const decoded: DecodedBarcode[] = [];
        for (const c of codes) {
          if (!c.rawValue) continue;
          decoded.push({
            rawValue: c.rawValue,
            format: normalizeBarcodeFormat(c.format),
            rawFormat: c.format,
          });
        }
        return sortByPriority(decoded);
      },
      decodeFile: (file: File) => decodeImageFile(file, nativeDetector),
    };
  }

  await ensureZXingReady();
  return {
    type: 'wasm',
    decodeCanvas: decodeCanvasWithWasm,
    decodeFile: (file: File) => decodeFileWithWasm(file),
  };
}
