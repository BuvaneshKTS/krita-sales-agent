export type ActiveView =
  | 'overview'
  | 'autopilot'
  | 'ai-config'
  | 'business-agent'
  | 'tools'
  | 'leads'
  | 'lead-detail'
  | 'outreach'
  | 'meetings'
  | 'docs'
  | 'settings';

export type AiProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'groq'
  | 'mistral'
  | 'openrouter';

export type AiModelId = string;
export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface AiProviderSelection {
  provider: AiProviderId;
  model: string;
}

export interface ServedByMeta {
  provider: AiProviderId;
  model: string;
  failovers: Array<{
    provider: AiProviderId;
    model: string;
    reason: string;
  }>;
  groundingUsed?: boolean;
}

export interface AiConfig {
  completed: boolean;
  provider: AiProviderId;
  model: string;
  autoFailover: boolean;
  fallbackChain: AiProviderSelection[];
  thinkingLevel: ThinkingLevel;
  tone: string;
  language: string;
  ctaGoal: string;
  maxFollowUps: number;
  followUpGapDays: number;
  includeUnsubscribe: boolean;
  businessHoursOnly: boolean;
}

export interface GroundedSource {
  url: string;
  title?: string;
}

export interface ObjectionHandler {
  objection: string;
  response: string;
}

export interface BusinessAgentProfile {
  companyName: string;
  tagline: string;
  summary: string;
  industry: string;
  websiteUrl: string;
  services: string[];
  targetAudience: string[];
  painPoints: string[];
  valuePropositions: string[];
  pricingModel: string;
  suggestedLeadQueries: string[];
  discoveryQuestions: string[];
  objectionHandlers: ObjectionHandler[];
  emailTemplate: {
    subject: string;
    body: string;
  };
  whatsappTemplate: string;
  systemPrompt: string;
  analyzedAt: string;
  sources: GroundedSource[];
  servedBy?: ServedByMeta;
}

export type WebhookEventType =
  | 'webhook.test'
  | 'agent.profile_created'
  | 'lead.discovered'
  | 'outreach.sent'
  | 'meeting.scheduled';

export interface WebhookConfig {
  enabled: boolean;
  url: string;
  crmLabel: string;
  customHeaderName: string;
  customHeaderValue: string;
  events: {
    agentProfileCreated: boolean;
    leadDiscovered: boolean;
    outreachSent: boolean;
    meetingScheduled: boolean;
  };
  lastTestedAt?: string;
}

export interface WebhookDeliveryLog {
  id: string;
  event: WebhookEventType;
  url: string;
  status: 'success' | 'failed';
  httpStatus?: number;
  errorMessage?: string;
  deliveredAt: string;
}

export interface ToolConfig {
  completed: boolean;
  smtp: {
    enabled: boolean;
    host: string;
    port: number;
    user: string;
    senderName: string;
    replyTo: string;
    signature: string;
    dailyLimit: number;
    lastVerifiedAt?: string;
  };
  whatsapp: {
    enabled: boolean;
    phoneNumberId: string;
    businessAccountId: string;
    defaultTemplateName: string;
    businessDisplayName: string;
    lastVerifiedAt?: string;
  };
  calendar: {
    enabled: boolean;
    defaultDurationMinutes: number;
    bufferMinutes: number;
    timeZone: string;
  };
  meet: {
    enabled: boolean;
    autoCreateLink: boolean;
  };
  leadSearch: {
    enabled: boolean;
    defaultRegion: string;
    leadsPerSearch: number;
  };
  webhook: WebhookConfig;
}

export type LeadStatus = 'new' | 'drafted' | 'contacted' | 'meeting-booked' | 'no-response';

export type LeadEnrichmentStatus = 'enriched' | 'website-only' | 'contact-only' | 'invalid';

export type LeadReplySentiment =
  | 'interested'
  | 'question'
  | 'objection'
  | 'busy'
  | 'not-interested'
  | 'meeting-agreed';

export interface LeadMessage {
  id: string;
  direction: 'outbound' | 'inbound';
  channel: 'email' | 'whatsapp';
  from: string;
  subject?: string;
  body: string;
  sentiment?: LeadReplySentiment;
  mindsetSummary?: string;
  timestamp: string;
  isTest?: boolean;
}

export interface LeadSocialLinks {
  linkedin?: string;
  instagram?: string;
  facebook?: string;
  x?: string;
  youtube?: string;
  github?: string;
}

export interface Lead {
  id: string;
  companyName: string;
  website: string;
  industry: string;
  location: string;
  address?: string;
  contactName: string;
  contactRole?: string;
  contactEmail: string;
  secondaryEmails?: string[];
  phone: string;
  whatsappNumber?: string;
  socials?: LeadSocialLinks;
  fitReason: string;
  enrichmentStatus?: LeadEnrichmentStatus;
  needsWebsite?: boolean;
  recommendedService?: string;
  serviceCategoryReason?: string;
  websiteCheckedAt?: string;
  auditWeaknesses?: string[];
  auditSummary?: string;
  lastReplyAt?: string;
  lastReplyChannel?: 'email' | 'whatsapp';
  lastReplySentiment?: LeadReplySentiment;
  lastReplySummary?: string;
  conversationLog?: LeadMessage[];
  status: LeadStatus;
  discoveredAt: string;
  campaignName?: string;
  followUpCount?: number;
  lastContactedAt?: string;
  meetingUrl?: string;
  meetingStartIso?: string;
  adminSummarySentAt?: string;
  campaignDraft?: {
    emailSubject: string;
    emailBody: string;
    whatsappBody: string;
  };
}

export interface DailyToolLimits {
  aiCredits: number;
  leads: number;
  emails: number;
  whatsapp: number;
  meetings: number;
  webhooks: number;
}

export interface DailyUsageRecord {
  dateKey: string;
  aiCredits: number;
  leads: number;
  emails: number;
  whatsapp: number;
  meetings: number;
  webhooks: number;
}

export interface AutomationConfig {
  mode: 'autonomous' | 'manual';
  intervalMinutes: number;
  autoCollectLeads: boolean;
  autoStartCampaigns: boolean;
  autoFollowUp: boolean;
  autoCheckReplies?: boolean;
  autoNotifyAdminOnMeeting: boolean;
  adminEmail: string;
  adminWhatsapp: string;
  testMode: boolean;
  testEmail: string;
  testPhone: string;
  lastRunAt?: string;
  lastReplyCheckAt?: string;
}

export interface CampaignActivityEntry {
  id: string;
  type:
    | 'leads'
    | 'campaign'
    | 'followup'
    | 'reply'
    | 'no-response'
    | 'meeting'
    | 'admin-summary'
    | 'limit'
    | 'error';
  leadId?: string;
  leadCompany?: string;
  channel?: 'email' | 'whatsapp' | 'google-meet' | 'system';
  title: string;
  detail: string;
  status: 'success' | 'drafted' | 'skipped' | 'failed';
  isTest?: boolean;
  createdAt: string;
}

export interface OutreachLogEntry {
  id: string;
  leadId: string;
  leadCompany: string;
  channel: 'email' | 'whatsapp';
  recipient: string;
  subject: string;
  body: string;
  status: 'sent' | 'failed';
  errorMessage?: string;
  isTest?: boolean;
  sentAt: string;
}

export interface InstantMeetSpace {
  name?: string;
  meetingUri?: string;
  meetingCode?: string;
  createdAt: string;
}

export interface WorkspaceState {
  aiConfig: AiConfig;
  businessAgent: BusinessAgentProfile | null;
  businessNotes: string;
  toolConfig: ToolConfig;
  dailyLimits: DailyToolLimits;
  dailyUsage: DailyUsageRecord;
  automation: AutomationConfig;
  leads: Lead[];
  leadSources: GroundedSource[];
  outreachLog: OutreachLogEntry[];
  meetSpaces: InstantMeetSpace[];
  webhookLogs: WebhookDeliveryLog[];
  activityLog: CampaignActivityEntry[];
}

export interface ProviderStatusInfo {
  id: AiProviderId;
  name: string;
  envVar: string;
  configured: boolean;
  models: string[];
  supportsLiveSearch: boolean;
}

export interface IntegrationsStatus {
  gemini: {
    configured: boolean;
    models: string[];
  };
  providers: ProviderStatusInfo[];
  smtp: {
    configured: boolean;
    passwordConfigured?: boolean;
    host: string;
    port: number;
    senderConfigured: boolean;
    senderHint: string | null;
  };
  whatsapp: {
    configured: boolean;
    tokenConfigured?: boolean;
    tokenFormatIssue?: boolean;
    phoneNumberIdHint: string | null;
  };
  webhookSigningConfigured: boolean;
}

export interface CalendarEvent {
  id: string;
  summary?: string;
  description?: string;
  htmlLink?: string;
  hangoutLink?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  attendees?: Array<{ email: string; responseStatus?: string }>;
  conferenceData?: {
    entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
  };
}

export interface StorageSummary {
  engine: 'pglite';
  dbReady: boolean;
  desktopMode: boolean;
  dataFolderLabel: string;
  workspaceBytes: number;
  workspaceUpdatedAt: string | null;
  fileCount: number;
  totalFileBytes: number;
  maxFileSizeBytes: number;
}

export interface StoredFileMeta {
  id: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  category: string;
  leadId: string | null;
  createdAt: string;
}

export interface AssistantChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sourceLabel?: string;
  createdAt: string;
}
