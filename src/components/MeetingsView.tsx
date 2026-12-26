import { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Copy, ExternalLink, Loader2, RefreshCw, Trash2, Video } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  BusinessAgentProfile,
  CalendarEvent,
  InstantMeetSpace,
  Lead,
  ToolConfig,
} from '../types';
import { ConfirmModal } from './ConfirmModal';

interface MeetingsViewProps {
  token: string;
  toolConfig: ToolConfig;
  businessAgent: BusinessAgentProfile | null;
  leads: Lead[];
  selectedLeadId: string | null;
  events: CalendarEvent[];
  loadingEvents: boolean;
  eventsError: string | null;
  meetSpaces: InstantMeetSpace[];
  onRefreshEvents: () => Promise<void>;
  onCreateInstantMeet: () => Promise<InstantMeetSpace>;
  onLeadMeetingBooked: (
    leadId: string,
    meta?: { meetUrl?: string; startIso?: string; summary?: string }
  ) => void;
  onAuthExpired: () => void;
  testMode?: boolean;
  testEmail?: string;
}

function getDefaultStartInput(): string {
  const next = new Date(Date.now() + 24 * 60 * 60 * 1000);
  next.setMinutes(0, 0, 0);
  if (next.getHours() < 9) next.setHours(10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}T${pad(next.getHours())}:${pad(next.getMinutes())}`;
}

export function MeetingsView({
  token,
  toolConfig,
  businessAgent,
  leads,
  selectedLeadId,
  events,
  loadingEvents,
  eventsError,
  meetSpaces,
  onRefreshEvents,
  onCreateInstantMeet,
  onLeadMeetingBooked,
  onAuthExpired,
  testMode = false,
  testEmail = 'developer.kritatechnosolutions@gmail.com',
}: MeetingsViewProps) {
  const selectedLead = leads.find((l) => l.id === selectedLeadId) || null;
  const [summary, setSummary] = useState(
    selectedLead
      ? `Discovery Call — ${selectedLead.companyName} & ${businessAgent?.companyName || 'Our Team'}`
      : `Sales Discovery Call`
  );
  const [attendeeEmail, setAttendeeEmail] = useState(selectedLead?.contactEmail || '');
  const [startLocal, setStartLocal] = useState(getDefaultStartInput);
  const [duration, setDuration] = useState(toolConfig.calendar.defaultDurationMinutes);
  const [description, setDescription] = useState('');
  const [checkingFree, setCheckingFree] = useState(false);
  const [availabilityMsg, setAvailabilityMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmSchedule, setConfirmSchedule] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const [eventToDelete, setEventToDelete] = useState<CalendarEvent | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [copiedUri, setCopiedUri] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedLead) return;
    setSummary(
      `Discovery Call — ${selectedLead.companyName} & ${businessAgent?.companyName || 'Our Team'}`
    );
    setAttendeeEmail(selectedLead.contactEmail || '');
    const questions = businessAgent?.discoveryQuestions?.slice(0, 3) || [];
    if (questions.length > 0) {
      setDescription(`Agenda:\n${questions.map((q) => `- ${q}`).join('\n')}`);
    }
  }, [selectedLead, businessAgent]);

  const computeRange = () => {
    const start = new Date(startLocal);
    const end = new Date(start.getTime() + duration * 60 * 1000);
    return { start, end };
  };

  const handleCheckAvailability = async () => {
    const { start, end } = computeRange();
    if (Number.isNaN(start.getTime())) {
      setAvailabilityMsg({ ok: false, text: 'Pick a valid date and time first.' });
      return;
    }
    setCheckingFree(true);
    setAvailabilityMsg(null);
    try {
      const res = await apiRequest<{ busy: Array<{ start: string; end: string }> }>(
        '/api/google/calendar/freebusy',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            timeMin: start.toISOString(),
            timeMax: end.toISOString(),
          }),
        }
      );
      if (res.busy.length === 0) {
        setAvailabilityMsg({ ok: true, text: 'Slot is open on your primary Google Calendar.' });
      } else {
        setAvailabilityMsg({
          ok: false,
          text: `Conflict found with ${res.busy.length} busy block(s) during this time.`,
        });
      }
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setAvailabilityMsg({ ok: false, text: apiErr.message || 'Could not check availability.' });
    } finally {
      setCheckingFree(false);
    }
  };

  const handleConfirmSchedule = async () => {
    const { start, end } = computeRange();
    if (Number.isNaN(start.getTime())) return;
    const effectiveSummary =
      testMode && !summary.trim().startsWith('[TEST]')
        ? `[TEST] ${summary.trim()}`
        : summary.trim();
    const effectiveAttendee = testMode ? testEmail.trim() : attendeeEmail.trim();
    const effectiveDescription = testMode
      ? `[TEST MODE — Intended attendee: ${attendeeEmail.trim() || 'N/A'}]\n\n${description.trim()}`
      : description.trim();
    setScheduling(true);
    setNotice(null);
    try {
      const res = await apiRequest<{ event?: CalendarEvent }>(
        '/api/google/calendar/events',
        token,
        {
          method: 'POST',
          body: JSON.stringify({
            summary: effectiveSummary,
            description: effectiveDescription,
            startIso: start.toISOString(),
            endIso: end.toISOString(),
            attendeeEmail: effectiveAttendee,
            timeZone: toolConfig.calendar.timeZone,
          }),
        }
      );
      const meetUrl =
        res.event?.hangoutLink ||
        res.event?.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')?.uri;
      if (selectedLead) {
        onLeadMeetingBooked(selectedLead.id, {
          meetUrl,
          startIso: start.toISOString(),
          summary: effectiveSummary,
        });
      }
      setNotice({
        ok: true,
        text: testMode
          ? `[TEST MODE] Calendar invite sent to ${effectiveAttendee} with a Google Meet link. Admin test summary triggered.`
          : 'Meeting scheduled on Google Calendar with a Google Meet link. Admin summary notification triggered.',
      });
      setConfirmSchedule(false);
      await onRefreshEvents();
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setNotice({ ok: false, text: apiErr.message || 'Could not schedule meeting.' });
      setConfirmSchedule(false);
    } finally {
      setScheduling(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!eventToDelete) return;
    setDeleting(true);
    setNotice(null);
    try {
      await apiRequest(
        `/api/google/calendar/events/${encodeURIComponent(eventToDelete.id)}`,
        token,
        { method: 'DELETE' }
      );
      setNotice({ ok: true, text: `Canceled "${eventToDelete.summary || 'meeting'}".` });
      setEventToDelete(null);
      await onRefreshEvents();
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setNotice({ ok: false, text: apiErr.message || 'Could not cancel event.' });
      setEventToDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleInstantMeet = async () => {
    setCreatingSpace(true);
    setNotice(null);
    try {
      const created = await onCreateInstantMeet();
      setNotice({
        ok: true,
        text: `Created Google Meet space: ${created.meetingUri || 'ready'}.`,
      });
    } catch (err: unknown) {
      const apiErr = err as { status?: number; message?: string };
      if (apiErr.status === 401) {
        onAuthExpired();
        return;
      }
      setNotice({ ok: false, text: apiErr.message || 'Could not create Google Meet space.' });
    } finally {
      setCreatingSpace(false);
    }
  };

  const handleCopy = async (uri: string) => {
    await navigator.clipboard.writeText(uri);
    setCopiedUri(uri);
    window.setTimeout(() => setCopiedUri(null), 1800);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-5 sm:flex-row sm:items-end">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Meetings &amp; Google Meet
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Check real Google Calendar availability, schedule prospect calls with
            automatic Google Meet links, or generate instant meeting rooms.
          </p>
        </div>
        <button
          type="button"
          onClick={handleInstantMeet}
          disabled={creatingSpace}
          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
        >
          {creatingSpace ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Video className="h-4 w-4 text-[#1D4ED8]" />
          )}
          Instant Meet Link
        </button>
      </div>

      {notice && (
        <p
          className={`rounded-lg border px-4 py-3 text-sm ${
            notice.ok
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {notice.text}
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Scheduler */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6 lg:col-span-5">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <Calendar className="h-4 w-4 text-[#1D4ED8]" />
            <h2 className="text-base font-semibold text-slate-900">Schedule a call</h2>
          </div>

          <div>
            <label htmlFor="meet-title" className="block text-sm font-medium text-slate-800">
              Meeting title
            </label>
            <input
              id="meet-title"
              type="text"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div>
            <label htmlFor="meet-email" className="block text-sm font-medium text-slate-800">
              Prospect email (optional invite)
            </label>
            <input
              id="meet-email"
              type="email"
              value={attendeeEmail}
              onChange={(e) => setAttendeeEmail(e.target.value)}
              placeholder="prospect@company.com"
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label htmlFor="meet-start" className="block text-sm font-medium text-slate-800">
                Start date &amp; time
              </label>
              <input
                id="meet-start"
                type="datetime-local"
                value={startLocal}
                onChange={(e) => setStartLocal(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="meet-duration" className="block text-sm font-medium text-slate-800">
                Minutes
              </label>
              <select
                id="meet-duration"
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm text-slate-900"
              >
                <option value={15}>15</option>
                <option value={30}>30</option>
                <option value={45}>45</option>
                <option value={60}>60</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="meet-desc" className="block text-sm font-medium text-slate-800">
              Agenda / discovery notes
            </label>
            <textarea
              id="meet-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          {availabilityMsg && (
            <p
              className={`flex items-center gap-1.5 text-xs font-medium ${
                availabilityMsg.ok ? 'text-emerald-700' : 'text-amber-800'
              }`}
            >
              {availabilityMsg.ok && <CheckCircle2 className="h-3.5 w-3.5" />}
              {availabilityMsg.text}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={handleCheckAvailability}
              disabled={checkingFree}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {checkingFree && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Check Availability
            </button>
            <button
              type="button"
              onClick={() => setConfirmSchedule(true)}
              disabled={!summary.trim() || !startLocal}
              className="whitespace-nowrap rounded-lg bg-[#1D4ED8] px-4 py-2 text-sm font-medium text-white hover:bg-[#1E40AF] disabled:opacity-50"
            >
              Schedule with Meet
            </button>
          </div>
        </section>

        {/* Events + Meet Spaces */}
        <div className="space-y-6 lg:col-span-7">
          <section className="rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
              <h2 className="text-base font-semibold text-slate-900">
                Upcoming Google Calendar events
              </h2>
              <button
                type="button"
                onClick={onRefreshEvents}
                disabled={loadingEvents}
                className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingEvents ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {eventsError && (
              <p className="border-b border-red-100 bg-red-50 px-6 py-3 text-sm text-red-800">
                {eventsError}
              </p>
            )}

            {loadingEvents && events.length === 0 ? (
              <div className="space-y-3 p-6">
                <div className="h-10 animate-pulse rounded-lg bg-slate-100" />
                <div className="h-10 animate-pulse rounded-lg bg-slate-100" />
              </div>
            ) : events.length === 0 ? (
              <div className="px-6 py-10 text-center text-sm text-slate-500">
                No upcoming meetings on your primary calendar.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100">
                {events.map((ev) => {
                  const startStr = ev.start?.dateTime || ev.start?.date;
                  const meetUrl =
                    ev.hangoutLink ||
                    ev.conferenceData?.entryPoints?.find((p) => p.entryPointType === 'video')
                      ?.uri;
                  return (
                    <li
                      key={ev.id}
                      className="flex flex-col justify-between gap-3 px-6 py-4 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-slate-900">
                          {ev.summary || 'Untitled event'}
                        </p>
                        <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                          {startStr ? new Date(startStr).toLocaleString() : 'Time TBD'}
                        </p>
                        {ev.attendees && ev.attendees.length > 0 && (
                          <p className="mt-0.5 truncate text-xs text-slate-500">
                            {ev.attendees.map((a) => a.email).join(', ')}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-3">
                        {meetUrl && (
                          <a
                            href={meetUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-[#1D4ED8] hover:underline"
                          >
                            <Video className="h-3.5 w-3.5" />
                            Join Meet
                          </a>
                        )}
                        {ev.htmlLink && (
                          <a
                            href={ev.htmlLink}
                            target="_blank"
                            rel="noreferrer"
                            aria-label="Open in Google Calendar"
                            className="text-slate-400 hover:text-slate-700"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => setEventToDelete(ev)}
                          aria-label={`Cancel ${ev.summary || 'event'}`}
                          className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {meetSpaces.length > 0 && (
            <section className="rounded-xl border border-slate-200 bg-white">
              <div className="border-b border-slate-100 px-6 py-4">
                <h2 className="text-base font-semibold text-slate-900">
                  Instant Google Meet links
                </h2>
              </div>
              <ul className="divide-y divide-slate-100">
                {meetSpaces.map((space) => (
                  <li
                    key={space.meetingUri || space.createdAt}
                    className="flex items-center justify-between gap-3 px-6 py-3.5 text-sm"
                  >
                    <div className="min-w-0">
                      <a
                        href={space.meetingUri}
                        target="_blank"
                        rel="noreferrer"
                        className="block truncate font-mono text-xs text-[#1D4ED8] hover:underline"
                      >
                        {space.meetingUri}
                      </a>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Code: {space.meetingCode || '—'} ·{' '}
                        {new Date(space.createdAt).toLocaleString()}
                      </p>
                    </div>
                    {space.meetingUri && (
                      <button
                        type="button"
                        onClick={() => handleCopy(space.meetingUri!)}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Copy className="h-3 w-3" />
                        {copiedUri === space.meetingUri ? 'Copied' : 'Copy'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      <ConfirmModal
        open={confirmSchedule}
        title="Create Google Calendar event?"
        description="This will add the meeting to your primary calendar, attach a Google Meet link, and send an invite if an attendee email is entered."
        details={[
          { label: 'Title', value: summary },
          { label: 'Start', value: startLocal ? new Date(startLocal).toLocaleString() : '' },
          { label: 'Duration', value: `${duration} minutes` },
          { label: 'Attendee', value: attendeeEmail || 'No external invitee' },
        ]}
        confirmLabel="Create Event"
        isLoading={scheduling}
        onConfirm={handleConfirmSchedule}
        onCancel={() => setConfirmSchedule(false)}
      />

      <ConfirmModal
        open={Boolean(eventToDelete)}
        title="Cancel this calendar event?"
        description={`Are you sure you want to delete "${eventToDelete?.summary || 'this event'}" from Google Calendar?`}
        confirmLabel="Delete Event"
        destructive
        isLoading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setEventToDelete(null)}
      />
    </div>
  );
}
