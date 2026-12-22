import { Fragment, useMemo, useState } from 'react';
import {
  Search,
  ArrowUpDown,
  Download,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Trash2,
  CheckCircle2,
  Clock,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import {
  canExport,
  canScan,
  formatChecklistValue,
  getChecklistForType,
  type LocationCode,
  type ScanRecord,
  type SyncStatus,
  type UserProfile,
} from '../types';
import { exportScansToCsv, exportScansToXlsx, formatDateTime } from '../utils/inventory';

interface RecordsViewProps {
  currentUser: UserProfile;
  scopedScans: ScanRecord[];
  effectiveLocationFilter: LocationCode | '';
  hasServerSession: boolean;
  syncingOutbox: boolean;
  onRetryScan: (vin: string) => void | Promise<void>;
  onRetryAllUnsynced: () => void | Promise<void>;
  onUpdateSync: (vin: string, sync: SyncStatus) => void;
  onMarkAllSynced: () => void;
  onDeleteScan: (vin: string) => void;
  onNavigateScan: () => void;
  onLogExport: (count: number) => void;
}

type SortKey = 'at' | 'model' | 'type' | 'status' | 'vin' | 'wh' | 'loc';

const PAGE_SIZE = 25;

export function RecordsView({
  currentUser,
  scopedScans,
  effectiveLocationFilter,
  hasServerSession,
  syncingOutbox,
  onRetryScan,
  onRetryAllUnsynced,
  onUpdateSync,
  onMarkAllSynced,
  onDeleteScan,
  onNavigateScan,
  onLogExport,
}: RecordsViewProps) {
  const [query, setQuery] = useState('');
  const [syncFilter, setSyncFilter] = useState<'all' | SyncStatus>('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [checklistFilter, setChecklistFilter] = useState<'all' | 'complete' | 'incomplete' | 'na'>('all');
  const [expandedVin, setExpandedVin] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('at');
  const [sortDir, setSortDir] = useState<1 | -1>(-1);
  const [page, setPage] = useState(0);
  const [confirmDeleteVin, setConfirmDeleteVin] = useState<string | null>(null);

  const isAdmin = currentUser.role === 'admin';
  const allowExport = canExport(currentUser.role);

  const getChecklistSummary = (row: ScanRecord) => {
    const items = getChecklistForType(row.type);
    if (items.length === 0) {
      return { items, ticked: 0, total: 0, state: 'na' as const };
    }
    const ticked = items.filter((item) => row.checks?.[item] === true).length;
    return {
      items,
      ticked,
      total: items.length,
      state: ticked === items.length ? ('complete' as const) : ('incomplete' as const),
    };
  };

  const typeOptions = useMemo(() => {
    const vals = new Set<string>();
    let hasBlank = false;
    for (const s of scopedScans) {
      const t = (s.type ?? '').trim();
      if (t) vals.add(t);
      else hasBlank = true;
    }
    return { values: Array.from(vals).sort((a, b) => a.localeCompare(b)), hasBlank };
  }, [scopedScans]);

  const statusOptions = useMemo(() => {
    const vals = new Set<string>();
    let hasBlank = false;
    for (const s of scopedScans) {
      const st = (s.status ?? '').trim();
      if (st) vals.add(st);
      else hasBlank = true;
    }
    return { values: Array.from(vals).sort((a, b) => a.localeCompare(b)), hasBlank };
  }, [scopedScans]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scopedScans
      .filter((row) => {
        if (syncFilter !== 'all' && row.sync !== syncFilter) return false;
        const rowType = (row.type ?? '').trim();
        const rowStatus = (row.status ?? '').trim();
        if (typeFilter === '__BLANK__' && rowType !== '') return false;
        if (typeFilter !== 'all' && typeFilter !== '__BLANK__' && rowType !== typeFilter) return false;
        if (statusFilter === '__BLANK__' && rowStatus !== '') return false;
        if (statusFilter !== 'all' && statusFilter !== '__BLANK__' && rowStatus !== statusFilter) return false;
        const summary = getChecklistSummary(row);
        if (checklistFilter !== 'all' && summary.state !== checklistFilter) return false;
        if (!q) return true;
        const checklistSearch = summary.items
          .map((item) => `${item}:${row.checks?.[item] === true ? 'yes' : 'no'}`)
          .join(' ');
        const stateToken = summary.state === 'complete' ? 'complete' : summary.state === 'incomplete' ? 'incomplete' : '';
        return [
          row.id,
          row.model,
          row.color,
          row.type,
          row.status,
          row.wh,
          row.lot,
          row.rem,
          row.by,
          row.loc,
          checklistSearch,
          stateToken,
        ]
          .join(' ')
          .toLowerCase()
          .includes(q);
      })
      .sort((a, b) => {
        const av = sortKey === 'vin' ? a.id : a[sortKey];
        const bv = sortKey === 'vin' ? b.id : b[sortKey];
        if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sortDir;
        return String(av ?? '').localeCompare(String(bv ?? '')) * sortDir;
      });
  }, [scopedScans, query, syncFilter, typeFilter, statusFilter, checklistFilter, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
  const pendingCount = scopedScans.filter((s) => s.sync !== 'synced').length;

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir((d) => (d === 1 ? -1 : 1));
    else {
      setSortKey(key);
      setSortDir(key === 'at' ? -1 : 1);
    }
    setPage(0);
  };

  const handleExport = () => {
    exportScansToXlsx(
      filtered,
      effectiveLocationFilter ? `cycle-count-${effectiveLocationFilter.toLowerCase()}` : 'cycle-count',
    );
    onLogExport(filtered.length);
  };

  const handleExportCsv = () => {
    exportScansToCsv(
      filtered,
      effectiveLocationFilter ? `cycle-count-${effectiveLocationFilter.toLowerCase()}` : 'cycle-count',
    );
    onLogExport(filtered.length);
  };

  const renderSyncCell = (row: ScanRecord) => {
    const isSynced = row.sync === 'synced';
    const isFailed = row.sync === 'failed';
    return (
      <div className="space-y-0.5 whitespace-nowrap">
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 text-xs font-medium ${
              isSynced
                ? 'text-emerald-700 dark:text-emerald-400'
                : isFailed
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-amber-700 dark:text-amber-400'
            }`}
          >
            {isSynced ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : isFailed ? (
              <AlertTriangle className="w-3.5 h-3.5" />
            ) : (
              <Clock className="w-3.5 h-3.5" />
            )}
            <span className="capitalize">{row.sync}</span>
          </span>
          {hasServerSession && !isSynced && canScan(currentUser.role) && (
            <button
              type="button"
              disabled={syncingOutbox}
              onClick={() => void onRetryScan(row.id)}
              className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap disabled:opacity-50"
            >
              Retry
            </button>
          )}
          {isAdmin && !isSynced && (
            <button
              type="button"
              onClick={() => onUpdateSync(row.id, 'synced')}
              className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:underline whitespace-nowrap"
            >
              Mark synced
            </button>
          )}
        </div>
        {isFailed && row.syncError && (
          <div className="text-[11px] text-red-600 dark:text-red-400 max-w-[220px] truncate" title={row.syncError}>
            {row.syncError}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
              placeholder="Search VIN, model, color, type, status, warehouse, lot, or operator…"
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-slate-100 dark:bg-[#0D1117] border border-slate-200 dark:border-slate-800">
              {(['all', 'synced', 'pending', 'failed'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => {
                    setSyncFilter(status);
                    setPage(0);
                  }}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                    syncFilter === status
                      ? 'bg-white dark:bg-[#161B22] text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {status}
                </button>
              ))}
            </div>

            <select
              aria-label="Filter by type"
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(0);
              }}
              className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-800 dark:text-slate-200"
            >
              <option value="all">All types</option>
              {typeOptions.values.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
              {typeOptions.hasBlank && <option value="__BLANK__">(blank)</option>}
            </select>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(0);
              }}
              className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-800 dark:text-slate-200"
            >
              <option value="all">All status</option>
              {statusOptions.values.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
              {statusOptions.hasBlank && <option value="__BLANK__">(blank)</option>}
            </select>

            <select
              aria-label="Filter by checklist"
              value={checklistFilter}
              onChange={(e) => {
                setChecklistFilter(e.target.value as 'all' | 'complete' | 'incomplete' | 'na');
                setPage(0);
              }}
              className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-800 dark:text-slate-200"
            >
              <option value="all">All checklists</option>
              <option value="complete">Checklist: Complete</option>
              <option value="incomplete">Checklist: Incomplete</option>
              <option value="na">Checklist: N/A</option>
            </select>

            <div className="flex items-center gap-1">
              <select
                aria-label="Sort records by"
                value={sortKey}
                onChange={(e) => {
                  setSortKey(e.target.value as SortKey);
                  setPage(0);
                }}
                className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-800 dark:text-slate-200"
              >
                <option value="at">Sort: Date</option>
                <option value="model">Sort: Model</option>
                <option value="type">Sort: Type</option>
                <option value="status">Sort: Status</option>
                <option value="vin">Sort: VIN</option>
                <option value="wh">Sort: Warehouse</option>
                <option value="loc">Sort: Location</option>
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 1 ? -1 : 1))}
                aria-label="Toggle sort direction"
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
                <span>{sortDir === -1 ? 'Desc' : 'Asc'}</span>
              </button>
            </div>

            {hasServerSession && pendingCount > 0 && canScan(currentUser.role) && (
              <button
                type="button"
                disabled={syncingOutbox}
                onClick={() => void onRetryAllUnsynced()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/50 whitespace-nowrap disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingOutbox ? 'animate-spin' : ''}`} />
                <span>{syncingOutbox ? 'Retrying…' : 'Retry all'}</span>
              </button>
            )}

            {isAdmin && pendingCount > 0 && (
              <button
                type="button"
                onClick={onMarkAllSynced}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Mark all synced</span>
              </button>
            )}

            {allowExport && (
              <>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={filtered.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={handleExport}
                  disabled={filtered.length === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export Excel</span>
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <span>
            <strong className="text-slate-900 dark:text-slate-100 font-semibold">{scopedScans.length}</strong> VINs recorded
            {' · '}
            {filtered.length} shown
            {effectiveLocationFilter ? ` · ${effectiveLocationFilter}` : ' · All locations'}
          </span>
          {pendingCount > 0 && (
            <span className="text-amber-700 dark:text-amber-400 font-medium">{pendingCount} unsynced</span>
          )}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
              <th className="py-2.5 px-6 whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('vin')} className="hover:text-slate-900 dark:hover:text-slate-200">
                  VIN
                </button>
              </th>
              <th className="py-2.5 px-3 whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('model')} className="hover:text-slate-900 dark:hover:text-slate-200">
                  Model
                </button>
              </th>
              <th className="py-2.5 px-3 whitespace-nowrap">Color</th>
              <th className="py-2.5 px-3 whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('type')} className="hover:text-slate-900 dark:hover:text-slate-200">
                  Type
                </button>
              </th>
              <th className="py-2.5 px-3 whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('status')} className="hover:text-slate-900 dark:hover:text-slate-200">
                  Status
                </button>
              </th>
              <th className="py-2.5 px-3 whitespace-nowrap">Checklist</th>
              <th className="py-2.5 px-3 whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('wh')} className="hover:text-slate-900 dark:hover:text-slate-200">
                  Warehouse
                </button>
              </th>
              <th className="py-2.5 px-3 whitespace-nowrap">Lot</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Remarks</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Scanned by</th>
              <th className="py-2.5 px-3 whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('at')} className="hover:text-slate-900 dark:hover:text-slate-200">
                  Date scanned
                </button>
              </th>
              <th className="py-2.5 px-3 whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('loc')} className="hover:text-slate-900 dark:hover:text-slate-200">
                  Location
                </button>
              </th>
              <th className="py-2.5 px-3 whitespace-nowrap">Sync status</th>
              {isAdmin && <th className="py-2.5 px-6 whitespace-nowrap text-right">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
            {pageRows.length === 0 ? (
              <tr>
                <td colSpan={isAdmin ? 14 : 13} className="py-12 px-6 text-center">
                  <p className="text-sm text-slate-600 dark:text-slate-400">
                    {scopedScans.length === 0
                      ? 'No VIN scans have been recorded yet.'
                      : 'No records match your current search or filter.'}
                  </p>
                  {scopedScans.length === 0 && canScan(currentUser.role) && (
                    <button
                      type="button"
                      onClick={onNavigateScan}
                      className="mt-3 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white transition-colors"
                    >
                      Go to Scanning
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              pageRows.map((row) => {
                const summary = getChecklistSummary(row);
                const isExpanded = expandedVin === row.id;
                return (
                  <Fragment key={row.id}>
                    <tr className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30 transition-colors">
                      <td className="py-2.5 px-6 font-mono text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.id}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {row.model || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {row.color || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {row.type || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {row.status || '—'}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {summary.total === 0 ? (
                          <span className="text-slate-400 dark:text-slate-500">-</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setExpandedVin(isExpanded ? null : row.id)}
                            aria-expanded={isExpanded}
                            className={`inline-flex items-center gap-1 text-xs font-semibold tabular-nums hover:underline ${
                              summary.state === 'complete'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            <span>
                              {summary.ticked}/{summary.total}
                            </span>
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {row.wh || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {row.lot || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400 max-w-[180px] truncate" title={row.rem}>
                        {row.rem || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {row.by}
                      </td>
                      <td className="py-2.5 px-3 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap tabular-nums">
                        {formatDateTime(row.at)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {row.loc}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">{renderSyncCell(row)}</td>
                      {isAdmin && (
                        <td className="py-2.5 px-6 text-right whitespace-nowrap">
                          {confirmDeleteVin === row.id ? (
                            <span className="inline-flex items-center gap-2 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  onDeleteScan(row.id);
                                  setConfirmDeleteVin(null);
                                }}
                                className="font-semibold text-red-700 dark:text-red-400 hover:underline"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteVin(null)}
                                className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteVin(row.id)}
                              aria-label={`Delete scan ${row.id}`}
                              className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                    {isExpanded && summary.total > 0 && (
                      <tr className="bg-slate-50/70 dark:bg-[#0D1117]/70">
                        <td colSpan={isAdmin ? 14 : 13} className="px-6 py-3">
                          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                            <span className="font-semibold text-slate-700 dark:text-slate-300">
                              {row.type.trim().toUpperCase()} checklist:
                            </span>
                            {summary.items.map((item) => {
                              const val = formatChecklistValue(row.type, row.checks, item);
                              return (
                                <span
                                  key={item}
                                  className={`inline-flex items-center gap-1 ${
                                    val === 'Yes'
                                      ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                      : 'text-slate-500 dark:text-slate-400'
                                  }`}
                                >
                                  <span className="text-slate-700 dark:text-slate-300">{item}:</span>
                                  <span>{val}</span>
                                </span>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
        <span>
          Page <strong className="text-slate-900 dark:text-slate-100">{safePage + 1}</strong> of {totalPages}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={safePage === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages - 1}
            onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
