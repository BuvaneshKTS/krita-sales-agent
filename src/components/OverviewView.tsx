import { ArrowRight, CheckCircle2, Circle } from 'lucide-react';
import { getAiCreditPercent, normalizeDailyUsage } from '../lib/usage';
import type { ActiveView, CalendarEvent, IntegrationsStatus, WorkspaceState } from '../types';

interface OverviewViewProps {
  workspace: WorkspaceState;
  status: IntegrationsStatus | null;
  upcomingEventsCount: number;
  events: CalendarEvent[];
  onNavigate: (view: ActiveView) => void;
}

export function OverviewView({
  workspace,
  status,
  upcomingEventsCount,
  events,
  onNavigate,
}: OverviewViewProps) {
  const readyAiCount = status?.providers?.filter((p) => p.configured).length ?? (status?.gemini.configured ? 1 : 0);
  const usageToday = normalizeDailyUsage(workspace.dailyUsage);
  const aiPercent = getAiCreditPercent(usageToday, workspace.dailyLimits);

  const steps: Array<{
    number: string;
    title: string;
    description: string;
    done: boolean;
    meta: string;
    target: ActiveView;
    cta: string;
  }> = [
    {
      number: '01',
      title: 'AI Configuration',
      description:
        'Select your primary AI model, fallback provider queue, outreach tone, conversion goal, and follow-up cadence.',
      done: workspace.aiConfig.completed,
      meta: `${workspace.aiConfig.provider} / ${workspace.aiConfig.model} · ${readyAiCount} provider(s) ready${workspace.aiConfig.autoFailover ? ' · Auto-failover on' : ''}`,
      target: 'ai-config',
      cta: workspace.aiConfig.completed ? 'Edit AI settings' : 'Configure AI',
    },
    {
      number: '02',
      title: 'Build an AI Agent for My Business',
      description:
        'Provide your business website URL so the agent analyzes services, audience, objections, and outreach templates.',
      done: Boolean(workspace.businessAgent),
      meta: workspace.businessAgent
        ? `${workspace.businessAgent.companyName} · ${workspace.businessAgent.services.length} services mapped`
        : 'Waiting for website URL',
      target: 'business-agent',
      cta: workspace.businessAgent ? 'Review agent profile' : 'Analyze website',
    },
    {
      number: '03',
      title: 'Tool & CRM Configuration',
      description:
        'Connect Gmail SMTP, Meta WhatsApp API, Google Calendar, Google Meet, Lead Search, and CRM Webhooks.',
      done: workspace.toolConfig.completed,
      meta: [
        status?.smtp.configured ? 'SMTP ready' : 'SMTP needs secret',
        status?.whatsapp.configured ? 'WhatsApp ready' : 'WhatsApp needs secret',
        workspace.toolConfig.webhook.enabled && workspace.toolConfig.webhook.url
          ? 'CRM webhook on'
          : 'CRM webhook optional',
      ].join(' · '),
      target: 'tools',
      cta: workspace.toolConfig.completed ? 'Manage tools' : 'Configure tools',
    },
  ];

  const completedCount = steps.filter((s) => s.done).length;
  const allReady = completedCount === 3;
  const nextStep = steps.find((s) => !s.done);

  return (
    <div className="space-y-8">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-6 sm:flex-row sm:items-end">
        <div>
          <p className="text-sm font-medium text-[#1D4ED8]">
            Onboarding progress · {completedCount} of 3 steps complete
          </p>
          <h1 className="mt-1.5 text-3xl font-bold tracking-tight text-slate-900">
            {allReady
              ? `${workspace.businessAgent?.companyName || 'Your'} AI sales agent is ready`
              : 'Complete onboarding to launch your sales agent'}
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-600">
            {allReady
              ? 'Your AI settings, business knowledge, and outreach channels are configured. Start discovering leads, drafting personalized follow-ups, and scheduling Google Meet calls.'
              : 'Walk through the three setup steps below so your agent understands your business and connects to your communication and calendar tools.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate(allReady ? 'leads' : nextStep?.target || 'ai-config')}
          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF]"
        >
          <span>{allReady ? 'Find Leads' : nextStep?.cta || 'Start Setup'}</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>

      {/* Onboarding Checklist */}
      <section className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
        {steps.map((step) => (
          <div
            key={step.number}
            className="flex flex-col justify-between gap-4 px-6 py-5 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-4">
              <div className="mt-0.5 shrink-0">
                {step.done ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-700" />
                ) : (
                  <Circle className="h-5 w-5 text-slate-300" />
                )}
              </div>
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  {step.number}. {step.title}
                </h2>
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-600">
                  {step.description}
                </p>
                <p className="mt-2 text-xs text-slate-500">{step.meta}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate(step.target)}
              className={`shrink-0 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                step.done
                  ? 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              {step.cta}
            </button>
          </div>
        ))}
      </section>

      {/* Clean KPI Row */}
      <section className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-slate-200 bg-slate-200 sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Leads collected</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {workspace.leads.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">Via Google Search grounding</p>
        </div>
        <div className="bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Messages sent</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {workspace.outreachLog.filter((item) => item.status === 'sent').length}
          </p>
          <p className="mt-1 text-xs text-slate-500">Email and WhatsApp outreach</p>
        </div>
        <div className="bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Upcoming meetings</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {upcomingEventsCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">From your Google Calendar</p>
        </div>
        <div className="bg-white p-5">
          <p className="text-xs font-medium text-slate-500">AI credits used today</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-900 tabular-nums">
            {aiPercent}%
          </p>
          <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums">
            {usageToday.aiCredits}/{workspace.dailyLimits.aiCredits} credits ·{' '}
            {workspace.automation.mode === 'autonomous' ? 'Autonomous' : 'Manual'}
          </p>
        </div>
      </section>

      {/* Daily Usage Summary Strip */}
      <section className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white px-6 py-4 sm:flex-row sm:items-center">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-900">
            Daily usage · Leads {usageToday.leads}/{workspace.dailyLimits.leads} · Gmail{' '}
            {usageToday.emails}/{workspace.dailyLimits.emails} · WhatsApp{' '}
            {usageToday.whatsapp}/{workspace.dailyLimits.whatsapp} · Meet{' '}
            {usageToday.meetings}/{workspace.dailyLimits.meetings}
          </h2>
          <p className="text-xs text-slate-500">
            Manage daily caps per tool in Settings or launch campaigns in Autopilot.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Edit Limits
          </button>
          <button
            type="button"
            onClick={() => onNavigate('autopilot')}
            className="whitespace-nowrap rounded-lg bg-[#1D4ED8] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E40AF]"
          >
            Open Autopilot
          </button>
        </div>
      </section>

      {/* Upcoming Calendar Preview */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="text-base font-semibold text-slate-900">
            Next scheduled meetings
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('meetings')}
            className="whitespace-nowrap text-sm font-medium text-[#1D4ED8] hover:underline"
          >
            Open calendar
          </button>
        </div>
        {events.length === 0 ? (
          <div className="px-6 py-8 text-center">
            <p className="text-sm text-slate-600">
              No upcoming events found on your primary Google Calendar.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('meetings')}
              className="mt-3 rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Schedule a sales meeting
            </button>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {events.slice(0, 4).map((ev) => {
              const startStr = ev.start?.dateTime || ev.start?.date;
              const meetUrl =
                ev.hangoutLink ||
                ev.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri;
              return (
                <li
                  key={ev.id}
                  className="flex flex-col justify-between gap-2 px-6 py-3.5 sm:flex-row sm:items-center"
                >
                  <div>
                    <p className="text-sm font-medium text-slate-900">
                      {ev.summary || 'Untitled meeting'}
                    </p>
                    <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                      {startStr ? new Date(startStr).toLocaleString() : 'Time TBD'}
                    </p>
                  </div>
                  <div className="flex items-center gap-4 text-xs font-medium">
                    {meetUrl && (
                      <a
                        href={meetUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="whitespace-nowrap text-[#1D4ED8] hover:underline"
                      >
                        Join Google Meet
                      </a>
                    )}
                    {ev.htmlLink && (
                      <a
                        href={ev.htmlLink}
                        target="_blank"
                        rel="noreferrer"
                        className="whitespace-nowrap text-slate-600 hover:text-slate-900 hover:underline"
                      >
                        View event
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
