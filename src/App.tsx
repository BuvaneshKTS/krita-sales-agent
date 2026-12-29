/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Bot,
  Calendar,
  CheckCircle2,
  LayoutDashboard,
  LogOut,
  Mail,
  Menu,
  Search,
  Settings,
  SlidersHorizontal,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { AiConfigView } from './components/AiConfigView';
import { AutopilotView } from './components/AutopilotView';
import { BusinessAgentView } from './components/BusinessAgentView';
import { DocsView } from './components/DocsView';
import { HelpChatbot } from './components/HelpChatbot';
import { LeadsView } from './components/LeadsView';
import { LeadDetailView } from './components/LeadDetailView';
import { MeetingsView } from './components/MeetingsView';
import { OutreachView } from './components/OutreachView';
import { OverviewView } from './components/OverviewView';
import { SettingsView } from './components/SettingsView';
import { SignedOutLanding } from './components/SignedOutLanding';
import { ToolConfigView } from './components/ToolConfigView';
import { apiRequest } from './lib/api';
import {
  DEFAULT_TEST_EMAIL,
  DEFAULT_TEST_PHONE,
  checkAndProcessReplies,
  dispatchAdminMeetingSummary,
  normalizeTestPhone,
  runAutonomousCycle,
  runAutonomousTestCycle,
} from './lib/automationRunner';
import { AI_CREDIT_COSTS, checkToolLimit, incrementDailyUsage, normalizeDailyUsage } from './lib/usage';
import {
  clearAccessToken,
  exchangeGoogleTokenForAppSession,
  getSessionInfo,
  googleSignIn,
  initAuth,
  logout,
  refreshGoogleAccessToken,
  type AuthSessionInfo,
  type AuthUserProfile,
} from './lib/googleAuth';
import {
  getDefaultWorkspaceState,
  loadWorkspaceState,
  saveWorkspaceState,
} from './lib/storage';
import type {
  ActiveView,
  AiConfig,
  AutomationConfig,
  BusinessAgentProfile,
  CalendarEvent,
  DailyToolLimits,
  GroundedSource,
  InstantMeetSpace,
  IntegrationsStatus,
  Lead,
  OutreachLogEntry,
  ToolConfig,
  WebhookDeliveryLog,
  WebhookEventType,
  WorkspaceState,
} from './types';

const VIEW_TITLES: Record<ActiveView, string> = {
  overview: 'Overview',
  autopilot: 'Autopilot',
  'ai-config': 'AI Configuration',
  'business-agent': 'Business Agent',
  tools: 'Tool & CRM Setup',
  leads: 'Lead Generation',
  'lead-detail': 'Lead Details',
  outreach: 'Outreach & Follow-ups',
  meetings: 'Meetings & Meet',
  docs: 'Documentation & Storage',
  settings: 'Settings',
};

export default function App() {
  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [user, setUser] = useState<AuthUserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [sessionInfo, setSessionInfo] = useState<AuthSessionInfo | null>(null);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [activeView, setActiveView] = useState<ActiveView>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceState>(getDefaultWorkspaceState);
  const [status, setStatus] = useState<IntegrationsStatus | null>(null);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [isRunningCycle, setIsRunningCycle] = useState(false);
  const [testRunProgress, setTestRunProgress] = useState('');
  const [chatbotOpen, setChatbotOpen] = useState(false);
  const dbHydratedRef = useRef<string | null>(null);
  const dbSaveTimerRef = useRef<number | null>(null);
  const workspaceRef = useRef<WorkspaceState>(workspace);
  const isCheckingRepliesRef = useRef(false);
  workspaceRef.current = workspace;

  useEffect(() => {
    let active = true;
    const unsubscribe = initAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setSessionInfo(getSessionInfo());
        setWorkspace(loadWorkspaceState(signedInUser.sub));
        setNeedsAuth(false);
        setIsCheckingAuth(false);
        void exchangeGoogleTokenForAppSession(accessToken, signedInUser).then((minted) => {
          if (!active || !minted) return;
          setToken(minted.appToken);
          setSessionInfo(getSessionInfo());
        });
      },
      () => {
        setUser(null);
        setToken(null);
        setSessionInfo(null);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!token || needsAuth) return;
    setSessionInfo(getSessionInfo());
    const interval = window.setInterval(() => {
      const next = getSessionInfo();
      setSessionInfo(next);
      if (!next) {
        clearAccessToken();
        setToken(null);
        setNeedsAuth(true);
        setAuthNotice('Your 10-hour app session expired. Please sign in again to continue.');
      }
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [token, needsAuth]);

  const updateWorkspace = useCallback(
    (updater: (prev: WorkspaceState) => WorkspaceState) => {
      setWorkspace((prev) => {
        const next = updater(prev);
        if (user) {
          saveWorkspaceState(user.sub, next);
          if (token) {
            if (dbSaveTimerRef.current) {
              window.clearTimeout(dbSaveTimerRef.current);
            }
            const activeToken = token;
            dbSaveTimerRef.current = window.setTimeout(() => {
              void apiRequest('/api/storage/workspace', activeToken, {
                method: 'PUT',
                body: JSON.stringify({ state: next }),
              }).catch(() => {});
            }, 800);
          }
        }
        return next;
      });
    },
    [user, token]
  );

  // Hydrate workspace from embedded PGlite DB once per signed-in user session
  useEffect(() => {
    if (!token || !user || needsAuth) return;
    if (dbHydratedRef.current === user.sub) return;
    dbHydratedRef.current = user.sub;

    apiRequest<{ state: Partial<WorkspaceState> | null }>('/api/storage/workspace', token)
      .then((res) => {
        if (res.state && typeof res.state === 'object' && Object.keys(res.state).length > 0) {
          const localFallback = loadWorkspaceState(user.sub);
          const merged = {
            ...localFallback,
            ...res.state,
            aiConfig: { ...localFallback.aiConfig, ...(res.state.aiConfig || {}) },
            toolConfig: {
              ...localFallback.toolConfig,
              ...(res.state.toolConfig || {}),
              smtp: {
                ...localFallback.toolConfig.smtp,
                ...(res.state.toolConfig?.smtp || {}),
              },
              whatsapp: {
                ...localFallback.toolConfig.whatsapp,
                ...(res.state.toolConfig?.whatsapp || {}),
              },
              calendar: {
                ...localFallback.toolConfig.calendar,
                ...(res.state.toolConfig?.calendar || {}),
              },
              meet: {
                ...localFallback.toolConfig.meet,
                ...(res.state.toolConfig?.meet || {}),
              },
              leadSearch: {
                ...localFallback.toolConfig.leadSearch,
                ...(res.state.toolConfig?.leadSearch || {}),
              },
              webhook: {
                ...localFallback.toolConfig.webhook,
                ...(res.state.toolConfig?.webhook || {}),
                events: {
                  ...localFallback.toolConfig.webhook.events,
                  ...(res.state.toolConfig?.webhook?.events || {}),
                },
              },
            },
            dailyLimits: {
              ...localFallback.dailyLimits,
              ...(res.state.dailyLimits || {}),
            },
            dailyUsage: normalizeDailyUsage(res.state.dailyUsage),
            automation: {
              ...localFallback.automation,
              ...(res.state.automation || {}),
              testMode:
                typeof res.state.automation?.testMode === 'boolean'
                  ? res.state.automation.testMode
                  : localFallback.automation.testMode,
              testEmail: res.state.automation?.testEmail || localFallback.automation.testEmail,
              testPhone: res.state.automation?.testPhone || localFallback.automation.testPhone,
            },
            leads: Array.isArray(res.state.leads) ? res.state.leads : localFallback.leads,
            leadSources: Array.isArray(res.state.leadSources)
              ? res.state.leadSources
              : localFallback.leadSources,
            outreachLog: Array.isArray(res.state.outreachLog)
              ? res.state.outreachLog
              : localFallback.outreachLog,
            meetSpaces: Array.isArray(res.state.meetSpaces)
              ? res.state.meetSpaces
              : localFallback.meetSpaces,
            webhookLogs: Array.isArray(res.state.webhookLogs)
              ? res.state.webhookLogs
              : localFallback.webhookLogs,
            activityLog: Array.isArray(res.state.activityLog)
              ? res.state.activityLog
              : localFallback.activityLog,
          } as WorkspaceState;
          setWorkspace(merged);
          saveWorkspaceState(user.sub, merged);
        } else {
          // Seed PGlite with current local workspace state
          void apiRequest('/api/storage/workspace', token, {
            method: 'PUT',
            body: JSON.stringify({ state: workspaceRef.current }),
          }).catch(() => {});
        }
      })
      .catch(() => {});

    return () => {
      if (dbSaveTimerRef.current) {
        window.clearTimeout(dbSaveTimerRef.current);
      }
    };
  }, [token, user, needsAuth]);

  const handleAuthExpired = useCallback(() => {
    clearAccessToken();
    setToken(null);
    setSessionInfo(null);
    setNeedsAuth(true);
    setAuthNotice('Your 10-hour app session expired. Please sign in again to continue.');
  }, []);

  const refreshStatus = useCallback(async () => {
    if (!token) return;
    try {
      const data = await apiRequest<IntegrationsStatus>('/api/integrations/status', token);
      setStatus(data);
    } catch (err: unknown) {
      const apiErr = err as { status?: number };
      if (apiErr.status === 401) {
        handleAuthExpired();
      }
    }
  }, [token, handleAuthExpired]);

  const refreshEvents = useCallback(async () => {
    if (!token) return;
    setLoadingEvents(true);
    setEventsError(null);
    try {
      const data = await apiRequest<{ events: CalendarEvent[] }>(
        '/api/google/calendar/events',
        token
      );
      setEvents(data.events || []);
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string; googleAuthRequired?: boolean };
      if (apiErr.status === 401 && !apiErr.googleAuthRequired) {
        handleAuthExpired();
        return;
      }
      setEventsError(
        apiErr.googleAuthRequired
          ? 'Google Calendar/Meet access expired (1-hour limit). Open Settings to click Reconnect Google—your 10-hour app session stays active.'
          : apiErr.message || 'Could not load Google Calendar events.'
      );
    } finally {
      setLoadingEvents(false);
    }
  }, [token, handleAuthExpired]);

  const appendWebhookLog = useCallback(
    (entry: WebhookDeliveryLog) => {
      updateWorkspace((prev) => ({
        ...prev,
        webhookLogs: [entry, ...prev.webhookLogs].slice(0, 30),
      }));
    },
    [updateWorkspace]
  );

  const emitCrmWebhook = useCallback(
    async (
      event: WebhookEventType,
      payload: Record<string, unknown>,
      force = false
    ) => {
      if (!token) return;
      const wh = workspace.toolConfig.webhook;
      if (!wh.enabled || !wh.url.trim()) {
        if (force) throw new Error('Enable and save a CRM webhook URL in Step 3 first.');
        return;
      }
      if (!force) {
        if (event === 'agent.profile_created' && !wh.events.agentProfileCreated) return;
        if (event === 'lead.discovered' && !wh.events.leadDiscovered) return;
        if (event === 'outreach.sent' && !wh.events.outreachSent) return;
        if (event === 'meeting.scheduled' && !wh.events.meetingScheduled) return;
      }

      try {
        const whLimit = checkToolLimit(
          workspaceRef.current.dailyUsage,
          workspaceRef.current.dailyLimits,
          'webhooks',
          1
        );
        if (!whLimit.allowed) {
          if (force) throw new Error(whLimit.message || 'Daily CRM webhook limit reached.');
          return;
        }
        const res = await apiRequest<{ httpStatus?: number }>(
          '/api/webhooks/dispatch',
          token,
          {
            method: 'POST',
            body: JSON.stringify({
              url: wh.url.trim(),
              event,
              crmLabel: wh.crmLabel.trim() || 'CRM Webhook',
              customHeaderName: wh.customHeaderName.trim(),
              customHeaderValue: wh.customHeaderValue.trim(),
              payload,
            }),
          }
        );
        updateWorkspace((prev) => ({
          ...prev,
          dailyUsage: incrementDailyUsage(prev.dailyUsage, 'webhooks', 1),
        }));
        appendWebhookLog({
          id: crypto.randomUUID(),
          event,
          url: wh.url.trim(),
          status: 'success',
          httpStatus: res.httpStatus,
          deliveredAt: new Date().toISOString(),
        });
      } catch (err: unknown) {
        const message =
          err instanceof Error ? err.message : 'CRM webhook delivery failed.';
        appendWebhookLog({
          id: crypto.randomUUID(),
          event,
          url: wh.url.trim(),
          status: 'failed',
          errorMessage: message,
          deliveredAt: new Date().toISOString(),
        });
        if (force) throw err;
      }
    },
    [token, workspace.toolConfig.webhook, appendWebhookLog, updateWorkspace]
  );

  const handleRunAutonomousCycle = useCallback(async () => {
    if (!token || isRunningCycle) return;
    setIsRunningCycle(true);
    try {
      const result = await runAutonomousCycle({
        token,
        ownerEmail: user?.email || '',
        workspace: workspaceRef.current,
        status,
        onAuthExpired: handleAuthExpired,
      });
      updateWorkspace((prev) => ({
        ...prev,
        leads: result.leads,
        leadSources: [
          ...result.newSources.filter(
            (s) => !prev.leadSources.some((existing) => existing.url === s.url)
          ),
          ...prev.leadSources,
        ].slice(0, 30),
        meetSpaces:
          result.newMeetSpaces && result.newMeetSpaces.length > 0
            ? [...result.newMeetSpaces, ...prev.meetSpaces].slice(0, 30)
            : prev.meetSpaces,
        outreachLog: [...result.outreachEntries, ...prev.outreachLog].slice(0, 150),
        activityLog: [...result.activities, ...prev.activityLog].slice(0, 100),
        dailyUsage: result.usage,
        automation: {
          ...prev.automation,
          lastRunAt: result.ranAt,
          ...(result.checkedRepliesAt ? { lastReplyCheckAt: result.checkedRepliesAt } : {}),
        },
      }));
      if (result.newMeetSpaces && result.newMeetSpaces.length > 0) {
        void refreshEvents();
      }
      if (result.newLeads.length > 0) {
        void emitCrmWebhook('lead.discovered', {
          count: result.newLeads.length,
          source: 'autonomous-cycle',
          leads: result.newLeads,
        });
      }
    } finally {
      setIsRunningCycle(false);
    }
  }, [token, isRunningCycle, user?.email, status, handleAuthExpired, updateWorkspace, refreshEvents, emitCrmWebhook]);

  const runReplyCheck = useCallback(
    async (silent: boolean) => {
      if (!token || isCheckingRepliesRef.current || (silent && isRunningCycle)) {
        return {
          repliesFound: 0,
          repliesHandled: 0,
          meetingsBooked: 0,
          imapError: undefined as string | undefined,
        };
      }
      if (!silent && isRunningCycle) {
        return {
          repliesFound: 0,
          repliesHandled: 0,
          meetingsBooked: 0,
          imapError: undefined as string | undefined,
        };
      }
      isCheckingRepliesRef.current = true;
      if (!silent) setIsRunningCycle(true);
      try {
        const result = await checkAndProcessReplies({
          token,
          ownerEmail: user?.email || '',
          workspace: workspaceRef.current,
          status,
          onAuthExpired: handleAuthExpired,
        });
        if (!silent || result.repliesFound > 0 || result.activities.length > 0) {
          updateWorkspace((prev) => ({
            ...prev,
            leads: result.repliesFound > 0 ? result.leads : prev.leads,
            meetSpaces:
              result.newMeetSpaces.length > 0
                ? [...result.newMeetSpaces, ...prev.meetSpaces].slice(0, 30)
                : prev.meetSpaces,
            outreachLog:
              result.outreachEntries.length > 0
                ? [...result.outreachEntries, ...prev.outreachLog].slice(0, 150)
                : prev.outreachLog,
            activityLog:
              result.activities.length > 0
                ? [...result.activities, ...prev.activityLog].slice(0, 100)
                : prev.activityLog,
            dailyUsage: result.repliesFound > 0 ? result.usage : prev.dailyUsage,
            automation: {
              ...prev.automation,
              lastReplyCheckAt: result.checkedAt,
            },
          }));
        }
        if (result.newMeetSpaces.length > 0) {
          void refreshEvents();
        }
        return {
          repliesFound: result.repliesFound,
          repliesHandled: result.repliesHandled,
          meetingsBooked: result.meetingsBooked,
          imapError: result.imapError,
        };
      } finally {
        isCheckingRepliesRef.current = false;
        if (!silent) setIsRunningCycle(false);
      }
    },
    [token, isRunningCycle, user?.email, status, handleAuthExpired, updateWorkspace, refreshEvents]
  );

  const handleCheckRepliesNow = useCallback(async () => {
    return runReplyCheck(false);
  }, [runReplyCheck]);

  const handleRunTestRun = useCallback(
    async (options: { maxLeads: number; advanceLeadStatus: boolean }) => {
      if (!token || isRunningCycle || !workspaceRef.current.automation.testMode) return;
      setIsRunningCycle(true);
      setTestRunProgress('Starting Stage 1 end-to-end test run…');
      try {
        const result = await runAutonomousTestCycle({
          token,
          ownerEmail: user?.email || '',
          workspace: workspaceRef.current,
          status,
          maxLeads: options.maxLeads,
          advanceLeadStatus: options.advanceLeadStatus,
          onProgress: (label) => setTestRunProgress(label),
          onAuthExpired: handleAuthExpired,
        });
        updateWorkspace((prev) => ({
          ...prev,
          leads: result.leads,
          meetSpaces:
            result.newMeetSpaces && result.newMeetSpaces.length > 0
              ? [...result.newMeetSpaces, ...prev.meetSpaces].slice(0, 30)
              : prev.meetSpaces,
          outreachLog: [...result.outreachEntries, ...prev.outreachLog].slice(0, 150),
          activityLog: [...result.activities, ...prev.activityLog].slice(0, 100),
          dailyUsage: result.usage,
          automation: {
            ...prev.automation,
            lastRunAt: result.ranAt,
          },
        }));
        if (result.newMeetSpaces && result.newMeetSpaces.length > 0) {
          void refreshEvents();
        }
      } finally {
        setTestRunProgress('');
        setIsRunningCycle(false);
      }
    },
    [token, isRunningCycle, user?.email, status, handleAuthExpired, updateWorkspace, refreshEvents]
  );

  const handleSendAdminSummary = useCallback(
    async (
      lead: Lead,
      meta?: { meetUrl?: string; startIso?: string; summary?: string }
    ) => {
      if (!token) return;
      const result = await dispatchAdminMeetingSummary({
        token,
        ownerEmail: user?.email || '',
        workspace: workspaceRef.current,
        status,
        lead,
        meetingTitle: meta?.summary || `Discovery Call — ${lead.companyName}`,
        meetingStartIso: meta?.startIso || lead.meetingStartIso,
        meetingUrl: meta?.meetUrl || lead.meetingUrl,
        onAuthExpired: handleAuthExpired,
      });
      updateWorkspace((prev) => ({
        ...prev,
        dailyUsage: result.usage,
        outreachLog: [...result.outreachEntries, ...prev.outreachLog].slice(0, 150),
        activityLog: [...result.activities, ...prev.activityLog].slice(0, 100),
        leads: prev.leads.map((l) =>
          l.id === lead.id && (result.emailSent || result.whatsappSent)
            ? { ...l, adminSummarySentAt: new Date().toISOString() }
            : l
        ),
      }));
    },
    [token, user?.email, status, handleAuthExpired, updateWorkspace]
  );

  // Automatic background cycle runner when Autonomous Mode is active
  useEffect(() => {
    if (!token || needsAuth || workspace.automation.mode !== 'autonomous') return;
    const ms = Math.max(15, workspace.automation.intervalMinutes || 30) * 60 * 1000;
    const timer = window.setInterval(() => {
      void handleRunAutonomousCycle();
    }, ms);
    return () => window.clearInterval(timer);
  }, [
    token,
    needsAuth,
    workspace.automation.mode,
    workspace.automation.intervalMinutes,
    handleRunAutonomousCycle,
  ]);

  // Lightweight 60-second background reply watcher for near-instant AI follow-ups
  const hasActiveContactedLead = workspace.leads.some(
    (l) => l.status === 'contacted' || l.status === 'drafted'
  );
  useEffect(() => {
    if (
      !token ||
      needsAuth ||
      workspace.automation.autoCheckReplies === false ||
      !hasActiveContactedLead ||
      (!workspace.automation.testMode && workspace.automation.mode !== 'autonomous')
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void runReplyCheck(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [
    token,
    needsAuth,
    workspace.automation.autoCheckReplies,
    workspace.automation.testMode,
    workspace.automation.mode,
    hasActiveContactedLead,
    runReplyCheck,
  ]);

  useEffect(() => {
    if (!token || needsAuth) return;
    void refreshStatus();
    void refreshEvents();
  }, [token, needsAuth, refreshStatus, refreshEvents]);

  const handleSignIn = async () => {
    setIsLoggingIn(true);
    setAuthNotice(null);
    try {
      const result = await googleSignIn();
      const minted = await exchangeGoogleTokenForAppSession(result.accessToken, result.user);
      setUser(result.user);
      setToken(minted?.appToken || result.accessToken);
      setSessionInfo(getSessionInfo());
      setWorkspace(loadWorkspaceState(result.user.sub));
      setNeedsAuth(false);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Sign-in was cancelled or blocked.';
      setAuthNotice(
        message.includes('popup-closed')
          ? 'Sign-in window was closed before completing. Please try again.'
          : message
      );
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleReconnectGoogle = async () => {
    const previousToken = token;
    const result = await refreshGoogleAccessToken();
    const minted = await exchangeGoogleTokenForAppSession(result.accessToken, result.user);
    const nextToken = minted?.appToken || result.accessToken;
    if (previousToken && previousToken !== nextToken) {
      void apiRequest('/api/auth/logout', previousToken, { method: 'POST' }).catch(() => {});
    }
    setUser(result.user);
    setToken(nextToken);
    setSessionInfo(getSessionInfo());
    setEventsError(null);
    void refreshEvents();
  };

  const handleSignOut = async () => {
    const activeToken = token;
    if (activeToken) {
      await apiRequest('/api/auth/logout', activeToken, { method: 'POST' }).catch(() => {});
    }
    await logout();
    setUser(null);
    setToken(null);
    setSessionInfo(null);
    setStatus(null);
    setEvents([]);
    setNeedsAuth(true);
    dbHydratedRef.current = null;
    setChatbotOpen(false);
    setActiveView('overview');
  };

  const handleCreateInstantMeet = async (): Promise<InstantMeetSpace> => {
    if (!token) throw new Error('Please sign in first.');
    const res = await apiRequest<{
      space: { name?: string; meetingUri?: string; meetingCode?: string };
    }>('/api/google/meet/spaces', token, { method: 'POST' });
    const created: InstantMeetSpace = {
      ...res.space,
      createdAt: new Date().toISOString(),
    };
    updateWorkspace((prev) => ({
      ...prev,
      meetSpaces: [created, ...prev.meetSpaces],
    }));
    return created;
  };

  const navigate = (view: ActiveView) => {
    setActiveView(view);
    setMobileNavOpen(false);
  };

  if (isCheckingAuth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA]">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-[#1D4ED8]" />
      </div>
    );
  }

  if (needsAuth || !token || !user) {
    return (
      <SignedOutLanding
        onSignIn={handleSignIn}
        isSigningIn={isLoggingIn}
        notice={authNotice}
      />
    );
  }

  const onboardingDone = {
    ai: workspace.aiConfig.completed,
    business: Boolean(workspace.businessAgent),
    tools: workspace.toolConfig.completed,
  };
  const completedSteps = [
    onboardingDone.ai,
    onboardingDone.business,
    onboardingDone.tools,
  ].filter(Boolean).length;

  const sidebarContent = (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between border-b border-slate-200 px-5">
        <button
          type="button"
          onClick={() => navigate('overview')}
          className="whitespace-nowrap font-display text-lg font-bold tracking-tight text-slate-900"
        >
          Sales Agent
        </button>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          className="rounded-md p-1 text-slate-500 hover:bg-slate-100 lg:hidden"
          aria-label="Close navigation"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-5">
        <button
          type="button"
          onClick={() => navigate('overview')}
          className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
            activeView === 'overview'
              ? 'bg-blue-50 text-[#1D4ED8]'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <LayoutDashboard className="h-4 w-4 shrink-0" />
          <span className="truncate">Overview</span>
        </button>

        <div className="mt-6">
          <p className="px-3 text-xs font-medium text-slate-500">
            Onboarding · {completedSteps}/3
          </p>
          <div className="mt-2 space-y-1">
            {[
              {
                id: 'ai-config' as ActiveView,
                label: '1. AI Configuration',
                icon: SlidersHorizontal,
                done: onboardingDone.ai,
              },
              {
                id: 'business-agent' as ActiveView,
                label: '2. Business Agent',
                icon: Bot,
                done: onboardingDone.business,
              },
              {
                id: 'tools' as ActiveView,
                label: '3. Tool & CRM Setup',
                icon: Wrench,
                done: onboardingDone.tools,
              },
            ].map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-blue-50 text-[#1D4ED8]'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.done && (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-6">
          <p className="px-3 text-xs font-medium text-slate-500">Workspace</p>
          <div className="mt-2 space-y-1">
            {[
              { id: 'autopilot' as ActiveView, label: 'Autopilot', icon: Zap },
              { id: 'leads' as ActiveView, label: 'Lead Generation', icon: Search },
              { id: 'outreach' as ActiveView, label: 'Outreach', icon: Mail },
              { id: 'meetings' as ActiveView, label: 'Meetings & Meet', icon: Calendar },
              { id: 'docs' as ActiveView, label: 'Documentation', icon: BookOpen },
              { id: 'settings' as ActiveView, label: 'Settings', icon: Settings },
            ].map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigate(item.id)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-blue-50 text-[#1D4ED8]'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="border-t border-slate-200 p-4">
        <div className="flex items-center gap-3">
          {user.photoURL ? (
            <img
              src={user.photoURL}
              alt={user.displayName || 'Account avatar'}
              referrerPolicy="no-referrer"
              className="h-8 w-8 shrink-0 rounded-full object-cover"
            />
          ) : (
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700">
              {(user.displayName || user.email || 'U')[0].toUpperCase()}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium text-slate-900">
              {user.displayName || 'Connected account'}
            </p>
            <p className="truncate text-[11px] text-slate-500">{user.email}</p>
          </div>
        </div>
        {sessionInfo && (
          <button
            type="button"
            onClick={() => navigate('settings')}
            className={`mt-2.5 flex w-full items-center justify-between rounded-md px-2 py-1 text-[11px] font-medium transition-colors hover:bg-slate-100 ${
              sessionInfo.expiringSoon || sessionInfo.googleExpired
                ? 'text-amber-700'
                : 'text-slate-600'
            }`}
          >
            <span>
              {(() => {
                const totalMins = Math.max(0, Math.ceil(sessionInfo.remainingMs / 60_000));
                const hrs = Math.floor(totalMins / 60);
                const mins = totalMins % 60;
                return hrs > 0 ? `Session: ${hrs}h ${mins}m left` : `Session: ${mins}m left`;
              })()}
            </span>
            <span className="font-mono text-[10px] text-slate-500">
              {sessionInfo.sessionType === 'app-10h'
                ? sessionInfo.googleExpired
                  ? 'Reconnect Cal'
                  : '10h app'
                : sessionInfo.storageMode === 'session-tab'
                ? 'Tab memory'
                : 'RAM only'}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={handleSignOut}
          className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-[#F7F8FA] text-[#0F172A]">
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white lg:sticky lg:top-0 lg:block lg:h-screen">
        {sidebarContent}
      </aside>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/30"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 h-full w-64 border-r border-slate-200 bg-white">
            {sidebarContent}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4 sm:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <p className="truncate text-sm text-slate-500">
              <span>Sales Agent</span>
              <span aria-hidden="true"> / </span>
              {activeView === 'lead-detail' ? (
                <>
                  <button
                    type="button"
                    onClick={() => navigate('leads')}
                    className="hover:text-slate-900 hover:underline"
                  >
                    Lead Generation
                  </button>
                  <span aria-hidden="true"> / </span>
                  <span className="font-medium text-slate-900">
                    {workspace.leads.find((l) => l.id === selectedLeadId)?.companyName ||
                      'Lead Details'}
                  </span>
                </>
              ) : (
                <span className="font-medium text-slate-900">{VIEW_TITLES[activeView]}</span>
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              role="switch"
              aria-checked={workspace.automation.testMode}
              onClick={() =>
                updateWorkspace((prev) => ({
                  ...prev,
                  automation: { ...prev.automation, testMode: !prev.automation.testMode },
                }))
              }
              className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                workspace.automation.testMode
                  ? 'border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span
                className={`relative inline-flex h-3.5 w-6 items-center rounded-full transition-colors ${
                  workspace.automation.testMode ? 'bg-amber-600' : 'bg-slate-300'
                }`}
              >
                <span
                  className={`inline-block h-2.5 w-2.5 transform rounded-full bg-white transition-transform ${
                    workspace.automation.testMode ? 'translate-x-3' : 'translate-x-0.5'
                  }`}
                />
              </span>
              {workspace.automation.testMode ? 'Test Mode: ON' : 'Test Mode: OFF'}
            </button>
            <button
              type="button"
              onClick={() =>
                navigate(
                  activeView === 'leads'
                    ? 'outreach'
                    : activeView === 'overview' && completedSteps < 3
                    ? !onboardingDone.ai
                      ? 'ai-config'
                      : !onboardingDone.business
                      ? 'business-agent'
                      : 'tools'
                    : 'leads'
                )
              }
              className="whitespace-nowrap shrink-0 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#1E40AF]"
            >
              {activeView === 'leads'
                ? 'Open Outreach'
                : completedSteps < 3
                ? 'Continue Setup'
                : 'Find Leads'}
            </button>
          </div>
        </header>

        {workspace.automation.testMode && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 sm:px-8">
            <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
              <span>
                <strong>Test Mode active:</strong> All emails, WhatsApp messages, admin
                summaries, and Calendar invites redirect to{' '}
                <span className="font-mono">
                  {workspace.automation.testEmail || DEFAULT_TEST_EMAIL}
                </span>{' '}
                &middot;{' '}
                <span className="font-mono">
                  {normalizeTestPhone(workspace.automation.testPhone || DEFAULT_TEST_PHONE)}
                </span>
                .
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => navigate('autopilot')}
                  className="font-semibold text-amber-900 underline hover:text-amber-950"
                >
                  Open Test Run
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateWorkspace((prev) => ({
                      ...prev,
                      automation: { ...prev.automation, testMode: false },
                    }))
                  }
                  className="font-semibold text-slate-700 hover:text-slate-950"
                >
                  Turn Off
                </button>
              </div>
            </div>
          </div>
        )}

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-8">
          {activeView === 'overview' && (
            <OverviewView
              workspace={workspace}
              status={status}
              upcomingEventsCount={events.length}
              events={events}
              onNavigate={navigate}
            />
          )}

          {activeView === 'autopilot' && (
            <AutopilotView
              workspace={workspace}
              status={status}
              isRunningCycle={isRunningCycle}
              testRunProgress={testRunProgress}
              onUpdateAutomation={(next: AutomationConfig) => {
                updateWorkspace((prev) => ({ ...prev, automation: next }));
              }}
              onRunCycleNow={handleRunAutonomousCycle}
              onCheckRepliesNow={handleCheckRepliesNow}
              onRunTestRun={handleRunTestRun}
              onSendAdminSummary={(lead: Lead) => handleSendAdminSummary(lead)}
              onBookForLead={(lead: Lead) => {
                setSelectedLeadId(lead.id);
                navigate('meetings');
              }}
              onNavigate={navigate}
            />
          )}

          {activeView === 'ai-config' && (
            <AiConfigView
              config={workspace.aiConfig}
              status={status}
              onSave={(next: AiConfig, advance?: boolean) => {
                updateWorkspace((prev) => ({ ...prev, aiConfig: next }));
                if (advance) navigate('business-agent');
              }}
            />
          )}

          {activeView === 'business-agent' && (
            <BusinessAgentView
              token={token}
              aiConfig={workspace.aiConfig}
              profile={workspace.businessAgent}
              businessNotes={workspace.businessNotes}
              onSaveProfile={(profile: BusinessAgentProfile, notes: string) => {
                updateWorkspace((prev) => ({
                  ...prev,
                  businessAgent: profile,
                  businessNotes: notes,
                }));
                void emitCrmWebhook('agent.profile_created', {
                  companyName: profile.companyName,
                  websiteUrl: profile.websiteUrl,
                  industry: profile.industry,
                  services: profile.services,
                  targetAudience: profile.targetAudience,
                });
              }}
              onContinueToTools={() => navigate('tools')}
              onAuthExpired={handleAuthExpired}
            />
          )}

          {activeView === 'tools' && (
            <ToolConfigView
              token={token}
              userEmail={user.email || ''}
              config={workspace.toolConfig}
              status={status}
              webhookLogs={workspace.webhookLogs}
              onWebhookLog={appendWebhookLog}
              onRefreshStatus={refreshStatus}
              onSave={(next: ToolConfig, finish?: boolean) => {
                updateWorkspace((prev) => ({ ...prev, toolConfig: next }));
                if (finish) navigate('overview');
              }}
              onCreateInstantMeet={async () => {
                await handleCreateInstantMeet();
              }}
              onAuthExpired={handleAuthExpired}
            />
          )}

          {activeView === 'leads' && (
            <LeadsView
              token={token}
              aiConfig={workspace.aiConfig}
              toolConfig={workspace.toolConfig}
              businessAgent={workspace.businessAgent}
              leads={workspace.leads}
              sources={workspace.leadSources}
              onAddLeads={(newLeads: Lead[], newSources: GroundedSource[]) => {
                updateWorkspace((prev) => {
                  let nextUsage = incrementDailyUsage(
                    prev.dailyUsage,
                    'aiCredits',
                    AI_CREDIT_COSTS.searchLeads
                  );
                  if (newLeads.length > 0) {
                    nextUsage = incrementDailyUsage(nextUsage, 'leads', newLeads.length);
                  }
                  return {
                    ...prev,
                    dailyUsage: nextUsage,
                    leads: [...newLeads, ...prev.leads],
                    leadSources: [
                      ...newSources.filter(
                        (s) => !prev.leadSources.some((existing) => existing.url === s.url)
                      ),
                      ...prev.leadSources,
                    ].slice(0, 30),
                  };
                });
                if (newLeads.length > 0) {
                  void emitCrmWebhook('lead.discovered', {
                    count: newLeads.length,
                    leads: newLeads,
                  });
                }
              }}
              onOpenLead={(lead: Lead) => {
                setSelectedLeadId(lead.id);
                navigate('lead-detail');
              }}
              onRemoveLead={(leadId: string) => {
                updateWorkspace((prev) => ({
                  ...prev,
                  leads: prev.leads.filter((l) => l.id !== leadId),
                }));
                if (selectedLeadId === leadId) setSelectedLeadId(null);
              }}
              onDraftForLead={(lead: Lead) => {
                setSelectedLeadId(lead.id);
                navigate('outreach');
              }}
              onBookForLead={(lead: Lead) => {
                setSelectedLeadId(lead.id);
                navigate('meetings');
              }}
              onSyncLeadsToCrm={async (leadsToSync: Lead[]) => {
                await emitCrmWebhook(
                  'lead.discovered',
                  { count: leadsToSync.length, manualSync: true, leads: leadsToSync },
                  true
                );
              }}
              onAuthExpired={handleAuthExpired}
            />
          )}

          {activeView === 'lead-detail' && (() => {
            const activeLead = workspace.leads.find((l) => l.id === selectedLeadId);
            if (!activeLead) {
              return (
                <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
                  <p className="text-sm font-medium text-slate-900">Lead not found</p>
                  <button
                    type="button"
                    onClick={() => navigate('leads')}
                    className="mt-3 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF]"
                  >
                    Back to Lead Generation
                  </button>
                </div>
              );
            }
            return (
              <LeadDetailView
                token={token}
                lead={activeLead}
                aiConfig={workspace.aiConfig}
                toolConfig={workspace.toolConfig}
                businessAgent={workspace.businessAgent}
                dailyLimits={workspace.dailyLimits}
                dailyUsage={workspace.dailyUsage}
                outreachLog={workspace.outreachLog}
                activityLog={workspace.activityLog}
                latestMeetUrl={workspace.meetSpaces[0]?.meetingUri}
                onBack={() => navigate('leads')}
                onUpdateLead={(updated: Lead) => {
                  updateWorkspace((prev) => ({
                    ...prev,
                    leads: prev.leads.map((l) => (l.id === updated.id ? updated : l)),
                  }));
                }}
                onDeleteLead={(leadId: string) => {
                  updateWorkspace((prev) => ({
                    ...prev,
                    leads: prev.leads.filter((l) => l.id !== leadId),
                  }));
                  setSelectedLeadId(null);
                  navigate('leads');
                }}
                onConsumeAiCredits={(amount: number) => {
                  updateWorkspace((prev) => ({
                    ...prev,
                    dailyUsage: incrementDailyUsage(prev.dailyUsage, 'aiCredits', amount),
                  }));
                }}
                onDraftForLead={(lead: Lead) => {
                  setSelectedLeadId(lead.id);
                  navigate('outreach');
                }}
                onBookForLead={(lead: Lead) => {
                  setSelectedLeadId(lead.id);
                  navigate('meetings');
                }}
                onSendAdminSummary={(lead: Lead) => handleSendAdminSummary(lead)}
                onSyncLeadToCrm={async (lead: Lead) => {
                  await emitCrmWebhook(
                    'lead.discovered',
                    { count: 1, manualSync: true, leads: [lead] },
                    true
                  );
                }}
                onAuthExpired={handleAuthExpired}
              />
            );
          })()}

          {activeView === 'outreach' && (
            <OutreachView
              token={token}
              aiConfig={workspace.aiConfig}
              toolConfig={workspace.toolConfig}
              businessAgent={workspace.businessAgent}
              leads={workspace.leads}
              selectedLeadId={selectedLeadId}
              meetSpaces={workspace.meetSpaces}
              outreachLog={workspace.outreachLog}
              status={status}
              onLogEntry={(entry: OutreachLogEntry) => {
                updateWorkspace((prev) => {
                  const key = entry.channel === 'email' ? 'emails' : 'whatsapp';
                  const nextUsage =
                    entry.status === 'sent'
                      ? incrementDailyUsage(prev.dailyUsage, key, 1)
                      : prev.dailyUsage;
                  return {
                    ...prev,
                    dailyUsage: nextUsage,
                    outreachLog: [entry, ...prev.outreachLog],
                    leads:
                      entry.status === 'sent'
                        ? prev.leads.map((l) =>
                            l.id === entry.leadId
                              ? {
                                  ...l,
                                  lastContactedAt: entry.sentAt,
                                  followUpCount: (l.followUpCount || 0) + 1,
                                }
                              : l
                          )
                        : prev.leads,
                  };
                });
                if (entry.status === 'sent') {
                  void emitCrmWebhook('outreach.sent', {
                    leadId: entry.leadId,
                    leadCompany: entry.leadCompany,
                    channel: entry.channel,
                    recipient: entry.recipient,
                    subject: entry.subject,
                  });
                }
              }}
              onUpdateLeadStatus={(leadId: string, nextStatus: Lead['status']) => {
                updateWorkspace((prev) => ({
                  ...prev,
                  leads: prev.leads.map((l) =>
                    l.id === leadId ? { ...l, status: nextStatus } : l
                  ),
                }));
              }}
              onAuthExpired={handleAuthExpired}
              testMode={workspace.automation.testMode}
              testEmail={workspace.automation.testEmail || DEFAULT_TEST_EMAIL}
              testPhone={normalizeTestPhone(workspace.automation.testPhone || DEFAULT_TEST_PHONE)}
            />
          )}

          {activeView === 'meetings' && (
            <MeetingsView
              token={token}
              toolConfig={workspace.toolConfig}
              businessAgent={workspace.businessAgent}
              leads={workspace.leads}
              selectedLeadId={selectedLeadId}
              events={events}
              loadingEvents={loadingEvents}
              eventsError={eventsError}
              meetSpaces={workspace.meetSpaces}
              testMode={workspace.automation.testMode}
              testEmail={workspace.automation.testEmail || DEFAULT_TEST_EMAIL}
              onRefreshEvents={refreshEvents}
              onCreateInstantMeet={handleCreateInstantMeet}
              onLeadMeetingBooked={(leadId: string, meta) => {
                const bookedLead = workspace.leads.find((l) => l.id === leadId);
                updateWorkspace((prev) => ({
                  ...prev,
                  dailyUsage: incrementDailyUsage(prev.dailyUsage, 'meetings', 1),
                  leads: prev.leads.map((l) =>
                    l.id === leadId
                      ? {
                          ...l,
                          status: 'meeting-booked',
                          meetingUrl: meta?.meetUrl || l.meetingUrl,
                          meetingStartIso: meta?.startIso || l.meetingStartIso,
                        }
                      : l
                  ),
                  activityLog: [
                    {
                      id: crypto.randomUUID(),
                      type: 'meeting' as const,
                      leadId,
                      leadCompany: bookedLead?.companyName || 'Lead',
                      channel: 'google-meet' as const,
                      title: `Meeting booked with ${bookedLead?.companyName || 'lead'}`,
                      detail: meta?.meetUrl
                        ? `Google Meet ready: ${meta.meetUrl}`
                        : 'Scheduled on Google Calendar.',
                      status: 'success' as const,
                      createdAt: new Date().toISOString(),
                    },
                    ...prev.activityLog,
                  ].slice(0, 100),
                }));
                if (bookedLead) {
                  void emitCrmWebhook('meeting.scheduled', {
                    leadId: bookedLead.id,
                    companyName: bookedLead.companyName,
                    contactEmail: bookedLead.contactEmail,
                    meetingUrl: meta?.meetUrl,
                    meetingStartIso: meta?.startIso,
                  });
                  if (workspace.automation.autoNotifyAdminOnMeeting) {
                    void handleSendAdminSummary(
                      {
                        ...bookedLead,
                        meetingUrl: meta?.meetUrl,
                        meetingStartIso: meta?.startIso,
                      },
                      meta
                    );
                  }
                }
              }}
              onAuthExpired={handleAuthExpired}
            />
          )}

          {activeView === 'docs' && (
            <DocsView
              token={token}
              onOpenChatbot={() => setChatbotOpen(true)}
              onAuthExpired={handleAuthExpired}
            />
          )}

          {activeView === 'settings' && (
            <SettingsView
              token={token}
              userEmail={user.email || ''}
              sessionInfo={sessionInfo}
              aiConfig={workspace.aiConfig}
              toolConfig={workspace.toolConfig}
              dailyLimits={workspace.dailyLimits}
              dailyUsage={workspace.dailyUsage}
              automation={workspace.automation}
              status={status}
              onSaveAiConfig={(next: AiConfig) => {
                updateWorkspace((prev) => ({ ...prev, aiConfig: next }));
              }}
              onSaveToolConfig={(next: ToolConfig) => {
                updateWorkspace((prev) => ({
                  ...prev,
                  toolConfig: next,
                  dailyLimits: {
                    ...prev.dailyLimits,
                    emails: next.smtp.dailyLimit || prev.dailyLimits.emails,
                  },
                }));
              }}
              onSaveDailyLimits={(next: DailyToolLimits) => {
                updateWorkspace((prev) => ({
                  ...prev,
                  dailyLimits: next,
                  toolConfig: {
                    ...prev.toolConfig,
                    smtp: {
                      ...prev.toolConfig.smtp,
                      dailyLimit: next.emails,
                    },
                  },
                }));
              }}
              onSaveAutomation={(next: AutomationConfig) => {
                updateWorkspace((prev) => ({ ...prev, automation: next }));
              }}
              onRefreshStatus={refreshStatus}
              onRefreshSessionInfo={() => setSessionInfo(getSessionInfo())}
              onReconnectGoogle={handleReconnectGoogle}
              onClearSessionAndSignOut={handleSignOut}
              onNavigate={navigate}
              onAuthExpired={handleAuthExpired}
            />
          )}
        </main>
      </div>

      <HelpChatbot
        token={token}
        activeView={activeView}
        workspace={workspace}
        status={status}
        onboardingDone={completedSteps}
        open={chatbotOpen}
        onToggle={setChatbotOpen}
        onOpenDocs={() => navigate('docs')}
        onAuthExpired={handleAuthExpired}
      />
    </div>
  );
}
