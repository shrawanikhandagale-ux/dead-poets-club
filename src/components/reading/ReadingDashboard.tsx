import React, { useState, useEffect } from 'react';
import {
  BookOpen,
  Clock,
  Flame,
  Pause,
  Play,
  CheckCircle2,
  XCircle,
  Calendar,
  TrendingUp,
} from 'lucide-react';
import { ReadingSession, ReadingStatistics } from '../../types/book';
import { useReducedMotion } from 'motion/react';

interface ReadingDashboardProps {
  stats: ReadingStatistics;
  activeSession: ReadingSession | null;
  recentSessions: ReadingSession[];
  loading?: boolean;
  onPauseSession: (sessionId: string) => Promise<void>;
  onResumeSession: (sessionId: string) => Promise<void>;
  onFinishSession: (
    sessionId: string,
    opts: { pagesEnd?: number | null; sessionNote?: string }
  ) => Promise<void>;
  onDiscardSession: (sessionId: string) => Promise<void>;
}

function formatDuration(totalSeconds: number): string {
  const secs = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const rem = secs % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${rem}s`;
  return `${rem}s`;
}

export const ReadingDashboard: React.FC<ReadingDashboardProps> = ({
  stats,
  activeSession,
  recentSessions,
  loading = false,
  onPauseSession,
  onResumeSession,
  onFinishSession,
  onDiscardSession,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [activityWindow, setActivityWindow] = useState<'week' | 'month'>('week');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [finishPagesEnd, setFinishPagesEnd] = useState<string>('');
  const [finishNote, setFinishNote] = useState<string>('');
  const [actionBusy, setActionBusy] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeSession || activeSession.status !== 'active') return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeSession?.id, activeSession?.status]);

  useEffect(() => {
    if (activeSession?.pages_start !== null && activeSession?.pages_start !== undefined) {
      setFinishPagesEnd(String(activeSession.pages_start));
    } else {
      setFinishPagesEnd('');
    }
    setFinishNote('');
  }, [activeSession?.id]);

  const liveElapsedSeconds = (() => {
    if (!activeSession) return 0;
    if (activeSession.status !== 'active') return activeSession.duration_seconds;
    const segmentStart = new Date(
      activeSession.last_resumed_at || activeSession.started_at
    ).getTime();
    const delta = Math.max(0, Math.floor((nowMs - segmentStart) / 1000));
    return activeSession.duration_seconds + delta;
  })();

  const activitySeries =
    activityWindow === 'week' ? stats.weeklyActivity : stats.monthlyActivity;
  const maxMinutes = Math.max(1, ...activitySeries.map(d => d.minutes));

  const runAction = async (fn: () => Promise<void>) => {
    setActionError(null);
    setActionBusy(true);
    try {
      await fn();
    } catch (err: any) {
      setActionError(err?.message || 'Unable to update reading session.');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <section aria-label="Reading companion statistics and sessions" className="space-y-6">
      {/* 1. Active / Paused Session Recovery Card */}
      {activeSession && (
        <div className="p-5 sm:p-6 bg-[#FFF9F3] border-2 border-[#443223] rounded-lg shadow-[4px_4px_0px_#443223] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dashed border-[#A08670] pb-3">
            <div>
              <span className="font-mono text-[10px] uppercase tracking-widest text-[#755151] font-semibold block">
                {activeSession.status === 'active'
                  ? 'ACTIVE READING SESSION'
                  : 'PAUSED READING SESSION'}
              </span>
              <h3 className="font-editorial text-2xl text-[#443223]">
                {activeSession.book_title || 'Currently Reading'}
              </h3>
            </div>
            <div className="text-right">
              <span className="font-mono text-2xl font-bold text-[#443223] block">
                {formatDuration(liveElapsedSeconds)}
              </span>
              {activeSession.pages_start !== null &&
                activeSession.pages_start !== undefined && (
                  <span className="font-mono text-[11px] text-[#72583E]">
                    Started at p. {activeSession.pages_start}
                  </span>
                )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-3">
              <label
                htmlFor="dashboard-finish-page"
                className="block font-mono text-[10px] uppercase tracking-wider text-[#72583E] mb-1"
              >
                Ending Page (optional)
              </label>
              <input
                id="dashboard-finish-page"
                type="number"
                min={activeSession.pages_start ?? 0}
                value={finishPagesEnd}
                onChange={e => setFinishPagesEnd(e.target.value)}
                placeholder="e.g. 148"
                className="w-full px-3 py-1.5 text-sm font-mono bg-[#FCF8F2] border border-[#A08670] rounded text-[#443223]"
              />
            </div>

            <div className="sm:col-span-5">
              <label
                htmlFor="dashboard-finish-note"
                className="block font-mono text-[10px] uppercase tracking-wider text-[#72583E] mb-1"
              >
                Private Session Note (optional)
              </label>
              <input
                id="dashboard-finish-note"
                type="text"
                value={finishNote}
                onChange={e => setFinishNote(e.target.value)}
                placeholder="Brief reflection from this sitting..."
                className="w-full px-3 py-1.5 text-sm font-sans bg-[#FCF8F2] border border-[#A08670] rounded text-[#443223]"
              />
            </div>

            <div className="sm:col-span-4 flex flex-wrap gap-2 justify-end">
              {activeSession.status === 'active' ? (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => runAction(() => onPauseSession(activeSession.id))}
                  className="btn-secondary text-xs py-1.5 px-3 cursor-pointer disabled:opacity-50"
                >
                  <Pause className="w-3.5 h-3.5" />
                  <span>Pause</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => runAction(() => onResumeSession(activeSession.id))}
                  className="btn-secondary text-xs py-1.5 px-3 cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>Resume</span>
                </button>
              )}

              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  runAction(() =>
                    onFinishSession(activeSession.id, {
                      pagesEnd: finishPagesEnd.trim()
                        ? parseInt(finishPagesEnd, 10)
                        : null,
                      sessionNote: finishNote,
                    })
                  )
                }
                className="btn-primary text-xs py-1.5 px-3 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Finish</span>
              </button>

              <button
                type="button"
                disabled={actionBusy}
                onClick={() => runAction(() => onDiscardSession(activeSession.id))}
                aria-label="Discard open session"
                className="p-1.5 rounded border border-[#784743]/40 text-[#784743] hover:bg-[#784743]/10 cursor-pointer disabled:opacity-50"
              >
                <XCircle className="w-4 h-4" />
              </button>
            </div>
          </div>

          {actionError && (
            <p className="text-xs font-sans text-[#784743]">{actionError}</p>
          )}
        </div>
      )}

      {/* 2. Verified Reading Metrics */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="p-4 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223]">
          <Clock className="w-4 h-4 text-[#755151] mb-1.5" />
          <span className="font-editorial text-2xl text-[#443223] block">
            {formatDuration(stats.totalReadingSeconds)}
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#72583E]">
            Recorded Reading Time
          </span>
        </div>

        <div className="p-4 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223]">
          <BookOpen className="w-4 h-4 text-[#755151] mb-1.5" />
          <span className="font-editorial text-2xl text-[#443223] block">
            {stats.completedBooksCount}
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#72583E]">
            Volumes Completed
          </span>
        </div>

        <div className="p-4 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223]">
          <TrendingUp className="w-4 h-4 text-[#755151] mb-1.5" />
          <span className="font-editorial text-2xl text-[#443223] block">
            {stats.totalPagesRead}
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#72583E]">
            Pages Recorded
          </span>
        </div>

        <div className="p-4 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223]">
          <Flame className="w-4 h-4 text-amber-700 mb-1.5" />
          <span className="font-editorial text-2xl text-[#443223] block">
            {stats.currentStreakDays} {stats.currentStreakDays === 1 ? 'Day' : 'Days'}
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider text-[#72583E]">
            Active Streak (Best {stats.longestStreakDays}d)
          </span>
        </div>
      </div>

      {/* 3. Weekly / Monthly Activity & Reading History */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223] space-y-4">
          <div className="flex items-center justify-between border-b border-dashed border-[#A08670] pb-2.5">
            <div>
              <h3 className="font-editorial text-2xl text-[#443223]">
                Reading Cadence
              </h3>
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#72583E]">
                Minutes logged per day
              </p>
            </div>
            <div className="flex gap-1.5">
              {(['week', 'month'] as const).map(win => (
                <button
                  key={win}
                  type="button"
                  onClick={() => setActivityWindow(win)}
                  className={`px-2.5 py-1 rounded text-xs font-mono border cursor-pointer capitalize ${
                    activityWindow === win
                      ? 'bg-[#755151] text-[#FFF9F3] border-[#443223]'
                      : 'bg-[#FFF9F3] text-[#443223] border-[#A08670]'
                  }`}
                >
                  {win === 'week' ? '7 Days' : '30 Days'}
                </button>
              ))}
            </div>
          </div>

          {stats.totalSessionsCount === 0 ? (
            <div className="py-8 text-center border border-dashed border-[#A08670] rounded bg-[#FFF9F3]">
              <Calendar className="w-6 h-6 text-[#A08670] mx-auto mb-1.5" />
              <p className="font-sans text-xs text-[#72583E] max-w-sm mx-auto">
                No completed reading sessions yet. Open any volume in the Library to start a timed sitting.
              </p>
            </div>
          ) : (
            <div
              className="flex items-end gap-1.5 h-36 pt-4 px-1"
              role="img"
              aria-label={`Reading minutes over the last ${activityWindow === 'week' ? 7 : 30} days`}
            >
              {activitySeries.map(day => {
                const heightPct = day.minutes > 0 ? Math.max(10, Math.round((day.minutes / maxMinutes) * 100)) : 4;
                return (
                  <div
                    key={day.date}
                    className="flex-1 flex flex-col items-center justify-end h-full group"
                    title={`${day.date}: ${day.minutes} min${day.pages > 0 ? `, ${day.pages} pages` : ''}`}
                  >
                    <div
                      className={`w-full rounded-t border border-[#443223]/40 ${
                        day.minutes > 0 ? 'bg-[#755151]' : 'bg-[#DBC4A5]/45'
                      } ${prefersReducedMotion ? '' : 'transition-all duration-300'}`}
                      style={{ height: `${heightPct}%` }}
                    />
                    {activityWindow === 'week' && (
                      <span className="font-mono text-[9px] text-[#72583E] mt-1">
                        {day.date.slice(5)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223] space-y-3">
          <div className="border-b border-dashed border-[#A08670] pb-2.5">
            <h3 className="font-editorial text-2xl text-[#443223]">
              Recent Sittings
            </h3>
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#72583E]">
              Verified session log
            </p>
          </div>

          {loading ? (
            <p className="font-sans text-xs text-[#72583E] py-4">Loading reading log...</p>
          ) : recentSessions.length === 0 ? (
            <p className="font-sans text-xs text-[#72583E] py-6 text-center">
              Your completed reading sessions will be inscribed here.
            </p>
          ) : (
            <ul className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
              {recentSessions.slice(0, 8).map(sess => (
                <li
                  key={sess.id}
                  className="p-3 rounded bg-[#FFF9F3] border border-[#A08670] space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-sans text-xs font-semibold text-[#443223] truncate">
                      {sess.book_title || 'Archived Volume'}
                    </span>
                    <span className="font-mono text-[10px] text-[#755151] flex-shrink-0">
                      {formatDuration(sess.duration_seconds)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] font-mono text-[#72583E]">
                    <span>{sess.reading_date}</span>
                    {sess.pages_read > 0 && <span>+{sess.pages_read} pages</span>}
                  </div>
                  {sess.session_note && (
                    <p className="font-sans text-xs text-[#58432D] italic pt-1 border-t border-dashed border-[#A08670]/50">
                      “{sess.session_note}”
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
};
