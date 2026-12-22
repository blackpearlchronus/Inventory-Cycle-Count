# VIN Cycle Count

Web application for TriMotors Technology Corporation vehicle inventory cycle counting across branches (`ALABANG`, `CDO`, `DAVAO`, `CEBU`, `PAGADIAN`), backed by Supabase through server-side Netlify Functions.

## Features

- **Scanning**: Barcode camera scanning or keyboard entry with duplicate-VIN blocking and auto-assigned user location. Entering or scanning a VIN performs an instant per-location lookup against the uploaded reference list (`vin_refs`) to auto-fill **Model** and **Color** while keeping both fields editable (with a manual-edit lock so user edits are not overwritten, plus `"Auto-filled from reference file"` / `"Edited manually"` hints and custom-value support). **Model**, **Color**, **Type**, **Status**, **Warehouse**, and **Lot number** stay filled between scans; **VIN**, **Remarks**, and **Type-based checklist ticks** clear after each saved scan. Selecting `SKD` or `CBU` displays large, phone-friendly checklist checkboxes; switching types clears the previous type's ticks.
- **Scanned Records**: Searchable, sortable, paginated table with **Type**, **Status**, **Checklist** summary (click to expand inline item-by-item `Yes`/`No` details), sync-status and checklist filters (`Complete`, `Incomplete`, `N/A`), plus **Export Excel** (`.xlsx`) and **Export CSV** (`.csv`) using the full 25-column formula-safe report format.
- **VIN Matching**: Upload reference manifests (`.xlsx`, `.xls`, `.csv`), download location-scoped templates, inspect Matched / Unmatched / Unscanned / Ref Duplicates, and export each bucket to Excel. Matched and Unmatched tables scroll horizontally on mobile with a sticky left **VIN** column and show **Location**, **Model**, **Color**, **Type**, **Status**, **Warehouse**, **Lot**, **Remarks**, all 14 checklist items (`Yes`, `No`, or `-` for N/A), and **Scanned by**.
- **Dashboard**: Per-location KPIs, completion bar, Matched vs Unmatched chart, stacked **Daily scanned qty per location** chart and table, and breakdown charts for **Model**, **Location**, **Warehouse**, **Type**, and **Status**.
- **User Management (Admin only)**: Manage operator accounts, roles (`admin`, `encoder`, `viewer`), assigned locations, Supabase Pull/Push sync, JSON backup/restore, activity logs, and the **Unit catalog (Models, Colors, Types, Status)**.

## Unit Catalog (Models, Colors, Types, Status)

- Managed in **User Management → Unit catalog (Models, Colors, Types, Status)** (Administrators only, enforced both in the UI and on the server via `PUT /api/catalog`).
- Each category supports adding one entry or multiple entries separated by commas or new lines. Values are trimmed, capped at 120 characters (max 500 items per list), sorted alphabetically, and de-duplicated case-insensitively.
- **Import from records** collects unique Models and Colors from existing scans and references, plus Types and Status values from existing scans.
- Older saved data without `types`, `statuses`, `type`, `status`, or `checks` loads safely, defaulting catalog lists to `[]`, scan strings to `''`, and `checks` to `{}` (`-` in all checklist columns).

## Type-Based Checklist & Report Exports

- Checklist items are defined once in `CHECKLIST_BY_TYPE` inside `src/types.ts` and shared by the Scanning, Scanned Records, VIN Matching, export utilities, and server API (matched case-insensitively on trimmed `Type`):
  - **SKD**: `O2 Sensor`, `Stepper Motor`, `Windshield Set`, `Small Box`, `Medium Box`, `Large Box`
  - **CBU**: `Side Mirror`, `Tools`, `Battery`, `Key`, `Matting`, `Wheel (Spare)`, `Manual`, `Remote`
  - Any other type (or blank) displays no checklist and exports `-` for all checklist columns.
- All scanned and matched Excel/CSV exports use this exact 25-column order:
  `VIN`, `Location`, `Model`, `Color`, `Type`, `Status`, `Warehouse`, `Lot`, `Remarks`, `O2 Sensor`, `Stepper Motor`, `Windshield Set`, `Small Box`, `Medium Box`, `Large Box`, `Side Mirror`, `Tools`, `Battery`, `Key`, `Matting`, `Wheel (Spare)`, `Manual`, `Remote`, `Scanned By`, `Date/Time`.
- Checklist cells render literally as `Yes`, `No`, or `-` (not applicable). Free-text cells (such as VIN, remarks, model, color, etc.) starting with `=`, `+`, `-`, or `@` are prefixed with `'` to guard against spreadsheet formula injection.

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

### Existing databases: Add `type`, `status`, and `checks` columns

If your Supabase database already exists, run this idempotent migration block in the SQL Editor (safe to run more than once):

```sql
alter table public.vin_scans add column if not exists type text not null default '';
alter table public.vin_scans add column if not exists status text not null default '';
alter table public.vin_scans add column if not exists checks jsonb not null default '{}'::jsonb;
```

Existing scan rows are preserved and display blank `type`/`status` and `-` in all checklist columns. RLS remains enabled with no `anon` or `authenticated` policies and unchanged `service_role` grants.

## API Endpoints

All `/api/*` requests are routed to `netlify/functions/api.ts` (via `netlify.toml` before the SPA fallback) and handled by `netlify/functions/_shared/apiHandler.ts`. Local development mounts the exact same handler inside `server.ts`.

- `GET /api/supabase/status` — Connection & schema check.
- `POST /api/auth/bootstrap` — One-time creation of the first Administrator when `users` is empty.
- `POST /api/auth/login` — Server-side `scrypt` login returning a signed Bearer session token (stored in memory only).
- `GET /api/workspace` (Admin only) — Pull scans (including `type`, `status`, and sanitized `checks`), references, duplicates, logs, users, ref metadata, and catalog (including `types` and `statuses`).
- `POST /api/workspace/replace` (Admin only) — Push workspace state to Supabase with server-side validation for strings, length limits, and `checks`.
- `POST /api/scans` (Admin / Encoder) — Insert a scan record (validating optional `type`/`status` strings max 120 chars and `checks` as a plain object ≤ 4096 bytes with boolean values and only keys allowed for the record's type).
- `PATCH /api/scans/:vin` (Admin only) — Update `sync`, `type`, `status`, and/or `checks` on a scan record (validating `checks` against the effective type and clearing `checks` to `{}` if the checklist type changes without new `checks`).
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
