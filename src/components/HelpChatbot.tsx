import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  HelpCircle,
  Loader2,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { getAiCreditPercent } from '../lib/usage';
import type {
  ActiveView,
  AssistantChatMessage,
  IntegrationsStatus,
  WorkspaceState,
} from '../types';

interface HelpChatbotProps {
  token: string;
  activeView: ActiveView;
  workspace: WorkspaceState;
  status: IntegrationsStatus | null;
  onboardingDone: number;
  open: boolean;
  onToggle: (next: boolean) => void;
  onOpenDocs: () => void;
  onAuthExpired: () => void;
}

interface FaqContext {
  autopilotMode: string;
  intervalMinutes: number;
  leadsCount: number;
  aiCreditPercent: number;
  smtpReady: boolean;
  whatsappReady: boolean;
}

interface DefaultFaqItem {
  question: string;
  pattern: RegExp;
  getAnswer: (ctx: FaqContext) => string;
}

function formatStatusLine(ctx: FaqContext): string {
  return `\n\nYour current status: Mode: ${ctx.autopilotMode} · Leads: ${ctx.leadsCount} · AI credits used: ${Math.round(ctx.aiCreditPercent)}% · Gmail SMTP: ${ctx.smtpReady ? 'ready' : 'needs setup'} · WhatsApp: ${ctx.whatsappReady ? 'ready' : 'needs setup'}.`;
}

const DEFAULT_FAQS: DefaultFaqItem[] = [
  {
    question: 'How does the autonomous agent work daily?',
    pattern: /daily|autonomous|autopilot|schedule|follow.?up|how.*agent.*work/i,
    getAnswer: (ctx) =>
      [
        `How the autonomous agent works daily (currently in ${ctx.autopilotMode} mode, checking every ${ctx.intervalMinutes} min):`,
        '1. Daily Reset & Limit Check: Resets counters on a new calendar day and checks caps for AI credits %, leads, Gmail emails, WhatsApp messages, meetings, and webhooks.',
        '2. Lead Discovery: Searches for fresh matching businesses using your Business Agent’s suggested queries.',
        '3. Invalid Filter & Enrichment: Drops leads with no website and no contact details. For leads with a website but missing info, scans the homepage plus up to 2 contact/about pages to fill emails, phones, WhatsApp, and socials.',
        '4. Service Categorization: Assigns each lead your best-matching service — or automatically pitches Website Development if they have contact details but no website.',
        '5. Unique Campaigns: Writes and sends tailored Gmail + WhatsApp intro messages for new leads when SMTP/WhatsApp credentials are ready.',
        '6. Old Lead Follow-Ups: Checks earlier leads past your follow-up gap days and sends follow-ups in Gmail and WhatsApp inviting them to Google Meet.',
        '7. Admin Meeting Summary: Once a lead books a Google Meet call, emails and WhatsApps a handoff summary to your configured Admin Email and Admin WhatsApp number.',
      ].join('\n') + formatStatusLine(ctx),
  },
  {
    question: 'How do I fix the WhatsApp token error?',
    pattern: /whatsapp|token|cannot parse|oauth access token|phone number id/i,
    getAnswer: (ctx) =>
      [
        'To fix "Invalid OAuth access token - Cannot parse access token":',
        '1. Generate or copy a valid Meta Graph API or permanent System User token (usually starts with EAA...).',
        '2. Replace WHATSAPP_ACCESS_TOKEN in AI Studio top-right gear icon → Secrets (or inside your desktop .env file). Do NOT add quotes, spaces, newlines, or "Bearer ".',
        '3. Confirm your Phone Number ID in Settings contains digits only.',
        '4. Click Verify WhatsApp in Settings to confirm connection.',
      ].join('\n') + formatStatusLine(ctx),
  },
  {
    question: 'How does lead website enrichment work?',
    pattern: /lead|website|enrich|invalid|category|service|pitch/i,
    getAnswer: (ctx) =>
      [
        'Lead qualification & website enrichment rules:',
        '1. Invalid Lead: No website AND no contact details (email, phone, or WhatsApp) → automatically excluded.',
        '2. Website Available, Contacts Missing: Automatically scans the homepage and up to 2 contact/about pages to fill email, phone, WhatsApp, and social links. You can also click "Enrich from Website" inside Lead Details.',
        '3. No Website, Contact Available: Marked "Needs Website" and automatically pitched Website Development in campaigns and outreach drafts.',
        '4. Service Categories: Every valid lead is tagged with the best-fitting service from your Business Agent profile, filterable in Lead Generation and editable in Lead Details.',
      ].join('\n') + formatStatusLine(ctx),
  },
  {
    question: 'How do I set daily limits and AI credits %?',
    pattern: /credit|limit|quota|percentage|cap/i,
    getAnswer: (ctx) =>
      [
        'Managing daily tool limits and AI credits %:',
        '1. Open Settings in the left sidebar and scroll to Daily Tool Limits & Usage.',
        '2. Set daily caps for AI credits, leads collected, Gmail SMTP emails, WhatsApp messages, meetings, and CRM webhooks.',
        '3. The app automatically calculates your AI credits used % and pauses automated steps once any daily cap is hit.',
        '4. Counters reset automatically at the start of every new day.',
      ].join('\n') + formatStatusLine(ctx),
  },
  {
    question: 'How do I set up Gmail SMTP?',
    pattern: /smtp|gmail|app password/i,
    getAnswer: (ctx) =>
      [
        'To connect Gmail SMTP for outreach & admin summaries:',
        '1. Enable 2-Step Verification on your Google account and create a 16-character App Password.',
        '2. Save that password as GMAIL_SMTP_APP_PASSWORD in AI Studio gear icon → Secrets (or in your desktop .env file).',
        '3. In Settings, confirm host (smtp.gmail.com), port (465), sender email, and sender name.',
        '4. Click Verify SMTP to test your connection.',
      ].join('\n') + formatStatusLine(ctx),
  },
  {
    question: 'Where are my database and files stored?',
    pattern: /pglite|database|storage|file|backup|folder|data/i,
    getAnswer: () =>
      [
        'Sales Agent uses an inbuilt PGlite database (local PostgreSQL) plus your system’s file storage:',
        '• Dev / Web mode: ./data/pglite (database) and ./data/files (uploaded files).',
        '• Windows .exe mode: %APPDATA%\\Sales Agent\\SalesAgentData\\pglite and \\files.',
        'Open Documentation → Embedded PGlite Database & System File Storage to upload, download, or delete proposals, brochures, and CSV exports (up to 5 MB each).',
      ].join('\n'),
  },
  {
    question: 'How do I build the Windows .exe in VS Code?',
    pattern: /exe|windows|build|vscode|vs code|electron|desktop/i,
    getAnswer: () =>
      [
        'To build the Windows .exe on your PC (requires Node.js 20+):',
        '1. Pull latest & install once: git pull && npm install',
        '2. Run dev mode while editing code: npm run dev',
        '3. Test the desktop window with PGlite: npm run desktop:dev',
        '4. Build WITH your local .env (private PC only—do not share): npm run exe:win:with-env',
        '5. Build clean WITHOUT .env (safe to share): npm run exe:win',
        '6. Find your installer & portable .exe inside release/ (Sales-Agent-0.0.0-x64.exe).',
        'On first launch, PGlite folders/tables and %APPDATA%\\Sales Agent\\.env are created automatically.',
      ].join('\n'),
  },
];

function matchDefaultFaq(question: string, ctx: FaqContext): string | null {
  const exact = DEFAULT_FAQS.find(
    (item) => item.question.toLowerCase() === question.toLowerCase().trim()
  );
  if (exact) return exact.getAnswer(ctx);
  const patternMatch = DEFAULT_FAQS.find((item) => item.pattern.test(question));
  return patternMatch ? patternMatch.getAnswer(ctx) : null;
}

export function HelpChatbot({
  token,
  activeView,
  workspace,
  status,
  onboardingDone,
  open,
  onToggle,
  onOpenDocs,
  onAuthExpired,
}: HelpChatbotProps) {
  const [messages, setMessages] = useState<AssistantChatMessage[]>([]);
  const [loadedHistory, setLoadedHistory] = useState(false);
  const [showQuickList, setShowQuickList] = useState(false);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || loadedHistory) return;
    let active = true;
    apiRequest<{ messages: AssistantChatMessage[] }>('/api/assistant/messages', token)
      .then((res) => {
        if (!active) return;
        setMessages(res.messages || []);
        setLoadedHistory(true);
      })
      .catch((err: unknown) => {
        const apiErr = err as { status?: number };
        if (apiErr.status === 401) onAuthExpired();
        setLoadedHistory(true);
      });
    return () => {
      active = false;
    };
  }, [open, loadedHistory, token, onAuthExpired]);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, sending, open]);

  const buildContext = (): FaqContext => {
    const smtpReady = Boolean(
      status?.smtp.configured ||
        (status?.smtp.passwordConfigured && workspace.toolConfig.smtp.user.trim())
    );
    const whatsappReady = Boolean(
      status?.whatsapp.configured ||
        (status?.whatsapp.tokenConfigured &&
          /^\d{5,25}$/.test(workspace.toolConfig.whatsapp.phoneNumberId.trim()))
    );
    return {
      autopilotMode: workspace.automation.mode,
      intervalMinutes: workspace.automation.intervalMinutes || 30,
      leadsCount: workspace.leads.length,
      aiCreditPercent: getAiCreditPercent(workspace.dailyUsage, workspace.dailyLimits),
      smtpReady,
      whatsappReady,
    };
  };

  const sendQuestion = async (rawQuestion: string, forcePreset = false) => {
    const question = rawQuestion.trim();
    if (!question || sending) return;

    setInput('');
    setError(null);
    setShowQuickList(false);

    const ctx = buildContext();
    const userMsg: AssistantChatMessage = {
      id: `local-${crypto.randomUUID()}`,
      role: 'user',
      content: question,
      createdAt: new Date().toISOString(),
    };

    const presetAnswer = matchDefaultFaq(question, ctx);
    if (forcePreset || presetAnswer) {
      const replyMsg: AssistantChatMessage = {
        id: `local-${crypto.randomUUID()}`,
        role: 'assistant',
        content: presetAnswer || DEFAULT_FAQS[0].getAnswer(ctx),
        sourceLabel: 'Instant guide',
        createdAt: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMsg, replyMsg]);

      // Persist silently in PGlite in the background (never blocks or shows error)
      void apiRequest('/api/assistant/chat', token, {
        method: 'POST',
        body: JSON.stringify({
          question,
          activeView,
          appContext: {
            onboardingDone,
            leadsCount: ctx.leadsCount,
            autopilotMode: ctx.autopilotMode,
            aiCreditPercent: ctx.aiCreditPercent,
            smtpReady: ctx.smtpReady,
            whatsappReady: ctx.whatsappReady,
            businessName: workspace.businessAgent?.companyName || '',
          },
          provider: workspace.aiConfig.provider,
          model: workspace.aiConfig.model,
          autoFailover: workspace.aiConfig.autoFailover,
          fallbackChain: workspace.aiConfig.fallbackChain,
          thinkingLevel: 'minimal',
        }),
      }).catch(() => {});
      return;
    }

    setSending(true);
    setMessages((prev) => [...prev, userMsg]);

    try {
      const res = await apiRequest<{
        userMessage?: AssistantChatMessage | null;
        reply: AssistantChatMessage;
      }>('/api/assistant/chat', token, {
        method: 'POST',
        body: JSON.stringify({
          question,
          activeView,
          appContext: {
            onboardingDone,
            leadsCount: ctx.leadsCount,
            autopilotMode: ctx.autopilotMode,
            aiCreditPercent: ctx.aiCreditPercent,
            smtpReady: ctx.smtpReady,
            whatsappReady: ctx.whatsappReady,
            businessName: workspace.businessAgent?.companyName || '',
          },
          history: messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
          provider: workspace.aiConfig.provider,
          model: workspace.aiConfig.model,
          autoFailover: workspace.aiConfig.autoFailover,
          fallbackChain: workspace.aiConfig.fallbackChain,
          thinkingLevel: 'minimal',
        }),
      });

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== userMsg.id),
        res.userMessage || userMsg,
        res.reply,
      ]);
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setError(apiErr.message || 'Unable to reach the help assistant right now.');
    } finally {
      setSending(false);
    }
  };

  const handleClear = async () => {
    try {
      await apiRequest('/api/assistant/messages', token, { method: 'DELETE' });
      setMessages([]);
      setError(null);
      setShowQuickList(false);
    } catch (err: unknown) {
      const apiErr = err as { status?: number };
      if (apiErr.status === 401) onAuthExpired();
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  return (
    <>
      {/* Floating Help Trigger */}
      {!open && (
        <button
          type="button"
          onClick={() => onToggle(true)}
          aria-label="Open Help Guide Chatbot"
          className="fixed right-5 bottom-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#1D4ED8] px-4 py-3 text-sm font-medium text-white shadow-lg transition-colors hover:bg-[#1E40AF]"
        >
          <HelpCircle className="h-4 w-4" />
          <span className="hidden sm:inline">Help Guide</span>
        </button>
      )}

      {/* Drawer Panel */}
      {open && (
        <section
          aria-label="In-app Help & Guidance Chatbot"
          className="fixed right-4 bottom-4 z-50 flex h-[540px] max-h-[calc(100vh-2rem)] w-[calc(100vw-2rem)] max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        >
          <header className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Agent Help Chatbot</h2>
              <p className="text-[11px] text-slate-500">
                Ask any doubt about setup, Autopilot, leads, or building the .exe
              </p>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  onOpenDocs();
                  onToggle(false);
                }}
                title="Open full Documentation"
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
              >
                <BookOpen className="h-4 w-4" />
              </button>
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleClear()}
                  title="Clear chat history"
                  className="rounded-md p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onToggle(false)}
                aria-label="Close help chatbot"
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </header>

          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
            {messages.length === 0 ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-700">
                  Hi! I can clarify any doubt about using Sales Agent — onboarding, fixing
                  Gmail or WhatsApp setup, how the daily autonomous agent runs, lead
                  enrichment rules, local PGlite storage, or building the Windows `.exe` in
                  VS Code.
                </div>
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-slate-500">
                    Default questions (instant answers)
                  </p>
                  {DEFAULT_FAQS.map((item) => (
                    <button
                      key={item.question}
                      type="button"
                      onClick={() => void sendQuestion(item.question, true)}
                      className="block w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs font-medium text-slate-700 transition-colors hover:border-[#1D4ED8]/40 hover:bg-blue-50/40 hover:text-[#1D4ED8]"
                    >
                      {item.question}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${
                    msg.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-[88%] whitespace-pre-wrap rounded-xl px-3.5 py-2.5 text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-[#1D4ED8] text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-800'
                    }`}
                  >
                    {msg.content}
                  </div>
                  {msg.role === 'assistant' && msg.sourceLabel && (
                    <span className="mt-1 px-1 text-[10px] text-slate-400">
                      {msg.sourceLabel}
                    </span>
                  )}
                </div>
              ))
            )}

            {sending && (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1D4ED8]" />
                Thinking…
              </div>
            )}

            {error && (
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {error}
              </p>
            )}
            <div ref={endRef} />
          </div>

          {messages.length > 0 && (
            <div className="border-t border-slate-100 bg-slate-50/80 px-3 py-2">
              <button
                type="button"
                onClick={() => setShowQuickList((v) => !v)}
                className="text-[11px] font-medium text-[#1D4ED8] hover:underline"
              >
                {showQuickList ? 'Hide default questions' : 'Show default questions'}
              </button>
              {showQuickList && (
                <div className="mt-2 max-h-36 space-y-1 overflow-y-auto">
                  {DEFAULT_FAQS.map((item) => (
                    <button
                      key={item.question}
                      type="button"
                      onClick={() => void sendQuestion(item.question, true)}
                      className="block w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-left text-[11px] font-medium text-slate-700 hover:border-[#1D4ED8]/40 hover:text-[#1D4ED8]"
                    >
                      {item.question}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-2 border-t border-slate-200 bg-white p-3"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask a doubt about Sales Agent…"
              className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-[#1D4ED8] focus:outline-none"
            />
            <button
              type="submit"
              disabled={!input.trim() || sending}
              aria-label="Send question"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#1D4ED8] text-white hover:bg-[#1E40AF] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </section>
      )}
    </>
  );
}
