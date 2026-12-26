import type { DailyToolLimits, DailyUsageRecord } from '../types';

export type UsageToolKey = keyof DailyToolLimits;

export const AI_CREDIT_COSTS = {
  analyzeWebsite: 12,
  searchLeads: 8,
  draftOutreach: 3,
  uniqueCampaign: 4,
  followUpMessage: 3,
  meetingSummary: 4,
} as const;

export const TOOL_LIMIT_LABELS: Record<UsageToolKey, string> = {
  aiCredits: 'AI credits',
  leads: 'Leads collected',
  emails: 'Gmail SMTP emails',
  whatsapp: 'WhatsApp messages',
  meetings: 'Google Meet bookings',
  webhooks: 'CRM webhooks',
};

export function getTodayKey(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function createEmptyDailyUsage(dateKey = getTodayKey()): DailyUsageRecord {
  return {
    dateKey,
    aiCredits: 0,
    leads: 0,
    emails: 0,
    whatsapp: 0,
    meetings: 0,
    webhooks: 0,
  };
}

export function normalizeDailyUsage(usage?: Partial<DailyUsageRecord> | null): DailyUsageRecord {
  const today = getTodayKey();
  if (!usage || usage.dateKey !== today) {
    return createEmptyDailyUsage(today);
  }
  return {
    dateKey: today,
    aiCredits: Math.max(0, Number(usage.aiCredits) || 0),
    leads: Math.max(0, Number(usage.leads) || 0),
    emails: Math.max(0, Number(usage.emails) || 0),
    whatsapp: Math.max(0, Number(usage.whatsapp) || 0),
    meetings: Math.max(0, Number(usage.meetings) || 0),
    webhooks: Math.max(0, Number(usage.webhooks) || 0),
  };
}

export function getUsagePercent(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.round((Math.max(0, used) / limit) * 100));
}

export function getAiCreditPercent(
  usage: DailyUsageRecord,
  limits: DailyToolLimits
): number {
  const current = normalizeDailyUsage(usage);
  return getUsagePercent(current.aiCredits, limits.aiCredits);
}

export function checkToolLimit(
  usage: DailyUsageRecord,
  limits: DailyToolLimits,
  key: UsageToolKey,
  amount = 1
): { allowed: boolean; used: number; limit: number; remaining: number; message?: string } {
  const current = normalizeDailyUsage(usage);
  const limit = Math.max(0, Number(limits[key]) || 0);
  const used = current[key];
  const remaining = Math.max(0, limit - used);
  if (used + amount > limit) {
    return {
      allowed: false,
      used,
      limit,
      remaining,
      message: `Daily limit reached for ${TOOL_LIMIT_LABELS[key]} (${used}/${limit}). Update daily limits in Settings to continue.`,
    };
  }
  return { allowed: true, used, limit, remaining };
}

export function incrementDailyUsage(
  usage: DailyUsageRecord,
  key: UsageToolKey,
  amount = 1
): DailyUsageRecord {
  const current = normalizeDailyUsage(usage);
  return {
    ...current,
    [key]: Math.max(0, current[key] + amount),
  };
}
