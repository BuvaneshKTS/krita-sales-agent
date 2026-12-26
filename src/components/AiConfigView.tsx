import { useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Info } from 'lucide-react';
import type {
  AiConfig,
  AiProviderId,
  IntegrationsStatus,
  ProviderStatusInfo,
  ThinkingLevel,
} from '../types';

interface AiConfigViewProps {
  config: AiConfig;
  status: IntegrationsStatus | null;
  onSave: (next: AiConfig, advance?: boolean) => void;
}

const FALLBACK_PROVIDER_CATALOG: ProviderStatusInfo[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    envVar: 'GEMINI_API_KEY',
    configured: false,
    models: ['gemini-helium', 'gemini-3.5-flash-lite'],
    supportsLiveSearch: true,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    envVar: 'OPENAI_API_KEY',
    configured: false,
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    supportsLiveSearch: false,
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    envVar: 'ANTHROPIC_API_KEY',
    configured: false,
    models: ['claude-3-5-haiku-latest', 'claude-3-5-sonnet-latest'],
    supportsLiveSearch: false,
  },
  {
    id: 'groq',
    name: 'Groq',
    envVar: 'GROQ_API_KEY',
    configured: false,
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    supportsLiveSearch: false,
  },
  {
    id: 'mistral',
    name: 'Mistral AI',
    envVar: 'MISTRAL_API_KEY',
    configured: false,
    models: ['mistral-small-latest', 'mistral-large-latest'],
    supportsLiveSearch: false,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    envVar: 'OPENROUTER_API_KEY',
    configured: false,
    models: [
      'meta-llama/llama-3.3-70b-instruct',
      'openai/gpt-4o-mini',
      'anthropic/claude-3.5-haiku',
    ],
    supportsLiveSearch: false,
  },
];

const THINKING_LEVELS: Array<{ id: ThinkingLevel; label: string; detail: string }> = [
  { id: 'minimal', label: 'Minimal', detail: 'Fastest for short follow-ups.' },
  { id: 'low', label: 'Low', detail: 'Quick drafting with light synthesis.' },
  { id: 'medium', label: 'Medium', detail: 'Balanced website & ICP analysis.' },
  { id: 'high', label: 'High', detail: 'Deepest positioning reasoning.' },
];

const TONE_OPTIONS = [
  'Consultative and concise',
  'Direct executive',
  'Warm founder-led',
  'Technical solution advisor',
];

export function AiConfigView({ config, status, onSave }: AiConfigViewProps) {
  const [draft, setDraft] = useState<AiConfig>(config);
  const [savedNotice, setSavedNotice] = useState(false);

  const catalog =
    status?.providers && status.providers.length > 0
      ? status.providers
      : FALLBACK_PROVIDER_CATALOG;

  const configuredCount = catalog.filter((p) => p.configured).length;
  const primaryProviderInfo = catalog.find((p) => p.id === draft.provider) || catalog[0];

  const handleSelectPrimary = (providerId: AiProviderId) => {
    const info = catalog.find((p) => p.id === providerId);
    const defaultModel = info?.models[0] || '';
    const nextFallbacks = draft.fallbackChain.filter((item) => item.provider !== providerId);
    if (draft.provider !== providerId) {
      const prevInfo = catalog.find((p) => p.id === draft.provider);
      nextFallbacks.unshift({
        provider: draft.provider,
        model: draft.model || prevInfo?.models[0] || '',
      });
    }
    setDraft({
      ...draft,
      provider: providerId,
      model: defaultModel,
      fallbackChain: nextFallbacks,
    });
  };

  const moveFallback = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= draft.fallbackChain.length) return;
    const copy = [...draft.fallbackChain];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    setDraft({ ...draft, fallbackChain: copy });
  };

  const updateFallbackModel = (index: number, model: string) => {
    const copy = draft.fallbackChain.map((item, i) =>
      i === index ? { ...item, model } : item
    );
    setDraft({ ...draft, fallbackChain: copy });
  };

  const handleSave = (advance: boolean) => {
    onSave({ ...draft, completed: true }, advance);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2500);
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <p className="text-sm font-medium text-[#1D4ED8]">Step 1 of 3</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          AI Configuration &amp; Automatic Failover
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
          Connect multiple AI providers so if any model hits a rate limit or quota,
          your sales agent instantly switches to the next provider and finishes the
          task without interruption.
        </p>
      </div>

      {/* Multi-Provider Readiness Grid */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              AI Providers
            </h2>
            <p className="mt-0.5 text-sm text-slate-600">
              {configuredCount} of {catalog.length} providers configured in{' '}
              <span className="font-medium text-slate-900">Settings &gt; Secrets</span>.
            </p>
          </div>
          <span className="text-xs text-slate-500">
            Keys stay exclusively on the server
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {catalog.map((provider) => {
            const isPrimary = draft.provider === provider.id;
            return (
              <button
                key={provider.id}
                type="button"
                onClick={() => handleSelectPrimary(provider.id)}
                className={`flex flex-col justify-between rounded-lg border p-4 text-left transition-colors ${
                  isPrimary
                    ? 'border-[#1D4ED8] bg-blue-50/40'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {provider.name}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                      {provider.envVar}
                    </p>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 text-xs font-medium ${
                      provider.configured ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {provider.configured ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Ready
                      </>
                    ) : (
                      <>
                        <Info className="h-3.5 w-3.5" />
                        Missing
                      </>
                    )}
                  </span>
                </div>
                <div className="mt-3 flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span>
                    {isPrimary ? 'Primary provider' : 'Click to make primary'}
                  </span>
                  {provider.supportsLiveSearch && <span>Live Search</span>}
                </div>
              </button>
            );
          })}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 md:grid-cols-2">
          <div>
            <label htmlFor="primary-model" className="block text-sm font-medium text-slate-800">
              Primary model ({primaryProviderInfo.name})
            </label>
            <select
              id="primary-model"
              value={draft.model}
              onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-xs text-slate-900"
            >
              {primaryProviderInfo.models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <label className="flex w-full cursor-pointer items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5">
              <div>
                <p className="text-sm font-medium text-slate-900">
                  Instant automatic failover
                </p>
                <p className="text-xs text-slate-500">
                  Continue with the next provider immediately on 429 or quota errors.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.autoFailover}
                onChange={(e) =>
                  setDraft({ ...draft, autoFailover: e.target.checked })
                }
                className="h-4 w-4 shrink-0 rounded border-slate-300 text-[#1D4ED8]"
              />
            </label>
          </div>
        </div>
      </section>

      {/* Ordered Fallback Queue */}
      {draft.autoFailover && (
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-base font-semibold text-slate-900">
            Failover Priority Queue
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            If {primaryProviderInfo.name} reaches its rate limit, requests also try any
            alternate Gemini model first, then step through the configured providers below
            in order.
          </p>

          <ul className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-200">
            {draft.fallbackChain.map((entry, idx) => {
              const info = catalog.find((p) => p.id === entry.provider);
              return (
                <li
                  key={`${entry.provider}-${idx}`}
                  className="flex flex-col justify-between gap-3 px-4 py-3 sm:flex-row sm:items-center"
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-xs text-slate-400 tabular-nums">
                      0{idx + 1}
                    </span>
                    <div>
                      <p className="text-sm font-medium text-slate-900">
                        {info?.name || entry.provider}
                      </p>
                      <p className="text-xs text-slate-500">
                        {info?.configured
                          ? 'Configured & ready for failover'
                          : `Add ${info?.envVar || 'API key'} in Settings > Secrets`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      aria-label={`Fallback model for ${info?.name || entry.provider}`}
                      value={entry.model}
                      onChange={(e) => updateFallbackModel(idx, e.target.value)}
                      className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-800"
                    >
                      {(info?.models || [entry.model]).map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => moveFallback(idx, -1)}
                      disabled={idx === 0}
                      aria-label="Move up"
                      className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveFallback(idx, 1)}
                      disabled={idx === draft.fallbackChain.length - 1}
                      aria-label="Move down"
                      className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Reasoning depth & Sales Behavior */}
      <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Reasoning Depth &amp; Agent Behavior
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Define how deeply the agent reasons and how it paces follow-ups.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
          {THINKING_LEVELS.map((lvl) => {
            const active = draft.thinkingLevel === lvl.id;
            return (
              <button
                key={lvl.id}
                type="button"
                onClick={() => setDraft({ ...draft, thinkingLevel: lvl.id })}
                className={`rounded-lg border px-3.5 py-2.5 text-left transition-colors ${
                  active
                    ? 'border-[#1D4ED8] bg-blue-50/50 text-slate-900'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                }`}
              >
                <p className="text-sm font-medium">{lvl.label}</p>
                <p className="mt-0.5 text-xs text-slate-500">{lvl.detail}</p>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 gap-5 pt-2 md:grid-cols-2">
          <div>
            <label htmlFor="ai-tone" className="block text-sm font-medium text-slate-800">
              Communication tone
            </label>
            <select
              id="ai-tone"
              value={draft.tone}
              onChange={(e) => setDraft({ ...draft, tone: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
            >
              {TONE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ai-language" className="block text-sm font-medium text-slate-800">
              Primary outreach language
            </label>
            <input
              id="ai-language"
              type="text"
              value={draft.language}
              onChange={(e) => setDraft({ ...draft, language: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="ai-cta" className="block text-sm font-medium text-slate-800">
              Primary conversion goal
            </label>
            <input
              id="ai-cta"
              type="text"
              value={draft.ctaGoal}
              onChange={(e) => setDraft({ ...draft, ctaGoal: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
            />
          </div>
          <div>
            <label
              htmlFor="ai-max-followups"
              className="block text-sm font-medium text-slate-800"
            >
              Max follow-ups per lead
            </label>
            <input
              id="ai-max-followups"
              type="number"
              min={1}
              max={6}
              value={draft.maxFollowUps}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  maxFollowUps: Math.min(6, Math.max(1, Number(e.target.value) || 1)),
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 tabular-nums"
            />
          </div>
          <div>
            <label
              htmlFor="ai-gap-days"
              className="block text-sm font-medium text-slate-800"
            >
              Days between follow-ups
            </label>
            <input
              id="ai-gap-days"
              type="number"
              min={1}
              max={14}
              value={draft.followUpGapDays}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  followUpGapDays: Math.min(14, Math.max(1, Number(e.target.value) || 1)),
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 tabular-nums"
            />
          </div>
          <p className="md:col-span-2 text-xs text-slate-500">
            Autonomous cadence: sends Day 1 campaign #1 only → if no reply after the gap above, sends 1 next-day retry pitch → if still no reply, marks lead <strong>No Response</strong> and stops outreach.
          </p>
        </div>

        <div className="divide-y divide-slate-100 border-t border-slate-100 pt-2">
          <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
            <div>
              <p className="text-sm font-medium text-slate-900">
                Include polite opt-out line in emails
              </p>
              <p className="text-xs text-slate-500">
                Adds a respectful one-line unsubscribe note to cold outreach drafts.
              </p>
            </div>
            <input
              type="checkbox"
              checked={draft.includeUnsubscribe}
              onChange={(e) =>
                setDraft({ ...draft, includeUnsubscribe: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-4 py-3">
            <div>
              <p className="text-sm font-medium text-slate-900">
                Respect recipient business hours
              </p>
              <p className="text-xs text-slate-500">
                Prioritizes weekday morning/afternoon windows when suggesting meetings.
              </p>
            </div>
            <input
              type="checkbox"
              checked={draft.businessHoursOnly}
              onChange={(e) =>
                setDraft({ ...draft, businessHoursOnly: e.target.checked })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
          </label>
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <span className="text-sm text-emerald-700">
          {savedNotice ? 'AI configuration & failover order saved.' : ''}
        </span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => handleSave(false)}
            className="whitespace-nowrap rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Save Settings
          </button>
          <button
            type="button"
            onClick={() => handleSave(true)}
            className="whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#1E40AF]"
          >
            Save &amp; Continue to Step 2
          </button>
        </div>
      </div>
    </div>
  );
}
