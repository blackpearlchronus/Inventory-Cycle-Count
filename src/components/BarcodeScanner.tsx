import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  Camera,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  Loader2,
  RotateCcw,
  X,
  ZoomIn,
} from 'lucide-react';
import {
  createScannerEngine,
  decodeImageFile,
  type ScannerEngine,
  type ScannerEngineType,
} from '../utils/barcodeEngine';
import {
  detectCameraError,
  formatDisplayName,
  isInAppBrowser,
  isStandardVin,
  playScanFeedback,
  ScanConsensus,
  validateScannedCode,
  verifyVinCheckDigit,
  type CameraErrorInfo,
} from '../utils/vinScanner';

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

/** Target ~13 decode attempts per second (between 10 and 15/sec), never overlapping. */
const TARGET_SCAN_INTERVAL_MS = 75;
const INVALID_FEEDBACK_COOLDOWN_MS = 1600;
const DUPLICATE_CODE_COOLDOWN_MS = 1500;

interface BarcodeScannerProps {
  active: boolean;
  autoRecord: boolean;
  onAutoRecordChange: (next: boolean) => void;
  onDetected: (vin: string, meta: { format?: string; checkDigitValid: boolean; isStandard: boolean }) => void;
  onError: (message: string) => void;
  onClose: () => void;
}

/**
 * Maps the visible scan box overlay onto the full-resolution camera frame,
 * accounting for CSS `object-cover` scaling and centering.
 * Never downscales the cropped image so thin 1D barcode bars stay sharp.
 */
function cropScanBoxFullRes(
  video: HTMLVideoElement,
  scanBox: HTMLElement,
  canvas: HTMLCanvasElement,
): boolean {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return false;

  const videoRect = video.getBoundingClientRect();
  const boxRect = scanBox.getBoundingClientRect();
  if (!videoRect.width || !videoRect.height || !boxRect.width || !boxRect.height) {
    return false;
  }

  // `object-cover` scales the video uniformly to cover videoRect and crops centered overflow.
  const coverScale = Math.max(videoRect.width / vw, videoRect.height / vh);
  const renderedW = vw * coverScale;
  const renderedH = vh * coverScale;
  const offsetX = (renderedW - videoRect.width) / 2;
  const offsetY = (renderedH - videoRect.height) / 2;

  const relLeft = boxRect.left - videoRect.left;
  const relTop = boxRect.top - videoRect.top;

  let sx = Math.floor((relLeft + offsetX) / coverScale);
  let sy = Math.floor((relTop + offsetY) / coverScale);
  let sw = Math.ceil(boxRect.width / coverScale);
  let sh = Math.ceil(boxRect.height / coverScale);

  // Clamp cleanly within camera frame bounds
  if (sx < 0) {
    sw += sx;
    sx = 0;
  }
  if (sy < 0) {
    sh += sy;
    sy = 0;
  }
  sw = Math.min(sw, vw - sx);
  sh = Math.min(sh, vh - sy);

  if (sw < 16 || sh < 16) return false;

  // Draw at 1:1 full camera resolution — NO downscaling
  if (canvas.width !== sw || canvas.height !== sh) {
    canvas.width = sw;
    canvas.height = sh;
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
  return true;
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
  const scanBoxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const loopTimerRef = useRef<number | null>(null);
  const invalidTimerRef = useRef<number | null>(null);
  const activeRunRef = useRef(0);
  const engineRef = useRef<ScannerEngine | null>(null);
  const acceptedInSessionRef = useRef(false);
  const lastAcceptedRef = useRef<{ value: string; at: number } | null>(null);
  const lastInvalidAtRef = useRef(0);

  const onDetectedRef = useRef(onDetected);
  const onErrorRef = useRef(onError);
  const onCloseRef = useRef(onClose);
  const autoRecordRef = useRef(autoRecord);

  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number; step: number } | null>(null);
  const [zoomValue, setZoomValue] = useState(1);
  const [candidate, setCandidate] = useState('');
  const [invalidMessage, setInvalidMessage] = useState('');
  const [engineLabel, setEngineLabel] = useState<ScannerEngineType | ''>('');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<CameraErrorInfo | null>(null);
  const [pausedByBackground, setPausedByBackground] = useState(false);
  const [decodingPhoto, setDecodingPhoto] = useState(false);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    onDetectedRef.current = onDetected;
    onErrorRef.current = onError;
    onCloseRef.current = onClose;
    autoRecordRef.current = autoRecord;
  }, [onDetected, onError, onClose, autoRecord]);

  const stopMedia = useCallback(() => {
    if (loopTimerRef.current !== null) {
      window.clearTimeout(loopTimerRef.current);
      loopTimerRef.current = null;
    }
    if (invalidTimerRef.current !== null) {
      window.clearTimeout(invalidTimerRef.current);
      invalidTimerRef.current = null;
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
    setCameraReady(false);
  }, []);

  const showInvalidMessage = useCallback((message: string) => {
    setCandidate('');
    setInvalidMessage(message);
    const now = Date.now();
    if (now - lastInvalidAtRef.current > INVALID_FEEDBACK_COOLDOWN_MS) {
      lastInvalidAtRef.current = now;
      playScanFeedback('bad');
    }
    if (invalidTimerRef.current !== null) {
      window.clearTimeout(invalidTimerRef.current);
    }
    invalidTimerRef.current = window.setTimeout(() => {
      setInvalidMessage('');
      invalidTimerRef.current = null;
    }, 3500);
  }, []);

  const acceptDetectedCode = useCallback(
    (value: string, format?: string) => {
      if (acceptedInSessionRef.current) return false;
      const now = Date.now();
      if (
        lastAcceptedRef.current &&
        lastAcceptedRef.current.value === value &&
        now - lastAcceptedRef.current.at < DUPLICATE_CODE_COOLDOWN_MS
      ) {
        return false;
      }

      acceptedInSessionRef.current = true;
      lastAcceptedRef.current = { value, at: now };

      const validCheckDigit = verifyVinCheckDigit(value);
      const standard = isStandardVin(value);

      if (!autoRecordRef.current) {
        playScanFeedback('ok');
      }

      activeRunRef.current += 1;
      stopMedia();
      onDetectedRef.current(value, {
        format: formatDisplayName(format) || format,
        checkDigitValid: validCheckDigit,
        isStandard: standard,
      });
      return true;
    },
    [stopMedia],
  );

  // Lock page scroll and allow Escape to close modal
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

  // Stop the camera whenever the app goes to background or the page is hidden
  useEffect(() => {
    if (!active) return;

    const pauseForBackground = () => {
      activeRunRef.current += 1;
      stopMedia();
      setPausedByBackground(true);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        pauseForBackground();
      }
    };

    const handlePageHide = () => {
      pauseForBackground();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [active, stopMedia]);

  // Main camera & decode loop lifecycle
  useEffect(() => {
    if (!active) {
      setCameraError(null);
      setInvalidMessage('');
      setPausedByBackground(false);
      setEngineLabel('');
      return;
    }

    const runId = activeRunRef.current + 1;
    activeRunRef.current = runId;
    acceptedInSessionRef.current = false;
    let cancelled = false;
    const consensus = new ScanConsensus(2, 1600);

    setCameraError(null);
    setInvalidMessage('');
    setPausedByBackground(false);

    const isStale = () => cancelled || activeRunRef.current !== runId;

    const startScanner = async () => {
      // Pre-flight environment checks with clear user-facing errors
      if (isInAppBrowser()) {
        const info: CameraErrorInfo = {
          kind: 'in_app',
          title: 'Unsupported in-app browser',
          message:
            'This in-app browser (such as Messenger, Facebook, Instagram, or TikTok) blocks reliable camera scanning. Open in Chrome or Safari, or use Scan from photo below.',
          canRetry: false,
        };
        setCameraError(info);
        onErrorRef.current(info.message);
        return;
      }

      if (typeof window !== 'undefined' && !window.isSecureContext) {
        const info: CameraErrorInfo = {
          kind: 'insecure',
          title: 'HTTPS required for camera',
          message:
            'Phone cameras only work over a secure HTTPS connection. Open the app via HTTPS, or use Scan from photo below.',
          canRetry: false,
        };
        setCameraError(info);
        onErrorRef.current(info.message);
        return;
      }

      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        const info: CameraErrorInfo = {
          kind: 'unsupported',
          title: 'Camera not supported',
          message:
            'This browser does not support camera scanning. Open in Chrome or Safari, use Scan from photo, or type the VIN manually.',
          canRetry: false,
        };
        setCameraError(info);
        onErrorRef.current(info.message);
        return;
      }

      try {
        // Initialize engine & camera stream in parallel for faster opening
        const [engine, stream] = await Promise.all([
          engineRef.current ?? createScannerEngine(),
          navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            },
          }),
        ]);

        if (isStale()) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        engineRef.current = engine;
        setEngineLabel(engine.type);
        streamRef.current = stream;

        const videoTrack = stream.getVideoTracks()[0] ?? null;
        trackRef.current = videoTrack;

        // Continuous autofocus & hardware capability detection (torch + zoom)
        if (videoTrack) {
          const caps = (videoTrack.getCapabilities?.() ?? {}) as ExtendedTrackCapabilities;
          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            try {
              await videoTrack.applyConstraints({
                advanced: [{ focusMode: 'continuous' } as ExtendedTrackConstraintSet],
              });
            } catch {
              // ignore unsupported focusMode constraint
            }
          }
          setTorchSupported(Boolean(caps.torch));
          if (caps.zoom && typeof caps.zoom.max === 'number' && caps.zoom.max > caps.zoom.min) {
            const initialZoom = Math.min(caps.zoom.max, Math.max(caps.zoom.min, 1));
            setZoomRange({
              min: caps.zoom.min,
              max: caps.zoom.max,
              step: caps.zoom.step || 0.1,
            });
            setZoomValue(initialZoom);
          } else {
            setZoomRange(null);
          }
        }

        if (isStale()) {
          stopMedia();
          return;
        }

        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas) return;

        video.srcObject = stream;
        await video.play();

        if (isStale()) {
          stopMedia();
          return;
        }

        setCameraReady(true);

        // Non-overlapping continuous decode loop (~13 attempts/sec max)
        const scanTick = async () => {
          if (isStale() || acceptedInSessionRef.current) return;

          const startTime = performance.now();
          const scanBox = scanBoxRef.current;

          if (
            scanBox &&
            video.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA &&
            cropScanBoxFullRes(video, scanBox, canvas)
          ) {
            try {
              const results = await engine.decodeCanvas(canvas);
              if (isStale() || acceptedInSessionRef.current) return;

              if (results.length > 0) {
                let firstInvalidMessage = '';

                for (const code of results) {
                  const validation = validateScannedCode(code.rawValue);
                  if (!validation.ok) {
                    if (!firstInvalidMessage) firstInvalidMessage = validation.message;
                    continue;
                  }

                  const format = code.format ?? code.rawFormat;
                  const check = consensus.push(validation.value, format);

                  if (check.confirmed) {
                    if (acceptDetectedCode(validation.value, format)) {
                      return;
                    }
                  } else {
                    setInvalidMessage('');
                    setCandidate(validation.value);
                  }
                  break;
                }

                if (firstInvalidMessage && !acceptedInSessionRef.current) {
                  consensus.reset();
                  showInvalidMessage(firstInvalidMessage);
                }
              }
            } catch {
              // Ignore transient single-frame decode errors and continue scanning
            }
          }

          if (isStale() || acceptedInSessionRef.current) return;
          const elapsed = performance.now() - startTime;
          const delay = Math.max(0, TARGET_SCAN_INTERVAL_MS - elapsed);
          loopTimerRef.current = window.setTimeout(() => {
            void scanTick();
          }, delay);
        };

        loopTimerRef.current = window.setTimeout(() => {
          void scanTick();
        }, TARGET_SCAN_INTERVAL_MS);
      } catch (err) {
        if (isStale()) return;
        stopMedia();
        const info = detectCameraError(err);
        setCameraError(info);
        onErrorRef.current(info.message);
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      activeRunRef.current += 1;
      stopMedia();
    };
  }, [active, retryToken, stopMedia, acceptDetectedCode, showInvalidMessage]);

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

  const handleRetryCamera = () => {
    setCameraError(null);
    setPausedByBackground(false);
    setInvalidMessage('');
    setRetryToken((n) => n + 1);
  };

  const handlePhotoUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handlePhotoSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setDecodingPhoto(true);
    setInvalidMessage('');
    try {
      const results = engineRef.current
        ? await engineRef.current.decodeFile(file)
        : await decodeImageFile(file);

      if (results.length === 0) {
        showInvalidMessage('No barcode or QR code found in that photo. Try a clearer, closer shot.');
        return;
      }

      for (const code of results) {
        const validation = validateScannedCode(code.rawValue);
        if (validation.ok) {
          acceptDetectedCode(validation.value, code.format ?? code.rawFormat);
          return;
        }
      }

      const firstInvalid = validateScannedCode(results[0].rawValue);
      if (!firstInvalid.ok) {
        showInvalidMessage(firstInvalid.message);
      }
    } catch {
      showInvalidMessage('Could not read that image. Try another photo or type the VIN manually.');
    } finally {
      setDecodingPhoto(false);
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
        {/* Hidden file input for Scan from photo fallback */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handlePhotoSelected}
          className="hidden"
          aria-hidden="true"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-slate-900 border-b border-slate-800 text-xs text-slate-200 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h2 id="barcode-scanner-title" className="text-sm font-semibold text-white whitespace-nowrap">
              Scan Barcode or QR Code
            </h2>
            {engineLabel && !cameraError && (
              <span className="hidden sm:inline text-slate-400 whitespace-nowrap">
                {engineLabel === 'native' ? 'Native engine' : 'ZXing WASM engine'}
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

          {/* Error overlay */}
          {cameraError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center bg-slate-950/95">
              <AlertTriangle className="w-8 h-8 text-amber-400" />
              <div className="space-y-1 max-w-md">
                <p className="text-sm font-semibold text-white">{cameraError.title}</p>
                <p className="text-xs text-slate-300 leading-relaxed">{cameraError.message}</p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                {cameraError.canRetry && (
                  <button
                    type="button"
                    onClick={handleRetryCamera}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry camera
                  </button>
                )}
                <button
                  type="button"
                  onClick={handlePhotoUploadClick}
                  disabled={decodingPhoto}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium transition-colors disabled:opacity-60"
                >
                  {decodingPhoto ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ImagePlus className="w-3.5 h-3.5" />
                  )}
                  Scan from photo
                </button>
              </div>
            </div>
          )}

          {/* Paused when app went to background */}
          {!cameraError && pausedByBackground && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center bg-slate-950/95">
              <Camera className="w-8 h-8 text-slate-400" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-white">Camera paused</p>
                <p className="text-xs text-slate-400">
                  The camera was stopped when the app moved to the background.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRetryCamera}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors"
              >
                <Camera className="w-3.5 h-3.5" />
                Resume camera
              </button>
            </div>
          )}

          {/* Starting loader */}
          {!cameraError && !pausedByBackground && !cameraReady && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/90 text-slate-300 text-xs">
              <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
              <span>Starting camera…</span>
            </div>
          )}

          {/* Wide scan box sized for both 1D barcodes and square QR / Data Matrix codes */}
          {!cameraError && !pausedByBackground && cameraReady && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                ref={scanBoxRef}
                className="relative w-[92%] max-w-[520px] h-[68%] max-h-[270px] rounded-xl ring-[9999px] ring-black/45 border border-white/70"
              >
                <span className="absolute -top-px -left-px w-6 h-6 border-t-2 border-l-2 border-blue-400 rounded-tl-lg" />
                <span className="absolute -top-px -right-px w-6 h-6 border-t-2 border-r-2 border-blue-400 rounded-tr-lg" />
                <span className="absolute -bottom-px -left-px w-6 h-6 border-b-2 border-l-2 border-blue-400 rounded-bl-lg" />
                <span className="absolute -bottom-px -right-px w-6 h-6 border-b-2 border-r-2 border-blue-400 rounded-br-lg" />
                <div className="absolute left-3 right-3 top-1/2 -translate-y-1/2 h-px bg-blue-400/75" />
              </div>
            </div>
          )}

          {invalidMessage && (
            <div
              role="alert"
              className="pointer-events-none absolute bottom-3 left-3 right-3 mx-auto max-w-md px-3 py-2 rounded-lg bg-red-950/90 border border-red-500/60 text-red-100 text-xs text-center shadow-lg"
            >
              {invalidMessage}
            </div>
          )}

          {!invalidMessage && candidate && (
            <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-lg bg-black/80 text-white font-mono text-xs tracking-wider whitespace-nowrap">
              Verifying: {candidate}
            </div>
          )}
        </div>

        {zoomRange && !cameraError && !pausedByBackground && (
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

        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 bg-slate-900 border-t border-slate-800 text-xs shrink-0">
          <span className="text-slate-400">
            Align 1D barcode or QR code inside the frame
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handlePhotoUploadClick}
              disabled={decodingPhoto}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 font-medium transition-colors whitespace-nowrap disabled:opacity-60"
            >
              {decodingPhoto ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ImagePlus className="w-3.5 h-3.5" />
              )}
              <span>Scan from photo</span>
            </button>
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
    </div>
  );
}
