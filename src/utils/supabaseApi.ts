import type {
  ActivityLog,
  DuplicateAttempt,
  InventoryState,
  LocationCode,
  RefMeta,
  RefRecord,
  ScanRecord,
  SupabaseStatus,
  SyncStatus,
  UnitCatalog,
  UserProfile,
  UserRole,
} from '../types';

async function jsonRequest<T>(
  url: string,
  options?: RequestInit,
): Promise<{ ok: true; data: T } | { ok: false; code?: string; message: string; status: number }> {
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers ?? {}),
      },
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: typeof body.code === 'string' ? body.code : undefined,
        message: typeof body.message === 'string' ? body.message : 'Request failed.',
      };
    }
    return { ok: true, data: body as T };
  } catch {
    return {
      ok: false,
      status: 0,
      code: 'network_error',
      message: 'Could not reach the app server.',
    };
  }
}

export async function fetchSupabaseStatus(): Promise<SupabaseStatus> {
  const res = await jsonRequest<SupabaseStatus>('/api/supabase/status');
  if (!res.ok) {
    return {
      configured: false,
      connected: false,
      schemaReady: false,
      code: res.code,
      message: res.message,
    };
  }
  return res.data;
}

export async function fetchWorkspace(): Promise<
  { ok: true; state: InventoryState } | { ok: false; code?: string; message: string }
> {
  const res = await jsonRequest<{ ok: true; state: InventoryState }>('/api/workspace');
  if (!res.ok) return { ok: false, code: res.code, message: res.message };
  return { ok: true, state: res.data.state };
}

export async function pushWorkspace(state: InventoryState) {
  return jsonRequest<{ ok: true; counts: Record<string, number> }>('/api/workspace/replace', {
    method: 'POST',
    body: JSON.stringify(state),
  });
}

export async function apiCreateScan(scan: ScanRecord) {
  return jsonRequest<{ ok: true; id: string }>('/api/scans', {
    method: 'POST',
    body: JSON.stringify(scan),
  });
}

export async function apiUpdateScanSync(vin: string, sync: SyncStatus) {
  return jsonRequest<{ ok: true }>(`/api/scans/${encodeURIComponent(vin)}`, {
    method: 'PATCH',
    body: JSON.stringify({ sync }),
  });
}

export async function apiMarkAllSynced(loc: LocationCode | '') {
  return jsonRequest<{ ok: true }>('/api/scans/mark-synced', {
    method: 'POST',
    body: JSON.stringify({ loc }),
  });
}

export async function apiDeleteScan(vin: string) {
  return jsonRequest<{ ok: true }>(`/api/scans/${encodeURIComponent(vin)}`, {
    method: 'DELETE',
  });
}

export async function apiCreateDup(dup: DuplicateAttempt) {
  return jsonRequest<{ ok: true }>('/api/dups', {
    method: 'POST',
    body: JSON.stringify(dup),
  });
}

export async function apiCreateLog(log: ActivityLog) {
  return jsonRequest<{ ok: true }>('/api/logs', {
    method: 'POST',
    body: JSON.stringify(log),
  });
}

export async function apiReplaceRefs(loc: LocationCode, items: RefRecord[], meta: RefMeta) {
  return jsonRequest<{ ok: true; count: number }>(`/api/refs/${encodeURIComponent(loc)}`, {
    method: 'PUT',
    body: JSON.stringify({ items, meta }),
  });
}

export async function apiClearRefs(loc: LocationCode) {
  return jsonRequest<{ ok: true }>(`/api/refs/${encodeURIComponent(loc)}`, {
    method: 'DELETE',
  });
}

export async function apiClearInventory() {
  return jsonRequest<{ ok: true }>('/api/inventory/clear', {
    method: 'POST',
  });
}

export async function apiSaveCatalog(catalog: UnitCatalog) {
  return jsonRequest<{ ok: true; catalog: UnitCatalog }>('/api/catalog', {
    method: 'PUT',
    body: JSON.stringify(catalog),
  });
}

export async function apiCreateUser(input: {
  id: string;
  name: string;
  email: string;
  password?: string;
  role: UserRole;
  loc: LocationCode | '';
  createdAt: number;
}) {
  return jsonRequest<{ ok: true; user: UserProfile }>('/api/users', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function apiUpdateUser(
  id: string,
  patch: Partial<Pick<UserProfile, 'name' | 'role' | 'loc' | 'active' | 'password'>>,
) {
  return jsonRequest<{ ok: true; user: UserProfile }>(`/api/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function apiDeleteUser(id: string) {
  return jsonRequest<{ ok: true }>(`/api/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function apiLogin(email: string, password: string) {
  return jsonRequest<{ ok: true; user: UserProfile }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}
