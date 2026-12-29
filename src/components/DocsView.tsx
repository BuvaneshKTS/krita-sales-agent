import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Database,
  Download,
  FolderOpen,
  HardDrive,
  HelpCircle,
  Loader2,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { StorageSummary, StoredFileMeta } from '../types';
import { ConfirmModal } from './ConfirmModal';

interface DocsViewProps {
  token: string;
  onOpenChatbot: () => void;
  onAuthExpired: () => void;
}

const DAILY_FLOW_STEPS = [
  {
    step: '01',
    title: 'Daily Limit & Credit Check',
    detail:
      'At the start of each cycle, the agent resets counters if a new day has started and checks your configured caps for AI credits %, leads, Gmail SMTP emails, WhatsApp messages, meetings, and webhooks.',
  },
  {
    step: '02',
    title: 'Lead Discovery',
    detail:
      'Uses the search queries generated from your Business Agent website profile to discover real matching businesses in your target region.',
  },
  {
    step: '03',
    title: 'Invalid Filtering & Website Enrichment',
    detail:
      'Any business with NO website and NO contact details is excluded automatically. If a lead has a website but lacks email, phone, WhatsApp, or social links, the server scans the homepage and up to two contact/about pages to fill missing fields.',
  },
  {
    step: '04',
    title: 'Service Categorization & No-Website Pitch',
    detail:
      'Leads with contact details but NO website are marked "Needs Website" and automatically assigned to pitch Website Development. Leads with websites are categorized under the best-fitting service from your Business Agent profile.',
  },
  {
    step: '05',
    title: 'Unique Campaigns (Gmail + WhatsApp)',
    detail:
      'For newly discovered leads, the agent writes a unique campaign angle plus tailored Gmail and WhatsApp messages pitching the assigned service category (or Website Development) and sends them when live credentials are configured.',
  },
  {
    step: '06',
    title: 'Old Lead Follow-Ups → Google Meet',
    detail:
      'Checks previously contacted/drafted leads that have passed your follow-up gap days (up to your max follow-up count) and sends concise Gmail & WhatsApp follow-ups guiding prospects to book a Google Meet discovery call.',
  },
  {
    step: '07',
    title: 'Meeting Booked → Admin Owner Summary',
    detail:
      'When a lead moves to a Google Meet call, the system creates a crisp executive summary (contact details, campaign angle, outreach history, Meet link, talking points) and sends it to your configured Admin Email and Admin WhatsApp number.',
  },
];

const VSCODE_COMMANDS = [
  {
    id: 'install',
    label: '1. Install project packages (run once in VS Code terminal)',
    cmd: 'npm install',
  },
  {
    id: 'dev',
    label: '2. Run locally while enhancing code',
    cmd: 'npm run dev',
  },
  {
    id: 'desktop-dev',
    label: '3. Test the desktop window with embedded PGlite DB before packaging',
    cmd: 'npm run desktop:dev',
  },
  {
    id: 'exe-win-env',
    label: '4a. Build Windows .exe WITH your local .env bundled (private PC only — do not share)',
    cmd: 'npm run exe:win:with-env',
  },
  {
    id: 'exe-win',
    label: '4b. Build clean Windows .exe WITHOUT .env (safe to share; output in release/)',
    cmd: 'npm run exe:win',
  },
  {
    id: 'exe-dir',
    label: 'Optional: Fast unpacked folder build for quick testing',
    cmd: 'npm run exe:win:dir',
  },
];

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function DocsView({ token, onOpenChatbot, onAuthExpired }: DocsViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageSummary | null>(null);
  const [files, setFiles] = useState<StoredFileMeta[]>([]);
  const [loadingStorage, setLoadingStorage] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [category, setCategory] = useState('proposal');
  const [storageNotice, setStorageNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [fileToDelete, setFileToDelete] = useState<StoredFileMeta | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const desktopBridge = (
    window as Window & {
      salesAgentDesktop?: {
        isDesktop: boolean;
        openDataFolder?: () => Promise<void>;
      };
    }
  ).salesAgentDesktop;

  const loadStorage = useCallback(async () => {
    setLoadingStorage(true);
    try {
      const [info, list] = await Promise.all([
        apiRequest<StorageSummary>('/api/storage/info', token),
        apiRequest<{ files: StoredFileMeta[] }>('/api/files', token),
      ]);
      setStorageInfo(info);
      setFiles(list.files || []);
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setStorageNotice({
        ok: false,
        text: apiErr.message || 'Unable to load local PGlite storage details.',
      });
    } finally {
      setLoadingStorage(false);
    }
  }, [token, onAuthExpired]);

  useEffect(() => {
    void loadStorage();
  }, [loadStorage]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      setCopiedId(null);
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      setStorageNotice({ ok: false, text: 'Please select a file smaller than 5 MB.' });
      return;
    }

    setUploading(true);
    setStorageNotice(null);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });

      await apiRequest<{ file: StoredFileMeta }>('/api/files/upload', token, {
        method: 'POST',
        body: JSON.stringify({
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          category,
          contentBase64: base64,
        }),
      });
      setStorageNotice({ ok: true, text: `Saved "${file.name}" to local system storage.` });
      await loadStorage();
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setStorageNotice({ ok: false, text: apiErr.message || 'File upload failed.' });
    } finally {
      setUploading(false);
    }
  };

  const handleDownload = async (item: StoredFileMeta) => {
    try {
      const res = await fetch(`/api/files/${encodeURIComponent(item.id)}/download`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onAuthExpired();
        return;
      }
      if (!res.ok) throw new Error('Download failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = item.originalName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setStorageNotice({
        ok: false,
        text: err instanceof Error ? err.message : 'Could not download file.',
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!fileToDelete) return;
    const target = fileToDelete;
    setFileToDelete(null);
    try {
      await apiRequest(`/api/files/${encodeURIComponent(target.id)}`, token, {
        method: 'DELETE',
      });
      setStorageNotice({ ok: true, text: `Removed "${target.originalName}" from storage.` });
      await loadStorage();
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setStorageNotice({ ok: false, text: apiErr.message || 'Could not delete file.' });
    }
  };

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Documentation &amp; Local Storage
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Complete guide on how to use Sales Agent, how daily autonomous runs work,
            embedded PGlite database storage, and Windows `.exe` build commands.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenChatbot}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-medium text-white hover:bg-[#1E40AF]"
        >
          <HelpCircle className="h-4 w-4" />
          Ask Help Chatbot
        </button>
      </div>

      {/* Quick Start Guide */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-base font-semibold text-slate-900">
          1. Quick Start — How to Use the App
        </h2>
        <ol className="mt-4 grid grid-cols-1 gap-4 text-sm md:grid-cols-2">
          {[
            {
              title: 'Step 1 · AI Configuration',
              body: 'Select your primary AI provider (Gemini, OpenAI, Anthropic, Groq, Mistral, or OpenRouter), tone, call-to-action, follow-up gap days, and automatic failover chain.',
            },
            {
              title: 'Step 2 · Business Agent',
              body: 'Analyze your company website so the agent learns your services, target audience, pain points, objection handlers, email/WhatsApp templates, and suggested lead queries.',
            },
            {
              title: 'Step 3 · Tool & CRM Setup',
              body: 'Save Gmail SMTP sender details, Meta WhatsApp Phone Number ID / Business Account ID, Google Calendar duration, and optional CRM webhook URL.',
            },
            {
              title: 'Step 4 · Settings & Daily Limits',
              body: 'Configure daily caps for AI credits, leads, emails, WhatsApp, meetings, and webhooks, plus Admin Email & WhatsApp for automatic meeting summaries.',
            },
            {
              title: 'Step 5 · Lead Generation & Details',
              body: 'Search leads or add manually. Invalid leads are filtered out, missing website contacts are extracted automatically, no-website leads pitch Website Development, and clicking any lead opens its full details & stepper.',
            },
            {
              title: 'Step 6 · Autopilot, Outreach & Meetings',
              body: 'Send messages manually in Outreach, schedule Google Meet calls in Meetings, or enable Autonomous Mode in Autopilot so the agent runs daily cycles within your limits.',
            },
          ].map((item) => (
            <li key={item.title} className="rounded-lg border border-slate-100 bg-slate-50/70 p-4">
              <p className="font-semibold text-slate-900">{item.title}</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">{item.body}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Daily Autonomous Workflow */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-2 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              2. How the Autonomous Agent Works Daily
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Every background interval (default 30 min) or manual Run Now executes these 7 steps in order.
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500">Auto-resets every midnight</span>
        </div>

        <ol className="mt-4 divide-y divide-slate-100">
          {DAILY_FLOW_STEPS.map((item) => (
            <li key={item.step} className="flex gap-4 py-3.5">
              <span className="mt-0.5 shrink-0 font-mono text-xs font-semibold text-[#1D4ED8] tabular-nums">
                {item.step}
              </span>
              <div>
                <p className="text-sm font-semibold text-slate-900">{item.title}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-slate-600">{item.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      {/* Local PGlite Database & File Storage Manager */}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <Database className="h-4 w-4 text-[#1D4ED8]" />
              3. Embedded PGlite Database &amp; System File Storage
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              All workspace records sync to the inbuilt PGlite PostgreSQL database. Brochures,
              proposals, pitch decks, and CSV exports are stored directly on system disk storage.
            </p>
          </div>
          {desktopBridge?.isDesktop && desktopBridge.openDataFolder && (
            <button
              type="button"
              onClick={() => void desktopBridge.openDataFolder?.()}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              Open Data Folder
            </button>
          )}
        </div>

        {loadingStorage ? (
          <div className="flex items-center gap-2 py-4 text-xs text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            Checking local PGlite storage…
          </div>
        ) : (
          storageInfo && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-3.5">
                <p className="text-[11px] font-medium text-slate-500">Database Engine</p>
                <p className="mt-1 text-sm font-semibold text-slate-900">PGlite (PostgreSQL)</p>
              </div>
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-3.5">
                <p className="text-[11px] font-medium text-slate-500">Storage Location</p>
                <p className="mt-1 truncate font-mono text-xs font-semibold text-slate-900">
                  {storageInfo.dataFolderLabel}
                </p>
              </div>
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-3.5">
                <p className="text-[11px] font-medium text-slate-500">Database Snapshot</p>
                <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                  {formatBytes(storageInfo.workspaceBytes)}
                </p>
              </div>
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-3.5">
                <p className="text-[11px] font-medium text-slate-500">Stored Files</p>
                <p className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                  {storageInfo.fileCount} ({formatBytes(storageInfo.totalFileBytes)})
                </p>
              </div>
            </div>
          )
        )}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            aria-label="File category"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
          >
            <option value="proposal">Proposal</option>
            <option value="brochure">Brochure / Deck</option>
            <option value="leads-export">Leads CSV Export</option>
            <option value="contract">Contract / NDA</option>
            <option value="general">General Document</option>
          </select>
          <input
            ref={fileInputRef}
            type="file"
            onChange={(e) => void handleFileSelected(e)}
            className="hidden"
            accept=".pdf,.csv,.txt,.md,.json,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.webp"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {uploading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Upload className="h-3.5 w-3.5" />
            )}
            {uploading ? 'Saving…' : 'Save File to System Storage'}
          </button>
          <span className="text-[11px] text-slate-500">Max 5 MB per file</span>
        </div>

        {storageNotice && (
          <p
            className={`rounded-lg border px-3.5 py-2 text-xs ${
              storageNotice.ok
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-red-200 bg-red-50 text-red-800'
            }`}
          >
            {storageNotice.text}
          </p>
        )}

        {files.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-dashed border-slate-200 px-4 py-6 text-xs text-slate-500">
            <HardDrive className="h-4 w-4 shrink-0 text-slate-400" />
            No files saved yet. Upload proposals, brochures, or lead exports to store them locally.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {files.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-900">{item.originalName}</p>
                  <p className="mt-0.5 text-slate-500">
                    {item.category} · {formatBytes(item.sizeBytes)} ·{' '}
                    {new Date(item.createdAt).toLocaleString()}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDownload(item)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                  <button
                    type="button"
                    onClick={() => setFileToDelete(item)}
                    aria-label={`Delete ${item.originalName}`}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Windows EXE Build & VS Code Guide */}
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
        <div className="border-b border-slate-100 pb-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
            <Terminal className="h-4 w-4 text-[#1D4ED8]" />
            4. Build Windows `.exe` &amp; Enhance Code in VS Code
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Download or clone this project into VS Code (requires Node.js 20+). After making any
            code changes, run the build command below to generate a fresh Windows installer `.exe`
            and portable `.exe` with the inbuilt PGlite database and local file storage.
          </p>
        </div>

        <div className="space-y-3">
          {VSCODE_COMMANDS.map((entry) => (
            <div key={entry.id} className="space-y-1">
              <p className="text-xs font-medium text-slate-700">{entry.label}</p>
              <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-900 px-3.5 py-2.5 font-mono text-xs text-slate-100">
                <code className="overflow-x-auto">{entry.cmd}</code>
                <button
                  type="button"
                  onClick={() => void handleCopy(entry.id, entry.cmd)}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-slate-800 px-2.5 py-1 text-[11px] font-sans text-slate-200 hover:bg-slate-700"
                >
                  {copiedId === entry.id ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-700">
          <p className="font-semibold text-slate-900">Where desktop data &amp; secrets live:</p>
          <p className="mt-1">
            • <strong>Database (PGlite):</strong>{' '}
            <code className="font-mono">%APPDATA%\Sales Agent\SalesAgentData\pglite</code>
          </p>
          <p className="mt-0.5">
            • <strong>Uploaded Files:</strong>{' '}
            <code className="font-mono">%APPDATA%\Sales Agent\SalesAgentData\files</code>
          </p>
          <p className="mt-0.5">
            • <strong>Output `.exe` Location:</strong>{' '}
            <code className="font-mono">release/Sales-Agent-0.0.0-x64.exe</code> (installer &amp;
            portable) plus <code className="font-mono">release/win-unpacked/</code>.
          </p>
          <p className="mt-0.5">
            • <strong>Private Secrets (`.env`):</strong> Running{' '}
            <code className="font-mono">npm run exe:win:with-env</code> bundles your local{' '}
            <code className="font-mono">.env</code> and auto-copies it to{' '}
            <code className="font-mono">%APPDATA%\Sales Agent\.env</code> on first launch (private
            use only—do not share that <code className="font-mono">.exe</code>). Standard{' '}
            <code className="font-mono">npm run exe:win</code> excludes real secrets and seeds a
            blank starter template (or reads a portable <code className="font-mono">.env</code>{' '}
            placed beside the <code className="font-mono">.exe</code>).
          </p>
          <p className="mt-0.5">
            • <strong>10-Hour App Session:</strong> Sign in with Google once to stay active for 10
            hours (PGlite, Gmail SMTP/IMAP 60s reply watcher, AI, WhatsApp); click{' '}
            <strong>Reconnect Google</strong> in Settings only when Calendar/Meet needs a fresh
            1-hour Google token.
          </p>
          <p className="mt-0.5">
            • <strong>Offline Reference:</strong> The full Markdown guide is saved in your repo at{' '}
            <code className="font-mono">docs/USER_GUIDE.md</code>.
          </p>
        </div>
      </section>

      {/* Troubleshooting FAQ */}
      <section className="rounded-xl border border-slate-200 bg-white p-6">
        <h2 className="text-base font-semibold text-slate-900">5. Common Troubleshooting</h2>
        <dl className="mt-4 divide-y divide-slate-100 text-xs">
          <div className="py-3">
            <dt className="font-semibold text-slate-900">
              WhatsApp: &ldquo;Invalid OAuth access token - Cannot parse access token&rdquo;
            </dt>
            <dd className="mt-1 leading-relaxed text-slate-600">
              Replace <code>WHATSAPP_ACCESS_TOKEN</code> with a fresh Meta Graph API or permanent
              System User token (typically starts with <code>EAA</code>) with no quotes, spaces,
              newlines, or leading <code>Bearer </code>. Set it in AI Studio gear icon → Secrets
              (or your local desktop <code>.env</code>), and verify that Phone Number ID contains
              digits only.
            </dd>
          </div>
          <div className="py-3">
            <dt className="font-semibold text-slate-900">Gmail SMTP authentication fails</dt>
            <dd className="mt-1 leading-relaxed text-slate-600">
              Enable 2-Step Verification on your Google account, generate a 16-character App
              Password, and store it as <code>GMAIL_SMTP_APP_PASSWORD</code>. Confirm host{' '}
              <code>smtp.gmail.com</code>, port <code>465</code>, and sender email in Settings.
            </dd>
          </div>
          <div className="py-3">
            <dt className="font-semibold text-slate-900">AI model hits rate/quota limits</dt>
            <dd className="mt-1 leading-relaxed text-slate-600">
              Keep Auto-Failover enabled in AI Configuration and add backup provider keys (OpenAI,
              Anthropic, Groq, Mistral, or OpenRouter) so the agent automatically switches providers
              when one hits a limit.
            </dd>
          </div>
          <div className="py-3">
            <dt className="font-semibold text-slate-900">No leads returned or invalid leads filtered</dt>
            <dd className="mt-1 leading-relaxed text-slate-600">
              Leads with neither a website nor any contact details are excluded automatically to
              keep your pipeline clean. Try broadening your region or query, or click{' '}
              <strong>Enrich from Website</strong> inside any Lead Details page.
            </dd>
          </div>
        </dl>
      </section>

      <ConfirmModal
        open={Boolean(fileToDelete)}
        title={`Delete ${fileToDelete?.originalName || 'file'}?`}
        description="This permanently removes the file from your local system storage and PGlite database index."
        confirmLabel="Delete File"
        destructive
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setFileToDelete(null)}
      />
    </div>
  );
}
