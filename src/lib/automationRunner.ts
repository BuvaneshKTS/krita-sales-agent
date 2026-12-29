import { apiRequest } from './api';
import { AI_CREDIT_COSTS, checkToolLimit, incrementDailyUsage } from './usage';
import type {
  CalendarEvent,
  CampaignActivityEntry,
  DailyUsageRecord,
  GroundedSource,
  InstantMeetSpace,
  IntegrationsStatus,
  Lead,
  LeadMessage,
  LeadReplySentiment,
  OutreachLogEntry,
  WorkspaceState,
} from '../types';

export const DEFAULT_TEST_EMAIL = 'developer.kritatechnosolutions@gmail.com';
export const DEFAULT_TEST_PHONE = '+918072454199';

function makeActivity(
  partial: Omit<CampaignActivityEntry, 'id' | 'createdAt'>
): CampaignActivityEntry {
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    ...partial,
  };
}

function pauseMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function normalizeTestPhone(raw: string | undefined): string {
  const cleaned = (raw || '').trim().replace(/[^\d+]/g, '');
  if (!cleaned) return DEFAULT_TEST_PHONE;
  if (/^\d{10}$/.test(cleaned)) {
    return `+91${cleaned}`;
  }
  if (/^91\d{10}$/.test(cleaned)) {
    return `+${cleaned}`;
  }
  return cleaned;
}

export function getTestContact(workspace: WorkspaceState): {
  email: string;
  phone: string;
} {
  return {
    email: (workspace.automation.testEmail || DEFAULT_TEST_EMAIL).trim() || DEFAULT_TEST_EMAIL,
    phone: normalizeTestPhone(workspace.automation.testPhone || DEFAULT_TEST_PHONE),
  };
}

function getAiRoutingPayload(workspace: WorkspaceState) {
  return {
    provider: workspace.aiConfig.provider,
    model: workspace.aiConfig.model,
    autoFailover: workspace.aiConfig.autoFailover,
    fallbackChain: workspace.aiConfig.fallbackChain,
    thinkingLevel: workspace.aiConfig.thinkingLevel,
  };
}

function isSmtpReady(workspace: WorkspaceState, status: IntegrationsStatus | null): boolean {
  const user = (workspace.toolConfig.smtp.user || '').trim();
  return Boolean(
    workspace.toolConfig.smtp.enabled &&
      (status?.smtp.configured || (status?.smtp.passwordConfigured && user))
  );
}

function isWhatsAppReady(workspace: WorkspaceState, status: IntegrationsStatus | null): boolean {
  const phoneId = (workspace.toolConfig.whatsapp.phoneNumberId || '').trim();
  return Boolean(
    workspace.toolConfig.whatsapp.enabled &&
      (status?.whatsapp.configured || (status?.whatsapp.tokenConfigured && /^\d{5,25}$/.test(phoneId)))
  );
}

function formatTestEmailPrefix(subject: string, lead: Lead, testMode: boolean): string {
  if (!testMode) return subject;
  return subject.startsWith('[TEST]') ? subject : `[TEST] ${subject}`;
}

function formatTestEmailBody(body: string, lead: Lead, testMode: boolean): string {
  if (!testMode) return body;
  const header = [
    `[TEST MODE — Redirected from real lead]`,
    `Lead: ${lead.companyName}${lead.website ? ` (${lead.website})` : ''}`,
    `Original contact: ${lead.contactName || 'N/A'} | ${lead.contactEmail || 'No email'} | ${lead.phone || 'No phone'}`,
    `────────────────────────────────────────`,
    ``,
  ].join('\n');
  return `${header}${body}`;
}

function formatTestWhatsAppBody(body: string, lead: Lead, testMode: boolean): string {
  if (!testMode) return body;
  return `[TEST · ${lead.companyName}] ${body}`;
}

function buildFallbackCampaignDraft(params: {
  mode: 'campaign' | 'followup';
  businessName: string;
  lead: Lead;
  meetingLink?: string;
  includeUnsubscribe: boolean;
}): {
  campaignName: string;
  emailSubject: string;
  emailBody: string;
  whatsappBody: string;
  fallbackUsed: true;
} {
  const { mode, businessName, lead, meetingLink, includeUnsubscribe } = params;
  const firstName = (lead.contactName || '').trim().split(/\s+/)[0] || 'there';
  const serviceLabel = lead.needsWebsite
    ? 'Website Development'
    : lead.recommendedService || 'digital growth services';
  const campaignName = lead.needsWebsite
    ? 'Website Launch Outreach'
    : `${serviceLabel.split(/[&,/]/)[0].trim() || 'Growth'} Outreach`.slice(0, 80);
  const meetNote = meetingLink ? `\n\nQuick call link: ${meetingLink}` : '';
  const optOut = includeUnsubscribe
    ? '\n\nIf this is not relevant right now, simply reply "no thanks" and I will stop reaching out.'
    : '';

  const emailSubject =
    mode === 'campaign'
      ? `${lead.needsWebsite ? 'Website idea' : serviceLabel} for ${lead.companyName}`
      : `Following up — quick Google Meet with ${lead.companyName}?`;
  const emailBody =
    mode === 'campaign'
      ? `Hi ${firstName},\n\nI came across ${lead.companyName}${lead.location ? ` in ${lead.location}` : ''} and noticed a strong fit for our ${serviceLabel}.${lead.fitReason ? ` Specifically, ${lead.fitReason}.` : ''}\n\nAt ${businessName}, we help businesses like yours turn this into measurable growth. Would you be open to a quick 15-minute discovery call this week?${meetNote}${optOut}`
      : `Hi ${firstName},\n\nChecking back in on my previous note about ${serviceLabel} for ${lead.companyName}. We would love to share a tailored plan in a brief 15-minute Google Meet call.\n\nWould tomorrow or the day after work for a quick chat?${meetNote}${optOut}`;
  const whatsappBody =
    mode === 'campaign'
      ? `Hi ${firstName}, reaching out from ${businessName} about ${serviceLabel} for ${lead.companyName}. Open to a quick 15-min Google Meet this week?${meetingLink ? ` ${meetingLink}` : ''}`
      : `Hi ${firstName}, following up from ${businessName} on ${serviceLabel} for ${lead.companyName}. Happy to walk through a quick plan on Google Meet—let me know a good time!${meetingLink ? ` ${meetingLink}` : ''}`;

  return { campaignName, emailSubject, emailBody, whatsappBody, fallbackUsed: true };
}

async function generateCampaignWithResilience(params: {
  token: string;
  workspace: WorkspaceState;
  mode: 'campaign' | 'followup';
  followUpStep: number;
  lead: Lead;
  meetingLink?: string;
  previousTouchSummary?: string;
  ctaGoal: string;
  onAuthExpired: () => void;
}): Promise<{
  campaignName: string;
  emailSubject: string;
  emailBody: string;
  whatsappBody: string;
  fallbackUsed?: boolean;
}> {
  const { token, workspace, mode, followUpStep, lead, meetingLink, previousTouchSummary, ctaGoal } =
    params;
  const agent = workspace.businessAgent;
  const businessName = agent?.companyName || 'Sales Agent';

  try {
    const res = await apiRequest<{
      campaignName: string;
      emailSubject: string;
      emailBody: string;
      whatsappBody: string;
      fallbackUsed?: boolean;
    }>('/api/agent/unique-campaign', token, {
      method: 'POST',
      body: JSON.stringify({
        mode,
        followUpStep,
        companyName: businessName,
        businessSummary: agent?.summary || '',
        systemPrompt: agent?.systemPrompt || '',
        tone: workspace.aiConfig.tone,
        ctaGoal,
        includeUnsubscribe: workspace.aiConfig.includeUnsubscribe,
        meetingLink: meetingLink || '',
        previousTouchSummary: previousTouchSummary || '',
        lead: {
          companyName: lead.companyName,
          website: lead.website,
          industry: lead.industry,
          location: lead.location,
          contactName: lead.contactName,
          fitReason: lead.fitReason,
          recommendedService: lead.recommendedService,
          needsWebsite: lead.needsWebsite,
          auditWeaknesses: lead.auditWeaknesses,
        },
        ...getAiRoutingPayload(workspace),
      }),
    });
    if (res.emailBody && res.whatsappBody) {
      return res;
    }
  } catch (err: unknown) {
    const apiErr = err as { status?: number };
    if (apiErr.status === 401) {
      params.onAuthExpired();
      throw err;
    }
  }

  return buildFallbackCampaignDraft({
    mode,
    businessName,
    lead,
    meetingLink,
    includeUnsubscribe: workspace.aiConfig.includeUnsubscribe,
  });
}

async function pickOpenMeetingSlot(params: {
  token: string;
  durationMinutes: number;
  bufferMinutes: number;
  slotOffsetIndex: number;
  onAuthExpired: () => void;
}): Promise<{ startIso: string; endIso: string }> {
  const durationMs = Math.max(15, params.durationMinutes || 30) * 60 * 1000;
  const bufferMs = Math.max(0, params.bufferMinutes || 10) * 60 * 1000;
  const baseStart = new Date(Date.now() + 60 * 60 * 1000);
  // Round up to nearest 30 minutes
  baseStart.setSeconds(0, 0);
  const mins = baseStart.getMinutes();
  baseStart.setMinutes(mins <= 30 ? 30 : 60);

  let busyRanges: Array<{ start: string; end: string }> = [];
  try {
    const windowEnd = new Date(baseStart.getTime() + 48 * 60 * 60 * 1000);
    const fb = await apiRequest<{ busy: Array<{ start: string; end: string }> }>(
      '/api/google/calendar/freebusy',
      params.token,
      {
        method: 'POST',
        body: JSON.stringify({
          timeMin: baseStart.toISOString(),
          timeMax: windowEnd.toISOString(),
        }),
      }
    );
    if (Array.isArray(fb.busy)) {
      busyRanges = fb.busy;
    }
  } catch (err: unknown) {
    const apiErr = err as { status?: number; googleAuthRequired?: boolean };
    if (apiErr.status === 401 && !apiErr.googleAuthRequired) {
      params.onAuthExpired();
      throw err;
    }
    // Proceed with deterministic slot if freebusy lookup fails or Google token needs reconnect
  }

  let candidateStart = baseStart.getTime() + params.slotOffsetIndex * (durationMs + bufferMs);
  for (let i = 0; i < 40; i++) {
    const candidateEnd = candidateStart + durationMs;
    const conflicts = busyRanges.some((b) => {
      const bStart = Date.parse(b.start);
      const bEnd = Date.parse(b.end);
      return Number.isFinite(bStart) && Number.isFinite(bEnd) && candidateStart < bEnd && candidateEnd > bStart;
    });
    if (!conflicts) {
      return {
        startIso: new Date(candidateStart).toISOString(),
        endIso: new Date(candidateEnd).toISOString(),
      };
    }
    candidateStart += 30 * 60 * 1000;
  }

  return {
    startIso: new Date(candidateStart).toISOString(),
    endIso: new Date(candidateStart + durationMs).toISOString(),
  };
}

export interface AdminSummaryResult {
  usage: DailyUsageRecord;
  activities: CampaignActivityEntry[];
  outreachEntries: OutreachLogEntry[];
  emailSent: boolean;
  whatsappSent: boolean;
}

export async function dispatchAdminMeetingSummary(params: {
  token: string;
  ownerEmail: string;
  workspace: WorkspaceState;
  status: IntegrationsStatus | null;
  lead: Lead;
  meetingTitle?: string;
  meetingStartIso?: string;
  meetingUrl?: string;
  forceTest?: boolean;
  onAuthExpired: () => void;
}): Promise<AdminSummaryResult> {
  const {
    token,
    ownerEmail,
    workspace,
    status,
    lead,
    meetingTitle,
    meetingStartIso,
    meetingUrl,
    forceTest,
  } = params;

  const isTest = Boolean(forceTest || workspace.automation.testMode);
  const testContact = getTestContact(workspace);
  let usage: DailyUsageRecord = { ...workspace.dailyUsage };
  const activities: CampaignActivityEntry[] = [];
  const outreachEntries: OutreachLogEntry[] = [];
  const limits = workspace.dailyLimits;
  const businessName = workspace.businessAgent?.companyName || 'Sales Agent';
  const adminEmail = isTest
    ? testContact.email
    : (workspace.automation.adminEmail || ownerEmail || '').trim();
  const adminWhatsapp = isTest
    ? testContact.phone
    : (workspace.automation.adminWhatsapp || '').trim().replace(/[^\d+]/g, '');

  const priorTouches = workspace.outreachLog
    .filter((item) => item.leadId === lead.id)
    .slice(0, 6)
    .map(
      (item) =>
        `[${item.channel.toUpperCase()} · ${item.status}] ${new Date(item.sentAt).toLocaleDateString()}: ${item.subject || item.body.slice(0, 90)}`
    )
    .join('\n');

  const formattedTime = meetingStartIso
    ? new Date(meetingStartIso).toLocaleString()
    : 'Scheduled on Google Calendar';

  let subject = `Meeting Booked: ${lead.companyName}`;
  let emailSummary = [
    `A lead has been moved to a Google Meet call.`,
    ``,
    `Lead: ${lead.companyName} (${lead.industry || 'General'})`,
    `Contact: ${lead.contactName || 'TBD'} | ${lead.contactEmail || 'No email'} | ${lead.phone || 'No phone'}`,
    lead.campaignName ? `Campaign: ${lead.campaignName}` : '',
    `Meeting: ${meetingTitle || 'Discovery Call'} — ${formattedTime}`,
    meetingUrl ? `Google Meet: ${meetingUrl}` : '',
    lead.fitReason ? `Fit insight: ${lead.fitReason}` : '',
    priorTouches ? `\nOutreach history:\n${priorTouches}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  let whatsappSummary = `Meeting booked with ${lead.companyName} (${lead.contactName || 'Prospect'}). Time: ${formattedTime}.${meetingUrl ? ` Meet: ${meetingUrl}` : ''}${lead.phone ? ` Phone: ${lead.phone}` : ''}`;

  const creditCheck = checkToolLimit(usage, limits, 'aiCredits', AI_CREDIT_COSTS.meetingSummary);
  if (creditCheck.allowed) {
    try {
      const res = await apiRequest<{
        subject: string;
        emailSummary: string;
        whatsappSummary: string;
      }>('/api/agent/meeting-summary', token, {
        method: 'POST',
        body: JSON.stringify({
          businessName,
          lead: {
            companyName: lead.companyName,
            website: lead.website,
            industry: lead.industry,
            location: lead.location,
            contactName: lead.contactName,
            contactEmail: lead.contactEmail,
            phone: lead.phone,
            fitReason: lead.fitReason,
            campaignName: lead.campaignName,
            followUpCount: lead.followUpCount || 0,
          },
          meetingTitle,
          meetingStartIso,
          meetingUrl,
          touchHistory: priorTouches,
          ...getAiRoutingPayload(workspace),
        }),
      });
      subject = res.subject || subject;
      emailSummary = res.emailSummary || emailSummary;
      whatsappSummary = res.whatsappSummary || whatsappSummary;
      usage = incrementDailyUsage(usage, 'aiCredits', AI_CREDIT_COSTS.meetingSummary);
    } catch (err: unknown) {
      const apiErr = err as { status?: number };
      if (apiErr.status === 401) {
        params.onAuthExpired();
        throw err;
      }
      // Keep deterministic fallback summary so admin still gets notified
    }
  } else {
    activities.push(
      makeActivity({
        type: 'limit',
        leadId: lead.id,
        leadCompany: lead.companyName,
        channel: 'system',
        title: 'AI credit limit hit during summary',
        detail: 'Used standard summary format for admin handoff notification.',
        status: 'skipped',
        isTest,
      })
    );
  }

  const finalSubject = formatTestEmailPrefix(subject, lead, isTest);
  const finalEmailBody = isTest
    ? `[TEST MODE — Admin Handoff Summary]\n${emailSummary}`
    : emailSummary;
  const finalWhatsappBody = isTest
    ? `[TEST · Admin Summary] ${whatsappSummary}`
    : whatsappSummary;

  let emailSent = false;
  if (adminEmail && isSmtpReady(workspace, status)) {
    const emailLimit = checkToolLimit(usage, limits, 'emails', 1);
    if (emailLimit.allowed) {
      try {
        await apiRequest('/api/smtp/send', token, {
          method: 'POST',
          body: JSON.stringify({
            to: adminEmail,
            subject: finalSubject,
            body: finalEmailBody,
            senderName: workspace.toolConfig.smtp.senderName || businessName,
            replyTo: workspace.toolConfig.smtp.replyTo.trim() || undefined,
            host: workspace.toolConfig.smtp.host.trim() || undefined,
            port: Number(workspace.toolConfig.smtp.port) || 465,
            user: workspace.toolConfig.smtp.user.trim() || undefined,
          }),
        });
        usage = incrementDailyUsage(usage, 'emails', 1);
        emailSent = true;
        outreachEntries.push({
          id: crypto.randomUUID(),
          leadId: lead.id,
          leadCompany: `${lead.companyName} (${isTest ? 'TEST Admin Summary' : 'Admin Summary'})`,
          channel: 'email',
          recipient: adminEmail,
          subject: finalSubject,
          body: finalEmailBody,
          status: 'sent',
          isTest,
          sentAt: new Date().toISOString(),
        });
        activities.push(
          makeActivity({
            type: 'admin-summary',
            leadId: lead.id,
            leadCompany: lead.companyName,
            channel: 'email',
            title: isTest ? '[TEST] Admin summary emailed' : 'Admin summary emailed',
            detail: `Sent meeting summary for ${lead.companyName} to ${adminEmail}.`,
            status: 'success',
            isTest,
          })
        );
      } catch (err: unknown) {
        const apiErr = err as { status?: number; message?: string };
        if (apiErr.status === 401) {
          params.onAuthExpired();
          throw err;
        }
        activities.push(
          makeActivity({
            type: 'admin-summary',
            leadId: lead.id,
            leadCompany: lead.companyName,
            channel: 'email',
            title: isTest ? '[TEST] Admin email summary failed' : 'Admin email summary failed',
            detail: apiErr.message || 'SMTP send failed.',
            status: 'failed',
            isTest,
          })
        );
      }
    } else {
      activities.push(
        makeActivity({
          type: 'limit',
          leadId: lead.id,
          leadCompany: lead.companyName,
          channel: 'email',
          title: 'Admin email skipped (daily limit)',
          detail: emailLimit.message || 'Daily Gmail SMTP limit reached.',
          status: 'skipped',
          isTest,
        })
      );
    }
  } else {
    activities.push(
      makeActivity({
        type: 'admin-summary',
        leadId: lead.id,
        leadCompany: lead.companyName,
        channel: 'email',
        title: isTest ? '[TEST] Admin email summary drafted' : 'Admin email summary queued',
        detail: !adminEmail
          ? 'Set Admin Email in Settings to send automatic email briefs.'
          : 'Configure Gmail SMTP secret in AI Studio Secrets to send live admin emails.',
        status: 'drafted',
        isTest,
      })
    );
  }

  let whatsappSent = false;
  if (adminWhatsapp && /^\+?\d{7,16}$/.test(adminWhatsapp) && isWhatsAppReady(workspace, status)) {
    const waLimit = checkToolLimit(usage, limits, 'whatsapp', 1);
    if (waLimit.allowed) {
      try {
        await apiRequest('/api/whatsapp/send', token, {
          method: 'POST',
          body: JSON.stringify({
            to: adminWhatsapp,
            body: finalWhatsappBody,
            phoneNumberId: workspace.toolConfig.whatsapp.phoneNumberId.trim() || undefined,
          }),
        });
        usage = incrementDailyUsage(usage, 'whatsapp', 1);
        whatsappSent = true;
        outreachEntries.push({
          id: crypto.randomUUID(),
          leadId: lead.id,
          leadCompany: `${lead.companyName} (${isTest ? 'TEST Admin Summary' : 'Admin Summary'})`,
          channel: 'whatsapp',
          recipient: adminWhatsapp,
          subject: '',
          body: finalWhatsappBody,
          status: 'sent',
          isTest,
          sentAt: new Date().toISOString(),
        });
        activities.push(
          makeActivity({
            type: 'admin-summary',
            leadId: lead.id,
            leadCompany: lead.companyName,
            channel: 'whatsapp',
            title: isTest ? '[TEST] Admin summary sent on WhatsApp' : 'Admin summary sent on WhatsApp',
            detail: `Sent meeting summary for ${lead.companyName} to ${adminWhatsapp}.`,
            status: 'success',
            isTest,
          })
        );
      } catch (err: unknown) {
        const apiErr = err as { status?: number; message?: string };
        if (apiErr.status === 401) {
          params.onAuthExpired();
          throw err;
        }
        activities.push(
          makeActivity({
            type: 'admin-summary',
            leadId: lead.id,
            leadCompany: lead.companyName,
            channel: 'whatsapp',
            title: isTest ? '[TEST] Admin WhatsApp summary failed' : 'Admin WhatsApp summary failed',
            detail: apiErr.message || 'WhatsApp send failed.',
            status: 'failed',
            isTest,
          })
        );
      }
    } else {
      activities.push(
        makeActivity({
          type: 'limit',
          leadId: lead.id,
          leadCompany: lead.companyName,
          channel: 'whatsapp',
          title: 'Admin WhatsApp skipped (daily limit)',
          detail: waLimit.message || 'Daily WhatsApp limit reached.',
          status: 'skipped',
          isTest,
        })
      );
    }
  } else {
    activities.push(
      makeActivity({
        type: 'admin-summary',
        leadId: lead.id,
        leadCompany: lead.companyName,
        channel: 'whatsapp',
        title: isTest ? '[TEST] Admin WhatsApp summary drafted' : 'Admin WhatsApp summary pending setup',
        detail: !adminWhatsapp
          ? 'Add Admin WhatsApp number (E.164 format) in Settings to receive meeting alerts.'
          : 'Connect Meta WhatsApp API secret in AI Studio Secrets for live WhatsApp alerts.',
        status: 'drafted',
        isTest,
      })
    );
  }

  return { usage, activities, outreachEntries, emailSent, whatsappSent };
}

export interface ReplyCheckResult {
  leads: Lead[];
  outreachEntries: OutreachLogEntry[];
  activities: CampaignActivityEntry[];
  newMeetSpaces: InstantMeetSpace[];
  usage: DailyUsageRecord;
  repliesFound: number;
  repliesHandled: number;
  meetingsBooked: number;
  imapConfigured: boolean;
  imapError?: string;
  whatsappWebhookConfigured: boolean;
  checkedAt: string;
}

export interface CycleResult {
  leads: Lead[];
  newLeads: Lead[];
  newSources: GroundedSource[];
  outreachEntries: OutreachLogEntry[];
  activities: CampaignActivityEntry[];
  usage: DailyUsageRecord;
  newMeetSpaces?: InstantMeetSpace[];
  checkedRepliesAt?: string;
  ranAt: string;
}

function appendConversation(lead: Lead, entry: LeadMessage): LeadMessage[] {
  const existing = Array.isArray(lead.conversationLog) ? lead.conversationLog : [];
  return [...existing, entry].slice(-30);
}

/**
 * Checks Gmail IMAP + queued Meta WhatsApp webhook replies for active leads,
 * analyzes client mindset via AI failover, sends empathetic Google Meet conversion replies,
 * auto-books Calendar + Meet + admin notifications when agreed, and stops outreach on opt-out.
 */
export async function checkAndProcessReplies(params: {
  token: string;
  ownerEmail?: string;
  workspace: WorkspaceState;
  status: IntegrationsStatus | null;
  onAuthExpired: () => void;
}): Promise<ReplyCheckResult> {
  const { token, ownerEmail = '', workspace, status } = params;
  const checkedAt = new Date().toISOString();
  const isTest = Boolean(workspace.automation.testMode);
  const testContact = getTestContact(workspace);
  let usage: DailyUsageRecord = { ...workspace.dailyUsage };
  let leads = [...workspace.leads];
  const outreachEntries: OutreachLogEntry[] = [];
  const activities: CampaignActivityEntry[] = [];
  const newMeetSpaces: InstantMeetSpace[] = [];
  const limits = workspace.dailyLimits;
  const agent = workspace.businessAgent;
  const businessName = agent?.companyName || 'Sales Agent';
  const smtpLive = isSmtpReady(workspace, status);
  const waLive = isWhatsAppReady(workspace, status);
  const latestMeetUrl = workspace.meetSpaces[0]?.meetingUri || '';

  const activeLeads = leads.filter(
    (l) => l.status === 'contacted' || l.status === 'drafted' || l.status === 'new'
  );

  const matchEmails = Array.from(
    new Set(
      [
        ...(isTest ? [testContact.email] : []),
        ...activeLeads.map((l) => (l.contactEmail || '').trim().toLowerCase()),
      ].filter(Boolean)
    )
  );
  const matchPhones = Array.from(
    new Set(
      [
        ...(isTest ? [testContact.phone] : []),
        ...activeLeads.map((l) => (l.whatsappNumber || l.phone || '').trim()),
      ].filter(Boolean)
    )
  );

  if (activeLeads.length === 0) {
    return {
      leads,
      outreachEntries,
      activities,
      newMeetSpaces,
      usage,
      repliesFound: 0,
      repliesHandled: 0,
      meetingsBooked: 0,
      imapConfigured: Boolean(status?.smtp.passwordConfigured),
      whatsappWebhookConfigured: false,
      checkedAt,
    };
  }

  let checkRes: {
    imapConfigured: boolean;
    imapError?: string;
    whatsappWebhookConfigured: boolean;
    replies: Array<{
      id: string;
      channel: 'email' | 'whatsapp';
      sender: string;
      subject: string;
      body: string;
      receivedAt: string;
    }>;
  };

  try {
    checkRes = await apiRequest('/api/inbox/check-replies', token, {
      method: 'POST',
      body: JSON.stringify({
        sinceIso: workspace.automation.lastReplyCheckAt || new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
        matchEmails,
        matchPhones,
        smtpUser: workspace.toolConfig.smtp.user.trim() || undefined,
      }),
    });
  } catch (err: unknown) {
    const apiErr = err as { status?: number; message?: string };
    if (apiErr.status === 401) {
      params.onAuthExpired();
      throw err;
    }
    activities.push(
      makeActivity({
        type: 'error',
        channel: 'system',
        title: `${isTest ? '[TEST] ' : ''}Reply check failed`,
        detail: apiErr.message || 'Unable to check Gmail/WhatsApp replies.',
        status: 'failed',
        isTest,
      })
    );
    return {
      leads,
      outreachEntries,
      activities,
      newMeetSpaces,
      usage,
      repliesFound: 0,
      repliesHandled: 0,
      meetingsBooked: 0,
      imapConfigured: Boolean(status?.smtp.passwordConfigured),
      imapError: apiErr.message,
      whatsappWebhookConfigured: false,
      checkedAt,
    };
  }

  if (checkRes.imapError) {
    activities.push(
      makeActivity({
        type: 'error',
        channel: 'email',
        title: `${isTest ? '[TEST] ' : ''}Gmail IMAP reply check warning`,
        detail: checkRes.imapError,
        status: 'failed',
        isTest,
      })
    );
  }

  const replies = Array.isArray(checkRes.replies) ? checkRes.replies : [];
  if (replies.length === 0) {
    return {
      leads,
      outreachEntries,
      activities,
      newMeetSpaces,
      usage,
      repliesFound: 0,
      repliesHandled: 0,
      meetingsBooked: 0,
      imapConfigured: checkRes.imapConfigured,
      imapError: checkRes.imapError,
      whatsappWebhookConfigured: checkRes.whatsappWebhookConfigured,
      checkedAt,
    };
  }

  const processedIds: string[] = [];
  let repliesHandled = 0;
  let meetingsBooked = 0;

  for (const reply of replies) {
    const senderEmail = reply.sender.trim().toLowerCase();
    const senderTail = reply.sender.replace(/[^\d]/g, '').slice(-10);
    const testEmailLower = testContact.email.trim().toLowerCase();
    const testTail = testContact.phone.replace(/[^\d]/g, '').slice(-10);

    const sortedActive = [...activeLeads].sort((a, b) => {
      const aTime = Date.parse(a.lastContactedAt || a.discoveredAt || '') || 0;
      const bTime = Date.parse(b.lastContactedAt || b.discoveredAt || '') || 0;
      return bTime - aTime;
    });

    let matchedLead =
      reply.channel === 'email'
        ? sortedActive.find((l) => (l.contactEmail || '').trim().toLowerCase() === senderEmail)
        : sortedActive.find((l) => {
            const lTail = (l.whatsappNumber || l.phone || '').replace(/[^\d]/g, '').slice(-10);
            return Boolean(senderTail && lTail && lTail === senderTail);
          });

    // In Test Mode, replies coming from the configured test contact route to the most recently contacted active lead
    if (!matchedLead && isTest) {
      const fromTestContact =
        (reply.channel === 'email' && senderEmail === testEmailLower) ||
        (reply.channel === 'whatsapp' && Boolean(senderTail && testTail && senderTail === testTail));
      if (fromTestContact) {
        const sortedActive = [...activeLeads].sort((a, b) => {
          const aTime = Date.parse(a.lastContactedAt || a.discoveredAt || '') || 0;
          const bTime = Date.parse(b.lastContactedAt || b.discoveredAt || '') || 0;
          return bTime - aTime;
        });
        matchedLead = sortedActive[0];
      }
    }

    if (!matchedLead) {
      continue;
    }

    // Grab latest state of the lead in case multiple replies came in during this cycle
    const currentLead = leads.find((l) => l.id === matchedLead.id) || matchedLead;
    const inboundEntry: LeadMessage = {
      id: crypto.randomUUID(),
      direction: 'inbound',
      channel: reply.channel,
      from: reply.sender,
      subject: reply.subject || undefined,
      body: reply.body,
      timestamp: reply.receivedAt || checkedAt,
      isTest,
    };

    const historyText = (currentLead.conversationLog || [])
      .slice(-6)
      .map((m) => `${m.direction === 'inbound' ? 'CLIENT' : 'US'} (${m.channel}): ${m.body.slice(0, 220)}`)
      .join('\n');

    let analysis: {
      mindset: LeadReplySentiment;
      mindsetSummary: string;
      replySubject: string;
      replyBody: string;
      whatsappReply: string;
      shouldBookMeeting: boolean;
      shouldStopOutreach: boolean;
      suggestedMeetingStartIso?: string;
      fallbackUsed?: boolean;
    };

    try {
      analysis = await apiRequest('/api/agent/analyze-reply', token, {
        method: 'POST',
        body: JSON.stringify({
          channel: reply.channel,
          businessName,
          businessSummary: agent?.summary || '',
          systemPrompt: agent?.systemPrompt || '',
          meetingLink: latestMeetUrl,
          inboundSubject: reply.subject || '',
          inboundMessage: reply.body,
          conversationHistory: historyText,
          lead: {
            companyName: currentLead.companyName,
            website: currentLead.website,
            industry: currentLead.industry,
            contactName: currentLead.contactName,
            recommendedService: currentLead.recommendedService,
            auditWeaknesses: currentLead.auditWeaknesses,
          },
          ...getAiRoutingPayload(workspace),
        }),
      });
      if (!analysis.fallbackUsed) {
        usage = incrementDailyUsage(usage, 'aiCredits', AI_CREDIT_COSTS.followUpMessage);
      }
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        params.onAuthExpired();
        throw err;
      }
      analysis = {
        mindset: 'interested',
        mindsetSummary: 'Client replied — smart template response used.',
        replySubject: reply.subject ? (reply.subject.startsWith('Re:') ? reply.subject : `Re: ${reply.subject}`) : `Re: ${businessName} × ${currentLead.companyName}`,
        replyBody: `Hi ${(currentLead.contactName || '').split(/\s+/)[0] || 'there'},\n\nThanks for replying! The quickest way to share tailored options and next steps for ${currentLead.companyName} is a short 15-minute Google Meet.${latestMeetUrl ? ` Link: ${latestMeetUrl}` : ''}\n\nWhat time works best tomorrow?\n\nBest,\n${businessName}`,
        whatsappReply: `Thanks for replying! Happy to share tailored details on a quick 15-min Google Meet for ${currentLead.companyName}. What time works tomorrow?`,
        shouldBookMeeting: false,
        shouldStopOutreach: false,
        fallbackUsed: true,
      };
    }

    let nextStatus: Lead['status'] = currentLead.status;
    let meetingUrl = currentLead.meetingUrl;
    let meetingStartIso = currentLead.meetingStartIso;
    let adminSummarySentAt = currentLead.adminSummarySentAt;

    if (analysis.shouldStopOutreach) {
      nextStatus = 'no-response';
    }

    // If client agreed to meet, auto-book Google Calendar + Meet and alert admin!
    if (analysis.shouldBookMeeting) {
      try {
        let startIso = '';
        let endIso = '';
        const durationMin = Math.max(15, workspace.toolConfig.calendar.defaultDurationMinutes || 30);
        if (
          analysis.suggestedMeetingStartIso &&
          Number.isFinite(Date.parse(analysis.suggestedMeetingStartIso)) &&
          Date.parse(analysis.suggestedMeetingStartIso) > Date.now() + 15 * 60 * 1000
        ) {
          startIso = new Date(Date.parse(analysis.suggestedMeetingStartIso)).toISOString();
          endIso = new Date(Date.parse(startIso) + durationMin * 60 * 1000).toISOString();
        } else {
          const slot = await pickOpenMeetingSlot({
            token,
            durationMinutes: durationMin,
            bufferMinutes: workspace.toolConfig.calendar.bufferMinutes || 10,
            slotOffsetIndex: meetingsBooked,
            onAuthExpired: params.onAuthExpired,
          });
          startIso = slot.startIso;
          endIso = slot.endIso;
        }

        const attendeeEmail = isTest ? testContact.email : currentLead.contactEmail;
        const created = await apiRequest<{ event: CalendarEvent }>(
          '/api/google/calendar/events',
          token,
          {
            method: 'POST',
            body: JSON.stringify({
              summary: `${isTest ? '[TEST] ' : ''}Discovery Call — ${currentLead.companyName}`,
              description: [
                `Auto-booked from client reply (${reply.channel.toUpperCase()}).`,
                `Lead: ${currentLead.companyName}`,
                currentLead.recommendedService ? `Service: ${currentLead.recommendedService}` : '',
                `Client mindset: ${analysis.mindsetSummary}`,
              ]
                .filter(Boolean)
                .join('\n'),
              startIso,
              endIso,
              attendeeEmail: attendeeEmail || undefined,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
            }),
          }
        );

        usage = incrementDailyUsage(usage, 'meetings', 1);
        meetingsBooked += 1;
        meetingStartIso = startIso;
        meetingUrl = created.event.hangoutLink || meetingUrl;
        nextStatus = 'meeting-booked';

        if (meetingUrl) {
          newMeetSpaces.push({
            meetingUri: meetingUrl,
            meetingCode: created.event.id,
            createdAt: new Date().toISOString(),
          });
        }

        const updatedLeadForAdmin: Lead = {
          ...currentLead,
          status: 'meeting-booked',
          meetingUrl,
          meetingStartIso,
          lastReplyAt: reply.receivedAt || checkedAt,
          lastReplyChannel: reply.channel,
          lastReplySentiment: analysis.mindset,
          lastReplySummary: analysis.mindsetSummary,
        };

        activities.push(
          makeActivity({
            type: 'meeting',
            leadId: currentLead.id,
            leadCompany: currentLead.companyName,
            channel: 'google-meet',
            title: `${isTest ? '[TEST] ' : ''}Google Meet booked from client reply — ${currentLead.companyName}`,
            detail: `Scheduled for ${new Date(startIso).toLocaleString()}${meetingUrl ? ` · ${meetingUrl}` : ''}.`,
            status: 'success',
            isTest,
          })
        );

        if (workspace.automation.autoNotifyAdminOnMeeting) {
          const adminRes = await dispatchAdminMeetingSummary({
            token,
            ownerEmail,
            workspace: { ...workspace, dailyUsage: usage },
            status,
            lead: updatedLeadForAdmin,
            meetingTitle: `Discovery Call — ${currentLead.companyName}`,
            meetingStartIso: startIso,
            meetingUrl,
            onAuthExpired: params.onAuthExpired,
          });
          usage = adminRes.usage;
          outreachEntries.push(...adminRes.outreachEntries);
          activities.push(...adminRes.activities);
          if (adminRes.emailSent || adminRes.whatsappSent) {
            adminSummarySentAt = new Date().toISOString();
          }
        }
      } catch (err: unknown) {
        const apiErr = err as { status?: number; message?: string; googleAuthRequired?: boolean };
        if (apiErr.status === 401 && !apiErr.googleAuthRequired) {
          params.onAuthExpired();
          throw err;
        }
        activities.push(
          makeActivity({
            type: 'error',
            leadId: currentLead.id,
            leadCompany: currentLead.companyName,
            channel: 'google-meet',
            title: `${isTest ? '[TEST] ' : ''}Auto-booking failed for ${currentLead.companyName}`,
            detail: apiErr.message || 'Could not create Calendar invite automatically.',
            status: 'failed',
            isTest,
          })
        );
      }
    }

    // Send empathetic reply on the SAME channel (always redirected to testContact in Test Mode)
    let sentReply = false;
    let outboundText = '';
    let outboundSubject = '';
    const recipientEmail = isTest ? testContact.email : currentLead.contactEmail;
    const recipientPhone = isTest
      ? testContact.phone
      : (currentLead.whatsappNumber || currentLead.phone || '').replace(/[^\d+]/g, '');

    if (reply.channel === 'email' && smtpLive && recipientEmail) {
      const emailLimit = checkToolLimit(usage, limits, 'emails', 1);
      if (emailLimit.allowed) {
        const rawBody = meetingUrl && !analysis.replyBody.includes(meetingUrl) && analysis.shouldBookMeeting
          ? `${analysis.replyBody}\n\nGoogle Meet Link: ${meetingUrl}`
          : analysis.replyBody;
        const withSig = workspace.toolConfig.smtp.signature
          ? `${rawBody}\n\n${workspace.toolConfig.smtp.signature}`
          : rawBody;
        outboundSubject = formatTestEmailPrefix(analysis.replySubject, currentLead, isTest);
        outboundText = formatTestEmailBody(withSig, currentLead, isTest);
        try {
          await apiRequest('/api/smtp/send', token, {
            method: 'POST',
            body: JSON.stringify({
              to: recipientEmail,
              subject: outboundSubject,
              body: outboundText,
              senderName: workspace.toolConfig.smtp.senderName || businessName,
              replyTo: workspace.toolConfig.smtp.replyTo.trim() || undefined,
              host: workspace.toolConfig.smtp.host.trim() || undefined,
              port: Number(workspace.toolConfig.smtp.port) || 465,
              user: workspace.toolConfig.smtp.user.trim() || undefined,
            }),
          });
          usage = incrementDailyUsage(usage, 'emails', 1);
          sentReply = true;
          outreachEntries.push({
            id: crypto.randomUUID(),
            leadId: currentLead.id,
            leadCompany: isTest ? `${currentLead.companyName} (TEST · Reply)` : currentLead.companyName,
            channel: 'email',
            recipient: recipientEmail,
            subject: outboundSubject,
            body: outboundText,
            status: 'sent',
            isTest,
            sentAt: new Date().toISOString(),
          });
        } catch {
          // Recorded in activity log below
        }
      }
    } else if (reply.channel === 'whatsapp' && waLive && /^\+?\d{7,16}$/.test(recipientPhone)) {
      const waLimit = checkToolLimit(usage, limits, 'whatsapp', 1);
      if (waLimit.allowed) {
        const rawWa = meetingUrl && !analysis.whatsappReply.includes(meetingUrl) && analysis.shouldBookMeeting
          ? `${analysis.whatsappReply}\nMeet link: ${meetingUrl}`
          : analysis.whatsappReply;
        outboundText = formatTestWhatsAppBody(rawWa, currentLead, isTest);
        try {
          await apiRequest('/api/whatsapp/send', token, {
            method: 'POST',
            body: JSON.stringify({
              to: recipientPhone,
              body: outboundText,
              phoneNumberId: workspace.toolConfig.whatsapp.phoneNumberId.trim() || undefined,
            }),
          });
          usage = incrementDailyUsage(usage, 'whatsapp', 1);
          sentReply = true;
          outreachEntries.push({
            id: crypto.randomUUID(),
            leadId: currentLead.id,
            leadCompany: isTest ? `${currentLead.companyName} (TEST · Reply)` : currentLead.companyName,
            channel: 'whatsapp',
            recipient: recipientPhone,
            subject: '',
            body: outboundText,
            status: 'sent',
            isTest,
            sentAt: new Date().toISOString(),
          });
        } catch {
          // Recorded in activity log below
        }
      }
    }

    const updatedConversation = appendConversation(currentLead, {
      ...inboundEntry,
      sentiment: analysis.mindset,
      mindsetSummary: analysis.mindsetSummary,
    });
    const finalConversation: LeadMessage[] = outboundText
      ? [
          ...updatedConversation,
          {
            id: crypto.randomUUID(),
            direction: 'outbound' as const,
            channel: reply.channel,
            from: reply.channel === 'email' ? (workspace.toolConfig.smtp.user || businessName) : businessName,
            subject: outboundSubject || undefined,
            body: outboundText,
            timestamp: new Date().toISOString(),
            sentiment: analysis.mindset,
            isTest,
          },
        ].slice(-30)
      : updatedConversation;

    leads = leads.map((l) =>
      l.id === currentLead.id
        ? {
            ...l,
            status: nextStatus,
            meetingUrl,
            meetingStartIso,
            adminSummarySentAt,
            lastReplyAt: reply.receivedAt || checkedAt,
            lastReplyChannel: reply.channel,
            lastReplySentiment: analysis.mindset,
            lastReplySummary: analysis.mindsetSummary,
            conversationLog: finalConversation,
          }
        : l
    );

    activities.push(
      makeActivity({
        type: 'reply',
        leadId: currentLead.id,
        leadCompany: currentLead.companyName,
        channel: reply.channel,
        title: `${isTest ? '[TEST] ' : ''}Reply from ${currentLead.companyName} (${analysis.mindset})`,
        detail: `${analysis.mindsetSummary}${sentReply ? ` · Auto-replied on ${reply.channel === 'email' ? 'Gmail' : 'WhatsApp'}.` : ' · Reply drafted (send channel offline).'}`,
        status: sentReply ? 'success' : 'drafted',
        isTest,
      })
    );

    processedIds.push(reply.id);
    repliesHandled += 1;
    await pauseMs(500);
  }

  if (processedIds.length > 0) {
    try {
      await apiRequest('/api/inbox/mark-processed', token, {
        method: 'POST',
        body: JSON.stringify({ ids: processedIds }),
      });
    } catch {
      // Non-fatal: already recorded locally in lead conversationLog
    }
  }

  return {
    leads,
    outreachEntries,
    activities,
    newMeetSpaces,
    usage,
    repliesFound: replies.length,
    repliesHandled,
    meetingsBooked,
    imapConfigured: checkRes.imapConfigured,
    imapError: checkRes.imapError,
    whatsappWebhookConfigured: checkRes.whatsappWebhookConfigured,
    checkedAt,
  };
}

export async function runAutonomousCycle(params: {
  token: string;
  ownerEmail?: string;
  workspace: WorkspaceState;
  status: IntegrationsStatus | null;
  onAuthExpired: () => void;
}): Promise<CycleResult> {
  const { token, ownerEmail = '', workspace, status } = params;
  const ranAt = new Date().toISOString();
  const isTest = Boolean(workspace.automation.testMode);
  const testContact = getTestContact(workspace);
  let usage: DailyUsageRecord = { ...workspace.dailyUsage };
  let leads = [...workspace.leads];
  const newLeads: Lead[] = [];
  const newSources: GroundedSource[] = [];
  const outreachEntries: OutreachLogEntry[] = [];
  const activities: CampaignActivityEntry[] = [];
  const newMeetSpaces: InstantMeetSpace[] = [];
  let checkedRepliesAt: string | undefined;
  const limits = workspace.dailyLimits;
  const agent = workspace.businessAgent;

  if (!agent) {
    activities.push(
      makeActivity({
        type: 'error',
        channel: 'system',
        title: 'Cycle skipped: Business Agent missing',
        detail: 'Analyze your business website in Step 2 before running autonomous campaigns.',
        status: 'skipped',
        isTest,
      })
    );
    return { leads, newLeads, newSources, outreachEntries, activities, usage, newMeetSpaces, ranAt };
  }

  const smtpLive = isSmtpReady(workspace, status);
  const waLive = isWhatsAppReady(workspace, status);
  const latestMeetUrl = workspace.meetSpaces[0]?.meetingUri || '';

  // 0. Check Gmail & WhatsApp replies for active leads, read mindset, reply & auto-book if agreed
  if (workspace.automation.autoCheckReplies !== false) {
    const replyResult = await checkAndProcessReplies({
      token,
      ownerEmail,
      workspace: { ...workspace, leads, dailyUsage: usage },
      status,
      onAuthExpired: params.onAuthExpired,
    });
    leads = replyResult.leads;
    usage = replyResult.usage;
    outreachEntries.push(...replyResult.outreachEntries);
    activities.push(...replyResult.activities);
    newMeetSpaces.push(...replyResult.newMeetSpaces);
    checkedRepliesAt = replyResult.checkedAt;
  }

  // 1. Collect new leads (strictly local small-scale / SMB non-IT businesses)
  if (workspace.automation.autoCollectLeads) {
    const defaultSmbQueries = [
      'small enterprises and local manufacturing businesses',
      'small furniture tile and electronics showrooms',
      'private schools tutorials and tuition centers',
      'small independent dental clinics and diagnostic centers',
      'local interior designers boutiques and salons',
      'local bakeries cafes family restaurants and catering',
      'local fitness gyms coaching institutes and real estate brokers',
    ];
    const cleanAgentQueries = agent.suggestedLeadQueries.filter(
      (q) =>
        q.trim().length > 0 &&
        !/\b(saas|software|it compan|tech startup|app dev|web dev|ecommerce platform|e-commerce platform|marketplace|enterprise)\b/i.test(
          q
        )
    );
    const queryPool = cleanAgentQueries.length ? cleanAgentQueries : defaultSmbQueries;
    const queryIndex = Math.floor(Date.now() / (60 * 1000)) % queryPool.length;
    const query = queryPool[queryIndex];
    const desiredCount = Math.min(workspace.toolConfig.leadSearch.leadsPerSearch || 4, 5);
    const leadLimitCheck = checkToolLimit(usage, limits, 'leads', 1);
    const creditCheck = checkToolLimit(usage, limits, 'aiCredits', AI_CREDIT_COSTS.searchLeads);

    if (!leadLimitCheck.allowed || !creditCheck.allowed) {
      activities.push(
        makeActivity({
          type: 'limit',
          channel: 'system',
          title: 'Lead collection paused by daily limit',
          detail: !leadLimitCheck.allowed
            ? leadLimitCheck.message || 'Lead daily limit reached.'
            : creditCheck.message || 'AI credit daily limit reached.',
          status: 'skipped',
          isTest,
        })
      );
    } else {
      const fetchCount = Math.min(desiredCount, leadLimitCheck.remaining);
      try {
        const res = await apiRequest<{
          leads: Array<{
            companyName: string;
            website?: string;
            industry?: string;
            location?: string;
            address?: string;
            contactName?: string;
            contactRole?: string;
            contactEmail?: string;
            secondaryEmails?: string[];
            phone?: string;
            whatsappNumber?: string;
            socials?: Lead['socials'];
            fitReason?: string;
            enrichmentStatus?: Lead['enrichmentStatus'];
            needsWebsite?: boolean;
            recommendedService?: string;
            serviceCategoryReason?: string;
            websiteCheckedAt?: string;
            auditWeaknesses?: string[];
            auditSummary?: string;
          }>;
          sources?: GroundedSource[];
          filteredInvalidCount?: number;
          filteredBigOrTechCount?: number;
          enrichedCount?: number;
        }>('/api/leads/search', token, {
          method: 'POST',
          body: JSON.stringify({
            query,
            region: workspace.toolConfig.leadSearch.defaultRegion || 'India',
            count: fetchCount,
            businessSummary: agent.summary,
            services: agent.services,
            ...getAiRoutingPayload(workspace),
          }),
        });

        usage = incrementDailyUsage(usage, 'aiCredits', AI_CREDIT_COSTS.searchLeads);

        const existingKeys = new Set(
          leads.map((l) => `${l.companyName.toLowerCase()}|${(l.website || '').toLowerCase()}`)
        );
        const discovered: Lead[] = [];
        for (const item of res.leads || []) {
          const key = `${item.companyName.toLowerCase()}|${(item.website || '').toLowerCase()}`;
          if (existingKeys.has(key)) continue;
          existingKeys.add(key);
          discovered.push({
            id: crypto.randomUUID(),
            companyName: item.companyName,
            website: item.website || '',
            industry: item.industry || agent.industry,
            location: item.location || workspace.toolConfig.leadSearch.defaultRegion,
            address: item.address || '',
            contactName: item.contactName || '',
            contactRole: item.contactRole || '',
            contactEmail: item.contactEmail || '',
            secondaryEmails: item.secondaryEmails || [],
            phone: item.phone || '',
            whatsappNumber: item.whatsappNumber || '',
            socials: item.socials || {},
            fitReason: item.fitReason || '',
            enrichmentStatus: item.enrichmentStatus,
            needsWebsite: item.needsWebsite,
            recommendedService: item.recommendedService,
            serviceCategoryReason: item.serviceCategoryReason,
            websiteCheckedAt: item.websiteCheckedAt,
            auditWeaknesses: item.auditWeaknesses,
            auditSummary: item.auditSummary,
            status: 'new',
            discoveredAt: ranAt,
            followUpCount: 0,
          });
        }

        if (discovered.length > 0) {
          usage = incrementDailyUsage(usage, 'leads', discovered.length);
          newLeads.push(...discovered);
          leads = [...discovered, ...leads];
        }
        if (Array.isArray(res.sources)) {
          newSources.push(...res.sources);
        }

        const extraNotes = [
          res.enrichedCount ? `enriched ${res.enrichedCount} from website` : '',
          res.filteredBigOrTechCount
            ? `blocked ${res.filteredBigOrTechCount} big/IT/SaaS lead(s)`
            : '',
          res.filteredInvalidCount
            ? `filtered ${res.filteredInvalidCount} invalid lead(s)`
            : '',
        ]
          .filter(Boolean)
          .join(', ');

        activities.push(
          makeActivity({
            type: 'leads',
            channel: 'system',
            title: `Collected ${discovered.length} new lead(s)`,
            detail: `Query: "${query}" (${workspace.toolConfig.leadSearch.defaultRegion || 'Global'})${
              extraNotes ? ` · ${extraNotes}` : ''
            }.`,
            status: discovered.length > 0 ? 'success' : 'skipped',
            isTest,
          })
        );
      } catch (err: unknown) {
        const apiErr = err as { status?: number; message?: string };
        if (apiErr.status === 401) {
          params.onAuthExpired();
          throw err;
        }
        activities.push(
          makeActivity({
            type: 'error',
            channel: 'system',
            title: 'Lead collection paused (continuing cycle)',
            detail: apiErr.message || 'Could not run lead search.',
            status: 'failed',
            isTest,
          })
        );
      }
    }
  }

  // 2. Launch unique campaigns for up to 2 'new' leads
  if (workspace.automation.autoStartCampaigns) {
    const newTargets = leads.filter((l) => l.status === 'new').slice(0, 2);
    for (const target of newTargets) {
      const creditCheck = checkToolLimit(
        usage,
        limits,
        'aiCredits',
        AI_CREDIT_COSTS.uniqueCampaign
      );
      if (!creditCheck.allowed) {
        activities.push(
          makeActivity({
            type: 'limit',
            leadId: target.id,
            leadCompany: target.companyName,
            channel: 'system',
            title: 'Unique campaign paused (AI credit limit)',
            detail: creditCheck.message || 'AI credit daily limit reached.',
            status: 'skipped',
            isTest,
          })
        );
        break;
      }

      const draft = await generateCampaignWithResilience({
        token,
        workspace,
        mode: 'campaign',
        followUpStep: 1,
        lead: target,
        meetingLink: latestMeetUrl,
        ctaGoal: workspace.aiConfig.ctaGoal,
        onAuthExpired: params.onAuthExpired,
      });
      if (!draft.fallbackUsed) {
        usage = incrementDailyUsage(usage, 'aiCredits', AI_CREDIT_COSTS.uniqueCampaign);
      }

      const recipientEmail = isTest ? testContact.email : target.contactEmail;
      const recipientPhone = isTest
        ? testContact.phone
        : (target.whatsappNumber || target.phone || '').replace(/[^\d+]/g, '');

      let sentAny = false;
      const rawEmailBody = workspace.toolConfig.smtp.signature
        ? `${draft.emailBody}\n\n${workspace.toolConfig.smtp.signature}`
        : draft.emailBody;
      const finalEmailSubject = formatTestEmailPrefix(draft.emailSubject, target, isTest);
      const finalEmailBody = formatTestEmailBody(rawEmailBody, target, isTest);
      const finalWaBody = formatTestWhatsAppBody(draft.whatsappBody, target, isTest);

      if (smtpLive && recipientEmail) {
        const emailLimit = checkToolLimit(usage, limits, 'emails', 1);
        if (emailLimit.allowed) {
          try {
            await apiRequest('/api/smtp/send', token, {
              method: 'POST',
              body: JSON.stringify({
                to: recipientEmail,
                subject: finalEmailSubject,
                body: finalEmailBody,
                senderName: workspace.toolConfig.smtp.senderName || agent.companyName,
                replyTo: workspace.toolConfig.smtp.replyTo.trim() || undefined,
                host: workspace.toolConfig.smtp.host.trim() || undefined,
                port: Number(workspace.toolConfig.smtp.port) || 465,
                user: workspace.toolConfig.smtp.user.trim() || undefined,
              }),
            });
            usage = incrementDailyUsage(usage, 'emails', 1);
            sentAny = true;
            outreachEntries.push({
              id: crypto.randomUUID(),
              leadId: target.id,
              leadCompany: isTest ? `${target.companyName} (TEST)` : target.companyName,
              channel: 'email',
              recipient: recipientEmail,
              subject: finalEmailSubject,
              body: finalEmailBody,
              status: 'sent',
              isTest,
              sentAt: ranAt,
            });
          } catch (err: unknown) {
            const apiErr = err as { status?: number; message?: string };
            if (apiErr.status === 401) {
              params.onAuthExpired();
              throw err;
            }
            outreachEntries.push({
              id: crypto.randomUUID(),
              leadId: target.id,
              leadCompany: isTest ? `${target.companyName} (TEST)` : target.companyName,
              channel: 'email',
              recipient: recipientEmail,
              subject: finalEmailSubject,
              body: finalEmailBody,
              status: 'failed',
              errorMessage: apiErr.message || 'SMTP send failed',
              isTest,
              sentAt: ranAt,
            });
          }
        }
      }

      if (waLive && /^\+?\d{7,16}$/.test(recipientPhone)) {
        const waLimit = checkToolLimit(usage, limits, 'whatsapp', 1);
        if (waLimit.allowed) {
          try {
            await apiRequest('/api/whatsapp/send', token, {
              method: 'POST',
              body: JSON.stringify({
                to: recipientPhone,
                body: finalWaBody,
                phoneNumberId: workspace.toolConfig.whatsapp.phoneNumberId.trim() || undefined,
              }),
            });
            usage = incrementDailyUsage(usage, 'whatsapp', 1);
            sentAny = true;
            outreachEntries.push({
              id: crypto.randomUUID(),
              leadId: target.id,
              leadCompany: isTest ? `${target.companyName} (TEST)` : target.companyName,
              channel: 'whatsapp',
              recipient: recipientPhone,
              subject: '',
              body: finalWaBody,
              status: 'sent',
              isTest,
              sentAt: ranAt,
            });
          } catch (err: unknown) {
            const apiErr = err as { status?: number; message?: string };
            if (apiErr.status === 401) {
              params.onAuthExpired();
              throw err;
            }
            outreachEntries.push({
              id: crypto.randomUUID(),
              leadId: target.id,
              leadCompany: isTest ? `${target.companyName} (TEST)` : target.companyName,
              channel: 'whatsapp',
              recipient: recipientPhone,
              subject: '',
              body: finalWaBody,
              status: 'failed',
              errorMessage: apiErr.message || 'WhatsApp send failed',
              isTest,
              sentAt: ranAt,
            });
          }
        }
      }

      const campaignLogAdditions: LeadMessage[] = [];
      if (sentAny && smtpLive && recipientEmail) {
        campaignLogAdditions.push({
          id: crypto.randomUUID(),
          direction: 'outbound',
          channel: 'email',
          from: workspace.toolConfig.smtp.user || agent.companyName,
          subject: finalEmailSubject,
          body: finalEmailBody,
          timestamp: ranAt,
          isTest,
        });
      }
      if (sentAny && waLive && /^\+?\d{7,16}$/.test(recipientPhone)) {
        campaignLogAdditions.push({
          id: crypto.randomUUID(),
          direction: 'outbound',
          channel: 'whatsapp',
          from: agent.companyName,
          body: finalWaBody,
          timestamp: ranAt,
          isTest,
        });
      }

      leads = leads.map((l) =>
        l.id === target.id
          ? {
              ...l,
              status: sentAny ? 'contacted' : 'drafted',
              campaignName: draft.campaignName,
              followUpCount: sentAny ? 1 : l.followUpCount || 0,
              lastContactedAt: sentAny ? ranAt : l.lastContactedAt,
              conversationLog: campaignLogAdditions.length
                ? [...(l.conversationLog || []), ...campaignLogAdditions].slice(-30)
                : l.conversationLog,
              campaignDraft: {
                emailSubject: finalEmailSubject,
                emailBody: finalEmailBody,
                whatsappBody: finalWaBody,
              },
            }
          : l
      );

      activities.push(
        makeActivity({
          type: 'campaign',
          leadId: target.id,
          leadCompany: target.companyName,
          channel: sentAny ? 'email' : 'system',
          title: `${isTest ? '[TEST] ' : ''}Campaign "${draft.campaignName}" ${sentAny ? 'launched' : 'drafted'}`,
          detail: sentAny
            ? `Sent to ${isTest ? `${testContact.email} / ${testContact.phone}` : target.companyName}${draft.fallbackUsed ? ' (smart template used after AI limit)' : ''}.`
            : `Saved unique Gmail + WhatsApp copy for ${target.companyName}${draft.fallbackUsed ? ' (smart template fallback)' : ''}.`,
          status: sentAny ? 'success' : 'drafted',
          isTest,
        })
      );

      await pauseMs(750);
    }
  }

  // 3. Follow-up Rule: Day 1 campaign #1 -> no reply after 1 day = Day 2 retry (#2) -> still no reply after 1 day = mark 'no-response'
  if (workspace.automation.autoFollowUp) {
    const gapMs = Math.max(1, workspace.aiConfig.followUpGapDays || 1) * 24 * 60 * 60 * 1000;
    const maxTouches = Math.min(2, Math.max(1, workspace.aiConfig.maxFollowUps || 2));
    const nowMs = Date.now();
    const dueLeads = leads
      .filter((l) => {
        if (l.status !== 'contacted' && l.status !== 'drafted') return false;
        // Never send cold follow-up retry if the client has already replied
        if (l.lastReplyAt) return false;
        if ((l.followUpCount || 0) >= maxTouches) return false;
        const lastRef = l.lastContactedAt || l.discoveredAt;
        const lastMs = Date.parse(lastRef);
        return Number.isFinite(lastMs) && nowMs - lastMs >= gapMs;
      })
      .slice(0, 2);

    for (const target of dueLeads) {
      const creditCheck = checkToolLimit(
        usage,
        limits,
        'aiCredits',
        AI_CREDIT_COSTS.followUpMessage
      );
      if (!creditCheck.allowed) {
        activities.push(
          makeActivity({
            type: 'limit',
            leadId: target.id,
            leadCompany: target.companyName,
            channel: 'system',
            title: 'Follow-up check paused (AI credit limit)',
            detail: creditCheck.message || 'AI credit daily limit reached.',
            status: 'skipped',
            isTest,
          })
        );
        break;
      }

      const nextStep = (target.followUpCount || 0) + 1;
      const priorSummary = workspace.outreachLog
        .filter((item) => item.leadId === target.id)
        .slice(0, 3)
        .map((item) => `${item.channel}: ${item.subject || item.body.slice(0, 70)}`)
        .join(' | ');

      const draft = await generateCampaignWithResilience({
        token,
        workspace,
        mode: 'followup',
        followUpStep: nextStep,
        lead: target,
        meetingLink: latestMeetUrl,
        previousTouchSummary: priorSummary,
        ctaGoal: 'Invite them to a short Google Meet call to walk through next steps',
        onAuthExpired: params.onAuthExpired,
      });
      if (!draft.fallbackUsed) {
        usage = incrementDailyUsage(usage, 'aiCredits', AI_CREDIT_COSTS.followUpMessage);
      }

      const recipientEmail = isTest ? testContact.email : target.contactEmail;
      const recipientPhone = isTest
        ? testContact.phone
        : (target.whatsappNumber || target.phone || '').replace(/[^\d+]/g, '');

      let sentAny = false;
      const rawEmailBody = workspace.toolConfig.smtp.signature
        ? `${draft.emailBody}\n\n${workspace.toolConfig.smtp.signature}`
        : draft.emailBody;
      const finalEmailSubject = formatTestEmailPrefix(draft.emailSubject, target, isTest);
      const finalEmailBody = formatTestEmailBody(rawEmailBody, target, isTest);
      const finalWaBody = formatTestWhatsAppBody(draft.whatsappBody, target, isTest);

      if (smtpLive && recipientEmail) {
        const emailLimit = checkToolLimit(usage, limits, 'emails', 1);
        if (emailLimit.allowed) {
          try {
            await apiRequest('/api/smtp/send', token, {
              method: 'POST',
              body: JSON.stringify({
                to: recipientEmail,
                subject: finalEmailSubject,
                body: finalEmailBody,
                senderName: workspace.toolConfig.smtp.senderName || agent.companyName,
                replyTo: workspace.toolConfig.smtp.replyTo.trim() || undefined,
                host: workspace.toolConfig.smtp.host.trim() || undefined,
                port: Number(workspace.toolConfig.smtp.port) || 465,
                user: workspace.toolConfig.smtp.user.trim() || undefined,
              }),
            });
            usage = incrementDailyUsage(usage, 'emails', 1);
            sentAny = true;
            outreachEntries.push({
              id: crypto.randomUUID(),
              leadId: target.id,
              leadCompany: isTest ? `${target.companyName} (TEST)` : target.companyName,
              channel: 'email',
              recipient: recipientEmail,
              subject: finalEmailSubject,
              body: finalEmailBody,
              status: 'sent',
              isTest,
              sentAt: ranAt,
            });
          } catch {
            // Recorded at summary level below
          }
        }
      }

      if (waLive && /^\+?\d{7,16}$/.test(recipientPhone)) {
        const waLimit = checkToolLimit(usage, limits, 'whatsapp', 1);
        if (waLimit.allowed) {
          try {
            await apiRequest('/api/whatsapp/send', token, {
              method: 'POST',
              body: JSON.stringify({
                to: recipientPhone,
                body: finalWaBody,
                phoneNumberId: workspace.toolConfig.whatsapp.phoneNumberId.trim() || undefined,
              }),
            });
            usage = incrementDailyUsage(usage, 'whatsapp', 1);
            sentAny = true;
            outreachEntries.push({
              id: crypto.randomUUID(),
              leadId: target.id,
              leadCompany: isTest ? `${target.companyName} (TEST)` : target.companyName,
              channel: 'whatsapp',
              recipient: recipientPhone,
              subject: '',
              body: finalWaBody,
              status: 'sent',
              isTest,
              sentAt: ranAt,
            });
          } catch {
            // Recorded at summary level below
          }
        }
      }

      const retryLogAdditions: LeadMessage[] = [];
      if (sentAny && smtpLive && recipientEmail) {
        retryLogAdditions.push({
          id: crypto.randomUUID(),
          direction: 'outbound',
          channel: 'email',
          from: workspace.toolConfig.smtp.user || agent.companyName,
          subject: finalEmailSubject,
          body: finalEmailBody,
          timestamp: ranAt,
          isTest,
        });
      }
      if (sentAny && waLive && /^\+?\d{7,16}$/.test(recipientPhone)) {
        retryLogAdditions.push({
          id: crypto.randomUUID(),
          direction: 'outbound',
          channel: 'whatsapp',
          from: agent.companyName,
          body: finalWaBody,
          timestamp: ranAt,
          isTest,
        });
      }

      leads = leads.map((l) =>
        l.id === target.id
          ? {
              ...l,
              status: sentAny ? 'contacted' : l.status,
              followUpCount: sentAny ? nextStep : l.followUpCount || 0,
              lastContactedAt: sentAny ? ranAt : l.lastContactedAt,
              conversationLog: retryLogAdditions.length
                ? [...(l.conversationLog || []), ...retryLogAdditions].slice(-30)
                : l.conversationLog,
              campaignDraft: {
                emailSubject: finalEmailSubject,
                emailBody: finalEmailBody,
                whatsappBody: finalWaBody,
              },
            }
          : l
      );

      activities.push(
        makeActivity({
          type: 'followup',
          leadId: target.id,
          leadCompany: target.companyName,
          channel: sentAny ? 'whatsapp' : 'system',
          title: `${isTest ? '[TEST] ' : ''}Next-day retry pitch #${nextStep} ${sentAny ? 'sent' : 'drafted'} for ${target.companyName}`,
          detail: sentAny
            ? `No reply to Day 1 campaign — sent final retry pitch to ${isTest ? `${testContact.email} / ${testContact.phone}` : target.companyName}${draft.fallbackUsed ? ' (smart template fallback)' : ''}.`
            : `Next-day retry copy saved${draft.fallbackUsed ? ' (smart template fallback)' : ''}.`,
          status: sentAny ? 'success' : 'drafted',
          isTest,
        })
      );

      await pauseMs(750);
    }

    // 4. Mark leads with NO reply after Day 2 retry pitch as 'no-response' and stop outreach
    const staleNoReplyLeads = leads.filter((l) => {
      if (l.status !== 'contacted') return false;
      if (l.lastReplyAt) return false;
      if ((l.followUpCount || 0) < maxTouches) return false;
      const lastRef = l.lastContactedAt || l.discoveredAt;
      const lastMs = Date.parse(lastRef);
      return Number.isFinite(lastMs) && nowMs - lastMs >= gapMs;
    });

    if (staleNoReplyLeads.length > 0) {
      const noReplyIds = new Set(staleNoReplyLeads.map((l) => l.id));
      leads = leads.map((l) =>
        noReplyIds.has(l.id) ? { ...l, status: 'no-response' } : l
      );
      for (const staleLead of staleNoReplyLeads) {
        activities.push(
          makeActivity({
            type: 'no-response',
            leadId: staleLead.id,
            leadCompany: staleLead.companyName,
            channel: 'system',
            title: `${isTest ? '[TEST] ' : ''}Marked No Response — ${staleLead.companyName}`,
            detail: `No reply received after Day 1 campaign and Day 2 retry pitch (${maxTouches} touch(es)). Outreach stopped.`,
            status: 'skipped',
            isTest,
          })
        );
      }
    }
  }

  return {
    leads,
    newLeads,
    newSources,
    outreachEntries,
    activities,
    usage,
    newMeetSpaces,
    checkedRepliesAt,
    ranAt,
  };
}

/**
 * Full end-to-end Test Run:
 * Clones original Stage 1 lead(s) as new lead(s) prefixed with "TEST - " (never modifying originals),
 * runs them through the complete autonomous pipeline (Unique Campaign -> Follow-up -> Google Calendar + Meet Booking -> Admin Summary),
 * and routes 100% of external outreach & calendar invites to the configured test contact.
 */
export async function runAutonomousTestCycle(params: {
  token: string;
  ownerEmail: string;
  workspace: WorkspaceState;
  status: IntegrationsStatus | null;
  maxLeads?: number;
  advanceLeadStatus?: boolean;
  onProgress?: (label: string) => void;
  onAuthExpired: () => void;
}): Promise<CycleResult> {
  const {
    token,
    ownerEmail,
    workspace,
    status,
    maxLeads = 1,
    advanceLeadStatus = true,
    onProgress,
  } = params;
  const ranAt = new Date().toISOString();
  const testContact = getTestContact(workspace);
  let usage: DailyUsageRecord = { ...workspace.dailyUsage };
  let leads = [...workspace.leads];
  const newLeads: Lead[] = [];
  const outreachEntries: OutreachLogEntry[] = [];
  const activities: CampaignActivityEntry[] = [];
  const newMeetSpaces: InstantMeetSpace[] = [];
  const limits = workspace.dailyLimits;
  const agent = workspace.businessAgent;

  const businessName = agent?.companyName || 'Sales Agent';
  const smtpLive = isSmtpReady(workspace, status);
  const waLive = isWhatsAppReady(workspace, status);

  const isTestClone = (l: Lead) => /^test\s*[-–·:]/i.test(l.companyName.trim());
  const originalStage1 = leads.filter((l) => l.status === 'new' && !isTestClone(l));
  const fallbackOriginals = leads.filter((l) => !isTestClone(l));
  let sourceLeads = (originalStage1.length > 0 ? originalStage1 : fallbackOriginals).slice(
    0,
    Math.max(1, maxLeads)
  );

  // If no original lead is available yet, auto-generate fresh small-business lead(s) from Tamil Nadu
  if (sourceLeads.length === 0) {
    const tnQueries = [
      'small enterprises and local showrooms in Tamil Nadu',
      'private schools tutorials and tuition centers in Tamil Nadu',
      'small dental clinics salons and boutiques in Tamil Nadu',
    ];
    const pickedQuery = tnQueries[Math.floor(Date.now() / 1000) % tnQueries.length];
    onProgress?.('No leads in list — finding a small business lead from Tamil Nadu…');
    try {
      const searchRes = await apiRequest<{
        leads: Array<{
          companyName: string;
          website?: string;
          industry?: string;
          location?: string;
          address?: string;
          contactName?: string;
          contactRole?: string;
          contactEmail?: string;
          secondaryEmails?: string[];
          phone?: string;
          whatsappNumber?: string;
          socials?: Lead['socials'];
          fitReason?: string;
          enrichmentStatus?: Lead['enrichmentStatus'];
          needsWebsite?: boolean;
          recommendedService?: string;
          serviceCategoryReason?: string;
          websiteCheckedAt?: string;
          auditWeaknesses?: string[];
          auditSummary?: string;
        }>;
      }>('/api/leads/search', token, {
        method: 'POST',
        body: JSON.stringify({
          query: pickedQuery,
          region: 'Tamil Nadu, India',
          count: 3,
          businessSummary: agent?.summary || '',
          services: agent?.services || ['Website Development', 'Digital Marketing'],
          ...getAiRoutingPayload(workspace),
        }),
      });
      if (Array.isArray(searchRes.leads) && searchRes.leads.length > 0) {
        usage = incrementDailyUsage(usage, 'aiCredits', AI_CREDIT_COSTS.searchLeads);
        const generated: Lead[] = searchRes.leads
          .slice(0, Math.max(1, maxLeads))
          .map((item) => ({
            id: crypto.randomUUID(),
            companyName: item.companyName,
            website: item.website || '',
            industry: item.industry || 'Small Business',
            location: item.location || 'Tamil Nadu, India',
            address: item.address || '',
            contactName: item.contactName || '',
            contactRole: item.contactRole || '',
            contactEmail: item.contactEmail || '',
            secondaryEmails: item.secondaryEmails || [],
            phone: item.phone || '',
            whatsappNumber: item.whatsappNumber || '',
            socials: item.socials || {},
            fitReason: item.fitReason || '',
            enrichmentStatus: item.enrichmentStatus,
            needsWebsite: item.needsWebsite,
            recommendedService: item.recommendedService,
            serviceCategoryReason: item.serviceCategoryReason,
            websiteCheckedAt: item.websiteCheckedAt,
            auditWeaknesses: item.auditWeaknesses,
            auditSummary: item.auditSummary,
            status: 'new',
            discoveredAt: ranAt,
            followUpCount: 0,
          }));
        usage = incrementDailyUsage(usage, 'leads', generated.length);
        newLeads.push(...generated);
        leads = [...generated, ...leads];
        sourceLeads = generated;
        activities.push(
          makeActivity({
            type: 'leads',
            leadId: generated[0].id,
            leadCompany: generated[0].companyName,
            channel: 'system',
            title: `[TEST] Auto-generated ${generated.length} Tamil Nadu SMB lead(s)`,
            detail: `Found ${generated.map((l) => l.companyName).join(', ')} using query "${pickedQuery}".`,
            status: 'success',
            isTest: true,
          })
        );
      }
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        params.onAuthExpired();
        throw err;
      }
      activities.push(
        makeActivity({
          type: 'error',
          channel: 'system',
          title: '[TEST] Tamil Nadu lead search fell back to sample',
          detail: apiErr.message || 'Lead search unavailable — using a Tamil Nadu SMB test template.',
          status: 'drafted',
          isTest: true,
        })
      );
    }

    if (sourceLeads.length === 0) {
      sourceLeads = [
        {
          id: crypto.randomUUID(),
          companyName: 'Sri Murugan Interiors & Showroom',
          website: '',
          industry: 'Interior Design & Showroom',
          location: 'Coimbatore, Tamil Nadu',
          address: 'Coimbatore, Tamil Nadu, India',
          contactName: 'Owner',
          contactRole: 'Proprietor',
          contactEmail: testContact.email,
          secondaryEmails: [],
          phone: testContact.phone,
          whatsappNumber: testContact.phone,
          socials: {},
          needsWebsite: true,
          recommendedService: 'Website Development',
          serviceCategoryReason: 'Local showroom with no website — strong fit for Website Development and local Digital Marketing.',
          fitReason: 'Sample Tamil Nadu small-business showroom generated for Test Run.',
          auditWeaknesses: [
            'No website listed — losing Google Search visibility and local customer inquiries.',
          ],
          auditSummary: 'Strong candidate for Website Development outreach.',
          status: 'new',
          discoveredAt: ranAt,
          followUpCount: 0,
        },
      ];
    }
  }

  // Clone each selected original lead as a brand-new "TEST - <Name>" lead so originals are NEVER modified
  const clonedTargets: Lead[] = sourceLeads.map((orig) => ({
    ...orig,
    id: crypto.randomUUID(),
    companyName: `TEST - ${orig.companyName}`,
    contactEmail: testContact.email,
    secondaryEmails: [],
    phone: testContact.phone,
    whatsappNumber: testContact.phone,
    status: 'new',
    discoveredAt: ranAt,
    followUpCount: 0,
    lastContactedAt: undefined,
    lastReplyAt: undefined,
    lastReplyChannel: undefined,
    lastReplySentiment: undefined,
    lastReplySummary: undefined,
    conversationLog: [],
    campaignName: undefined,
    campaignDraft: undefined,
    meetingUrl: undefined,
    meetingStartIso: undefined,
    adminSummarySentAt: undefined,
  }));

  newLeads.push(...clonedTargets);
  leads = [...clonedTargets, ...leads];

  activities.push(
    makeActivity({
      type: 'leads',
      leadId: clonedTargets[0].id,
      leadCompany: clonedTargets[0].companyName,
      channel: 'system',
      title: `[TEST] Cloned ${clonedTargets.length} lead(s) as New`,
      detail: `Created ${clonedTargets.map((l) => l.companyName).join(', ')} with test contact (${testContact.email} · ${testContact.phone}). Original lead(s) remain untouched.`,
      status: 'success',
      isTest: true,
    })
  );

  for (let idx = 0; idx < clonedTargets.length; idx++) {
    const target = clonedTargets[idx];
    const prefix = `[${idx + 1}/${clonedTargets.length}] ${target.companyName}`;

    // STEP 1 ONLY: Generate & send first campaign message — wait for client reply before follow-up, meeting booking, or admin summary
    onProgress?.(`${prefix} — Sending Step 1 Campaign to ${testContact.email} & ${testContact.phone}…`);
    const meetingUrl = workspace.meetSpaces[0]?.meetingUri || '';
    const campaignDraft = await generateCampaignWithResilience({
      token,
      workspace,
      mode: 'campaign',
      followUpStep: 1,
      lead: target,
      meetingLink: meetingUrl,
      ctaGoal: workspace.aiConfig.ctaGoal,
      onAuthExpired: params.onAuthExpired,
    });
    if (!campaignDraft.fallbackUsed) {
      usage = incrementDailyUsage(usage, 'aiCredits', AI_CREDIT_COSTS.uniqueCampaign);
    }
    const campaignName = campaignDraft.campaignName;

    const rawCampaignEmail = workspace.toolConfig.smtp.signature
      ? `${campaignDraft.emailBody}\n\n${workspace.toolConfig.smtp.signature}`
      : campaignDraft.emailBody;
    const latestEmailSubject = formatTestEmailPrefix(campaignDraft.emailSubject, target, true);
    const latestEmailBody = formatTestEmailBody(rawCampaignEmail, target, true);
    const latestWaBody = formatTestWhatsAppBody(campaignDraft.whatsappBody, target, true);

    let emailSent = false;
    let waSent = false;
    let emailError = '';
    let waError = '';

    if (smtpLive) {
      const emailLimit = checkToolLimit(usage, limits, 'emails', 1);
      if (emailLimit.allowed) {
        try {
          await apiRequest('/api/smtp/send', token, {
            method: 'POST',
            body: JSON.stringify({
              to: testContact.email,
              subject: latestEmailSubject,
              body: latestEmailBody,
              senderName: workspace.toolConfig.smtp.senderName || businessName,
              replyTo: workspace.toolConfig.smtp.replyTo.trim() || undefined,
              host: workspace.toolConfig.smtp.host.trim() || undefined,
              port: Number(workspace.toolConfig.smtp.port) || 465,
              user: workspace.toolConfig.smtp.user.trim() || undefined,
            }),
          });
          usage = incrementDailyUsage(usage, 'emails', 1);
          emailSent = true;
          outreachEntries.push({
            id: crypto.randomUUID(),
            leadId: target.id,
            leadCompany: `${target.companyName} (TEST · Campaign #1)`,
            channel: 'email',
            recipient: testContact.email,
            subject: latestEmailSubject,
            body: latestEmailBody,
            status: 'sent',
            isTest: true,
            sentAt: new Date().toISOString(),
          });
        } catch (err: unknown) {
          const apiErr = err as { status?: number; message?: string };
          if (apiErr.status === 401) {
            params.onAuthExpired();
            throw err;
          }
          emailError = apiErr.message || 'SMTP send failed';
          outreachEntries.push({
            id: crypto.randomUUID(),
            leadId: target.id,
            leadCompany: `${target.companyName} (TEST · Campaign #1)`,
            channel: 'email',
            recipient: testContact.email,
            subject: latestEmailSubject,
            body: latestEmailBody,
            status: 'failed',
            errorMessage: emailError,
            isTest: true,
            sentAt: new Date().toISOString(),
          });
        }
      } else {
        emailError = emailLimit.message || 'Daily email limit reached';
      }
    } else {
      emailError = 'Gmail SMTP not configured or disabled in Tools';
    }

    if (waLive && /^\+?\d{7,16}$/.test(testContact.phone)) {
      const waLimit = checkToolLimit(usage, limits, 'whatsapp', 1);
      if (waLimit.allowed) {
        try {
          await apiRequest('/api/whatsapp/send', token, {
            method: 'POST',
            body: JSON.stringify({
              to: testContact.phone,
              body: latestWaBody,
              phoneNumberId: workspace.toolConfig.whatsapp.phoneNumberId.trim() || undefined,
            }),
          });
          usage = incrementDailyUsage(usage, 'whatsapp', 1);
          waSent = true;
          outreachEntries.push({
            id: crypto.randomUUID(),
            leadId: target.id,
            leadCompany: `${target.companyName} (TEST · Campaign #1)`,
            channel: 'whatsapp',
            recipient: testContact.phone,
            subject: '',
            body: latestWaBody,
            status: 'sent',
            isTest: true,
            sentAt: new Date().toISOString(),
          });
        } catch (err: unknown) {
          const apiErr = err as { status?: number; message?: string };
          if (apiErr.status === 401) {
            params.onAuthExpired();
            throw err;
          }
          waError = apiErr.message || 'WhatsApp send failed';
          outreachEntries.push({
            id: crypto.randomUUID(),
            leadId: target.id,
            leadCompany: `${target.companyName} (TEST · Campaign #1)`,
            channel: 'whatsapp',
            recipient: testContact.phone,
            subject: '',
            body: latestWaBody,
            status: 'failed',
            errorMessage: waError,
            isTest: true,
            sentAt: new Date().toISOString(),
          });
        }
      } else {
        waError = waLimit.message || 'Daily WhatsApp limit reached';
      }
    } else {
      waError = !waLive ? 'WhatsApp not configured or disabled in Tools' : 'Invalid test phone number';
    }

    const sentAny = emailSent || waSent;
    const channelParts: string[] = [];
    channelParts.push(emailSent ? `Gmail sent to ${testContact.email}` : `Gmail failed: ${emailError}`);
    channelParts.push(waSent ? `WhatsApp sent to ${testContact.phone}` : `WhatsApp failed: ${waError}`);

    activities.push(
      makeActivity({
        type: 'campaign',
        leadId: target.id,
        leadCompany: target.companyName,
        channel: emailSent ? 'email' : waSent ? 'whatsapp' : 'system',
        title: `[TEST] Campaign #1 "${campaignName}" ${sentAny ? 'sent — awaiting reply' : 'failed to send'}`,
        detail: `${channelParts.join(' · ')}.${
          sentAny
            ? ' Waiting for client reply (follow-up, Calendar booking & admin summary will trigger only after reply analysis or next-day retry).'
            : ''
        }${campaignDraft.fallbackUsed ? ' Used smart template fallback.' : ''}`,
        status: sentAny ? 'success' : 'failed',
        isTest: true,
      })
    );

    const testConv: LeadMessage[] = [];
    if (emailSent) {
      testConv.push({
        id: crypto.randomUUID(),
        direction: 'outbound',
        channel: 'email',
        from: workspace.toolConfig.smtp.user || businessName,
        subject: latestEmailSubject,
        body: latestEmailBody,
        timestamp: ranAt,
        isTest: true,
      });
    }
    if (waSent) {
      testConv.push({
        id: crypto.randomUUID(),
        direction: 'outbound',
        channel: 'whatsapp',
        from: businessName,
        body: latestWaBody,
        timestamp: new Date().toISOString(),
        isTest: true,
      });
    }

    leads = leads.map((l) =>
      l.id === target.id
        ? {
            ...l,
            campaignName,
            campaignDraft: {
              emailSubject: latestEmailSubject,
              emailBody: latestEmailBody,
              whatsappBody: latestWaBody,
            },
            conversationLog: testConv.length ? testConv : l.conversationLog,
            ...(advanceLeadStatus
              ? {
                  status: sentAny ? 'contacted' : 'drafted',
                  followUpCount: sentAny ? 1 : 0,
                  lastContactedAt: sentAny ? ranAt : undefined,
                }
              : {}),
          }
        : l
    );

    if (idx < clonedTargets.length - 1) {
      await pauseMs(500);
    }
  }

  onProgress?.('');
  return {
    leads,
    newLeads,
    newSources: [],
    outreachEntries,
    activities,
    usage,
    newMeetSpaces,
    ranAt,
  };
}
