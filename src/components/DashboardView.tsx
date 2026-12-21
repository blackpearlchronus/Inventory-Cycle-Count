import { useMemo } from 'react';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Legend,
} from 'recharts';
import { Database, ScanLine } from 'lucide-react';
import type {
  DuplicateAttempt,
  LocationCode,
  RefRecord,
  ScanRecord,
  UserProfile,
} from '../types';
import { canScan, LOCATIONS } from '../types';
import {
  computeMatchStats,
  formatDateTime,
  groupCount,
  groupDailyCountsByLocation,
} from '../utils/inventory';

interface DashboardViewProps {
  currentUser: UserProfile;
  scopedScans: ScanRecord[];
  scopedRefs: RefRecord[];
  scopedDups: DuplicateAttempt[];
  effectiveLocationFilter: LocationCode | '';
  theme: 'light' | 'dark';
  hasAnyWorkspaceData: boolean;
  onLocationChange: (loc: LocationCode | '') => void;
  onNavigateScan: () => void;
  onLoadSampleData: () => void;
}

function HorizontalBarList({ items }: { items: Array<{ name: string; count: number }> }) {
  if (items.length === 0) {
    return <p className="text-xs text-slate-500 dark:text-slate-400 py-4">No scan data yet.</p>;
  }
  const max = Math.max(1, ...items.map((x) => x.count));
  return (
    <div className="space-y-2.5">
      {items.slice(0, 10).map((item) => (
        <div key={item.name} className="grid grid-cols-[minmax(90px,130px)_1fr_36px] gap-3 items-center text-xs">
          <span className="truncate text-slate-700 dark:text-slate-300" title={item.name}>
            {item.name}
          </span>
          <div className="h-2.5 rounded bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded bg-blue-700 dark:bg-blue-500 transition-all duration-300"
              style={{ width: `${(item.count / max) * 100}%` }}
            />
          </div>
          <span className="text-right font-mono text-slate-600 dark:text-slate-400 tabular-nums">
            {item.count}
          </span>
        </div>
      ))}
    </div>
  );
}

export function DashboardView({
  currentUser,
  scopedScans,
  scopedRefs,
  scopedDups,
  effectiveLocationFilter,
  theme,
  hasAnyWorkspaceData,
  onLocationChange,
  onNavigateScan,
  onLoadSampleData,
}: DashboardViewProps) {
  const isAdmin = currentUser.role === 'admin';
  const stats = useMemo(
    () => computeMatchStats(scopedScans, scopedRefs),
    [scopedScans, scopedRefs],
  );

  const byModel = useMemo(() => groupCount(scopedScans, (s) => s.model), [scopedScans]);
  const byType = useMemo(() => groupCount(scopedScans, (s) => s.type), [scopedScans]);
  const byStatus = useMemo(() => groupCount(scopedScans, (s) => s.status), [scopedScans]);
  const byLocation = useMemo(() => groupCount(scopedScans, (s) => s.loc), [scopedScans]);
  const byWarehouse = useMemo(() => groupCount(scopedScans, (s) => s.wh), [scopedScans]);
  const dailyData = useMemo(() => groupDailyCountsByLocation(scopedScans), [scopedScans]);
  const recent = useMemo(() => [...scopedScans].sort((a, b) => b.at - a.at).slice(0, 10), [scopedScans]);

  const totalScans = scopedScans.length;
  const pct = stats.pct;
  const pieData = [
    { name: 'Matched', value: stats.matched.length },
    { name: 'Unmatched', value: stats.unmatchedScanned.length },
  ];

  const isDark = theme === 'dark';
  const okColor = isDark ? '#34D399' : '#059669';
  const badColor = isDark ? '#F87171' : '#DC2626';
  const locColors: Record<LocationCode, string> = isDark
    ? {
        ALABANG: '#60A5FA',
        CDO: '#34D399',
        DAVAO: '#FBBF24',
        CEBU: '#A78BFA',
        PAGADIAN: '#FB7185',
      }
    : {
        ALABANG: '#1D4ED8',
        CDO: '#059669',
        DAVAO: '#D97706',
        CEBU: '#7C3AED',
        PAGADIAN: '#E11D48',
      };
  const activeChartLocs: LocationCode[] = effectiveLocationFilter ? [effectiveLocationFilter] : [...LOCATIONS];
  const axisColor = isDark ? '#94A3B8' : '#64748B';
  const gridColor = isDark ? '#1E293B' : '#E2E8F0';
  const tooltipStyle = {
    backgroundColor: isDark ? '#161B22' : '#FFFFFF',
    borderColor: isDark ? '#30363D' : '#E2E8F0',
    borderRadius: '8px',
    fontSize: '12px',
    color: isDark ? '#F1F5F9' : '#0F172A',
  };

  const kpis = [
    { label: 'Total reference VINs', value: stats.refSet.size },
    { label: 'Total scanned VINs', value: totalScans },
    { label: 'Matched VINs', value: stats.matched.length },
    { label: 'Unmatched scanned', value: stats.unmatchedScanned.length },
    { label: 'Unscanned reference', value: stats.unscannedRef.length },
    { label: 'Duplicate attempts blocked', value: scopedDups.length },
  ];

  const isEmpty = scopedScans.length === 0 && scopedRefs.length === 0;

  return (
    <div className="space-y-6">
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {effectiveLocationFilter ? `${effectiveLocationFilter} report` : 'All locations report'}
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            {scopedScans.length} scanned · {scopedRefs.length} reference · {scopedDups.length} blocked duplicates
          </p>
        </div>

        {isAdmin ? (
          <div
            role="group"
            aria-label="Filter dashboard report by location"
            className="inline-flex items-center gap-0.5 p-1 rounded-lg bg-slate-100 dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full"
          >
            <button
              type="button"
              onClick={() => onLocationChange('')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                effectiveLocationFilter === ''
                  ? 'bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              All
            </button>
            {LOCATIONS.map((loc) => (
              <button
                key={loc}
                type="button"
                onClick={() => onLocationChange(loc)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  effectiveLocationFilter === loc
                    ? 'bg-white dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {loc}
              </button>
            ))}
          </div>
        ) : (
          <span className="text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap">
            Assigned location: {effectiveLocationFilter || 'None'}
          </span>
        )}
      </section>
      {isEmpty && (
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {hasAnyWorkspaceData && effectiveLocationFilter
                ? `No records yet for ${effectiveLocationFilter}`
                : 'Start your first cycle count'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {hasAnyWorkspaceData && effectiveLocationFilter
                ? 'Scan a VIN for this location or upload its Excel reference manifest in VIN Matching.'
                : 'Scan VINs directly, upload an Excel reference file in VIN Matching, or load a sample dataset to preview reports and matching.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {canScan(currentUser.role) && (
              <button
                type="button"
                onClick={onNavigateScan}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white whitespace-nowrap"
              >
                <ScanLine className="w-3.5 h-3.5" />
                <span>Start scanning</span>
              </button>
            )}
            {!hasAnyWorkspaceData && (
              <button
                type="button"
                onClick={onLoadSampleData}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Database className="w-3.5 h-3.5" />
                <span>Load sample data</span>
              </button>
            )}
          </div>
        </section>
      )}

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-5"
          >
            <div className="text-2xl font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
              {kpi.value}
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-snug">
              {kpi.label}
            </div>
          </div>
        ))}
      </div>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Cycle count completion
          </h2>
          <span className="font-mono text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
            {pct === null ? 'N/A' : `${pct.toFixed(1)}%`}
          </span>
        </div>
        <div className="h-3 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
          <div
            className="h-full rounded-full bg-emerald-600 dark:bg-emerald-500 transition-all duration-300"
            style={{ width: `${Math.min(100, pct ?? 0)}%` }}
          />
        </div>
        <p className="mt-2.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          Scope: {effectiveLocationFilter || 'All locations'}
          {' · '}
          Remaining to scan: {stats.unscannedRef.length}
          {' · '}
          Matched: {stats.matched.length}
          {' · '}
          Unmatched: {stats.unmatchedScanned.length}
          {pct === null ? ' · Upload a reference file to calculate completion.' : ''}
        </p>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
            Matched vs unmatched scanned
          </h2>
          {totalScans === 0 ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
              No scanned VINs yet.
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row items-center gap-6">
              <div className="w-48 h-48 shrink-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={pieData}
                      dataKey="value"
                      nameKey="name"
                      innerRadius={52}
                      outerRadius={78}
                      paddingAngle={2}
                      stroke="none"
                    >
                      <Cell fill={okColor} />
                      <Cell fill={badColor} />
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="space-y-3 text-sm tabular-nums">
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: okColor }} />
                  <span className="text-slate-600 dark:text-slate-400">Matched:</span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {stats.matched.length} ({totalScans > 0 ? ((stats.matched.length / totalScans) * 100).toFixed(1) : '0.0'}%)
                  </span>
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: badColor }} />
                  <span className="text-slate-600 dark:text-slate-400">Unmatched:</span>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {stats.unmatchedScanned.length} ({totalScans > 0 ? ((stats.unmatchedScanned.length / totalScans) * 100).toFixed(1) : '0.0'}%)
                  </span>
                </div>
              </div>
            </div>
          )}
        </section>

        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Daily scanned qty per location
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              {effectiveLocationFilter || 'Stacked by branch'}
            </span>
          </div>
          {dailyData.length === 0 ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
              No daily activity recorded yet.
            </div>
          ) : (
            <div className="h-60">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={dailyData} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: axisColor }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: axisColor }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={tooltipStyle} />
                  {activeChartLocs.length > 1 && (
                    <Legend wrapperStyle={{ fontSize: '11px', paddingTop: '8px' }} iconType="square" iconSize={8} />
                  )}
                  {activeChartLocs.map((loc, idx) => (
                    <Bar
                      key={loc}
                      dataKey={loc}
                      name={loc}
                      stackId="daily"
                      fill={locColors[loc]}
                      radius={idx === activeChartLocs.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]}
                      maxBarSize={42}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>

      {dailyData.length > 0 && (
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Daily scanned qty breakdown
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-6 whitespace-nowrap">Date</th>
                  {activeChartLocs.map((loc) => (
                    <th key={loc} className="py-2.5 px-4 whitespace-nowrap text-right">
                      {loc}
                    </th>
                  ))}
                  {activeChartLocs.length > 1 && (
                    <th className="py-2.5 px-6 whitespace-nowrap text-right text-slate-700 dark:text-slate-200">
                      Total
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 tabular-nums font-mono text-xs">
                {[...dailyData].reverse().map((row) => (
                  <tr key={row.sortKey} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                    <td className="py-2.5 px-6 font-sans text-sm text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {row.date}
                    </td>
                    {activeChartLocs.map((loc) => (
                      <td
                        key={loc}
                        className={`py-2.5 px-4 text-right whitespace-nowrap ${
                          row[loc] > 0
                            ? 'text-slate-900 dark:text-slate-100 font-medium'
                            : 'text-slate-300 dark:text-slate-600'
                        }`}
                      >
                        {row[loc]}
                      </td>
                    ))}
                    {activeChartLocs.length > 1 && (
                      <td className="py-2.5 px-6 text-right font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {row.total}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
            Scanned by model
          </h2>
          <HorizontalBarList items={byModel} />
        </section>
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
            By location
          </h2>
          <HorizontalBarList items={byLocation} />
        </section>
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
            By warehouse
          </h2>
          <HorizontalBarList items={byWarehouse} />
        </section>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
            By type
          </h2>
          <HorizontalBarList items={byType} />
        </section>
        <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
            By status
          </h2>
          <HorizontalBarList items={byStatus} />
        </section>
      </div>

      <section className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Recent transactions
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-6 whitespace-nowrap">VIN</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Model</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Location</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Scanned by</th>
                <th className="py-2.5 px-6 whitespace-nowrap text-right">Date scanned</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {recent.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 px-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    No transactions recorded yet.
                  </td>
                </tr>
              ) : (
                recent.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                    <td className="py-2.5 px-6 font-mono text-xs font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {row.id}
                    </td>
                    <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {row.model || '—'}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.loc}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {row.by}
                    </td>
                    <td className="py-2.5 px-6 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap text-right tabular-nums">
                      {formatDateTime(row.at)}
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
