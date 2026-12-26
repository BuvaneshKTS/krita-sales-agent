import { useState } from 'react';
import {
  Calendar,
  Download,
  ExternalLink,
  Loader2,
  Mail,
  Plus,
  Search,
  Trash2,
  Webhook,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  classifyLead,
  ENRICHMENT_STATUS_LABELS,
  getLeadServiceOptions,
  safeExternalUrl,
} from '../lib/leadIntelligence';
import type {
  AiConfig,
  BusinessAgentProfile,
  GroundedSource,
  Lead,
  ServedByMeta,
  ToolConfig,
} from '../types';

interface LeadsViewProps {
  token: string;
  aiConfig: AiConfig;
  toolConfig: ToolConfig;
  businessAgent: BusinessAgentProfile | null;
  leads: Lead[];
  sources: GroundedSource[];
  onAddLeads: (newLeads: Lead[], newSources: GroundedSource[]) => void;
  onOpenLead: (lead: Lead) => void;
  onRemoveLead: (leadId: string) => void;
  onDraftForLead: (lead: Lead) => void;
  onBookForLead: (lead: Lead) => void;
  onSyncLeadsToCrm: (leadsToSync: Lead[]) => Promise<void>;
  onAuthExpired: () => void;
}

const STATUS_LABELS: Record<Lead['status'], string> = {
  new: 'New',
  drafted: 'Drafted',
  contacted: 'Contacted',
  'meeting-booked': 'Meeting booked',
  'no-response': 'No response',
};

export function LeadsView({
  token,
  aiConfig,
  toolConfig,
  businessAgent,
  leads,
  sources,
  onAddLeads,
  onOpenLead,
  onRemoveLead,
  onDraftForLead,
  onBookForLead,
  onSyncLeadsToCrm,
  onAuthExpired,
}: LeadsViewProps) {
  const [query, setQuery] = useState(
    businessAgent?.suggestedLeadQueries?.[0] || ''
  );
  const [region, setRegion] = useState(toolConfig.leadSearch.defaultRegion);
  const [loading, setLoading] = useState(false);
  const [syncingCrm, setSyncingCrm] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [lastServedBy, setLastServedBy] = useState<ServedByMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filterText, setFilterText] = useState('');
  const [serviceFilter, setServiceFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'enriched' | 'contact-only' | 'website-only'>('all');
  const [searchNotice, setSearchNotice] = useState<string | null>(null);
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualCompany, setManualCompany] = useState('');
  const [manualContact, setManualContact] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualWebsite, setManualWebsite] = useState('');
  const [manualService, setManualService] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);

  const webhookReady = Boolean(
    toolConfig.webhook.enabled && toolConfig.webhook.url.trim()
  );

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) {
      setError('Enter a target industry or company query to search.');
      return;
    }
    setLoading(true);
    setError(null);
    setSearchNotice(null);
    setLastServedBy(null);
    try {
      const res = await apiRequest<{
        leads: Lead[];
        sources: GroundedSource[];
        servedBy?: ServedByMeta;
        filteredInvalidCount?: number;
        filteredBigOrTechCount?: number;
        enrichedCount?: number;
      }>('/api/leads/search', token, {
        method: 'POST',
        body: JSON.stringify({
          query: query.trim(),
          region: region.trim(),
          count: toolConfig.leadSearch.leadsPerSearch,
          provider: aiConfig.provider,
          model: aiConfig.model,
          autoFailover: aiConfig.autoFailover,
          fallbackChain: aiConfig.fallbackChain,
          thinkingLevel: aiConfig.thinkingLevel,
          businessSummary: businessAgent?.summary,
          services: businessAgent?.services,
        }),
      });
      setLastServedBy(res.servedBy || null);
      onAddLeads(res.leads, res.sources);

      const notes: string[] = [];
      notes.push(`Added ${res.leads.length} valid lead(s)`);
      if (res.enrichedCount) {
        notes.push(`filled contact details from ${res.enrichedCount} website(s)`);
      }
      if (res.filteredBigOrTechCount) {
        notes.push(
          `blocked ${res.filteredBigOrTechCount} big brand / IT / SaaS company(s)`
        );
      }
      if (res.filteredInvalidCount) {
        notes.push(
          `excluded ${res.filteredInvalidCount} invalid lead(s) with neither a website nor contact details`
        );
      }
      const needsWebsiteCount = res.leads.filter((l) => l.needsWebsite).length;
      if (needsWebsiteCount > 0) {
        notes.push(`${needsWebsiteCount} set to pitch Website Development`);
      }
      setSearchNotice(`${notes.join(' · ')}.`);
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setError(apiErr.message || 'Lead search failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleSyncAll = async () => {
    if (leads.length === 0) return;
    setSyncingCrm(true);
    setSyncFeedback(null);
    try {
      await onSyncLeadsToCrm(leads);
      setSyncFeedback(`Sent ${leads.length} lead(s) to ${toolConfig.webhook.crmLabel || 'CRM webhook'}.`);
    } catch (err: unknown) {
      setSyncFeedback(
        err instanceof Error ? err.message : 'CRM webhook sync failed.'
      );
    } finally {
      setSyncingCrm(false);
    }
  };

  const handleAddManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCompany.trim()) return;
    setManualError(null);
    const rawSite = manualWebsite.trim();
    const candidateSite =
      rawSite && /^https?:\/\//i.test(rawSite)
        ? rawSite
        : rawSite
        ? `https://${rawSite}`
        : '';
    const safeSite = safeExternalUrl(candidateSite) || '';

    const draftLead: Lead = {
      id: crypto.randomUUID(),
      companyName: manualCompany.trim(),
      contactName: manualContact.trim(),
      contactEmail: manualEmail.trim(),
      phone: manualPhone.trim(),
      website: safeSite,
      industry: '',
      location: region.trim(),
      recommendedService: manualService.trim(),
      fitReason: 'Added manually',
      status: 'new',
      discoveredAt: new Date().toISOString(),
    };

    const cls = classifyLead(draftLead, businessAgent?.services);
    if (cls.isInvalid) {
      setManualError(
        'Invalid lead: provide at least a valid website URL, email address, or phone/WhatsApp number.'
      );
      return;
    }

    onAddLeads(
      [
        {
          ...draftLead,
          enrichmentStatus: cls.enrichmentStatus,
          needsWebsite: cls.needsWebsite,
          recommendedService: cls.recommendedService,
          serviceCategoryReason: cls.serviceCategoryReason,
          fitReason: cls.needsWebsite
            ? 'Added manually without a website — pitch Website Development.'
            : 'Added manually',
        },
      ],
      []
    );
    setManualCompany('');
    setManualContact('');
    setManualEmail('');
    setManualPhone('');
    setManualWebsite('');
    setManualService('');
    setShowManualForm(false);
  };

  const handleExportCsv = () => {
    const header = [
      'Company',
      'Website',
      'Industry',
      'Location',
      'Address',
      'Contact',
      'Role',
      'Email',
      'Secondary Emails',
      'Phone',
      'WhatsApp',
      'Service Category',
      'Needs Website',
      'Enrichment Status',
      'Service Reason',
      'LinkedIn',
      'Instagram',
      'Facebook',
      'X',
      'YouTube',
      'GitHub',
      'Status',
      'Fit Reason',
    ];
    const escapeCell = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
    const rows = leads.map((l) => {
      const cls = classifyLead(l, businessAgent?.services);
      return [
        l.companyName,
        l.website,
        l.industry,
        l.location,
        l.address || '',
        l.contactName,
        l.contactRole || '',
        l.contactEmail,
        (l.secondaryEmails || []).join('; '),
        l.phone,
        l.whatsappNumber || '',
        l.recommendedService || cls.recommendedService,
        (l.needsWebsite ?? cls.needsWebsite) ? 'Yes' : 'No',
        ENRICHMENT_STATUS_LABELS[l.enrichmentStatus || cls.enrichmentStatus],
        l.serviceCategoryReason || cls.serviceCategoryReason,
        l.socials?.linkedin || '',
        l.socials?.instagram || '',
        l.socials?.facebook || '',
        l.socials?.x || '',
        l.socials?.youtube || '',
        l.socials?.github || '',
        STATUS_LABELS[l.status],
        l.fitReason,
      ]
        .map(escapeCell)
        .join(',');
    });
    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sales-agent-leads.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const serviceOptions = Array.from(
    new Set([
      ...getLeadServiceOptions(businessAgent?.services),
      ...leads
        .map((l) => (l.recommendedService || classifyLead(l, businessAgent?.services).recommendedService).trim())
        .filter(Boolean),
    ])
  );

  const filteredLeads = leads.filter((lead) => {
    const cls = classifyLead(lead, businessAgent?.services);
    const resolvedService = (lead.recommendedService || cls.recommendedService || '').trim();
    const resolvedStatus = lead.enrichmentStatus || cls.enrichmentStatus;

    if (serviceFilter !== 'all' && resolvedService.toLowerCase() !== serviceFilter.toLowerCase()) {
      return false;
    }
    if (typeFilter !== 'all' && resolvedStatus !== typeFilter) {
      return false;
    }
    if (!filterText.trim()) return true;
    const needle = filterText.toLowerCase();
    return (
      lead.companyName.toLowerCase().includes(needle) ||
      lead.industry.toLowerCase().includes(needle) ||
      lead.location.toLowerCase().includes(needle) ||
      lead.contactName.toLowerCase().includes(needle) ||
      lead.contactEmail.toLowerCase().includes(needle) ||
      resolvedService.toLowerCase().includes(needle)
    );
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Lead Generation
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Find real businesses matching your ideal customer profile with automatic
            AI failover when any model reaches its limit.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {webhookReady && leads.length > 0 && (
            <button
              type="button"
              onClick={handleSyncAll}
              disabled={syncingCrm}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {syncingCrm ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Webhook className="h-4 w-4" />
              )}
              Sync to CRM
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowManualForm((v) => !v)}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <Plus className="h-4 w-4" />
            Add Lead
          </button>
          {leads.length > 0 && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              Export CSV
            </button>
          )}
        </div>
      </div>

      {syncFeedback && (
        <p className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-700">
          {syncFeedback}
        </p>
      )}

      {/* Search Form */}
      <form
        onSubmit={handleSearch}
        className="space-y-4 rounded-xl border border-slate-200 bg-white p-6"
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-7">
            <label htmlFor="lead-query" className="block text-sm font-medium text-slate-800">
              Prospect search query
            </label>
            <input
              id="lead-query"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="e.g. B2B SaaS marketing agencies or mid-size dental clinics"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900"
            />
          </div>
          <div className="md:col-span-3">
            <label htmlFor="lead-search-region" className="block text-sm font-medium text-slate-800">
              Region
            </label>
            <input
              id="lead-search-region"
              type="text"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              placeholder="Austin, TX"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900"
            />
          </div>
          <div className="flex items-end md:col-span-2">
            <button
              type="submit"
              disabled={loading}
              className="inline-flex h-[42px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-60"
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              <span>{loading ? 'Searching…' : 'Find Leads'}</span>
            </button>
          </div>
        </div>

        {businessAgent?.suggestedLeadQueries &&
          businessAgent.suggestedLeadQueries.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <span>Suggested from your website:</span>
              {businessAgent.suggestedLeadQueries.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQuery(q)}
                  className="text-[#1D4ED8] hover:underline"
                >
                  {q}
                </button>
              ))}
            </div>
          )}

        {lastServedBy && (
          <p className="text-xs text-slate-500">
            Completed by {lastServedBy.provider} ({lastServedBy.model})
            {lastServedBy.groundingUsed
              ? ' · Live Google Search'
              : ' · Fallback AI (verify public details before outreach)'}
            {lastServedBy.failovers.length > 0
              ? ` · Switched after ${lastServedBy.failovers
                  .map((f) => `${f.provider}/${f.model} (${f.reason})`)
                  .join(', ')}`
              : ''}
          </p>
        )}

        {searchNotice && (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800">
            {searchNotice}
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
          >
            {error}
          </p>
        )}
      </form>

      {/* Manual Add Form */}
      {showManualForm && (
        <form
          onSubmit={handleAddManual}
          className="space-y-3 rounded-xl border border-slate-200 bg-white p-6"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
            <input
              type="text"
              required
              placeholder="Company name *"
              value={manualCompany}
              onChange={(e) => setManualCompany(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            <input
              type="text"
              placeholder="Contact name"
              value={manualContact}
              onChange={(e) => setManualContact(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            <input
              type="email"
              placeholder="Email address"
              value={manualEmail}
              onChange={(e) => setManualEmail(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            <input
              type="text"
              placeholder="WhatsApp / phone"
              value={manualPhone}
              onChange={(e) => setManualPhone(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            <input
              type="text"
              placeholder="Website URL"
              value={manualWebsite}
              onChange={(e) => setManualWebsite(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
            <div className="flex gap-2">
              <select
                value={manualService}
                onChange={(e) => setManualService(e.target.value)}
                aria-label="Service category"
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900"
              >
                <option value="">Auto service</option>
                {getLeadServiceOptions(businessAgent?.services).map((svc) => (
                  <option key={svc} value={svc}>
                    {svc}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="whitespace-nowrap rounded-lg bg-slate-900 px-3.5 py-2 text-sm font-medium text-white hover:bg-slate-800"
              >
                Add
              </button>
            </div>
          </div>
          {manualError && (
            <p role="alert" className="text-xs font-medium text-red-700">
              {manualError}
            </p>
          )}
        </form>
      )}

      {/* Leads Table */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 px-6 py-4 sm:flex-row sm:items-center">
          <h2 className="text-base font-semibold text-slate-900">
            Collected leads{' '}
            <span className="font-mono text-sm font-normal text-slate-500 tabular-nums">
              ({filteredLeads.length})
            </span>
          </h2>
          {leads.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={serviceFilter}
                onChange={(e) => setServiceFilter(e.target.value)}
                aria-label="Filter by service category"
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700"
              >
                <option value="all">All services</option>
                {serviceOptions.map((svc) => (
                  <option key={svc} value={svc}>
                    {svc}
                  </option>
                ))}
              </select>
              <select
                value={typeFilter}
                onChange={(e) =>
                  setTypeFilter(
                    e.target.value as 'all' | 'enriched' | 'contact-only' | 'website-only'
                  )
                }
                aria-label="Filter by lead type"
                className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-700"
              >
                <option value="all">All lead types</option>
                <option value="enriched">Ready to pitch</option>
                <option value="contact-only">Needs Website</option>
                <option value="website-only">Website checked (no contact)</option>
              </select>
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter leads…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-900 sm:w-52"
              />
            </div>
          )}
        </div>

        {leads.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-900">No leads collected yet</p>
            <p className="mt-1 text-sm text-slate-500">
              Run a search query above or add a prospect manually to start outreach.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="px-6 py-3">Company</th>
                  <th className="px-4 py-3">Contact</th>
                  <th className="px-4 py-3">Service &amp; pitch</th>
                  <th className="px-4 py-3">Stage</th>
                  <th className="px-6 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLeads.map((lead) => {
                  const socialCount = Object.values(lead.socials || {}).filter(Boolean).length;
                  const cls = classifyLead(lead, businessAgent?.services);
                  const serviceLabel = lead.recommendedService || cls.recommendedService;
                  const needsWebsite = lead.needsWebsite ?? cls.needsWebsite;
                  const websiteHref = safeExternalUrl(lead.website);
                  return (
                    <tr
                      key={lead.id}
                      onClick={() => onOpenLead(lead)}
                      className="cursor-pointer align-top transition-colors hover:bg-slate-50"
                    >
                      <td className="px-6 py-3.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenLead(lead);
                          }}
                          className="text-left font-medium text-slate-900 hover:text-[#1D4ED8] hover:underline"
                        >
                          {lead.companyName}
                        </button>
                        <p className="mt-0.5 text-xs text-slate-500">
                          {[lead.industry, lead.location].filter(Boolean).join(' · ') || '—'}
                        </p>
                        {websiteHref ? (
                          <a
                            href={websiteHref}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="mt-1 inline-flex items-center gap-1 text-xs text-[#1D4ED8] hover:underline"
                          >
                            {websiteHref.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : (
                          <p className="mt-1 text-[11px] font-medium text-amber-700">
                            No website listed
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-600">
                        <p className="font-medium text-slate-800">
                          {lead.contactName || 'Not listed'}
                          {lead.contactRole ? ` · ${lead.contactRole}` : ''}
                        </p>
                        {lead.contactEmail && <p className="mt-0.5">{lead.contactEmail}</p>}
                        {(lead.whatsappNumber || lead.phone) && (
                          <p className="mt-0.5 font-mono tabular-nums">
                            {lead.whatsappNumber || lead.phone}
                          </p>
                        )}
                        {!lead.contactEmail && !lead.phone && !lead.whatsappNumber && (
                          <p className="mt-0.5 text-[11px] text-slate-400">
                            {lead.websiteCheckedAt
                              ? 'No contacts found on website'
                              : 'No contact details yet'}
                          </p>
                        )}
                        {socialCount > 0 && (
                          <p className="mt-0.5 text-[11px] font-medium text-[#1D4ED8]">
                            {socialCount} social profile{socialCount > 1 ? 's' : ''}
                          </p>
                        )}
                      </td>
                      <td className="max-w-xs px-4 py-3.5 text-xs leading-relaxed text-slate-600">
                        <p
                          className={`font-medium ${
                            needsWebsite ? 'text-amber-800' : 'text-slate-900'
                          }`}
                        >
                          {needsWebsite ? `Pitch: ${serviceLabel}` : serviceLabel}
                        </p>
                        {needsWebsite ? (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            No website — contact available
                          </p>
                        ) : lead.websiteCheckedAt ? (
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {lead.enrichmentStatus === 'website-only'
                              ? 'Website checked · add contact'
                              : 'Contacts verified from website'}
                          </p>
                        ) : null}
                        <p className="mt-1 line-clamp-2 text-slate-500">
                          {lead.serviceCategoryReason || lead.fitReason || '—'}
                        </p>
                        {Array.isArray(lead.auditWeaknesses) && lead.auditWeaknesses.length > 0 && (
                          <p className="mt-1 text-[11px] font-medium text-amber-700">
                            {lead.auditWeaknesses.length} digital gap(s) found
                          </p>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3.5 text-xs font-medium text-slate-700">
                        <span className={lead.status === 'no-response' ? 'text-slate-400' : ''}>
                          {STATUS_LABELS[lead.status]}
                        </span>
                      </td>
                      <td
                        className="px-6 py-3.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenLead(lead)}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            Details
                          </button>
                          <button
                            type="button"
                            onClick={() => onDraftForLead(lead)}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Mail className="h-3.5 w-3.5" />
                            Outreach
                          </button>
                          <button
                            type="button"
                            onClick={() => onBookForLead(lead)}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Calendar className="h-3.5 w-3.5" />
                            Book
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveLead(lead.id)}
                            aria-label={`Remove ${lead.companyName}`}
                            className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {sources.length > 0 && (
        <section className="rounded-xl border border-slate-200 bg-white p-6">
          <h3 className="text-sm font-semibold text-slate-900">
            Search grounding sources
          </h3>
          <ul className="mt-2.5 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
            {sources.slice(0, 12).map((src) => (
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
  );
}
