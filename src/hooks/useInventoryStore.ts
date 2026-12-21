import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActivityLog,
  InventoryState,
  LocationCode,
  LogStatus,
  RefMeta,
  RefRecord,
  ScanRecord,
  StickyScanFields,
  SupabaseStatus,
  SyncStatus,
  UserProfile,
  UserRole,
} from '../types';
import { createSampleDataset, normalizeVin, uid } from '../utils/inventory';
import {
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
  fetchSupabaseStatus,
  fetchWorkspace,
  pushWorkspace,
} from '../utils/supabaseApi';

const STORAGE_KEY = 'vin-cycle-count-state-v1';
const SESSION_KEY = 'vin-cycle-count-session-v1';
const THEME_KEY = 'vin-cycle-count-theme-v1';
const STICKY_KEY = 'vin-cycle-count-sticky-v1';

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
      catalog: { models: [], colors: [] },
    },
  };
}

function loadState(): InventoryState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyState();
    const parsed = JSON.parse(raw) as Partial<InventoryState>;
    return {
      scans: Array.isArray(parsed.scans) ? parsed.scans : [],
      refs: Array.isArray(parsed.refs) ? parsed.refs : [],
      dups: Array.isArray(parsed.dups) ? parsed.dups : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      users: Array.isArray(parsed.users) && parsed.users.length > 0 ? parsed.users : DEFAULT_USERS,
      settings: {
        sheetUrl: typeof parsed.settings?.sheetUrl === 'string' ? parsed.settings.sheetUrl : '',
        refs: parsed.settings?.refs && typeof parsed.settings.refs === 'object' ? parsed.settings.refs : {},
        catalog: {
          models: normalizeCatalogList(parsed.settings?.catalog?.models),
          colors: normalizeCatalogList(parsed.settings?.catalog?.colors),
        },
      },
    };
  } catch {
    return createEmptyState();
  }
}

function loadSessionUserId(users: UserProfile[]): string | null {
  try {
    const stored = localStorage.getItem(SESSION_KEY);
    if (stored === 'SIGNED_OUT') return null;
    if (stored && users.some((u) => u.id === stored)) return stored;
    return users[0]?.id ?? null;
  } catch {
    return users[0]?.id ?? null;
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
        wh: parsed.wh ?? '',
        lot: parsed.lot ?? '',
      };
    }
  } catch {
    // ignore
  }
  return { loc: '', model: '', color: '', wh: '', lot: '' };
}

export interface AddScanInput {
  vin: string;
  loc: LocationCode;
  model: string;
  color: string;
  wh: string;
  lot: string;
  rem: string;
}

export type AddScanResult =
  | { ok: true; record: ScanRecord }
  | { ok: false; reason: 'duplicate'; existing: ScanRecord }
  | { ok: false; reason: 'invalid' | 'forbidden'; message: string };

export function useInventoryStore() {
  const [state, setState] = useState<InventoryState>(loadState);
  const [currentUserId, setCurrentUserId] = useState<string | null>(() => loadSessionUserId(loadState().users));
  const [locationFilter, setLocationFilter] = useState<LocationCode | ''>('');
  const [theme, setTheme] = useState<'light' | 'dark'>(loadTheme);
  const [stickyFields, setStickyFieldsState] = useState<StickyScanFields>(loadStickyFields);
  const [supabaseStatus, setSupabaseStatus] = useState<SupabaseStatus | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const supabaseReadyRef = useRef(false);

  const applyRemoteState = useCallback((remote: InventoryState) => {
    setState((prev) => ({
      scans: remote.scans,
      refs: remote.refs,
      dups: remote.dups,
      logs: remote.logs,
      users: remote.users.length > 0 ? remote.users : prev.users.length > 0 ? prev.users : DEFAULT_USERS,
      settings: {
        sheetUrl: prev.settings.sheetUrl,
        refs: remote.settings.refs ?? {},
        catalog: remote.settings.catalog ?? { models: [], colors: [] },
      },
    }));
  }, []);

  const checkSupabaseConnection = useCallback(async (): Promise<SupabaseStatus> => {
    setCloudBusy(true);
    try {
      const status = await fetchSupabaseStatus();
      setSupabaseStatus(status);
      supabaseReadyRef.current = Boolean(status.connected && status.schemaReady);
      return status;
    } finally {
      setCloudBusy(false);
    }
  }, []);

  const pullFromSupabase = useCallback(async (): Promise<{ ok: true; message: string } | { ok: false; message: string }> => {
    setCloudBusy(true);
    try {
      const res = await fetchWorkspace();
      if (!res.ok) {
        return { ok: false, message: res.message };
      }
      supabaseReadyRef.current = true;
      applyRemoteState(res.state);
      setSupabaseStatus({
        configured: true,
        connected: true,
        schemaReady: true,
        scanCount: res.state.scans.length,
        message: 'Connected to Supabase.',
      });
      return {
        ok: true,
        message: `Loaded ${res.state.scans.length} scans and ${res.state.refs.length} reference VINs from Supabase.`,
      };
    } finally {
      setCloudBusy(false);
    }
  }, [applyRemoteState]);

  const pushLocalToSupabase = useCallback(async (): Promise<{ ok: true; message: string } | { ok: false; message: string }> => {
    setCloudBusy(true);
    try {
      const res = await pushWorkspace(state);
      if (!res.ok) {
        return { ok: false, message: res.message };
      }
      supabaseReadyRef.current = true;
      setSupabaseStatus({
        configured: true,
        connected: true,
        schemaReady: true,
        scanCount: state.scans.length,
        message: 'Connected to Supabase.',
      });
      return {
        ok: true,
        message: `Synced ${state.scans.length} scans, ${state.refs.length} reference VINs, catalog, and users to Supabase.`,
      };
    } finally {
      setCloudBusy(false);
    }
  }, [state]);

  useEffect(() => {
    let active = true;
    (async () => {
      const status = await fetchSupabaseStatus();
      if (!active) return;
      setSupabaseStatus(status);
      const ready = Boolean(status.connected && status.schemaReady);
      supabaseReadyRef.current = ready;
      if (ready) {
        const res = await fetchWorkspace();
        if (!active || !res.ok) return;
        const hasRemoteData =
          res.state.scans.length > 0 ||
          res.state.refs.length > 0 ||
          res.state.users.length > 0 ||
          res.state.settings.catalog.models.length > 0 ||
          res.state.settings.catalog.colors.length > 0;
        if (hasRemoteData) {
          applyRemoteState(res.state);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [applyRemoteState]);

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
      setState((prev) => ({
        ...prev,
        logs: [entry, ...prev.logs].slice(0, 500),
      }));
      if (supabaseReadyRef.current) {
        void apiCreateLog(entry);
      }
    },
    [currentUser?.name],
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

      const existing = state.scans.find((s) => s.id === vin);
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
        setState((prev) => ({
          ...prev,
          dups: [dupEntry, ...prev.dups],
          logs: [logEntry, ...prev.logs].slice(0, 500),
        }));
        if (supabaseReadyRef.current) {
          void apiCreateDup(dupEntry);
          void apiCreateLog(logEntry);
        }
        return { ok: false, reason: 'duplicate', existing };
      }

      const record: ScanRecord = {
        id: vin,
        model: input.model.trim(),
        color: input.color.trim(),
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

      setState((prev) => ({
        ...prev,
        scans: [record, ...prev.scans],
        logs: [logEntry, ...prev.logs].slice(0, 500),
      }));

      if (supabaseReadyRef.current) {
        void apiCreateScan({ ...record, sync: 'synced' }).then((res) => {
          const nextSync: SyncStatus = res.ok ? 'synced' : 'failed';
          setState((prev) => ({
            ...prev,
            scans: prev.scans.map((s) => (s.id === vin ? { ...s, sync: nextSync } : s)),
          }));
        });
        void apiCreateLog(logEntry);
      }

      return { ok: true, record };
    },
    [currentUser, state.scans],
  );

  const deleteScan = useCallback(
    (vin: string) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      setState((prev) => ({
        ...prev,
        scans: prev.scans.filter((s) => s.id !== vin),
        logs: appendLog(prev.logs, currentUser.name, 'Scan deleted', vin, 'WARN'),
      }));
      if (supabaseReadyRef.current) {
        void apiDeleteScan(vin);
      }
    },
    [appendLog, currentUser],
  );

  const updateScanSync = useCallback(
    (vin: string, sync: SyncStatus) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      setState((prev) => ({
        ...prev,
        scans: prev.scans.map((s) => (s.id === vin ? { ...s, sync } : s)),
        logs: appendLog(prev.logs, currentUser.name, `Sync status: ${sync}`, vin, 'OK'),
      }));
      if (supabaseReadyRef.current) {
        void apiUpdateScanSync(vin, sync);
      }
    },
    [appendLog, currentUser],
  );

  const markAllPendingSynced = useCallback(() => {
    if (!currentUser || currentUser.role !== 'admin') return;
    let count = 0;
    setState((prev) => {
      const nextScans = prev.scans.map((s) => {
        if (s.sync !== 'synced' && (!effectiveLocationFilter || s.loc === effectiveLocationFilter)) {
          count += 1;
          return { ...s, sync: 'synced' as SyncStatus };
        }
        return s;
      });
      return {
        ...prev,
        scans: nextScans,
        logs: count > 0 ? appendLog(prev.logs, currentUser.name, 'Marked scans synced', `${count} VINs`, 'OK') : prev.logs,
      };
    });
    if (supabaseReadyRef.current) {
      void apiMarkAllSynced(effectiveLocationFilter);
    }
  }, [appendLog, currentUser, effectiveLocationFilter]);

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
      setState((prev) => {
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
          logs: appendLog(prev.logs, currentUser.name, 'Reference upload', `${loc}: ${items.length} VINs`, 'OK'),
        };
      });
      if (supabaseReadyRef.current) {
        void apiReplaceRefs(loc, items, meta);
      }
    },
    [appendLog, currentUser],
  );

  const clearRefsForLocation = useCallback(
    (loc: LocationCode) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      setState((prev) => {
        const nextRefMeta = { ...prev.settings.refs };
        delete nextRefMeta[loc];
        return {
          ...prev,
          refs: prev.refs.filter((r) => r.loc !== loc),
          settings: { ...prev.settings, refs: nextRefMeta },
          logs: appendLog(prev.logs, currentUser.name, 'Reference cleared', loc, 'WARN'),
        };
      });
      if (supabaseReadyRef.current) {
        void apiClearRefs(loc);
      }
    },
    [appendLog, currentUser],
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
      if (state.users.some((u) => u.email.toLowerCase() === email)) {
        return { ok: false, message: 'A user with this email already exists.' };
      }
      if (input.password && input.password.length < 8) {
        return { ok: false, message: 'Password must be at least 8 characters.' };
      }

      const newUser: UserProfile = {
        id: uid('usr'),
        name,
        email,
        password: supabaseReadyRef.current ? undefined : input.password || undefined,
        hasPassword: Boolean(input.password),
        role: input.role,
        active: true,
        loc: input.loc,
        createdAt: Date.now(),
      };

      setState((prev) => ({
        ...prev,
        users: [...prev.users, newUser],
        logs: appendLog(prev.logs, currentUser.name, 'User created', `${name} (${input.role})`, 'OK'),
      }));
      if (supabaseReadyRef.current) {
        void apiCreateUser({
          id: newUser.id,
          name: newUser.name,
          email: newUser.email,
          password: input.password || undefined,
          role: newUser.role,
          loc: newUser.loc,
          createdAt: newUser.createdAt,
        });
      }
      return { ok: true };
    },
    [appendLog, currentUser, state.users],
  );

  const updateUser = useCallback(
    (id: string, patch: Partial<Pick<UserProfile, 'name' | 'role' | 'loc' | 'active' | 'password'>>) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      setState((prev) => {
        const target = prev.users.find((u) => u.id === id);
        if (!target) return prev;
        const nextRole = patch.role ?? target.role;
        const nextActive = patch.active ?? target.active;
        const nextLoc = patch.loc !== undefined ? patch.loc : target.loc;

        // Guard against disabling the last active admin
        const otherActiveAdmins = prev.users.filter((u) => u.id !== id && u.role === 'admin' && u.active);
        if (target.role === 'admin' && target.active && (nextRole !== 'admin' || !nextActive) && otherActiveAdmins.length === 0) {
          return prev;
        }

        const changes: string[] = [];
        if (patch.role && patch.role !== target.role) changes.push(`role → ${patch.role}`);
        if (patch.loc !== undefined && nextLoc !== target.loc) changes.push(`location → ${nextLoc || 'None'}`);
        if (patch.active !== undefined && patch.active !== target.active) changes.push(patch.active ? 'activated' : 'deactivated');
        if (patch.password !== undefined) changes.push('password updated');

        const updatedUsers = prev.users.map((u) => {
          if (u.id !== id) return u;
          const nextHasPassword = patch.password !== undefined ? Boolean(patch.password) : u.hasPassword;
          return {
            ...u,
            ...patch,
            password: supabaseReadyRef.current ? undefined : patch.password !== undefined ? patch.password : u.password,
            hasPassword: nextHasPassword,
            role: nextRole,
            active: nextActive,
            loc: nextLoc,
          };
        });

        return {
          ...prev,
          users: updatedUsers,
          logs: changes.length > 0 ? appendLog(prev.logs, currentUser.name, `User updated (${changes.join(', ')})`, target.name, 'OK') : prev.logs,
        };
      });
      if (supabaseReadyRef.current) {
        void apiUpdateUser(id, patch);
      }
    },
    [appendLog, currentUser],
  );

  const deleteUser = useCallback(
    (id: string) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      if (id === currentUser.id) return;
      setState((prev) => {
        const target = prev.users.find((u) => u.id === id);
        if (!target) return prev;
        if (target.role === 'admin' && prev.users.filter((u) => u.role === 'admin' && u.active).length <= 1) {
          return prev;
        }
        return {
          ...prev,
          users: prev.users.filter((u) => u.id !== id),
          logs: appendLog(prev.logs, currentUser.name, 'User removed', target.name, 'WARN'),
        };
      });
      if (supabaseReadyRef.current) {
        void apiDeleteUser(id);
      }
    },
    [appendLog, currentUser],
  );

  const addCatalogItems = useCallback(
    (kind: 'models' | 'colors', rawInput: string): number => {
      if (!currentUser || currentUser.role !== 'admin') return 0;
      const entries = rawInput
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (entries.length === 0) return 0;
      const existing = state.settings.catalog[kind];
      const merged = mergeUniqueSorted(existing, entries);
      const addedCount = merged.length - existing.length;
      if (addedCount === 0) return 0;

      const nextCatalog = {
        ...state.settings.catalog,
        [kind]: merged,
      };
      setState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          catalog: {
            ...prev.settings.catalog,
            [kind]: mergeUniqueSorted(prev.settings.catalog[kind], entries),
          },
        },
        logs: appendLog(
          prev.logs,
          currentUser.name,
          `Catalog ${kind} updated`,
          `+${addedCount} added`,
          'OK',
        ),
      }));
      if (supabaseReadyRef.current) {
        void apiSaveCatalog(nextCatalog);
      }
      return addedCount;
    },
    [appendLog, currentUser, state.settings.catalog],
  );

  const removeCatalogItem = useCallback(
    (kind: 'models' | 'colors', value: string) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      const nextCatalog = {
        ...state.settings.catalog,
        [kind]: state.settings.catalog[kind].filter((v) => v !== value),
      };
      setState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          catalog: {
            ...prev.settings.catalog,
            [kind]: prev.settings.catalog[kind].filter((v) => v !== value),
          },
        },
        logs: appendLog(
          prev.logs,
          currentUser.name,
          `Removed ${kind === 'models' ? 'model' : 'color'}`,
          value,
          'WARN',
        ),
      }));
      if (supabaseReadyRef.current) {
        void apiSaveCatalog(nextCatalog);
      }
    },
    [appendLog, currentUser, state.settings.catalog],
  );

  const importCatalogFromData = useCallback((): { models: number; colors: number } => {
    if (!currentUser || currentUser.role !== 'admin') return { models: 0, colors: 0 };
    const foundModels = [
      ...state.scans.map((s) => s.model),
      ...state.refs.map((r) => r.model),
    ];
    const foundColors = [
      ...state.scans.map((s) => s.color),
      ...state.refs.map((r) => r.color),
    ];
    const nextModels = mergeUniqueSorted(state.settings.catalog.models, foundModels);
    const nextColors = mergeUniqueSorted(state.settings.catalog.colors, foundColors);
    const addedModels = nextModels.length - state.settings.catalog.models.length;
    const addedColors = nextColors.length - state.settings.catalog.colors.length;

    if (addedModels > 0 || addedColors > 0) {
      setState((prev) => ({
        ...prev,
        settings: {
          ...prev.settings,
          catalog: {
            models: mergeUniqueSorted(prev.settings.catalog.models, foundModels),
            colors: mergeUniqueSorted(prev.settings.catalog.colors, foundColors),
          },
        },
        logs: appendLog(
          prev.logs,
          currentUser.name,
          'Catalog imported from records',
          `+${addedModels} models, +${addedColors} colors`,
          'OK',
        ),
      }));
      if (supabaseReadyRef.current) {
        void apiSaveCatalog({ models: nextModels, colors: nextColors });
      }
    }
    return { models: addedModels, colors: addedColors };
  }, [appendLog, currentUser, state.refs, state.scans, state.settings.catalog.colors, state.settings.catalog.models]);

  const updateSheetUrl = useCallback(
    (url: string) => {
      if (!currentUser || currentUser.role !== 'admin') return;
      setState((prev) => ({
        ...prev,
        settings: { ...prev.settings, sheetUrl: url.trim() },
        logs: appendLog(prev.logs, currentUser.name, 'Sheet URL updated', url.trim() ? 'configured' : 'cleared', 'OK'),
      }));
    },
    [appendLog, currentUser],
  );

  const loadSampleData = useCallback(() => {
    const sample = createSampleDataset();
    const mergedCatalog = {
      models: mergeUniqueSorted(state.settings.catalog.models, [
        ...sample.scans.map((s) => s.model),
        ...sample.refs.map((r) => r.model),
      ]),
      colors: mergeUniqueSorted(state.settings.catalog.colors, [
        ...sample.scans.map((s) => s.color),
        ...sample.refs.map((r) => r.color),
      ]),
    };
    const nextState: InventoryState = {
      ...state,
      scans: sample.scans,
      refs: sample.refs,
      dups: sample.dups,
      settings: {
        ...state.settings,
        refs: sample.settings.refs,
        catalog: mergedCatalog,
      },
      logs: appendLog(sample.logs, currentUser?.name ?? 'System', 'Sample dataset loaded', `${sample.scans.length} scans / ${sample.refs.length} refs`, 'OK'),
    };
    setState(nextState);
    if (supabaseReadyRef.current) {
      void pushWorkspace(nextState);
    }
  }, [appendLog, currentUser?.name, state]);

  const clearInventoryData = useCallback(() => {
    if (!currentUser || currentUser.role !== 'admin') return;
    setState((prev) => ({
      ...prev,
      scans: [],
      refs: [],
      dups: [],
      settings: { ...prev.settings, refs: {} },
      logs: appendLog([], currentUser.name, 'Inventory data cleared', 'All locations', 'WARN'),
    }));
    if (supabaseReadyRef.current) {
      void apiClearInventory();
    }
  }, [appendLog, currentUser]);

  const exportBackupJson = useCallback(() => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vin-cycle-count-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    recordLog('JSON backup exported', '');
  }, [recordLog, state]);

  const importBackupJson = useCallback(
    async (file: File): Promise<{ ok: true } | { ok: false; message: string }> => {
      try {
        const text = await file.text();
        const parsed = JSON.parse(text) as Partial<InventoryState>;
        if (!Array.isArray(parsed.scans) || !Array.isArray(parsed.refs) || !Array.isArray(parsed.users)) {
          return { ok: false, message: 'Invalid backup file format.' };
        }
        const restored: InventoryState = {
          scans: parsed.scans,
          refs: parsed.refs,
          dups: Array.isArray(parsed.dups) ? parsed.dups : [],
          logs: appendLog(Array.isArray(parsed.logs) ? parsed.logs : [], currentUser?.name ?? 'Admin', 'JSON backup restored', `${parsed.scans.length} scans`, 'OK'),
          users: parsed.users.length > 0 ? parsed.users : DEFAULT_USERS,
          settings: {
            sheetUrl: typeof parsed.settings?.sheetUrl === 'string' ? parsed.settings.sheetUrl : '',
            refs: parsed.settings?.refs && typeof parsed.settings.refs === 'object' ? parsed.settings.refs : {},
            catalog: {
              models: normalizeCatalogList(parsed.settings?.catalog?.models),
              colors: normalizeCatalogList(parsed.settings?.catalog?.colors),
            },
          },
        };
        setState(restored);
        if (supabaseReadyRef.current) {
          void pushWorkspace(restored);
        }
        return { ok: true };
      } catch {
        return { ok: false, message: 'Could not read JSON backup file.' };
      }
    },
    [appendLog, currentUser?.name],
  );

  const signInWithEmail = useCallback(
    async (email: string, password: string): Promise<{ ok: true; user: UserProfile } | { ok: false; message: string }> => {
      if (supabaseReadyRef.current) {
        const res = await apiLogin(email, password);
        if (!res.ok) {
          return { ok: false, message: res.message };
        }
        const target = res.data.user;
        setCurrentUserId(target.id);
        if (target.loc) {
          setStickyFieldsState((prev) => ({ ...prev, loc: target.loc }));
        }
        setLocationFilter(target.role === 'admin' ? '' : target.loc);
        return { ok: true, user: target };
      }

      const target = state.users.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
      if (!target) {
        return { ok: false, message: 'No local account found with that email.' };
      }
      if (!target.active) {
        return { ok: false, message: 'This account is deactivated. Contact an administrator.' };
      }
      if (target.password && target.password !== password) {
        return { ok: false, message: 'Incorrect password.' };
      }
      setCurrentUserId(target.id);
      if (target.loc) {
        setStickyFieldsState((prev) => ({ ...prev, loc: target.loc }));
      }
      setLocationFilter(target.role === 'admin' ? '' : target.loc);
      return { ok: true, user: target };
    },
    [state.users],
  );

  const switchUser = useCallback(
    (userId: string) => {
      const target = state.users.find((u) => u.id === userId);
      if (!target) return;
      setCurrentUserId(target.id);
      if (target.loc) {
        setStickyFieldsState((prev) => ({ ...prev, loc: target.loc }));
      }
      setLocationFilter(target.role === 'admin' ? '' : target.loc);
    },
    [state.users],
  );

  const signOut = useCallback(() => {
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
    switchUser,
    signOut,
    supabaseStatus,
    cloudBusy,
    checkSupabaseConnection,
    pushLocalToSupabase,
    pullFromSupabase,
  };
}
