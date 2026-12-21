import { useMemo, useRef, useState, type FormEvent } from 'react';
import {
  UserPlus,
  CheckCircle2,
  AlertTriangle,
  KeyRound,
  Trash2,
  Download,
  Upload,
  Search,
  Database,
  Plus,
  X,
  ArrowRightLeft,
  Cloud,
  RefreshCw,
} from 'lucide-react';
import type {
  ActivityLog,
  CatalogKind,
  LocationCode,
  SupabaseStatus,
  UnitCatalog,
  UserProfile,
  UserRole,
} from '../types';
import { LOCATIONS, ROLE_LABELS } from '../types';
import { formatDateTime } from '../utils/inventory';

interface UsersViewProps {
  currentUser: UserProfile;
  users: UserProfile[];
  logs: ActivityLog[];
  catalog: UnitCatalog;
  onCreateUser: (input: {
    name: string;
    email: string;
    password: string;
    role: UserRole;
    loc: LocationCode | '';
  }) => { ok: true } | { ok: false; message: string };
  onUpdateUser: (
    id: string,
    patch: Partial<Pick<UserProfile, 'name' | 'role' | 'loc' | 'active' | 'password'>>,
  ) => void;
  onDeleteUser: (id: string) => void;
  onSwitchUser: (id: string) => void;
  onAddCatalogItems: (kind: CatalogKind, rawInput: string) => number;
  onRemoveCatalogItem: (kind: CatalogKind, value: string) => void;
  onImportCatalogFromData: () => { models: number; colors: number; types: number; statuses: number };
  onExportBackup: () => void;
  onImportBackup: (file: File) => Promise<{ ok: true } | { ok: false; message: string }>;
  onLoadSampleData: () => void;
  onClearInventoryData: () => void;
  supabaseStatus: SupabaseStatus | null;
  hasServerSession: boolean;
  cloudBusy: boolean;
  onCheckSupabase: () => Promise<SupabaseStatus>;
  onPushSupabase: () => Promise<{ ok: true; message: string } | { ok: false; message: string }>;
  onPullSupabase: () => Promise<{ ok: true; message: string } | { ok: false; message: string }>;
}

export function UsersView({
  currentUser,
  users,
  logs,
  catalog,
  onCreateUser,
  onUpdateUser,
  onDeleteUser,
  onSwitchUser,
  onAddCatalogItems,
  onRemoveCatalogItem,
  onImportCatalogFromData,
  onExportBackup,
  onImportBackup,
  onLoadSampleData,
  onClearInventoryData,
  supabaseStatus,
  hasServerSession,
  cloudBusy,
  onCheckSupabase,
  onPushSupabase,
  onPullSupabase,
}: UsersViewProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('viewer');
  const [loc, setLoc] = useState<LocationCode | ''>('');
  const [createMsg, setCreateMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);

  const [catalogInputs, setCatalogInputs] = useState<Record<CatalogKind, string>>({
    models: '',
    colors: '',
    types: '',
    statuses: '',
  });
  const [catalogMsg, setCatalogMsg] = useState('');

  const [editingPwUserId, setEditingPwUserId] = useState<string | null>(null);
  const [newPwValue, setNewPwValue] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null);
  const [backupMsg, setBackupMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [cloudMsg, setCloudMsg] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [confirmPush, setConfirmPush] = useState(false);

  const [logQuery, setLogQuery] = useState('');
  const backupInputRef = useRef<HTMLInputElement>(null);

  const activeAdminCount = users.filter((u) => u.role === 'admin' && u.active).length;

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    setCreateMsg(null);
    const res = onCreateUser({
      name,
      email,
      password,
      role,
      loc,
    });
    if (res.ok) {
      setName('');
      setEmail('');
      setPassword('');
      setRole('viewer');
      setLoc('');
      setCreateMsg({ kind: 'ok', text: 'User account created in this local workspace.' });
    } else {
      setCreateMsg({ kind: 'bad', text: res.message });
    }
  };

  const handleSavePw = (userId: string) => {
    if (newPwValue && newPwValue.length < 8) {
      setPwMsg('Password must be at least 8 characters (or leave blank to clear).');
      return;
    }
    onUpdateUser(userId, { password: newPwValue || undefined });
    setEditingPwUserId(null);
    setNewPwValue('');
    setPwMsg('');
  };

  const handleBackupFile = async (file: File | undefined) => {
    if (!file) return;
    const res = await onImportBackup(file);
    setBackupMsg(
      res.ok
        ? { kind: 'ok', text: 'Backup restored successfully.' }
        : { kind: 'bad', text: res.message },
    );
    if (backupInputRef.current) backupInputRef.current.value = '';
  };

  const filteredLogs = useMemo(() => {
    const q = logQuery.trim().toLowerCase();
    if (!q) return logs.slice(0, 100);
    return logs
      .filter((l) => `${l.user} ${l.act} ${l.vin} ${l.status}`.toLowerCase().includes(q))
      .slice(0, 100);
  }, [logs, logQuery]);

  return (
    <div className="space-y-6">
      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-1">
          Create user
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
          Add an operator profile to switch roles and test location-scoped access locally.
        </p>

        <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div>
            <label htmlFor="cu-name" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Name
            </label>
            <input
              id="cu-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              placeholder="Full name"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="cu-email" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Email
            </label>
            <input
              id="cu-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              placeholder="user@company.com"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="cu-pw" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Password{supabaseStatus?.schemaReady ? '' : ' (optional)'}
            </label>
            <input
              id="cu-pw"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required={Boolean(supabaseStatus?.schemaReady)}
              minLength={supabaseStatus?.schemaReady ? 8 : undefined}
              autoComplete="new-password"
              placeholder="8+ characters"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label htmlFor="cu-role" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Role
            </label>
            <select
              id="cu-role"
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
            >
              <option value="viewer">Viewer</option>
              <option value="encoder">Encoder</option>
              <option value="admin">Admin</option>
            </select>
          </div>

          <div>
            <label htmlFor="cu-loc" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Location{role === 'admin' ? ' (default)' : ''}
            </label>
            <select
              id="cu-loc"
              value={loc}
              onChange={(e) => setLoc(e.target.value as LocationCode | '')}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
            >
              <option value="">{role === 'admin' ? 'None (all access)' : 'None'}</option>
              {LOCATIONS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>

          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white whitespace-nowrap"
          >
            <UserPlus className="w-4 h-4" />
            <span>Create</span>
          </button>
        </form>

        {createMsg && (
          <div
            role={createMsg.kind === 'bad' ? 'alert' : 'status'}
            className={`mt-4 flex items-center gap-2 p-3 rounded-lg text-sm ${
              createMsg.kind === 'ok'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
            }`}
          >
            {createMsg.kind === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
            <span>{createMsg.text}</span>
          </div>
        )}
      </section>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Users ({users.length})
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Administrators can access all locations. Encoders and viewers are scoped to their assigned location.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-6 whitespace-nowrap">Name & email</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Role</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Location</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Active</th>
                <th className="py-2.5 px-6 whitespace-nowrap text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {users.map((user) => {
                const isLastAdmin = user.role === 'admin' && user.active && activeAdminCount <= 1;
                const isCurrent = user.id === currentUser.id;
                return (
                  <tr key={user.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-6 whitespace-nowrap">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {user.name}
                        {isCurrent && (
                          <span className="ml-2 text-xs font-normal text-slate-500 dark:text-slate-400">
                            (you)
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{user.email}</div>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <select
                        aria-label={`Role for ${user.name}`}
                        value={user.role}
                        disabled={isLastAdmin}
                        onChange={(e) => onUpdateUser(user.id, { role: e.target.value as UserRole })}
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 disabled:opacity-60"
                      >
                        {(['admin', 'encoder', 'viewer'] as UserRole[]).map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <select
                        aria-label={`Location for ${user.name}`}
                        value={user.loc}
                        onChange={(e) => onUpdateUser(user.id, { loc: e.target.value as LocationCode | '' })}
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-800 dark:text-slate-200"
                      >
                        <option value="">{user.role === 'admin' ? 'No default' : 'None'}</option>
                        {LOCATIONS.map((l) => (
                          <option key={l} value={l}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <input
                        type="checkbox"
                        aria-label={`Active status for ${user.name}`}
                        checked={user.active}
                        disabled={isLastAdmin}
                        onChange={(e) => onUpdateUser(user.id, { active: e.target.checked })}
                        className="w-4 h-4 accent-blue-700 rounded cursor-pointer disabled:opacity-50"
                      />
                    </td>
                    <td className="py-3 px-6 whitespace-nowrap text-right">
                      {editingPwUserId === user.id ? (
                        <div className="inline-flex items-center gap-2">
                          <input
                            type="text"
                            value={newPwValue}
                            onChange={(e) => setNewPwValue(e.target.value)}
                            placeholder="New 8+ char pass (blank clears)"
                            className="w-44 px-2 py-1 text-xs rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
                          />
                          <button
                            type="button"
                            onClick={() => handleSavePw(user.id)}
                            className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPwUserId(null);
                              setNewPwValue('');
                              setPwMsg('');
                            }}
                            className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : confirmDeleteUserId === user.id ? (
                        <span className="inline-flex items-center gap-2 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              onDeleteUser(user.id);
                              setConfirmDeleteUserId(null);
                            }}
                            className="font-semibold text-red-700 dark:text-red-400 hover:underline"
                          >
                            Confirm delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteUserId(null)}
                            className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <div className="inline-flex items-center gap-3 text-xs">
                          {!isCurrent && user.active && (
                            <button
                              type="button"
                              onClick={() => onSwitchUser(user.id)}
                              className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline"
                            >
                              <ArrowRightLeft className="w-3.5 h-3.5" />
                              <span>Use account</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPwUserId(user.id);
                              setNewPwValue('');
                              setPwMsg('');
                            }}
                            className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Password</span>
                          </button>
                          {!isCurrent && !isLastAdmin && (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUserId(user.id)}
                              aria-label={`Remove ${user.name}`}
                              className="text-slate-400 hover:text-red-600 dark:hover:text-red-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {pwMsg && (
          <div className="px-6 py-2.5 text-xs text-red-700 dark:text-red-400 border-t border-slate-200 dark:border-slate-800">
            {pwMsg}
          </div>
        )}
      </section>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Unit catalog (Models, Colors, Types, Status)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Used as dropdown options on the Scanning tab. Add one entry or paste several separated by commas or new lines. Duplicates are ignored case-insensitively.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              const added = onImportCatalogFromData();
              const total = added.models + added.colors + added.types + added.statuses;
              setCatalogMsg(
                total === 0
                  ? 'No new models, colors, types, or status values found in existing records.'
                  : `Imported ${added.models} model(s), ${added.colors} color(s), ${added.types} type(s), and ${added.statuses} status value(s) from records.`,
              );
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Database className="w-3.5 h-3.5" />
            <span>Import from records</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2">
          {(
            [
              {
                kind: 'models' as CatalogKind,
                inputId: 'cat-model',
                title: 'Models',
                singular: 'model',
                plural: 'models',
                placeholder: 'e.g. Fortuner 2.8 LTD, Hilux Conquest',
                emptyText: 'No models added yet. Scanning allows free text until you add models here.',
                borderClass: 'border-b border-slate-200 dark:border-slate-800 md:border-r',
              },
              {
                kind: 'colors' as CatalogKind,
                inputId: 'cat-color',
                title: 'Colors',
                singular: 'color',
                plural: 'colors',
                placeholder: 'e.g. Pearl White, Attitude Black',
                emptyText: 'No colors added yet. Scanning allows free text until you add colors here.',
                borderClass: 'border-b border-slate-200 dark:border-slate-800',
              },
              {
                kind: 'types' as CatalogKind,
                inputId: 'cat-type',
                title: 'Types',
                singular: 'type',
                plural: 'types',
                placeholder: 'e.g. SUV, Pickup, MPV, Sedan',
                emptyText: 'No types added yet. Scanning allows free text until you add types here.',
                borderClass: 'border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800',
              },
              {
                kind: 'statuses' as CatalogKind,
                inputId: 'cat-status',
                title: 'Status',
                singular: 'status',
                plural: 'status values',
                placeholder: 'e.g. Good, For Inspection, Hold, Damaged',
                emptyText: 'No status values added yet. Scanning allows free text until you add status values here.',
                borderClass: '',
              },
            ]
          ).map((cfg) => {
            const items = catalog[cfg.kind] ?? [];
            const value = catalogInputs[cfg.kind];
            return (
              <div key={cfg.kind} className={`p-6 space-y-4 ${cfg.borderClass}`}>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const count = onAddCatalogItems(cfg.kind, value);
                    if (count > 0) {
                      setCatalogInputs((prev) => ({ ...prev, [cfg.kind]: '' }));
                      setCatalogMsg(`Added ${count} ${count === 1 ? cfg.singular : cfg.plural}.`);
                    } else if (value.trim()) {
                      setCatalogMsg(`No new ${cfg.plural} added (duplicates ignored).`);
                    }
                  }}
                  className="space-y-2"
                >
                  <label htmlFor={cfg.inputId} className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    {cfg.title} ({items.length})
                  </label>
                  <div className="flex items-start gap-2">
                    <textarea
                      id={cfg.inputId}
                      rows={2}
                      value={value}
                      onChange={(e) => setCatalogInputs((prev) => ({ ...prev, [cfg.kind]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                          e.preventDefault();
                          e.currentTarget.form?.requestSubmit();
                        }
                      }}
                      placeholder={cfg.placeholder}
                      className="flex-1 px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 resize-y min-h-[40px]"
                    />
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white whitespace-nowrap shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                  </div>
                </form>

                <div className="divide-y divide-slate-100 dark:divide-slate-800/70 max-h-56 overflow-y-auto">
                  {items.length === 0 ? (
                    <p className="py-4 text-xs text-slate-500 dark:text-slate-400">
                      {cfg.emptyText}
                    </p>
                  ) : (
                    items.map((item) => (
                      <div key={item} className="flex items-center justify-between py-2 text-sm">
                        <span className="text-slate-800 dark:text-slate-200 truncate">{item}</span>
                        <button
                          type="button"
                          onClick={() => onRemoveCatalogItem(cfg.kind, item)}
                          aria-label={`Remove ${cfg.singular} ${item}`}
                          className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {catalogMsg && (
          <div className="px-6 py-2.5 text-xs text-slate-600 dark:text-slate-300 border-t border-slate-200 dark:border-slate-800">
            {catalogMsg}
          </div>
        )}
      </section>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Supabase sync
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {supabaseStatus?.message ?? 'Check whether your server-side Supabase connection is ready.'}
            </p>
          </div>
          {supabaseStatus && (
            <span
              className={`text-xs font-semibold whitespace-nowrap ${
                supabaseStatus.connected && supabaseStatus.schemaReady
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : supabaseStatus.configured
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {supabaseStatus.connected && supabaseStatus.schemaReady
                ? 'Connected'
                : supabaseStatus.connected
                  ? 'Tables needed'
                  : supabaseStatus.configured
                    ? 'Attention needed'
                    : 'Local only'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={cloudBusy}
            onClick={async () => {
              setCloudMsg(null);
              const status = await onCheckSupabase();
              setCloudMsg({
                kind: status.connected && status.schemaReady ? 'ok' : 'bad',
                text: status.message,
              });
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${cloudBusy ? 'animate-spin' : ''}`} />
            <span>Check connection</span>
          </button>

          <button
            type="button"
            disabled={cloudBusy || !supabaseStatus?.schemaReady || !hasServerSession}
            onClick={async () => {
              setCloudMsg(null);
              const res = await onPullSupabase();
              setCloudMsg({ kind: res.ok ? 'ok' : 'bad', text: res.message });
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Pull from Supabase</span>
          </button>

          {confirmPush ? (
            <span className="inline-flex items-center gap-2 text-xs pl-1">
              <button
                type="button"
                disabled={cloudBusy}
                onClick={async () => {
                  setConfirmPush(false);
                  setCloudMsg(null);
                  const res = await onPushSupabase();
                  setCloudMsg({ kind: res.ok ? 'ok' : 'bad', text: res.message });
                }}
                className="font-semibold text-blue-700 dark:text-blue-400 hover:underline disabled:opacity-50"
              >
                Confirm overwrite
              </button>
              <button
                type="button"
                onClick={() => setConfirmPush(false)}
                className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                Cancel
              </button>
            </span>
          ) : (
            <button
              type="button"
              disabled={cloudBusy || !supabaseStatus?.schemaReady || !hasServerSession}
              onClick={() => setConfirmPush(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white whitespace-nowrap disabled:opacity-50"
            >
              <Cloud className="w-3.5 h-3.5" />
              <span>Push local data</span>
            </button>
          )}
        </div>

        {supabaseStatus?.schemaReady && !hasServerSession && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            Sign out and sign in with your Administrator password to verify your server session before using Pull or Push.
          </p>
        )}

        {cloudMsg && (
          <p
            role={cloudMsg.kind === 'bad' ? 'alert' : 'status'}
            className={`text-xs ${
              cloudMsg.kind === 'ok'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-amber-700 dark:text-amber-400'
            }`}
          >
            {cloudMsg.text}
          </p>
        )}
      </section>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Workspace backup & data
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Export or restore all scans, reference lists, logs, and local accounts as JSON.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onExportBackup}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export backup</span>
            </button>
            <button
              type="button"
              onClick={() => backupInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Restore backup</span>
            </button>
            <input
              ref={backupInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => handleBackupFile(e.target.files?.[0])}
            />
            <button
              type="button"
              onClick={onLoadSampleData}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Database className="w-3.5 h-3.5" />
              <span>Load sample data</span>
            </button>
            {confirmClearAll ? (
              <span className="inline-flex items-center gap-2 text-xs pl-1">
                <button
                  type="button"
                  onClick={() => {
                    onClearInventoryData();
                    setConfirmClearAll(false);
                  }}
                  className="font-semibold text-red-700 dark:text-red-400 hover:underline"
                >
                  Confirm clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(false)}
                  className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                >
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmClearAll(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear inventory</span>
              </button>
            )}
          </div>
          {backupMsg && (
            <p
              className={`text-xs ${
                backupMsg.kind === 'ok'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              }`}
            >
              {backupMsg.text}
            </p>
          )}
      </section>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Activity log
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              Showing {filteredLogs.length} of {logs.length} events
            </p>
          </div>
          <div className="relative sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={logQuery}
              onChange={(e) => setLogQuery(e.target.value)}
              placeholder="Filter activity…"
              className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-6 whitespace-nowrap">User</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Activity</th>
                <th className="py-2.5 px-4 whitespace-nowrap">VIN / Detail</th>
                <th className="py-2.5 px-4 whitespace-nowrap">When</th>
                <th className="py-2.5 px-6 whitespace-nowrap text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    No activity events recorded yet.
                  </td>
                </tr>
              ) : (
                filteredLogs.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                    <td className="py-2.5 px-6 text-slate-800 dark:text-slate-200 whitespace-nowrap">{l.user}</td>
                    <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">{l.act}</td>
                    <td className="py-2.5 px-4 font-mono text-xs text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {l.vin || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                      {formatDateTime(l.at)}
                    </td>
                    <td
                      className={`py-2.5 px-6 text-xs font-semibold whitespace-nowrap text-right ${
                        l.status === 'BLOCKED' || l.status === 'ERROR'
                          ? 'text-red-700 dark:text-red-400'
                          : l.status === 'WARN'
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-emerald-700 dark:text-emerald-400'
                      }`}
                    >
                      {l.status}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
