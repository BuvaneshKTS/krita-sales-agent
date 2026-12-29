import { useState } from 'react';
import {
  Activity,
  Bot,
  Calendar,
  FlaskConical,
  Inbox,
  Loader2,
  Mail,
  MessageSquare,
  Play,
  Send,
  Settings,
} from 'lucide-react';
import { ConfirmModal } from './ConfirmModal';
import { DEFAULT_TEST_EMAIL, DEFAULT_TEST_PHONE, normalizeTestPhone } from '../lib/automationRunner';
import { getAiCreditPercent, getUsagePercent, normalizeDailyUsage } from '../lib/usage';
import type {
  ActiveView,
  AutomationConfig,
  IntegrationsStatus,
  Lead,
  WorkspaceState,
} from '../types';

interface AutopilotViewProps {
  workspace: WorkspaceState;
  status: IntegrationsStatus | null;
  isRunningCycle: boolean;
  testRunProgress: string;
  onUpdateAutomation: (next: AutomationConfig) => void;
  onRunCycleNow: () => Promise<void>;
  onCheckRepliesNow: () => Promise<{
    repliesFound: number;
    repliesHandled: number;
    meetingsBooked: number;
    imapError?: string;
  }>;
  onRunTestRun: (options: { maxLeads: number; advanceLeadStatus: boolean }) => Promise<void>;
  onSendAdminSummary: (lead: Lead) => Promise<void>;
  onBookForLead: (lead: Lead) => void;
  onNavigate: (view: ActiveView) => void;
}

export function AutopilotView({
  workspace,
  status,
  isRunningCycle,
  testRunProgress,
  onUpdateAutomation,
  onRunCycleNow,
  onCheckRepliesNow,
  onRunTestRun,
  onSendAdminSummary,
  onBookForLead,
  onNavigate,
}: AutopilotViewProps) {
  const [confirmRun, setConfirmRun] = useState(false);
  const [confirmTestRun, setConfirmTestRun] = useState(false);
  const [testMaxLeads, setTestMaxLeads] = useState(1);
  const [testAdvanceStatus, setTestAdvanceStatus] = useState(true);
  const [notifyingLeadId, setNotifyingLeadId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const testEmail = (workspace.automation.testEmail || DEFAULT_TEST_EMAIL).trim();
  const testPhone = normalizeTestPhone(workspace.automation.testPhone || DEFAULT_TEST_PHONE);
  const isTestMode = Boolean(workspace.automation.testMode);

  const usage = normalizeDailyUsage(workspace.dailyUsage);
  const limits = workspace.dailyLimits;
  const aiPercent = getAiCreditPercent(usage, limits);
  const isAutonomous = workspace.automation.mode === 'autonomous';

  const gapMs = Math.max(1, workspace.aiConfig.followUpGapDays || 1) * 24 * 60 * 60 * 1000;
  const maxTouches = Math.min(2, Math.max(1, workspace.aiConfig.maxFollowUps || 2));
  const nowMs = Date.now();

  const newLeads = workspace.leads.filter((l) => l.status === 'new');
  const dueFollowUps = workspace.leads.filter((l) => {
    if (l.status !== 'contacted' && l.status !== 'drafted') return false;
    if (l.lastReplyAt) return false;
    if ((l.followUpCount || 0) >= maxTouches) return false;
    const ref = l.lastContactedAt || l.discoveredAt;
    const ms = Date.parse(ref);
    return Number.isFinite(ms) && nowMs - ms >= gapMs;
  });
  const meetingLeads = workspace.leads.filter((l) => l.status === 'meeting-booked');
  const noResponseLeads = workspace.leads.filter((l) => l.status === 'no-response');

  const toolMeters = [
    {
      label: 'AI credits',
      used: usage.aiCredits,
      limit: limits.aiCredits,
      pct: getUsagePercent(usage.aiCredits, limits.aiCredits),
    },
    {
      label: 'Leads collected',
      used: usage.leads,
      limit: limits.leads,
      pct: getUsagePercent(usage.leads, limits.leads),
    },
    {
      label: 'Gmail SMTP',
      used: usage.emails,
      limit: limits.emails,
      pct: getUsagePercent(usage.emails, limits.emails),
    },
    {
      label: 'WhatsApp',
      used: usage.whatsapp,
      limit: limits.whatsapp,
      pct: getUsagePercent(usage.whatsapp, limits.whatsapp),
    },
    {
      label: 'Google Meet',
      used: usage.meetings,
      limit: limits.meetings,
      pct: getUsagePercent(usage.meetings, limits.meetings),
    },
    {
      label: 'CRM webhooks',
      used: usage.webhooks,
      limit: limits.webhooks,
      pct: getUsagePercent(usage.webhooks, limits.webhooks),
    },
  ];

  const handleConfirmRun = async () => {
    setConfirmRun(false);
    setNotice(null);
    try {
      await onRunCycleNow();
      setNotice({
        ok: true,
        text: isTestMode
          ? `Test Mode cycle completed. All outreach routed to ${testEmail} & ${testPhone}.`
          : 'Autonomous cycle completed. Review actions in the activity feed below.',
      });
    } catch (err: unknown) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to finish autonomous cycle.',
      });
    }
  };

  const handleConfirmTestRun = async () => {
    setConfirmTestRun(false);
    if (!isTestMode) return;
    setNotice(null);
    try {
      await onRunTestRun({
        maxLeads: testMaxLeads,
        advanceLeadStatus: testAdvanceStatus,
      });
      setNotice({
        ok: true,
        text: `Test Run sent Campaign #1 using ${testMaxLeads} cloned "TEST - ..." lead(s). Check the Activity Log below for Gmail/WhatsApp delivery status — then reply and click Check Replies Now to test mindset follow-up & meeting booking.`,
      });
    } catch (err: unknown) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to finish test run.',
      });
    }
  };

  const handleAdminNotify = async (lead: Lead) => {
    setNotifyingLeadId(lead.id);
    setNotice(null);
    try {
      await onSendAdminSummary(lead);
      setNotice({
        ok: true,
        text: `Processed admin meeting summary for ${lead.companyName}.`,
      });
    } catch (err: unknown) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Could not send admin meeting summary.',
      });
    } finally {
      setNotifyingLeadId(null);
    }
  };

  const handleCheckReplies = async () => {
    setNotice(null);
    try {
      const res = await onCheckRepliesNow();
      if (res.imapError) {
        setNotice({
          ok: false,
          text: `Checked replies with warning: ${res.imapError}`,
        });
      } else if (res.repliesHandled > 0) {
        setNotice({
          ok: true,
          text: `Analyzed & replied to ${res.repliesHandled} client message(s)${
            res.meetingsBooked > 0 ? ` · booked ${res.meetingsBooked} Google Meet call(s)!` : '.'
          }`,
        });
      } else {
        setNotice({
          ok: true,
          text: 'Inbox checked — no new client replies waiting right now.',
        });
      }
    } catch (err: unknown) {
      setNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to check replies.',
      });
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <p className="text-sm font-medium text-[#1D4ED8]">
            {isAutonomous ? 'Autonomous mode active' : 'Manual control mode'}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Autonomous Agent &amp; Campaigns
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
            Collects fresh leads, launches unique Gmail and WhatsApp campaigns, checks old
            leads for follow-ups toward Google Meet, and emails/WhatsApps a handoff summary
            to the admin owner once a meeting is booked.
          </p>
        </div>
        <div className="flex flex-wrap shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <Settings className="h-4 w-4" />
            Limits
          </button>
          <button
            type="button"
            onClick={() => void handleCheckReplies()}
            disabled={isRunningCycle}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <Inbox className="h-4 w-4" />
            Check Replies Now
          </button>
          {isTestMode && (
            <button
              type="button"
              onClick={() => setConfirmTestRun(true)}
              disabled={isRunningCycle}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-60"
            >
              {isRunningCycle && testRunProgress ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FlaskConical className="h-4 w-4" />
              )}
              Run Test Run
            </button>
          )}
          <button
            type="button"
            onClick={() => setConfirmRun(true)}
            disabled={isRunningCycle}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E40AF] disabled:opacity-60"
          >
            {isRunningCycle && !testRunProgress ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            {isRunningCycle ? 'Running…' : 'Run Cycle Now'}
          </button>
        </div>
      </div>

      {testRunProgress && (
        <div className="flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-700" />
          <span>{testRunProgress}</span>
        </div>
      )}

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

      {/* Test Mode & Test Contact Sandbox */}
      <section
        className={`rounded-xl border p-6 transition-colors ${
          isTestMode ? 'border-amber-200 bg-amber-50/40' : 'border-slate-200 bg-white'
        }`}
      >
        <div
          className={`flex flex-col justify-between gap-4 sm:flex-row sm:items-center ${
            isTestMode ? 'border-b border-amber-200/70 pb-4' : ''
          }`}
        >
          <div className="flex items-start gap-3">
            <FlaskConical
              className={`mt-0.5 h-5 w-5 shrink-0 ${
                isTestMode ? 'text-amber-700' : 'text-slate-500'
              }`}
            />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Test Mode {isTestMode ? '& Stage 1 Test Run' : '(Live Mode Active)'}
              </h2>
              <p className="text-sm text-slate-600">
                {isTestMode
                  ? 'Processes your real Stage 1 (New) leads through Campaign → Follow-up → Google Calendar & Meet → Admin Summary while sending every message and invite to your test contact only.'
                  : 'Test Mode is OFF — campaigns, outreach, and Calendar invites go to your real leads. Toggle Test Mode ON to unlock Run Test Run and safely test Stage 1 leads.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={isTestMode}
            onClick={() => {
              const next = !isTestMode;
              if (!next) setConfirmTestRun(false);
              onUpdateAutomation({ ...workspace.automation, testMode: next });
            }}
            className={`inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
              isTestMode
                ? 'border-amber-400 bg-amber-100 text-amber-950 hover:bg-amber-200'
                : 'border-slate-300 bg-slate-50 text-slate-800 hover:bg-slate-100'
            }`}
          >
            <span
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                isTestMode ? 'bg-amber-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                  isTestMode ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
            {isTestMode ? 'Test Mode: ON' : 'Test Mode: OFF'}
          </button>
        </div>

        {isTestMode && (
          <>
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <label
                  htmlFor="autopilot-test-email"
                  className="block text-xs font-medium text-slate-700"
                >
                  Test contact email
                </label>
                <input
                  id="autopilot-test-email"
                  type="email"
                  value={workspace.automation.testEmail}
                  onChange={(e) =>
                    onUpdateAutomation({ ...workspace.automation, testEmail: e.target.value })
                  }
                  placeholder={DEFAULT_TEST_EMAIL}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                />
              </div>
              <div>
                <label
                  htmlFor="autopilot-test-phone"
                  className="block text-xs font-medium text-slate-700"
                >
                  Test contact WhatsApp / phone
                </label>
                <input
                  id="autopilot-test-phone"
                  type="tel"
                  value={workspace.automation.testPhone}
                  onChange={(e) =>
                    onUpdateAutomation({
                      ...workspace.automation,
                      testPhone: e.target.value.replace(/[^\d+]/g, ''),
                    })
                  }
                  onBlur={() =>
                    onUpdateAutomation({
                      ...workspace.automation,
                      testPhone: normalizeTestPhone(workspace.automation.testPhone),
                    })
                  }
                  placeholder={DEFAULT_TEST_PHONE}
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900"
                />
              </div>
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-2">
                  <span className="font-medium text-slate-700">Leads to clone per Test Run:</span>
                  <select
                    value={testMaxLeads}
                    onChange={(e) => setTestMaxLeads(Number(e.target.value))}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900"
                  >
                    <option value={1}>1 lead</option>
                    <option value={2}>2 leads</option>
                    <option value={3}>3 leads</option>
                  </select>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={testAdvanceStatus}
                    onChange={(e) => setTestAdvanceStatus(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-[#1D4ED8]"
                  />
                  <span>Advance cloned TEST lead status</span>
                </label>
              </div>
              <span className="text-amber-900">
                Clones original lead as <strong>TEST - &lt;Name&gt;</strong> (or auto-finds one from Tamil Nadu if empty).
              </span>
            </div>
          </>
        )}
      </section>

      {/* AI Credits & Tool Usage Bars */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-2 border-b border-slate-100 pb-4 sm:flex-row sm:items-end">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              AI Credits &amp; Daily Tool Usage
            </h2>
            <p className="text-xs text-slate-500">
              Resets automatically each day ({usage.dateKey}). Adjust caps inside Settings.
            </p>
          </div>
          <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {aiPercent}%{' '}
            <span className="font-sans text-xs font-medium text-slate-500">
              AI credits used
            </span>
          </p>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {toolMeters.map((m) => (
            <div key={m.label} className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-800">{m.label}</span>
                <span className="font-mono text-slate-600 tabular-nums">
                  {m.used}/{m.limit} ({m.pct}%)
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-100">
                <div
                  className={`h-full transition-all ${
                    m.pct >= 90
                      ? 'bg-red-600'
                      : m.pct >= 70
                      ? 'bg-amber-500'
                      : 'bg-[#1D4ED8]'
                  }`}
                  style={{ width: `${m.pct}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Mode & Step Controls */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <Bot className="mt-0.5 h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">Operating Mode</h2>
              <p className="text-sm text-slate-600">
                Run automatically on an interval while open, or trigger cycles manually.
              </p>
            </div>
          </div>
          <div className="inline-flex shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-medium">
            <button
              type="button"
              onClick={() =>
                onUpdateAutomation({ ...workspace.automation, mode: 'autonomous' })
              }
              className={`rounded-md px-3.5 py-1.5 transition-colors ${
                isAutonomous
                  ? 'bg-[#1D4ED8] text-white'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              Autonomous
            </button>
            <button
              type="button"
              onClick={() => onUpdateAutomation({ ...workspace.automation, mode: 'manual' })}
              className={`rounded-md px-3.5 py-1.5 transition-colors ${
                !isAutonomous
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-700 hover:text-slate-900'
              }`}
            >
              Manual
            </button>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 text-sm">
            <div>
              <p className="font-medium text-slate-900">Collect new leads</p>
              <p className="text-xs text-slate-500">
                Runs Business Agent search queries within daily lead cap.
              </p>
            </div>
            <input
              type="checkbox"
              checked={workspace.automation.autoCollectLeads}
              onChange={(e) =>
                onUpdateAutomation({
                  ...workspace.automation,
                  autoCollectLeads: e.target.checked,
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 text-sm">
            <div>
              <p className="font-medium text-slate-900">Launch unique campaigns</p>
              <p className="text-xs text-slate-500">
                Creates tailored Gmail &amp; WhatsApp outreach per new lead.
              </p>
            </div>
            <input
              type="checkbox"
              checked={workspace.automation.autoStartCampaigns}
              onChange={(e) =>
                onUpdateAutomation({
                  ...workspace.automation,
                  autoStartCampaigns: e.target.checked,
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 text-sm">
            <div>
              <p className="font-medium text-slate-900">Next-day retry &amp; No Response rule</p>
              <p className="text-xs text-slate-500">
                Day 1 campaign → if no reply after {Math.max(1, workspace.aiConfig.followUpGapDays || 1)} day(s), retries once → then marks No Response.
              </p>
            </div>
            <input
              type="checkbox"
              checked={workspace.automation.autoFollowUp}
              onChange={(e) =>
                onUpdateAutomation({
                  ...workspace.automation,
                  autoFollowUp: e.target.checked,
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 text-sm">
            <div>
              <p className="font-medium text-slate-900">Check replies &amp; convert to Meet</p>
              <p className="text-xs text-slate-500">
                Auto-checks Gmail &amp; WhatsApp every 60 seconds while open (or immediately via Check Replies Now), replies warmly, and books agreed calls.
              </p>
            </div>
            <input
              type="checkbox"
              checked={workspace.automation.autoCheckReplies !== false}
              onChange={(e) =>
                onUpdateAutomation({
                  ...workspace.automation,
                  autoCheckReplies: e.target.checked,
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
          </label>
          <label className="flex cursor-pointer items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 text-sm">
            <div>
              <p className="font-medium text-slate-900">Notify admin on meeting booked</p>
              <p className="text-xs text-slate-500">
                Emails &amp; WhatsApps summary to{' '}
                {workspace.automation.adminEmail || 'owner email'}.
              </p>
            </div>
            <input
              type="checkbox"
              checked={workspace.automation.autoNotifyAdminOnMeeting}
              onChange={(e) =>
                onUpdateAutomation({
                  ...workspace.automation,
                  autoNotifyAdminOnMeeting: e.target.checked,
                })
              }
              className="h-4 w-4 rounded border-slate-300 text-[#1D4ED8]"
            />
          </label>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 px-4 py-3 text-sm">
            <div>
              <p className="font-medium text-slate-900">Check schedule</p>
              <p className="text-xs text-slate-500">
                How often Autonomous mode checks replies &amp; runs cycles.
              </p>
            </div>
            <select
              aria-label="Autonomous check schedule"
              value={workspace.automation.intervalMinutes || 30}
              onChange={(e) =>
                onUpdateAutomation({
                  ...workspace.automation,
                  intervalMinutes: Number(e.target.value) || 30,
                })
              }
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900"
            >
              <option value={15}>Every 15 mins</option>
              <option value={30}>Every 30 mins</option>
              <option value={60}>Every 1 hour</option>
              <option value={120}>Every 2 hours</option>
            </select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-4">
            <span>
              Gmail SMTP:{' '}
              <strong className={status?.smtp.passwordConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                {status?.smtp.passwordConfigured ? 'Live' : 'Draft mode'}
              </strong>
            </span>
            <span>
              WhatsApp:{' '}
              <strong className={status?.whatsapp.tokenConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                {status?.whatsapp.tokenConfigured ? 'Live' : 'Draft mode'}
              </strong>
            </span>
            <span>
              No Response stopped:{' '}
              <strong className="font-mono text-slate-900 tabular-nums">
                {noResponseLeads.length}
              </strong>
            </span>
            <span>
              Admin alert email:{' '}
              <strong className="font-mono text-slate-900">
                {workspace.automation.adminEmail || 'Not set'}
              </strong>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {workspace.automation.lastReplyCheckAt && (
              <span className="font-mono text-slate-500 tabular-nums">
                Replies checked: {new Date(workspace.automation.lastReplyCheckAt).toLocaleTimeString()}
              </span>
            )}
            {workspace.automation.lastRunAt && (
              <span className="font-mono text-slate-500 tabular-nums">
                Last cycle: {new Date(workspace.automation.lastRunAt).toLocaleTimeString()}
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Queues */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">New leads queued</h3>
            <span className="font-mono text-xs font-medium text-slate-600 tabular-nums">
              {newLeads.length}
            </span>
          </div>
          {newLeads.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              No new leads waiting. Run a cycle or search in Lead Generation.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {newLeads.slice(0, 5).map((lead) => (
                <li key={lead.id} className="py-2.5">
                  <p className="font-medium text-slate-900">{lead.companyName}</p>
                  <p className="text-slate-500">{lead.industry || lead.location}</p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">Follow-ups due</h3>
            <span className="font-mono text-xs font-medium text-slate-600 tabular-nums">
              {dueFollowUps.length}
            </span>
          </div>
          {dueFollowUps.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              No old leads past the {workspace.aiConfig.followUpGapDays}-day follow-up window.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {dueFollowUps.slice(0, 5).map((lead) => (
                <li key={lead.id} className="flex items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">{lead.companyName}</p>
                    <p className="text-slate-500">
                      Touches: {lead.followUpCount || 0}/{maxTouches}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onBookForLead(lead)}
                    className="shrink-0 text-[#1D4ED8] hover:underline"
                  >
                    Book Meet
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-sm font-semibold text-slate-900">Meetings &amp; summaries</h3>
            <span className="font-mono text-xs font-medium text-slate-600 tabular-nums">
              {meetingLeads.length}
            </span>
          </div>
          {meetingLeads.length === 0 ? (
            <p className="mt-4 text-xs text-slate-500">
              Booked prospects appear here with one-click admin summary sharing.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-xs">
              {meetingLeads.slice(0, 5).map((lead) => (
                <li key={lead.id} className="flex items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-900">{lead.companyName}</p>
                    <p className="text-slate-500">
                      {lead.adminSummarySentAt ? 'Admin notified' : 'Summary pending'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleAdminNotify(lead)}
                    disabled={notifyingLeadId === lead.id}
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    {notifyingLeadId === lead.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Send className="h-3 w-3" />
                    )}
                    Send Brief
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Activity Feed */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center gap-2 border-b border-slate-100 px-6 py-4">
          <Activity className="h-4 w-4 text-slate-600" />
          <h2 className="text-base font-semibold text-slate-900">Autonomous Activity Log</h2>
        </div>
        {workspace.activityLog.length === 0 ? (
          <p className="px-6 py-8 text-center text-sm text-slate-500">
            No autonomous runs logged yet. Click <strong>Run Cycle Now</strong> or switch to{' '}
            <strong>Autonomous</strong> mode to begin.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {workspace.activityLog.slice(0, 25).map((entry) => (
              <li
                key={entry.id}
                className="flex flex-col justify-between gap-2 px-6 py-3.5 sm:flex-row sm:items-center"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="mt-0.5 shrink-0 text-slate-500">
                    {entry.channel === 'email' ? (
                      <Mail className="h-4 w-4" />
                    ) : entry.channel === 'whatsapp' ? (
                      <MessageSquare className="h-4 w-4" />
                    ) : entry.channel === 'google-meet' ? (
                      <Calendar className="h-4 w-4" />
                    ) : (
                      <Bot className="h-4 w-4" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900">{entry.title}</p>
                    <p className="mt-0.5 text-xs text-slate-600">{entry.detail}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-xs">
                  <span
                    className={`font-medium capitalize ${
                      entry.status === 'success'
                        ? 'text-emerald-700'
                        : entry.status === 'failed'
                        ? 'text-red-700'
                        : 'text-amber-700'
                    }`}
                  >
                    {entry.status}
                  </span>
                  <span className="font-mono text-slate-400 tabular-nums">
                    {new Date(entry.createdAt).toLocaleTimeString()}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <ConfirmModal
        open={confirmTestRun}
        title="Clone lead as TEST and send Campaign #1?"
        description="If you have a lead, it clones it into a fresh New lead named 'TEST - <Lead Name>'. If your list is empty, it auto-generates a small business lead from Tamil Nadu first. Sends ONLY Campaign #1 to your test contact and waits for your reply."
        details={[
          { label: 'Test recipient', value: `${testEmail} · ${testPhone}` },
          { label: 'Leads to clone', value: `${testMaxLeads} original lead(s) → prefixed "TEST - ..."` },
          { label: 'Step run now', value: 'Campaign #1 only (waits for client reply)' },
          { label: 'Next step', value: 'Reply → Check Replies Now → Meet booked only if client agrees' },
        ]}
        confirmLabel="Clone & Send Campaign #1"
        onConfirm={() => void handleConfirmTestRun()}
        onCancel={() => setConfirmTestRun(false)}
      />

      <ConfirmModal
        open={confirmRun}
        title={isTestMode ? 'Run autonomous cycle in Test Mode?' : 'Run an autonomous sales cycle now?'}
        description={
          isTestMode
            ? `Test Mode is ON — all outreach emails and WhatsApp messages will route strictly to ${testEmail} and ${testPhone}.`
            : 'This checks your daily limits, searches for fresh leads, builds unique Gmail & WhatsApp campaigns for new leads, and follows up old leads due for outreach.'
        }
        details={[
          { label: 'AI credits left', value: `${Math.max(0, limits.aiCredits - usage.aiCredits)} of ${limits.aiCredits} (${aiPercent}% used)` },
          { label: 'Gmail / WhatsApp', value: `${status?.smtp.passwordConfigured ? 'Live SMTP' : 'Draft mode'} · ${status?.whatsapp.tokenConfigured ? 'Live WhatsApp' : 'Draft mode'}` },
          { label: 'Queued', value: `${newLeads.length} new lead(s) · ${dueFollowUps.length} due follow-up(s)` },
        ]}
        confirmLabel="Run Cycle Now"
        onConfirm={() => void handleConfirmRun()}
        onCancel={() => setConfirmRun(false)}
      />
    </div>
  );
}
