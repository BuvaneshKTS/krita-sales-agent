import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  Check,
  CheckCircle2,
  Copy,
  Edit3,
  ExternalLink,
  Globe,
  Loader2,
  Mail,
  MapPin,
  MessageSquare,
  Phone,
  Save,
  Send,
  Sparkles,
  Trash2,
  UserRound,
  Video,
  Webhook,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  classifyLead,
  ENRICHMENT_STATUS_LABELS,
  getLeadServiceOptions,
  safeExternalUrl,
} from '../lib/leadIntelligence';
import { AI_CREDIT_COSTS, checkToolLimit } from '../lib/usage';
import type {
  AiConfig,
  BusinessAgentProfile,
  CampaignActivityEntry,
  DailyToolLimits,
  DailyUsageRecord,
  Lead,
  LeadSocialLinks,
  LeadStatus,
  OutreachLogEntry,
  ToolConfig,
} from '../types';
import { ConfirmModal } from './ConfirmModal';

interface LeadDetailViewProps {
  token: string;
  lead: Lead;
  aiConfig: AiConfig;
  toolConfig: ToolConfig;
  businessAgent: BusinessAgentProfile | null;
  dailyLimits: DailyToolLimits;
  dailyUsage: DailyUsageRecord;
  outreachLog: OutreachLogEntry[];
  activityLog: CampaignActivityEntry[];
  latestMeetUrl?: string;
  onBack: () => void;
  onUpdateLead: (updated: Lead) => void;
  onDeleteLead: (leadId: string) => void;
  onConsumeAiCredits: (amount: number) => void;
  onDraftForLead: (lead: Lead) => void;
  onBookForLead: (lead: Lead) => void;
  onSendAdminSummary: (lead: Lead) => Promise<void>;
  onSyncLeadToCrm: (lead: Lead) => Promise<void>;
  onAuthExpired: () => void;
}

const STAGES: Array<{ id: LeadStatus; label: string; description: string }> = [
  { id: 'new', label: 'New', description: 'Discovered and ready for unique campaign' },
  { id: 'drafted', label: 'Drafted', description: 'Unique Gmail & WhatsApp copy prepared' },
  { id: 'contacted', label: 'Contacted', description: 'Outreach sent, reply check & Day 2 retry active' },
  { id: 'meeting-booked', label: 'Meeting booked', description: 'Scheduled on Google Meet' },
  { id: 'no-response', label: 'No response', description: 'Stopped after Day 2 retry or opt-out' },
];

const SOCIAL_FIELDS: Array<{ key: keyof LeadSocialLinks; label: string; placeholder: string }> = [
  { key: 'linkedin', label: 'LinkedIn', placeholder: 'https://linkedin.com/company/...' },
  { key: 'instagram', label: 'Instagram', placeholder: 'https://instagram.com/...' },
  { key: 'facebook', label: 'Facebook', placeholder: 'https://facebook.com/...' },
  { key: 'x', label: 'X / Twitter', placeholder: 'https://x.com/...' },
  { key: 'youtube', label: 'YouTube', placeholder: 'https://youtube.com/@...' },
  { key: 'github', label: 'GitHub', placeholder: 'https://github.com/...' },
];

export function LeadDetailView({
  token,
  lead,
  aiConfig,
  toolConfig,
  businessAgent,
  dailyLimits,
  dailyUsage,
  outreachLog,
  activityLog,
  latestMeetUrl,
  onBack,
  onUpdateLead,
  onDeleteLead,
  onConsumeAiCredits,
  onDraftForLead,
  onBookForLead,
  onSendAdminSummary,
  onSyncLeadToCrm,
  onAuthExpired,
}: LeadDetailViewProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Lead>(lead);
  const [secondaryEmailsInput, setSecondaryEmailsInput] = useState(
    (lead.secondaryEmails || []).join(', ')
  );
  const [generatingCampaign, setGeneratingCampaign] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [sendingSummary, setSendingSummary] = useState(false);
  const [syncingCrm, setSyncingCrm] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setDraft(lead);
    setSecondaryEmailsInput((lead.secondaryEmails || []).join(', '));
    setEditing(false);
  }, [lead.id, lead]);

  const currentStageIndex = STAGES.findIndex((s) => s.id === lead.status);
  const nextStage = currentStageIndex >= 0 && currentStageIndex < STAGES.length - 1
    ? STAGES[currentStageIndex + 1]
    : null;

  const leadOutreach = outreachLog.filter((item) => item.leadId === lead.id);
  const leadActivity = activityLog.filter((item) => item.leadId === lead.id);
  const webhookReady = Boolean(toolConfig.webhook.enabled && toolConfig.webhook.url.trim());

  const whatsappDigits = (lead.whatsappNumber || lead.phone || '').replace(/[^\d]/g, '');
  const waHref = whatsappDigits.length >= 7 ? `https://wa.me/${whatsappDigits}` : null;
  const websiteHref = safeExternalUrl(lead.website);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setCopiedKey(null);
    }
  };

  const handleSaveEdit = () => {
    const cleanedSocials: LeadSocialLinks = {};
    for (const field of SOCIAL_FIELDS) {
      const safe = safeExternalUrl(draft.socials?.[field.key]);
      if (safe) cleanedSocials[field.key] = safe;
    }
    const secondaryEmails = secondaryEmailsInput
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.includes('@'));

    const candidate: Lead = {
      ...draft,
      website: safeExternalUrl(draft.website) || '',
      secondaryEmails,
      socials: cleanedSocials,
      recommendedService: (draft.recommendedService || '').trim(),
      serviceCategoryReason: (draft.serviceCategoryReason || '').trim(),
    };
    const cls = classifyLead(candidate, businessAgent?.services);

    if (cls.isInvalid) {
      setNotice({
        ok: false,
        text: 'This lead now has no website and no contact details. Add at least one before saving.',
      });
      return;
    }

    onUpdateLead({
      ...candidate,
      enrichmentStatus: cls.enrichmentStatus,
      needsWebsite: cls.needsWebsite,
      recommendedService: cls.recommendedService,
      serviceCategoryReason: cls.serviceCategoryReason,
    });
    setEditing(false);
    setNotice({
      ok: true,
      text: cls.needsWebsite
        ? `Saved. No website listed, so pitch category is set to ${cls.recommendedService}.`
        : 'Lead contact details, service category, and social links saved.',
    });
  };

  const handleEnrichFromWebsite = async () => {
    if (!websiteHref) {
      setNotice({ ok: false, text: 'Add a valid website URL first to enrich contact details.' });
      return;
    }
    setEnriching(true);
    setNotice(null);
    try {
      const res = await apiRequest<{
        enriched: {
          website: string;
          contactEmail: string;
          secondaryEmails: string[];
          phone: string;
          whatsappNumber: string;
          socials: LeadSocialLinks;
          enrichmentStatus: Lead['enrichmentStatus'];
          needsWebsite: boolean;
          recommendedService: string;
          serviceCategoryReason: string;
          websiteCheckedAt: string;
          auditWeaknesses?: string[];
          auditSummary?: string;
        };
        foundCount: number;
        checkedPages: string[];
      }>('/api/leads/enrich', token, {
        method: 'POST',
        body: JSON.stringify({
          website: websiteHref,
          services: businessAgent?.services,
          lead: {
            companyName: lead.companyName,
            contactEmail: lead.contactEmail,
            secondaryEmails: lead.secondaryEmails,
            phone: lead.phone,
            whatsappNumber: lead.whatsappNumber,
            fitReason: lead.fitReason,
            recommendedService: lead.recommendedService,
            serviceCategoryReason: lead.serviceCategoryReason,
            socials: lead.socials,
          },
        }),
      });
      onUpdateLead({
        ...lead,
        website: res.enriched.website || lead.website,
        contactEmail: res.enriched.contactEmail,
        secondaryEmails: res.enriched.secondaryEmails,
        phone: res.enriched.phone,
        whatsappNumber: res.enriched.whatsappNumber,
        socials: res.enriched.socials,
        enrichmentStatus: res.enriched.enrichmentStatus,
        needsWebsite: res.enriched.needsWebsite,
        recommendedService: res.enriched.recommendedService,
        serviceCategoryReason: res.enriched.serviceCategoryReason,
        websiteCheckedAt: res.enriched.websiteCheckedAt,
        auditWeaknesses: res.enriched.auditWeaknesses,
        auditSummary: res.enriched.auditSummary,
      });
      setNotice({
        ok: true,
        text:
          res.foundCount > 0
            ? `Enriched ${res.foundCount} new contact/social field(s) from ${res.checkedPages.length} page(s).`
            : `Scanned ${res.checkedPages.length} page(s) — no additional public contact fields found.`,
      });
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setNotice({
        ok: false,
        text: apiErr.message || 'Could not enrich contact details from the website.',
      });
    } finally {
      setEnriching(false);
    }
  };

  const handleGenerateCampaign = async () => {
    const creditCheck = checkToolLimit(
      dailyUsage,
      dailyLimits,
      'aiCredits',
      AI_CREDIT_COSTS.uniqueCampaign
    );
    if (!creditCheck.allowed) {
      setNotice({ ok: false, text: creditCheck.message || 'Daily AI credit limit reached.' });
      return;
    }
    setGeneratingCampaign(true);
    setNotice(null);
    try {
      const res = await apiRequest<{
        campaignName: string;
        emailSubject: string;
        emailBody: string;
        whatsappBody: string;
      }>('/api/agent/unique-campaign', token, {
        method: 'POST',
        body: JSON.stringify({
          mode: lead.status === 'contacted' ? 'followup' : 'campaign',
          followUpStep: (lead.followUpCount || 0) + 1,
          companyName: businessAgent?.companyName || 'Our Team',
          businessSummary: businessAgent?.summary || '',
          systemPrompt: businessAgent?.systemPrompt,
          tone: aiConfig.tone,
          ctaGoal: aiConfig.ctaGoal,
          includeUnsubscribe: aiConfig.includeUnsubscribe,
          meetingLink: lead.meetingUrl || latestMeetUrl || '',
          lead: {
            companyName: lead.companyName,
            website: lead.website,
            industry: lead.industry,
            location: lead.location,
            contactName: lead.contactName,
            fitReason: lead.fitReason,
            recommendedService: lead.recommendedService || classification.recommendedService,
            needsWebsite: lead.needsWebsite ?? classification.needsWebsite,
            auditWeaknesses: lead.auditWeaknesses,
          },
          provider: aiConfig.provider,
          model: aiConfig.model,
          autoFailover: aiConfig.autoFailover,
          fallbackChain: aiConfig.fallbackChain,
          thinkingLevel: aiConfig.thinkingLevel,
        }),
      });
      onConsumeAiCredits(AI_CREDIT_COSTS.uniqueCampaign);
      onUpdateLead({
        ...lead,
        status: lead.status === 'new' ? 'drafted' : lead.status,
        campaignName: res.campaignName,
        campaignDraft: {
          emailSubject: res.emailSubject,
          emailBody: res.emailBody,
          whatsappBody: res.whatsappBody,
        },
      });
      setNotice({
        ok: true,
        text: `Generated unique campaign "${res.campaignName}" with Gmail & WhatsApp drafts.`,
      });
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setNotice({ ok: false, text: apiErr.message || 'Could not generate campaign.' });
    } finally {
      setGeneratingCampaign(false);
    }
  };

  const handleStageChange = (status: LeadStatus) => {
    onUpdateLead({ ...lead, status });
    setNotice({
      ok: true,
      text: `Lead moved to "${STAGES.find((s) => s.id === status)?.label || status}".`,
    });
  };

  const handleSendSummary = async () => {
    setSendingSummary(true);
    setNotice(null);
    try {
      await onSendAdminSummary(lead);
      setNotice({
        ok: true,
        text: 'Meeting summary sent to the configured admin email / WhatsApp.',
      });
    } catch (err: unknown) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to send admin summary.',
      });
    } finally {
      setSendingSummary(false);
    }
  };

  const handleSyncCrm = async () => {
    setSyncingCrm(true);
    setNotice(null);
    try {
      await onSyncLeadToCrm(lead);
      setNotice({
        ok: true,
        text: `Synced ${lead.companyName} to ${toolConfig.webhook.crmLabel || 'CRM webhook'}.`,
      });
    } catch (err: unknown) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'CRM webhook sync failed.',
      });
    } finally {
      setSyncingCrm(false);
    }
  };

  const classification = classifyLead(lead, businessAgent?.services);
  const serviceLabel = lead.recommendedService || classification.recommendedService;
  const serviceReason = lead.serviceCategoryReason || classification.serviceCategoryReason;
  const needsWebsite = lead.needsWebsite ?? classification.needsWebsite;
  const enrichmentStatus = lead.enrichmentStatus || classification.enrichmentStatus;

  const socialEntries = SOCIAL_FIELDS.map((f) => ({
    ...f,
    url: safeExternalUrl(lead.socials?.[f.key]),
  })).filter((item): item is { key: keyof LeadSocialLinks; label: string; placeholder: string; url: string } =>
    Boolean(item.url)
  );

  return (
    <div className="space-y-6">
      {/* Header & Back Navigation */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-end">
        <div className="space-y-2">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Lead Generation
          </button>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              {lead.companyName}
            </h1>
            <p className="mt-1 text-sm text-slate-600">
              {[lead.industry, lead.location].filter(Boolean).join(' · ') || 'Prospect record'}
              {lead.campaignName ? ` · Campaign: ${lead.campaignName}` : ''}
            </p>
          </div>
          {websiteHref && (
            <a
              href={websiteHref}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1D4ED8] hover:underline"
            >
              <Globe className="h-3.5 w-3.5" />
              {websiteHref}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {websiteHref && (
            <button
              type="button"
              onClick={() => void handleEnrichFromWebsite()}
              disabled={enriching}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {enriching ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Globe className="h-3.5 w-3.5 text-[#1D4ED8]" />
              )}
              {enriching ? 'Scanning Website…' : 'Enrich from Website'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditing((v) => !v)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Edit3 className="h-3.5 w-3.5" />
            {editing ? 'Cancel Edit' : 'Edit Details'}
          </button>
          <button
            type="button"
            onClick={() => void handleGenerateCampaign()}
            disabled={generatingCampaign}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {generatingCampaign ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#1D4ED8]" />
            )}
            {lead.campaignDraft ? 'Regenerate Campaign' : 'Build Unique Campaign'}
          </button>
          <button
            type="button"
            onClick={() => onDraftForLead(lead)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Mail className="h-3.5 w-3.5" />
            Outreach
          </button>
          <button
            type="button"
            onClick={() => onBookForLead(lead)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF]"
          >
            <Calendar className="h-3.5 w-3.5" />
            Schedule Google Meet
          </button>
        </div>
      </div>

      {notice && (
        <p
          className={`rounded-lg border px-4 py-2.5 text-sm ${
            notice.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {notice.text}
        </p>
      )}

      {/* Service Category & Qualification Summary */}
      <section
        className={`flex flex-col justify-between gap-3 rounded-xl border p-5 sm:flex-row sm:items-center ${
          needsWebsite
            ? 'border-amber-200 bg-amber-50/60'
            : 'border-slate-200 bg-white'
        }`}
      >
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            Service Category · {ENRICHMENT_STATUS_LABELS[enrichmentStatus]}
          </p>
          <p
            className={`text-base font-semibold ${
              needsWebsite ? 'text-amber-900' : 'text-slate-900'
            }`}
          >
            {needsWebsite ? `Pitch: ${serviceLabel} (No Website)` : serviceLabel}
          </p>
          <p className="text-xs text-slate-600">{serviceReason}</p>
        </div>
        <div className="text-left text-xs text-slate-500 sm:text-right">
          {lead.websiteCheckedAt ? (
            <p className="font-mono tabular-nums">
              Website checked {new Date(lead.websiteCheckedAt).toLocaleString()}
            </p>
          ) : websiteHref ? (
            <button
              type="button"
              onClick={() => void handleEnrichFromWebsite()}
              disabled={enriching}
              className="font-medium text-[#1D4ED8] hover:underline disabled:opacity-60"
            >
              Scan website for missing contacts
            </button>
          ) : (
            <p className="font-medium text-amber-800">Website Development opportunity</p>
          )}
        </div>
      </section>

      {/* Funnel Stepper */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Lead Progression Step</h2>
            <p className="text-xs text-slate-500">
              Click any step below or advance to move {lead.companyName} closer to conversion.
            </p>
          </div>
          {nextStage && (
            <button
              type="button"
              onClick={() => handleStageChange(nextStage.id)}
              className="whitespace-nowrap rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
            >
              Move to {nextStage.label}
            </button>
          )}
        </div>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {STAGES.map((stage, idx) => {
            const done = idx < currentStageIndex;
            const active = idx === currentStageIndex;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => handleStageChange(stage.id)}
                className={`rounded-lg border p-3.5 text-left transition-colors ${
                  active
                    ? 'border-[#1D4ED8] bg-blue-50/50'
                    : done
                    ? 'border-emerald-200 bg-emerald-50/40'
                    : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span
                    className={
                      active
                        ? 'text-[#1D4ED8]'
                        : done
                        ? 'text-emerald-700'
                        : 'text-slate-700'
                    }
                  >
                    {idx + 1}. {stage.label}
                  </span>
                  {done && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />}
                </div>
                <p className="mt-1 text-[11px] text-slate-500">{stage.description}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Editable Form OR View Cards */}
      {editing ? (
        <section className="space-y-5 rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Edit Contact Details &amp; Social Media Links
            </h2>
            <button
              type="button"
              onClick={handleSaveEdit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF]"
            >
              <Save className="h-3.5 w-3.5" />
              Save Changes
            </button>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">Contact name</label>
              <input
                type="text"
                value={draft.contactName}
                onChange={(e) => setDraft({ ...draft, contactName: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Contact role</label>
              <input
                type="text"
                value={draft.contactRole || ''}
                onChange={(e) => setDraft({ ...draft, contactRole: e.target.value })}
                placeholder="Founder / Director"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Primary email</label>
              <input
                type="email"
                value={draft.contactEmail}
                onChange={(e) => setDraft({ ...draft, contactEmail: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Secondary emails (comma-separated)
              </label>
              <input
                type="text"
                value={secondaryEmailsInput}
                onChange={(e) => setSecondaryEmailsInput(e.target.value)}
                placeholder="sales@company.com, info@company.com"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Phone number</label>
              <input
                type="text"
                value={draft.phone}
                onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                WhatsApp number (E.164)
              </label>
              <input
                type="text"
                value={draft.whatsappNumber || ''}
                onChange={(e) => setDraft({ ...draft, whatsappNumber: e.target.value })}
                placeholder="+919876543210"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">Website URL</label>
              <input
                type="url"
                value={draft.website}
                onChange={(e) => setDraft({ ...draft, website: e.target.value })}
                placeholder="https://company.com"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700">Full address</label>
              <input
                type="text"
                value={draft.address || ''}
                onChange={(e) => setDraft({ ...draft, address: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Service category to pitch
              </label>
              <select
                value={draft.recommendedService || ''}
                onChange={(e) => setDraft({ ...draft, recommendedService: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {getLeadServiceOptions(businessAgent?.services, draft.recommendedService).map(
                  (svc) => (
                    <option key={svc} value={svc}>
                      {svc}
                    </option>
                  )
                )}
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700">
                Service category rationale
              </label>
              <input
                type="text"
                value={draft.serviceCategoryReason || ''}
                onChange={(e) => setDraft({ ...draft, serviceCategoryReason: e.target.value })}
                placeholder="Why we are pitching this service to the lead"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="border-t border-slate-100 pt-4">
            <h3 className="text-sm font-semibold text-slate-900">Social Media Links</h3>
            <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {SOCIAL_FIELDS.map((field) => (
                <div key={field.key}>
                  <label className="block text-xs font-medium text-slate-700">{field.label}</label>
                  <input
                    type="url"
                    value={draft.socials?.[field.key] || ''}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        socials: { ...(draft.socials || {}), [field.key]: e.target.value },
                      })
                    }
                    placeholder={field.placeholder}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                  />
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Contact Details */}
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="border-b border-slate-100 pb-3 text-base font-semibold text-slate-900">
              Contact Details
            </h2>
            <dl className="mt-4 space-y-3.5 text-sm">
              <div className="flex items-start gap-3">
                <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                <div>
                  <dt className="text-xs text-slate-500">Decision maker</dt>
                  <dd className="font-medium text-slate-900">
                    {lead.contactName || 'Not publicly listed'}
                    {lead.contactRole ? ` · ${lead.contactRole}` : ''}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Mail className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                <div className="min-w-0 flex-1">
                  <dt className="text-xs text-slate-500">Email addresses</dt>
                  <dd className="space-y-1">
                    {lead.contactEmail ? (
                      <div className="flex items-center gap-2">
                        <a
                          href={`mailto:${lead.contactEmail}`}
                          className="truncate font-mono text-xs text-[#1D4ED8] hover:underline"
                        >
                          {lead.contactEmail}
                        </a>
                        <button
                          type="button"
                          onClick={() => void handleCopy('email', lead.contactEmail)}
                          className="text-slate-400 hover:text-slate-700"
                          aria-label="Copy primary email"
                        >
                          {copiedKey === 'email' ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs text-slate-500">No primary email listed</span>
                    )}
                    {(lead.secondaryEmails || []).map((email) => (
                      <p key={email} className="font-mono text-xs text-slate-600">
                        {email}
                      </p>
                    ))}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <Phone className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                <div>
                  <dt className="text-xs text-slate-500">Phone &amp; WhatsApp</dt>
                  <dd className="space-y-1 font-mono text-xs text-slate-900 tabular-nums">
                    <p>{lead.phone || 'No phone listed'}</p>
                    {lead.whatsappNumber && <p>WhatsApp: {lead.whatsappNumber}</p>}
                    {waHref && (
                      <a
                        href={waHref}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-sans text-xs font-medium text-emerald-700 hover:underline"
                      >
                        <MessageSquare className="h-3 w-3" />
                        Open in WhatsApp
                      </a>
                    )}
                  </dd>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                <div>
                  <dt className="text-xs text-slate-500">Location &amp; address</dt>
                  <dd className="text-xs leading-relaxed text-slate-800">
                    {lead.address || lead.location || 'Not listed'}
                  </dd>
                </div>
              </div>
            </dl>
          </section>

          {/* Social Media Links */}
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="border-b border-slate-100 pb-3 text-base font-semibold text-slate-900">
              Social Media Profiles
            </h2>
            {socialEntries.length === 0 ? (
              <div className="mt-4 space-y-2 text-xs text-slate-500">
                <p>No verified social media profiles collected for this lead yet.</p>
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="font-medium text-[#1D4ED8] hover:underline"
                >
                  Add social links manually
                </button>
              </div>
            ) : (
              <ul className="mt-4 divide-y divide-slate-100">
                {socialEntries.map((item) => (
                  <li
                    key={item.key}
                    className="flex items-center justify-between gap-3 py-2.5 text-sm"
                  >
                    <span className="font-medium text-slate-800">{item.label}</span>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-w-0 items-center gap-1 truncate font-mono text-xs text-[#1D4ED8] hover:underline"
                    >
                      <span className="truncate">
                        {item.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
                      </span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-5 border-t border-slate-100 pt-4">
              <p className="text-xs font-medium text-slate-500">Why this lead fits</p>
              <p className="mt-1 text-sm leading-relaxed text-slate-700">
                {lead.fitReason || 'No rationale recorded.'}
              </p>
            </div>
            {Array.isArray(lead.auditWeaknesses) && lead.auditWeaknesses.length > 0 && (
              <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50/70 p-3.5">
                <p className="text-xs font-semibold text-amber-900">
                  Website &amp; Digital Weaknesses Detected
                </p>
                {lead.auditSummary && (
                  <p className="mt-0.5 text-[11px] text-amber-800">{lead.auditSummary}</p>
                )}
                <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-amber-900">
                  {lead.auditWeaknesses.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Client Reply Mindset & Conversation Thread */}
      {(lead.lastReplySentiment || (lead.conversationLog && lead.conversationLog.length > 0)) && (
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Client Mindset &amp; Conversation Log
            </h2>
            {lead.lastReplySentiment && (
              <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-semibold capitalize text-[#1D4ED8]">
                Mindset: {lead.lastReplySentiment.replace('-', ' ')}
              </span>
            )}
          </div>
          {lead.lastReplySummary && (
            <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700">
              <strong>AI read:</strong> {lead.lastReplySummary}
              {lead.lastReplyAt && (
                <span className="ml-2 font-mono text-slate-500">
                  ({new Date(lead.lastReplyAt).toLocaleString()} · {lead.lastReplyChannel === 'whatsapp' ? 'WhatsApp' : 'Gmail'})
                </span>
              )}
            </p>
          )}
          {lead.conversationLog && lead.conversationLog.length > 0 && (
            <ul className="mt-4 space-y-2.5">
              {lead.conversationLog.map((msg) => (
                <li
                  key={msg.id}
                  className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                    msg.direction === 'inbound'
                      ? 'border-emerald-200 bg-emerald-50/60 text-emerald-950'
                      : 'border-slate-200 bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                    <span>
                      {msg.direction === 'inbound' ? 'Client reply' : 'Sent by agent'} ·{' '}
                      {msg.channel === 'whatsapp' ? 'WhatsApp' : 'Gmail'}
                      {msg.isTest ? ' (TEST)' : ''}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {new Date(msg.timestamp).toLocaleString()}
                    </span>
                  </div>
                  {msg.subject && (
                    <p className="mt-1 font-semibold text-slate-700">{msg.subject}</p>
                  )}
                  <p className="mt-1 whitespace-pre-wrap leading-relaxed">{msg.body}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Campaign Drafts & Meeting Details */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-base font-semibold text-slate-900">
              Unique Campaign Messages
            </h2>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              Touches: {lead.followUpCount || 0}
            </span>
          </div>
          {lead.campaignDraft ? (
            <div className="mt-4 space-y-4 text-xs">
              <div>
                <p className="font-semibold text-slate-700">
                  Gmail Subject: <span className="font-normal text-slate-900">{lead.campaignDraft.emailSubject}</span>
                </p>
                <p className="mt-1.5 whitespace-pre-wrap rounded-lg border border-slate-100 bg-slate-50 p-3 leading-relaxed text-slate-700">
                  {lead.campaignDraft.emailBody}
                </p>
              </div>
              <div>
                <p className="font-semibold text-slate-700">WhatsApp Copy</p>
                <p className="mt-1.5 whitespace-pre-wrap rounded-lg border border-slate-100 bg-slate-50 p-3 leading-relaxed text-slate-700">
                  {lead.campaignDraft.whatsappBody}
                </p>
              </div>
            </div>
          ) : (
            <div className="mt-4 space-y-3 text-sm text-slate-500">
              <p>No unique campaign generated for this lead yet.</p>
              <button
                type="button"
                onClick={() => void handleGenerateCampaign()}
                disabled={generatingCampaign}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                {generatingCampaign && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Generate Gmail &amp; WhatsApp Campaign
              </button>
            </div>
          )}
        </section>

        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="border-b border-slate-100 pb-3 text-base font-semibold text-slate-900">
            Next Actions &amp; Meeting Status
          </h2>
          {lead.meetingUrl ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-xs text-emerald-900">
              <p className="font-semibold">Google Meet Scheduled</p>
              {lead.meetingStartIso && (
                <p className="mt-0.5 font-mono tabular-nums">
                  {new Date(lead.meetingStartIso).toLocaleString()}
                </p>
              )}
              <a
                href={safeExternalUrl(lead.meetingUrl) || '#'}
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-flex items-center gap-1 font-medium text-[#1D4ED8] hover:underline"
              >
                <Video className="h-3.5 w-3.5" />
                Join Google Meet
              </a>
            </div>
          ) : (
            <p className="text-xs text-slate-600">
              No Google Meet call scheduled yet for {lead.companyName}.
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleSendSummary()}
              disabled={sendingSummary}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {sendingSummary ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Send Admin Summary
            </button>
            {webhookReady && (
              <button
                type="button"
                onClick={() => void handleSyncCrm()}
                disabled={syncingCrm}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                {syncingCrm ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Webhook className="h-3.5 w-3.5" />
                )}
                Sync to CRM
              </button>
            )}
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Lead
            </button>
          </div>
        </section>
      </div>

      {/* Outreach & Activity Timeline */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <h2 className="border-b border-slate-100 px-6 py-4 text-base font-semibold text-slate-900">
          Outreach &amp; Activity History
        </h2>
        {leadOutreach.length === 0 && leadActivity.length === 0 ? (
          <p className="px-6 py-8 text-center text-sm text-slate-500">
            No emails, WhatsApp messages, or autonomous actions logged for {lead.companyName}{' '}
            yet.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {leadOutreach.map((item) => (
              <li
                key={item.id}
                className="flex flex-col justify-between gap-2 px-6 py-3.5 sm:flex-row sm:items-center"
              >
                <div>
                  <p className="font-medium text-slate-900">
                    {item.channel === 'email' ? 'Email' : 'WhatsApp'} &rarr; {item.recipient}
                    {item.subject ? ` · ${item.subject}` : ''}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-slate-600">{item.body}</p>
                </div>
                <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                  {new Date(item.sentAt).toLocaleString()}
                </span>
              </li>
            ))}
            {leadActivity.map((item) => (
              <li
                key={item.id}
                className="flex flex-col justify-between gap-2 px-6 py-3.5 sm:flex-row sm:items-center"
              >
                <div>
                  <p className="font-medium text-slate-900">{item.title}</p>
                  <p className="mt-0.5 text-slate-600">{item.detail}</p>
                </div>
                <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                  {new Date(item.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmModal
        open={confirmDelete}
        title={`Delete ${lead.companyName}?`}
        description="This removes the lead from your local workspace. Outreach logs will remain for reference."
        confirmLabel="Delete Lead"
        destructive
        onConfirm={() => {
          setConfirmDelete(false);
          onDeleteLead(lead.id);
        }}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}
