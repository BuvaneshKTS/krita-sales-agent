import { useEffect, useState } from 'react';
import { Copy, Loader2, Mail, MessageSquare, Send, Sparkles } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  AiConfig,
  BusinessAgentProfile,
  InstantMeetSpace,
  IntegrationsStatus,
  Lead,
  OutreachLogEntry,
  ToolConfig,
} from '../types';
import { ConfirmModal } from './ConfirmModal';

interface OutreachViewProps {
  token: string;
  aiConfig: AiConfig;
  toolConfig: ToolConfig;
  businessAgent: BusinessAgentProfile | null;
  leads: Lead[];
  selectedLeadId: string | null;
  meetSpaces: InstantMeetSpace[];
  outreachLog: OutreachLogEntry[];
  status: IntegrationsStatus | null;
  onLogEntry: (entry: OutreachLogEntry) => void;
  onUpdateLeadStatus: (leadId: string, nextStatus: Lead['status']) => void;
  onAuthExpired: () => void;
  testMode?: boolean;
  testEmail?: string;
  testPhone?: string;
}

export function OutreachView({
  token,
  aiConfig,
  toolConfig,
  businessAgent,
  leads,
  selectedLeadId,
  meetSpaces,
  outreachLog,
  status,
  onLogEntry,
  onUpdateLeadStatus,
  onAuthExpired,
  testMode = false,
  testEmail = 'developer.kritatechnosolutions@gmail.com',
  testPhone = '+918072454199',
}: OutreachViewProps) {
  const [leadId, setLeadId] = useState(selectedLeadId || leads[0]?.id || '');
  const [channel, setChannel] = useState<'email' | 'whatsapp'>('email');
  const [followUpStep, setFollowUpStep] = useState(1);
  const [recipient, setRecipient] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [includeMeetLink, setIncludeMeetLink] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const selectedLead = leads.find((l) => l.id === leadId) || null;
  const latestMeetUri = meetSpaces[0]?.meetingUri || '';

  useEffect(() => {
    if (selectedLeadId) {
      setLeadId(selectedLeadId);
    }
  }, [selectedLeadId]);

  useEffect(() => {
    if (!selectedLead) return;
    setRecipient(
      channel === 'email'
        ? selectedLead.contactEmail || ''
        : selectedLead.whatsappNumber || selectedLead.phone || ''
    );
  }, [selectedLead, channel]);

  const handleDraft = async () => {
    if (!selectedLead) {
      setFeedback({ ok: false, message: 'Select a lead first to generate a tailored draft.' });
      return;
    }
    setDrafting(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        subject: string;
        body: string;
        servedBy?: { provider: string; model: string; failovers: Array<{ provider: string; model: string; reason: string }> };
      }>(
        '/api/outreach/draft',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            channel,
            followUpStep,
            provider: aiConfig.provider,
            model: aiConfig.model,
            autoFailover: aiConfig.autoFailover,
            fallbackChain: aiConfig.fallbackChain,
            thinkingLevel: aiConfig.thinkingLevel,
            tone: aiConfig.tone,
            ctaGoal: aiConfig.ctaGoal,
            includeUnsubscribe: aiConfig.includeUnsubscribe,
            companyName: businessAgent?.companyName || 'Our team',
            businessSummary:
              businessAgent?.summary || 'B2B services and sales consulting.',
            systemPrompt: businessAgent?.systemPrompt,
            lead: {
              companyName: selectedLead.companyName,
              website: selectedLead.website,
              industry: selectedLead.industry,
              contactName: selectedLead.contactName,
              fitReason: selectedLead.fitReason,
              recommendedService: selectedLead.recommendedService,
              needsWebsite: selectedLead.needsWebsite,
            },
            meetingLink: includeMeetLink && latestMeetUri ? latestMeetUri : undefined,
          }),
        }
      );
      setSubject(res.subject || '');
      const sig =
        channel === 'email' && toolConfig.smtp.signature.trim()
          ? `\n\n${toolConfig.smtp.signature.trim()}`
          : '';
      setBody(`${res.body}${sig}`);
      if (res.servedBy) {
        const failoverNote =
          res.servedBy.failovers.length > 0
            ? ` (switched after ${res.servedBy.failovers.map((f) => `${f.provider}/${f.model}`).join(', ')})`
            : '';
        setFeedback({
          ok: true,
          message: `Drafted with ${res.servedBy.provider} (${res.servedBy.model})${failoverNote}.`,
        });
      }
      onUpdateLeadStatus(selectedLead.id, 'drafted');
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setFeedback({ ok: false, message: apiErr.message || 'Could not draft message.' });
    } finally {
      setDrafting(false);
    }
  };

  const handleConfirmSend = async () => {
    if ((!recipient.trim() && !testMode) || !body.trim()) return;
    const effectiveRecipient = testMode
      ? channel === 'email'
        ? testEmail.trim()
        : testPhone.trim()
      : recipient.trim();
    const rawSubject = subject.trim() || `Following up — ${businessAgent?.companyName || 'Hello'}`;
    const effectiveSubject = testMode && !rawSubject.startsWith('[TEST]') ? `[TEST] ${rawSubject}` : rawSubject;
    const effectiveBody = testMode
      ? channel === 'email'
        ? `[TEST MODE — Intended for: ${recipient.trim() || 'N/A'}]\n\n${body.trim()}`
        : `[TEST · ${selectedLead?.companyName || 'Lead'}] ${body.trim()}`
      : body.trim();

    setSending(true);
    setFeedback(null);
    try {
      if (channel === 'email') {
        await apiRequest('/api/smtp/send', token, {
          method: 'POST',
          body: JSON.stringify({
            to: effectiveRecipient,
            subject: effectiveSubject,
            body: effectiveBody,
            senderName: toolConfig.smtp.senderName || businessAgent?.companyName || 'Sales Agent',
            replyTo: toolConfig.smtp.replyTo.trim(),
            host: toolConfig.smtp.host.trim(),
            port: toolConfig.smtp.port,
            user: toolConfig.smtp.user.trim(),
          }),
        });
      } else {
        await apiRequest('/api/whatsapp/send', token, {
          method: 'POST',
          body: JSON.stringify({
            to: effectiveRecipient,
            body: effectiveBody,
            phoneNumberId: toolConfig.whatsapp.phoneNumberId.trim(),
          }),
        });
      }

      const entry: OutreachLogEntry = {
        id: crypto.randomUUID(),
        leadId: selectedLead?.id || '',
        leadCompany: `${selectedLead?.companyName || effectiveRecipient}${testMode ? ' (TEST)' : ''}`,
        channel,
        recipient: effectiveRecipient,
        subject: channel === 'email' ? effectiveSubject : '',
        body: effectiveBody,
        status: 'sent',
        isTest: testMode,
        sentAt: new Date().toISOString(),
      };
      onLogEntry(entry);
      if (selectedLead && !testMode) onUpdateLeadStatus(selectedLead.id, 'contacted');
      setFeedback({
        ok: true,
        message: `${testMode ? '[TEST MODE] ' : ''}${
          channel === 'email'
            ? `Email sent to ${effectiveRecipient}.`
            : `WhatsApp message sent to ${effectiveRecipient}.`
        }`,
      });
      setConfirmOpen(false);
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      onLogEntry({
        id: crypto.randomUUID(),
        leadId: selectedLead?.id || '',
        leadCompany: selectedLead?.companyName || recipient.trim(),
        channel,
        recipient: recipient.trim(),
        subject: channel === 'email' ? subject.trim() : '',
        body: body.trim(),
        status: 'failed',
        errorMessage: apiErr.message || 'Send failed',
        sentAt: new Date().toISOString(),
      });
      setFeedback({ ok: false, message: apiErr.message || 'Send failed.' });
      setConfirmOpen(false);
    } finally {
      setSending(false);
    }
  };

  const handleCopy = async () => {
    const text = channel === 'email' && subject ? `Subject: ${subject}\n\n${body}` : body;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const smtpReady = Boolean(
    status?.smtp.configured ||
      (status?.smtp.passwordConfigured && toolConfig.smtp.user.trim())
  );
  const waReady = Boolean(
    status?.whatsapp.configured ||
      (status?.whatsapp.tokenConfigured && /^\d{5,25}$/.test(toolConfig.whatsapp.phoneNumberId.trim()))
  );
  const channelReady = channel === 'email' ? smtpReady : waReady;

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Outreach &amp; Follow-ups
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Generate tailored emails and WhatsApp follow-ups using your business agent
          profile. You review and confirm every message before it is sent.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Composer */}
        <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setChannel('email')}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  channel === 'email'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Mail className="h-3.5 w-3.5" />
                Gmail SMTP
              </button>
              <button
                type="button"
                onClick={() => setChannel('whatsapp')}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  channel === 'whatsapp'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                WhatsApp API
              </button>
            </div>
            <span
              className={`text-xs font-medium ${
                channelReady ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {channelReady
                ? 'Live delivery ready'
                : channel === 'email'
                ? 'Set SMTP secrets to send live'
                : 'Set WhatsApp secrets to send live'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="outreach-lead" className="block text-sm font-medium text-slate-800">
                Select lead
              </label>
              <select
                id="outreach-lead"
                value={leadId}
                onChange={(e) => setLeadId(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {leads.length === 0 ? (
                  <option value="">No leads yet — add or search leads first</option>
                ) : (
                  leads.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.companyName}
                      {l.contactName ? ` — ${l.contactName}` : ''}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label htmlFor="followup-step" className="block text-sm font-medium text-slate-800">
                Follow-up #
              </label>
              <select
                id="followup-step"
                value={followUpStep}
                onChange={(e) => setFollowUpStep(Number(e.target.value))}
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                {[1, 2, 3, 4].map((step) => (
                  <option key={step} value={step}>
                    Touchpoint {step}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedLead && (selectedLead.needsWebsite || selectedLead.recommendedService) && (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-700">
              {selectedLead.needsWebsite ? (
                <>
                  <span className="font-semibold text-amber-800">Pitch focus:</span>{' '}
                  No website listed for {selectedLead.companyName} — AI drafts will pitch{' '}
                  <span className="font-medium text-slate-900">
                    {selectedLead.recommendedService || 'Website Development'}
                  </span>
                  .
                </>
              ) : (
                <>
                  <span className="font-semibold text-slate-800">Service category:</span>{' '}
                  {selectedLead.recommendedService}
                </>
              )}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            {latestMeetUri ? (
              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={includeMeetLink}
                  onChange={(e) => setIncludeMeetLink(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-[#1D4ED8]"
                />
                Include latest Google Meet link
              </label>
            ) : (
              <span className="text-xs text-slate-400">
                Create a Google Meet link in Meetings to embed it here.
              </span>
            )}
            <button
              type="button"
              onClick={handleDraft}
              disabled={drafting || !selectedLead}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {drafting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              {drafting ? 'Drafting…' : 'Generate AI Draft'}
            </button>
          </div>

          <div className="space-y-3 border-t border-slate-100 pt-4">
            <div>
              <label htmlFor="outreach-to" className="block text-sm font-medium text-slate-800">
                {channel === 'email' ? 'Recipient email' : 'Recipient WhatsApp (E.164)'}
              </label>
              <input
                id="outreach-to"
                type={channel === 'email' ? 'email' : 'text'}
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder={channel === 'email' ? 'alex@company.com' : '+14155550123'}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
              />
            </div>

            {channel === 'email' && (
              <div>
                <label htmlFor="outreach-subject" className="block text-sm font-medium text-slate-800">
                  Subject
                </label>
                <input
                  id="outreach-subject"
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder="Quick idea for your team"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2 text-sm text-slate-900"
                />
              </div>
            )}

            <div>
              <label htmlFor="outreach-body" className="block text-sm font-medium text-slate-800">
                Message
              </label>
              <textarea
                id="outreach-body"
                rows={7}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Click Generate AI Draft or write your message here…"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900"
              />
            </div>
          </div>

          {feedback && (
            <p
              className={`rounded-lg border px-3.5 py-2.5 text-sm ${
                feedback.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              {feedback.message}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={handleCopy}
              disabled={!body.trim()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Copy className="h-4 w-4" />
              {copied ? 'Copied' : 'Copy Draft'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={!recipient.trim() || !body.trim() || !channelReady}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E40AF] disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              Review &amp; Send
            </button>
          </div>
        </section>

        {/* Activity Log */}
        <section className="rounded-xl border border-slate-200 bg-white lg:col-span-5">
          <div className="border-b border-slate-100 px-6 py-4">
            <h2 className="text-base font-semibold text-slate-900">Outreach history</h2>
          </div>
          {outreachLog.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-slate-500">
              Sent emails and WhatsApp follow-ups will appear here.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {outreachLog.slice(0, 12).map((entry) => (
                <li key={entry.id} className="space-y-1 px-6 py-4">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-900">
                      {entry.leadCompany} · {entry.channel === 'email' ? 'Email' : 'WhatsApp'}
                    </span>
                    <span
                      className={
                        entry.status === 'sent' ? 'text-emerald-700' : 'text-red-700'
                      }
                    >
                      {entry.status === 'sent' ? 'Sent' : 'Failed'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">{entry.recipient}</p>
                  {entry.subject && (
                    <p className="text-xs font-medium text-slate-700">{entry.subject}</p>
                  )}
                  <p className="line-clamp-2 text-xs text-slate-600">{entry.body}</p>
                  {entry.errorMessage && (
                    <p className="text-xs text-red-700">{entry.errorMessage}</p>
                  )}
                  <p className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {new Date(entry.sentAt).toLocaleString()}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <ConfirmModal
        open={confirmOpen}
        title={channel === 'email' ? 'Send email via Gmail SMTP?' : 'Send WhatsApp message?'}
        description="Please verify the recipient and message details before dispatching."
        details={[
          { label: 'Channel', value: channel === 'email' ? 'Gmail SMTP' : 'Meta WhatsApp API' },
          { label: 'Recipient', value: recipient },
          ...(channel === 'email' ? [{ label: 'Subject', value: subject || '(No subject)' }] : []),
          { label: 'Message', value: body },
        ]}
        confirmLabel={channel === 'email' ? 'Send Email' : 'Send WhatsApp'}
        isLoading={sending}
        onConfirm={handleConfirmSend}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
