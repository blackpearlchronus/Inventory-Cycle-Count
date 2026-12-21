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
  token?: string | null,
): Promise<{ ok: true; data: T } | { ok: false; code?: string; message: string; status: number }> {
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...((options?.headers as Record<string, string> | undefined) ?? {}),
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch(url, {
      ...options,
      headers,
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
      needsBootstrap: false,
      code: res.code,
      message: res.message,
    };
  }
  return res.data;
}

export async function fetchWorkspace(token: string | null): Promise<
  { ok: true; state: InventoryState } | { ok: false; code?: string; message: string }
> {
  const res = await jsonRequest<{ ok: true; state: InventoryState }>('/api/workspace', undefined, token);
  if (!res.ok) return { ok: false, code: res.code, message: res.message };
  return { ok: true, state: res.data.state };
}

export async function pushWorkspace(state: InventoryState, token: string | null) {
  return jsonRequest<{ ok: true; counts: Record<string, number> }>(
    '/api/workspace/replace',
    {
      method: 'POST',
      body: JSON.stringify(state),
    },
    token,
  );
}

export async function apiCreateScan(scan: ScanRecord, token: string | null) {
  return jsonRequest<{ ok: true; id: string }>(
    '/api/scans',
    {
      method: 'POST',
      body: JSON.stringify(scan),
    },
    token,
  );
}

export async function apiUpdateScanSync(vin: string, sync: SyncStatus, token: string | null) {
  return jsonRequest<{ ok: true }>(
    `/api/scans/${encodeURIComponent(vin)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ sync }),
    },
    token,
  );
}

export async function apiMarkAllSynced(loc: LocationCode | '', token: string | null) {
  return jsonRequest<{ ok: true }>(
    '/api/scans/mark-synced',
    {
      method: 'POST',
      body: JSON.stringify({ loc }),
    },
    token,
  );
}

export async function apiDeleteScan(vin: string, token: string | null) {
  return jsonRequest<{ ok: true }>(
    `/api/scans/${encodeURIComponent(vin)}`,
    {
      method: 'DELETE',
    },
    token,
  );
}

export async function apiCreateDup(dup: DuplicateAttempt, token: string | null) {
  return jsonRequest<{ ok: true }>(
    '/api/dups',
    {
      method: 'POST',
      body: JSON.stringify(dup),
    },
    token,
  );
}

export async function apiCreateLog(log: ActivityLog, token: string | null) {
  return jsonRequest<{ ok: true }>(
    '/api/logs',
    {
      method: 'POST',
      body: JSON.stringify(log),
    },
    token,
  );
}

export async function apiReplaceRefs(
  loc: LocationCode,
  items: RefRecord[],
  meta: RefMeta,
  token: string | null,
) {
  return jsonRequest<{ ok: true; count: number }>(
    `/api/refs/${encodeURIComponent(loc)}`,
    {
      method: 'PUT',
      body: JSON.stringify({ items, meta }),
    },
    token,
  );
}

export async function apiClearRefs(loc: LocationCode, token: string | null) {
  return jsonRequest<{ ok: true }>(
    `/api/refs/${encodeURIComponent(loc)}`,
    {
      method: 'DELETE',
    },
    token,
  );
}

export async function apiClearInventory(token: string | null) {
  return jsonRequest<{ ok: true }>(
    '/api/inventory/clear',
    {
      method: 'POST',
    },
    token,
  );
}

export async function apiSaveCatalog(catalog: UnitCatalog, token: string | null) {
  return jsonRequest<{ ok: true; catalog: UnitCatalog }>(
    '/api/catalog',
    {
      method: 'PUT',
      body: JSON.stringify(catalog),
    },
    token,
  );
}

export async function apiCreateUser(
  input: {
    id: string;
    name: string;
    email: string;
    password?: string;
    role: UserRole;
    loc: LocationCode | '';
    createdAt: number;
  },
  token: string | null,
) {
  return jsonRequest<{ ok: true; user: UserProfile }>(
    '/api/users',
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    token,
  );
}

export async function apiUpdateUser(
  id: string,
  patch: Partial<Pick<UserProfile, 'name' | 'role' | 'loc' | 'active' | 'password'>>,
  token: string | null,
) {
  return jsonRequest<{ ok: true; user: UserProfile }>(
    `/api/users/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
    token,
  );
}

export async function apiDeleteUser(id: string, token: string | null) {
  return jsonRequest<{ ok: true }>(
    `/api/users/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
    token,
  );
}

export async function apiLogin(email: string, password: string) {
  return jsonRequest<{ ok: true; user: UserProfile; token: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function apiBootstrapAdmin(name: string, email: string, password: string) {
  return jsonRequest<{ ok: true; user: UserProfile; token: string }>('/api/auth/bootstrap', {
    method: 'POST',
    body: JSON.stringify({ name, email, password }),
  });
}
