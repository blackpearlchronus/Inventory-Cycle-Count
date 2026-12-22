export const LOCATIONS = ['ALABANG', 'CDO', 'DAVAO', 'CEBU', 'PAGADIAN'] as const;
export type LocationCode = (typeof LOCATIONS)[number];

export type UserRole = 'admin' | 'encoder' | 'viewer';
export type TabId = 'scan' | 'rec' | 'match' | 'dash' | 'users';
export type SyncStatus = 'pending' | 'synced' | 'failed';
export type ConnectionState = 'online' | 'offline' | 'reconnecting';
export type LogStatus = 'OK' | 'BLOCKED' | 'WARN' | 'ERROR';

export const ROLE_TABS: Record<UserRole, TabId[]> = {
  admin: ['scan', 'rec', 'match', 'dash', 'users'],
  encoder: ['scan', 'rec', 'dash'],
  viewer: ['rec', 'match', 'dash'],
};

export const TAB_LABELS: Record<TabId, string> = {
  scan: 'Scanning',
  rec: 'Scanned Records',
  match: 'VIN Matching',
  dash: 'Dashboard',
  users: 'User Management',
};

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  encoder: 'Encoder',
  viewer: 'Viewer',
};

export const CHECKLIST_BY_TYPE = {
  SKD: [
    'O2 Sensor',
    'Stepper Motor',
    'Windshield Set',
    'Small Box',
    'Medium Box',
    'Large Box',
  ],
  CBU: [
    'Side Mirror',
    'Tools',
    'Battery',
    'Key',
    'Matting',
    'Wheel (Spare)',
    'Manual',
    'Remote',
  ],
} as const;

export type ChecklistTypeKey = keyof typeof CHECKLIST_BY_TYPE;

export const ALL_CHECKLIST_ITEMS: readonly string[] = [
  ...CHECKLIST_BY_TYPE.SKD,
  ...CHECKLIST_BY_TYPE.CBU,
];

export function normalizeChecklistType(type: string | undefined | null): ChecklistTypeKey | null {
  const clean = String(type ?? '').trim().toUpperCase();
  if (clean === 'SKD' || clean === 'CBU') return clean;
  return null;
}

export function getChecklistForType(type: string | undefined | null): readonly string[] {
  const key = normalizeChecklistType(type);
  return key ? CHECKLIST_BY_TYPE[key] : [];
}

export function formatChecklistValue(
  type: string | undefined | null,
  checks: Record<string, boolean> | undefined | null,
  item: string,
): 'Yes' | 'No' | '-' {
  const items = getChecklistForType(type);
  if (!items.includes(item)) return '-';
  return checks?.[item] === true ? 'Yes' : 'No';
}

export interface ScanRecord {
  id: string; // normalized VIN
  model: string;
  color: string;
  type: string;
  status: string;
  checks: Record<string, boolean>;
  wh: string;
  lot: string;
  rem: string;
  by: string;
  at: number;
  sync: SyncStatus;
  syncError?: string;
  loc: LocationCode;
}

export interface RefRecord {
  id: string; // normalized VIN
  model: string;
  color: string;
  loc: LocationCode;
}

export interface DuplicateAttempt {
  id: string;
  vin: string;
  by: string;
  at: number;
  loc: LocationCode;
}

export interface ActivityLog {
  id: string;
  user: string;
  act: string;
  vin: string;
  status: LogStatus;
  at: number;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  password?: string; // local fallback only; never returned by server
  hasPassword?: boolean;
  role: UserRole;
  active: boolean;
  loc: LocationCode | '';
  createdAt: number;
}

export interface SupabaseStatus {
  configured: boolean;
  connected: boolean;
  schemaReady: boolean;
  needsBootstrap?: boolean;
  scanCount?: number;
  code?: string;
  message: string;
}

export interface RefMeta {
  file: string;
  at: number;
  by: string;
  dups: string[];
  totalRows: number;
  uniqueCount: number;
}

export type CatalogKind = 'models' | 'colors' | 'types' | 'statuses';

export interface UnitCatalog {
  models: string[];
  colors: string[];
  types: string[];
  statuses: string[];
}

export interface AppSettings {
  sheetUrl: string;
  refs: Partial<Record<LocationCode, RefMeta>>;
  catalog: UnitCatalog;
}

export interface InventoryState {
  scans: ScanRecord[];
  refs: RefRecord[];
  dups: DuplicateAttempt[];
  logs: ActivityLog[];
  users: UserProfile[];
  settings: AppSettings;
}

export interface MatchStats {
  refSet: Set<string>;
  scanSet: Set<string>;
  matched: string[];
  unmatchedScanned: string[];
  unscannedRef: string[];
  pct: number | null;
}

export interface StickyScanFields {
  loc: LocationCode | '';
  model: string;
  color: string;
  type: string;
  status: string;
  wh: string;
  lot: string;
}

export function canUpload(role: UserRole): boolean {
  return role === 'admin';
}

export function canExport(role: UserRole): boolean {
  return role === 'admin' || role === 'viewer';
}

export function canScan(role: UserRole): boolean {
  return role === 'admin' || role === 'encoder';
}
