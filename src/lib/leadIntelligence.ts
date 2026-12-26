import type { Lead, LeadEnrichmentStatus } from '../types';

export const ENRICHMENT_STATUS_LABELS: Record<LeadEnrichmentStatus, string> = {
  enriched: 'Ready to pitch',
  'contact-only': 'Needs Website',
  'website-only': 'Website checked (no contact)',
  invalid: 'Invalid lead',
};

export function safeExternalUrl(raw?: string): string | null {
  if (!raw?.trim()) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function hasLeadContact(
  lead: Pick<Lead, 'contactEmail' | 'secondaryEmails' | 'phone' | 'whatsappNumber'>
): boolean {
  if ((lead.contactEmail || '').trim()) return true;
  if (Array.isArray(lead.secondaryEmails) && lead.secondaryEmails.some((e) => (e || '').trim())) {
    return true;
  }
  if ((lead.phone || '').trim()) return true;
  if ((lead.whatsappNumber || '').trim()) return true;
  return false;
}

export function findWebsiteServiceLabel(services: string[] | undefined): string {
  if (Array.isArray(services)) {
    const match = services.find((svc) =>
      /\b(web\s*(site|dev|development|design|app|application|portal)|website|frontend|full[\s-]?stack)\b/i.test(
        svc
      )
    );
    if (match?.trim()) return match.trim();
  }
  return 'Website Development';
}

export interface LeadClassification {
  isInvalid: boolean;
  needsWebsite: boolean;
  enrichmentStatus: LeadEnrichmentStatus;
  recommendedService: string;
  serviceCategoryReason: string;
}

export function classifyLead(
  lead: Pick<
    Lead,
    | 'website'
    | 'contactEmail'
    | 'secondaryEmails'
    | 'phone'
    | 'whatsappNumber'
    | 'recommendedService'
    | 'serviceCategoryReason'
    | 'fitReason'
  >,
  services: string[] | undefined
): LeadClassification {
  const hasWebsite = Boolean(safeExternalUrl(lead.website));
  const hasContact = hasLeadContact(lead);
  const existingService = (lead.recommendedService || '').trim();
  const existingReason = (lead.serviceCategoryReason || '').trim();
  const defaultService =
    services?.find((s) => s.trim())?.trim() || 'General Discovery';

  if (!hasWebsite && !hasContact) {
    return {
      isInvalid: true,
      needsWebsite: false,
      enrichmentStatus: 'invalid',
      recommendedService: existingService,
      serviceCategoryReason:
        'Excluded because neither a website nor contact details are available.',
    };
  }

  if (!hasWebsite && hasContact) {
    const websiteLabel = findWebsiteServiceLabel(services);
    return {
      isInvalid: false,
      needsWebsite: true,
      enrichmentStatus: 'contact-only',
      recommendedService: websiteLabel,
      serviceCategoryReason:
        existingReason && /website/i.test(existingReason)
          ? existingReason
          : 'No website listed, but contact details are available — pitch website development.',
    };
  }

  if (hasWebsite && !hasContact) {
    return {
      isInvalid: false,
      needsWebsite: false,
      enrichmentStatus: 'website-only',
      recommendedService: existingService || defaultService,
      serviceCategoryReason:
        existingReason ||
        'Website available; run website enrichment to find email, phone, or WhatsApp details.',
    };
  }

  return {
    isInvalid: false,
    needsWebsite: false,
    enrichmentStatus: 'enriched',
    recommendedService: existingService || defaultService,
    serviceCategoryReason:
      existingReason ||
      (lead.fitReason ? lead.fitReason : `Categorized for ${existingService || defaultService}.`),
  };
}

export function getLeadServiceOptions(
  services: string[] | undefined,
  currentValue?: string
): string[] {
  const seen = new Set<string>();
  const options: string[] = [];
  const pushUnique = (val: string | undefined) => {
    const trimmed = (val || '').trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    options.push(trimmed);
  };
  (services || []).forEach(pushUnique);
  pushUnique('Website Development');
  pushUnique(currentValue);
  return options;
}
