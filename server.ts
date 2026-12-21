import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOCATIONS = ['ALABANG', 'CDO', 'DAVAO', 'CEBU', 'PAGADIAN'] as const;
const ROLES = ['admin', 'encoder', 'viewer'] as const;
const SYNC_STATUSES = ['pending', 'synced', 'failed'] as const;
const LOG_STATUSES = ['OK', 'BLOCKED', 'WARN', 'ERROR'] as const;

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

interface ScanRow {
  id: string;
  loc: LocationCode;
  model: string;
  color: string;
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
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '::1' || h === '[::1]' || h.endsWith('.local')) return true;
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

function getSupabaseConfig(): { url: string; anonKey: string } | { error: string } {
  const rawUrl = (process.env.SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  if (!rawUrl || !anonKey) {
    return { error: 'SUPABASE_URL or SUPABASE_ANON_KEY is not configured.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { error: 'SUPABASE_URL is not a valid URL.' };
  }
  if (parsed.protocol !== 'https:') {
    return { error: 'SUPABASE_URL must use https://.' };
  }
  if (isBlockedHostname(parsed.hostname)) {
    return { error: 'SUPABASE_URL host is not permitted.' };
  }
  return { url: parsed.origin, anonKey };
}

let cachedClient: { key: string; client: SupabaseClient } | null = null;

function getSupabaseClient(): { client: SupabaseClient } | { code: 'not_configured'; message: string } {
  const cfg = getSupabaseConfig();
  if ('error' in cfg) {
    return { code: 'not_configured', message: cfg.error };
  }
  const cacheKey = `${cfg.url}|${cfg.anonKey.slice(0, 12)}|${cfg.anonKey.length}`;
  if (cachedClient && cachedClient.key === cacheKey) {
    return { client: cachedClient.client };
  }
  const client = createClient(cfg.url, cfg.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  cachedClient = { key: cacheKey, client };
  return { client };
}

function mapSupabaseError(err: unknown): { status: number; code: string; message: string } {
  const e = (err ?? {}) as { code?: string; message?: string; details?: string };
  const code = String(e.code || '');
  const msg = String(e.message || '');

  if (code === 'PGRST205' || code === '42P01' || /could not find the table/i.test(msg)) {
    return {
      status: 409,
      code: 'schema_missing',
      message: 'Connected to Supabase, but the app tables are not created yet. Run supabase/schema.sql in your Supabase SQL Editor.',
    };
  }
  if (code === '42501' || code === 'PGRST301' || /invalid api key|jwt|unauthorized|permission denied/i.test(msg)) {
    return {
      status: 401,
      code: 'auth_error',
      message: 'Supabase rejected the request. Check your SUPABASE_ANON_KEY and table policies.',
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

function normalizeCatalog(raw: unknown): UnitCatalog {
  const obj = (raw ?? {}) as { models?: unknown; colors?: unknown };
  const clean = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    const seen = new Map<string, string>();
    for (const item of arr) {
      const s = str(item, 120);
      if (s && !seen.has(s.toLowerCase())) seen.set(s.toLowerCase(), s);
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  };
  return { models: clean(obj.models), colors: clean(obj.colors) };
}

function sendClientError(res: Response, err: unknown): void {
  const mapped = mapSupabaseError(err);
  console.error('[supabase-api]', mapped.code);
  res.status(mapped.status).json({ ok: false, code: mapped.code, message: mapped.message });
}

function requireSupabase(res: Response): SupabaseClient | null {
  const result = getSupabaseClient();
  if ('code' in result) {
    res.status(503).json({ ok: false, code: result.code, message: result.message });
    return null;
  }
  return result.client;
}

function buildApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  // --- Connection status / health check ---
  app.get('/api/supabase/status', async (_req: Request, res: Response) => {
    const clientResult = getSupabaseClient();
    if ('code' in clientResult) {
      res.json({
        configured: false,
        connected: false,
        schemaReady: false,
        code: clientResult.code,
        message: clientResult.message,
      });
      return;
    }

    try {
      const { count, error } = await clientResult.client
        .from('vin_scans')
        .select('id', { count: 'exact', head: true });
      if (error) {
        const mapped = mapSupabaseError(error);
        const reachable = mapped.code === 'schema_missing';
        res.json({
          configured: true,
          connected: reachable,
          schemaReady: false,
          code: mapped.code,
          message: mapped.message,
        });
        return;
      }
      res.json({
        configured: true,
        connected: true,
        schemaReady: true,
        scanCount: count ?? 0,
        message: 'Connected to Supabase.',
      });
    } catch (err) {
      const mapped = mapSupabaseError(err);
      res.json({
        configured: true,
        connected: false,
        schemaReady: false,
        code: mapped.code,
        message: mapped.message,
      });
    }
  });

  // --- Fetch full workspace ---
  app.get('/api/workspace', async (_req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    try {
      const [scansRes, refsRes, dupsRes, logsRes, storedUsers, refMeta, catalog] = await Promise.all([
        client.from('vin_scans').select('*').order('at', { ascending: false }).limit(10000),
        client.from('vin_refs').select('*').limit(20000),
        client.from('vin_dups').select('*').order('at', { ascending: false }).limit(500),
        client.from('vin_logs').select('*').order('at', { ascending: false }).limit(500),
        readConfig<StoredUser[]>(client, 'users', []),
        readConfig<Partial<Record<LocationCode, RefMeta>>>(client, 'ref_meta', {}),
        readConfig<UnitCatalog>(client, 'catalog', { models: [], colors: [] }),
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

      res.json({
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
      });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  // --- Replace / push full workspace (backup restore, sample load, initial push) ---
  app.post('/api/workspace/replace', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawScans = Array.isArray(body.scans) ? body.scans : [];
    const rawRefs = Array.isArray(body.refs) ? body.refs : [];
    const rawDups = Array.isArray(body.dups) ? body.dups : [];
    const rawLogs = Array.isArray(body.logs) ? body.logs : [];
    const rawUsers = Array.isArray(body.users) ? body.users : null;
    const rawSettings = (body.settings ?? {}) as { refs?: unknown; catalog?: unknown };

    const scans: ScanRow[] = [];
    const seenScans = new Set<string>();
    for (const item of rawScans.slice(0, 10000)) {
      const r = (item ?? {}) as Record<string, unknown>;
      const id = normVin(r.id);
      if (!id || id.length < 5 || !isLocation(r.loc) || seenScans.has(id)) continue;
      seenScans.add(id);
      scans.push({
        id,
        loc: r.loc,
        model: str(r.model, 120),
        color: str(r.color, 120),
        wh: str(r.wh, 120),
        lot: str(r.lot, 120),
        rem: str(r.rem, 500),
        scanned_by: str(r.by, 120) || 'Operator',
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

    try {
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
        if (nextUsers.length > 0) {
          await writeConfig(client, 'users', nextUsers);
        }
      }

      const refMeta =
        rawSettings.refs && typeof rawSettings.refs === 'object' ? rawSettings.refs : {};
      await writeConfig(client, 'ref_meta', refMeta);
      await writeConfig(client, 'catalog', normalizeCatalog(rawSettings.catalog));

      res.json({
        ok: true,
        counts: {
          scans: scans.length,
          refs: refs.length,
          dups: dups.length,
          logs: logs.length,
        },
      });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  // --- Scans ---
  app.post('/api/scans', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const r = (req.body ?? {}) as Record<string, unknown>;
    const id = normVin(r.id);
    if (id.length < 5 || !isLocation(r.loc)) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Valid VIN and location are required.' });
      return;
    }

    const row: ScanRow = {
      id,
      loc: r.loc,
      model: str(r.model, 120),
      color: str(r.color, 120),
      wh: str(r.wh, 120),
      lot: str(r.lot, 120),
      rem: str(r.rem, 500),
      scanned_by: str(r.by, 120) || 'Operator',
      at: num(r.at),
      sync: isSyncStatus(r.sync) ? r.sync : 'synced',
    };

    try {
      const { error } = await client.from('vin_scans').insert(row);
      if (error) throw error;
      res.status(201).json({ ok: true, id: row.id });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  app.patch('/api/scans/:vin', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const vin = normVin(req.params.vin);
    const sync = (req.body as { sync?: unknown })?.sync;
    if (!vin || !isSyncStatus(sync)) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Valid VIN and sync status required.' });
      return;
    }

    try {
      const { error } = await client.from('vin_scans').update({ sync }).eq('id', vin);
      if (error) throw error;
      res.json({ ok: true });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  app.post('/api/scans/mark-synced', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const rawLoc = (req.body as { loc?: unknown })?.loc;
    try {
      let query = client.from('vin_scans').update({ sync: 'synced' }).neq('sync', 'synced');
      if (rawLoc && isLocation(rawLoc)) {
        query = query.eq('loc', rawLoc);
      }
      const { error } = await query;
      if (error) throw error;
      res.json({ ok: true });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  app.delete('/api/scans/:vin', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const vin = normVin(req.params.vin);
    if (!vin) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Valid VIN required.' });
      return;
    }

    try {
      const { error } = await client.from('vin_scans').delete().eq('id', vin);
      if (error) throw error;
      res.json({ ok: true });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  // --- Duplicates & Logs ---
  app.post('/api/dups', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const r = (req.body ?? {}) as Record<string, unknown>;
    const id = str(r.id, 120);
    const vin = normVin(r.vin);
    if (!id || !vin || !isLocation(r.loc)) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Invalid duplicate record.' });
      return;
    }

    try {
      const { error } = await client.from('vin_dups').upsert(
        {
          id,
          vin,
          attempted_by: str(r.by, 120) || 'Operator',
          at: num(r.at),
          loc: r.loc,
        },
        { onConflict: 'id' },
      );
      if (error) throw error;
      res.status(201).json({ ok: true });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  app.post('/api/logs', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const r = (req.body ?? {}) as Record<string, unknown>;
    const id = str(r.id, 120);
    if (!id) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Invalid log entry.' });
      return;
    }

    try {
      const { error } = await client.from('vin_logs').upsert(
        {
          id,
          actor: str(r.user, 120) || 'System',
          act: str(r.act, 200) || 'Activity',
          vin: str(r.vin, 120),
          status: isLogStatus(r.status) ? r.status : 'OK',
          at: num(r.at),
        },
        { onConflict: 'id' },
      );
      if (error) throw error;
      res.status(201).json({ ok: true });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  // --- Reference lists per location ---
  app.put('/api/refs/:loc', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const loc = req.params.loc;
    if (!isLocation(loc)) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Invalid location code.' });
      return;
    }

    const body = (req.body ?? {}) as { items?: unknown; meta?: unknown };
    const rawItems = Array.isArray(body.items) ? body.items : [];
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

    try {
      const { error: delErr } = await client.from('vin_refs').delete().eq('loc', loc);
      if (delErr) throw delErr;
      for (const batch of chunk(rows)) {
        const { error } = await client.from('vin_refs').upsert(batch, { onConflict: 'loc,id' });
        if (error) throw error;
      }

      const currentMeta = await readConfig<Partial<Record<LocationCode, RefMeta>>>(client, 'ref_meta', {});
      const meta = (body.meta ?? {}) as RefMeta;
      await writeConfig(client, 'ref_meta', {
        ...(currentMeta && typeof currentMeta === 'object' ? currentMeta : {}),
        [loc]: {
          file: str(meta.file, 200),
          at: num(meta.at),
          by: str(meta.by, 120),
          dups: Array.isArray(meta.dups) ? meta.dups.slice(0, 200).map((d) => normVin(d)) : [],
          totalRows: num(meta.totalRows, rows.length),
          uniqueCount: rows.length,
        },
      });

      res.json({ ok: true, count: rows.length });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  app.delete('/api/refs/:loc', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const loc = req.params.loc;
    if (!isLocation(loc)) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Invalid location code.' });
      return;
    }

    try {
      const { error } = await client.from('vin_refs').delete().eq('loc', loc);
      if (error) throw error;
      const currentMeta = await readConfig<Partial<Record<LocationCode, RefMeta>>>(client, 'ref_meta', {});
      const nextMeta = { ...(currentMeta && typeof currentMeta === 'object' ? currentMeta : {}) };
      delete nextMeta[loc];
      await writeConfig(client, 'ref_meta', nextMeta);
      res.json({ ok: true });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  // --- Clear inventory ---
  app.post('/api/inventory/clear', async (_req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    try {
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
      res.json({ ok: true });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  // --- Catalog ---
  app.put('/api/catalog', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    try {
      const catalog = normalizeCatalog(req.body);
      await writeConfig(client, 'catalog', catalog);
      res.json({ ok: true, catalog });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  // --- Users (server-side scrypt password hashing; never expose hashes) ---
  app.post('/api/users', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const r = (req.body ?? {}) as Record<string, unknown>;
    const id = str(r.id, 120);
    const name = str(r.name, 120);
    const email = str(r.email, 160).toLowerCase();
    const password = typeof r.password === 'string' ? r.password : '';
    const loc = r.loc === '' ? '' : isLocation(r.loc) ? r.loc : '';

    if (!id || !name || !email.includes('@') || !isRole(r.role)) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Invalid user details.' });
      return;
    }
    if (password && password.length < 8) {
      res.status(400).json({ ok: false, code: 'invalid', message: 'Password must be at least 8 characters.' });
      return;
    }

    try {
      const users = await readConfig<StoredUser[]>(client, 'users', []);
      if (users.some((u) => u.email.toLowerCase() === email)) {
        res.status(409).json({ ok: false, code: 'duplicate', message: 'A user with this email already exists.' });
        return;
      }
      const next: StoredUser = {
        id,
        name,
        email,
        passwordHash: password ? hashPassword(password) : undefined,
        role: r.role,
        active: true,
        loc,
        createdAt: num(r.createdAt),
      };
      await writeConfig(client, 'users', [...users, next]);
      res.status(201).json({ ok: true, user: toPublicUser(next) });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  app.patch('/api/users/:id', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const id = str(req.params.id, 120);
    const patch = (req.body ?? {}) as Record<string, unknown>;
    try {
      const users = await readConfig<StoredUser[]>(client, 'users', []);
      const idx = users.findIndex((u) => u.id === id);
      if (idx === -1) {
        res.status(404).json({ ok: false, code: 'not_found', message: 'User not found.' });
        return;
      }
      const target = users[idx];
      const nextRole = isRole(patch.role) ? patch.role : target.role;
      const nextActive = typeof patch.active === 'boolean' ? patch.active : target.active;
      const nextLoc = patch.loc === '' ? '' : isLocation(patch.loc) ? patch.loc : target.loc;
      const nextName = patch.name !== undefined ? str(patch.name, 120) || target.name : target.name;

      let nextPasswordHash = target.passwordHash;
      if (patch.password !== undefined) {
        if (patch.password === '' || patch.password === null) {
          nextPasswordHash = undefined;
        } else if (typeof patch.password === 'string' && patch.password.length >= 8) {
          nextPasswordHash = hashPassword(patch.password);
        } else {
          res.status(400).json({ ok: false, code: 'invalid', message: 'Password must be at least 8 characters.' });
          return;
        }
      }

      const otherActiveAdmins = users.filter((u) => u.id !== id && u.role === 'admin' && u.active);
      if (target.role === 'admin' && target.active && (nextRole !== 'admin' || !nextActive) && otherActiveAdmins.length === 0) {
        res.status(400).json({ ok: false, code: 'invalid', message: 'Cannot deactivate or demote the last active admin.' });
        return;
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
      res.json({ ok: true, user: toPublicUser(updated) });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  app.delete('/api/users/:id', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const id = str(req.params.id, 120);
    try {
      const users = await readConfig<StoredUser[]>(client, 'users', []);
      const target = users.find((u) => u.id === id);
      if (!target) {
        res.status(404).json({ ok: false, code: 'not_found', message: 'User not found.' });
        return;
      }
      if (target.role === 'admin' && users.filter((u) => u.role === 'admin' && u.active).length <= 1) {
        res.status(400).json({ ok: false, code: 'invalid', message: 'Cannot remove the last active admin.' });
        return;
      }
      await writeConfig(client, 'users', users.filter((u) => u.id !== id));
      res.json({ ok: true });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  // --- Server-side password verification ---
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const client = requireSupabase(res);
    if (!client) return;

    const email = str((req.body as { email?: unknown })?.email, 160).toLowerCase();
    const password = typeof (req.body as { password?: unknown })?.password === 'string'
      ? (req.body as { password: string }).password
      : '';

    try {
      const users = await readConfig<StoredUser[]>(client, 'users', []);
      const target = users.find((u) => u.email.toLowerCase() === email);
      if (!target) {
        res.status(401).json({ ok: false, message: 'No account found with that email.' });
        return;
      }
      if (!target.active) {
        res.status(403).json({ ok: false, message: 'This account is deactivated. Contact an administrator.' });
        return;
      }
      if (target.passwordHash && !verifyPassword(password, target.passwordHash)) {
        res.status(401).json({ ok: false, message: 'Incorrect password.' });
        return;
      }
      res.json({ ok: true, user: toPublicUser(target) });
    } catch (err) {
      sendClientError(res, err);
    }
  });

  return app;
}

async function main() {
  const app = buildApp();
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        next();
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Server listening on http://localhost:${port}`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
