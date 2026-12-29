import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Info,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { ConfirmModal } from './ConfirmModal';
import { apiRequest } from '../lib/api';
import { getAiCreditPercent, getUsagePercent, normalizeDailyUsage } from '../lib/usage';
import {
  getAuthStorageMode,
  setAuthStorageMode,
  type AuthSessionInfo,
  type AuthStorageMode,
} from '../lib/googleAuth';
import type {
  ActiveView,
  AiConfig,
  AiProviderId,
  AutomationConfig,
  DailyToolLimits,
  DailyUsageRecord,
  IntegrationsStatus,
  ToolConfig,
} from '../types';

interface SettingsViewProps {
  token: string;
  userEmail: string;
  sessionInfo: AuthSessionInfo | null;
  aiConfig: AiConfig;
  toolConfig: ToolConfig;
  dailyLimits: DailyToolLimits;
  dailyUsage: DailyUsageRecord;
  automation: AutomationConfig;
  status: IntegrationsStatus | null;
  onSaveAiConfig: (next: AiConfig) => void;
  onSaveToolConfig: (next: ToolConfig) => void;
  onSaveDailyLimits: (next: DailyToolLimits) => void;
  onSaveAutomation: (next: AutomationConfig) => void;
  onRefreshStatus: () => Promise<void>;
  onRefreshSessionInfo: () => void;
  onReconnectGoogle: () => Promise<void>;
  onClearSessionAndSignOut: () => Promise<void>;
  onNavigate: (view: ActiveView) => void;
  onAuthExpired: () => void;
}

export function SettingsView({
  token,
  userEmail,
  sessionInfo,
  aiConfig,
  toolConfig,
  dailyLimits,
  dailyUsage,
  automation,
  status,
  onSaveAiConfig,
  onSaveToolConfig,
  onSaveDailyLimits,
  onSaveAutomation,
  onRefreshStatus,
  onRefreshSessionInfo,
  onReconnectGoogle,
  onClearSessionAndSignOut,
  onNavigate,
  onAuthExpired,
}: SettingsViewProps) {
  const [aiDraft, setAiDraft] = useState<AiConfig>(aiConfig);
  const [toolDraft, setToolDraft] = useState<ToolConfig>(toolConfig);
  const [limitsDraft, setLimitsDraft] = useState<DailyToolLimits>(dailyLimits);
  const [automationDraft, setAutomationDraft] = useState<AutomationConfig>(automation);
  const currentUsage = normalizeDailyUsage(dailyUsage);
  const aiUsedPct = getAiCreditPercent(currentUsage, limitsDraft);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [testingWa, setTestingWa] = useState(false);
  const [waResult, setWaResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [smtpResult, setSmtpResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookResult, setWebhookResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [copiedEnv, setCopiedEnv] = useState<string | null>(null);
  const [refreshingToken, setRefreshingToken] = useState(false);
  const [sessionFeedback, setSessionFeedback] = useState<{ ok: boolean; message: string } | null>(
    null
  );
  const [confirmClearSession, setConfirmClearSession] = useState(false);
  const [clearingSession, setClearingSession] = useState(false);
  const [storageMode, setStorageMode] = useState<AuthStorageMode>(() => getAuthStorageMode());
  const [checkingServerSession, setCheckingServerSession] = useState(false);
  const [serverSession, setServerSession] = useState<{
    cacheTtlSeconds: number;
    verifiedAt: string | null;
    cacheExpiresAt: string | null;
    sessionType?: string;
    sessionTtlSeconds?: number;
    googleTokenConnected?: boolean;
  } | null>(null);

  const loadServerSession = async () => {
    setCheckingServerSession(true);
    try {
      const info = await apiRequest<{
        email: string;
        name: string;
        cacheTtlSeconds: number;
        verifiedAt: string | null;
        cacheExpiresAt: string | null;
        sessionType?: string;
        sessionTtlSeconds?: number;
        googleTokenConnected?: boolean;
      }>('/api/auth/session', token);
      setServerSession({
        cacheTtlSeconds: info.cacheTtlSeconds,
        verifiedAt: info.verifiedAt,
        cacheExpiresAt: info.cacheExpiresAt,
        sessionType: info.sessionType,
        sessionTtlSeconds: info.sessionTtlSeconds,
        googleTokenConnected: info.googleTokenConnected,
      });
    } catch (err: unknown) {
      const apiErr = err as { status?: number };
      if (apiErr.status === 401) {
        onAuthExpired();
      }
    } finally {
      setCheckingServerSession(false);
    }
  };

  useEffect(() => {
    if (!token) return;
    void loadServerSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handleStorageModeChange = (nextMode: AuthStorageMode) => {
    setAuthStorageMode(nextMode);
    setStorageMode(nextMode);
    onRefreshSessionInfo();
    setSessionFeedback({
      ok: true,
      message:
        nextMode === 'session-tab'
          ? 'Tab session memory enabled. Your sign-in now survives page refreshes in this tab and clears automatically when the tab closes.'
          : 'Strict memory-only mode enabled. Cleared tab storage immediately; your token stays only in RAM until refresh or sign-out.',
    });
  };

  const handleReconnect = async () => {
    setRefreshingToken(true);
    setSessionFeedback(null);
    try {
      await onReconnectGoogle();
      await loadServerSession();
      setSessionFeedback({
        ok: true,
        message: 'Google access token rotated and previous server cache entry cleared.',
      });
    } catch (err: unknown) {
      setSessionFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Unable to refresh Google token.',
      });
    } finally {
      setRefreshingToken(false);
    }
  };

  const handleConfirmClearSession = async () => {
    setClearingSession(true);
    try {
      await onClearSessionAndSignOut();
    } finally {
      setClearingSession(false);
      setConfirmClearSession(false);
    }
  };

  const remainingMinutes = sessionInfo
    ? Math.max(0, Math.ceil(sessionInfo.remainingMs / 60_000))
    : 0;
  const remainingLabel =
    remainingMinutes >= 60
      ? `${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m left`
      : `${remainingMinutes} min left`;
  const formatClock = (value: number | string | null | undefined) => {
    if (!value) return '—';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };

  const handleCopyEnv = async (envVar: string) => {
    try {
      await navigator.clipboard.writeText(envVar);
      setCopiedEnv(envVar);
      window.setTimeout(() => setCopiedEnv(null), 1800);
    } catch {
      setCopiedEnv(null);
    }
  };

  useEffect(() => {
    setAiDraft(aiConfig);
  }, [aiConfig]);

  useEffect(() => {
    setToolDraft(toolConfig);
  }, [toolConfig]);

  useEffect(() => {
    setLimitsDraft(dailyLimits);
  }, [dailyLimits]);

  useEffect(() => {
    setAutomationDraft(automation);
  }, [automation]);

  const providers = status?.providers || [
    { id: 'gemini' as AiProviderId, name: 'Google Gemini', envVar: 'GEMINI_API_KEY', configured: false, models: ['gemini-helium', 'gemini-3.5-flash-lite'], supportsLiveSearch: true },
    { id: 'openai' as AiProviderId, name: 'OpenAI', envVar: 'OPENAI_API_KEY', configured: false, models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'], supportsLiveSearch: false },
    { id: 'anthropic' as AiProviderId, name: 'Anthropic Claude', envVar: 'ANTHROPIC_API_KEY', configured: false, models: ['claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest'], supportsLiveSearch: false },
    { id: 'groq' as AiProviderId, name: 'Groq', envVar: 'GROQ_API_KEY', configured: false, models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'], supportsLiveSearch: false },
    { id: 'mistral' as AiProviderId, name: 'Mistral AI', envVar: 'MISTRAL_API_KEY', configured: false, models: ['mistral-small-latest', 'mistral-large-latest'], supportsLiveSearch: false },
    { id: 'openrouter' as AiProviderId, name: 'OpenRouter', envVar: 'OPENROUTER_API_KEY', configured: false, models: ['meta-llama/llama-3.3-70b-instruct', 'openai/gpt-4o-mini'], supportsLiveSearch: false },
  ];

  const selectedProvider = providers.find((p) => p.id === aiDraft.provider) || providers[0];

  const handleSaveAll = () => {
    setSaving(true);
    onSaveAiConfig({ ...aiDraft, completed: true });
    onSaveToolConfig({
      ...toolDraft,
      completed: true,
      smtp: {
        ...toolDraft.smtp,
        dailyLimit: limitsDraft.emails,
      },
    });
    onSaveDailyLimits(limitsDraft);
    onSaveAutomation(automationDraft);
    setSaving(false);
    setSavedNotice('All settings, daily limits, and autonomous preferences saved.');
    window.setTimeout(() => setSavedNotice(null), 2600);
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshStatus();
    } finally {
      setRefreshing(false);
    }
  };

  const handleVerifyWhatsApp = async () => {
    setTestingWa(true);
    setWaResult(null);
    onSaveToolConfig(toolDraft);
    try {
      const res = await apiRequest<{ displayPhoneNumber?: string; verifiedName?: string }>(
        '/api/whatsapp/verify',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            phoneNumberId: toolDraft.whatsapp.phoneNumberId.trim(),
          }),
        }
      );
      setWaResult({
        ok: true,
        message: `Connected ${res.verifiedName || 'WhatsApp Business'} (${res.displayPhoneNumber || 'Verified'}).`,
      });
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setWaResult({ ok: false, message: apiErr.message || 'WhatsApp check failed.' });
    } finally {
      setTestingWa(false);
    }
  };

  const handleVerifySmtp = async () => {
    setTestingSmtp(true);
    setSmtpResult(null);
    onSaveToolConfig(toolDraft);
    try {
      const res = await apiRequest<{ message: string }>('/api/smtp/verify', token, {
        method: 'POST',
        body: JSON.stringify({
          host: toolDraft.smtp.host.trim(),
          port: Number(toolDraft.smtp.port) || 465,
          user: toolDraft.smtp.user.trim(),
        }),
      });
      setSmtpResult({ ok: true, message: res.message });
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setSmtpResult({ ok: false, message: apiErr.message || 'SMTP check failed.' });
    } finally {
      setTestingSmtp(false);
    }
  };

  const handleTestWebhook = async () => {
    if (!toolDraft.webhook.url.trim()) {
      setWebhookResult({ ok: false, message: 'Enter a CRM webhook URL first.' });
      return;
    }
    setTestingWebhook(true);
    setWebhookResult(null);
    onSaveToolConfig(toolDraft);
    try {
      const res = await apiRequest<{ httpStatus?: number }>('/api/webhooks/test', token, {
        method: 'POST',
        body: JSON.stringify({
          url: toolDraft.webhook.url.trim(),
          crmLabel: toolDraft.webhook.crmLabel.trim() || 'CRM Webhook',
          customHeaderName: toolDraft.webhook.customHeaderName.trim(),
          customHeaderValue: toolDraft.webhook.customHeaderValue.trim(),
          payload: { sample: true, source: 'settings-test' },
        }),
      });
      setWebhookResult({
        ok: true,
        message: `Test webhook delivered (HTTP ${res.httpStatus || 200}).`,
      });
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setWebhookResult({ ok: false, message: apiErr.message || 'Webhook test failed.' });
    } finally {
      setTestingWebhook(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Settings &amp; Connections
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
            Edit your AI routing, Meta WhatsApp IDs, Gmail SMTP connection fields,
            and CRM webhook settings below. Private API keys, tokens, and passwords
            stay securely in server environment variables.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {refreshing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            Refresh
          </button>
          <button
            type="button"
            onClick={handleSaveAll}
            disabled={saving}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E40AF] disabled:opacity-60"
          >
            <Save className="h-4 w-4" />
            Save All Settings
          </button>
        </div>
      </div>

      {savedNotice && (
        <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {savedNotice}
        </p>
      )}

      {/* Secret management guidance */}
      <section className="rounded-xl border border-slate-200 bg-slate-50 px-5 py-4">
        <div className="flex items-start gap-3">
          <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-[#1D4ED8]" />
          <div className="min-w-0 flex-1 space-y-1">
            <h2 className="text-sm font-semibold text-slate-900">
              How to update access tokens, passwords &amp; API keys
            </h2>
            <p className="text-xs leading-relaxed text-slate-600">
              For security, secret values are managed on the server instead of inside browser
              form fields. To add or replace any secret, click the{' '}
              <span className="font-semibold text-slate-900">
                gear icon (Settings) in the top-right corner of AI Studio &rarr; Secrets
              </span>
              , paste the variable name below with the new value (no surrounding quotes or{' '}
              <span className="font-mono text-slate-800">Bearer</span> prefix), and click{' '}
              <span className="font-medium text-slate-900">Refresh</span> here.
            </p>
          </div>
        </div>
      </section>

      {/* 0. Authentication & Session Memory */}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#1D4ED8]" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Authentication &amp; Session Memory
              </h2>
              <p className="text-sm text-slate-600">
                Your app session stays signed in for up to <strong>10 hours</strong> in memory
                (dashboard, database, Gmail SMTP/IMAP, AI, and WhatsApp). Google Calendar &amp; Meet
                still follow Google&apos;s 1-hour token limit—click <strong>Reconnect Google</strong>{' '}
                only when needed. Tokens are never saved to{' '}
                <span className="font-mono text-xs text-slate-800">localStorage</span>.
              </p>
            </div>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 font-mono text-xs font-medium tabular-nums ${
              sessionInfo?.expiringSoon ? 'text-amber-700' : 'text-emerald-700'
            }`}
          >
            {sessionInfo
              ? sessionInfo.expiringSoon
                ? `Expiring soon (${remainingLabel})`
                : `Active (${remainingLabel})`
              : 'Session unavailable'}
          </span>
        </div>

        <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs font-medium text-slate-500">Signed-in account</dt>
            <dd className="mt-1 truncate font-medium text-slate-900">{userEmail || '—'}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">App session window (10h)</dt>
            <dd className="mt-1 font-mono text-xs text-slate-900 tabular-nums">
              {sessionInfo
                ? `${formatClock(sessionInfo.issuedAt)} → ${formatClock(sessionInfo.expiresAt)}`
                : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Google Calendar/Meet token</dt>
            <dd className="mt-1 text-slate-900">
              {sessionInfo
                ? sessionInfo.googleExpired
                  ? 'Expired — click Reconnect'
                  : `${Math.max(1, Math.ceil(sessionInfo.googleRemainingMs / 60_000))}m left (1h limit)`
                : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Server session verification</dt>
            <dd className="mt-1 font-mono text-xs text-slate-900 tabular-nums">
              {serverSession
                ? serverSession.sessionType === 'app-10h'
                  ? `Signed 10h session · ${serverSession.googleTokenConnected ? 'Google live' : 'Google expired'}`
                  : serverSession.verifiedAt
                  ? `Verified ${formatClock(serverSession.verifiedAt)} · ${serverSession.cacheTtlSeconds}s TTL`
                  : `Ready · ${serverSession.cacheTtlSeconds}s TTL`
                : checkingServerSession
                ? 'Checking server session…'
                : 'Signed 10-hour server session'}
            </dd>
          </div>
        </dl>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5">
          <p className="text-xs font-medium text-slate-700">Browser session memory mode</p>
          <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => handleStorageModeChange('session-tab')}
              className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                storageMode === 'session-tab'
                  ? 'border-[#1D4ED8] bg-white ring-1 ring-[#1D4ED8]'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <span className="block text-xs font-semibold text-slate-900">
                Keep in this tab (survives refresh)
              </span>
              <span className="mt-0.5 block text-[11px] text-slate-600">
                Uses <span className="font-mono">sessionStorage</span> only; auto-clears when
                this tab closes or the token expires.
              </span>
            </button>
            <button
              type="button"
              onClick={() => handleStorageModeChange('memory-only')}
              className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                storageMode === 'memory-only'
                  ? 'border-[#1D4ED8] bg-white ring-1 ring-[#1D4ED8]'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <span className="block text-xs font-semibold text-slate-900">
                Strict RAM memory only
              </span>
              <span className="mt-0.5 block text-[11px] text-slate-600">
                Never touches browser storage; clears immediately on every page refresh or
                exit.
              </span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            onClick={handleReconnect}
            disabled={refreshingToken}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            {refreshingToken ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            Refresh Google Token
          </button>
          <button
            type="button"
            onClick={() => void loadServerSession()}
            disabled={checkingServerSession}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            {checkingServerSession ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            Check Server Cache
          </button>
          <button
            type="button"
            onClick={() => setConfirmClearSession(true)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-red-200 bg-white px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
          >
            <LogOut className="h-3.5 w-3.5" />
            Clear Session Memory &amp; Sign Out
          </button>
        </div>

        {sessionFeedback && (
          <p className={`text-sm ${sessionFeedback.ok ? 'text-emerald-700' : 'text-amber-800'}`}>
            {sessionFeedback.message}
          </p>
        )}
      </section>

      {/* Daily Tool Limits & AI Credits */}
      <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-end">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Daily Tool Usage Limits &amp; AI Credits
            </h2>
            <p className="text-sm text-slate-600">
              Cap daily usage per tool for both manual actions and autonomous campaigns.
              Counts reset automatically each day ({currentUsage.dateKey}).
            </p>
          </div>
          <div className="text-left sm:text-right">
            <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
              {aiUsedPct}%
            </p>
            <p className="text-xs text-slate-500">
              AI credits used today ({currentUsage.aiCredits}/{limitsDraft.aiCredits})
            </p>
          </div>
        </div>

        <div className="h-2.5 overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full transition-all ${
              aiUsedPct >= 90
                ? 'bg-red-600'
                : aiUsedPct >= 70
                ? 'bg-amber-500'
                : 'bg-[#1D4ED8]'
            }`}
            style={{ width: `${aiUsedPct}%` }}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[
            {
              key: 'aiCredits' as const,
              label: 'AI credits / day',
              used: currentUsage.aiCredits,
              min: 10,
              max: 5000,
            },
            {
              key: 'leads' as const,
              label: 'Leads collected / day',
              used: currentUsage.leads,
              min: 1,
              max: 500,
            },
            {
              key: 'emails' as const,
              label: 'Gmail SMTP emails / day',
              used: currentUsage.emails,
              min: 1,
              max: 500,
            },
            {
              key: 'whatsapp' as const,
              label: 'WhatsApp messages / day',
              used: currentUsage.whatsapp,
              min: 1,
              max: 500,
            },
            {
              key: 'meetings' as const,
              label: 'Google Meet bookings / day',
              used: currentUsage.meetings,
              min: 1,
              max: 100,
            },
            {
              key: 'webhooks' as const,
              label: 'CRM webhooks / day',
              used: currentUsage.webhooks,
              min: 1,
              max: 2000,
            },
          ].map((item) => {
            const pct = getUsagePercent(item.used, limitsDraft[item.key]);
            return (
              <div key={item.key} className="rounded-lg border border-slate-200 p-3.5">
                <label
                  htmlFor={`limit-${item.key}`}
                  className="block text-xs font-medium text-slate-700"
                >
                  {item.label}
                </label>
                <input
                  id={`limit-${item.key}`}
                  type="number"
                  min={item.min}
                  max={item.max}
                  value={limitsDraft[item.key]}
                  onChange={(e) =>
                    setLimitsDraft({
                      ...limitsDraft,
                      [item.key]: Math.min(
                        item.max,
                        Math.max(item.min, Number(e.target.value) || item.min)
                      ),
                    })
                  }
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm text-slate-900 tabular-nums"
                />
                <p className="mt-1.5 font-mono text-[11px] text-slate-500 tabular-nums">
                  Used today: {item.used}/{limitsDraft[item.key]} ({pct}%)
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Autonomous Agent & Admin Meeting Summaries */}
      <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Autonomous Agent &amp; Admin Notifications
            </h2>
            <p className="text-sm text-slate-600">
              Set the owner email and WhatsApp number that receive summaries whenever a lead
              moves to a Google Meet call.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('autopilot')}
            className="shrink-0 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Open Autopilot
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="auto-mode" className="block text-sm font-medium text-slate-800">
              Default operating mode
            </label>
            <select
              id="auto-mode"
              value={automationDraft.mode}
              onChange={(e) =>
                setAutomationDraft({
                  ...automationDraft,
                  mode: e.target.value as 'autonomous' | 'manual',
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              <option value="manual">Manual (trigger cycles when ready)</option>
              <option value="autonomous">Autonomous (auto-run while open)</option>
            </select>
          </div>
          <div>
            <label htmlFor="auto-interval" className="block text-sm font-medium text-slate-800">
              Autonomous cycle interval
            </label>
            <select
              id="auto-interval"
              value={automationDraft.intervalMinutes}
              onChange={(e) =>
                setAutomationDraft({
                  ...automationDraft,
                  intervalMinutes: Number(e.target.value) || 30,
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              <option value={15}>Every 15 minutes</option>
              <option value={30}>Every 30 minutes</option>
              <option value={60}>Every 60 minutes</option>
              <option value={120}>Every 2 hours</option>
            </select>
          </div>
          <label className="md:col-span-2 flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 text-sm">
            <div>
              <p className="font-medium text-slate-900">
                Auto-check client replies &amp; convert to Google Meet
              </p>
              <p className="text-xs text-slate-500">
                Checks active leads on the schedule above (Gmail IMAP + WhatsApp webhook).
                Cadence: Day 1 campaign #1 → no reply next day = retry once → still no reply = No Response.
              </p>
            </div>
            <input
              type="checkbox"
              checked={automationDraft.autoCheckReplies !== false}
              onChange={(e) =>
                setAutomationDraft({
                  ...automationDraft,
                  autoCheckReplies: e.target.checked,
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
          </label>
          <div>
            <label htmlFor="admin-email" className="block text-sm font-medium text-slate-800">
              Admin owner email (for meeting summaries)
            </label>
            <input
              id="admin-email"
              type="email"
              value={automationDraft.adminEmail}
              onChange={(e) =>
                setAutomationDraft({ ...automationDraft, adminEmail: e.target.value })
              }
              placeholder={userEmail || 'owner@company.com'}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="admin-wa" className="block text-sm font-medium text-slate-800">
              Admin WhatsApp number (E.164 format)
            </label>
            <input
              id="admin-wa"
              type="tel"
              value={automationDraft.adminWhatsapp}
              onChange={(e) =>
                setAutomationDraft({
                  ...automationDraft,
                  adminWhatsapp: e.target.value.replace(/[^\d+]/g, ''),
                })
              }
              placeholder="+917010313880"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
        </div>

        <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-slate-900">
                Test Mode &amp; Test Point of Contact
              </p>
              <p className="text-xs text-slate-600">
                When enabled, all emails, WhatsApp messages, admin summaries, and test-run
                calendar invites route strictly to these details instead of real leads.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-900">
              <input
                type="checkbox"
                checked={automationDraft.testMode}
                onChange={(e) =>
                  setAutomationDraft({
                    ...automationDraft,
                    testMode: e.target.checked,
                  })
                }
                className="h-4 w-4 rounded border-slate-300 text-amber-600"
              />
              {automationDraft.testMode ? 'Test Mode ON' : 'Test Mode OFF'}
            </label>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label htmlFor="test-email" className="block text-xs font-medium text-slate-700">
                Test email address
              </label>
              <input
                id="test-email"
                type="email"
                value={automationDraft.testEmail}
                onChange={(e) =>
                  setAutomationDraft({
                    ...automationDraft,
                    testEmail: e.target.value,
                  })
                }
                placeholder="developer.kritatechnosolutions@gmail.com"
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="test-phone" className="block text-xs font-medium text-slate-700">
                Test WhatsApp / phone number
              </label>
              <input
                id="test-phone"
                type="tel"
                value={automationDraft.testPhone}
                onChange={(e) =>
                  setAutomationDraft({
                    ...automationDraft,
                    testPhone: e.target.value.replace(/[^\d+]/g, ''),
                  })
                }
                placeholder="+918072454199"
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
          </div>
        </div>
      </section>

      {/* 1. Meta WhatsApp Cloud API */}
      <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Meta WhatsApp Cloud API
            </h2>
            <p className="text-sm text-slate-600">
              Edit your WhatsApp Business identifiers and approved template defaults.
            </p>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${
              status?.whatsapp.tokenConfigured && !status?.whatsapp.tokenFormatIssue
                ? 'text-emerald-700'
                : 'text-amber-700'
            }`}
          >
            {status?.whatsapp.tokenConfigured && !status?.whatsapp.tokenFormatIssue ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5" />
                Access token detected
              </>
            ) : status?.whatsapp.tokenFormatIssue ? (
              <>
                <Info className="h-3.5 w-3.5" />
                Token format issue &mdash; replace in Secrets
              </>
            ) : (
              <>
                <Info className="h-3.5 w-3.5" />
                Access token missing in server env
              </>
            )}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="set-wa-phone-id" className="block text-sm font-medium text-slate-800">
              Phone Number ID (digits only)
            </label>
            <input
              id="set-wa-phone-id"
              type="text"
              value={toolDraft.whatsapp.phoneNumberId}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  whatsapp: {
                    ...toolDraft.whatsapp,
                    phoneNumberId: e.target.value.replace(/[^\d]/g, ''),
                  },
                })
              }
              placeholder="e.g. 123456789012345"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-wa-biz-id" className="block text-sm font-medium text-slate-800">
              WhatsApp Business Account ID
            </label>
            <input
              id="set-wa-biz-id"
              type="text"
              value={toolDraft.whatsapp.businessAccountId}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  whatsapp: {
                    ...toolDraft.whatsapp,
                    businessAccountId: e.target.value.replace(/[^\d]/g, ''),
                  },
                })
              }
              placeholder="e.g. 987654321098765"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-wa-display" className="block text-sm font-medium text-slate-800">
              Business display name
            </label>
            <input
              id="set-wa-display"
              type="text"
              value={toolDraft.whatsapp.businessDisplayName}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  whatsapp: { ...toolDraft.whatsapp, businessDisplayName: e.target.value },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-wa-tpl" className="block text-sm font-medium text-slate-800">
              Default template name
            </label>
            <input
              id="set-wa-tpl"
              type="text"
              value={toolDraft.whatsapp.defaultTemplateName}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  whatsapp: { ...toolDraft.whatsapp, defaultTemplateName: e.target.value },
                })
              }
              placeholder="sales_intro_followup"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-2 text-xs leading-relaxed text-slate-600">
            <span>Server secret:</span>
            <span className="font-mono text-slate-900">WHATSAPP_ACCESS_TOKEN</span>
            <button
              type="button"
              onClick={() => handleCopyEnv('WHATSAPP_ACCESS_TOKEN')}
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
            >
              {copiedEnv === 'WHATSAPP_ACCESS_TOKEN' ? (
                <>
                  <Check className="h-3 w-3 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  Copy name
                </>
              )}
            </button>
          </div>
          <button
            type="button"
            onClick={handleVerifyWhatsApp}
            disabled={testingWa}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            {testingWa && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Verify WhatsApp
          </button>
        </div>
        {waResult && (
          <p className={`text-sm ${waResult.ok ? 'text-emerald-700' : 'text-amber-800'}`}>
            {waResult.message}
          </p>
        )}
      </section>

      {/* 2. Gmail SMTP */}
      <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Gmail SMTP</h2>
            <p className="text-sm text-slate-600">
              Edit SMTP server host, port, sender email, display name, and signature.
            </p>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${
              status?.smtp.passwordConfigured ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {status?.smtp.passwordConfigured ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5" />
                App password detected
              </>
            ) : (
              <>
                <Info className="h-3.5 w-3.5" />
                App password missing in server env
              </>
            )}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="set-smtp-host" className="block text-sm font-medium text-slate-800">
              SMTP host
            </label>
            <input
              id="set-smtp-host"
              type="text"
              value={toolDraft.smtp.host}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  smtp: { ...toolDraft.smtp, host: e.target.value },
                })
              }
              placeholder="smtp.gmail.com"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-smtp-port" className="block text-sm font-medium text-slate-800">
              SMTP port
            </label>
            <input
              id="set-smtp-port"
              type="number"
              min={1}
              max={65535}
              value={toolDraft.smtp.port}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  smtp: { ...toolDraft.smtp, port: Number(e.target.value) || 465 },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="set-smtp-user" className="block text-sm font-medium text-slate-800">
              Sender Gmail address
            </label>
            <input
              id="set-smtp-user"
              type="email"
              value={toolDraft.smtp.user}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  smtp: { ...toolDraft.smtp, user: e.target.value },
                })
              }
              placeholder={status?.smtp.senderConfigured ? 'Using GMAIL_SMTP_USER secret' : 'you@gmail.com'}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            {status?.smtp.senderConfigured && (
              <p className="mt-1 text-[11px] text-emerald-700">
                Locked to server secret <strong>GMAIL_SMTP_USER</strong> ({status.smtp.senderHint}) — will not be overridden.
              </p>
            )}
          </div>
          <div>
            <label htmlFor="set-smtp-name" className="block text-sm font-medium text-slate-800">
              Sender display name
            </label>
            <input
              id="set-smtp-name"
              type="text"
              value={toolDraft.smtp.senderName}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  smtp: { ...toolDraft.smtp, senderName: e.target.value },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-smtp-reply" className="block text-sm font-medium text-slate-800">
              Reply-to email
            </label>
            <input
              id="set-smtp-reply"
              type="email"
              placeholder="Leave blank to use GMAIL_SMTP_USER (recommended)"
              value={toolDraft.smtp.replyTo}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  smtp: { ...toolDraft.smtp, replyTo: e.target.value },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            <p className="mt-1 text-xs text-slate-500">
              Leave blank so client replies land straight in your monitored Gmail inbox for automatic AI follow-up.
            </p>
          </div>
          <div>
            <label htmlFor="set-smtp-limit" className="block text-sm font-medium text-slate-800">
              Daily send limit
            </label>
            <input
              id="set-smtp-limit"
              type="number"
              min={5}
              max={250}
              value={toolDraft.smtp.dailyLimit}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  smtp: {
                    ...toolDraft.smtp,
                    dailyLimit: Math.min(250, Math.max(5, Number(e.target.value) || 20)),
                  },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 tabular-nums"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="set-smtp-sig" className="block text-sm font-medium text-slate-800">
              Email signature
            </label>
            <textarea
              id="set-smtp-sig"
              rows={2}
              value={toolDraft.smtp.signature}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  smtp: { ...toolDraft.smtp, signature: e.target.value },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-2 text-xs leading-relaxed text-slate-600">
            <span>Server secret:</span>
            <span className="font-mono text-slate-900">GMAIL_SMTP_APP_PASSWORD</span>
            <button
              type="button"
              onClick={() => handleCopyEnv('GMAIL_SMTP_APP_PASSWORD')}
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
            >
              {copiedEnv === 'GMAIL_SMTP_APP_PASSWORD' ? (
                <>
                  <Check className="h-3 w-3 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  Copy name
                </>
              )}
            </button>
          </div>
          <button
            type="button"
            onClick={handleVerifySmtp}
            disabled={testingSmtp}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            {testingSmtp && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Verify SMTP
          </button>
        </div>
        {smtpResult && (
          <p className={`text-sm ${smtpResult.ok ? 'text-emerald-700' : 'text-amber-800'}`}>
            {smtpResult.message}
          </p>
        )}
      </section>

      {/* 3. CRM Webhook */}
      <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              CRM Webhook Integration
            </h2>
            <p className="text-sm text-slate-600">
              Edit your webhook destination, CRM label, and optional custom header.
            </p>
          </div>
          <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
            <input
              type="checkbox"
              checked={toolDraft.webhook.enabled}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  webhook: { ...toolDraft.webhook, enabled: e.target.checked },
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
            Enabled
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="md:col-span-2">
            <label htmlFor="set-wh-url" className="block text-sm font-medium text-slate-800">
              Webhook endpoint URL
            </label>
            <input
              id="set-wh-url"
              type="url"
              value={toolDraft.webhook.url}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  webhook: { ...toolDraft.webhook, url: e.target.value },
                })
              }
              placeholder="https://hooks.zapier.com/hooks/catch/..."
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-wh-crm" className="block text-sm font-medium text-slate-800">
              CRM label
            </label>
            <input
              id="set-wh-crm"
              type="text"
              value={toolDraft.webhook.crmLabel}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  webhook: { ...toolDraft.webhook, crmLabel: e.target.value },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="set-wh-hn" className="block text-sm font-medium text-slate-800">
              Custom header name
            </label>
            <input
              id="set-wh-hn"
              type="text"
              value={toolDraft.webhook.customHeaderName}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  webhook: { ...toolDraft.webhook, customHeaderName: e.target.value },
                })
              }
              placeholder="X-CRM-Source"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="set-wh-hv" className="block text-sm font-medium text-slate-800">
              Custom header value
            </label>
            <input
              id="set-wh-hv"
              type="text"
              value={toolDraft.webhook.customHeaderValue}
              onChange={(e) =>
                setToolDraft({
                  ...toolDraft,
                  webhook: { ...toolDraft.webhook, customHeaderValue: e.target.value },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-2 text-xs leading-relaxed text-slate-600">
            <span>Optional signing secret:</span>
            <span className="font-mono text-slate-900">CRM_WEBHOOK_SECRET</span>
            <span className="text-slate-500">
              ({status?.webhookSigningConfigured ? 'Configured' : 'Not set'})
            </span>
            <button
              type="button"
              onClick={() => handleCopyEnv('CRM_WEBHOOK_SECRET')}
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
            >
              {copiedEnv === 'CRM_WEBHOOK_SECRET' ? (
                <>
                  <Check className="h-3 w-3 text-emerald-600" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  Copy name
                </>
              )}
            </button>
          </div>
          <button
            type="button"
            onClick={handleTestWebhook}
            disabled={testingWebhook || !toolDraft.webhook.url.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            {testingWebhook && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Send Test Webhook
          </button>
        </div>
        {webhookResult && (
          <p className={`text-sm ${webhookResult.ok ? 'text-emerald-700' : 'text-red-700'}`}>
            {webhookResult.message}
          </p>
        )}
      </section>

      {/* 4. AI Providers & Routing */}
      <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              AI Providers &amp; Automatic Failover
            </h2>
            <p className="text-sm text-slate-600">
              Choose your primary provider and model. Server keys are managed via
              environment variables.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('ai-config')}
            className="shrink-0 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Manage Failover Queue
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="set-ai-provider" className="block text-sm font-medium text-slate-800">
              Primary provider
            </label>
            <select
              id="set-ai-provider"
              value={aiDraft.provider}
              onChange={(e) => {
                const nextProvider = e.target.value as AiProviderId;
                const info = providers.find((p) => p.id === nextProvider);
                setAiDraft({
                  ...aiDraft,
                  provider: nextProvider,
                  model: info?.models[0] || aiDraft.model,
                });
              }}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.configured ? 'Ready' : 'Key missing'})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="set-ai-model" className="block text-sm font-medium text-slate-800">
              Primary model
            </label>
            <select
              id="set-ai-model"
              value={aiDraft.model}
              onChange={(e) => setAiDraft({ ...aiDraft, model: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
            >
              {selectedProvider.models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <label className="flex w-full cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-800">
              <span>Auto-failover on limit</span>
              <input
                type="checkbox"
                checked={aiDraft.autoFailover}
                onChange={(e) =>
                  setAiDraft({ ...aiDraft, autoFailover: e.target.checked })
                }
                className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
              />
            </label>
          </div>
        </div>

        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {providers.map((p) => (
            <li
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-slate-900">{p.name}</span>
                <span className="font-mono text-slate-500">{p.envVar}</span>
                <button
                  type="button"
                  onClick={() => handleCopyEnv(p.envVar)}
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  {copiedEnv === p.envVar ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-600" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy name
                    </>
                  )}
                </button>
              </div>
              <span className={p.configured ? 'font-medium text-emerald-700' : 'text-amber-700'}>
                {p.configured ? 'Configured' : 'Not set'}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <ConfirmModal
        open={confirmClearSession}
        title="Clear session memory and sign out?"
        description="This immediately clears your Google access token from app memory and tab session storage, removes your cached session entry on the server, and signs you out. Your saved workspace settings and leads stay intact."
        confirmLabel="Clear & Sign Out"
        destructive
        isLoading={clearingSession}
        onConfirm={handleConfirmClearSession}
        onCancel={() => setConfirmClearSession(false)}
      />
    </div>
  );
}
