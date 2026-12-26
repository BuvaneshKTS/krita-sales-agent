import { useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  Info,
  Loader2,
  Mail,
  MessageSquare,
  Search,
  Video,
  Webhook,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { IntegrationsStatus, ToolConfig, WebhookDeliveryLog } from '../types';

interface ToolConfigViewProps {
  token: string;
  userEmail: string;
  config: ToolConfig;
  status: IntegrationsStatus | null;
  webhookLogs: WebhookDeliveryLog[];
  onWebhookLog: (entry: WebhookDeliveryLog) => void;
  onRefreshStatus: () => Promise<void>;
  onSave: (next: ToolConfig, finishOnboarding?: boolean) => void;
  onCreateInstantMeet: () => Promise<void>;
  onAuthExpired: () => void;
}

export function ToolConfigView({
  token,
  userEmail,
  config,
  status,
  webhookLogs,
  onWebhookLog,
  onRefreshStatus,
  onSave,
  onCreateInstantMeet,
  onAuthExpired,
}: ToolConfigViewProps) {
  const [draft, setDraft] = useState<ToolConfig>(config);
  const [smtpFeedback, setSmtpFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [waFeedback, setWaFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [webhookFeedback, setWebhookFeedback] = useState<{ ok: boolean; message: string } | null>(
    null
  );
  const [testingSmtp, setTestingSmtp] = useState(false);
  const [testingWa, setTestingWa] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [creatingMeet, setCreatingMeet] = useState(false);
  const [meetFeedback, setMeetFeedback] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const handleVerifySmtp = async () => {
    setTestingSmtp(true);
    setSmtpFeedback(null);
    try {
      const res = await apiRequest<{ message: string }>('/api/smtp/verify', token, {
        method: 'POST',
        body: JSON.stringify({
          host: draft.smtp.host.trim(),
          port: Number(draft.smtp.port) || 465,
          user: draft.smtp.user.trim(),
        }),
      });
      setSmtpFeedback({ ok: true, message: res.message });
      setDraft((prev) => ({
        ...prev,
        smtp: { ...prev.smtp, lastVerifiedAt: new Date().toISOString() },
      }));
      await onRefreshStatus();
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setSmtpFeedback({ ok: false, message: apiErr.message || 'SMTP check failed.' });
    } finally {
      setTestingSmtp(false);
    }
  };

  const handleVerifyWhatsApp = async () => {
    setTestingWa(true);
    setWaFeedback(null);
    try {
      const res = await apiRequest<{ displayPhoneNumber?: string; verifiedName?: string }>(
        '/api/whatsapp/verify',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            phoneNumberId: draft.whatsapp.phoneNumberId.trim(),
          }),
        }
      );
      setWaFeedback({
        ok: true,
        message: `Connected ${res.verifiedName || 'WhatsApp Business'} (${res.displayPhoneNumber || 'Verified'}).`,
      });
      setDraft((prev) => ({
        ...prev,
        whatsapp: { ...prev.whatsapp, lastVerifiedAt: new Date().toISOString() },
      }));
      await onRefreshStatus();
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setWaFeedback({ ok: false, message: apiErr.message || 'WhatsApp check failed.' });
    } finally {
      setTestingWa(false);
    }
  };

  const handleTestWebhook = async () => {
    if (!draft.webhook.url.trim()) {
      setWebhookFeedback({
        ok: false,
        message: 'Enter your CRM webhook URL first (HubSpot, Zapier, Make, n8n, or custom API).',
      });
      return;
    }
    setTestingWebhook(true);
    setWebhookFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; httpStatus?: number }>(
        '/api/webhooks/test',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            url: draft.webhook.url.trim(),
            crmLabel: draft.webhook.crmLabel.trim() || 'CRM Webhook',
            customHeaderName: draft.webhook.customHeaderName.trim(),
            customHeaderValue: draft.webhook.customHeaderValue.trim(),
            payload: {
              sample: true,
              message: 'Test connectivity ping from Sales Agent',
            },
          }),
        }
      );
      const testedAt = new Date().toISOString();
      setDraft((prev) => ({
        ...prev,
        webhook: { ...prev.webhook, lastTestedAt: testedAt },
      }));
      onWebhookLog({
        id: crypto.randomUUID(),
        event: 'webhook.test',
        url: draft.webhook.url.trim(),
        status: 'success',
        httpStatus: res.httpStatus,
        deliveredAt: testedAt,
      });
      setWebhookFeedback({
        ok: true,
        message: `Test webhook delivered (HTTP ${res.httpStatus || 200}).`,
      });
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      onWebhookLog({
        id: crypto.randomUUID(),
        event: 'webhook.test',
        url: draft.webhook.url.trim(),
        status: 'failed',
        errorMessage: apiErr.message || 'Webhook delivery failed',
        deliveredAt: new Date().toISOString(),
      });
      setWebhookFeedback({
        ok: false,
        message: apiErr.message || 'Webhook delivery failed.',
      });
    } finally {
      setTestingWebhook(false);
    }
  };

  const handleTestMeet = async () => {
    setCreatingMeet(true);
    setMeetFeedback(null);
    try {
      await onCreateInstantMeet();
      setMeetFeedback('Google Meet link created and saved under Meetings & Meet.');
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setMeetFeedback(apiErr.message || 'Unable to create Google Meet link.');
    } finally {
      setCreatingMeet(false);
    }
  };

  const handleSave = (finish: boolean) => {
    onSave({ ...draft, completed: true }, finish);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 2500);
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-slate-200 pb-5">
        <p className="text-sm font-medium text-[#1D4ED8]">Step 3 of 3</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Tool &amp; CRM Configuration
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
          Connect email, WhatsApp, scheduling, meeting links, lead discovery, and CRM
          webhooks so every lead and deal updates your sales stack automatically.
        </p>
      </div>

      {/* 1. Gmail SMTP */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <Mail className="mt-0.5 h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">Gmail SMTP</h2>
              <p className="text-sm text-slate-600">
                Automated outbound emails and follow-up sequences.
              </p>
            </div>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 text-sm font-medium ${
              status?.smtp.configured ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {status?.smtp.configured ? (
              <>
                <CheckCircle2 className="h-4 w-4" />
                Configured ({status.smtp.senderHint})
              </>
            ) : (
              <>
                <Info className="h-4 w-4" />
                Needs server secrets
              </>
            )}
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label htmlFor="smtp-sender" className="block text-sm font-medium text-slate-800">
              Sender display name
            </label>
            <input
              id="smtp-sender"
              type="text"
              value={draft.smtp.senderName}
              onChange={(e) =>
                setDraft({ ...draft, smtp: { ...draft.smtp, senderName: e.target.value } })
              }
              placeholder="Alex from Acme"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="smtp-reply" className="block text-sm font-medium text-slate-800">
              Reply-to email
            </label>
            <input
              id="smtp-reply"
              type="email"
              value={draft.smtp.replyTo}
              onChange={(e) =>
                setDraft({ ...draft, smtp: { ...draft.smtp, replyTo: e.target.value } })
              }
              placeholder={userEmail}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="smtp-limit" className="block text-sm font-medium text-slate-800">
              Daily send limit
            </label>
            <input
              id="smtp-limit"
              type="number"
              min={5}
              max={250}
              value={draft.smtp.dailyLimit}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  smtp: {
                    ...draft.smtp,
                    dailyLimit: Math.min(250, Math.max(5, Number(e.target.value) || 20)),
                  },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="smtp-sig" className="block text-sm font-medium text-slate-800">
              Email signature
            </label>
            <textarea
              id="smtp-sig"
              rows={2}
              value={draft.smtp.signature}
              onChange={(e) =>
                setDraft({ ...draft, smtp: { ...draft.smtp, signature: e.target.value } })
              }
              placeholder="Best regards, Alex · Business Development"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center">
          <p className="text-xs leading-relaxed text-slate-600">
            Host:{' '}
            <span className="font-mono text-slate-800">
              {draft.smtp.host || status?.smtp.host || 'smtp.gmail.com'}:
              {draft.smtp.port || status?.smtp.port || 465}
            </span>
            . Set <span className="font-mono text-slate-900">GMAIL_SMTP_APP_PASSWORD</span> in{' '}
            <span className="font-medium text-slate-900">Settings &gt; Secrets</span>.
          </p>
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

        {smtpFeedback && (
          <p className={`mt-3 text-sm ${smtpFeedback.ok ? 'text-emerald-700' : 'text-amber-800'}`}>
            {smtpFeedback.message}
          </p>
        )}
      </section>

      {/* 2. Meta WhatsApp Cloud API */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <MessageSquare className="mt-0.5 h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">Meta WhatsApp API</h2>
              <p className="text-sm text-slate-600">
                Direct WhatsApp outreach and conversational follow-ups.
              </p>
            </div>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 text-sm font-medium ${
              status?.whatsapp.configured ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {status?.whatsapp.configured ? (
              <>
                <CheckCircle2 className="h-4 w-4" />
                Connected ({status.whatsapp.phoneNumberIdHint})
              </>
            ) : (
              <>
                <Info className="h-4 w-4" />
                Needs server secrets
              </>
            )}
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="wa-display" className="block text-sm font-medium text-slate-800">
              WhatsApp business display name
            </label>
            <input
              id="wa-display"
              type="text"
              value={draft.whatsapp.businessDisplayName}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  whatsapp: { ...draft.whatsapp, businessDisplayName: e.target.value },
                })
              }
              placeholder="Acme Sales Team"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="wa-template-name" className="block text-sm font-medium text-slate-800">
              Approved template name
            </label>
            <input
              id="wa-template-name"
              type="text"
              value={draft.whatsapp.defaultTemplateName}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  whatsapp: { ...draft.whatsapp, defaultTemplateName: e.target.value },
                })
              }
              placeholder="sales_intro_followup"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center">
          <p className="text-xs leading-relaxed text-slate-600">
            Set <span className="font-mono text-slate-900">WHATSAPP_ACCESS_TOKEN</span> and{' '}
            <span className="font-mono text-slate-900">WHATSAPP_PHONE_NUMBER_ID</span> in{' '}
            <span className="font-medium text-slate-900">Settings &gt; Secrets</span>.
          </p>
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

        {waFeedback && (
          <p className={`mt-3 text-sm ${waFeedback.ok ? 'text-emerald-700' : 'text-amber-800'}`}>
            {waFeedback.message}
          </p>
        )}
      </section>

      {/* 3. Google Calendar & 4. Google Meet */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-start gap-3">
              <Calendar className="mt-0.5 h-5 w-5 text-slate-700" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">Google Calendar</h2>
                <p className="text-sm text-slate-600">Availability &amp; scheduling</p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
              Connected
            </span>
          </div>

          <div className="mt-4 space-y-4">
            <div>
              <label htmlFor="cal-duration" className="block text-sm font-medium text-slate-800">
                Default meeting length (minutes)
              </label>
              <select
                id="cal-duration"
                value={draft.calendar.defaultDurationMinutes}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    calendar: {
                      ...draft.calendar,
                      defaultDurationMinutes: Number(e.target.value),
                    },
                  })
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              >
                <option value={15}>15 minutes</option>
                <option value={30}>30 minutes</option>
                <option value={45}>45 minutes</option>
                <option value={60}>60 minutes</option>
              </select>
            </div>
            <div>
              <label htmlFor="cal-tz" className="block text-sm font-medium text-slate-800">
                Scheduling time zone
              </label>
              <input
                id="cal-tz"
                type="text"
                value={draft.calendar.timeZone}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    calendar: { ...draft.calendar, timeZone: e.target.value },
                  })
                }
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900"
              />
            </div>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex items-start gap-3">
              <Video className="mt-0.5 h-5 w-5 text-slate-700" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">Google Meet</h2>
                <p className="text-sm text-slate-600">Video links for sales calls</p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1.5 text-sm font-medium text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
              Connected
            </span>
          </div>

          <div className="mt-4 space-y-4">
            <label className="flex cursor-pointer items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-slate-900">
                  Attach Google Meet link automatically
                </p>
                <p className="text-xs text-slate-500">
                  Generates a unique Meet conference on every scheduled invite.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.meet.autoCreateLink}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    meet: { ...draft.meet, autoCreateLink: e.target.checked },
                  })
                }
                className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
              />
            </label>

            <button
              type="button"
              onClick={handleTestMeet}
              disabled={creatingMeet}
              className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
            >
              {creatingMeet && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Create Test Google Meet Link
            </button>

            {meetFeedback && (
              <p className="text-xs leading-relaxed text-slate-600">{meetFeedback}</p>
            )}
          </div>
        </section>
      </div>

      {/* 5. Google Search Lead Generation */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <Search className="mt-0.5 h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Google Search / Lead Generation
              </h2>
              <p className="text-sm text-slate-600">
                Discover real business prospects with live web grounding and automatic AI
                failover.
              </p>
            </div>
          </div>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 text-sm font-medium ${
              status?.gemini.configured ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {status?.gemini.configured ? (
              <>
                <CheckCircle2 className="h-4 w-4" />
                Live Search ready
              </>
            ) : (
              <>
                <Info className="h-4 w-4" />
                Uses configured fallback AI
              </>
            )}
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="lead-region" className="block text-sm font-medium text-slate-800">
              Default target region
            </label>
            <input
              id="lead-region"
              type="text"
              value={draft.leadSearch.defaultRegion}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  leadSearch: { ...draft.leadSearch, defaultRegion: e.target.value },
                })
              }
              placeholder="United States"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="lead-count" className="block text-sm font-medium text-slate-800">
              Leads per search
            </label>
            <input
              id="lead-count"
              type="number"
              min={3}
              max={12}
              value={draft.leadSearch.leadsPerSearch}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  leadSearch: {
                    ...draft.leadSearch,
                    leadsPerSearch: Math.min(12, Math.max(3, Number(e.target.value) || 6)),
                  },
                })
              }
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 tabular-nums"
            />
          </div>
        </div>
      </section>

      {/* 6. CRM Webhook Integration */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <Webhook className="mt-0.5 h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                CRM Webhook Integration
              </h2>
              <p className="text-sm text-slate-600">
                Push leads, outreach activity, agent profiles, and booked meetings to
                HubSpot, Salesforce, Zoho, Zapier, Make, or n8n.
              </p>
            </div>
          </div>
          <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
            <input
              type="checkbox"
              checked={draft.webhook.enabled}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  webhook: { ...draft.webhook, enabled: e.target.checked },
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
            Enabled
          </label>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="md:col-span-2">
            <label htmlFor="webhook-url" className="block text-sm font-medium text-slate-800">
              Webhook endpoint URL
            </label>
            <input
              id="webhook-url"
              type="url"
              value={draft.webhook.url}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  webhook: { ...draft.webhook, url: e.target.value },
                })
              }
              placeholder="https://hooks.zapier.com/hooks/catch/..."
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="webhook-crm" className="block text-sm font-medium text-slate-800">
              CRM label
            </label>
            <input
              id="webhook-crm"
              type="text"
              value={draft.webhook.crmLabel}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  webhook: { ...draft.webhook, crmLabel: e.target.value },
                })
              }
              placeholder="HubSpot / Zapier"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="webhook-hname" className="block text-sm font-medium text-slate-800">
              Optional header name
            </label>
            <input
              id="webhook-hname"
              type="text"
              value={draft.webhook.customHeaderName}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  webhook: { ...draft.webhook, customHeaderName: e.target.value },
                })
              }
              placeholder="X-CRM-Source"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="webhook-hval" className="block text-sm font-medium text-slate-800">
              Optional header value
            </label>
            <input
              id="webhook-hval"
              type="text"
              value={draft.webhook.customHeaderValue}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  webhook: { ...draft.webhook, customHeaderValue: e.target.value },
                })
              }
              placeholder="sales-agent-production"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
        </div>

        <div className="mt-5 border-t border-slate-100 pt-4">
          <p className="text-sm font-medium text-slate-800">Events to send automatically</p>
          <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              { key: 'agentProfileCreated' as const, label: 'agent.profile_created — Business analyzed' },
              { key: 'leadDiscovered' as const, label: 'lead.discovered — Leads found or added' },
              { key: 'outreachSent' as const, label: 'outreach.sent — Email or WhatsApp sent' },
              { key: 'meetingScheduled' as const, label: 'meeting.scheduled — Calendar call booked' },
            ].map((ev) => (
              <label key={ev.key} className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={draft.webhook.events[ev.key]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      webhook: {
                        ...draft.webhook,
                        events: {
                          ...draft.webhook.events,
                          [ev.key]: e.target.checked,
                        },
                      },
                    })
                  }
                  className="h-3.5 w-3.5 rounded border-slate-300 text-[#1D4ED8]"
                />
                <span>{ev.label}</span>
              </label>
            ))}
          </div>
        </div>

        <div className="mt-5 flex flex-col justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 sm:flex-row sm:items-center">
          <p className="text-xs leading-relaxed text-slate-600">
            HMAC-SHA256 signing:{' '}
            <span className="font-medium text-slate-900">
              {status?.webhookSigningConfigured
                ? 'Active via CRM_WEBHOOK_SECRET'
                : 'Optional — add CRM_WEBHOOK_SECRET in Settings > Secrets'}
            </span>
          </p>
          <button
            type="button"
            onClick={handleTestWebhook}
            disabled={testingWebhook || !draft.webhook.url.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            {testingWebhook && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Send Test Webhook
          </button>
        </div>

        {webhookFeedback && (
          <p
            className={`mt-3 text-sm ${
              webhookFeedback.ok ? 'text-emerald-700' : 'text-red-700'
            }`}
          >
            {webhookFeedback.message}
          </p>
        )}

        {webhookLogs.length > 0 && (
          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="text-xs font-semibold text-slate-700">Recent webhook deliveries</h3>
            <ul className="mt-2 divide-y divide-slate-100 text-xs">
              {webhookLogs.slice(0, 6).map((log) => (
                <li
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <span className="font-mono text-slate-800">
                    {log.event}
                    {log.httpStatus ? ` · HTTP ${log.httpStatus}` : ''}
                  </span>
                  <span className="flex items-center gap-3">
                    <span
                      className={
                        log.status === 'success' ? 'text-emerald-700' : 'text-red-700'
                      }
                    >
                      {log.status === 'success' ? 'Delivered' : log.errorMessage || 'Failed'}
                    </span>
                    <span className="font-mono text-slate-400 tabular-nums">
                      {new Date(log.deliveredAt).toLocaleTimeString()}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <span className="text-sm text-emerald-700">
          {savedNotice ? 'Tool & CRM webhook settings saved.' : ''}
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
            Complete Onboarding &amp; Launch Agent
          </button>
        </div>
      </div>
    </div>
  );
}
