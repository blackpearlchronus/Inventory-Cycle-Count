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

export type ApiErrorResult = {
  ok: false;
  code?: string;
  message: string;
  status: number;
  retryable?: boolean;
};

export type ApiResponse<T> = { ok: true; data: T } | ApiErrorResult;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number, code?: string): boolean {
  return status === 0 || status >= 500 || code === 'network_error' || code === 'unreachable';
}

async function jsonRequest<T>(
  url: string,
  options?: RequestInit,
  token?: string | null,
  retries = 0,
): Promise<ApiResponse<T>> {
  let attempt = 0;
  while (true) {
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
        const code = typeof body.code === 'string' ? body.code : undefined;
        const message =
          typeof body.message === 'string'
            ? body.message
            : res.status === 401
              ? 'Session expired, sign in again.'
              : res.status === 403
                ? 'You do not have permission for this action.'
                : res.status === 409
                  ? 'A conflicting record already exists on the server.'
                  : res.status >= 500
                    ? 'Cannot reach server, retrying.'
                    : 'Request failed.';
        const retryable = Boolean(body.retryable) || isRetryableStatus(res.status, code);
        if (retryable && attempt < retries) {
          attempt += 1;
          await delay(Math.min(4000, 500 * 2 ** (attempt - 1)));
          continue;
        }
        return {
          ok: false,
          status: res.status,
          code,
          message,
          retryable,
        };
      }
      return { ok: true, data: body as T };
    } catch {
      if (attempt < retries) {
        attempt += 1;
        await delay(Math.min(4000, 500 * 2 ** (attempt - 1)));
        continue;
      }
      return {
        ok: false,
        status: 0,
        code: 'network_error',
        message: 'Cannot reach server, retrying.',
        retryable: true,
      };
    }
  }
}

export async function fetchSupabaseStatus(retries = 3): Promise<SupabaseStatus> {
  const res = await jsonRequest<SupabaseStatus>('/api/supabase/status', undefined, null, retries);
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

export async function fetchRoleScopedSync(token: string | null): Promise<
  | {
      ok: true;
      state: InventoryState;
      scope: { role: UserRole; loc: LocationCode | '' };
      serverTime: number;
    }
  | ApiErrorResult
> {
  const res = await jsonRequest<{
    ok: true;
    state: InventoryState;
    scope: { role: UserRole; loc: LocationCode | '' };
    serverTime: number;
  }>('/api/sync', undefined, token, 2);
  if (!res.ok) return res;
  return {
    ok: true,
    state: res.data.state,
    scope: res.data.scope,
    serverTime: res.data.serverTime,
  };
}

export async function apiCreateScan(scan: ScanRecord, token: string | null) {
  return jsonRequest<{ ok: true; id: string; duplicate?: boolean; matched?: boolean }>(
    '/api/scans',
    {
      method: 'POST',
      body: JSON.stringify({
        id: scan.id,
        loc: scan.loc,
        model: scan.model,
        color: scan.color,
        type: scan.type,
        status: scan.status,
        checks: scan.checks,
        wh: scan.wh,
        lot: scan.lot,
        rem: scan.rem,
        by: scan.by,
        at: scan.at,
        sync: 'synced',
      }),
    },
    token,
    1,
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
  return jsonRequest<{ ok: true; user: UserProfile; token: string; expiresAt?: number }>(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    },
    null,
    2,
  );
}

export async function apiBootstrapAdmin(name: string, email: string, password: string) {
  return jsonRequest<{ ok: true; user: UserProfile; token: string; expiresAt?: number }>(
    '/api/auth/bootstrap',
    {
      method: 'POST',
      body: JSON.stringify({ name, email, password }),
    },
    null,
    2,
  );
}
