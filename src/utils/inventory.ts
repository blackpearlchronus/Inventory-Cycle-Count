import * as XLSX from 'xlsx';
import {
  ALL_CHECKLIST_ITEMS,
  formatChecklistValue,
  type ActivityLog,
  type DuplicateAttempt,
  type InventoryState,
  type LocationCode,
  type MatchStats,
  type RefRecord,
  type ScanRecord,
} from '../types';

export function normalizeVin(v: string | undefined | null): string {
  return String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export function formatDateTime(ts: number | undefined | null): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatShortDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function computeMatchStats(scans: ScanRecord[], refs: RefRecord[]): MatchStats {
  const refSet = new Set(refs.map((r) => r.id));
  const scanSet = new Set(scans.map((s) => s.id));
  const matched: string[] = [];
  const unmatchedScanned: string[] = [];
  const unscannedRef: string[] = [];

  for (const vin of scanSet) {
    if (refSet.has(vin)) matched.push(vin);
    else unmatchedScanned.push(vin);
  }
  for (const vin of refSet) {
    if (!scanSet.has(vin)) unscannedRef.push(vin);
  }

  const pct = refSet.size > 0 ? (matched.length / refSet.size) * 100 : null;
  return { refSet, scanSet, matched, unmatchedScanned, unscannedRef, pct };
}

export function groupCount<T>(items: T[], selector: (item: T) => string): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = selector(item).trim() || '(blank)';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}

export interface DailyLocationRow {
  date: string;
  sortKey: number;
  ALABANG: number;
  CDO: number;
  DAVAO: number;
  CEBU: number;
  PAGADIAN: number;
  total: number;
}

export function groupDailyCountsByLocation(scans: ScanRecord[]): DailyLocationRow[] {
  const buckets = new Map<string, DailyLocationRow>();
  for (const scan of scans) {
    const d = new Date(scan.at);
    d.setHours(0, 0, 0, 0);
    const key = d.toISOString().slice(0, 10);
    let row = buckets.get(key);
    if (!row) {
      row = {
        date: formatShortDate(d.getTime()),
        sortKey: d.getTime(),
        ALABANG: 0,
        CDO: 0,
        DAVAO: 0,
        CEBU: 0,
        PAGADIAN: 0,
        total: 0,
      };
      buckets.set(key, row);
    }
    row[scan.loc] += 1;
    row.total += 1;
  }
  return Array.from(buckets.values()).sort((a, b) => a.sortKey - b.sortKey);
}

/**
 * Guards spreadsheet cells against formula injection by prefixing values that
 * begin with '=', '+', '-', or '@' with a single quote so Excel/Sheets treat
 * them strictly as text.
 */
export function sanitizeSpreadsheetCell(value: unknown): string {
  const s = String(value ?? '');
  if (/^[=+\-@]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

export const SCAN_EXPORT_HEADERS: readonly string[] = [
  'VIN',
  'Location',
  'Model',
  'Color',
  'Type',
  'Status',
  'Warehouse',
  'Lot',
  'Remarks',
  ...ALL_CHECKLIST_ITEMS,
  'Scanned By',
  'Date/Time',
];

export function buildScanExportRow(r: ScanRecord): Record<string, string> {
  const row: Record<string, string> = {
    VIN: sanitizeSpreadsheetCell(r.id),
    Location: sanitizeSpreadsheetCell(r.loc),
    Model: sanitizeSpreadsheetCell(r.model),
    Color: sanitizeSpreadsheetCell(r.color),
    Type: sanitizeSpreadsheetCell(r.type ?? ''),
    Status: sanitizeSpreadsheetCell(r.status ?? ''),
    Warehouse: sanitizeSpreadsheetCell(r.wh),
    Lot: sanitizeSpreadsheetCell(r.lot),
    Remarks: sanitizeSpreadsheetCell(r.rem),
  };
  for (const item of ALL_CHECKLIST_ITEMS) {
    // Checklist cells intentionally use literal 'Yes', 'No', or '-' (N/A)
    row[item] = formatChecklistValue(r.type, r.checks, item);
  }
  row['Scanned By'] = sanitizeSpreadsheetCell(r.by);
  row['Date/Time'] = sanitizeSpreadsheetCell(new Date(r.at).toLocaleString());
  return row;
}

export function exportScansToXlsx(rows: ScanRecord[], label = 'cycle-count', sheetName = 'Scanned'): string {
  const data = [...rows]
    .sort((a, b) => a.at - b.at)
    .map(buildScanExportRow);

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(data, { header: [...SCAN_EXPORT_HEADERS] });
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const filename = `${label}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

function escapeCsvCell(value: string): string {
  const s = value ?? '';
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportScansToCsv(rows: ScanRecord[], label = 'cycle-count'): string {
  const lines = [SCAN_EXPORT_HEADERS.map(escapeCsvCell).join(',')];
  for (const r of [...rows].sort((a, b) => a.at - b.at)) {
    const obj = buildScanExportRow(r);
    lines.push(
      SCAN_EXPORT_HEADERS.map((h) => escapeCsvCell(obj[h] ?? '')).join(','),
    );
  }
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const filename = `${label}-${new Date().toISOString().slice(0, 10)}.csv`;
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return filename;
}

export function exportMatchBucketToXlsx(
  bucket: 'matched' | 'unmatched' | 'unscanned' | 'dups',
  rows: Array<Record<string, string | number>>,
  locationLabel: string,
  header?: readonly string[],
): string {
  const safeRows = rows.map((row) => {
    const out: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(row)) {
      if (ALL_CHECKLIST_ITEMS.includes(k) && (v === 'Yes' || v === 'No' || v === '-')) {
        out[k] = v;
      } else if (typeof v === 'string') {
        out[k] = sanitizeSpreadsheetCell(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  });
  const wb = XLSX.utils.book_new();
  const ws = header
    ? XLSX.utils.json_to_sheet(safeRows, { header: [...header] })
    : XLSX.utils.json_to_sheet(safeRows);
  const sheetName =
    bucket === 'matched'
      ? 'Matched'
      : bucket === 'unmatched'
        ? 'Unmatched Scanned'
        : bucket === 'unscanned'
          ? 'Unscanned Ref'
          : 'Ref Duplicates';
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const safeLoc = locationLabel.toLowerCase().replace(/\s+/g, '-');
  const filename = `vin-${bucket}-${safeLoc}-${new Date().toISOString().slice(0, 10)}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

export function downloadRefTemplate(selectedLocation: LocationCode | '' = ''): string {
  const sampleRows = selectedLocation
    ? [
        { VIN: 'PAJMK123456000101', Model: 'Fortuner 2.8 LTD', Color: 'Pearl White', Location: selectedLocation },
        { VIN: 'PAJMK123456000102', Model: 'Hilux Conquest', Color: 'Attitude Black', Location: selectedLocation },
        { VIN: 'PAJMK123456000103', Model: 'Innova Zenix', Color: 'Silver Metallic', Location: selectedLocation },
      ]
    : [
        { VIN: 'PAJMK123456000101', Model: 'Fortuner 2.8 LTD', Color: 'Pearl White', Location: 'ALABANG' },
        { VIN: 'PAJMK123456000102', Model: 'Hilux Conquest', Color: 'Attitude Black', Location: 'CDO' },
        { VIN: 'PAJMK123456000103', Model: 'Innova Zenix', Color: 'Silver Metallic', Location: 'DAVAO' },
        { VIN: 'PAJMK123456000104', Model: 'Avanza 1.5 G', Color: 'Dark Red Mica', Location: 'CEBU' },
        { VIN: 'PAJMK123456000105', Model: 'Vios 1.3 XLE', Color: 'Alumina Jade', Location: 'PAGADIAN' },
      ];

  const instructionRows = [
    {
      Column: 'VIN',
      Required: 'Yes',
      Format: 'Text (alphanumeric, e.g. 17-character VIN)',
      Notes: 'Automatically uppercased with spaces removed. Duplicates within the same location are flagged and skipped.',
    },
    {
      Column: 'Model',
      Required: 'Optional',
      Format: 'Text',
      Notes: 'Vehicle model name or variant displayed in Unscanned Reference lists.',
    },
    {
      Column: 'Color',
      Required: 'Optional',
      Format: 'Text',
      Notes: 'Vehicle exterior color displayed in Unscanned Reference lists.',
    },
    {
      Column: 'Location',
      Required: selectedLocation ? `Optional (defaults to ${selectedLocation})` : 'Recommended for multi-location upload',
      Format: 'ALABANG | CDO | DAVAO | CEBU | PAGADIAN',
      Notes: 'Exact location code used to match against scanned VINs per branch. Upload for a single location or let the importer route rows by this column.',
    },
  ];

  const wb = XLSX.utils.book_new();
  const refSheet = XLSX.utils.json_to_sheet(sampleRows);
  refSheet['!cols'] = [{ wch: 22 }, { wch: 22 }, { wch: 18 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, refSheet, 'Reference');

  const infoSheet = XLSX.utils.json_to_sheet(instructionRows);
  infoSheet['!cols'] = [{ wch: 14 }, { wch: 26 }, { wch: 40 }, { wch: 58 }];
  XLSX.utils.book_append_sheet(wb, infoSheet, 'Instructions');

  const suffix = selectedLocation ? selectedLocation.toLowerCase() : 'all-locations';
  const filename = `vin-reference-template-${suffix}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

export async function parseExcelFile(file: File): Promise<{ rows: Array<Record<string, string>>; columns: string[] }> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheet = workbook.SheetNames[0];
  if (!firstSheet) {
    return { rows: [], columns: [] };
  }
  const sheet = workbook.Sheets[firstSheet];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  if (!rawRows.length) {
    return { rows: [], columns: [] };
  }
  const columns = Object.keys(rawRows[0]);
  const rows = rawRows.map((row) => {
    const clean: Record<string, string> = {};
    for (const col of columns) {
      clean[col] = String(row[col] ?? '').trim();
    }
    return clean;
  });
  return { rows, columns };
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createSampleDataset(): Pick<InventoryState, 'scans' | 'refs' | 'dups' | 'logs' | 'settings'> {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  const refSpecs: Array<[string, string, string, LocationCode]> = [
    ['MHFBB8CD0R0104201', 'Fortuner 2.8 LTD', 'Platinum White', 'ALABANG'],
    ['MHFBB8CD0R0104202', 'Fortuner 2.8 LTD', 'Attitude Black', 'ALABANG'],
    ['MHFBB8CD0R0104203', 'Hilux Conquest', 'Emotional Red', 'ALABANG'],
    ['MHFBB8CD0R0104204', 'Hilux Conquest', 'Nebula Blue', 'ALABANG'],
    ['MHFBB8CD0R0104205', 'Innova Zenix', 'Silver Metallic', 'ALABANG'],
    ['MHFBB8CD0R0104206', 'Raize 1.0 Turbo', 'Yellow SE', 'ALABANG'],
    ['MHFBB8CD0R0104207', 'Vios 1.3 XLE', 'Thermalyte', 'ALABANG'],
    ['MHFBB8CD0R0104208', 'Vios 1.3 XLE', 'Jade Metallic', 'CDO'],
    ['MHFBB8CD0R0104209', 'Hilux G 4x4', 'Freedom White', 'CDO'],
    ['MHFBB8CD0R0104210', 'Fortuner 2.4 G', 'Gray Metallic', 'CDO'],
    ['MHFBB8CD0R0104211', 'Wigo 1.0 G', 'Orange Metallic', 'CDO'],
    ['MHFBB8CD0R0104212', 'Avanza 1.5 G', 'Dark Red Mica', 'CEBU'],
    ['MHFBB8CD0R0104213', 'Innova 2.8 E', 'Blackish Red', 'CEBU'],
    ['MHFBB8CD0R0104214', 'Hilux Fleet', 'Super White', 'CEBU'],
    ['MHFBB8CD0R0104215', 'Rush 1.5 GRS', 'Pearl White', 'DAVAO'],
    ['MHFBB8CD0R0104216', 'Fortuner Q', 'Silver Metallic', 'DAVAO'],
    ['MHFBB8CD0R0104217', 'Vios 1.5 G', 'Alumina Jade', 'PAGADIAN'],
    ['MHFBB8CD0R0104218', 'Wigo 1.0 E', 'White', 'PAGADIAN'],
  ];

  const refs: RefRecord[] = refSpecs.map(([id, model, color, loc]) => ({ id, model, color, loc }));

  const scans: ScanRecord[] = [
    { id: 'MHFBB8CD0R0104201', model: 'Fortuner 2.8 LTD', color: 'Platinum White', type: 'CBU', status: 'Good', checks: { 'Side Mirror': true, Tools: true, Battery: true, Key: true, Matting: true, 'Wheel (Spare)': true, Manual: true, Remote: true }, wh: 'WH-A1', lot: 'LOT-04', rem: 'Clear inspection', by: 'John Manzano', at: now - 3 * day + 3600000, sync: 'synced', loc: 'ALABANG' },
    { id: 'MHFBB8CD0R0104202', model: 'Fortuner 2.8 LTD', color: 'Attitude Black', type: 'CBU', status: 'Good', checks: { 'Side Mirror': true, Tools: true, Battery: true, Key: true, Matting: true, 'Wheel (Spare)': false, Manual: true, Remote: true }, wh: 'WH-A1', lot: 'LOT-04', rem: '', by: 'John Manzano', at: now - 3 * day + 5400000, sync: 'synced', loc: 'ALABANG' },
    { id: 'MHFBB8CD0R0104203', model: 'Hilux Conquest', color: 'Emotional Red', type: 'SKD', status: 'For Inspection', checks: { 'O2 Sensor': true, 'Stepper Motor': true, 'Windshield Set': true, 'Small Box': true, 'Medium Box': false, 'Large Box': true }, wh: 'WH-A2', lot: 'LOT-07', rem: 'Minor dust on hood', by: 'Maria Santos', at: now - 2 * day + 7200000, sync: 'synced', loc: 'ALABANG' },
    { id: 'MHFBB8CD0R0104205', model: 'Innova Zenix', color: 'Silver Metallic', type: 'CBU', status: 'Good', checks: { 'Side Mirror': true, Tools: true, Battery: true, Key: true, Matting: true, 'Wheel (Spare)': true, Manual: true, Remote: true }, wh: 'WH-A2', lot: 'LOT-09', rem: '', by: 'Maria Santos', at: now - 2 * day + 10800000, sync: 'pending', loc: 'ALABANG' },
    { id: 'MHFBB8CD0R0104206', model: 'Raize 1.0 Turbo', color: 'Yellow SE', type: 'SKD', status: 'Good', checks: { 'O2 Sensor': true, 'Stepper Motor': true, 'Windshield Set': true, 'Small Box': true, 'Medium Box': true, 'Large Box': true }, wh: 'WH-A3', lot: 'LOT-02', rem: '', by: 'Maria Santos', at: now - 1 * day + 3600000, sync: 'pending', loc: 'ALABANG' },
    // Unmatched scanned record
    { id: 'MHFBB8CD0R0199901', model: 'Hilux Conquest', color: 'Pearl White', type: 'SKD', status: 'In Transit', checks: { 'O2 Sensor': true, 'Stepper Motor': false, 'Windshield Set': true, 'Small Box': true, 'Medium Box': true, 'Large Box': false }, wh: 'WH-A1', lot: 'LOT-12', rem: 'Unit transferred from depot', by: 'John Manzano', at: now - 1 * day + 7200000, sync: 'failed', loc: 'ALABANG' },
    { id: 'MHFBB8CD0R0104208', model: 'Vios 1.3 XLE', color: 'Jade Metallic', type: 'CBU', status: 'Good', checks: { 'Side Mirror': true, Tools: true, Battery: true, Key: true, Matting: true, 'Wheel (Spare)': true, Manual: true, Remote: false }, wh: 'CDO-YARD', lot: 'LOT-01', rem: '', by: 'Carlos Reyes', at: now - 2 * day + 4500000, sync: 'synced', loc: 'CDO' },
    { id: 'MHFBB8CD0R0104209', model: 'Hilux G 4x4', color: 'Freedom White', type: 'SKD', status: 'Good', checks: { 'O2 Sensor': true, 'Stepper Motor': true, 'Windshield Set': true, 'Small Box': true, 'Medium Box': true, 'Large Box': true }, wh: 'CDO-YARD', lot: 'LOT-01', rem: '', by: 'Carlos Reyes', at: now - 1 * day + 9000000, sync: 'pending', loc: 'CDO' },
    { id: 'MHFBB8CD0R0104210', model: 'Fortuner 2.4 G', color: 'Gray Metallic', type: 'CBU', status: 'Good', checks: { 'Side Mirror': true, Tools: true, Battery: true, Key: true, Matting: true, 'Wheel (Spare)': true, Manual: true, Remote: true }, wh: 'CDO-BAY2', lot: 'LOT-03', rem: '', by: 'Carlos Reyes', at: now - 14400000, sync: 'pending', loc: 'CDO' },
    { id: 'MHFBB8CD0R0104212', model: 'Avanza 1.5 G', color: 'Dark Red Mica', type: 'CBU', status: 'Good', checks: { 'Side Mirror': true, Tools: true, Battery: true, Key: true, Matting: true, 'Wheel (Spare)': true, Manual: true, Remote: true }, wh: 'CEB-MAIN', lot: 'LOT-05', rem: '', by: 'John Manzano', at: now - 10800000, sync: 'synced', loc: 'CEBU' },
    { id: 'MHFBB8CD0R0104213', model: 'Innova 2.8 E', color: 'Blackish Red', type: 'SKD', status: 'Good', checks: { 'O2 Sensor': true, 'Stepper Motor': true, 'Windshield Set': true, 'Small Box': true, 'Medium Box': true, 'Large Box': true }, wh: 'CEB-MAIN', lot: 'LOT-05', rem: '', by: 'John Manzano', at: now - 7200000, sync: 'pending', loc: 'CEBU' },
    { id: 'MHFBB8CD0R0104215', model: 'Rush 1.5 GRS', color: 'Pearl White', type: 'CBU', status: 'Good', checks: { 'Side Mirror': true, Tools: true, Battery: true, Key: true, Matting: true, 'Wheel (Spare)': true, Manual: true, Remote: true }, wh: 'DVO-NORTH', lot: 'LOT-02', rem: '', by: 'John Manzano', at: now - 3600000, sync: 'pending', loc: 'DAVAO' },
    // Unmatched in DAVAO
    { id: 'MHFBB8CD0R0199902', model: 'Fortuner LTD', color: 'Silver Metallic', type: 'CBU', status: 'Hold', checks: { 'Side Mirror': true, Tools: false, Battery: true, Key: true, Matting: false, 'Wheel (Spare)': false, Manual: false, Remote: true }, wh: 'DVO-NORTH', lot: 'LOT-08', rem: 'Pending manifest', by: 'John Manzano', at: now - 1800000, sync: 'failed', loc: 'DAVAO' },
  ];

  const dups: DuplicateAttempt[] = [
    { id: uid('dup'), vin: 'MHFBB8CD0R0104201', by: 'Maria Santos', at: now - 2 * day + 9000000, loc: 'ALABANG' },
    { id: uid('dup'), vin: 'MHFBB8CD0R0104208', by: 'Carlos Reyes', at: now - 1 * day + 10200000, loc: 'CDO' },
  ];

  const logs: ActivityLog[] = [
    { id: uid('log'), user: 'John Manzano', act: 'Reference upload', vin: 'ALABANG: 7 VINs', status: 'OK', at: now - 3 * day },
    { id: uid('log'), user: 'John Manzano', act: 'Reference upload', vin: 'CDO: 4 VINs', status: 'OK', at: now - 3 * day + 120000 },
    { id: uid('log'), user: 'John Manzano', act: 'Scan recorded', vin: 'MHFBB8CD0R0104201', status: 'OK', at: now - 3 * day + 3600000 },
    { id: uid('log'), user: 'Maria Santos', act: 'Duplicate attempt', vin: 'MHFBB8CD0R0104201', status: 'BLOCKED', at: now - 2 * day + 9000000 },
    { id: uid('log'), user: 'Carlos Reyes', act: 'Duplicate attempt', vin: 'MHFBB8CD0R0104208', status: 'BLOCKED', at: now - 1 * day + 10200000 },
    { id: uid('log'), user: 'John Manzano', act: 'Scan recorded', vin: 'MHFBB8CD0R0199902', status: 'OK', at: now - 1800000 },
  ];

  const settings: InventoryState['settings'] = {
    sheetUrl: '',
    refs: {
      ALABANG: { file: 'alabang-manifest-sample.xlsx', at: now - 3 * day, by: 'John Manzano', dups: ['MHFBB8CD0R0104203'], totalRows: 8, uniqueCount: 7 },
      CDO: { file: 'cdo-manifest-sample.xlsx', at: now - 3 * day + 120000, by: 'John Manzano', dups: [], totalRows: 4, uniqueCount: 4 },
      CEBU: { file: 'cebu-manifest-sample.xlsx', at: now - 2 * day, by: 'John Manzano', dups: [], totalRows: 3, uniqueCount: 3 },
      DAVAO: { file: 'davao-manifest-sample.xlsx', at: now - 2 * day, by: 'John Manzano', dups: [], totalRows: 2, uniqueCount: 2 },
      PAGADIAN: { file: 'pagadian-manifest-sample.xlsx', at: now - 2 * day, by: 'John Manzano', dups: [], totalRows: 2, uniqueCount: 2 },
    },
    catalog: {
      models: Array.from(new Set([...scans.map((s) => s.model), ...refs.map((r) => r.model)].filter(Boolean))).sort(),
      colors: Array.from(new Set([...scans.map((s) => s.color), ...refs.map((r) => r.color)].filter(Boolean))).sort(),
      types: Array.from(new Set(scans.map((s) => s.type).filter(Boolean))).sort(),
      statuses: Array.from(new Set(scans.map((s) => s.status).filter(Boolean))).sort(),
    },
  };

  return { scans, refs, dups, logs, settings };
}
