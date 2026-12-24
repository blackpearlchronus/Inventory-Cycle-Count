import { useEffect, useState, type ComponentType } from 'react';
import {
  ScanLine,
  Table2,
  GitCompareArrows,
  BarChart3,
  Users,
  Sun,
  Moon,
  LogOut,
  Menu,
  X,
  Download,
  Wifi,
  WifiOff,
  Loader2,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { useInventoryStore } from './hooks/useInventoryStore';
import {
  canExport,
  canScan,
  LOCATIONS,
  ROLE_LABELS,
  ROLE_TABS,
  TAB_LABELS,
  type LocationCode,
  type TabId,
} from './types';
import { exportScansToXlsx } from './utils/inventory';
import { LoginView } from './components/LoginView';
import { ScanView } from './components/ScanView';
import { RecordsView } from './components/RecordsView';
import { MatchView } from './components/MatchView';
import { DashboardView } from './components/DashboardView';
import { UsersView } from './components/UsersView';
import { PWAInstallButton } from './components/PWAInstallButton';

const TAB_ICONS: Record<TabId, ComponentType<{ className?: string }>> = {
  scan: ScanLine,
  rec: Table2,
  match: GitCompareArrows,
  dash: BarChart3,
  users: Users,
};

export default function App() {
  const store = useInventoryStore();
  const [activeTab, setActiveTab] = useState<TabId>('scan');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);

  const currentUser = store.currentUser;
  const allowedTabs = currentUser ? ROLE_TABS[currentUser.role] : [];

  useEffect(() => {
    if (currentUser && !allowedTabs.includes(activeTab)) {
      setActiveTab(allowedTabs[0] ?? 'dash');
    }
  }, [currentUser, allowedTabs, activeTab]);

  if (!currentUser) {
    return (
      <LoginView
        users={store.state.users}
        supabaseStatus={store.supabaseStatus}
        connectionState={store.connectionState}
        unsyncedCount={store.unsyncedCount}
        sessionNotice={store.sessionNotice}
        onSignIn={store.signInWithEmail}
        onBootstrapAdmin={store.bootstrapFirstAdmin}
        onQuickSwitch={store.switchUser}
      />
    );
  }

  if (!currentUser.active) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#0D1117]">
        <div className="max-w-md w-full bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 text-center space-y-4">
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Account deactivated
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Your operator profile is currently inactive. Sign out to switch to an active account.
          </p>
          <button
            type="button"
            onClick={store.signOut}
            className="px-4 py-2 text-sm font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
          >
            Sign out
          </button>
        </div>
      </div>
    );
  }

  const isAdmin = currentUser.role === 'admin';
  const safeTab: TabId = allowedTabs.includes(activeTab) ? activeTab : allowedTabs[0];

  const handleSelectTab = (tab: TabId) => {
    setActiveTab(tab);
    setDrawerOpen(false);
  };

  const handleSignOutRequest = () => {
    if (store.unsyncedCount > 0) {
      setDrawerOpen(false);
      setConfirmSignOutOpen(true);
    } else {
      store.signOut();
    }
  };

  const handleHeaderExport = () => {
    exportScansToXlsx(
      store.scopedScans,
      store.effectiveLocationFilter
        ? `cycle-count-${store.effectiveLocationFilter.toLowerCase()}`
        : 'cycle-count',
    );
    store.recordLog('Excel export', `${store.scopedScans.length} VINs`);
  };

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full bg-white dark:bg-[#161B22] border-r border-slate-200 dark:border-slate-800">
      <div className="h-14 flex items-center justify-between gap-2 px-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex items-center gap-2 min-w-0 whitespace-nowrap">
          <img
            src="/assets/aistudio/Trimotors_Logo_Official_2d9294bc.png"
            alt="TriMotors Technology Corporation"
            className="h-[22px] w-auto object-contain shrink-0 dark:bg-white dark:rounded dark:px-1 dark:py-0.5"
          />
          <span
            aria-hidden="true"
            className="h-5 w-px bg-slate-200 dark:bg-slate-700 shrink-0"
          />
          <span className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            VIN Cycle Count
          </span>
        </div>
        <button
          type="button"
          onClick={() => setDrawerOpen(false)}
          aria-label="Close navigation menu"
          className="lg:hidden p-1 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
        {allowedTabs.map((tab) => {
          const Icon = TAB_ICONS[tab];
          const isActive = safeTab === tab;
          return (
            <button
              key={tab}
              type="button"
              onClick={() => handleSelectTab(tab)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-blue-700 text-white dark:bg-blue-600'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{TAB_LABELS[tab]}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3 shrink-0">
        <div className="min-w-0">
          <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
            {currentUser.name}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {ROLE_LABELS[currentUser.role]}
            {' · '}
            {isAdmin ? (currentUser.loc ? `All locations · ${currentUser.loc}` : 'All locations') : (currentUser.loc || 'No location')}
          </div>
        </div>

        <PWAInstallButton />

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={store.toggleTheme}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            {store.theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{store.theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>

          <button
            type="button"
            onClick={handleSignOutRequest}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-[272px] shrink-0 sticky top-0 h-screen">
        {renderSidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setDrawerOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-[300px] max-w-[88vw] h-full">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 sm:gap-8 bg-white dark:bg-[#161B22] border-b border-slate-200 dark:border-slate-800">
          {/* Zone 1: Breadcrumb */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 -ml-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-slate-500 dark:text-slate-400 truncate whitespace-nowrap">
              <span className="hidden sm:inline">Inventory Count</span>
              <span className="hidden sm:inline mx-2 text-slate-300 dark:text-slate-600">/</span>
              <span className="text-slate-900 dark:text-slate-100 font-semibold">
                {TAB_LABELS[safeTab]}
              </span>
            </div>
          </div>

          {/* Zone 2: Connection status, unsynced count, and location scope */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => handleSelectTab('rec')}
              title={
                store.unsyncedCount > 0
                  ? `${store.unsyncedCount} unsynced scan(s) — click to review or retry`
                  : `Connection status: ${store.connectionState}`
              }
              className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap transition-opacity hover:opacity-80 ${
                store.connectionState === 'online'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : store.connectionState === 'reconnecting'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-red-700 dark:text-red-400'
              }`}
            >
              {store.connectionState === 'online' ? (
                <Wifi className="w-3.5 h-3.5 shrink-0" />
              ) : store.connectionState === 'reconnecting' ? (
                <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
              ) : (
                <WifiOff className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="hidden sm:inline capitalize">{store.connectionState}</span>
              {store.unsyncedCount > 0 && (
                <span className="tabular-nums text-amber-700 dark:text-amber-400 font-semibold">
                  · {store.unsyncedCount} unsynced
                </span>
              )}
            </button>

            {store.unsyncedCount > 0 && store.hasServerSession && (
              <button
                type="button"
                disabled={store.syncingOutbox}
                onClick={() => void store.retryAllUnsynced()}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors whitespace-nowrap disabled:opacity-60"
              >
                <RefreshCw className={`w-3 h-3 shrink-0 ${store.syncingOutbox ? 'animate-spin' : ''}`} />
                <span>Retry all</span>
              </button>
            )}

            {isAdmin ? (
              <select
                aria-label="Filter workspace by location"
                value={store.locationFilter}
                onChange={(e) => {
                  const next = e.target.value as LocationCode | '';
                  store.setLocationFilter(next);
                  if (next) store.setStickyFields({ loc: next });
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              >
                <option value="">All locations</option>
                {LOCATIONS.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            ) : (
              <span className="hidden sm:inline text-xs font-medium text-slate-600 dark:text-slate-400 whitespace-nowrap">
                {currentUser.loc || 'No location'}
              </span>
            )}
          </div>

          {/* Zone 3: Single primary contextual action */}
          <div className="flex items-center shrink-0">
            {(safeTab === 'dash' || safeTab === 'rec') && canExport(currentUser.role) ? (
              <button
                type="button"
                onClick={handleHeaderExport}
                disabled={store.scopedScans.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Export Excel</span>
              </button>
            ) : canScan(currentUser.role) && safeTab !== 'scan' ? (
              <button
                type="button"
                onClick={() => handleSelectTab('scan')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors whitespace-nowrap"
              >
                <ScanLine className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Scan VIN</span>
              </button>
            ) : (
              <div className="w-4" aria-hidden="true" />
            )}
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {store.migrationProgress && (
            <div
              role="status"
              aria-live="polite"
              className="mb-6 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 rounded-xl px-4 py-3 space-y-2"
            >
              <div className="flex items-center justify-between gap-3 text-sm">
                <div className="flex items-center gap-2 font-medium text-blue-900 dark:text-blue-200">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span className="tabular-nums">
                    Uploading {store.migrationProgress.total} saved{' '}
                    {store.migrationProgress.total === 1 ? 'record' : 'records'}
                  </span>
                </div>
                <span className="text-xs font-semibold tabular-nums text-blue-700 dark:text-blue-300">
                  {store.migrationProgress.done} / {store.migrationProgress.total}
                </span>
              </div>
              <progress
                max={Math.max(1, store.migrationProgress.total)}
                value={store.migrationProgress.done}
                aria-label="Migration upload progress"
                className="w-full h-1.5 rounded-full overflow-hidden accent-blue-600 dark:accent-blue-500 [&::-webkit-progress-bar]:bg-blue-100 dark:[&::-webkit-progress-bar]:bg-blue-900/50 [&::-webkit-progress-value]:bg-blue-600 dark:[&::-webkit-progress-value]:bg-blue-500 [&::-moz-progress-bar]:bg-blue-600 dark:[&::-moz-progress-bar]:bg-blue-500"
              />
            </div>
          )}

          {safeTab === 'scan' && (
            <ScanView
              currentUser={currentUser}
              scopedScans={store.scopedScans}
              refs={store.state.refs}
              effectiveLocationFilter={store.effectiveLocationFilter}
              stickyFields={store.stickyFields}
              catalog={store.state.settings.catalog}
              onStickyChange={store.setStickyFields}
              onAddScan={store.addScan}
              onOpenCatalog={isAdmin ? () => handleSelectTab('users') : undefined}
            />
          )}

          {safeTab === 'rec' && (
            <RecordsView
              currentUser={currentUser}
              scopedScans={store.scopedScans}
              effectiveLocationFilter={store.effectiveLocationFilter}
              hasServerSession={store.hasServerSession}
              syncingOutbox={store.syncingOutbox}
              onRetryScan={store.retryScan}
              onRetryAllUnsynced={store.retryAllUnsynced}
              onUpdateSync={store.updateScanSync}
              onMarkAllSynced={store.markAllPendingSynced}
              onDeleteScan={store.deleteScan}
              onNavigateScan={() => handleSelectTab('scan')}
              onLogExport={(count) => store.recordLog('Excel export', `${count} VINs`)}
            />
          )}

          {safeTab === 'match' && (
            <MatchView
              currentUser={currentUser}
              scopedScans={store.scopedScans}
              scopedRefs={store.scopedRefs}
              effectiveLocationFilter={store.effectiveLocationFilter}
              refMetaByLoc={store.state.settings.refs}
              onLocationChange={(loc) => {
                store.setLocationFilter(loc);
                if (loc) store.setStickyFields({ loc });
              }}
              onReplaceRefs={store.replaceRefsForLocation}
              onClearRefs={store.clearRefsForLocation}
              onLogExport={(detail) => store.recordLog('Match export', detail)}
            />
          )}

          {safeTab === 'dash' && (
            <DashboardView
              currentUser={currentUser}
              scopedScans={store.scopedScans}
              scopedRefs={store.scopedRefs}
              scopedDups={store.scopedDups}
              effectiveLocationFilter={store.effectiveLocationFilter}
              theme={store.theme}
              hasAnyWorkspaceData={store.state.scans.length > 0 || store.state.refs.length > 0}
              onLocationChange={(loc) => {
                store.setLocationFilter(loc);
                if (loc) store.setStickyFields({ loc });
              }}
              onNavigateScan={() => handleSelectTab('scan')}
              onLoadSampleData={store.loadSampleData}
            />
          )}

          {safeTab === 'users' && isAdmin && (
            <UsersView
              currentUser={currentUser}
              users={store.state.users}
              logs={store.state.logs}
              catalog={store.state.settings.catalog}
              onCreateUser={store.createUser}
              onUpdateUser={store.updateUser}
              onDeleteUser={store.deleteUser}
              onSwitchUser={store.switchUser}
              onAddCatalogItems={store.addCatalogItems}
              onRemoveCatalogItem={store.removeCatalogItem}
              onImportCatalogFromData={store.importCatalogFromData}
              onExportBackup={store.exportBackupJson}
              onImportBackup={store.importBackupJson}
              onLoadSampleData={store.loadSampleData}
              onClearInventoryData={store.clearInventoryData}
              requirePassword={Boolean(store.supabaseStatus?.configured)}
            />
          )}
        </main>
      </div>

      {/* Sign-out warning modal when unsynced scans exist */}
      {confirmSignOutOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60"
          role="dialog"
          aria-modal="true"
          aria-labelledby="signout-warning-title"
        >
          <div className="w-full max-w-md bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 shadow-xl">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h2 id="signout-warning-title" className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Unsynced scans waiting
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-400 tabular-nums">
                  {store.unsyncedCount} {store.unsyncedCount === 1 ? 'scan has' : 'scans have'} not synced to Supabase yet. Your scans will <strong>not</strong> be deleted if you sign out — sign back in later to finish syncing.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmSignOutOpen(false)}
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0D1117] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                Keep signed in
              </button>
              {store.hasServerSession && (
                <button
                  type="button"
                  onClick={() => {
                    void store.retryAllUnsynced();
                    setConfirmSignOutOpen(false);
                  }}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white whitespace-nowrap"
                >
                  Retry sync now
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setConfirmSignOutOpen(false);
                  store.signOut();
                }}
                className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white whitespace-nowrap"
              >
                Sign out anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
