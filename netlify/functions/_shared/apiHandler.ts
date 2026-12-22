import crypto from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { getChecklistForType, normalizeChecklistType } from '../../../src/types';

const LOCATIONS = ['ALABANG', 'CDO', 'DAVAO', 'CEBU', 'PAGADIAN'] as const;
const ROLES = ['admin', 'encoder', 'viewer'] as const;
const SYNC_STATUSES = ['pending', 'synced', 'failed'] as const;
const LOG_STATUSES = ['OK', 'BLOCKED', 'WARN', 'ERROR'] as const;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

type LocationCode = (typeof LOCATIONS)[number];
type UserRole = (typeof ROLES)[number];
type SyncStatus = (typeof SYNC_STATUSES)[number];
type LogStatus = (typeof LOG_STATUSES)[number];

interface StoredUser {
  id: string;
  name: string;
  email: string;
  passwordHash?: string;
  role: UserRole;
  active: boolean;
  loc: LocationCode | '';
  createdAt: number;
}

interface PublicUser {
  id: string;
  name: string;
  email: string;
  hasPassword: boolean;
  role: UserRole;
  active: boolean;
  loc: LocationCode | '';
  createdAt: number;
}

interface SessionPayload {
  uid: string;
  role: UserRole;
  exp: number;
}

interface ScanRow {
  id: string;
  loc: LocationCode;
  model: string;
  color: string;
  type: string;
  status: string;
  checks: Record<string, boolean>;
  wh: string;
  lot: string;
  rem: string;
  scanned_by: string;
  at: number;
  sync: SyncStatus;
}

interface RefRow {
  loc: LocationCode;
  id: string;
  model: string;
  color: string;
}

interface DupRow {
  id: string;
  vin: string;
  attempted_by: string;
  at: number;
  loc: LocationCode;
}

interface LogRow {
  id: string;
  actor: string;
  act: string;
  vin: string;
  status: LogStatus;
  at: number;
}

interface RefMeta {
  file: string;
  at: number;
  by: string;
  dups: string[];
  totalRows: number;
  uniqueCount: number;
}

interface UnitCatalog {
  models: string[];
  colors: string[];
  types: string[];
  statuses: string[];
}

const MAX_FIELD_LENGTH = 120;
const MAX_CATALOG_ITEMS = 500;
const MAX_CHECKS_BYTES = 4096;

export interface ApiResult {
  status: number;
  body: Record<string, unknown>;
}

function isLocation(v: unknown): v is LocationCode {
  return typeof v === 'string' && (LOCATIONS as readonly string[]).includes(v);
}

function isRole(v: unknown): v is UserRole {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v);
}

function isSyncStatus(v: unknown): v is SyncStatus {
  return typeof v === 'string' && (SYNC_STATUSES as readonly string[]).includes(v);
}

function isLogStatus(v: unknown): v is LogStatus {
  return typeof v === 'string' && (LOG_STATUSES as readonly string[]).includes(v);
}

function str(v: unknown, maxLen = 200): string {
  if (typeof v !== 'string') return '';
  return v.trim().slice(0, maxLen);
}

function normVin(v: unknown): string {
  return str(v, 64).toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

function num(v: unknown, fallback = Date.now()): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function sanitizeForLog(text: string): string {
  const secret = (process.env.SUPABASE_SECRET_KEY || '').trim();
  const sessionSecret = (process.env.SESSION_SECRET || '').trim();
  let out = text;
  if (secret) out = out.split(secret).join('[REDACTED]');
  if (sessionSecret) out = out.split(sessionSecret).join('[REDACTED]');
  out = out
    .replace(/sb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED]');
  return out.slice(0, 500);
}

function logSupabaseError(context: string, err: unknown): void {
  const e = (err ?? {}) as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  console.error('[supabase-api]', {
    context,
    code: String(e.code ?? ''),
    message: sanitizeForLog(String(e.message ?? '')),
    details: sanitizeForLog(String(e.details ?? '')),
    hint: sanitizeForLog(String(e.hint ?? '')),
  });
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash.startsWith('scrypt:')) return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  if (!salt || !hex) return false;
  try {
    const expected = Buffer.from(hex, 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length);
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function getSigningKey(): Buffer | null {
  const explicit = (process.env.SESSION_SECRET || '').trim();
  if (explicit) {
    return crypto.createHash('sha256').update(explicit).digest();
  }
  const secretKey = (process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!secretKey) return null;
  // Derive a stateless HMAC key deterministically from the server-only secret key
  // so signed sessions stay valid across serverless Netlify Function cold starts.
  return crypto.createHmac('sha256', secretKey).update('vin-cycle-count-session-v1').digest();
}

function issueSessionToken(user: StoredUser): string {
  const key = getSigningKey();
  if (!key) {
    throw new Error('Missing server signing key.');
  }
  const payload: SessionPayload = {
    uid: user.id,
    role: user.role,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySessionToken(authHeader: string | null | undefined): SessionPayload | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) return null;
  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const key = getSigningKey();
  if (!key) return null;

  try {
    const expectedSig = crypto.createHmac('sha256', key).update(encoded).digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Partial<SessionPayload>;
    if (
      typeof payload.uid !== 'string' ||
      !payload.uid ||
      !isRole(payload.role) ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= Date.now()
    ) {
      return null;
    }
    return { uid: payload.uid, role: payload.role, exp: payload.exp };
  } catch {
    return null;
  }
}

function toPublicUser(user: StoredUser): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    hasPassword: Boolean(user.passwordHash),
    role: user.role,
    active: user.active,
    loc: user.loc,
    createdAt: user.createdAt,
  };
}

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0' || h.endsWith('.local')) return true;
  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) {
    return true;
  }
  const m172 = /^172\.(\d+)\./.exec(h);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/**
 * Custom fetch wrapper guaranteeing Supabase's secret key is sent ONLY in the
 * `apikey` header and NEVER in the `Authorization` header.
 */
export function createSecretKeyFetch(secretKey: string, baseFetch: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => {
        headers.set(key, value);
      });
    }
    headers.set('apikey', secretKey);
    headers.delete('authorization');
    headers.delete('Authorization');
    return baseFetch(input, { ...init, headers });
  };
}

function getSupabaseClient(): { client: SupabaseClient } | { code: 'not_configured'; message: string } {
  const rawUrl = (process.env.SUPABASE_URL || '').trim();
  const secretKey = (process.env.SUPABASE_SECRET_KEY || '').trim();
  if (!rawUrl || !secretKey) {
    return {
      code: 'not_configured',
      message: 'SUPABASE_URL or SUPABASE_SECRET_KEY is not configured.',
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { code: 'not_configured', message: 'SUPABASE_URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { code: 'not_configured', message: 'SUPABASE_URL must use https://.' };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return { code: 'not_configured', message: 'SUPABASE_URL host is not permitted.' };
  }
  const client = createClient(parsed.origin, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: createSecretKeyFetch(secretKey) },
  });
  return { client };
}

function mapSupabaseError(context: string, err: unknown): { status: number; code: string; message: string } {
  logSupabaseError(context, err);
  const e = (err ?? {}) as { code?: string; message?: string };
  const code = String(e.code || '');
  const msg = String(e.message || '');

  if (code === 'PGRST205' || code === '42P01' || /could not find the table/i.test(msg)) {
    return {
      status: 409,
      code: 'schema_missing',
      message: 'Connected to Supabase, but the app tables are not created yet. Run supabase/schema.sql in your Supabase SQL Editor.',
    };
  }
  if (code === '42501' || code === 'PGRST301' || /invalid api key|jwt|unauthorized|permission denied|forbidden/i.test(msg)) {
    return {
      status: 401,
      code: 'auth_error',
      message: 'Supabase rejected the request. Check SUPABASE_SECRET_KEY and run the updated supabase/schema.sql permissions.',
    };
  }
  if (code === '23505') {
    return {
      status: 409,
      code: 'duplicate',
      message: 'This VIN already exists in Supabase.',
    };
  }
  if (/fetch failed|enotfound|econnrefused|network/i.test(msg)) {
    return {
      status: 502,
      code: 'unreachable',
      message: 'Could not reach your Supabase project. Check SUPABASE_URL.',
    };
  }
  return {
    status: 500,
    code: 'server_error',
    message: 'Supabase request failed. Please try again.',
  };
}

function clientError(context: string, err: unknown): ApiResult {
  const mapped = mapSupabaseError(context, err);
  return { status: mapped.status, body: { ok: false, code: mapped.code, message: mapped.message } };
}

function chunk<T>(items: T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

async function readConfig<T>(client: SupabaseClient, key: string, fallback: T): Promise<T> {
  const { data, error } = await client
    .from('vin_app_config')
    .select('value')
    .eq('key', key)
    .maybeSingle();
  if (error) throw error;
  if (!data || data.value === null || data.value === undefined) return fallback;
  return data.value as T;
}

async function writeConfig(client: SupabaseClient, key: string, value: unknown): Promise<void> {
  const { error } = await client
    .from('vin_app_config')
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw error;
}

function validateOptionalString(
  v: unknown,
  maxLen: number,
  label: string,
): { ok: true; value: string } | { ok: false; message: string } {
  if (v === undefined || v === null) return { ok: true, value: '' };
  if (typeof v !== 'string') {
    return { ok: false, message: `${label} must be a string.` };
  }
  const trimmed = v.trim();
  if (trimmed.length > maxLen) {
    return { ok: false, message: `${label} must be at most ${maxLen} characters.` };
  }
  return { ok: true, value: trimmed };
}

function sanitizeChecksForType(raw: unknown, type: string): Record<string, boolean> {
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

function validateChecksForType(
  raw: unknown,
  type: string,
): { ok: true; value: Record<string, boolean> } | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: {} };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'Checklist checks must be an object.' };
  }
  let serialized = '';
  try {
    serialized = JSON.stringify(raw);
  } catch {
    return { ok: false, message: 'Invalid checklist payload.' };
  }
  if (Buffer.byteLength(serialized, 'utf8') > MAX_CHECKS_BYTES) {
    return { ok: false, message: 'Checklist payload exceeds the maximum allowed size.' };
  }
  const allowed = getChecklistForType(type);
  const allowedSet = new Set(allowed);
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 32) {
    return { ok: false, message: 'Checklist payload contains too many entries.' };
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of entries) {
    if (!allowedSet.has(k)) {
      return { ok: false, message: `Checklist item "${str(k, 60)}" is not valid for type "${type || 'none'}".` };
    }
    if (typeof v !== 'boolean') {
      return { ok: false, message: `Checklist value for "${k}" must be a boolean.` };
    }
    out[k] = v;
  }
  return { ok: true, value: out };
}

function normalizeCatalog(raw: unknown): UnitCatalog {
  const obj = (raw ?? {}) as { models?: unknown; colors?: unknown; types?: unknown; statuses?: unknown };
  const clean = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    const seen = new Map<string, string>();
    for (const item of arr) {
      if (typeof item !== 'string') continue;
      const s = item.trim().slice(0, MAX_FIELD_LENGTH);
      if (s && !seen.has(s.toLowerCase())) {
        seen.set(s.toLowerCase(), s);
        if (seen.size >= MAX_CATALOG_ITEMS) break;
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  };
  return {
    models: clean(obj.models),
    colors: clean(obj.colors),
    types: clean(obj.types),
    statuses: clean(obj.statuses),
  };
}

function validateCatalogInput(
  raw: unknown,
): { ok: true; catalog: UnitCatalog } | { ok: false; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'Catalog payload must be an object.' };
  }
  const obj = raw as Record<string, unknown>;
  const keys: Array<keyof UnitCatalog> = ['models', 'colors', 'types', 'statuses'];
  const result: UnitCatalog = { models: [], colors: [], types: [], statuses: [] };

  for (const key of keys) {
    const val = obj[key];
    if (val === undefined || val === null) {
      result[key] = [];
      continue;
    }
    if (!Array.isArray(val)) {
      return { ok: false, message: `Catalog ${key} must be an array of strings.` };
    }
    const seen = new Map<string, string>();
    for (const item of val) {
      if (typeof item !== 'string') {
        return { ok: false, message: `All catalog ${key} entries must be strings.` };
      }
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.length > MAX_FIELD_LENGTH) {
        return { ok: false, message: `Catalog ${key} entries must be at most ${MAX_FIELD_LENGTH} characters.` };
      }
      if (!seen.has(trimmed.toLowerCase())) {
        seen.set(trimmed.toLowerCase(), trimmed);
        if (seen.size > MAX_CATALOG_ITEMS) {
          return { ok: false, message: `Catalog ${key} cannot exceed ${MAX_CATALOG_ITEMS} items.` };
        }
      }
    }
    result[key] = Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  }

  return { ok: true, catalog: result };
}

async function requireActiveUser(
  client: SupabaseClient,
  authHeader: string | null | undefined,
): Promise<{ user: StoredUser } | { result: ApiResult }> {
  const session = verifySessionToken(authHeader);
  if (!session) {
    return {
      result: {
        status: 401,
        body: {
          ok: false,
          code: 'unauthorized',
          message: 'Please sign in with your server account to continue.',
        },
      },
    };
  }
  const users = await readConfig<StoredUser[]>(client, 'users', []);
  const user = Array.isArray(users) ? users.find((u) => u.id === session.uid) : undefined;
  if (!user || !user.active) {
    return {
      result: {
        status: 401,
        body: {
          ok: false,
          code: 'unauthorized',
          message: 'Your session is no longer valid. Please sign in again.',
        },
      },
    };
  }
  return { user };
}

async function requireAdmin(
  client: SupabaseClient,
  authHeader: string | null | undefined,
): Promise<{ user: StoredUser } | { result: ApiResult }> {
  const auth = await requireActiveUser(client, authHeader);
  if ('result' in auth) return auth;
  if (auth.user.role !== 'admin') {
    return {
      result: {
        status: 403,
        body: {
          ok: false,
          code: 'forbidden',
          message: 'Administrator access is required for this action.',
        },
      },
    };
  }
  return auth;
}

/**
 * Strips any `/api` or `/.netlify/functions/api` prefix and trailing slashes
 * so routes behave identically on Express, Netlify redirects, and direct function URLs.
 */
export function normalizeApiSubpath(pathname: string): string {
  const clean = pathname
    .replace(/^\/\.netlify\/functions\/api(?=\/|$)/, '')
    .replace(/^\/api(?=\/|$)/, '')
    .replace(/\/+$/, '');
  return clean || '/';
}

export async function handleApiRequest(
  rawMethod: string,
  rawPathname: string,
  body: unknown,
  authHeader?: string | null,
): Promise<ApiResult> {
  const method = rawMethod.toUpperCase();
  const subpath = normalizeApiSubpath(rawPathname);

  // --- Connection status / health check ---
  if (method === 'GET' && subpath === '/supabase/status') {
    const clientResult = getSupabaseClient();
    if ('code' in clientResult) {
      return {
        status: 200,
        body: {
          configured: false,
          connected: false,
          schemaReady: false,
          needsBootstrap: false,
          code: clientResult.code,
          message: clientResult.message,
        },
      };
    }

    try {
      const [scansRes, usersRes] = await Promise.all([
        clientResult.client.from('vin_scans').select('id', { count: 'exact' }).limit(1),
        clientResult.client.from('vin_app_config').select('value').eq('key', 'users').maybeSingle(),
      ]);
      if (scansRes.error) {
        const mapped = mapSupabaseError('GET /supabase/status vin_scans', scansRes.error);
        const reachable = mapped.code === 'schema_missing';
        return {
          status: 200,
          body: {
            configured: true,
            connected: reachable,
            schemaReady: false,
            needsBootstrap: false,
            code: mapped.code,
            message: mapped.message,
          },
        };
      }
      if (usersRes.error) {
        const mapped = mapSupabaseError('GET /supabase/status vin_app_config', usersRes.error);
        const reachable = mapped.code === 'schema_missing';
        return {
          status: 200,
          body: {
            configured: true,
            connected: reachable,
            schemaReady: false,
            needsBootstrap: false,
            code: mapped.code,
            message: mapped.message,
          },
        };
      }
      const existingUsers = Array.isArray(usersRes.data?.value) ? usersRes.data.value : [];
      return {
        status: 200,
        body: {
          configured: true,
          connected: true,
          schemaReady: true,
          needsBootstrap: existingUsers.length === 0,
          scanCount: scansRes.count ?? 0,
          message: 'Connected to Supabase.',
        },
      };
    } catch (err) {
      const mapped = mapSupabaseError('GET /supabase/status', err);
      return {
        status: 200,
        body: {
          configured: true,
          connected: false,
          schemaReady: false,
          needsBootstrap: false,
          code: mapped.code,
          message: mapped.message,
        },
      };
    }
  }

  // All other routes require a valid Supabase client (no local server files or memory fallback)
  const getClient = (): { client: SupabaseClient } | { result: ApiResult } => {
    const res = getSupabaseClient();
    if ('code' in res) {
      return { result: { status: 503, body: { ok: false, code: res.code, message: res.message } } };
    }
    return { client: res.client };
  };

  // --- POST /api/auth/bootstrap (one-time first Administrator creation when DB has zero users) ---
  if (method === 'POST' && subpath === '/auth/bootstrap') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    const r = (body ?? {}) as Record<string, unknown>;
    const name = str(r.name, 120);
    const email = str(r.email, 160).toLowerCase();
    const password = typeof r.password === 'string' ? r.password : '';
    if (!name || !email.includes('@')) {
      return { status: 400, body: { ok: false, code: 'invalid', message: 'Valid name and email are required.' } };
    }
    if (password.length < 8) {
      return { status: 400, body: { ok: false, code: 'invalid', message: 'Password must be at least 8 characters.' } };
    }

    try {
      const existing = await readConfig<StoredUser[]>(client, 'users', []);
      if (Array.isArray(existing) && existing.length > 0) {
        return {
          status: 409,
          body: { ok: false, code: 'already_initialized', message: 'An Administrator account already exists. Please sign in.' },
        };
      }
      const adminUser: StoredUser = {
        id: `usr_${crypto.randomUUID()}`,
        name,
        email,
        passwordHash: hashPassword(password),
        role: 'admin',
        active: true,
        loc: '',
        createdAt: Date.now(),
      };
      await writeConfig(client, 'users', [adminUser]);
      const token = issueSessionToken(adminUser);
      return { status: 201, body: { ok: true, user: toPublicUser(adminUser), token } };
    } catch (err) {
      return clientError('POST /auth/bootstrap', err);
    }
  }

  // --- POST /api/auth/login (server-side scrypt verification + signed session token) ---
  if (method === 'POST' && subpath === '/auth/login') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    const email = str((body as { email?: unknown } | null)?.email, 160).toLowerCase();
    const password = typeof (body as { password?: unknown } | null)?.password === 'string'
      ? (body as { password: string }).password
      : '';

    try {
      const users = await readConfig<StoredUser[]>(client, 'users', []);
      const target = users.find((u) => u.email.toLowerCase() === email);
      if (!target) {
        return { status: 401, body: { ok: false, message: 'No account found with that email.' } };
      }
      if (!target.active) {
        return { status: 403, body: { ok: false, message: 'This account is deactivated. Contact an administrator.' } };
      }
      if (!target.passwordHash) {
        return {
          status: 401,
          body: {
            ok: false,
            code: 'password_required',
            message: 'This account has no password set on the server. Set a password before signing in.',
          },
        };
      }
      if (!verifyPassword(password, target.passwordHash)) {
        return { status: 401, body: { ok: false, message: 'Incorrect password.' } };
      }
      const token = issueSessionToken(target);
      return { status: 200, body: { ok: true, user: toPublicUser(target), token } };
    } catch (err) {
      return clientError('POST /auth/login', err);
    }
  }

  // --- GET /api/workspace (Pull — Administrator verified on server) ---
  if (method === 'GET' && subpath === '/workspace') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireAdmin(client, authHeader);
      if ('result' in auth) return auth.result;

      const [scansRes, refsRes, dupsRes, logsRes, storedUsers, refMeta, catalog] = await Promise.all([
        client.from('vin_scans').select('*').order('at', { ascending: false }).limit(10000),
        client.from('vin_refs').select('*').limit(20000),
        client.from('vin_dups').select('*').order('at', { ascending: false }).limit(500),
        client.from('vin_logs').select('*').order('at', { ascending: false }).limit(500),
        readConfig<StoredUser[]>(client, 'users', []),
        readConfig<Partial<Record<LocationCode, RefMeta>>>(client, 'ref_meta', {}),
        readConfig<UnitCatalog>(client, 'catalog', { models: [], colors: [], types: [], statuses: [] }),
      ]);

      if (scansRes.error) throw scansRes.error;
      if (refsRes.error) throw refsRes.error;
      if (dupsRes.error) throw dupsRes.error;
      if (logsRes.error) throw logsRes.error;

      const scans = ((scansRes.data ?? []) as ScanRow[]).map((row) => ({
        id: row.id,
        loc: row.loc,
        model: row.model ?? '',
        color: row.color ?? '',
        type: row.type ?? '',
        status: row.status ?? '',
        checks: sanitizeChecksForType(row.checks, row.type ?? ''),
        wh: row.wh ?? '',
        lot: row.lot ?? '',
        rem: row.rem ?? '',
        by: row.scanned_by,
        at: Number(row.at),
        sync: row.sync,
      }));

      const refs = ((refsRes.data ?? []) as RefRow[]).map((row) => ({
        loc: row.loc,
        id: row.id,
        model: row.model ?? '',
        color: row.color ?? '',
      }));

      const dups = ((dupsRes.data ?? []) as DupRow[]).map((row) => ({
        id: row.id,
        vin: row.vin,
        by: row.attempted_by,
        at: Number(row.at),
        loc: row.loc,
      }));

      const logs = ((logsRes.data ?? []) as LogRow[]).map((row) => ({
        id: row.id,
        user: row.actor,
        act: row.act,
        vin: row.vin ?? '',
        status: row.status,
        at: Number(row.at),
      }));

      const users = Array.isArray(storedUsers) ? storedUsers.map(toPublicUser) : [];

      return {
        status: 200,
        body: {
          ok: true,
          state: {
            scans,
            refs,
            dups,
            logs,
            users,
            settings: {
              sheetUrl: '',
              refs: refMeta && typeof refMeta === 'object' ? refMeta : {},
              catalog: normalizeCatalog(catalog),
            },
          },
        },
      };
    } catch (err) {
      return clientError('GET /workspace', err);
    }
  }

  // --- POST /api/workspace/replace (Push — Administrator verified on server) ---
  if (method === 'POST' && subpath === '/workspace/replace') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireAdmin(client, authHeader);
      if ('result' in auth) return auth.result;

      const payload = (body ?? {}) as Record<string, unknown>;
      const rawScans = Array.isArray(payload.scans) ? payload.scans : [];
      const rawRefs = Array.isArray(payload.refs) ? payload.refs : [];
      const rawDups = Array.isArray(payload.dups) ? payload.dups : [];
      const rawLogs = Array.isArray(payload.logs) ? payload.logs : [];
      const rawUsers = Array.isArray(payload.users) ? payload.users : null;
      const rawSettings = (payload.settings ?? {}) as { refs?: unknown; catalog?: unknown };

      const scans: ScanRow[] = [];
      const seenScans = new Set<string>();
      for (const item of rawScans.slice(0, 10000)) {
        const r = (item ?? {}) as Record<string, unknown>;
        const id = normVin(r.id);
        if (!id || id.length < 5 || !isLocation(r.loc) || seenScans.has(id)) continue;
        const typeCheck = validateOptionalString(r.type, MAX_FIELD_LENGTH, 'Type');
        if (!typeCheck.ok) {
          return { status: 400, body: { ok: false, code: 'invalid', message: typeCheck.message } };
        }
        const statusCheck = validateOptionalString(r.status, MAX_FIELD_LENGTH, 'Status');
        if (!statusCheck.ok) {
          return { status: 400, body: { ok: false, code: 'invalid', message: statusCheck.message } };
        }
        const checksCheck = validateChecksForType(r.checks, typeCheck.value);
        if (!checksCheck.ok) {
          return { status: 400, body: { ok: false, code: 'invalid', message: checksCheck.message } };
        }
        seenScans.add(id);
        scans.push({
          id,
          loc: r.loc,
          model: str(r.model, MAX_FIELD_LENGTH),
          color: str(r.color, MAX_FIELD_LENGTH),
          type: typeCheck.value,
          status: statusCheck.value,
          checks: checksCheck.value,
          wh: str(r.wh, MAX_FIELD_LENGTH),
          lot: str(r.lot, MAX_FIELD_LENGTH),
          rem: str(r.rem, 500),
          scanned_by: str(r.by, MAX_FIELD_LENGTH) || 'Operator',
          at: num(r.at),
          sync: isSyncStatus(r.sync) ? r.sync : 'synced',
        });
      }

      const refs: RefRow[] = [];
      const seenRefs = new Set<string>();
      for (const item of rawRefs.slice(0, 20000)) {
        const r = (item ?? {}) as Record<string, unknown>;
        const id = normVin(r.id);
        if (!id || !isLocation(r.loc)) continue;
        const key = `${r.loc}|${id}`;
        if (seenRefs.has(key)) continue;
        seenRefs.add(key);
        refs.push({
          loc: r.loc,
          id,
          model: str(r.model, 120),
          color: str(r.color, 120),
        });
      }

      const dups: DupRow[] = [];
      for (const item of rawDups.slice(0, 500)) {
        const r = (item ?? {}) as Record<string, unknown>;
        const id = str(r.id, 120);
        const vin = normVin(r.vin);
        if (!id || !vin || !isLocation(r.loc)) continue;
        dups.push({
          id,
          vin,
          attempted_by: str(r.by, 120) || 'Operator',
          at: num(r.at),
          loc: r.loc,
        });
      }

      const logs: LogRow[] = [];
      for (const item of rawLogs.slice(0, 500)) {
        const r = (item ?? {}) as Record<string, unknown>;
        const id = str(r.id, 120);
        if (!id) continue;
        logs.push({
          id,
          actor: str(r.user, 120) || 'System',
          act: str(r.act, 200) || 'Activity',
          vin: str(r.vin, 120),
          status: isLogStatus(r.status) ? r.status : 'OK',
          at: num(r.at),
        });
      }

      const delResults = await Promise.all([
        client.from('vin_scans').delete().neq('id', ''),
        client.from('vin_refs').delete().neq('id', ''),
        client.from('vin_dups').delete().neq('id', ''),
        client.from('vin_logs').delete().neq('id', ''),
      ]);
      for (const r of delResults) {
        if (r.error) throw r.error;
      }

      for (const batch of chunk(scans)) {
        const { error } = await client.from('vin_scans').upsert(batch, { onConflict: 'id' });
        if (error) throw error;
      }
      for (const batch of chunk(refs)) {
        const { error } = await client.from('vin_refs').upsert(batch, { onConflict: 'loc,id' });
        if (error) throw error;
      }
      for (const batch of chunk(dups)) {
        const { error } = await client.from('vin_dups').upsert(batch, { onConflict: 'id' });
        if (error) throw error;
      }
      for (const batch of chunk(logs)) {
        const { error } = await client.from('vin_logs').upsert(batch, { onConflict: 'id' });
        if (error) throw error;
      }

      if (rawUsers && rawUsers.length > 0) {
        const existingUsers = await readConfig<StoredUser[]>(client, 'users', []);
        const existingById = new Map(existingUsers.map((u) => [u.id, u]));
        const nextUsers: StoredUser[] = [];
        for (const item of rawUsers.slice(0, 200)) {
          const r = (item ?? {}) as Record<string, unknown>;
          const id = str(r.id, 120);
          const name = str(r.name, 120);
          const email = str(r.email, 160).toLowerCase();
          if (!id || !name || !email || !isRole(r.role)) continue;
          const locVal = r.loc === '' ? '' : isLocation(r.loc) ? r.loc : '';
          const prev = existingById.get(id);
          const plainPw = typeof r.password === 'string' && r.password.length >= 8 ? r.password : '';
          nextUsers.push({
            id,
            name,
            email,
            passwordHash: plainPw ? hashPassword(plainPw) : prev?.passwordHash,
            role: r.role,
            active: Boolean(r.active),
            loc: locVal,
            createdAt: num(r.createdAt),
          });
        }
        // Always ensure the authenticated admin executing the push stays an active admin
        if (!nextUsers.some((u) => u.id === auth.user.id && u.role === 'admin' && u.active)) {
          nextUsers.unshift(auth.user);
        }
        await writeConfig(client, 'users', nextUsers);
      }

      const refMeta =
        rawSettings.refs && typeof rawSettings.refs === 'object' ? rawSettings.refs : {};
      await writeConfig(client, 'ref_meta', refMeta);
      const catalogToSave =
        rawSettings.catalog === undefined
          ? { models: [], colors: [], types: [], statuses: [] }
          : validateCatalogInput(rawSettings.catalog);
      if ('ok' in catalogToSave && !catalogToSave.ok) {
        return { status: 400, body: { ok: false, code: 'invalid', message: catalogToSave.message } };
      }
      await writeConfig(
        client,
        'catalog',
        'catalog' in catalogToSave ? catalogToSave.catalog : catalogToSave,
      );

      return {
        status: 200,
        body: {
          ok: true,
          counts: {
            scans: scans.length,
            refs: refs.length,
            dups: dups.length,
            logs: logs.length,
          },
        },
      };
    } catch (err) {
      return clientError('POST /workspace/replace', err);
    }
  }

  // --- POST /api/scans (Admin or Encoder) ---
  if (method === 'POST' && subpath === '/scans') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireActiveUser(client, authHeader);
      if ('result' in auth) return auth.result;
      if (auth.user.role !== 'admin' && auth.user.role !== 'encoder') {
        return { status: 403, body: { ok: false, code: 'forbidden', message: 'Your role cannot record scans.' } };
      }

      const r = (body ?? {}) as Record<string, unknown>;
      const id = normVin(r.id);
      if (id.length < 5 || !isLocation(r.loc)) {
        return { status: 400, body: { ok: false, code: 'invalid', message: 'Valid VIN and location are required.' } };
      }
      if (auth.user.role !== 'admin' && auth.user.loc !== r.loc) {
        return { status: 403, body: { ok: false, code: 'forbidden', message: 'You can only scan for your assigned location.' } };
      }

      const typeCheck = validateOptionalString(r.type, MAX_FIELD_LENGTH, 'Type');
      if (!typeCheck.ok) {
        return { status: 400, body: { ok: false, code: 'invalid', message: typeCheck.message } };
      }
      const statusCheck = validateOptionalString(r.status, MAX_FIELD_LENGTH, 'Status');
      if (!statusCheck.ok) {
        return { status: 400, body: { ok: false, code: 'invalid', message: statusCheck.message } };
      }
      const checksCheck = validateChecksForType(r.checks, typeCheck.value);
      if (!checksCheck.ok) {
        return { status: 400, body: { ok: false, code: 'invalid', message: checksCheck.message } };
      }

      const row: ScanRow = {
        id,
        loc: r.loc,
        model: str(r.model, MAX_FIELD_LENGTH),
        color: str(r.color, MAX_FIELD_LENGTH),
        type: typeCheck.value,
        status: statusCheck.value,
        checks: checksCheck.value,
        wh: str(r.wh, MAX_FIELD_LENGTH),
        lot: str(r.lot, MAX_FIELD_LENGTH),
        rem: str(r.rem, 500),
        scanned_by: auth.user.name,
        at: num(r.at),
        sync: isSyncStatus(r.sync) ? r.sync : 'synced',
      };

      const { error } = await client.from('vin_scans').insert(row);
      if (error) throw error;
      return { status: 201, body: { ok: true, id: row.id } };
    } catch (err) {
      return clientError('POST /scans', err);
    }
  }

  // --- POST /api/scans/mark-synced (Admin) ---
  if (method === 'POST' && subpath === '/scans/mark-synced') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireAdmin(client, authHeader);
      if ('result' in auth) return auth.result;

      const rawLoc = (body as { loc?: unknown } | null)?.loc;
      let query = client.from('vin_scans').update({ sync: 'synced' }).neq('sync', 'synced');
      if (rawLoc && isLocation(rawLoc)) {
        query = query.eq('loc', rawLoc);
      }
      const { error } = await query;
      if (error) throw error;
      return { status: 200, body: { ok: true } };
    } catch (err) {
      return clientError('POST /scans/mark-synced', err);
    }
  }

  // --- PATCH / DELETE /api/scans/:vin (Admin) ---
  const scanMatch = /^\/scans\/([^/]+)$/.exec(subpath);
  if (scanMatch) {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;
    const vin = normVin(safeDecode(scanMatch[1]));

    if (method === 'PATCH') {
      try {
        const auth = await requireAdmin(client, authHeader);
        if ('result' in auth) return auth.result;

        const patch = (body ?? {}) as { sync?: unknown; type?: unknown; status?: unknown; checks?: unknown };
        if (!vin) {
          return { status: 400, body: { ok: false, code: 'invalid', message: 'Valid VIN required.' } };
        }
        const updateData: Partial<Pick<ScanRow, 'sync' | 'type' | 'status' | 'checks'>> = {};
        if (patch.sync !== undefined) {
          if (!isSyncStatus(patch.sync)) {
            return { status: 400, body: { ok: false, code: 'invalid', message: 'Valid sync status required.' } };
          }
          updateData.sync = patch.sync;
        }
        if (patch.type !== undefined) {
          const typeCheck = validateOptionalString(patch.type, MAX_FIELD_LENGTH, 'Type');
          if (!typeCheck.ok) {
            return { status: 400, body: { ok: false, code: 'invalid', message: typeCheck.message } };
          }
          updateData.type = typeCheck.value;
        }
        if (patch.status !== undefined) {
          const statusCheck = validateOptionalString(patch.status, MAX_FIELD_LENGTH, 'Status');
          if (!statusCheck.ok) {
            return { status: 400, body: { ok: false, code: 'invalid', message: statusCheck.message } };
          }
          updateData.status = statusCheck.value;
        }
        if (patch.checks !== undefined || patch.type !== undefined) {
          let effectiveType = updateData.type;
          let existingType: string | undefined;
          if (effectiveType === undefined || patch.checks === undefined) {
            const existingRes = await client
              .from('vin_scans')
              .select('type')
              .eq('id', vin)
              .maybeSingle();
            if (existingRes.error) throw existingRes.error;
            if (!existingRes.data) {
              return { status: 404, body: { ok: false, code: 'not_found', message: 'Scan record not found.' } };
            }
            existingType = typeof existingRes.data.type === 'string' ? existingRes.data.type : '';
            if (effectiveType === undefined) effectiveType = existingType;
          }
          if (patch.checks !== undefined) {
            const checksCheck = validateChecksForType(patch.checks, effectiveType);
            if (!checksCheck.ok) {
              return { status: 400, body: { ok: false, code: 'invalid', message: checksCheck.message } };
            }
            updateData.checks = checksCheck.value;
          } else if (
            existingType !== undefined &&
            normalizeChecklistType(existingType) !== normalizeChecklistType(effectiveType)
          ) {
            // Clear old checks if switching between SKD, CBU, or another type
            updateData.checks = {};
          }
        }
        if (Object.keys(updateData).length === 0) {
          return { status: 400, body: { ok: false, code: 'invalid', message: 'Valid update field required.' } };
        }
        const { error } = await client.from('vin_scans').update(updateData).eq('id', vin);
        if (error) throw error;
        return { status: 200, body: { ok: true } };
      } catch (err) {
        return clientError('PATCH /scans/:vin', err);
      }
    }

    if (method === 'DELETE') {
      try {
        const auth = await requireAdmin(client, authHeader);
        if ('result' in auth) return auth.result;

        if (!vin) {
          return { status: 400, body: { ok: false, code: 'invalid', message: 'Valid VIN required.' } };
        }
        const { error } = await client.from('vin_scans').delete().eq('id', vin);
        if (error) throw error;
        return { status: 200, body: { ok: true } };
      } catch (err) {
        return clientError('DELETE /scans/:vin', err);
      }
    }
  }

  // --- POST /api/dups (Admin or Encoder) ---
  if (method === 'POST' && subpath === '/dups') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireActiveUser(client, authHeader);
      if ('result' in auth) return auth.result;
      if (auth.user.role !== 'admin' && auth.user.role !== 'encoder') {
        return { status: 403, body: { ok: false, code: 'forbidden', message: 'Your role cannot record duplicate attempts.' } };
      }

      const r = (body ?? {}) as Record<string, unknown>;
      const id = str(r.id, 120);
      const vin = normVin(r.vin);
      if (!id || !vin || !isLocation(r.loc)) {
        return { status: 400, body: { ok: false, code: 'invalid', message: 'Invalid duplicate record.' } };
      }

      const { error } = await client.from('vin_dups').upsert(
        {
          id,
          vin,
          attempted_by: auth.user.name,
          at: num(r.at),
          loc: r.loc,
        },
        { onConflict: 'id' },
      );
      if (error) throw error;
      return { status: 201, body: { ok: true } };
    } catch (err) {
      return clientError('POST /dups', err);
    }
  }

  // --- POST /api/logs (Any active user) ---
  if (method === 'POST' && subpath === '/logs') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireActiveUser(client, authHeader);
      if ('result' in auth) return auth.result;

      const r = (body ?? {}) as Record<string, unknown>;
      const id = str(r.id, 120);
      if (!id) {
        return { status: 400, body: { ok: false, code: 'invalid', message: 'Invalid log entry.' } };
      }

      const { error } = await client.from('vin_logs').upsert(
        {
          id,
          actor: auth.user.name,
          act: str(r.act, 200) || 'Activity',
          vin: str(r.vin, 120),
          status: isLogStatus(r.status) ? r.status : 'OK',
          at: num(r.at),
        },
        { onConflict: 'id' },
      );
      if (error) throw error;
      return { status: 201, body: { ok: true } };
    } catch (err) {
      return clientError('POST /logs', err);
    }
  }

  // --- PUT / DELETE /api/refs/:loc (Admin) ---
  const refMatch = /^\/refs\/([^/]+)$/.exec(subpath);
  if (refMatch) {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;
    const loc = safeDecode(refMatch[1]);

    if (!isLocation(loc)) {
      return { status: 400, body: { ok: false, code: 'invalid', message: 'Invalid location code.' } };
    }

    if (method === 'PUT') {
      try {
        const auth = await requireAdmin(client, authHeader);
        if ('result' in auth) return auth.result;

        const payload = (body ?? {}) as { items?: unknown; meta?: unknown };
        const rawItems = Array.isArray(payload.items) ? payload.items : [];
        const seen = new Set<string>();
        const rows: RefRow[] = [];
        for (const item of rawItems.slice(0, 20000)) {
          const r = (item ?? {}) as Record<string, unknown>;
          const id = normVin(r.id);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          rows.push({
            loc,
            id,
            model: str(r.model, 120),
            color: str(r.color, 120),
          });
        }

        const { error: delErr } = await client.from('vin_refs').delete().eq('loc', loc);
        if (delErr) throw delErr;
        for (const batch of chunk(rows)) {
          const { error } = await client.from('vin_refs').upsert(batch, { onConflict: 'loc,id' });
          if (error) throw error;
        }

        const currentMeta = await readConfig<Partial<Record<LocationCode, RefMeta>>>(client, 'ref_meta', {});
        const meta = (payload.meta ?? {}) as RefMeta;
        await writeConfig(client, 'ref_meta', {
          ...(currentMeta && typeof currentMeta === 'object' ? currentMeta : {}),
          [loc]: {
            file: str(meta.file, 200),
            at: num(meta.at),
            by: auth.user.name,
            dups: Array.isArray(meta.dups) ? meta.dups.slice(0, 200).map((d) => normVin(d)) : [],
            totalRows: num(meta.totalRows, rows.length),
            uniqueCount: rows.length,
          },
        });

        return { status: 200, body: { ok: true, count: rows.length } };
      } catch (err) {
        return clientError('PUT /refs/:loc', err);
      }
    }

    if (method === 'DELETE') {
      try {
        const auth = await requireAdmin(client, authHeader);
        if ('result' in auth) return auth.result;

        const { error } = await client.from('vin_refs').delete().eq('loc', loc);
        if (error) throw error;
        const currentMeta = await readConfig<Partial<Record<LocationCode, RefMeta>>>(client, 'ref_meta', {});
        const nextMeta = { ...(currentMeta && typeof currentMeta === 'object' ? currentMeta : {}) };
        delete nextMeta[loc];
        await writeConfig(client, 'ref_meta', nextMeta);
        return { status: 200, body: { ok: true } };
      } catch (err) {
        return clientError('DELETE /refs/:loc', err);
      }
    }
  }

  // --- POST /api/inventory/clear (Admin) ---
  if (method === 'POST' && subpath === '/inventory/clear') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireAdmin(client, authHeader);
      if ('result' in auth) return auth.result;

      const delResults = await Promise.all([
        client.from('vin_scans').delete().neq('id', ''),
        client.from('vin_refs').delete().neq('id', ''),
        client.from('vin_dups').delete().neq('id', ''),
        client.from('vin_logs').delete().neq('id', ''),
      ]);
      for (const r of delResults) {
        if (r.error) throw r.error;
      }
      await writeConfig(client, 'ref_meta', {});
      return { status: 200, body: { ok: true } };
    } catch (err) {
      return clientError('POST /inventory/clear', err);
    }
  }

  // --- PUT /api/catalog (Admin) ---
  if (method === 'PUT' && subpath === '/catalog') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireAdmin(client, authHeader);
      if ('result' in auth) return auth.result;

      const validated = validateCatalogInput(body);
      if (!validated.ok) {
        return { status: 400, body: { ok: false, code: 'invalid', message: validated.message } };
      }
      await writeConfig(client, 'catalog', validated.catalog);
      return { status: 200, body: { ok: true, catalog: validated.catalog } };
    } catch (err) {
      return clientError('PUT /catalog', err);
    }
  }

  // --- POST /api/users (Admin) ---
  if (method === 'POST' && subpath === '/users') {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;

    try {
      const auth = await requireAdmin(client, authHeader);
      if ('result' in auth) return auth.result;

      const r = (body ?? {}) as Record<string, unknown>;
      const id = str(r.id, 120);
      const name = str(r.name, 120);
      const email = str(r.email, 160).toLowerCase();
      const password = typeof r.password === 'string' ? r.password : '';
      const loc = r.loc === '' ? '' : isLocation(r.loc) ? r.loc : '';

      if (!id || !name || !email.includes('@') || !isRole(r.role)) {
        return { status: 400, body: { ok: false, code: 'invalid', message: 'Invalid user details.' } };
      }
      if (password.length < 8) {
        return { status: 400, body: { ok: false, code: 'invalid', message: 'Password must be at least 8 characters.' } };
      }

      const users = await readConfig<StoredUser[]>(client, 'users', []);
      if (users.some((u) => u.email.toLowerCase() === email)) {
        return { status: 409, body: { ok: false, code: 'duplicate', message: 'A user with this email already exists.' } };
      }
      const next: StoredUser = {
        id,
        name,
        email,
        passwordHash: hashPassword(password),
        role: r.role,
        active: true,
        loc,
        createdAt: num(r.createdAt),
      };
      await writeConfig(client, 'users', [...users, next]);
      return { status: 201, body: { ok: true, user: toPublicUser(next) } };
    } catch (err) {
      return clientError('POST /users', err);
    }
  }

  // --- PATCH / DELETE /api/users/:id (Admin) ---
  const userMatch = /^\/users\/([^/]+)$/.exec(subpath);
  if (userMatch) {
    const conn = getClient();
    if ('result' in conn) return conn.result;
    const { client } = conn;
    const id = str(safeDecode(userMatch[1]), 120);

    if (method === 'PATCH') {
      try {
        const auth = await requireAdmin(client, authHeader);
        if ('result' in auth) return auth.result;

        const patch = (body ?? {}) as Record<string, unknown>;
        const users = await readConfig<StoredUser[]>(client, 'users', []);
        const idx = users.findIndex((u) => u.id === id);
        if (idx === -1) {
          return { status: 404, body: { ok: false, code: 'not_found', message: 'User not found.' } };
        }
        const target = users[idx];
        const nextRole = isRole(patch.role) ? patch.role : target.role;
        const nextActive = typeof patch.active === 'boolean' ? patch.active : target.active;
        const nextLoc = patch.loc === '' ? '' : isLocation(patch.loc) ? patch.loc : target.loc;
        const nextName = patch.name !== undefined ? str(patch.name, 120) || target.name : target.name;

        let nextPasswordHash = target.passwordHash;
        if (patch.password !== undefined) {
          if (typeof patch.password === 'string' && patch.password.length >= 8) {
            nextPasswordHash = hashPassword(patch.password);
          } else {
            return { status: 400, body: { ok: false, code: 'invalid', message: 'Password must be at least 8 characters.' } };
          }
        }

        const otherActiveAdmins = users.filter((u) => u.id !== id && u.role === 'admin' && u.active);
        if (target.role === 'admin' && target.active && (nextRole !== 'admin' || !nextActive) && otherActiveAdmins.length === 0) {
          return { status: 400, body: { ok: false, code: 'invalid', message: 'Cannot deactivate or demote the last active admin.' } };
        }

        const updated: StoredUser = {
          ...target,
          name: nextName,
          role: nextRole,
          active: nextActive,
          loc: nextLoc,
          passwordHash: nextPasswordHash,
        };
        const nextUsers = [...users];
        nextUsers[idx] = updated;
        await writeConfig(client, 'users', nextUsers);
        return { status: 200, body: { ok: true, user: toPublicUser(updated) } };
      } catch (err) {
        return clientError('PATCH /users/:id', err);
      }
    }

    if (method === 'DELETE') {
      try {
        const auth = await requireAdmin(client, authHeader);
        if ('result' in auth) return auth.result;

        const users = await readConfig<StoredUser[]>(client, 'users', []);
        const target = users.find((u) => u.id === id);
        if (!target) {
          return { status: 404, body: { ok: false, code: 'not_found', message: 'User not found.' } };
        }
        if (target.role === 'admin' && users.filter((u) => u.role === 'admin' && u.active).length <= 1) {
          return { status: 400, body: { ok: false, code: 'invalid', message: 'Cannot remove the last active admin.' } };
        }
        await writeConfig(client, 'users', users.filter((u) => u.id !== id));
        return { status: 200, body: { ok: true } };
      } catch (err) {
        return clientError('DELETE /users/:id', err);
      }
    }
  }

  return { status: 404, body: { ok: false, code: 'not_found', message: 'API route not found.' } };
}
