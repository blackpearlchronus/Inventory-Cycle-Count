# VIN Cycle Count

Web application for TriMotors Technology Corporation vehicle inventory cycle counting across branches (`ALABANG`, `CDO`, `DAVAO`, `CEBU`, `PAGADIAN`), backed by Supabase through server-side Netlify Functions.

## Features

- **Scanning**: Barcode camera scanning or keyboard entry with duplicate-VIN blocking and auto-assigned user location. **Model**, **Color**, **Type**, **Status**, **Warehouse**, and **Lot number** stay filled between scans; only **VIN** and **Remarks** clear. Dropdowns pull from the Unit catalog with an `Other (type custom)…` fallback (and free-text fallback when a catalog list is empty).
- **Scanned Records**: Searchable, sortable, paginated table with **Type**, **Status**, and sync-status filters, plus **Export Excel** (`.xlsx`) and **Export CSV** (`.csv`) including **Type** and **Status**.
- **VIN Matching**: Upload reference manifests (`.xlsx`, `.xls`, `.csv`), download location-scoped templates, inspect Matched / Unmatched / Unscanned / Ref Duplicates, and export each bucket to Excel. Matched and Unmatched scanned tables and exports include **Type** and **Status**.
- **Dashboard**: Per-location KPIs, completion bar, Matched vs Unmatched chart, stacked **Daily scanned qty per location** chart and table, and breakdown charts for **Model**, **Location**, **Warehouse**, **Type**, and **Status**.
- **User Management (Admin only)**: Manage operator accounts, roles (`admin`, `encoder`, `viewer`), assigned locations, Supabase Pull/Push sync, JSON backup/restore, activity logs, and the **Unit catalog (Models, Colors, Types, Status)**.

## Unit Catalog (Models, Colors, Types, Status)

- Managed in **User Management → Unit catalog (Models, Colors, Types, Status)** (Administrators only, enforced both in the UI and on the server via `PUT /api/catalog`).
- Each category supports adding one entry or multiple entries separated by commas or new lines. Values are trimmed, capped at 120 characters (max 500 items per list), sorted alphabetically, and de-duplicated case-insensitively.
- **Import from records** collects unique Models and Colors from existing scans and references, plus Types and Status values from existing scans.
- Older saved data without `types`, `statuses`, `type`, or `status` loads safely, defaulting catalog lists to `[]` and scan fields to `''`.

## Environment Variables (Server-Side Only)

Configure these in Netlify (**Site configuration → Environment variables**) or your local `.env`. Never prefix them with `VITE_` or expose them in client code.

| Variable | Required | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | Yes | Your Supabase project HTTPS URL (`https://<project>.supabase.co`). |
| `SUPABASE_SECRET_KEY` | Yes | Your Supabase secret key, sent exclusively in the `apikey` header (never in `Authorization`). |
| `SESSION_SECRET` | Optional | Optional HMAC secret for signing session tokens (otherwise derived deterministically from `SUPABASE_SECRET_KEY`). |

## Supabase Schema & Migration

Run `supabase/schema.sql` in your Supabase **SQL Editor**. It:

- Creates `vin_scans`, `vin_refs`, `vin_dups`, `vin_logs`, and `vin_app_config`.
- Enables Row Level Security (RLS) on all tables with **no** `anon` or `authenticated` policies, revokes direct client access from `anon`/`authenticated`, and grants `select, insert, update, delete` on those tables to `service_role`.
- Stores the Unit catalog (`models`, `colors`, `types`, `statuses`) under `vin_app_config` (`key = 'catalog'`).

### Existing databases: Add `type` and `status` columns

If your Supabase database already exists, run this idempotent migration block in the SQL Editor (safe to run more than once):

```sql
alter table public.vin_scans add column if not exists type text not null default '';
alter table public.vin_scans add column if not exists status text not null default '';
```

Existing scan rows are preserved and display a blank `type` and `status`.

## API Endpoints

All `/api/*` requests are routed to `netlify/functions/api.ts` (via `netlify.toml` before the SPA fallback) and handled by `netlify/functions/_shared/apiHandler.ts`. Local development mounts the exact same handler inside `server.ts`.

- `GET /api/supabase/status` — Connection & schema check.
- `POST /api/auth/bootstrap` — One-time creation of the first Administrator when `users` is empty.
- `POST /api/auth/login` — Server-side `scrypt` login returning a signed Bearer session token (stored in memory only).
- `GET /api/workspace` (Admin only) — Pull scans (including `type` and `status`), references, duplicates, logs, users, ref metadata, and catalog (including `types` and `statuses`).
- `POST /api/workspace/replace` (Admin only) — Push workspace state to Supabase with server-side string and length validation.
- `POST /api/scans` (Admin / Encoder) — Insert a scan record (validating optional `type` and `status` strings, max 120 chars).
- `PATCH /api/scans/:vin` (Admin only) — Update `sync`, `type`, and/or `status` on a scan record (validating `type` and `status` strings, max 120 chars).
- `DELETE /api/scans/:vin` (Admin only) — Delete a scan record.
- `PUT /api/catalog` (Admin only) — Validate, trim, de-duplicate, and save `models`, `colors`, `types`, and `statuses`.
- `POST /api/dups`, `POST /api/logs`, `PUT/DELETE /api/refs/:loc`, `POST /api/inventory/clear`, `POST/PATCH/DELETE /api/users` — Inventory and user management routes.

Supabase error logs record only `context`, `code`, `message`, `details`, and `hint` with any keys, JWTs, or Bearer tokens redacted.

## Local Development & Deployment

```bash
npm install
npm run dev      # Express + Vite dev server on port 3000
npm run lint     # TypeScript check (tsc --noEmit)
npm run build    # Production build to dist/
```

For Netlify deployments, `netlify.toml` builds `dist/`, bundles `netlify/functions/` with `esbuild`, and redirects `/api/*` to `/.netlify/functions/api/:splat` (`status = 200`, `force = true`) before the `/* -> /index.html` SPA fallback.
