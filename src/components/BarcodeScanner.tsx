import { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { Flashlight, FlashlightOff, Loader2, X, ZoomIn } from 'lucide-react';
import {
  cleanScannedVin,
  isStandardVin,
  playScanFeedback,
  ScanConsensus,
  verifyVinCheckDigit,
} from '../utils/vinScanner';

interface NativeBarcodeDetector {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue: string; format?: string }>>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats?: () => Promise<string[]>;
}

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  zoom?: { min: number; max: number; step: number };
  focusMode?: string[];
}

interface ExtendedTrackConstraintSet extends MediaTrackConstraintSet {
  torch?: boolean;
  zoom?: number;
  focusMode?: string;
}

const NATIVE_VIN_FORMATS = ['code_128', 'code_39', 'code_93', 'qr_code', 'data_matrix', 'pdf417', 'itf'];
const ZXING_VIN_FORMATS = [
  BarcodeFormat.CODE_128,
  BarcodeFormat.CODE_39,
  BarcodeFormat.CODE_93,
  BarcodeFormat.QR_CODE,
  BarcodeFormat.DATA_MATRIX,
  BarcodeFormat.PDF_417,
  BarcodeFormat.ITF,
];

interface BarcodeScannerProps {
  active: boolean;
  autoRecord: boolean;
  onAutoRecordChange: (next: boolean) => void;
  onDetected: (vin: string, meta: { format?: string; checkDigitValid: boolean; isStandard: boolean }) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

export function BarcodeScanner({
  active,
  autoRecord,
  onAutoRecordChange,
  onDetected,
  onError,
  onClose,
}: BarcodeScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const rafRef = useRef<number | null>(null);
  const zxingTimerRef = useRef<number | null>(null);
  const activeRunRef = useRef(0);
  const onDetectedRef = useRef(onDetected);
  const onErrorRef = useRef(onError);
  const onCloseRef = useRef(onClose);
  const autoRecordRef = useRef(autoRecord);

  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number; step: number } | null>(null);
  const [zoomValue, setZoomValue] = useState(1);
  const [candidate, setCandidate] = useState('');
  const [engineLabel, setEngineLabel] = useState<'native' | 'zxing' | ''>('');
  const [cameraReady, setCameraReady] = useState(false);

  useEffect(() => {
    onDetectedRef.current = onDetected;
    onErrorRef.current = onError;
    onCloseRef.current = onClose;
    autoRecordRef.current = autoRecord;
  }, [onDetected, onError, onClose, autoRecord]);

  useEffect(() => {
    if (!active) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;

    const runId = activeRunRef.current + 1;
    activeRunRef.current = runId;
    let cancelled = false;
    const consensus = new ScanConsensus(2, 1600);

    const stopAll = () => {
      cancelled = true;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (zxingTimerRef.current !== null) {
        window.clearTimeout(zxingTimerRef.current);
        zxingTimerRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      trackRef.current = null;
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setTorchOn(false);
      setTorchSupported(false);
      setZoomRange(null);
      setCandidate('');
      setEngineLabel('');
      setCameraReady(false);
    };

    const handleRawCode = (raw: string, format?: string): boolean => {
      const cleaned = cleanScannedVin(raw);
      if (cleaned.length < 5) return false;

      const check = consensus.push(cleaned);
      setCandidate(cleaned);

      if (!check.confirmed) return false;

      const validCheckDigit = verifyVinCheckDigit(cleaned);
      const standard = isStandardVin(cleaned);
      if (!autoRecordRef.current) {
        playScanFeedback('ok');
      }
      stopAll();
      onDetectedRef.current(cleaned, {
        format,
        checkDigitValid: validCheckDigit,
        isStandard: standard,
      });
      return true;
    };

    const drawCenterRoi = (video: HTMLVideoElement, canvas: HTMLCanvasElement): boolean => {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return false;

      // Focus on central horizontal band where VIN barcodes are aligned —
      // cuts pixel area by ~65% for much faster decoding and fewer false hits.
      const cropW = Math.round(vw * 0.9);
      const cropH = Math.round(vh * 0.42);
      const sx = Math.round((vw - cropW) / 2);
      const sy = Math.round((vh - cropH) / 2);

      // Cap canvas width at 1000px for consistent sub-40ms frame decode latency
      const scale = Math.min(1, 1000 / cropW);
      const dw = Math.round(cropW * scale);
      const dh = Math.round(cropH * scale);

      if (canvas.width !== dw || canvas.height !== dh) {
        canvas.width = dw;
        canvas.height = dh;
      }

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return false;
      ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, dw, dh);
      return true;
    };

    const startScanner = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920, min: 640 },
            height: { ideal: 1080, min: 480 },
          },
        });

        if (cancelled || activeRunRef.current !== runId) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const videoTrack = stream.getVideoTracks()[0] ?? null;
        trackRef.current = videoTrack;

        // Apply continuous autofocus and inspect torch/zoom hardware capabilities
        if (videoTrack) {
          const caps = (videoTrack.getCapabilities?.() ?? {}) as ExtendedTrackCapabilities;
          if (caps.focusMode?.includes('continuous')) {
            try {
              await videoTrack.applyConstraints({
                advanced: [{ focusMode: 'continuous' } as ExtendedTrackConstraintSet],
              });
            } catch {
              // ignore unsupported focus constraint
            }
          }
          setTorchSupported(Boolean(caps.torch));
          if (caps.zoom && caps.zoom.max > caps.zoom.min) {
            const initialZoom = Math.min(caps.zoom.max, Math.max(caps.zoom.min, 1));
            setZoomRange({
              min: caps.zoom.min,
              max: caps.zoom.max,
              step: caps.zoom.step || 0.1,
            });
            setZoomValue(initialZoom);
          }
        }

        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas) return;

        video.srcObject = stream;
        await video.play();

        if (cancelled || activeRunRef.current !== runId) return;
        setCameraReady(true);

        // Try native hardware-accelerated BarcodeDetector first
        const NativeCtor = (window as unknown as { BarcodeDetector?: NativeBarcodeDetectorCtor }).BarcodeDetector;
        let nativeDetector: NativeBarcodeDetector | null = null;

        if (NativeCtor) {
          try {
            let formats = NATIVE_VIN_FORMATS;
            if (typeof NativeCtor.getSupportedFormats === 'function') {
              const supported = await NativeCtor.getSupportedFormats();
              const filtered = NATIVE_VIN_FORMATS.filter((f) => supported.includes(f));
              if (filtered.length > 0) formats = filtered;
            }
            nativeDetector = new NativeCtor({ formats });
          } catch {
            nativeDetector = null;
          }
        }

        if (nativeDetector) {
          setEngineLabel('native');
          let detecting = false;

          const tickNative = () => {
            if (cancelled || activeRunRef.current !== runId) return;
            if (!detecting && video.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA) {
              if (drawCenterRoi(video, canvas)) {
                detecting = true;
                nativeDetector!
                  .detect(canvas)
                  .then((codes) => {
                    if (cancelled || activeRunRef.current !== runId) return;
                    for (const code of codes) {
                      if (code.rawValue && handleRawCode(code.rawValue, code.format)) {
                        return;
                      }
                    }
                  })
                  .catch(() => {
                    // ignore transient frame errors
                  })
                  .finally(() => {
                    detecting = false;
                  });
              }
            }
            rafRef.current = requestAnimationFrame(tickNative);
          };

          rafRef.current = requestAnimationFrame(tickNative);
          return;
        }

        // Cross-browser high-accuracy ZXing fallback restricted to VIN formats + TRY_HARDER
        setEngineLabel('zxing');
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, ZXING_VIN_FORMATS);
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints);

        const tickZxing = () => {
          if (cancelled || activeRunRef.current !== runId) return;
          if (video.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA && drawCenterRoi(video, canvas)) {
            try {
              const result = reader.decodeFromCanvas(canvas);
              const text = result.getText();
              if (text && handleRawCode(text, String(result.getBarcodeFormat()))) {
                return;
              }
            } catch {
              // NotFoundException on frames without a readable barcode is expected
            }
          }
          zxingTimerRef.current = window.setTimeout(tickZxing, 70);
        };

        tickZxing();
      } catch {
        stopAll();
        onErrorRef.current('Camera access denied or unavailable. Allow camera permission or use a handheld scanner.');
        onCloseRef.current();
      }
    };

    void startScanner();

    return () => {
      stopAll();
    };
  }, [active]);

  const toggleTorch = async () => {
    const track = trackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as ExtendedTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // ignore if device denies torch change
    }
  };

  const handleZoomChange = async (value: number) => {
    setZoomValue(value);
    const track = trackRef.current;
    if (!track || !zoomRange) return;
    try {
      await track.applyConstraints({
        advanced: [{ zoom: value } as ExtendedTrackConstraintSet],
      });
    } catch {
      // ignore unsupported zoom update
    }
  };

  if (!active) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6 bg-slate-950/75 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="barcode-scanner-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-slate-700/80 overflow-hidden bg-slate-950 shadow-2xl flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-slate-900 border-b border-slate-800 text-xs text-slate-200 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h2 id="barcode-scanner-title" className="text-sm font-semibold text-white whitespace-nowrap">
              Scan VIN Barcode
            </h2>
            {engineLabel && (
              <span className="hidden sm:inline text-slate-400 whitespace-nowrap">
                {engineLabel === 'native' ? 'Fast native scan' : 'Universal scan'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer whitespace-nowrap select-none">
              <input
                type="checkbox"
                checked={autoRecord}
                onChange={(e) => onAutoRecordChange(e.target.checked)}
                className="w-4 h-4 accent-blue-500 rounded"
              />
              <span>Auto-record</span>
            </label>

            {torchSupported && (
              <button
                type="button"
                onClick={toggleTorch}
                aria-label={torchOn ? 'Turn flashlight off' : 'Turn flashlight on'}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                  torchOn
                    ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                    : 'border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700'
                }`}
              >
                {torchOn ? <FlashlightOff className="w-3.5 h-3.5" /> : <Flashlight className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{torchOn ? 'Light on' : 'Light'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="Close camera scanner"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="relative w-full aspect-[4/3] sm:aspect-[16/9] max-h-[65vh] bg-black overflow-hidden">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className="w-full h-full object-cover"
          />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

          {!cameraReady && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/90 text-slate-300 text-xs">
              <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
              <span>Starting camera…</span>
            </div>
          )}

          {/* Subtle dim mask around the center crop zone matching drawCenterRoi (90% x 42%) */}
          {cameraReady && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="relative w-[90%] h-[42%] rounded-lg ring-[9999px] ring-black/45 border border-white/70">
                <span className="absolute -top-px -left-px w-6 h-6 border-t-2 border-l-2 border-blue-400 rounded-tl-md" />
                <span className="absolute -top-px -right-px w-6 h-6 border-t-2 border-r-2 border-blue-400 rounded-tr-md" />
                <span className="absolute -bottom-px -left-px w-6 h-6 border-b-2 border-l-2 border-blue-400 rounded-bl-md" />
                <span className="absolute -bottom-px -right-px w-6 h-6 border-b-2 border-r-2 border-blue-400 rounded-br-md" />
                <div className="absolute left-3 right-3 top-1/2 -translate-y-1/2 h-px bg-blue-400/75" />
              </div>
            </div>
          )}

          {candidate && (
            <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg bg-black/80 text-white font-mono text-xs tracking-wider whitespace-nowrap">
              Verifying: {candidate}
            </div>
          )}
        </div>

        {zoomRange && (
          <div className="flex items-center gap-3 px-4 py-2.5 bg-slate-900 border-t border-slate-800 text-xs text-slate-300 shrink-0">
            <ZoomIn className="w-4 h-4 text-slate-400 shrink-0" />
            <input
              type="range"
              aria-label="Camera zoom"
              min={zoomRange.min}
              max={zoomRange.max}
              step={zoomRange.step}
              value={zoomValue}
              onChange={(e) => handleZoomChange(Number(e.target.value))}
              className="flex-1 accent-blue-500"
            />
            <span className="font-mono tabular-nums w-9 text-right">{zoomValue.toFixed(1)}x</span>
          </div>
        )}

        <div className="flex items-center justify-between gap-3 px-4 py-3 bg-slate-900 border-t border-slate-800 text-xs shrink-0">
          <span className="text-slate-400">
            Align barcode inside the blue frame
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 font-medium transition-colors whitespace-nowrap"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
