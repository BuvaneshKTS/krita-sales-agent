import { useState } from 'react';
import { Calendar, Globe, Mail, Search, Video } from 'lucide-react';

interface SignedOutLandingProps {
  onSignIn: () => void;
  isSigningIn: boolean;
  notice: string | null;
}

const HERO_IMAGE = '/src/assets/images/signed_out_workspace_hero_1798105926562.jpg';

export function SignedOutLanding({
  onSignIn,
  isSigningIn,
  notice,
}: SignedOutLandingProps) {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <div className="min-h-screen bg-[#F7F8FA] text-[#0F172A]">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-6">
          <span className="whitespace-nowrap shrink-0 font-display text-lg font-bold tracking-tight text-slate-900">
            Sales Agent
          </span>
          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex">
            <span className="whitespace-nowrap shrink-0">AI Setup</span>
            <span className="whitespace-nowrap shrink-0">Website Analysis</span>
            <span className="whitespace-nowrap shrink-0">Lead Search</span>
            <span className="whitespace-nowrap shrink-0">Calendar &amp; Meet</span>
          </nav>
          <button
            type="button"
            onClick={onSignIn}
            disabled={isSigningIn}
            className="whitespace-nowrap shrink-0 rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-60"
          >
            {isSigningIn ? 'Signing in…' : 'Sign in'}
          </button>
        </div>
      </header>

      <main className="mx-auto grid max-w-6xl grid-cols-1 items-stretch gap-10 px-6 py-12 lg:grid-cols-12 lg:py-20">
        <div className="flex flex-col justify-center lg:col-span-6">
          <p className="text-sm font-medium text-[#1D4ED8]">
            Three-step agent onboarding
          </p>
          <h1 className="mt-3 text-4xl font-bold leading-[1.12] tracking-tight text-slate-900 sm:text-[2.75rem]">
            Build your AI sales agent from your website to booked meetings
          </h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600">
            Connect your Google account to configure your AI sales persona, analyze
            your business site, discover qualified prospects with Google Search,
            coordinate Gmail SMTP and WhatsApp follow-ups, and schedule calls with
            Google Calendar and Google Meet.
          </p>

          <div className="mt-8 flex flex-col items-start gap-3">
            <button
              type="button"
              onClick={onSignIn}
              disabled={isSigningIn}
              className="gsi-material-button"
            >
              <svg
                version="1.1"
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 48 48"
                className="h-5 w-5 shrink-0"
                aria-hidden="true"
              >
                <path
                  fill="#EA4335"
                  d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                />
                <path
                  fill="#4285F4"
                  d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                />
                <path
                  fill="#FBBC05"
                  d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                />
                <path
                  fill="#34A853"
                  d="M24 48c6.48 0 11.93-2.13 15.89-5.81l7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                />
              </svg>
              <span>{isSigningIn ? 'Connecting Google Account…' : 'Sign in with Google'}</span>
            </button>
            <p className="text-xs leading-relaxed text-slate-500">
              Requests permission to check availability and manage events in Google
              Calendar, and create meeting links in Google Meet.
            </p>
            {notice && (
              <p
                role="alert"
                className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900"
              >
                {notice}
              </p>
            )}
          </div>
        </div>

        <div className="lg:col-span-6">
          <div className="relative h-full min-h-[340px] overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
            {!imageFailed ? (
              <img
                src={HERO_IMAGE}
                alt="Minimalist executive workspace desk in natural morning light"
                referrerPolicy="no-referrer"
                onError={() => setImageFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-slate-100 via-slate-50 to-blue-50 p-10 text-center">
                <Globe className="h-10 w-10 text-slate-400" />
                <p className="mt-3 font-display text-lg font-semibold text-slate-800">
                  Sales Agent Workspace
                </p>
                <p className="mt-1 text-sm text-slate-500">
                  Website intelligence, outreach, and meeting scheduling in one place.
                </p>
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-6 border-t border-slate-200 pt-10 sm:grid-cols-2 lg:col-span-12 lg:grid-cols-4">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Globe className="h-4 w-4 text-[#1D4ED8]" />
              <h2 className="text-sm font-semibold">Website-Trained Persona</h2>
            </div>
            <p className="text-sm leading-relaxed text-slate-600">
              Enter your business URL to extract services, target buyers, discovery
              questions, and outreach copy automatically.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Search className="h-4 w-4 text-[#1D4ED8]" />
              <h2 className="text-sm font-semibold">Google Search Leads</h2>
            </div>
            <p className="text-sm leading-relaxed text-slate-600">
              Discover real companies matching your ideal customer profile with
              source links and fit rationale.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Mail className="h-4 w-4 text-[#1D4ED8]" />
              <h2 className="text-sm font-semibold">Gmail SMTP &amp; WhatsApp</h2>
            </div>
            <p className="text-sm leading-relaxed text-slate-600">
              Draft personalized follow-ups and review every message before it is
              dispatched through your configured channels.
            </p>
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-slate-900">
              <Calendar className="h-4 w-4 text-[#1D4ED8]" />
              <h2 className="text-sm font-semibold">Calendar &amp; Meet</h2>
            </div>
            <p className="text-sm leading-relaxed text-slate-600">
              Check real availability, send calendar invites, and attach Google Meet
              links for conversion calls.
            </p>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4 text-xs text-slate-500">
          <span>Sales Agent</span>
          <span className="flex items-center gap-1.5">
            <Video className="h-3.5 w-3.5" />
            Google Calendar &amp; Google Meet Connected Workspace
          </span>
        </div>
      </footer>
    </div>
  );
}
