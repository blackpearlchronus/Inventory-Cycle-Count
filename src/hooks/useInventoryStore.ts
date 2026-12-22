import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getChecklistForType,
  type ActivityLog,
  type CatalogKind,
  type ConnectionState,
  type DuplicateAttempt,
  type InventoryState,
  type LocationCode,
  type LogStatus,
  type RefMeta,
  type RefRecord,
  type ScanRecord,
  type StickyScanFields,
  type SupabaseStatus,
  type SyncStatus,
  type UnitCatalog,
  type UserProfile,
  type UserRole,
} from '../types';
import { createSampleDataset, normalizeVin, uid } from '../utils/inventory';
import {
  apiBootstrapAdmin,
  apiClearInventory,
  apiClearRefs,
  apiCreateDup,
  apiCreateLog,
  apiCreateScan,
  apiCreateUser,
  apiDeleteScan,
  apiDeleteUser,
  apiLogin,
  apiMarkAllSynced,
  apiReplaceRefs,
  apiSaveCatalog,
  apiUpdateScanSync,
  apiUpdateUser,
  fetchRoleScopedSync,
  fetchSupabaseStatus,
} from '../utils/supabaseApi';

const STORAGE_KEY = 'vin-cycle-count-state-v1';
const SESSION_KEY = 'vin-cycle-count-session-v1';
const SERVER_TOKEN_KEY = 'vin-cycle-count-server-token-v1';
const SERVER_CONFIGURED_KEY = 'vin-cycle-count-server-configured-v1';
const OFFLINE_MODE_KEY = 'vin-cycle-count-offline-mode-v1';
const THEME_KEY = 'vin-cycle-count-theme-v1';
const STICKY_KEY = 'vin-cycle-count-sticky-v1';
const MUTATION_OUTBOX_KEY = 'vin-cycle-count-outbox-v1';
const MIGRATION_DONE_KEY = 'vin-cycle-count-migrated-v1';
const MIGRATION_PENDING_KEY = 'vin-cycle-count-migration-pending-v1';

const STATUS_INTERVAL_MS = 30_000;
const REFRESH_INTERVAL_MS = 30_000;
const FOCUS_THROTTLE_MS = 5_000;

interface StoredServerSession {
  token: string;
  userId: string;
  expiresAt: number;
}

type OutboxMutation =
  | { id: string; kind: 'dup'; payload: DuplicateAttempt; at: number }
  | { id: string; kind: 'log'; payload: ActivityLog; at: number }
  | { id: string; kind: 'catalog'; payload: UnitCatalog; at: number }
  | { id: string; kind: 'refs'; loc: LocationCode; items: RefRecord[]; meta: RefMeta; at: number }
  | { id: string; kind: 'clear_refs'; loc: LocationCode; at: number }
  | {
      id: string;
      kind: 'create_user';
      payload: {
        id: string;
        name: string;
        email: string;
        role: UserRole;
        loc: LocationCode | '';
        createdAt: number;
      };
      at: number;
    }
  | {
      id: string;
      kind: 'update_user';
      userId: string;
      patch: Partial<Pick<UserProfile, 'name' | 'role' | 'loc' | 'active'>>;
      at: number;
    }
  | { id: string; kind: 'delete_user'; userId: string; at: number }
  | { id: string; kind: 'delete_scan'; vin: string; at: number }
  | { id: string; kind: 'update_scan_sync'; vin: string; sync: SyncStatus; at: number }
  | { id: string; kind: 'mark_all_synced'; loc: LocationCode | ''; at: number }
  | { id: string; kind: 'clear_inventory'; at: number };

function sanitizeMutationForStorage(item: OutboxMutation): OutboxMutation {
  if (item.kind === 'create_user') {
    const { id, name, email, role, loc, createdAt } = item.payload;
    return { ...item, payload: { id, name, email, role, loc, createdAt } };
  }
  if (item.kind === 'update_user') {
    const safePatch: Partial<Pick<UserProfile, 'name' | 'role' | 'loc' | 'active'>> = {};
    if (item.patch.name !== undefined) safePatch.name = item.patch.name;
    if (item.patch.role !== undefined) safePatch.role = item.patch.role;
    if (item.patch.loc !== undefined) safePatch.loc = item.patch.loc;
    if (item.patch.active !== undefined) safePatch.active = item.patch.active;
    return { ...item, patch: safePatch };
  }
  return item;
}

function loadMutationOutbox(): OutboxMutation[] {
  try {
    const raw = localStorage.getItem(MUTATION_OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is OutboxMutation => Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string' && typeof entry.kind === 'string'))
      .map(sanitizeMutationForStorage);
  } catch {
    return [];
  }
}

function saveMutationOutbox(items: OutboxMutation[]): void {
  try {
    const safe = items.map(sanitizeMutationForStorage);
    if (safe.length === 0) {
      localStorage.removeItem(MUTATION_OUTBOX_KEY);
    } else {
      localStorage.setItem(MUTATION_OUTBOX_KEY, JSON.stringify(safe));
    }
  } catch {
    // ignore storage quota errors
  }
}

function readPendingMigration(): ScanRecord[] {
  try {
    const raw = localStorage.getItem(MIGRATION_PENDING_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(normalizeScanRecord) : [];
  } catch {
    return [];
  }
}

function savePendingMigration(records: ScanRecord[]): void {
  try {
    if (records.length === 0) {
      localStorage.removeItem(MIGRATION_PENDING_KEY);
    } else {
      localStorage.setItem(MIGRATION_PENDING_KEY, JSON.stringify(records));
    }
  } catch {
    // ignore storage errors
  }
}

function isMigrationDone(): boolean {
  try {
    return localStorage.getItem(MIGRATION_DONE_KEY) === 'true';
  } catch {
    return false;
  }
}

function markMigrationDone(): void {
  try {
    localStorage.removeItem(MIGRATION_PENDING_KEY);
    localStorage.setItem(MIGRATION_DONE_KEY, 'true');
  } catch {
    // ignore
  }
}

export interface MigrationProgress {
  total: number;
  done: number;
}

const DEFAULT_USERS: UserProfile[] = [
  {
    id: 'usr_admin_1',
    name: 'John Manzano',
    email: 'admin@vin-count.local',
    role: 'admin',
    active: true,
    loc: '',
    createdAt: Date.now() - 86400000,
  },
  {
    id: 'usr_enc_1',
    name: 'Maria Santos',
    email: 'maria@vin-count.local',
    role: 'encoder',
    active: true,
    loc: 'ALABANG',
    createdAt: Date.now() - 86400000,
  },
  {
    id: 'usr_enc_2',
    name: 'Carlos Reyes',
    email: 'carlos@vin-count.local',
    role: 'encoder',
    active: true,
    loc: 'CDO',
    createdAt: Date.now() - 86400000,
  },
  {
    id: 'usr_view_1',
    name: 'Elena Cruz',
    email: 'elena@vin-count.local',
    role: 'viewer',
    active: true,
    loc: 'ALABANG',
    createdAt: Date.now() - 86400000,
  },
];

function mergeUniqueSorted(existing: string[], additions: string[]): string[] {
  const map = new Map<string, string>();
  for (const item of existing) {
    const clean = item.trim();
    if (clean) map.set(clean.toLowerCase(), clean);
  }
  for (const item of additions) {
    const clean = item.trim();
    if (clean && !map.has(clean.toLowerCase())) {
      map.set(clean.toLowerCase(), clean);
    }
  }
  return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
}

function normalizeCatalogList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return mergeUniqueSorted([], raw.filter((v): v is string => typeof v === 'string'));
}

function normalizeCatalog(raw: unknown): UnitCatalog {
  const obj = (raw ?? {}) as Partial<UnitCatalog>;
  return {
    models: normalizeCatalogList(obj.models),
    colors: normalizeCatalogList(obj.colors),
    types: normalizeCatalogList(obj.types),
    statuses: normalizeCatalogList(obj.statuses),
  };
}

function normalizeChecks(raw: unknown, type: string): Record<string, boolean> {
  const allowed = getChecklistForType(type);
  if (allowed.length === 0 || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const out: Record<string, boolean> = {};
  for (const item of allowed) {
    if (typeof obj[item] === 'boolean') {
      out[item] = obj[item];
    }
  }
  return out;
}

function normalizeScanRecord(raw: ScanRecord): ScanRecord {
  const type = typeof raw.type === 'string' ? raw.type : '';
  return {
    ...raw,
    model: typeof raw.model === 'string' ? raw.model : '',
    color: typeof raw.color === 'string' ? raw.color : '',
    type,
    status: typeof raw.status === 'string' ? raw.status : '',
    checks: normalizeChecks(raw.checks, type),
    wh: typeof raw.wh === 'string' ? raw.wh : '',
    lot: typeof raw.lot === 'string' ? raw.lot : '',
    rem: typeof raw.rem === 'string' ? raw.rem : '',
    sync: raw.sync === 'synced' || raw.sync === 'failed' ? raw.sync : 'pending',
    syncError: raw.sync === 'synced' ? undefined : typeof raw.syncError === 'string' ? raw.syncError : undefined,
  };
}

function createEmptyState(): InventoryState {
  return {
    scans: [],
    refs: [],
    dups: [],
    logs: [],
    users: DEFAULT_USERS,
    settings: {
      sheetUrl: '',
      refs: {},
      catalog: { models: [], colors: [], types: [], statuses: [] },
    },
  };
}

function loadState(): InventoryState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyState();
    const parsed = JSON.parse(raw) as Partial<InventoryState>;
    return {
      scans: Array.isArray(parsed.scans) ? parsed.scans.map(normalizeScanRecord) : [],
      refs: Array.isArray(parsed.refs) ? parsed.refs : [],
      dups: Array.isArray(parsed.dups) ? parsed.dups : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      users: Array.isArray(parsed.users) && parsed.users.length > 0 ? parsed.users : DEFAULT_USERS,
      settings: {
        sheetUrl: typeof parsed.settings?.sheetUrl === 'string' ? parsed.settings.sheetUrl : '',
        refs: parsed.settings?.refs && typeof parsed.settings.refs === 'object' ? parsed.settings.refs : {},
        catalog: normalizeCatalog(parsed.settings?.catalog),
      },
    };
  } catch {
    return createEmptyState();
  }
}

function decodeTokenExp(token: string): number {
  try {
    const dot = token.indexOf('.');
    if (dot <= 0) return 0;
    const b64 = token.slice(0, dot).replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const json = JSON.parse(atob(padded)) as { exp?: unknown };
    return typeof json.exp === 'number' && Number.isFinite(json.exp) ? json.exp : 0;
  } catch {
    return 0;
  }
}

function readStoredServerSession(): StoredServerSession | null {
  try {
    const raw = sessionStorage.getItem(SERVER_TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredServerSession>;
    if (typeof parsed.token !== 'string' || !parsed.token || typeof parsed.userId !== 'string' || !parsed.userId) {
      sessionStorage.removeItem(SERVER_TOKEN_KEY);
      return null;
    }
    const exp = typeof parsed.expiresAt === 'number' && parsed.expiresAt > 0
      ? parsed.expiresAt
      : decodeTokenExp(parsed.token);
    if (exp <= Date.now()) {
      sessionStorage.removeItem(SERVER_TOKEN_KEY);
      return null;
    }
    return { token: parsed.token, userId: parsed.userId, expiresAt: exp };
  } catch {
    return null;
  }
}

function saveStoredServerSession(session: StoredServerSession | null): void {
  try {
    if (!session) {
      sessionStorage.removeItem(SERVER_TOKEN_KEY);
    } else {
      sessionStorage.setItem(SERVER_TOKEN_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage errors
  }
}

function readServerConfiguredFlag(): boolean {
  try {
    return localStorage.getItem(SERVER_CONFIGURED_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeServerConfiguredFlag(configured: boolean): void {
  try {
    localStorage.setItem(SERVER_CONFIGURED_KEY, configured ? 'true' : 'false');
  } catch {
    // ignore
  }
}

function readOfflineModeFlag(): boolean {
  try {
    return sessionStorage.getItem(OFFLINE_MODE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeOfflineModeFlag(enabled: boolean): void {
  try {
    if (enabled) sessionStorage.setItem(OFFLINE_MODE_KEY, 'true');
    else sessionStorage.removeItem(OFFLINE_MODE_KEY);
  } catch {
    // ignore
  }
}

function loadTheme(): 'light' | 'dark' {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function loadStickyFields(): StickyScanFields {
  try {
    const raw = localStorage.getItem(STICKY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StickyScanFields>;
      return {
        loc: parsed.loc ?? '',
        model: parsed.model ?? '',
        color: parsed.color ?? '',
        type: parsed.type ?? '',
        status: parsed.status ?? '',
        wh: parsed.wh ?? '',
        lot: parsed.lot ?? '',
      };
    }
  } catch {
    // ignore
  }
  return { loc: '', model: '', color: '', type: '', status: '', wh: '', lot: '' };
}

function loadInitialSessionState(): {
  userId: string | null;
  serverSession: StoredServerSession | null;
  notice: string | null;
  offlineMode: boolean;
} {
  const serverSession = readStoredServerSession();
  const offlineMode = readOfflineModeFlag();
  let storedUserId: string | null = null;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw && raw !== 'SIGNED_OUT') storedUserId = raw;
  } catch {
    storedUserId = null;
  }

  if (serverSession) {
    return { userId: serverSession.userId, serverSession, notice: null, offlineMode: false };
  }
  if (offlineMode && storedUserId && !readServerConfiguredFlag()) {
    return { userId: storedUserId, serverSession: null, notice: null, offlineMode: true };
  }
  if (storedUserId) {
    // Had a saved signed-in user ID but no valid server token — sign them out safely without deleting scans
    return {
      userId: null,
      serverSession: null,
      notice: 'Session expired, sign in again.',
      offlineMode: false,
    };
  }
  return { userId: null, serverSession: null, notice: null, offlineMode: false };
}

export interface AddScanInput {
  vin: string;
  loc: LocationCode;
  model: string;
  color: string;
  type: string;
  status: string;
  checks?: Record<string, boolean>;
  wh: string;
  lot: string;
  rem: string;
}

export type AddScanResult =
  | { ok: true; record: ScanRecord }
  | { ok: false; reason: 'duplicate'; existing: ScanRecord }
  | { ok: false; reason: 'invalid' | 'forbidden'; message: string };

/**
 * Merges remote server scans into local state WITHOUT ever overwriting local
 * scans whose sync status is 'pending' or 'failed'.
 */
export function mergeScansPreservingUnsynced(
  localScans: ScanRecord[],
  remoteScans: ScanRecord[],
  scopeLoc: LocationCode | '',
): ScanRecord[] {
  const unsyncedLocal = new Map<string, ScanRecord>();
  const otherLocSynced: ScanRecord[] = [];

  for (const s of localScans) {
    const norm = normalizeScanRecord(s);
    if (norm.sync !== 'synced') {
      unsyncedLocal.set(norm.id, norm);
    } else if (scopeLoc && norm.loc !== scopeLoc) {
      // Preserve synced scans from other locations when merging a single-location response
      otherLocSynced.push(norm);
    }
  }

  const merged = new Map<string, ScanRecord>();
  for (const s of otherLocSynced) {
    merged.set(s.id, s);
  }
  for (const s of remoteScans) {
    const norm = normalizeScanRecord({ ...s, sync: 'synced', syncError: undefined });
    if (!unsyncedLocal.has(norm.id)) {
      merged.set(norm.id, norm);
    }
  }
  for (const [id, s] of unsyncedLocal.entries()) {
    merged.set(id, s);
  }

  return Array.from(merged.values()).sort((a, b) => b.at - a.at);
}

export function useInventoryStore() {
  const initialSession = useMemo(() => loadInitialSessionState(), []);
  const [state, setState] = useState<InventoryState>(loadState);
  const stateRef = useRef<InventoryState>(state);
  stateRef.current = state;

  const [currentUserId, setCurrentUserId] = useState<string | null>(initialSession.userId);
  const [locationFilter, setLocationFilter] = useState<LocationCode | ''>('');
  const [theme, setTheme] = useState<'light' | 'dark'>(loadTheme);
  const [stickyFields, setStickyFieldsState] = useState<StickyScanFields>(loadStickyFields);
  const [supabaseStatus, setSupabaseStatus] = useState<SupabaseStatus | null>(null);
  const [connectionState, setConnectionState] = useState<ConnectionState>(
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
  );
  const [syncingOutbox, setSyncingOutbox] = useState(false);
  const [pendingMutationCount, setPendingMutationCount] = useState<number>(() => loadMutationOutbox().length);
  const [migrationProgress, setMigrationProgress] = useState<MigrationProgress | null>(null);
  const [hasServerSession, setHasServerSession] = useState<boolean>(Boolean(initialSession.serverSession));
  const [sessionNotice, setSessionNotice] = useState<string | null>(initialSession.notice);
  const [isOfflineMode, setIsOfflineMode] = useState<boolean>(initialSession.offlineMode);

  const supabaseReadyRef = useRef(false);
  const serverConfiguredRef = useRef(readServerConfiguredFlag());
  // Kept in sessionStorage so page refresh preserves the shift session without using localStorage
  const serverTokenRef = useRef<string | null>(initialSession.serverSession?.token ?? null);
  const mutationOutboxRef = useRef<OutboxMutation[]>(loadMutationOutbox());
  const outboxRunningRef = useRef(false);
  const mutationRunningRef = useRef(false);
  const syncRunningRef = useRef(false);
  const migrationRunningRef = useRef(false);
  const backoffAttemptRef = useRef(0);
  const lastFocusSyncRef = useRef(0);

  const updateState = useCallback((updater: (prev: InventoryState) => InventoryState) => {
    setState((prev) => {
      const next = updater(prev);
      stateRef.current = next;
      return next;
    });
  }, []);

  const clearSessionNotice = useCallback(() => {
    setSessionNotice(null);
  }, []);

  const expireSession = useCallback((message = 'Session expired, sign in again.') => {
    serverTokenRef.current = null;
    saveStoredServerSession(null);
    writeOfflineModeFlag(false);
    setHasServerSession(false);
    setIsOfflineMode(false);
    setSessionNotice(message);
    setCurrentUserId(null);
  }, []);

  const mergeRemoteState = useCallback(
    (remote: InventoryState, scope: { role: UserRole; loc: LocationCode | '' }) => {
      const isFullAdmin = scope.role === 'admin' && !scope.loc;
      const scopeLoc = isFullAdmin ? '' : scope.loc;

      updateState((prev) => {
        const mergedScans = mergeScansPreservingUnsynced(prev.scans, Array.isArray(remote.scans) ? remote.scans : [], scopeLoc);

        const nextRefs = isFullAdmin
          ? remote.refs
          : [
              ...prev.refs.filter((r) => scopeLoc && r.loc !== scopeLoc),
              ...(Array.isArray(remote.refs) ? remote.refs : []),
            ];

        const nextDups = isFullAdmin
          ? remote.dups
          : [
              ...(Array.isArray(remote.dups) ? remote.dups : []),
              ...prev.dups.filter((d) => scopeLoc && d.loc !== scopeLoc),
            ].slice(0, 500);

        const nextRefMeta: Partial<Record<LocationCode, RefMeta>> = isFullAdmin
          ? (remote.settings.refs ?? {})
          : {
              ...prev.settings.refs,
              ...(remote.settings.refs ?? {}),
            };

        const nextUsers = isFullAdmin
          ? (remote.users.length > 0 ? remote.users : prev.users.length > 0 ? prev.users : DEFAULT_USERS)
          : (() => {
              const remoteSelf = remote.users[0];
              if (!remoteSelf) return prev.users;
              return prev.users.some((u) => u.id === remoteSelf.id)
                ? prev.users.map((u) => (u.id === remoteSelf.id ? remoteSelf : u))
                : [remoteSelf, ...prev.users];
            })();

        const nextLogs = isFullAdmin
          ? remote.logs
          : (() => {
              const byId = new Map<string, ActivityLog>();
              for (const l of prev.logs) byId.set(l.id, l);
              for (const l of remote.logs ?? []) byId.set(l.id, l);
              return Array.from(byId.values()).sort((a, b) => b.at - a.at).slice(0, 500);
            })();

        return {
          scans: mergedScans,
          refs: nextRefs,
          dups: nextDups,
          logs: nextLogs,
          users: nextUsers,
          settings: {
            sheetUrl: prev.settings.sheetUrl,
            refs: nextRefMeta,
            catalog: normalizeCatalog(remote.settings.catalog),
          },
        };
      });
    },
    [updateState],
  );

  const updateMutationOutbox = useCallback((next: OutboxMutation[]) => {
    const safe = next.map(sanitizeMutationForStorage);
    mutationOutboxRef.current = safe;
    saveMutationOutbox(safe);
    setPendingMutationCount(safe.length);
  }, []);

  const enqueueMutation = useCallback(
    (entry: OutboxMutation) => {
      let queue = [...mutationOutboxRef.current];
      if (entry.kind === 'catalog') {
        queue = queue.filter((m) => m.kind !== 'catalog');
      } else if (entry.kind === 'refs' || entry.kind === 'clear_refs') {
        queue = queue.filter((m) => !((m.kind === 'refs' || m.kind === 'clear_refs') && m.loc === entry.loc));
      } else if (entry.kind === 'clear_inventory') {
        queue = queue.filter(
          (m) =>
            m.kind !== 'refs' &&
            m.kind !== 'clear_refs' &&
            m.kind !== 'delete_scan' &&
            m.kind !== 'update_scan_sync' &&
            m.kind !== 'mark_all_synced',
        );
      } else if (entry.kind === 'delete_scan') {
        queue = queue.filter((m) => !(m.kind === 'update_scan_sync' && m.vin === entry.vin));
      }
      queue.push(sanitizeMutationForStorage(entry));
      updateMutationOutbox(queue);
    },
    [updateMutationOutbox],
  );

  const checkSupabaseConnection = useCallback(async (retries = 3): Promise<SupabaseStatus> => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const offlineStatus: SupabaseStatus = {
        configured: serverConfiguredRef.current,
        connected: false,
        schemaReady: false,
        needsBootstrap: false,
        code: 'network_error',
        message: 'Cannot reach server, retrying.',
      };
      setSupabaseStatus(offlineStatus);
      supabaseReadyRef.current = false;
      setConnectionState('offline');
      return offlineStatus;
    }

    const status = await fetchSupabaseStatus(retries);
    setSupabaseStatus(status);
    if (status.configured) {
      serverConfiguredRef.current = true;
      writeServerConfiguredFlag(true);
      // If server IS configured, never stay in offline local-preview mode
      if (readOfflineModeFlag()) {
        writeOfflineModeFlag(false);
        setIsOfflineMode(false);
      }
    }
    const ready = Boolean(status.connected && status.schemaReady);
    supabaseReadyRef.current = ready;
    if (ready) {
      backoffAttemptRef.current = 0;
      setConnectionState('online');
    } else if (status.code === 'network_error' || status.code === 'unreachable') {
      setConnectionState(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting');
    } else {
      setConnectionState(status.connected ? 'online' : 'offline');
    }
    return status;
  }, []);

  /**
   * Outbox worker: pushes every pending or failed scan in chronological order
   * (oldest first) until it succeeds or hits a retryable/auth error.
   */
  const flushOutbox = useCallback(
    async (options?: { onlyVin?: string; tokenOverride?: string }): Promise<{
      synced: number;
      failed: number;
      stoppedByAuth: boolean;
      stoppedByNetwork: boolean;
    }> => {
      const token = options?.tokenOverride ?? serverTokenRef.current;
      if (!token) {
        return { synced: 0, failed: 0, stoppedByAuth: false, stoppedByNetwork: false };
      }
      if (outboxRunningRef.current) {
        return { synced: 0, failed: 0, stoppedByAuth: false, stoppedByNetwork: false };
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('offline');
        return { synced: 0, failed: 0, stoppedByAuth: false, stoppedByNetwork: true };
      }

      const queue = stateRef.current.scans
        .filter((s) => {
          if (options?.onlyVin) return s.id === options.onlyVin;
          return s.sync === 'pending' || s.sync === 'failed';
        })
        .sort((a, b) => a.at - b.at);

      if (queue.length === 0) {
        return { synced: 0, failed: 0, stoppedByAuth: false, stoppedByNetwork: false };
      }

      outboxRunningRef.current = true;
      setSyncingOutbox(true);
      let synced = 0;
      let failed = 0;
      let stoppedByAuth = false;
      let stoppedByNetwork = false;

      try {
        for (const item of queue) {
          const res = await apiCreateScan({ ...item, sync: 'synced' }, token);
          if (res.ok) {
            synced += 1;
            supabaseReadyRef.current = true;
            setConnectionState('online');
            backoffAttemptRef.current = 0;
            updateState((prev) => ({
              ...prev,
              scans: prev.scans.map((s) =>
                s.id === item.id ? { ...s, sync: 'synced', syncError: undefined } : s,
              ),
            }));
            continue;
          }

          if (res.status === 401 || res.code === 'expired' || res.code === 'unauthorized') {
            stoppedByAuth = true;
            expireSession(res.message || 'Session expired, sign in again.');
            break;
          }

          failed += 1;
          const errMessage = res.message || 'Failed to sync scan.';
          updateState((prev) => ({
            ...prev,
            scans: prev.scans.map((s) =>
              s.id === item.id ? { ...s, sync: 'failed', syncError: errMessage } : s,
            ),
          }));

          if (res.retryable || res.status === 0 || res.status >= 500) {
            stoppedByNetwork = true;
            setConnectionState(
              typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
            );
            break;
          }
        }
      } finally {
        outboxRunningRef.current = false;
        setSyncingOutbox(false);
      }

      return { synced, failed, stoppedByAuth, stoppedByNetwork };
    },
    [expireSession, updateState],
  );

  /**
   * Mutation outbox worker: flushes queued dups, logs, catalog, refs, scan deletes/status updates,
   * and non-password user changes sequentially in FIFO order.
   */
  const flushMutationOutbox = useCallback(
    async (options?: { tokenOverride?: string }): Promise<{
      processed: number;
      stoppedByAuth: boolean;
      stoppedByNetwork: boolean;
    }> => {
      const token = options?.tokenOverride ?? serverTokenRef.current;
      if (!token || mutationRunningRef.current) {
        return { processed: 0, stoppedByAuth: false, stoppedByNetwork: false };
      }
      if (mutationOutboxRef.current.length === 0) {
        return { processed: 0, stoppedByAuth: false, stoppedByNetwork: false };
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('offline');
        return { processed: 0, stoppedByAuth: false, stoppedByNetwork: true };
      }

      mutationRunningRef.current = true;
      let processed = 0;
      let stoppedByAuth = false;
      let stoppedByNetwork = false;

      try {
        while (mutationOutboxRef.current.length > 0) {
          const item = mutationOutboxRef.current[0];
          let res:
            | { ok: true }
            | { ok: false; status: number; code?: string; message: string; retryable?: boolean };

          switch (item.kind) {
            case 'dup':
              res = await apiCreateDup(item.payload, token);
              break;
            case 'log':
              res = await apiCreateLog(item.payload, token);
              break;
            case 'catalog':
              res = await apiSaveCatalog(item.payload, token);
              break;
            case 'refs':
              res = await apiReplaceRefs(item.loc, item.items, item.meta, token);
              break;
            case 'clear_refs':
              res = await apiClearRefs(item.loc, token);
              break;
            case 'create_user':
              res = await apiCreateUser(item.payload, token);
              break;
            case 'update_user':
              res = await apiUpdateUser(item.userId, item.patch, token);
              break;
            case 'delete_user':
              res = await apiDeleteUser(item.userId, token);
              break;
            case 'delete_scan':
              res = await apiDeleteScan(item.vin, token);
              break;
            case 'update_scan_sync':
              res = await apiUpdateScanSync(item.vin, item.sync, token);
              break;
            case 'mark_all_synced':
              res = await apiMarkAllSynced(item.loc, token);
              break;
            case 'clear_inventory':
              res = await apiClearInventory(token);
              break;
          }

          if (res.ok) {
            processed += 1;
            supabaseReadyRef.current = true;
            setConnectionState('online');
            backoffAttemptRef.current = 0;
            updateMutationOutbox(mutationOutboxRef.current.slice(1));
            continue;
          }

          if (res.status === 401 || res.code === 'expired' || res.code === 'unauthorized') {
            stoppedByAuth = true;
            expireSession(res.message || 'Session expired, sign in again.');
            break;
          }

          if (res.retryable || res.status === 0 || res.status >= 500) {
            stoppedByNetwork = true;
            setConnectionState(
              typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
            );
            break;
          }

          // Permanent client error (400/403/404/409): drop item so it never blocks subsequent mutations
          updateMutationOutbox(mutationOutboxRef.current.slice(1));
        }
      } finally {
        mutationRunningRef.current = false;
      }

      return { processed, stoppedByAuth, stoppedByNetwork };
    },
    [expireSession, updateMutationOutbox],
  );

  /**
   * One-time automatic migration: uploads any localStorage scans not already present on the server.
   * Skips VINs that already exist on Supabase and clears pending migration items only after server confirmation.
   */
  const runOneTimeMigration = useCallback(
    async (
      token: string,
      remoteScans: ScanRecord[],
      scope: { role: UserRole; loc: LocationCode | '' },
    ): Promise<boolean> => {
      if (isMigrationDone() || migrationRunningRef.current) return false;

      const remoteVins = new Set(remoteScans.map((s) => s.id));
      const isFullAdmin = scope.role === 'admin' && !scope.loc;
      const scopeLoc = isFullAdmin ? '' : scope.loc;

      const savedPending = readPendingMigration();
      const source = savedPending.length > 0 ? savedPending : stateRef.current.scans;

      const candidates = source
        .filter((s) => {
          if (remoteVins.has(s.id)) return false;
          if (scopeLoc && s.loc !== scopeLoc) return false;
          return true;
        })
        .sort((a, b) => a.at - b.at);

      if (candidates.length === 0) {
        markMigrationDone();
        return false;
      }

      migrationRunningRef.current = true;
      let remaining = [...candidates];
      savePendingMigration(remaining);
      setMigrationProgress({ total: candidates.length, done: 0 });
      let done = 0;
      let uploadedAny = false;

      try {
        for (const rec of candidates) {
          const res = await apiCreateScan({ ...rec, sync: 'synced' }, token);
          if (res.ok) {
            uploadedAny = true;
            done += 1;
            remaining = remaining.filter((item) => item.id !== rec.id);
            savePendingMigration(remaining);
            updateState((prev) => ({
              ...prev,
              scans: prev.scans.map((s) =>
                s.id === rec.id ? { ...s, sync: 'synced', syncError: undefined } : s,
              ),
            }));
            setMigrationProgress({ total: candidates.length, done });
            continue;
          }

          if (res.status === 401 || res.code === 'expired' || res.code === 'unauthorized') {
            expireSession(res.message || 'Session expired, sign in again.');
            return false;
          }

          if (res.retryable || res.status === 0 || res.status >= 500) {
            setConnectionState(
              typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
            );
            return false;
          }

          // 409 conflict or permanent validation error: record failure locally and advance so rest migrate
          done += 1;
          remaining = remaining.filter((item) => item.id !== rec.id);
          savePendingMigration(remaining);
          updateState((prev) => ({
            ...prev,
            scans: prev.scans.map((s) =>
              s.id === rec.id
                ? { ...s, sync: 'failed', syncError: res.message || 'Could not migrate record.' }
                : s,
            ),
          }));
          setMigrationProgress({ total: candidates.length, done });
        }

        markMigrationDone();
        return uploadedAny;
      } finally {
        migrationRunningRef.current = false;
        setMigrationProgress(null);
      }
    },
    [expireSession, updateState],
  );

  /**
   * Pushes unsynced local scans and queued mutations first, then pulls role-scoped server data
   * and merges without overwriting any local scan where sync !== 'synced'.
   */
  const syncWithServer = useCallback(
    async (options?: {
      tokenOverride?: string;
      roleFallback?: UserRole;
      locFallback?: LocationCode | '';
    }): Promise<{ ok: true; synced: number; scanCount: number } | { ok: false; message: string }> => {
      const token = options?.tokenOverride ?? serverTokenRef.current;
      if (!token) {
        return { ok: false, message: 'Sign in with your server account to sync.' };
      }
      if (syncRunningRef.current) {
        return { ok: false, message: 'Sync already in progress.' };
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('offline');
        return { ok: false, message: 'Cannot reach server, retrying.' };
      }

      syncRunningRef.current = true;
      try {
        // Step 1: Flush scan outbox and queued mutations first
        const outbox = await flushOutbox({ tokenOverride: token });
        if (outbox.stoppedByAuth) {
          return { ok: false, message: 'Session expired, sign in again.' };
        }
        if (outbox.stoppedByNetwork) {
          return { ok: false, message: 'Cannot reach server, retrying.' };
        }

        const muts = await flushMutationOutbox({ tokenOverride: token });
        if (muts.stoppedByAuth) {
          return { ok: false, message: 'Session expired, sign in again.' };
        }
        if (muts.stoppedByNetwork) {
          return { ok: false, message: 'Cannot reach server, retrying.' };
        }

        // Step 2: Pull role-scoped server state and merge
        const remote = await fetchRoleScopedSync(token);
        if (!remote.ok) {
          if (remote.status === 401 || remote.code === 'expired' || remote.code === 'unauthorized') {
            expireSession(remote.message || 'Session expired, sign in again.');
            return { ok: false, message: 'Session expired, sign in again.' };
          }
          if (remote.retryable || remote.status === 0 || remote.status >= 500) {
            setConnectionState(
              typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
            );
          }
          return { ok: false, message: remote.message };
        }

        const scope = remote.scope ?? {
          role: options?.roleFallback ?? 'viewer',
          loc: options?.locFallback ?? '',
        };

        supabaseReadyRef.current = true;
        serverConfiguredRef.current = true;
        writeServerConfiguredFlag(true);
        backoffAttemptRef.current = 0;
        setConnectionState('online');
        setSupabaseStatus({
          configured: true,
          connected: true,
          schemaReady: true,
          needsBootstrap: false,
          scanCount: remote.state.scans.length,
          message: 'Connected to Supabase.',
        });

        // Step 3: Run one-time migration before merging so local-only records are uploaded cleanly
        const migratedAny = await runOneTimeMigration(token, remote.state.scans, scope);
        if (migratedAny) {
          const refreshed = await fetchRoleScopedSync(token);
          if (refreshed.ok) {
            mergeRemoteState(refreshed.state, refreshed.scope ?? scope);
            return { ok: true, synced: outbox.synced, scanCount: refreshed.state.scans.length };
          }
        }

        mergeRemoteState(remote.state, scope);
        return { ok: true, synced: outbox.synced, scanCount: remote.state.scans.length };
      } finally {
        syncRunningRef.current = false;
      }
    },
    [expireSession, flushMutationOutbox, flushOutbox, mergeRemoteState, runOneTimeMigration],
  );

  // Initial status check (+ cold-start retries) and automatic sync if a sessionStorage token survived refresh
  useEffect(() => {
    let active = true;
    (async () => {
      const status = await checkSupabaseConnection(3);
      if (!active) return;
      if (status.connected && status.schemaReady && serverTokenRef.current) {
        await syncWithServer();
      }
    })();
    return () => {
      active = false;
    };
  }, [checkSupabaseConnection, syncWithServer]);

  // Periodic status check (30s when online, exponential backoff when disconnected)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const schedule = () => {
      if (cancelled) return;
      const isOnlineLike = connectionState === 'online';
      const delayMs = isOnlineLike
        ? STATUS_INTERVAL_MS
        : Math.min(STATUS_INTERVAL_MS, 2000 * 2 ** backoffAttemptRef.current);

      timer = setTimeout(async () => {
        if (cancelled) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          schedule();
          return;
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setConnectionState('offline');
          schedule();
          return;
        }
        const prevReady = supabaseReadyRef.current;
        const status = await checkSupabaseConnection(1);
        if (!status.connected || !status.schemaReady) {
          backoffAttemptRef.current = Math.min(backoffAttemptRef.current + 1, 5);
        } else if (!prevReady && serverTokenRef.current) {
          await syncWithServer();
        }
        schedule();
      }, delayMs);
    };

    schedule();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [checkSupabaseConnection, connectionState, syncWithServer]);

  // Periodic scan refresh + outbox retry when signed in with server session
  useEffect(() => {
    if (!hasServerSession) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('offline');
        return;
      }
      if (!serverTokenRef.current) return;
      void syncWithServer();
    }, REFRESH_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [hasServerSession, syncWithServer]);

  // Browser online / offline, tab visibilitychange, and window focus listeners
  useEffect(() => {
    const handleOnline = () => {
      setConnectionState('reconnecting');
      backoffAttemptRef.current = 0;
      void (async () => {
        const status = await checkSupabaseConnection(2);
        if (status.connected && status.schemaReady && serverTokenRef.current) {
          await syncWithServer();
        }
      })();
    };

    const handleOffline = () => {
      setConnectionState('offline');
    };

    const handleFocusOrVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastFocusSyncRef.current < FOCUS_THROTTLE_MS) return;
      lastFocusSyncRef.current = now;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('offline');
        return;
      }
      void (async () => {
        const status = await checkSupabaseConnection(1);
        if (status.connected && status.schemaReady && serverTokenRef.current) {
          await syncWithServer();
        }
      })();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [checkSupabaseConnection, syncWithServer]);

  const unsyncedCount = useMemo(
    () => state.scans.filter((s) => s.sync !== 'synced').length,
    [state.scans],
  );

  // Exponential backoff retry timer whenever unsynced scans or queued mutations exist
  useEffect(() => {
    if (!hasServerSession || (unsyncedCount === 0 && pendingMutationCount === 0)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const delayMs = Math.min(30_000, 3_000 * 2 ** Math.min(backoffAttemptRef.current, 4));
    const timer = setTimeout(() => {
      if (!serverTokenRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setConnectionState('offline');
        return;
      }
      void (async () => {
        const scanRes = await flushOutbox();
        if (scanRes.stoppedByAuth) return;
        if (scanRes.stoppedByNetwork) {
          backoffAttemptRef.current = Math.min(backoffAttemptRef.current + 1, 5);
          return;
        }
        const mutRes = await flushMutationOutbox();
        if (mutRes.stoppedByNetwork) {
          backoffAttemptRef.current = Math.min(backoffAttemptRef.current + 1, 5);
        }
      })();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [flushMutationOutbox, flushOutbox, hasServerSession, unsyncedCount, pendingMutationCount, connectionState]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore quota errors
    }
  }, [state]);

  useEffect(() => {
    try {
      localStorage.setItem(SESSION_KEY, currentUserId ?? 'SIGNED_OUT');
    } catch {
      // ignore
    }
  }, [currentUserId]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem(STICKY_KEY, JSON.stringify(stickyFields));
    } catch {
      // ignore
    }
  }, [stickyFields]);

  const currentUser = useMemo(
    () => state.users.find((u) => u.id === currentUserId) ?? null,
    [state.users, currentUserId],
  );

  // Auto-set Scanning tab location whenever the active user or their assigned location changes
  useEffect(() => {
    if (!currentUser) return;
    if (currentUser.loc) {
      setStickyFieldsState((prev) => (prev.loc === currentUser.loc ? prev : { ...prev, loc: currentUser.loc }));
      if (currentUser.role !== 'admin') {
        setLocationFilter(currentUser.loc);
      }
    } else if (currentUser.role !== 'admin') {
      setStickyFieldsState((prev) => (prev.loc === '' ? prev : { ...prev, loc: '' }));
      setLocationFilter('');
    }
  }, [currentUser?.id, currentUser?.loc, currentUser?.role]);

  const effectiveLocationFilter: LocationCode | '' = useMemo(() => {
    if (!currentUser) return '';
    if (currentUser.role === 'admin') return locationFilter;
    return currentUser.loc;
  }, [currentUser, locationFilter]);

  const scopedScans = useMemo(
    () => (effectiveLocationFilter ? state.scans.filter((s) => s.loc === effectiveLocationFilter) : state.scans),
    [state.scans, effectiveLocationFilter],
  );

  const scopedRefs = useMemo(
    () => (effectiveLocationFilter ? state.refs.filter((r) => r.loc === effectiveLocationFilter) : state.refs),
    [state.refs, effectiveLocationFilter],
  );

  const scopedDups = useMemo(
    () => (effectiveLocationFilter ? state.dups.filter((d) => d.loc === effectiveLocationFilter) : state.dups),
    [state.dups, effectiveLocationFilter],
  );

  const appendLog = useCallback((logs: ActivityLog[], user: string, act: string, vin: string, status: LogStatus = 'OK'): ActivityLog[] => {
    const entry: ActivityLog = {
      id: uid('log'),
      user,
      act,
      vin,
      status,
      at: Date.now(),
    };
    return [entry, ...logs].slice(0, 500);
  }, []);

  const recordLog = useCallback(
    (act: string, vin = '', status: LogStatus = 'OK') => {
      const actor = currentUser?.name ?? 'System';
      const entry: ActivityLog = {
        id: uid('log'),
        user: actor,
        act,
        vin,
        status,
        at: Date.now(),
      };
      updateState((prev) => ({
        ...prev,
        logs: [entry, ...prev.logs].slice(0, 500),
      }));
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: entry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
    },
    [currentUser?.name, enqueueMutation, flushMutationOutbox, updateState],
  );

  const addScan = useCallback(
    (input: AddScanInput): AddScanResult => {
      if (!currentUser || !currentUser.active || (currentUser.role !== 'admin' && currentUser.role !== 'encoder')) {
        return { ok: false, reason: 'forbidden', message: 'Your role does not have permission to record scans.' };
      }
      const vin = normalizeVin(input.vin);
      if (vin.length < 5) {
        return { ok: false, reason: 'invalid', message: 'Enter a valid VIN (at least 5 characters).' };
      }
      if (!input.loc) {
        return { ok: false, reason: 'invalid', message: 'Select a location before recording.' };
      }
      if (currentUser.role !== 'admin' && currentUser.loc !== input.loc) {
        return { ok: false, reason: 'forbidden', message: 'You can only scan for your assigned location.' };
      }

      const existing = stateRef.current.scans.find((s) => s.id === vin);
      if (existing) {
        const dupEntry = {
          id: uid('dup'),
          vin,
          by: currentUser.name,
          at: Date.now(),
          loc: input.loc,
        };
        const logEntry: ActivityLog = {
          id: uid('log'),
          user: currentUser.name,
          act: 'Duplicate attempt',
          vin,
          status: 'BLOCKED',
          at: Date.now(),
        };
        updateState((prev) => ({
          ...prev,
          dups: [dupEntry, ...prev.dups],
          logs: [logEntry, ...prev.logs].slice(0, 500),
        }));
        enqueueMutation({ id: uid('mut'), kind: 'dup', payload: dupEntry, at: Date.now() });
        enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
        if (serverTokenRef.current) {
          void flushMutationOutbox();
        }
        return { ok: false, reason: 'duplicate', existing };
      }

      const trimmedType = input.type.trim();
      const allowedItems = getChecklistForType(trimmedType);
      const checks: Record<string, boolean> = {};
      for (const item of allowedItems) {
        checks[item] = input.checks?.[item] === true;
      }

      // Always write locally first as 'pending' (durable outbox)
      const record: ScanRecord = {
        id: vin,
        model: input.model.trim(),
        color: input.color.trim(),
        type: trimmedType,
        status: input.status.trim(),
        checks,
        wh: input.wh.trim(),
        lot: input.lot.trim(),
        rem: input.rem.trim(),
        by: currentUser.name,
        at: Date.now(),
        sync: 'pending',
        loc: input.loc,
      };
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: 'Scan recorded',
        vin,
        status: 'OK',
        at: Date.now(),
      };

      updateState((prev) => ({
        ...prev,
        scans: [record, ...prev.scans],
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));

      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });

      // Trigger outbox flush asynchronously whenever a server token exists
      if (serverTokenRef.current) {
        void flushOutbox();
        void flushMutationOutbox();
      }

      return { ok: true, record };
    },
    [currentUser, enqueueMutation, flushMutationOutbox, flushOutbox, updateState],
  );

  const retryScan = useCallback(
    async (vin: string) => {
      if (!serverTokenRef.current) return;
      updateState((prev) => ({
        ...prev,
        scans: prev.scans.map((s) =>
          s.id === vin ? { ...s, sync: 'pending', syncError: undefined } : s,
        ),
      }));
      await flushOutbox({ onlyVin: vin });
    },
    [flushOutbox, updateState],
  );

  const retryAllUnsynced = useCallback(async () => {
    if (!serverTokenRef.current) return;
    backoffAttemptRef.current = 0;
    updateState((prev) => ({
      ...prev,
      scans: prev.scans.map((s) =>
        s.sync === 'failed' ? { ...s, sync: 'pending', syncError: undefined } : s,
      ),
    }));
    const scanRes = await flushOutbox();
    if (!scanRes.stoppedByAuth && !scanRes.stoppedByNetwork) {
      await flushMutationOutbox();
    }
  }, [flushMutationOutbox, flushOutbox, updateState]);

  const deleteScan = useCallback(
    (vin: string) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: 'Scan deleted',
        vin,
        status: 'WARN',
        at: Date.now(),
      };
      updateState((prev) => ({
        ...prev,
        scans: prev.scans.filter((s) => s.id !== vin),
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));
      enqueueMutation({ id: uid('mut'), kind: 'delete_scan', vin, at: Date.now() });
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
    },
    [currentUser, enqueueMutation, flushMutationOutbox, updateState],
  );

  const updateScanSync = useCallback(
    (vin: string, sync: SyncStatus) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: `Sync status: ${sync}`,
        vin,
        status: 'OK',
        at: Date.now(),
      };
      updateState((prev) => ({
        ...prev,
        scans: prev.scans.map((s) =>
          s.id === vin ? { ...s, sync, syncError: sync === 'synced' ? undefined : s.syncError } : s,
        ),
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));
      enqueueMutation({ id: uid('mut'), kind: 'update_scan_sync', vin, sync, at: Date.now() });
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
    },
    [currentUser, enqueueMutation, flushMutationOutbox, updateState],
  );

  const markAllPendingSynced = useCallback(() => {
    if (!currentUser || currentUser.role !== 'admin') return;
    let count = 0;
    let logEntry: ActivityLog | null = null;
    updateState((prev) => {
      const nextScans = prev.scans.map((s) => {
        if (s.sync !== 'synced' && (!effectiveLocationFilter || s.loc === effectiveLocationFilter)) {
          count += 1;
          return { ...s, sync: 'synced' as SyncStatus, syncError: undefined };
        }
        return s;
      });
      if (count > 0) {
        logEntry = {
          id: uid('log'),
          user: currentUser.name,
          act: 'Marked scans synced',
          vin: `${count} VINs`,
          status: 'OK',
          at: Date.now(),
        };
      }
      return {
        ...prev,
        scans: nextScans,
        logs: logEntry ? [logEntry, ...prev.logs].slice(0, 500) : prev.logs,
      };
    });
    enqueueMutation({ id: uid('mut'), kind: 'mark_all_synced', loc: effectiveLocationFilter, at: Date.now() });
    if (logEntry) {
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
    }
    if (serverTokenRef.current) {
      void flushMutationOutbox();
    }
  }, [currentUser, effectiveLocationFilter, enqueueMutation, flushMutationOutbox, updateState]);

  const replaceRefsForLocation = useCallback(
    (loc: LocationCode, items: RefRecord[], dups: string[], fileName: string, totalRows: number) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      const meta: RefMeta = {
        file: fileName,
        at: Date.now(),
        by: currentUser.name,
        dups,
        totalRows,
        uniqueCount: items.length,
      };
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: 'Reference upload',
        vin: `${loc}: ${items.length} VINs`,
        status: 'OK',
        at: Date.now(),
      };
      updateState((prev) => {
        const otherRefs = prev.refs.filter((r) => r.loc !== loc);
        return {
          ...prev,
          refs: [...otherRefs, ...items],
          settings: {
            ...prev.settings,
            refs: {
              ...prev.settings.refs,
              [loc]: meta,
            },
          },
          logs: [logEntry, ...prev.logs].slice(0, 500),
        };
      });
      enqueueMutation({ id: uid('mut'), kind: 'refs', loc, items, meta, at: Date.now() });
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
    },
    [currentUser, enqueueMutation, flushMutationOutbox, updateState],
  );

  const clearRefsForLocation = useCallback(
    (loc: LocationCode) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: 'Reference cleared',
        vin: loc,
        status: 'WARN',
        at: Date.now(),
      };
      updateState((prev) => {
        const nextRefMeta = { ...prev.settings.refs };
        delete nextRefMeta[loc];
        return {
          ...prev,
          refs: prev.refs.filter((r) => r.loc !== loc),
          settings: { ...prev.settings, refs: nextRefMeta },
          logs: [logEntry, ...prev.logs].slice(0, 500),
        };
      });
      enqueueMutation({ id: uid('mut'), kind: 'clear_refs', loc, at: Date.now() });
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
    },
    [currentUser, enqueueMutation, flushMutationOutbox, updateState],
  );

  const createUser = useCallback(
    (input: { name: string; email: string; password: string; role: UserRole; loc: LocationCode | '' }): { ok: true } | { ok: false; message: string } => {
      if (!currentUser || currentUser.role !== 'admin') {
        return { ok: false, message: 'Only administrators can create users.' };
      }
      const name = input.name.trim();
      const email = input.email.trim().toLowerCase();
      if (!name) return { ok: false, message: 'Enter a full name.' };
      if (!email || !email.includes('@')) return { ok: false, message: 'Enter a valid email address.' };
      if (stateRef.current.users.some((u) => u.email.toLowerCase() === email)) {
        return { ok: false, message: 'A user with this email already exists.' };
      }
      if (input.password && input.password.length < 8) {
        return { ok: false, message: 'Password must be at least 8 characters.' };
      }

      const useServer = serverConfiguredRef.current || supabaseReadyRef.current;
      const newUser: UserProfile = {
        id: uid('usr'),
        name,
        email,
        // Never persist plaintext passwords in localStorage when backed by the server
        password: useServer ? undefined : input.password || undefined,
        hasPassword: Boolean(input.password),
        role: input.role,
        active: true,
        loc: input.loc,
        createdAt: Date.now(),
      };
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: 'User created',
        vin: `${name} (${input.role})`,
        status: 'OK',
        at: Date.now(),
      };

      updateState((prev) => ({
        ...prev,
        users: [...prev.users, newUser],
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));

      const nonPasswordPayload = {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        loc: newUser.loc,
        createdAt: newUser.createdAt,
      };

      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });

      if (serverTokenRef.current && input.password) {
        // Send password strictly in memory; if retryable failure occurs, queue only non-password metadata
        const token = serverTokenRef.current;
        void apiCreateUser({ ...nonPasswordPayload, password: input.password }, token).then((res) => {
          if (!res.ok) {
            if (res.status === 401 || res.code === 'expired' || res.code === 'unauthorized') {
              expireSession(res.message || 'Session expired, sign in again.');
            } else if (res.retryable || res.status === 0 || res.status >= 500) {
              enqueueMutation({ id: uid('mut'), kind: 'create_user', payload: nonPasswordPayload, at: Date.now() });
              setConnectionState(
                typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
              );
            }
          }
        });
        void flushMutationOutbox();
      } else {
        enqueueMutation({ id: uid('mut'), kind: 'create_user', payload: nonPasswordPayload, at: Date.now() });
        if (serverTokenRef.current) {
          void flushMutationOutbox();
        }
      }
      return { ok: true };
    },
    [currentUser, enqueueMutation, expireSession, flushMutationOutbox, updateState],
  );

  const updateUser = useCallback(
    (id: string, patch: Partial<Pick<UserProfile, 'name' | 'role' | 'loc' | 'active' | 'password'>>) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      const targetBefore = stateRef.current.users.find((u) => u.id === id);
      if (!targetBefore) return;
      const nextRoleCheck = patch.role ?? targetBefore.role;
      const nextActiveCheck = patch.active ?? targetBefore.active;
      const otherActiveAdminsCheck = stateRef.current.users.filter(
        (u) => u.id !== id && u.role === 'admin' && u.active,
      );
      if (
        targetBefore.role === 'admin' &&
        targetBefore.active &&
        (nextRoleCheck !== 'admin' || !nextActiveCheck) &&
        otherActiveAdminsCheck.length === 0
      ) {
        return;
      }

      const useServer = serverConfiguredRef.current || supabaseReadyRef.current;
      let logEntry: ActivityLog | null = null;
      const changes: string[] = [];
      if (patch.role && patch.role !== targetBefore.role) changes.push(`role → ${patch.role}`);
      const nextLocVal = patch.loc !== undefined ? patch.loc : targetBefore.loc;
      if (patch.loc !== undefined && nextLocVal !== targetBefore.loc) changes.push(`location → ${nextLocVal || 'None'}`);
      if (patch.active !== undefined && patch.active !== targetBefore.active) changes.push(patch.active ? 'activated' : 'deactivated');
      if (patch.password !== undefined) changes.push('password updated');
      if (changes.length > 0) {
        logEntry = {
          id: uid('log'),
          user: currentUser.name,
          act: `User updated (${changes.join(', ')})`,
          vin: targetBefore.name,
          status: 'OK',
          at: Date.now(),
        };
      }

      updateState((prev) => ({
        ...prev,
        users: prev.users.map((u) => {
          if (u.id !== id) return u;
          const nextHasPassword = patch.password !== undefined ? Boolean(patch.password) : u.hasPassword;
          return {
            ...u,
            ...patch,
            password: useServer ? undefined : patch.password !== undefined ? patch.password : u.password,
            hasPassword: nextHasPassword,
            role: nextRoleCheck,
            active: nextActiveCheck,
            loc: nextLocVal,
          };
        }),
        logs: logEntry ? [logEntry, ...prev.logs].slice(0, 500) : prev.logs,
      }));

      const safePatch: Partial<Pick<UserProfile, 'name' | 'role' | 'loc' | 'active'>> = {};
      if (patch.name !== undefined) safePatch.name = patch.name;
      if (patch.role !== undefined) safePatch.role = patch.role;
      if (patch.loc !== undefined) safePatch.loc = patch.loc;
      if (patch.active !== undefined) safePatch.active = patch.active;
      const hasSafePatch = Object.keys(safePatch).length > 0;

      if (logEntry) {
        enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      }

      if (patch.password !== undefined && serverTokenRef.current) {
        // Never persist plaintext password to localStorage outbox
        const token = serverTokenRef.current;
        void apiUpdateUser(id, patch, token).then((res) => {
          if (!res.ok) {
            if (res.status === 401 || res.code === 'expired' || res.code === 'unauthorized') {
              expireSession(res.message || 'Session expired, sign in again.');
            } else if ((res.retryable || res.status === 0 || res.status >= 500) && hasSafePatch) {
              enqueueMutation({ id: uid('mut'), kind: 'update_user', userId: id, patch: safePatch, at: Date.now() });
              setConnectionState(
                typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
              );
            }
          }
        });
        if (logEntry) void flushMutationOutbox();
      } else if (hasSafePatch) {
        enqueueMutation({ id: uid('mut'), kind: 'update_user', userId: id, patch: safePatch, at: Date.now() });
        if (serverTokenRef.current) {
          void flushMutationOutbox();
        }
      } else if (logEntry && serverTokenRef.current) {
        void flushMutationOutbox();
      }
    },
    [currentUser, enqueueMutation, expireSession, flushMutationOutbox, updateState],
  );

  const deleteUser = useCallback(
    (id: string) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      if (id === currentUser.id) return;
      const target = stateRef.current.users.find((u) => u.id === id);
      if (!target) return;
      if (target.role === 'admin' && stateRef.current.users.filter((u) => u.role === 'admin' && u.active).length <= 1) {
        return;
      }
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: 'User removed',
        vin: target.name,
        status: 'WARN',
        at: Date.now(),
      };
      updateState((prev) => ({
        ...prev,
        users: prev.users.filter((u) => u.id !== id),
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));
      enqueueMutation({ id: uid('mut'), kind: 'delete_user', userId: id, at: Date.now() });
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
    },
    [currentUser, enqueueMutation, flushMutationOutbox, updateState],
  );

  const addCatalogItems = useCallback(
    (kind: CatalogKind, rawInput: string): number => {
      if (!currentUser || currentUser.role !== 'admin') return 0;
      const entries = rawInput
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (entries.length === 0) return 0;
      const existing = stateRef.current.settings.catalog[kind];
      const merged = mergeUniqueSorted(existing, entries);
      const addedCount = merged.length - existing.length;
      if (addedCount === 0) return 0;

      const nextCatalog = {
        ...stateRef.current.settings.catalog,
        [kind]: merged,
      };
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: `Catalog ${kind} updated`,
        vin: `+${addedCount} added`,
        status: 'OK',
        at: Date.now(),
      };
      updateState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          catalog: {
            ...prev.settings.catalog,
            [kind]: mergeUniqueSorted(prev.settings.catalog[kind], entries),
          },
        },
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));
      enqueueMutation({ id: uid('mut'), kind: 'catalog', payload: nextCatalog, at: Date.now() });
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
      return addedCount;
    },
    [currentUser, enqueueMutation, flushMutationOutbox, updateState],
  );

  const removeCatalogItem = useCallback(
    (kind: CatalogKind, value: string) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      const singularLabel: Record<CatalogKind, string> = {
        models: 'model',
        colors: 'color',
        types: 'type',
        statuses: 'status',
      };
      const nextCatalog = {
        ...stateRef.current.settings.catalog,
        [kind]: stateRef.current.settings.catalog[kind].filter((v) => v !== value),
      };
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: `Removed ${singularLabel[kind]}`,
        vin: value,
        status: 'WARN',
        at: Date.now(),
      };
      updateState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          catalog: {
            ...prev.settings.catalog,
            [kind]: prev.settings.catalog[kind].filter((v) => v !== value),
          },
        },
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));
      enqueueMutation({ id: uid('mut'), kind: 'catalog', payload: nextCatalog, at: Date.now() });
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
    },
    [currentUser, enqueueMutation, flushMutationOutbox, updateState],
  );

  const importCatalogFromData = useCallback((): { models: number; colors: number; types: number; statuses: number } => {
    if (!currentUser || currentUser.role !== 'admin') {
      return { models: 0, colors: 0, types: 0, statuses: 0 };
    }
    const curr = stateRef.current;
    const foundModels = [
      ...curr.scans.map((s) => s.model),
      ...curr.refs.map((r) => r.model),
    ];
    const foundColors = [
      ...curr.scans.map((s) => s.color),
      ...curr.refs.map((r) => r.color),
    ];
    const foundTypes = curr.scans.map((s) => s.type);
    const foundStatuses = curr.scans.map((s) => s.status);

    const nextModels = mergeUniqueSorted(curr.settings.catalog.models, foundModels);
    const nextColors = mergeUniqueSorted(curr.settings.catalog.colors, foundColors);
    const nextTypes = mergeUniqueSorted(curr.settings.catalog.types, foundTypes);
    const nextStatuses = mergeUniqueSorted(curr.settings.catalog.statuses, foundStatuses);

    const addedModels = nextModels.length - curr.settings.catalog.models.length;
    const addedColors = nextColors.length - curr.settings.catalog.colors.length;
    const addedTypes = nextTypes.length - curr.settings.catalog.types.length;
    const addedStatuses = nextStatuses.length - curr.settings.catalog.statuses.length;

    if (addedModels > 0 || addedColors > 0 || addedTypes > 0 || addedStatuses > 0) {
      const nextCatalog: UnitCatalog = {
        models: nextModels,
        colors: nextColors,
        types: nextTypes,
        statuses: nextStatuses,
      };
      const logEntry: ActivityLog = {
        id: uid('log'),
        user: currentUser.name,
        act: 'Catalog imported from records',
        vin: `+${addedModels} models, +${addedColors} colors, +${addedTypes} types, +${addedStatuses} status`,
        status: 'OK',
        at: Date.now(),
      };
      updateState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          catalog: nextCatalog,
        },
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));
      enqueueMutation({ id: uid('mut'), kind: 'catalog', payload: nextCatalog, at: Date.now() });
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
      if (serverTokenRef.current) {
        void flushMutationOutbox();
      }
    }
    return { models: addedModels, colors: addedColors, types: addedTypes, statuses: addedStatuses };
  }, [currentUser, enqueueMutation, flushMutationOutbox, updateState]);

  const updateSheetUrl = useCallback(
    (url: string) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      updateState((prev) => ({
        ...prev,
        settings: { ...prev.settings, sheetUrl: url.trim() },
        logs: appendLog(prev.logs, currentUser.name, 'Sheet URL updated', url.trim() ? 'configured' : 'cleared', 'OK'),
      }));
    },
    [appendLog, currentUser, updateState],
  );

  const queueBulkWorkspaceSync = useCallback(
    (next: InventoryState, summaryLog: ActivityLog) => {
      enqueueMutation({ id: uid('mut'), kind: 'catalog', payload: next.settings.catalog, at: Date.now() });
      const refsByLoc = new Map<LocationCode, RefRecord[]>();
      for (const ref of next.refs) {
        const list = refsByLoc.get(ref.loc) ?? [];
        list.push(ref);
        refsByLoc.set(ref.loc, list);
      }
      for (const [loc, items] of refsByLoc.entries()) {
        const existingMeta = next.settings.refs[loc];
        const meta: RefMeta = existingMeta ?? {
          file: 'imported',
          at: Date.now(),
          by: currentUser?.name ?? 'Admin',
          dups: [],
          totalRows: items.length,
          uniqueCount: items.length,
        };
        enqueueMutation({ id: uid('mut'), kind: 'refs', loc, items, meta, at: Date.now() });
      }
      for (const dup of next.dups.slice(0, 100)) {
        enqueueMutation({ id: uid('mut'), kind: 'dup', payload: dup, at: Date.now() });
      }
      enqueueMutation({ id: uid('mut'), kind: 'log', payload: summaryLog, at: Date.now() });
      if (serverTokenRef.current) {
        void flushOutbox();
        void flushMutationOutbox();
      }
    },
    [currentUser?.name, enqueueMutation, flushMutationOutbox, flushOutbox],
  );

  const loadSampleData = useCallback(() => {
    const sample = createSampleDataset();
    const curr = stateRef.current;
    const mergedCatalog: UnitCatalog = {
      models: mergeUniqueSorted(curr.settings.catalog.models, [
        ...sample.scans.map((s) => s.model),
        ...sample.refs.map((r) => r.model),
      ]),
      colors: mergeUniqueSorted(curr.settings.catalog.colors, [
        ...sample.scans.map((s) => s.color),
        ...sample.refs.map((r) => r.color),
      ]),
      types: mergeUniqueSorted(
        curr.settings.catalog.types,
        sample.scans.map((s) => s.type),
      ),
      statuses: mergeUniqueSorted(
        curr.settings.catalog.statuses,
        sample.scans.map((s) => s.status),
      ),
    };
    const pendingScans = sample.scans.map((s) =>
      normalizeScanRecord({ ...s, sync: 'pending', syncError: undefined }),
    );
    const summaryLog: ActivityLog = {
      id: uid('log'),
      user: currentUser?.name ?? 'System',
      act: 'Sample dataset loaded',
      vin: `${pendingScans.length} scans / ${sample.refs.length} refs`,
      status: 'OK',
      at: Date.now(),
    };
    const nextState: InventoryState = {
      ...curr,
      scans: pendingScans,
      refs: sample.refs,
      dups: sample.dups,
      settings: {
        ...curr.settings,
        refs: sample.settings.refs,
        catalog: mergedCatalog,
      },
      logs: [summaryLog, ...sample.logs].slice(0, 500),
    };
    updateState(() => nextState);
    queueBulkWorkspaceSync(nextState, summaryLog);
  }, [currentUser?.name, queueBulkWorkspaceSync, updateState]);

  const clearInventoryData = useCallback(() => {
    if (!currentUser || currentUser.role !== 'admin') return;
    const logEntry: ActivityLog = {
      id: uid('log'),
      user: currentUser.name,
      act: 'Inventory data cleared',
      vin: 'All locations',
      status: 'WARN',
      at: Date.now(),
    };
    updateState((prev) => ({
      ...prev,
      scans: [],
      refs: [],
      dups: [],
      settings: { ...prev.settings, refs: {} },
      logs: [logEntry],
    }));
    enqueueMutation({ id: uid('mut'), kind: 'clear_inventory', at: Date.now() });
    enqueueMutation({ id: uid('mut'), kind: 'log', payload: logEntry, at: Date.now() });
    if (serverTokenRef.current) {
      void flushMutationOutbox();
    }
  }, [currentUser, enqueueMutation, flushMutationOutbox, updateState]);

  const exportBackupJson = useCallback(() => {
    const blob = new Blob([JSON.stringify(stateRef.current, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vin-cycle-count-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    recordLog('JSON backup exported', '');
  }, [recordLog]);

  const importBackupJson = useCallback(
    async (file: File): Promise<{ ok: true } | { ok: false; message: string }> => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as Partial<InventoryState>;
        if (!Array.isArray(parsed.scans) || !Array.isArray(parsed.refs) || !Array.isArray(parsed.users)) {
          return { ok: false, message: 'Invalid backup file format.' };
        }
        const pendingScans = parsed.scans.map((s) =>
          normalizeScanRecord({ ...s, sync: 'pending', syncError: undefined }),
        );
        const summaryLog: ActivityLog = {
          id: uid('log'),
          user: currentUser?.name ?? 'Admin',
          act: 'JSON backup restored',
          vin: `${pendingScans.length} scans`,
          status: 'OK',
          at: Date.now(),
        };
        const restored: InventoryState = {
          scans: pendingScans,
          refs: parsed.refs,
          dups: Array.isArray(parsed.dups) ? parsed.dups : [],
          logs: [summaryLog, ...(Array.isArray(parsed.logs) ? parsed.logs : [])].slice(0, 500),
          users: parsed.users.length > 0 ? parsed.users : DEFAULT_USERS,
          settings: {
            sheetUrl: typeof parsed.settings?.sheetUrl === 'string' ? parsed.settings.sheetUrl : '',
            refs: parsed.settings?.refs && typeof parsed.settings.refs === 'object' ? parsed.settings.refs : {},
            catalog: normalizeCatalog(parsed.settings?.catalog),
          },
        };
        updateState(() => restored);
        queueBulkWorkspaceSync(restored, summaryLog);
        return { ok: true };
      } catch {
        return { ok: false, message: 'Could not read JSON backup file.' };
      }
    },
    [currentUser?.name, queueBulkWorkspaceSync, updateState],
  );

  const bootstrapFirstAdmin = useCallback(
    async (
      name: string,
      email: string,
      password: string,
    ): Promise<{ ok: true; user: UserProfile } | { ok: false; message: string }> => {
      const res = await apiBootstrapAdmin(name, email, password);
      if (!res.ok) {
        return { ok: false, message: res.message };
      }
      const { user: target, token, expiresAt } = res.data;
      const exp = expiresAt ?? decodeTokenExp(token);
      serverTokenRef.current = token;
      saveStoredServerSession({ token, userId: target.id, expiresAt: exp });
      serverConfiguredRef.current = true;
      writeServerConfiguredFlag(true);
      writeOfflineModeFlag(false);
      setIsOfflineMode(false);
      setHasServerSession(true);
      setSessionNotice(null);
      setConnectionState('online');
      supabaseReadyRef.current = true;
      setSupabaseStatus((prev) => ({
        configured: true,
        connected: true,
        schemaReady: true,
        needsBootstrap: false,
        scanCount: prev?.scanCount ?? 0,
        message: 'Connected to Supabase.',
      }));
      updateState((prev) => ({
        ...prev,
        users: prev.users.some((u) => u.id === target.id) ? prev.users : [target, ...prev.users],
      }));
      setCurrentUserId(target.id);
      if (target.loc) {
        setStickyFieldsState((prev) => ({ ...prev, loc: target.loc }));
      }
      setLocationFilter('');
      void syncWithServer({ tokenOverride: token, roleFallback: target.role, locFallback: target.loc });
      return { ok: true, user: target };
    },
    [syncWithServer, updateState],
  );

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<{ ok: true; user: UserProfile } | { ok: false; message: string }> => {
      // Determine server configuration; if unknown, check once first
      let mustUseServer = serverConfiguredRef.current || Boolean(supabaseStatus?.configured);
      if (!supabaseStatus && !mustUseServer) {
        const checked = await checkSupabaseConnection(2);
        mustUseServer = Boolean(checked.configured);
      }

      if (mustUseServer) {
        const res = await apiLogin(email, password);
        if (!res.ok) {
          if (res.retryable || res.status === 0 || res.status >= 500) {
            setConnectionState(
              typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
            );
            void checkSupabaseConnection(1);
            return { ok: false, message: 'Cannot reach server, retrying' };
          }
          return { ok: false, message: res.message };
        }
        const { user: target, token, expiresAt } = res.data;
        const exp = expiresAt ?? decodeTokenExp(token);
        serverTokenRef.current = token;
        saveStoredServerSession({ token, userId: target.id, expiresAt: exp });
        serverConfiguredRef.current = true;
        writeServerConfiguredFlag(true);
        writeOfflineModeFlag(false);
        setIsOfflineMode(false);
        setHasServerSession(true);
        setSessionNotice(null);
        supabaseReadyRef.current = true;
        setConnectionState('online');
        backoffAttemptRef.current = 0;

        updateState((prev) => ({
          ...prev,
          users: prev.users.some((u) => u.id === target.id)
            ? prev.users.map((u) => (u.id === target.id ? target : u))
            : [target, ...prev.users],
        }));
        setCurrentUserId(target.id);
        if (target.loc) {
          setStickyFieldsState((prev) => ({ ...prev, loc: target.loc }));
        }
        setLocationFilter(target.role === 'admin' ? '' : target.loc);

        // Push any unsynced local scans and mutations first, then pull role-scoped server data and merge
        await syncWithServer({ tokenOverride: token, roleFallback: target.role, locFallback: target.loc });
        return { ok: true, user: target };
      }

      // Only allow local accounts when the server explicitly confirmed Supabase is NOT configured
      if (!supabaseStatus || supabaseStatus.configured) {
        setConnectionState(
          typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'reconnecting',
        );
        void checkSupabaseConnection(1);
        return { ok: false, message: 'Cannot reach server, retrying' };
      }

      const target = stateRef.current.users.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
      if (!target) {
        return { ok: false, message: 'No local account found with that email.' };
      }
      if (!target.active) {
        return { ok: false, message: 'This account is deactivated. Contact an administrator.' };
      }
      if (target.password && target.password !== password) {
        return { ok: false, message: 'Incorrect password.' };
      }
      writeOfflineModeFlag(true);
      setIsOfflineMode(true);
      setSessionNotice(null);
      setCurrentUserId(target.id);
      if (target.loc) {
        setStickyFieldsState((prev) => ({ ...prev, loc: target.loc }));
      }
      setLocationFilter(target.role === 'admin' ? '' : target.loc);
      return { ok: true, user: target };
    },
    [checkSupabaseConnection, supabaseStatus, syncWithServer, updateState],
  );

  const switchUser = useCallback(
    (userId: string) => {
      // Disallow silent local quick-switch when Supabase is configured
      if (serverConfiguredRef.current || supabaseStatus?.configured) return;
      const target = stateRef.current.users.find((u) => u.id === userId);
      if (!target) return;
      serverTokenRef.current = null;
      saveStoredServerSession(null);
      writeOfflineModeFlag(true);
      setIsOfflineMode(true);
      setHasServerSession(false);
      setSessionNotice(null);
      setCurrentUserId(target.id);
      if (target.loc) {
        setStickyFieldsState((prev) => ({ ...prev, loc: target.loc }));
      }
      setLocationFilter(target.role === 'admin' ? '' : target.loc);
    },
    [supabaseStatus?.configured],
  );

  const signOut = useCallback(() => {
    // Never delete local/unsynced scans on sign-out!
    serverTokenRef.current = null;
    saveStoredServerSession(null);
    writeOfflineModeFlag(false);
    setHasServerSession(false);
    setIsOfflineMode(false);
    setSessionNotice(null);
    setCurrentUserId(null);
  }, []);

  const setStickyFields = useCallback((next: Partial<StickyScanFields>) => {
    setStickyFieldsState((prev) => ({ ...prev, ...next }));
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  return {
    state,
    currentUser,
    locationFilter,
    setLocationFilter,
    effectiveLocationFilter,
    scopedScans,
    scopedRefs,
    scopedDups,
    theme,
    toggleTheme,
    stickyFields,
    setStickyFields,
    addScan,
    retryScan,
    retryAllUnsynced,
    deleteScan,
    updateScanSync,
    markAllPendingSynced,
    replaceRefsForLocation,
    clearRefsForLocation,
    createUser,
    updateUser,
    deleteUser,
    addCatalogItems,
    removeCatalogItem,
    importCatalogFromData,
    updateSheetUrl,
    recordLog,
    loadSampleData,
    clearInventoryData,
    exportBackupJson,
    importBackupJson,
    signInWithEmail,
    bootstrapFirstAdmin,
    switchUser,
    signOut,
    supabaseStatus,
    connectionState,
    unsyncedCount,
    pendingMutationCount,
    migrationProgress,
    syncingOutbox,
    hasServerSession,
    isOfflineMode,
    sessionNotice,
    clearSessionNotice,
    syncWithServer,
  };
}
