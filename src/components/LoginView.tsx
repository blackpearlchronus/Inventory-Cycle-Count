import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, ArrowRight, AlertCircle, ShieldCheck } from 'lucide-react';
import type { SupabaseStatus, UserProfile } from '../types';
import { ROLE_LABELS } from '../types';

interface LoginViewProps {
  users: UserProfile[];
  supabaseStatus: SupabaseStatus | null;
  onSignIn: (
    email: string,
    password: string,
  ) =>
    | { ok: true; user: UserProfile }
    | { ok: false; message: string }
    | Promise<{ ok: true; user: UserProfile } | { ok: false; message: string }>;
  onBootstrapAdmin: (
    name: string,
    email: string,
    password: string,
  ) => Promise<{ ok: true; user: UserProfile } | { ok: false; message: string }>;
  onQuickSwitch: (userId: string) => void;
}

export function LoginView({
  users,
  supabaseStatus,
  onSignIn,
  onBootstrapAdmin,
  onQuickSwitch,
}: LoginViewProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState(users[0]?.email ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const isBootstrap = Boolean(supabaseStatus?.schemaReady && supabaseStatus?.needsBootstrap);
  const activeUsers = users.filter((u) => u.active);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const result = isBootstrap
        ? await onBootstrapAdmin(name, email, password)
        : await onSignIn(email, password);
      if (!result.ok) {
        setError(result.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50 dark:bg-[#0D1117]">
      <div className="w-full max-w-md">
        <div className="flex items-center gap-3 mb-8">
          <img
            src="/assets/aistudio/Trimotors_Logo_Official_2d9294bc.png"
            alt="TriMotors Technology Corporation"
            className="h-8 w-auto object-contain shrink-0 dark:bg-white dark:rounded dark:px-1.5 dark:py-0.5"
          />
          <span
            aria-hidden="true"
            className="h-6 w-px bg-slate-300 dark:bg-slate-700 shrink-0"
          />
          <span className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            VIN Cycle Count
          </span>
        </div>

        <div className="bg-white dark:bg-[#161B22] border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100 mb-1">
            {isBootstrap ? 'Create first Administrator' : 'Sign in to workspace'}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mb-6">
            {isBootstrap
              ? 'No Supabase accounts exist yet. Create the initial Administrator account to lock down Pull and Push sync.'
              : supabaseStatus?.schemaReady
                ? 'Sign in with your Supabase workspace email and password.'
                : 'Select a local operator profile or sign in with your account email.'}
          </p>

          <form onSubmit={handleSubmit} className="space-y-4">
            {isBootstrap && (
              <div>
                <label htmlFor="login-name" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Full name
                </label>
                <input
                  id="login-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                  required
                  placeholder="Administrator name"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
              </div>
            )}

            <div>
              <label htmlFor="login-email" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Email
              </label>
              <input
                id="login-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="username"
                required
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
              />
            </div>

            <div>
              <label htmlFor="login-password" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Password{' '}
                {isBootstrap ? (
                  <span className="font-normal text-slate-400 dark:text-slate-500">(8+ characters)</span>
                ) : !supabaseStatus?.schemaReady ? (
                  <span className="font-normal text-slate-400 dark:text-slate-500">(if configured)</span>
                ) : null}
              </label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={isBootstrap ? 'new-password' : 'current-password'}
                  required={isBootstrap || Boolean(supabaseStatus?.schemaReady)}
                  minLength={isBootstrap ? 8 : undefined}
                  className="w-full pl-3 pr-10 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0D1117] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <div role="alert" className="flex items-start gap-2 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-sm">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 text-white transition-colors disabled:opacity-60"
            >
              {isBootstrap ? <ShieldCheck className="w-4 h-4" /> : null}
              <span>{isBootstrap ? 'Create Administrator & sign in' : 'Sign in'}</span>
              {!isBootstrap ? <ArrowRight className="w-4 h-4" /> : null}
            </button>
          </form>

          {!isBootstrap && activeUsers.length > 0 && (
            <div className="mt-6 pt-6 border-t border-slate-200 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-3">
                Quick switch (local preview without server sync)
              </p>
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {activeUsers.filter((u) => !u.password && !u.hasPassword).map((user) => (
                  <button
                    key={user.id}
                    type="button"
                    onClick={() => onQuickSwitch(user.id)}
                    className="w-full flex items-center justify-between py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 px-2 -mx-2 rounded-lg transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {user.name}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                        {ROLE_LABELS[user.role]}
                        {user.loc ? ` · ${user.loc}` : ' · All locations'}
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-400 shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <p className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">
          {supabaseStatus?.schemaReady
            ? 'Server sessions are kept in memory only and verified against Supabase.'
            : 'All inventory records and accounts are stored locally in this browser.'}
        </p>
      </div>
    </div>
  );
}
