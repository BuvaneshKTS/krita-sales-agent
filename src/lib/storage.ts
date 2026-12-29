import type { WorkspaceState } from '../types';
import {
  DEFAULT_KRITA_AGENT_PROFILE,
  DEFAULT_KRITA_BUSINESS_NOTES,
} from './defaultBusinessAgent';
import { createEmptyDailyUsage, normalizeDailyUsage } from './usage';

const STORAGE_PREFIX = 'sales_agent_workspace_v1:';

export const DEFAULT_FALLBACK_CHAIN = [
  { provider: 'openai' as const, model: 'gpt-4o-mini' },
  { provider: 'anthropic' as const, model: 'claude-3-5-haiku-latest' },
  { provider: 'groq' as const, model: 'llama-3.3-70b-versatile' },
  { provider: 'mistral' as const, model: 'mistral-small-latest' },
  { provider: 'openrouter' as const, model: 'meta-llama/llama-3.3-70b-instruct' },
];

export function getDefaultWorkspaceState(): WorkspaceState {
  const detectedTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  return {
    aiConfig: {
      completed: false,
      provider: 'gemini',
      model: 'gemini-helium',
      autoFailover: true,
      fallbackChain: DEFAULT_FALLBACK_CHAIN,
      thinkingLevel: 'medium',
      tone: 'Consultative and concise',
      language: 'English',
      ctaGoal: 'Book a 15-minute discovery call',
      maxFollowUps: 2,
      followUpGapDays: 1,
      includeUnsubscribe: true,
      businessHoursOnly: true,
    },
    businessAgent: DEFAULT_KRITA_AGENT_PROFILE,
    businessNotes: DEFAULT_KRITA_BUSINESS_NOTES,
    toolConfig: {
      completed: false,
      smtp: {
        enabled: true,
        host: 'smtp.gmail.com',
        port: 465,
        user: '',
        senderName: 'Krita Technosolutions',
        replyTo: '',
        signature:
          'Best regards,\nKrita Technosolutions Team\nsupport@kritatechnosolutions.com | +91 70103 13880',
        dailyLimit: 40,
      },
      whatsapp: {
        enabled: true,
        phoneNumberId: '',
        businessAccountId: '',
        defaultTemplateName: '',
        businessDisplayName: 'Krita Technosolutions',
      },
      calendar: {
        enabled: true,
        defaultDurationMinutes: 30,
        bufferMinutes: 10,
        timeZone: detectedTz,
      },
      meet: {
        enabled: true,
        autoCreateLink: true,
      },
      leadSearch: {
        enabled: true,
        defaultRegion: 'Chennai, India',
        leadsPerSearch: 6,
      },
      webhook: {
        enabled: false,
        url: '',
        crmLabel: 'CRM Webhook',
        customHeaderName: '',
        customHeaderValue: '',
        events: {
          agentProfileCreated: true,
          leadDiscovered: true,
          outreachSent: true,
          meetingScheduled: true,
        },
      },
    },
    dailyLimits: {
      aiCredits: 100,
      leads: 25,
      emails: 40,
      whatsapp: 30,
      meetings: 10,
      webhooks: 100,
    },
    dailyUsage: createEmptyDailyUsage(),
    automation: {
      mode: 'manual',
      intervalMinutes: 30,
      autoCollectLeads: true,
      autoStartCampaigns: true,
      autoFollowUp: true,
      autoCheckReplies: true,
      autoNotifyAdminOnMeeting: true,
      adminEmail: 'support@kritatechnosolutions.com',
      adminWhatsapp: '',
      testMode: true,
      testEmail: 'developer.kritatechnosolutions@gmail.com',
      testPhone: '+918072454199',
    },
    leads: [],
    leadSources: [],
    outreachLog: [],
    meetSpaces: [],
    webhookLogs: [],
    activityLog: [],
  };
}

export function loadWorkspaceState(uid: string): WorkspaceState {
  const fallback = getDefaultWorkspaceState();
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${uid}`);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<WorkspaceState>;
    const resolvedAgent = parsed.businessAgent ?? fallback.businessAgent;
    const resolvedNotes =
      parsed.businessAgent != null
        ? parsed.businessNotes ?? ''
        : parsed.businessNotes || fallback.businessNotes;

    return {
      ...fallback,
      ...parsed,
      businessAgent: resolvedAgent,
      businessNotes: resolvedNotes,
      aiConfig: {
        ...fallback.aiConfig,
        ...(parsed.aiConfig || {}),
        fallbackChain:
          Array.isArray(parsed.aiConfig?.fallbackChain) &&
          parsed.aiConfig.fallbackChain.length > 0
            ? parsed.aiConfig.fallbackChain
            : fallback.aiConfig.fallbackChain,
      },
      toolConfig: {
        ...fallback.toolConfig,
        ...(parsed.toolConfig || {}),
        smtp: {
          ...fallback.toolConfig.smtp,
          ...(parsed.toolConfig?.smtp || {}),
          user:
            (parsed.toolConfig?.smtp?.user || '').trim().toLowerCase() ===
            'support@kritatechnosolutions.com'
              ? ''
              : parsed.toolConfig?.smtp?.user || '',
          replyTo:
            (parsed.toolConfig?.smtp?.replyTo || '').trim().toLowerCase() ===
            'support@kritatechnosolutions.com'
              ? ''
              : parsed.toolConfig?.smtp?.replyTo || '',
        },
        whatsapp: { ...fallback.toolConfig.whatsapp, ...(parsed.toolConfig?.whatsapp || {}) },
        calendar: { ...fallback.toolConfig.calendar, ...(parsed.toolConfig?.calendar || {}) },
        meet: { ...fallback.toolConfig.meet, ...(parsed.toolConfig?.meet || {}) },
        leadSearch: { ...fallback.toolConfig.leadSearch, ...(parsed.toolConfig?.leadSearch || {}) },
        webhook: {
          ...fallback.toolConfig.webhook,
          ...(parsed.toolConfig?.webhook || {}),
          events: {
            ...fallback.toolConfig.webhook.events,
            ...(parsed.toolConfig?.webhook?.events || {}),
          },
        },
      },
      dailyLimits: {
        ...fallback.dailyLimits,
        ...(parsed.dailyLimits || {}),
        emails:
          parsed.dailyLimits?.emails ??
          parsed.toolConfig?.smtp?.dailyLimit ??
          fallback.dailyLimits.emails,
      },
      dailyUsage: normalizeDailyUsage(parsed.dailyUsage),
      automation: {
        ...fallback.automation,
        ...(parsed.automation || {}),
        testMode:
          typeof parsed.automation?.testMode === 'boolean'
            ? parsed.automation.testMode
            : fallback.automation.testMode,
        testEmail: parsed.automation?.testEmail || fallback.automation.testEmail,
        testPhone: parsed.automation?.testPhone || fallback.automation.testPhone,
      },
      leads: Array.isArray(parsed.leads) ? parsed.leads : [],
      leadSources: Array.isArray(parsed.leadSources) ? parsed.leadSources : [],
      outreachLog: Array.isArray(parsed.outreachLog) ? parsed.outreachLog : [],
      meetSpaces: Array.isArray(parsed.meetSpaces) ? parsed.meetSpaces : [],
      webhookLogs: Array.isArray(parsed.webhookLogs) ? parsed.webhookLogs : [],
      activityLog: Array.isArray(parsed.activityLog) ? parsed.activityLog : [],
    };
  } catch {
    return fallback;
  }
}

export function saveWorkspaceState(uid: string, state: WorkspaceState): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${uid}`, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors silently
  }
}
