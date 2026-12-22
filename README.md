# VIN Cycle Count

Web application for TriMotors Technology Corporation vehicle inventory cycle counting across branches (`ALABANG`, `CDO`, `DAVAO`, `CEBU`, `PAGADIAN`), backed by Supabase through server-side Netlify Functions.

## Features

- **Scanning**: Barcode camera scanning or keyboard entry with duplicate-VIN blocking and auto-assigned user location. Entering or scanning a VIN performs an instant per-location lookup against the uploaded reference list (`vin_refs`) to auto-fill **Model** and **Color** while keeping both fields editable (with a manual-edit lock so user edits are not overwritten, plus `"Auto-filled from reference file"` / `"Edited manually"` hints and custom-value support). **Model**, **Color**, **Type**, **Status**, **Warehouse**, and **Lot number** stay filled between scans; **VIN**, **Remarks**, and **Type-based checklist ticks** clear after each saved scan. Selecting `SKD` or `CBU` displays large, phone-friendly checklist checkboxes; switching types clears the previous type's ticks.
- **Scanned Records**: Searchable, sortable, paginated table with **Type**, **Status**, **Checklist** summary (click to expand inline item-by-item `Yes`/`No` details), sync-status and checklist filters (`Complete`, `Incomplete`, `N/A`), plus **Export Excel** (`.xlsx`) and **Export CSV** (`.csv`) using the full 25-column formula-safe report format.
- **VIN Matching**: Upload reference manifests (`.xlsx`, `.xls`, `.csv`), download location-scoped templates, inspect Matched / Unmatched / Unscanned / Ref Duplicates, and export each bucket to Excel. Matched and Unmatched tables scroll horizontally on mobile with a sticky left **VIN** column and show **Location**, **Model**, **Color**, **Type**, **Status**, **Warehouse**, **Lot**, **Remarks**, all 14 checklist items (`Yes`, `No`, or `-` for N/A), and **Scanned by**.
- **Dashboard**: Per-location KPIs, completion bar, Matched vs Unmatched chart, stacked **Daily scanned qty per location** chart and table, and breakdown charts for **Model**, **Location**, **Warehouse**, **Type**, and **Status**.
- **User Management (Admin only)**: Manage operator accounts, roles (`admin`, `encoder`, `viewer`), assigned locations, JSON backup/restore, activity logs, and the **Unit catalog (Models, Colors, Types, Status)**. All changes sync to Supabase automatically — there is no manual Pull/Push sync panel.

## Automatic Sync & Offline Outbox

- **Header Status & Retry (All Roles)**: The top bar displays a live connection badge (**Online**, **Offline**, or **Reconnecting**), the count of unsynced scans, and a **Retry all** button whenever unsynced scans exist.
- **Automatic Persistence**: Every change is saved automatically via a durable outbox with exponential backoff retry: scans, duplicate attempts, activity logs, the unit catalog (models, colors, types, status), reference files, and user changes (passwords are never stored in browser `localStorage`).
- **Role-Scoped Auto-Refresh**: After sign-in and on a 30-second timer (plus browser `online`, focus, and tab-visibility events), the app pulls fresh data from `GET /api/sync` scoped to the user's role and location, merging without overwriting any unsynced local scans.
- **One-Time Browser Migration**: The first time a signed-in user opens the updated app, any records already saved in `localStorage` that do not yet exist on Supabase are queued and uploaded automatically (skipping VINs already on the server). A progress banner (`Uploading X saved records`) tracks completion, and pending migration items are cleared from `localStorage` only after the server confirms them.
- **Shift Sessions & Safe Sign-Out**: Server tokens are stored in `sessionStorage` for a 12-hour shift so page refreshes keep you signed in. On `401` expiry you are asked to sign in again without losing unsynced scans, and signing out with unsynced scans shows a warning without deleting them.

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

- `GET /api/supabase/status` — Connection & schema check for the header status badge (exposes no keys or secrets).
- `POST /api/auth/bootstrap` — One-time creation of the first Administrator when `users` is empty.
- `POST /api/auth/login` — Server-side `scrypt` login returning a signed 12-hour Bearer session token.
- `GET /api/sync` (All signed-in roles) — Role- and location-scoped workspace sync returning scans (including `type`, `status`, and sanitized `checks`), references, duplicates, logs, users, ref metadata, and catalog.
- `POST /api/scans` (Admin / Encoder) — Idempotent scan insert (duplicate VIN with matching data returns `200`; validates optional `type`/`status` strings max 120 chars and `checks` as a plain object ≤ 4096 bytes with boolean values and only keys allowed for the record's type).
- `PATCH /api/scans/:vin` (Admin only) — Update `sync`, `type`, `status`, and/or `checks` on a scan record (validating `checks` against the effective type and clearing `checks` to `{}` if the checklist type changes without new `checks`).
- `POST /api/scans/mark-synced` (Admin only) — Mark pending/failed scans synced for the given scope.
- `DELETE /api/scans/:vin` (Admin only) — Delete a scan record.
- `PUT /api/catalog` (Admin only) — Validate, trim, de-duplicate, and save `models`, `colors`, `types`, and `statuses`.
- `POST /api/dups`, `POST /api/logs`, `PUT/DELETE /api/refs/:loc`, `POST /api/inventory/clear`, `POST/PATCH/DELETE /api/users` — Inventory and user management routes.

The legacy `GET /api/workspace` and `POST /api/workspace/replace` endpoints have been removed. Supabase error logs record only `context`, `code`, `message`, `details`, and `hint` with any keys, JWTs, or Bearer tokens redacted.

## Local Development & Deployment

```bash
npm install
npm run dev      # Express + Vite dev server on port 3000
npm run lint     # TypeScript check (tsc --noEmit)
npm run build    # Production build to dist/
```

For Netlify deployments, `netlify.toml` builds `dist/`, bundles `netlify/functions/` with `esbuild`, and redirects `/api/*` to `/.netlify/functions/api/:splat` (`status = 200`, `force = true`) before the `/* -> /index.html` SPA fallback.
