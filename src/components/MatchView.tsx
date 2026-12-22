import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Upload,
  Download,
  CheckCircle2,
  AlertTriangle,
  Search,
  Trash2,
  FileSpreadsheet,
} from 'lucide-react';
import {
  ALL_CHECKLIST_ITEMS,
  canExport,
  canUpload,
  formatChecklistValue,
  LOCATIONS,
  type LocationCode,
  type RefMeta,
  type RefRecord,
  type ScanRecord,
  type UserProfile,
} from '../types';
import {
  buildScanExportRow,
  computeMatchStats,
  downloadRefTemplate,
  exportMatchBucketToXlsx,
  formatDateTime,
  normalizeVin,
  parseExcelFile,
  SCAN_EXPORT_HEADERS,
} from '../utils/inventory';

interface MatchViewProps {
  currentUser: UserProfile;
  scopedScans: ScanRecord[];
  scopedRefs: RefRecord[];
  effectiveLocationFilter: LocationCode | '';
  refMetaByLoc: Partial<Record<LocationCode, RefMeta>>;
  onLocationChange: (loc: LocationCode | '') => void;
  onReplaceRefs: (
    loc: LocationCode,
    items: RefRecord[],
    dups: string[],
    fileName: string,
    totalRows: number,
  ) => void;
  onClearRefs: (loc: LocationCode) => void;
  onLogExport: (detail: string) => void;
}

type MatchBucket = 'unscanned' | 'unmatched' | 'matched' | 'dups';

export function MatchView({
  currentUser,
  scopedScans,
  scopedRefs,
  effectiveLocationFilter,
  refMetaByLoc,
  onLocationChange,
  onReplaceRefs,
  onClearRefs,
  onLogExport,
}: MatchViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const [uploadLoc, setUploadLoc] = useState<LocationCode | ''>(effectiveLocationFilter);

  useEffect(() => {
    setUploadLoc(effectiveLocationFilter);
  }, [effectiveLocationFilter]);
  const [pendingFile, setPendingFile] = useState<{
    name: string;
    rows: Array<Record<string, string>>;
    columns: string[];
  } | null>(null);
  const [mapVin, setMapVin] = useState('');
  const [mapModel, setMapModel] = useState('');
  const [mapColor, setMapColor] = useState('');
  const [mapLoc, setMapLoc] = useState('');
  const [uploadMsg, setUploadMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [activeBucket, setActiveBucket] = useState<MatchBucket>('unscanned');
  const [bucketQuery, setBucketQuery] = useState('');
  const [confirmClearLoc, setConfirmClearLoc] = useState<LocationCode | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const allowUpload = canUpload(currentUser.role);
  const allowExport = canExport(currentUser.role);

  const stats = useMemo(
    () => computeMatchStats(scopedScans, scopedRefs),
    [scopedScans, scopedRefs],
  );

  const refMap = useMemo(() => {
    const map = new Map<string, RefRecord>();
    for (const r of scopedRefs) map.set(r.id, r);
    return map;
  }, [scopedRefs]);

  const scanMap = useMemo(() => {
    const map = new Map<string, ScanRecord>();
    for (const s of scopedScans) map.set(s.id, s);
    return map;
  }, [scopedScans]);

  const refDuplicates = useMemo(() => {
    const out: Array<{ vin: string; loc: LocationCode }> = [];
    const targetLocs: LocationCode[] = effectiveLocationFilter ? [effectiveLocationFilter] : [...LOCATIONS];
    for (const loc of targetLocs) {
      const meta = refMetaByLoc[loc];
      if (!meta?.dups?.length) continue;
      for (const vin of meta.dups) out.push({ vin, loc });
    }
    return out;
  }, [effectiveLocationFilter, refMetaByLoc]);

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    setUploadMsg(null);
    try {
      const parsed = await parseExcelFile(file);
      if (!parsed.rows.length) {
        setUploadMsg({ kind: 'bad', text: 'The selected file is empty or contains no readable rows.' });
        return;
      }
      setPendingFile({ name: file.name, rows: parsed.rows, columns: parsed.columns });
      setMapVin(parsed.columns.find((c) => /vin/i.test(c)) ?? parsed.columns[0] ?? '');
      setMapModel(parsed.columns.find((c) => /model/i.test(c)) ?? '');
      setMapColor(parsed.columns.find((c) => /colo/i.test(c)) ?? '');
      setMapLoc(parsed.columns.find((c) => /loc/i.test(c)) ?? '');
    } catch {
      setUploadMsg({ kind: 'bad', text: 'Could not read Excel file. Upload a valid .xlsx, .xls, or .csv file.' });
    }
  };

  const handleImport = () => {
    if (!pendingFile) return;
    if (!mapVin) {
      setUploadMsg({ kind: 'bad', text: 'Select the column containing VIN numbers.' });
      return;
    }

    const useFileLocationColumn = Boolean(mapLoc);
    if (!uploadLoc && !useFileLocationColumn) {
      setUploadMsg({
        kind: 'bad',
        text: 'Select a target location or map the Location column from your file.',
      });
      return;
    }

    const validLocSet = new Set<string>(LOCATIONS);
    const grouped = new Map<
      LocationCode,
      { seen: Set<string>; dups: Set<string>; items: RefRecord[]; totalRows: number }
    >();
    let invalidLocRows = 0;

    for (const row of pendingFile.rows) {
      const vin = normalizeVin(row[mapVin]);
      if (!vin) continue;

      const rawLoc = mapLoc ? (row[mapLoc] ?? '').trim().toUpperCase() : '';
      let targetLoc: LocationCode | null = null;

      if (uploadLoc) {
        targetLoc = uploadLoc;
      } else if (rawLoc && validLocSet.has(rawLoc)) {
        targetLoc = rawLoc as LocationCode;
      } else {
        invalidLocRows += 1;
        continue;
      }

      let bucket = grouped.get(targetLoc);
      if (!bucket) {
        bucket = { seen: new Set(), dups: new Set(), items: [], totalRows: 0 };
        grouped.set(targetLoc, bucket);
      }
      bucket.totalRows += 1;

      if (bucket.seen.has(vin)) {
        bucket.dups.add(vin);
        continue;
      }
      bucket.seen.add(vin);
      bucket.items.push({
        id: vin,
        model: mapModel ? (row[mapModel] ?? '').trim() : '',
        color: mapColor ? (row[mapColor] ?? '').trim() : '',
        loc: targetLoc,
      });
    }

    if (grouped.size === 0) {
      setUploadMsg({
        kind: 'bad',
        text:
          invalidLocRows > 0
            ? `No valid rows imported. ${invalidLocRows} rows had an unrecognized Location value (expected: ${LOCATIONS.join(', ')}).`
            : 'No valid VIN rows found in the selected file.',
      });
      return;
    }

    const summaries: string[] = [];
    for (const [loc, bucket] of grouped.entries()) {
      onReplaceRefs(loc, bucket.items, Array.from(bucket.dups), pendingFile.name, bucket.totalRows);
      summaries.push(
        `${loc}: ${bucket.items.length} unique${bucket.dups.size ? ` (${bucket.dups.size} dup)` : ''}`,
      );
    }

    setUploadMsg({
      kind: 'ok',
      text: `Imported ${summaries.join(' · ')}.${
        invalidLocRows > 0 ? ` Skipped ${invalidLocRows} rows with invalid location codes.` : ''
      }`,
    });
    setPendingFile(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const q = bucketQuery.trim().toLowerCase();

  const unscannedRows = useMemo(
    () =>
      stats.unscannedRef
        .map((vin) => refMap.get(vin))
        .filter((r): r is RefRecord => Boolean(r))
        .filter((r) => !q || `${r.id} ${r.model} ${r.color} ${r.loc}`.toLowerCase().includes(q)),
    [stats.unscannedRef, refMap, q],
  );

  const matchesScanQuery = (s: ScanRecord) => {
    if (!q) return true;
    const checksText = ALL_CHECKLIST_ITEMS.map(
      (item) => `${item}:${formatChecklistValue(s.type, s.checks, item)}`,
    ).join(' ');
    return `${s.id} ${s.loc} ${s.model} ${s.color} ${s.type} ${s.status} ${s.wh} ${s.lot} ${s.rem} ${s.by} ${checksText}`
      .toLowerCase()
      .includes(q);
  };

  const unmatchedRows = useMemo(
    () =>
      stats.unmatchedScanned
        .map((vin) => scanMap.get(vin))
        .filter((s): s is ScanRecord => Boolean(s))
        .filter(matchesScanQuery),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stats.unmatchedScanned, scanMap, q],
  );

  const matchedRows = useMemo(
    () =>
      stats.matched
        .map((vin) => scanMap.get(vin))
        .filter((s): s is ScanRecord => Boolean(s))
        .filter(matchesScanQuery),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stats.matched, scanMap, q],
  );

  const filteredRefDups = useMemo(
    () => refDuplicates.filter((d) => !q || `${d.vin} ${d.loc}`.toLowerCase().includes(q)),
    [refDuplicates, q],
  );

  const handleExportBucket = () => {
    const locLabel = effectiveLocationFilter || 'all-locations';
    if (activeBucket === 'unscanned') {
      exportMatchBucketToXlsx(
        'unscanned',
        unscannedRows.map((r) => ({ VIN: r.id, Model: r.model, Color: r.color, Location: r.loc })),
        locLabel,
        ['VIN', 'Model', 'Color', 'Location'],
      );
      onLogExport(`unscanned (${unscannedRows.length})`);
    } else if (activeBucket === 'unmatched') {
      exportMatchBucketToXlsx(
        'unmatched',
        unmatchedRows.map(buildScanExportRow),
        locLabel,
        SCAN_EXPORT_HEADERS,
      );
      onLogExport(`unmatched (${unmatchedRows.length})`);
    } else if (activeBucket === 'matched') {
      exportMatchBucketToXlsx(
        'matched',
        matchedRows.map(buildScanExportRow),
        locLabel,
        SCAN_EXPORT_HEADERS,
      );
      onLogExport(`matched (${matchedRows.length})`);
    } else {
      exportMatchBucketToXlsx(
        'dups',
        filteredRefDups.map((d) => ({ 'Duplicate VIN': d.vin, Location: d.loc })),
        locLabel,
      );
      onLogExport(`ref-duplicates (${filteredRefDups.length})`);
    }
  };

  const loadedMetaEntries = (effectiveLocationFilter ? [effectiveLocationFilter] : [...LOCATIONS])
    .map((loc) => ({ loc, meta: refMetaByLoc[loc] }))
    .filter((entry): entry is { loc: LocationCode; meta: RefMeta } => Boolean(entry.meta));

  return (
    <div className="space-y-6">
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {effectiveLocationFilter ? `${effectiveLocationFilter} VIN matching` : 'All locations VIN matching'}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {scopedScans.length} scanned · {scopedRefs.length} reference · {refDuplicates.length} reference duplicates
          </p>
        </div>

        {isAdmin ? (
          <div
            role="group"
            aria-label="Filter VIN matching by location"
            className="inline-flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full"
          >
            <button
              type="button"
              onClick={() => onLocationChange('')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                effectiveLocationFilter === ''
                  ? 'bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              All
            </button>
            {LOCATIONS.map((loc) => (
              <button
                key={loc}
                type="button"
                onClick={() => onLocationChange(loc)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  effectiveLocationFilter === loc
                    ? 'bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {loc}
              </button>
            ))}
          </div>
        ) : (
          <span className="text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap">
            Assigned location: {effectiveLocationFilter || 'None'}
          </span>
        )}
      </section>

      {allowUpload && (
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Upload reference file (.xlsx / .xls / .csv)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Required column: <span className="font-mono text-slate-700 dark:text-slate-300">VIN</span> · Optional: <span className="font-mono text-slate-700 dark:text-slate-300">Model</span>, <span className="font-mono text-slate-700 dark:text-slate-300">Color</span>, <span className="font-mono text-slate-700 dark:text-slate-300">Location</span> ({LOCATIONS.join(', ')}). Comparison-only; never modifies scanned records.
              </p>
            </div>
            <button
              type="button"
              onClick={() => downloadRefTemplate(uploadLoc || effectiveLocationFilter)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {uploadLoc || effectiveLocationFilter
                  ? `Download ${uploadLoc || effectiveLocationFilter} template`
                  : 'Download template'}
              </span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div>
              <label htmlFor="ref-loc" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Target location
              </label>
              <select
                id="ref-loc"
                value={uploadLoc}
                onChange={(e) => setUploadLoc(e.target.value as LocationCode | '')}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
              >
                <option value="">Use Location column from file</option>
                {LOCATIONS.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <label htmlFor="ref-file" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Excel or CSV file
              </label>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  id="ref-file"
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={(e) => handleFileChange(e.target.files?.[0])}
                  className="block w-full text-sm text-slate-600 dark:text-slate-400 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-100 dark:file:bg-slate-800 file:text-slate-800 dark:file:text-slate-200 hover:file:bg-slate-200 dark:hover:file:bg-slate-700"
                />
              </div>
            </div>
          </div>

          {pendingFile && (
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                <FileSpreadsheet className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <span>
                  Ready to map <strong className="text-slate-900 dark:text-slate-100">{pendingFile.name}</strong> ({pendingFile.rows.length} rows detected)
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                <div>
                  <label htmlFor="map-vin" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    VIN column
                  </label>
                  <select
                    id="map-vin"
                    value={mapVin}
                    onChange={(e) => setMapVin(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
                  >
                    <option value="">(select)</option>
                    {pendingFile.columns.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="map-model" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Model column
                  </label>
                  <select
                    id="map-model"
                    value={mapModel}
                    onChange={(e) => setMapModel(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
                  >
                    <option value="">(none)</option>
                    {pendingFile.columns.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="map-color" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Color column
                  </label>
                  <select
                    id="map-color"
                    value={mapColor}
                    onChange={(e) => setMapColor(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
                  >
                    <option value="">(none)</option>
                    {pendingFile.columns.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="map-loc" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Location column
                  </label>
                  <select
                    id="map-loc"
                    value={mapLoc}
                    onChange={(e) => setMapLoc(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
                  >
                    <option value="">(use target above)</option>
                    {pendingFile.columns.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={handleImport}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap"
                >
                  <Upload className="w-4 h-4" />
                  <span>Import {pendingFile.rows.length} rows</span>
                </button>
              </div>
            </div>
          )}

          {uploadMsg && (
            <div
              role={uploadMsg.kind === 'bad' ? 'alert' : 'status'}
              className={`flex items-start gap-2 p-3 rounded-lg text-sm ${
                uploadMsg.kind === 'ok'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                  : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
              }`}
            >
              {uploadMsg.kind === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              )}
              <span>{uploadMsg.text}</span>
            </div>
          )}

          {loadedMetaEntries.length > 0 && (
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                Active reference manifests
              </p>
              <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {loadedMetaEntries.map(({ loc, meta }) => (
                  <div key={loc} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                    <div className="text-slate-600 dark:text-slate-400 tabular-nums">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">{loc}</span>
                      {' · '}
                      <span>{meta.uniqueCount} unique VINs</span>
                      {meta.dups.length > 0 && ` · ${meta.dups.length} duplicates in file`}
                      {' · '}
                      <span>{meta.file}</span>
                      {' · '}
                      <span>{formatDateTime(meta.at)}</span>
                    </div>
                    {confirmClearLoc === loc ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            onClearRefs(loc);
                            setConfirmClearLoc(null);
                          }}
                          className="font-semibold text-red-700 dark:text-red-400 hover:underline"
                        >
                          Confirm clear
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmClearLoc(null)}
                          className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmClearLoc(loc)}
                        className="inline-flex items-center gap-1 text-slate-500 hover:text-red-600 dark:hover:text-red-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-3xl font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {stats.matched.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            A · Matched VINs
          </div>
        </div>
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-3xl font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
            {stats.unmatchedScanned.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            B · Unmatched scanned
          </div>
        </div>
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-3xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {stats.unscannedRef.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            C · Unscanned reference
          </div>
        </div>
        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="text-3xl font-semibold text-red-700 dark:text-red-400 tabular-nums">
            {refDuplicates.length}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Duplicate VINs in reference
          </div>
        </div>
      </div>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
          <div className="inline-flex flex-wrap items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-slate-800">
            {(
              [
                ['unscanned', `Unscanned (${stats.unscannedRef.length})`],
                ['unmatched', `Unmatched (${stats.unmatchedScanned.length})`],
                ['matched', `Matched (${stats.matched.length})`],
                ['dups', `Ref Duplicates (${refDuplicates.length})`],
              ] as Array<[MatchBucket, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveBucket(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                  activeBucket === key
                    ? 'bg-white dark:bg-[#161B22] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={bucketQuery}
                onChange={(e) => setBucketQuery(e.target.value)}
                placeholder="Filter list…"
                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
              />
            </div>

            {allowExport && (
              <button
                type="button"
                onClick={handleExportBucket}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export</span>
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          {activeBucket === 'unscanned' && (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-6 whitespace-nowrap">VIN</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Model</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Color</th>
                  <th className="py-2.5 px-6 whitespace-nowrap">Location</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {unscannedRows.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-10 px-6 text-center text-sm text-slate-500 dark:text-slate-400">
                      {scopedRefs.length === 0
                        ? 'Upload a reference Excel file above to compare against scanned records.'
                        : 'All reference VINs have been scanned.'}
                    </td>
                  </tr>
                ) : (
                  unscannedRows.slice(0, 200).map((r) => (
                    <tr key={`${r.loc}-${r.id}`} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                      <td className="py-2.5 px-6 font-mono text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {r.id}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">{r.model || '—'}</td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">{r.color || '—'}</td>
                      <td className="py-2.5 px-6 text-slate-600 dark:text-slate-400 whitespace-nowrap">{r.loc}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {(activeBucket === 'unmatched' || activeBucket === 'matched') && (
            <table className="w-full text-sm border-separate border-spacing-0">
              <thead>
                <tr className="text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="sticky left-0 z-10 bg-white dark:bg-[#161B22] border-b border-r border-slate-200 dark:border-slate-800 py-2.5 pl-6 pr-4 whitespace-nowrap">
                    VIN
                  </th>
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap">Location</th>
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap">Model</th>
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap">Color</th>
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap">Type</th>
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap">Status</th>
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap">Warehouse</th>
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap">Lot</th>
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap">Remarks</th>
                  {ALL_CHECKLIST_ITEMS.map((item) => (
                    <th key={item} className="border-b border-slate-200 dark:border-slate-800 py-2.5 px-3 whitespace-nowrap text-center">
                      {item}
                    </th>
                  ))}
                  <th className="border-b border-slate-200 dark:border-slate-800 py-2.5 pl-3 pr-6 whitespace-nowrap text-right">
                    Scanned by
                  </th>
                </tr>
              </thead>
              <tbody>
                {(activeBucket === 'unmatched' ? unmatchedRows : matchedRows).length === 0 ? (
                  <tr>
                    <td
                      colSpan={10 + ALL_CHECKLIST_ITEMS.length}
                      className="py-10 px-6 text-center text-sm text-slate-500 dark:text-slate-400"
                    >
                      Nothing to display in this category.
                    </td>
                  </tr>
                ) : (
                  (activeBucket === 'unmatched' ? unmatchedRows : matchedRows).slice(0, 200).map((s) => (
                    <tr key={s.id} className="group hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="sticky left-0 z-10 bg-white dark:bg-[#161B22] group-hover:bg-slate-50 dark:group-hover:bg-[#1D2430] border-b border-r border-slate-100 dark:border-slate-800/70 py-2.5 pl-6 pr-4 font-mono text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {s.id}
                      </td>
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {s.loc}
                      </td>
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {s.model || '—'}
                      </td>
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {s.color || '—'}
                      </td>
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {s.type || '—'}
                      </td>
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {s.status || '—'}
                      </td>
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {s.wh || '—'}
                      </td>
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {s.lot || '—'}
                      </td>
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-slate-500 dark:text-slate-400 max-w-[180px] truncate" title={s.rem}>
                        {s.rem || '—'}
                      </td>
                      {ALL_CHECKLIST_ITEMS.map((item) => {
                        const val = formatChecklistValue(s.type, s.checks, item);
                        return (
                          <td
                            key={item}
                            className={`border-b border-slate-100 dark:border-slate-800/70 py-2.5 px-3 text-xs text-center whitespace-nowrap ${
                              val === 'Yes'
                                ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                                : val === 'No'
                                  ? 'font-semibold text-red-700 dark:text-red-400'
                                  : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {val}
                          </td>
                        );
                      })}
                      <td className="border-b border-slate-100 dark:border-slate-800/70 py-2.5 pl-3 pr-6 text-slate-600 dark:text-slate-400 whitespace-nowrap text-right">
                        {s.by}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeBucket === 'dups' && (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-6 whitespace-nowrap">Duplicate VIN in reference file</th>
                  <th className="py-2.5 px-6 whitespace-nowrap text-right">Location</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {filteredRefDups.length === 0 ? (
                  <tr>
                    <td colSpan={2} className="py-10 px-6 text-center text-sm text-slate-500 dark:text-slate-400">
                      No duplicate VINs detected in uploaded reference files.
                    </td>
                  </tr>
                ) : (
                  filteredRefDups.map((d, idx) => (
                    <tr key={`${d.loc}-${d.vin}-${idx}`} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                      <td className="py-2.5 px-6 font-mono text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {d.vin}
                      </td>
                      <td className="py-2.5 px-6 text-slate-600 dark:text-slate-400 whitespace-nowrap text-right">
                        {d.loc}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
