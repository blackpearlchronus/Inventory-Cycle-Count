import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Camera,
  CameraOff,
  CheckCircle2,
  AlertTriangle,
  ScanLine,
  CornerDownLeft,
  Trash2,
} from 'lucide-react';
import {
  canScan,
  getChecklistForType,
  LOCATIONS,
  normalizeChecklistType,
  type LocationCode,
  type RefRecord,
  type ScanRecord,
  type StickyScanFields,
  type UnitCatalog,
  type UserProfile,
} from '../types';
import type { AddScanInput, AddScanResult } from '../hooks/useInventoryStore';
import { formatDateTime, normalizeVin } from '../utils/inventory';
import { playScanFeedback, unlockScanAudio } from '../utils/vinScanner';
import { BarcodeScanner } from './BarcodeScanner';

const AUTO_RECORD_KEY = 'vin-cycle-count-autorecord-v1';

function loadAutoRecord(): boolean {
  try {
    return localStorage.getItem(AUTO_RECORD_KEY) === 'true';
  } catch {
    return false;
  }
}

interface ScanViewProps {
  currentUser: UserProfile;
  scopedScans: ScanRecord[];
  refs: RefRecord[];
  effectiveLocationFilter: LocationCode | '';
  stickyFields: StickyScanFields;
  catalog: UnitCatalog;
  onStickyChange: (next: Partial<StickyScanFields>) => void;
  onAddScan: (input: AddScanInput) => AddScanResult;
  onOpenCatalog?: () => void;
}

type Feedback =
  | { kind: 'ok'; title: string; detail: string }
  | { kind: 'bad'; title: string; detail: string }
  | null;

export function ScanView({
  currentUser,
  scopedScans,
  refs,
  effectiveLocationFilter,
  stickyFields,
  catalog,
  onStickyChange,
  onAddScan,
  onOpenCatalog,
}: ScanViewProps) {
  const [vin, setVin] = useState('');
  const [rem, setRem] = useState('');
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [autoRecord, setAutoRecord] = useState<boolean>(loadAutoRecord);
  const [customModelMode, setCustomModelMode] = useState(false);
  const [customColorMode, setCustomColorMode] = useState(false);
  const [customTypeMode, setCustomTypeMode] = useState(false);
  const [customStatusMode, setCustomStatusMode] = useState(false);
  const [modelSource, setModelSource] = useState<'auto' | 'manual' | null>(null);
  const [colorSource, setColorSource] = useState<'auto' | 'manual' | null>(null);

  const vinInputRef = useRef<HTMLInputElement>(null);
  const manualModelEditedRef = useRef(false);
  const manualColorEditedRef = useRef(false);
  const lastChecklistKeyRef = useRef<ReturnType<typeof normalizeChecklistType>>(
    normalizeChecklistType(stickyFields.type),
  );

  const isAdmin = currentUser.role === 'admin';
  const allowScan = canScan(currentUser.role);
  const resolvedLocation: LocationCode | '' = isAdmin
    ? (stickyFields.loc || effectiveLocationFilter || currentUser.loc)
    : currentUser.loc;

  const missingAssignedLoc = !isAdmin && !currentUser.loc;

  // Build O(1) lookup map once per location instead of scanning refs on every keystroke
  const refLookupMap = useMemo(() => {
    const map = new Map<string, { model: string; color: string }>();
    if (!resolvedLocation) return map;
    for (const r of refs) {
      if (r.loc === resolvedLocation) {
        map.set(normalizeVin(r.id), { model: r.model, color: r.color });
      }
    }
    return map;
  }, [refs, resolvedLocation]);

  const checklistTypeKey = normalizeChecklistType(stickyFields.type);
  const activeChecklist = useMemo(
    () => getChecklistForType(stickyFields.type),
    [stickyFields.type],
  );

  // Clear old ticks whenever switching between SKD, CBU, or another type
  useEffect(() => {
    if (lastChecklistKeyRef.current !== checklistTypeKey) {
      lastChecklistKeyRef.current = checklistTypeKey;
      setChecks({});
    }
  }, [checklistTypeKey]);

  const applyRefLookup = (rawVin: string) => {
    const norm = normalizeVin(rawVin);
    if (!norm || !resolvedLocation) return;
    const match = refLookupMap.get(norm);
    if (!match) return;

    const patch: Partial<StickyScanFields> = {};
    if (!manualModelEditedRef.current && match.model) {
      patch.model = match.model;
      setModelSource('auto');
      if (!catalog.models.includes(match.model)) {
        setCustomModelMode(false);
      }
    }
    if (!manualColorEditedRef.current && match.color) {
      patch.color = match.color;
      setColorSource('auto');
      if (!catalog.colors.includes(match.color)) {
        setCustomColorMode(false);
      }
    }
    if (Object.keys(patch).length > 0) {
      onStickyChange(patch);
    }
  };

  // Re-run lookup whenever VIN or location reference map changes
  useEffect(() => {
    if (!vin.trim()) return;
    applyRefLookup(vin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vin, refLookupMap]);

  const modelIsCustom = Boolean(stickyFields.model) && !catalog.models.includes(stickyFields.model);
  const colorIsCustom = Boolean(stickyFields.color) && !catalog.colors.includes(stickyFields.color);

  const modelOptions =
    modelIsCustom && !customModelMode
      ? [stickyFields.model, ...catalog.models]
      : catalog.models;

  const colorOptions =
    colorIsCustom && !customColorMode
      ? [stickyFields.color, ...catalog.colors]
      : catalog.colors;

  const typeOptions =
    stickyFields.type && !catalog.types.includes(stickyFields.type) && !customTypeMode
      ? [stickyFields.type, ...catalog.types]
      : catalog.types;

  const statusOptions =
    stickyFields.status && !catalog.statuses.includes(stickyFields.status) && !customStatusMode
      ? [stickyFields.status, ...catalog.statuses]
      : catalog.statuses;

  const hasEmptyCatalogList =
    catalog.models.length === 0 ||
    catalog.colors.length === 0 ||
    catalog.types.length === 0 ||
    catalog.statuses.length === 0;

  useEffect(() => {
    vinInputRef.current?.focus();
  }, []);

  const handleAutoRecordChange = (next: boolean) => {
    setAutoRecord(next);
    try {
      localStorage.setItem(AUTO_RECORD_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  };

  const recordVin = (
    rawVin: string,
    sourceDetail?: string,
    override?: { model?: string; color?: string },
  ) => {
    if (!allowScan || missingAssignedLoc) return;

    const normalized = normalizeVin(rawVin);
    if (!resolvedLocation) {
      playScanFeedback('bad');
      setFeedback({
        kind: 'bad',
        title: 'Location required',
        detail: 'Choose a location before recording a VIN.',
      });
      return;
    }

    const finalChecks: Record<string, boolean> = {};
    for (const item of activeChecklist) {
      finalChecks[item] = checks[item] === true;
    }

    const res = onAddScan({
      vin: normalized,
      loc: resolvedLocation,
      model: override?.model ?? stickyFields.model,
      color: override?.color ?? stickyFields.color,
      type: stickyFields.type,
      status: stickyFields.status,
      checks: finalChecks,
      wh: stickyFields.wh,
      lot: stickyFields.lot,
      rem,
    });

    if (res.ok) {
      playScanFeedback('ok');
      const checkedCount = activeChecklist.filter((item) => finalChecks[item]).length;
      const details = [
        res.record.loc,
        res.record.model,
        res.record.type,
        res.record.status,
        activeChecklist.length > 0 ? `Checklist ${checkedCount}/${activeChecklist.length}` : undefined,
        res.record.wh,
        sourceDetail,
      ].filter(Boolean);
      setFeedback({
        kind: 'ok',
        title: `Recorded ${res.record.id}`,
        detail: details.join(' · '),
      });
      setVin('');
      setRem('');
      setChecks({});
    } else if (res.reason === 'duplicate') {
      playScanFeedback('bad');
      setFeedback({
        kind: 'bad',
        title: `Duplicate VIN blocked: ${res.existing.id}`,
        detail: `Already scanned by ${res.existing.by} on ${formatDateTime(res.existing.at)} (${res.existing.loc}). Attempt logged.`,
      });
    } else {
      playScanFeedback('bad');
      setFeedback({
        kind: 'bad',
        title: 'Could not record VIN',
        detail: res.message,
      });
    }

    vinInputRef.current?.focus();
  };

  const handleSubmit = (e?: FormEvent) => {
    if (e) e.preventDefault();
    recordVin(vin);
  };

  const toggleCamera = () => {
    if (!allowScan || missingAssignedLoc) return;
    if (!cameraActive) {
      unlockScanAudio();
    }
    setCameraActive((prev) => !prev);
  };

  const handleBarcodeDetected = (
    detectedVin: string,
    meta: { format?: string; checkDigitValid: boolean; isStandard: boolean },
  ) => {
    setCameraActive(false);
    const labelParts = [
      meta.checkDigitValid ? 'ISO check-digit verified' : meta.isStandard ? '17-char VIN' : undefined,
      meta.format ? meta.format.replace(/_/g, ' ') : undefined,
    ].filter(Boolean);
    const metaLabel = labelParts.join(' · ');

    const refMatch = refLookupMap.get(normalizeVin(detectedVin));
    const resolvedModel =
      !manualModelEditedRef.current && refMatch?.model ? refMatch.model : stickyFields.model;
    const resolvedColor =
      !manualColorEditedRef.current && refMatch?.color ? refMatch.color : stickyFields.color;

    if (refMatch) {
      const patch: Partial<StickyScanFields> = {};
      if (!manualModelEditedRef.current && refMatch.model) {
        patch.model = refMatch.model;
        setModelSource('auto');
      }
      if (!manualColorEditedRef.current && refMatch.color) {
        patch.color = refMatch.color;
        setColorSource('auto');
      }
      if (Object.keys(patch).length > 0) {
        onStickyChange(patch);
      }
    }

    if (autoRecord && resolvedLocation) {
      recordVin(detectedVin, metaLabel, { model: resolvedModel, color: resolvedColor });
      return;
    }

    setVin(detectedVin);
    setFeedback({
      kind: 'ok',
      title: `Captured ${detectedVin}`,
      detail: `${metaLabel ? `${metaLabel} · ` : ''}${
        resolvedLocation ? 'Press Enter or click Record VIN to save.' : 'Select a location, then record.'
      }`,
    });
    vinInputRef.current?.focus();
  };

  const clearStickyDetails = () => {
    manualModelEditedRef.current = false;
    manualColorEditedRef.current = false;
    setModelSource(null);
    setColorSource(null);
    setChecks({});
    onStickyChange({
      model: '',
      color: '',
      type: '',
      status: '',
      wh: '',
      lot: '',
    });
    vinInputRef.current?.focus();
  };

  const recentScans = [...scopedScans].sort((a, b) => b.at - a.at).slice(0, 10);

  return (
    <div className="space-y-6">
      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
              <label
                htmlFor="vin-input"
                className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100"
              >
                <ScanLine className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <span>VIN number (scan or type)</span>
              </label>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Press Enter to record immediately
              </span>
            </div>
            <div className="relative">
              <input
                ref={vinInputRef}
                id="vin-input"
                type="text"
                value={vin}
                onChange={(e) => setVin(e.target.value.toUpperCase())}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                disabled={!allowScan || missingAssignedLoc}
                placeholder="MHFBB8CD0R0104201"
                className="w-full pl-4 pr-14 sm:pr-28 py-4 font-mono text-2xl sm:text-3xl tracking-wider rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
              />
              <button
                type="button"
                onClick={toggleCamera}
                disabled={!allowScan || missingAssignedLoc}
                aria-label={cameraActive ? 'Stop camera scanner' : 'Scan VIN with camera'}
                title={cameraActive ? 'Stop camera' : 'Camera scan'}
                className={`absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex items-center justify-center gap-1.5 h-10 px-3 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap disabled:opacity-50 ${
                  cameraActive
                    ? 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#161B22] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {cameraActive ? <CameraOff className="w-4 h-4 shrink-0" /> : <Camera className="w-4 h-4 shrink-0" />}
                <span className="hidden sm:inline">{cameraActive ? 'Stop' : 'Camera'}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label htmlFor="scan-loc" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Location
              </label>
              <select
                id="scan-loc"
                value={resolvedLocation}
                onChange={(e) => onStickyChange({ loc: e.target.value as LocationCode | '' })}
                disabled={!isAdmin || !allowScan}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
              >
                {isAdmin && <option value="">Select…</option>}
                {!isAdmin && !currentUser.loc && <option value="">Unassigned</option>}
                {(isAdmin ? LOCATIONS : currentUser.loc ? [currentUser.loc] : []).map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="scan-model" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Model
              </label>
              {catalog.models.length > 0 && !customModelMode ? (
                <select
                  id="scan-model"
                  value={stickyFields.model}
                  onChange={(e) => {
                    manualModelEditedRef.current = true;
                    setModelSource('manual');
                    if (e.target.value === '__CUSTOM__') {
                      setCustomModelMode(true);
                      onStickyChange({ model: '' });
                    } else {
                      onStickyChange({ model: e.target.value });
                    }
                  }}
                  disabled={!allowScan || missingAssignedLoc}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
                >
                  <option value="">Select model…</option>
                  {modelOptions.map((m) => (
                    <option key={m} value={m}>
                      {m}{!catalog.models.includes(m) ? ' (custom)' : ''}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Other (type custom)…</option>
                </select>
              ) : (
                <div className="relative">
                  <input
                    id="scan-model"
                    type="text"
                    value={stickyFields.model}
                    onChange={(e) => {
                      manualModelEditedRef.current = true;
                      setModelSource('manual');
                      onStickyChange({ model: e.target.value });
                    }}
                    disabled={!allowScan || missingAssignedLoc}
                    placeholder={catalog.models.length === 0 ? 'Type model' : 'Custom model'}
                    className={`w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60 ${
                      customModelMode && catalog.models.length > 0 ? 'pr-12' : ''
                    }`}
                  />
                  {customModelMode && catalog.models.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCustomModelMode(false)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      List
                    </button>
                  )}
                </div>
              )}
              {modelSource === 'auto' && (
                <p className="mt-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                  Auto-filled from reference file{modelIsCustom ? ' (custom)' : ''}
                </p>
              )}
              {modelSource === 'manual' && (
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Edited manually
                </p>
              )}
            </div>

            <div>
              <label htmlFor="scan-color" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Color
              </label>
              {catalog.colors.length > 0 && !customColorMode ? (
                <select
                  id="scan-color"
                  value={stickyFields.color}
                  onChange={(e) => {
                    manualColorEditedRef.current = true;
                    setColorSource('manual');
                    if (e.target.value === '__CUSTOM__') {
                      setCustomColorMode(true);
                      onStickyChange({ color: '' });
                    } else {
                      onStickyChange({ color: e.target.value });
                    }
                  }}
                  disabled={!allowScan || missingAssignedLoc}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
                >
                  <option value="">Select color…</option>
                  {colorOptions.map((c) => (
                    <option key={c} value={c}>
                      {c}{!catalog.colors.includes(c) ? ' (custom)' : ''}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Other (type custom)…</option>
                </select>
              ) : (
                <div className="relative">
                  <input
                    id="scan-color"
                    type="text"
                    value={stickyFields.color}
                    onChange={(e) => {
                      manualColorEditedRef.current = true;
                      setColorSource('manual');
                      onStickyChange({ color: e.target.value });
                    }}
                    disabled={!allowScan || missingAssignedLoc}
                    placeholder={catalog.colors.length === 0 ? 'Type color' : 'Custom color'}
                    className={`w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60 ${
                      customColorMode && catalog.colors.length > 0 ? 'pr-12' : ''
                    }`}
                  />
                  {customColorMode && catalog.colors.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCustomColorMode(false)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      List
                    </button>
                  )}
                </div>
              )}
              {colorSource === 'auto' && (
                <p className="mt-1 text-[11px] text-emerald-700 dark:text-emerald-400">
                  Auto-filled from reference file{colorIsCustom ? ' (custom)' : ''}
                </p>
              )}
              {colorSource === 'manual' && (
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Edited manually
                </p>
              )}
            </div>

            <div>
              <label htmlFor="scan-type" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Type
              </label>
              {catalog.types.length > 0 && !customTypeMode ? (
                <select
                  id="scan-type"
                  value={stickyFields.type}
                  onChange={(e) => {
                    if (e.target.value === '__CUSTOM__') {
                      setCustomTypeMode(true);
                      onStickyChange({ type: '' });
                    } else {
                      onStickyChange({ type: e.target.value });
                    }
                  }}
                  disabled={!allowScan || missingAssignedLoc}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
                >
                  <option value="">Select type…</option>
                  {typeOptions.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Other (type custom)…</option>
                </select>
              ) : (
                <div className="relative">
                  <input
                    id="scan-type"
                    type="text"
                    value={stickyFields.type}
                    onChange={(e) => onStickyChange({ type: e.target.value })}
                    disabled={!allowScan || missingAssignedLoc}
                    placeholder={catalog.types.length === 0 ? 'Type unit type' : 'Custom type'}
                    className={`w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60 ${
                      customTypeMode && catalog.types.length > 0 ? 'pr-12' : ''
                    }`}
                  />
                  {customTypeMode && catalog.types.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCustomTypeMode(false)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      List
                    </button>
                  )}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="scan-status" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Status
              </label>
              {catalog.statuses.length > 0 && !customStatusMode ? (
                <select
                  id="scan-status"
                  value={stickyFields.status}
                  onChange={(e) => {
                    if (e.target.value === '__CUSTOM__') {
                      setCustomStatusMode(true);
                      onStickyChange({ status: '' });
                    } else {
                      onStickyChange({ status: e.target.value });
                    }
                  }}
                  disabled={!allowScan || missingAssignedLoc}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
                >
                  <option value="">Select status…</option>
                  {statusOptions.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Other (type custom)…</option>
                </select>
              ) : (
                <div className="relative">
                  <input
                    id="scan-status"
                    type="text"
                    value={stickyFields.status}
                    onChange={(e) => onStickyChange({ status: e.target.value })}
                    disabled={!allowScan || missingAssignedLoc}
                    placeholder={catalog.statuses.length === 0 ? 'Type status' : 'Custom status'}
                    className={`w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60 ${
                      customStatusMode && catalog.statuses.length > 0 ? 'pr-12' : ''
                    }`}
                  />
                  {customStatusMode && catalog.statuses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setCustomStatusMode(false)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[11px] font-medium text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      List
                    </button>
                  )}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="scan-wh" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Warehouse
              </label>
              <input
                id="scan-wh"
                type="text"
                value={stickyFields.wh}
                onChange={(e) => onStickyChange({ wh: e.target.value })}
                disabled={!allowScan || missingAssignedLoc}
                placeholder="e.g. WH-A1"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
              />
            </div>

            <div>
              <label htmlFor="scan-lot" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Lot number
              </label>
              <input
                id="scan-lot"
                type="text"
                value={stickyFields.lot}
                onChange={(e) => onStickyChange({ lot: e.target.value })}
                disabled={!allowScan || missingAssignedLoc}
                placeholder="e.g. LOT-04"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
              />
            </div>
          </div>

          {activeChecklist.length > 0 && (
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-[#0D1117] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {checklistTypeKey} Checklist{' '}
                  <span className="font-normal text-slate-500 dark:text-slate-400 tabular-nums">
                    ({activeChecklist.filter((i) => checks[i] === true).length}/{activeChecklist.length} ticked)
                  </span>
                </div>
                {Object.values(checks).some(Boolean) && (
                  <button
                    type="button"
                    onClick={() => setChecks({})}
                    className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                  >
                    Clear ticks
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {activeChecklist.map((item) => {
                  const checked = checks[item] === true;
                  return (
                    <label
                      key={item}
                      className={`flex items-center gap-3 min-h-[48px] px-3.5 py-2.5 rounded-lg border text-sm font-medium cursor-pointer select-none transition-colors ${
                        checked
                          ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 dark:border-blue-500 text-blue-900 dark:text-blue-200'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-[#161B22] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      } ${!allowScan || missingAssignedLoc ? 'opacity-60 pointer-events-none' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!allowScan || missingAssignedLoc}
                        onChange={(e) =>
                          setChecks((prev) => ({ ...prev, [item]: e.target.checked }))
                        }
                        className="w-5 h-5 accent-blue-700 dark:accent-blue-500 rounded shrink-0 cursor-pointer"
                      />
                      <span className="leading-tight">{item}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
            <div className="flex-1">
              <label htmlFor="scan-rem" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Remarks
              </label>
              <input
                id="scan-rem"
                type="text"
                value={rem}
                onChange={(e) => setRem(e.target.value)}
                disabled={!allowScan || missingAssignedLoc}
                placeholder="Optional note (clears after each scan)"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600 disabled:opacity-60"
              />
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                disabled={!allowScan || missingAssignedLoc}
                className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <CornerDownLeft className="w-4 h-4" />
                <span>Record VIN</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-slate-500 dark:text-slate-400">
            <span>
              Model, color, type, status, warehouse, and lot stay filled between scans. VIN, remarks, and checklist ticks clear.
              {isAdmin && hasEmptyCatalogList && onOpenCatalog && (
                <>
                  {' '}
                  <button
                    type="button"
                    onClick={onOpenCatalog}
                    className="font-medium text-blue-700 dark:text-blue-400 hover:underline"
                  >
                    Open unit catalog
                  </button>
                </>
              )}
            </span>
            {(stickyFields.model || stickyFields.color || stickyFields.type || stickyFields.status || stickyFields.wh || stickyFields.lot) && (
              <button
                type="button"
                onClick={clearStickyDetails}
                className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear sticky fields</span>
              </button>
            )}
          </div>
        </form>

        {missingAssignedLoc && (
          <div role="alert" className="mt-4 flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-sm">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>No location is assigned to your account. Ask an administrator to assign one.</span>
          </div>
        )}

        {feedback && (
          <div
            role={feedback.kind === 'bad' ? 'alert' : 'status'}
            className={`mt-4 flex items-start gap-2.5 p-3.5 rounded-lg text-sm ${
              feedback.kind === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
            }`}
          >
            {feedback.kind === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            )}
            <div>
              <div className="font-semibold">{feedback.title}</div>
              <div className="text-xs opacity-90 mt-0.5">{feedback.detail}</div>
            </div>
          </div>
        )}

        <BarcodeScanner
          active={cameraActive}
          autoRecord={autoRecord}
          onAutoRecordChange={handleAutoRecordChange}
          onDetected={handleBarcodeDetected}
          onError={(message) =>
            setFeedback({
              kind: 'bad',
              title: 'Camera unavailable',
              detail: message,
            })
          }
          onClose={() => setCameraActive(false)}
        />
      </section>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Recent scans
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {effectiveLocationFilter || 'All locations'} · {scopedScans.length} total recorded
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-6 whitespace-nowrap">VIN</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Model</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Color</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Type</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Warehouse</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Lot</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Location</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Scanned by</th>
                <th className="py-2.5 px-6 whitespace-nowrap text-right">Date scanned</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {recentScans.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 px-6 text-center text-sm text-slate-500 dark:text-slate-400">
                    No scans recorded yet. Scan or type a VIN above to add the first entry.
                  </td>
                </tr>
              ) : (
                recentScans.map((row) => (
                  <tr
                    key={row.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="py-2.5 px-6 font-mono text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {row.id}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {row.model || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.color || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.type || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.status || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.wh || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.lot || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.loc}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.by}
                    </td>
                    <td className="py-2.5 px-6 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap text-right tabular-nums">
                      {formatDateTime(row.at)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
