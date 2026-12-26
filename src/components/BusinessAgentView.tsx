import { useState } from 'react';
import { ExternalLink, Globe, Loader2, RotateCcw } from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  DEFAULT_BUSINESS_WEBSITE_URL,
  DEFAULT_KRITA_AGENT_PROFILE,
  DEFAULT_KRITA_BUSINESS_NOTES,
} from '../lib/defaultBusinessAgent';
import type { AiConfig, BusinessAgentProfile } from '../types';

interface BusinessAgentViewProps {
  token: string;
  aiConfig: AiConfig;
  profile: BusinessAgentProfile | null;
  businessNotes: string;
  onSaveProfile: (profile: BusinessAgentProfile, notes: string) => void;
  onContinueToTools: () => void;
  onAuthExpired: () => void;
}

const BANNER_IMAGE = '/src/assets/images/agent_studio_banner_1798105927891.jpg';

export function BusinessAgentView({
  token,
  aiConfig,
  profile,
  businessNotes,
  onSaveProfile,
  onContinueToTools,
  onAuthExpired,
}: BusinessAgentViewProps) {
  const [url, setUrl] = useState(profile?.websiteUrl || '');
  const [notes, setNotes] = useState(businessNotes);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [editablePrompt, setEditablePrompt] = useState(profile?.systemPrompt || '');
  const [editableEmailSubject, setEditableEmailSubject] = useState(
    profile?.emailTemplate.subject || ''
  );
  const [editableEmailBody, setEditableEmailBody] = useState(
    profile?.emailTemplate.body || ''
  );
  const [editableWhatsapp, setEditableWhatsapp] = useState(
    profile?.whatsappTemplate || ''
  );
  const [savedNotice, setSavedNotice] = useState(false);

  const handleAnalyze = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) {
      setError('Enter your business website URL to analyze.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ profile: BusinessAgentProfile }>(
        '/api/agent/analyze-website',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            url: url.trim(),
            businessNotes: notes.trim(),
            provider: aiConfig.provider,
            model: aiConfig.model,
            autoFailover: aiConfig.autoFailover,
            fallbackChain: aiConfig.fallbackChain,
            thinkingLevel: aiConfig.thinkingLevel,
            tone: aiConfig.tone,
            ctaGoal: aiConfig.ctaGoal,
          }),
        }
      );
      const next = res.profile;
      onSaveProfile(next, notes.trim());
      setEditablePrompt(next.systemPrompt || '');
      setEditableEmailSubject(next.emailTemplate?.subject || '');
      setEditableEmailBody(next.emailTemplate?.body || '');
      setEditableWhatsapp(next.whatsappTemplate || '');
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setError(apiErr.message || 'Could not analyze website. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveEdits = () => {
    if (!profile) return;
    onSaveProfile(
      {
        ...profile,
        systemPrompt: editablePrompt,
        emailTemplate: {
          subject: editableEmailSubject,
          body: editableEmailBody,
        },
        whatsappTemplate: editableWhatsapp,
      },
      notes.trim()
    );
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2500);
  };

  const handleResetDefault = () => {
    onSaveProfile(DEFAULT_KRITA_AGENT_PROFILE, DEFAULT_KRITA_BUSINESS_NOTES);
    setUrl(DEFAULT_BUSINESS_WEBSITE_URL);
    setNotes(DEFAULT_KRITA_BUSINESS_NOTES);
    setEditablePrompt(DEFAULT_KRITA_AGENT_PROFILE.systemPrompt);
    setEditableEmailSubject(DEFAULT_KRITA_AGENT_PROFILE.emailTemplate.subject);
    setEditableEmailBody(DEFAULT_KRITA_AGENT_PROFILE.emailTemplate.body);
    setEditableWhatsapp(DEFAULT_KRITA_AGENT_PROFILE.whatsappTemplate);
    setError(null);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2500);
  };

  const isDefaultSite =
    (profile?.websiteUrl || '').replace(/\/+$/, '').toLowerCase() ===
    DEFAULT_BUSINESS_WEBSITE_URL.toLowerCase();

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <p className="text-sm font-medium text-[#1D4ED8]">Step 2 of 3</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Build an AI Agent for My Business
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
          Pre-configured by default using{' '}
          <a
            href={DEFAULT_BUSINESS_WEBSITE_URL}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-[#1D4ED8] hover:underline"
          >
            kritatechnosolutions.com
          </a>
          . To build an agent for another business, replace the website URL below and
          click <span className="font-medium text-slate-900">Analyze &amp; Switch Website</span>.
        </p>
      </div>

      {/* Analyzer Form */}
      <section className="grid grid-cols-1 items-stretch overflow-hidden rounded-xl border border-slate-200 bg-white lg:grid-cols-12">
        <form onSubmit={handleAnalyze} className="space-y-4 p-6 lg:col-span-7">
          <div>
            <label
              htmlFor="business-url"
              className="block text-sm font-medium text-slate-900"
            >
              Business website URL
            </label>
            <input
              id="business-url"
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://yourcompany.com"
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
            />
          </div>

          <div>
            <label
              htmlFor="business-notes"
              className="block text-sm font-medium text-slate-900"
            >
              Optional positioning notes
            </label>
            <textarea
              id="business-notes"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Highlight priority offers, target industries, geographies, or deals you want to close most."
              className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
            />
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
            >
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-60"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Analyzing Website…
                </>
              ) : (
                <>
                  <Globe className="h-4 w-4" />
                  {profile ? 'Analyze & Switch Website' : 'Analyze Website & Build Agent'}
                </>
              )}
            </button>
            {!isDefaultSite && (
              <button
                type="button"
                onClick={handleResetDefault}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset to Default (Krita)
              </button>
            )}
            {profile && (
              <button
                type="button"
                onClick={onContinueToTools}
                className="whitespace-nowrap rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Continue to Step 3
              </button>
            )}
          </div>
        </form>

        <div className="hidden min-h-[240px] border-l border-slate-100 bg-slate-100 lg:col-span-5 lg:block">
          {!imageFailed ? (
            <img
              src={BANNER_IMAGE}
              alt="Frosted architectural glass and ceramic geometric forms"
              referrerPolicy="no-referrer"
              onError={() => setImageFailed(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-slate-100 to-blue-50 p-6 text-center text-sm text-slate-500">
              Website Knowledge Extraction
            </div>
          )}
        </div>
      </section>

      {/* Generated Business Agent Profile */}
      {profile && (
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-col justify-between gap-2 border-b border-slate-100 pb-4 sm:flex-row sm:items-start">
              <div>
                <h2 className="text-xl font-bold text-slate-900">
                  {profile.companyName}
                </h2>
                <p className="mt-1 text-sm text-slate-600">{profile.tagline}</p>
              </div>
              <div className="text-xs text-slate-500">
                <span>{profile.industry}</span>
                <span aria-hidden="true"> · </span>
                <a
                  href={profile.websiteUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[#1D4ED8] hover:underline"
                >
                  Website
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>

            <p className="mt-4 text-sm leading-relaxed text-slate-700">
              {profile.summary}
            </p>
            {profile.servedBy && (
              <p className="mt-3 text-xs text-slate-500">
                Analyzed by {profile.servedBy.provider} ({profile.servedBy.model})
                {profile.servedBy.failovers.length > 0
                  ? ` · Failover from ${profile.servedBy.failovers
                      .map((f) => `${f.provider}/${f.model}`)
                      .join(', ')}`
                  : ''}
              </p>
            )}

            <div className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Services &amp; Products
                </h3>
                <ul className="mt-2 space-y-1.5 text-sm text-slate-600">
                  {(profile.services || []).map((item) => (
                    <li key={item}>— {item}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Target Audience
                </h3>
                <ul className="mt-2 space-y-1.5 text-sm text-slate-600">
                  {(profile.targetAudience || []).map((item) => (
                    <li key={item}>— {item}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Pain Points Solved
                </h3>
                <ul className="mt-2 space-y-1.5 text-sm text-slate-600">
                  {(profile.painPoints || []).map((item) => (
                    <li key={item}>— {item}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Value Propositions
                </h3>
                <ul className="mt-2 space-y-1.5 text-sm text-slate-600">
                  {(profile.valuePropositions || []).map((item) => (
                    <li key={item}>— {item}</li>
                  ))}
                </ul>
              </div>
            </div>

            {profile.pricingModel && (
              <p className="mt-6 border-t border-slate-100 pt-4 text-sm text-slate-600">
                <span className="font-medium text-slate-900">Pricing model: </span>
                {profile.pricingModel}
              </p>
            )}
          </section>

          <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h3 className="text-base font-semibold text-slate-900">
                Discovery Questions
              </h3>
              <ol className="mt-3 space-y-2.5 text-sm leading-relaxed text-slate-700">
                {(profile.discoveryQuestions || []).map((q, i) => (
                  <li key={q}>
                    <span className="font-mono text-xs text-slate-400">
                      0{i + 1}.{' '}
                    </span>
                    {q}
                  </li>
                ))}
              </ol>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h3 className="text-base font-semibold text-slate-900">
                Objection Handling
              </h3>
              <div className="mt-3 divide-y divide-slate-100">
                {(profile.objectionHandlers || []).map((item) => (
                  <div key={item.objection} className="py-3 first:pt-0 last:pb-0">
                    <p className="text-sm font-medium text-slate-900">
                      “{item.objection}”
                    </p>
                    <p className="mt-1 text-sm leading-relaxed text-slate-600">
                      {item.response}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* Editable System Prompt & Outreach Templates */}
          <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Agent Prompt &amp; Default Outreach Templates
              </h3>
              <p className="mt-1 text-sm text-slate-600">
                Fine-tune the persona instructions and starter templates before
                launching campaigns.
              </p>
            </div>

            <div>
              <label
                htmlFor="agent-prompt"
                className="block text-sm font-medium text-slate-800"
              >
                Agent system instructions
              </label>
              <textarea
                id="agent-prompt"
                rows={4}
                value={editablePrompt}
                onChange={(e) => setEditablePrompt(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900"
              />
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="space-y-3">
                <label
                  htmlFor="email-subject-template"
                  className="block text-sm font-medium text-slate-800"
                >
                  Starter email subject
                </label>
                <input
                  id="email-subject-template"
                  type="text"
                  value={editableEmailSubject}
                  onChange={(e) => setEditableEmailSubject(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900"
                />
                <label
                  htmlFor="email-body-template"
                  className="block text-sm font-medium text-slate-800"
                >
                  Starter email body
                </label>
                <textarea
                  id="email-body-template"
                  rows={6}
                  value={editableEmailBody}
                  onChange={(e) => setEditableEmailBody(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900"
                />
              </div>

              <div className="space-y-3">
                <label
                  htmlFor="wa-template"
                  className="block text-sm font-medium text-slate-800"
                >
                  Starter WhatsApp follow-up
                </label>
                <textarea
                  id="wa-template"
                  rows={8}
                  value={editableWhatsapp}
                  onChange={(e) => setEditableWhatsapp(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm leading-relaxed text-slate-900"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4">
              <span className="text-sm text-emerald-700">
                {savedNotice ? 'Agent profile updated.' : ''}
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleSaveEdits}
                  className="whitespace-nowrap rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Save Edits
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleSaveEdits();
                    onContinueToTools();
                  }}
                  className="whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E40AF]"
                >
                  Continue to Step 3
                </button>
              </div>
            </div>
          </section>

          {profile.sources && profile.sources.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white p-6">
              <h3 className="text-sm font-semibold text-slate-900">
                Analyzed web sources
              </h3>
              <ul className="mt-2.5 space-y-1.5 text-sm">
                {profile.sources.map((src) => (
                  <li key={src.url} className="truncate">
                    <a
                      href={src.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[#1D4ED8] hover:underline"
                    >
                      {src.title || src.url}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
