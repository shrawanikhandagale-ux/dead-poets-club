import React, { useState, useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import {
  AnnotationType,
  Book,
  ReadingSession,
  ShelfStatus,
  UserAnnotation,
} from '../../types/book';
import {
  X,
  Star,
  Bookmark,
  Quote,
  Calendar,
  Layers,
  Share2,
  PenTool,
  Check,
  Play,
  Pause,
  CheckCircle2,
  XCircle,
  Clock,
  Trash2,
  Edit3,
  Highlighter,
} from 'lucide-react';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { useAuth } from '../../context/AuthContext';
import { PixelAvatar } from '../avatar/PixelAvatar';
import { BookCoverImage } from './BookCoverImage';
import { readingService } from '../../services/readingService';
import { shelfService } from '../../services/shelfService';

interface BookDetailModalProps {
  book: Book | null;
  isOpen?: boolean;
  onClose: () => void;
}

function formatSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) return `${hrs}h ${mins}m ${rem}s`;
  if (mins > 0) return `${mins}m ${rem}s`;
  return `${rem}s`;
}

export const BookDetailModal: React.FC<BookDetailModalProps> = ({ book, onClose }) => {
  const { user, shelves, updateBookShelf, removeBookShelf, refreshShelves } = useAuth();
  const prefersReducedMotion = useReducedMotion();

  const [isUpdatingShelf, setIsUpdatingShelf] = useState(false);
  const [shelfError, setShelfError] = useState<string | null>(null);

  // Reading progress state
  const [currentPageInput, setCurrentPageInput] = useState('');
  const [totalPagesInput, setTotalPagesInput] = useState('');
  const [progressSaving, setProgressSaving] = useState(false);
  const [progressSaved, setProgressSaved] = useState(false);
  const [progressError, setProgressError] = useState<string | null>(null);

  // Reading session state
  const [activeSession, setActiveSession] = useState<ReadingSession | null>(null);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionNote, setSessionNote] = useState('');
  const [sessionEndPage, setSessionEndPage] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Annotations (Bookmarks, Highlights, Private Notes)
  const [annotationType, setAnnotationType] = useState<AnnotationType>('note');
  const [annotationText, setAnnotationText] = useState('');
  const [passageText, setPassageText] = useState('');
  const [annotationPage, setAnnotationPage] = useState('');
  const [annotationLocation, setAnnotationLocation] = useState('');
  const [annotationSaving, setAnnotationSaving] = useState(false);
  const [annotationSaved, setAnnotationSaved] = useState(false);
  const [annotationError, setAnnotationError] = useState<string | null>(null);
  const [bookAnnotations, setBookAnnotations] = useState<UserAnnotation[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editNoteText, setEditNoteText] = useState('');

  const currentShelf = book ? shelves.find(s => s.book_id === book.id) : undefined;
  const status = currentShelf?.status;

  useEffect(() => {
    if (!book) return;
    setCurrentPageInput(
      currentShelf?.progress_pages ? String(currentShelf.progress_pages) : ''
    );
    setTotalPagesInput(
      currentShelf?.total_pages
        ? String(currentShelf.total_pages)
        : book.pages > 0
        ? String(book.pages)
        : ''
    );
  }, [book?.id, currentShelf?.progress_pages, currentShelf?.total_pages]);

  useEffect(() => {
    if (!book || !user) {
      setActiveSession(null);
      setBookAnnotations([]);
      return;
    }

    let mounted = true;
    Promise.all([
      readingService.getActiveSession(user.id).catch(() => null),
      readingService.getAnnotations(user.id, book.id).catch(() => []),
    ]).then(([sess, notes]) => {
      if (!mounted) return;
      setActiveSession(sess);
      setBookAnnotations(notes);
    });

    return () => {
      mounted = false;
    };
  }, [book?.id, user?.id]);

  useEffect(() => {
    if (!activeSession || activeSession.status !== 'active') return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeSession?.id, activeSession?.status]);

  if (!book) return null;

  const isSessionForThisBook =
    activeSession &&
    (activeSession.book_id === book.id || activeSession.work_id === book.id);

  const liveSeconds = (() => {
    if (!activeSession) return 0;
    if (activeSession.status !== 'active') return activeSession.duration_seconds;
    const segStart = new Date(
      activeSession.last_resumed_at || activeSession.started_at
    ).getTime();
    return activeSession.duration_seconds + Math.max(0, Math.floor((nowMs - segStart) / 1000));
  })();

  const effectiveTotalPages =
    (totalPagesInput ? parseInt(totalPagesInput, 10) : 0) ||
    currentShelf?.total_pages ||
    book.pages ||
    0;
  const effectiveCurrentPage =
    (currentPageInput ? parseInt(currentPageInput, 10) : 0) ||
    currentShelf?.progress_pages ||
    0;
  const progressPct =
    effectiveTotalPages > 0
      ? Math.min(100, Math.round((effectiveCurrentPage / effectiveTotalPages) * 100))
      : null;

  const handleShelfChange = async (newStatus: ShelfStatus) => {
    if (!user) {
      setShelfError('Please sign in to save volumes to your personal shelves.');
      return;
    }
    setShelfError(null);
    setIsUpdatingShelf(true);
    try {
      await updateBookShelf(book.id, newStatus);
    } catch (err: any) {
      setShelfError(err?.message || 'Failed to update shelf status.');
    } finally {
      setIsUpdatingShelf(false);
    }
  };

  const handleRemoveShelf = async () => {
    if (!user) return;
    setShelfError(null);
    setIsUpdatingShelf(true);
    try {
      await removeBookShelf(book.id);
    } catch (err: any) {
      setShelfError(err?.message || 'Failed to remove volume from shelf.');
    } finally {
      setIsUpdatingShelf(false);
    }
  };

  const handleSaveProgress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setProgressError('Please sign in to save reading progress.');
      return;
    }
    const parsedPage = currentPageInput.trim() ? parseInt(currentPageInput, 10) : 0;
    const parsedTotal = totalPagesInput.trim() ? parseInt(totalPagesInput, 10) : null;
    if (Number.isNaN(parsedPage) || parsedPage < 0) {
      setProgressError('Current page must be 0 or greater.');
      return;
    }
    if (parsedTotal !== null && (Number.isNaN(parsedTotal) || parsedTotal <= 0)) {
      setProgressError('Total pages must be a positive number.');
      return;
    }

    setProgressError(null);
    setProgressSaving(true);
    try {
      await shelfService.updateReadingProgress(user.id, book.id, {
        progressPages: parsedPage,
        totalPages: parsedTotal,
        status: status || 'currently_reading',
      });
      await refreshShelves();
      setProgressSaved(true);
      setTimeout(() => setProgressSaved(false), 2000);
    } catch (err: any) {
      setProgressError(err?.message || 'Failed to update reading progress.');
    } finally {
      setProgressSaving(false);
    }
  };

  const handleStartSession = async () => {
    if (!user) {
      setSessionError('Please sign in to record reading sessions.');
      return;
    }
    setSessionError(null);
    setSessionBusy(true);
    try {
      const startPage = currentPageInput.trim() ? parseInt(currentPageInput, 10) : null;
      const created = await readingService.startSession(user.id, book.id, book.title, startPage);
      setActiveSession(created);
      setSessionEndPage(startPage !== null ? String(startPage) : '');
    } catch (err: any) {
      setSessionError(err?.message || 'Could not start reading session.');
    } finally {
      setSessionBusy(false);
    }
  };

  const handlePauseSession = async () => {
    if (!user || !activeSession) return;
    setSessionError(null);
    setSessionBusy(true);
    try {
      const updated = await readingService.pauseSession(user.id, activeSession.id);
      setActiveSession(updated);
    } catch (err: any) {
      setSessionError(err?.message || 'Could not pause reading session.');
    } finally {
      setSessionBusy(false);
    }
  };

  const handleResumeSession = async () => {
    if (!user || !activeSession) return;
    setSessionError(null);
    setSessionBusy(true);
    try {
      const updated = await readingService.resumeSession(user.id, activeSession.id);
      setActiveSession(updated);
    } catch (err: any) {
      setSessionError(err?.message || 'Could not resume reading session.');
    } finally {
      setSessionBusy(false);
    }
  };

  const handleFinishSession = async () => {
    if (!user || !activeSession) return;
    setSessionError(null);
    setSessionBusy(true);
    try {
      const parsedEnd = sessionEndPage.trim() ? parseInt(sessionEndPage, 10) : null;
      const parsedTotal = totalPagesInput.trim() ? parseInt(totalPagesInput, 10) : null;
      await readingService.finishSession(user.id, activeSession.id, {
        pagesEnd: parsedEnd,
        sessionNote,
        totalPages: parsedTotal,
      });
      setActiveSession(null);
      setSessionNote('');
      if (parsedEnd !== null) setCurrentPageInput(String(parsedEnd));
      await refreshShelves();
    } catch (err: any) {
      setSessionError(err?.message || 'Could not finish reading session.');
    } finally {
      setSessionBusy(false);
    }
  };

  const handleDiscardSession = async () => {
    if (!user || !activeSession) return;
    setSessionError(null);
    setSessionBusy(true);
    try {
      await readingService.discardSession(user.id, activeSession.id);
      setActiveSession(null);
    } catch (err: any) {
      setSessionError(err?.message || 'Could not discard reading session.');
    } finally {
      setSessionBusy(false);
    }
  };

  const handleSaveAnnotation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAnnotationError('Please sign in to save bookmarks, highlights, or notes.');
      return;
    }

    const parsedPage = annotationPage.trim() ? parseInt(annotationPage, 10) : null;
    if (parsedPage !== null && (Number.isNaN(parsedPage) || parsedPage <= 0)) {
      setAnnotationError('Page number must be a positive whole number.');
      return;
    }

    setAnnotationError(null);
    setAnnotationSaving(true);
    try {
      const created = await readingService.createAnnotation(user.id, book.id, book.title, {
        annotationType,
        passage: passageText,
        note: annotationText,
        pageNumber: parsedPage,
        locationLabel: annotationLocation,
      });
      setBookAnnotations(prev => [created, ...prev]);
      setAnnotationSaved(true);
      setTimeout(() => setAnnotationSaved(false), 2500);
      setAnnotationText('');
      setPassageText('');
      setAnnotationPage('');
      setAnnotationLocation('');
    } catch (err: any) {
      setAnnotationError(err?.message || 'Could not save annotation.');
    } finally {
      setAnnotationSaving(false);
    }
  };

  const handleUpdateAnnotation = async (id: string) => {
    if (!user || !editNoteText.trim()) return;
    try {
      const updated = await readingService.updateAnnotation(user.id, id, {
        note: editNoteText.trim(),
      });
      setBookAnnotations(prev => prev.map(a => (a.id === id ? updated : a)));
      setEditingId(null);
    } catch (err: any) {
      setAnnotationError(err?.message || 'Could not update annotation.');
    }
  };

  const handleDeleteAnnotation = async (id: string) => {
    if (!user) return;
    try {
      await readingService.deleteAnnotation(user.id, id);
      setBookAnnotations(prev => prev.filter(a => a.id !== id));
    } catch (err: any) {
      setAnnotationError(err?.message || 'Could not delete annotation.');
    }
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/60 backdrop-blur-sm">
        <motion.div
          initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.94, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={prefersReducedMotion ? undefined : { opacity: 0, scale: 0.94, y: 20 }}
          transition={{ duration: 0.25, ease: 'easeOut' }}
          className="relative w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-[#FCF8F2] border-3 border-[#443223] rounded-lg shadow-[8px_8px_0px_#443223] p-6 md:p-8 text-[#443223]"
        >
          {/* Close button */}
          <button
            onClick={onClose}
            aria-label="Close Book Dossier"
            className="absolute top-5 right-5 p-2 rounded bg-[#FFF9F3] border-2 border-[#443223] text-[#443223] hover:bg-[#DBC4A5] shadow-[2px_2px_0px_#443223] transition-all cursor-pointer z-10"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {/* Book Cover & Shelf Status */}
            <div className="flex flex-col items-center">
              <div className="w-48 mb-4">
                <BookCoverImage book={book} className="w-48" />
              </div>

              {/* Shelf Selector Buttons */}
              <div className="w-full flex flex-col gap-1.5 mt-2">
                <p className="text-[11px] font-mono text-center uppercase tracking-wider text-[#72583E] font-medium">
                  Shelve in Library
                </p>
                {(['want_to_read', 'currently_reading', 'paused', 'read', 'abandoned'] as ShelfStatus[]).map(
                  s => {
                    const isSelected = status === s;
                    return (
                      <button
                        key={s}
                        disabled={isUpdatingShelf}
                        onClick={() => handleShelfChange(s)}
                        className={`py-1.5 px-3 rounded text-xs font-sans font-semibold transition-all border-2 cursor-pointer capitalize disabled:opacity-60 ${
                          isSelected
                            ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[2px_2px_0px_#443223]'
                            : 'bg-[#FFF9F3] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]'
                        }`}
                      >
                        {isSelected && '✓ '}
                        {s.replace(/_/g, ' ')}
                      </button>
                    );
                  }
                )}

                {/* Remove from shelf button */}
                {currentShelf && (
                  <button
                    type="button"
                    disabled={isUpdatingShelf}
                    onClick={handleRemoveShelf}
                    className="mt-1 py-1 px-2 rounded text-[11px] font-mono text-[#784743] hover:text-[#50201d] hover:bg-[#784743]/10 border border-[#784743]/30 transition-all cursor-pointer text-center disabled:opacity-60"
                  >
                    ✕ Remove from shelf
                  </button>
                )}

                {shelfError && (
                  <div className="mt-1.5 p-2 rounded bg-[#784743]/15 border border-[#784743]/40 text-[11px] font-sans text-[#50201d] text-center space-y-1">
                    <p>{shelfError}</p>
                    {!user && (
                      <NavLink
                        to="/login"
                        onClick={onClose}
                        className="inline-block font-semibold underline text-[#755151]"
                      >
                        Sign in →
                      </NavLink>
                    )}
                  </div>
                )}

                {/* Direct Action: Leave This Book for Someone */}
                <NavLink
                  to={`/margins?section=leave-book&bookId=${book.id}`}
                  onClick={onClose}
                  className="mt-2 py-2 px-3 rounded text-xs font-sans font-semibold text-center bg-[#755151] text-[#FFF9F3] border-2 border-[#443223] shadow-[2px_2px_0px_#443223] flex items-center justify-center gap-1.5 text-decoration-none hover:bg-[#855d5d]"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>Leave for Someone</span>
                </NavLink>
              </div>
            </div>

            {/* Book Details */}
            <div className="md:col-span-2 flex flex-col">
              <div className="flex flex-wrap gap-2 mb-3">
                {book.genres.map(g => (
                  <span
                    key={g}
                    className="text-xs px-2.5 py-0.5 rounded bg-[#DBC4A5]/50 border border-[#72583E] text-[#443223] font-sans font-medium"
                  >
                    {g}
                  </span>
                ))}
              </div>

              <h2 className="type-page-title text-[#443223]">
                {book.title}
              </h2>

              {/* Author link */}
              <div className="mt-1 mb-4 flex items-center gap-2">
                <span className="font-sans text-sm text-[#72583E]">
                  by
                </span>
                <NavLink
                  to={`/authors/${encodeURIComponent(book.author)}`}
                  onClick={onClose}
                  className="font-editorial text-xl text-[#755151] underline decoration-[#755151] hover:text-[#443223] transition-colors"
                >
                  {book.author}
                </NavLink>
              </div>

              {/* Bibliographic Details Bar */}
              <div className="flex flex-wrap items-center gap-3 py-3 border-y-2 border-dashed border-[#A08670] mb-5 text-xs font-mono">
                <div className="flex items-center gap-1.5 font-bold text-[#755151]">
                  <Star className="w-4 h-4 fill-current text-[#755151]" />
                  <span>{book.rating_avg.toFixed(1)} / 5.0</span>
                  <span className="text-[#A08670]">({book.rating_count} reviews)</span>
                </div>
                <span>•</span>
                <div className="flex items-center gap-1.5 text-[#72583E]">
                  <Calendar className="w-4 h-4" />
                  <span>{book.publication_year}</span>
                </div>
                {book.pages > 0 && (
                  <>
                    <span>•</span>
                    <div className="flex items-center gap-1.5 text-[#72583E]">
                      <Layers className="w-4 h-4" />
                      <span>{book.pages} pages</span>
                    </div>
                  </>
                )}
                {book.isbn && (
                  <>
                    <span>•</span>
                    <span className="text-[#A08670]">ISBN {book.isbn}</span>
                  </>
                )}
                {book.publisher && (
                  <>
                    <span>•</span>
                    <span className="text-[#72583E] italic">{book.publisher}</span>
                  </>
                )}
              </div>

              {/* Description */}
              <div className="space-y-4 mb-6">
                <div>
                  <h4 className="text-[11px] font-mono uppercase tracking-wider text-[#72583E] font-medium mb-1">
                    Synopsis
                  </h4>
                  <p className="font-sans text-sm text-[#443223] leading-relaxed">
                    {book.description}
                  </p>
                </div>

                {/* Pull Quote Note Card */}
                {book.quote && (
                  <div className="p-4 bg-[#FFF9F3] border-l-4 border-[#755151] border-2 border-[#443223] rounded shadow-[2px_2px_0px_#443223]">
                    <Quote className="w-4 h-4 text-[#755151] mb-1" />
                    <p className="font-editorial italic text-lg text-[#443223] leading-snug">
                      "{book.quote.text}"
                    </p>
                    {book.quote.speaker && (
                      <p className="font-handwritten text-base text-[#755151] mt-1 text-right">
                        — {book.quote.speaker}
                      </p>
                    )}
                  </div>
                )}

                {/* Reading Progress & Timed Reading Session */}
                <div className="p-4 bg-[#FFF9F3] border-2 border-[#443223] rounded shadow-[2px_2px_0px_#443223] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-[#A08670] pb-2">
                    <span className="font-sans text-xs font-semibold text-[#755151] flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5" /> Reading Progress &amp; Timed Sitting
                    </span>
                    {progressPct !== null && (
                      <span className="font-mono text-[11px] font-semibold text-[#443223]">
                        {progressPct}% complete
                      </span>
                    )}
                  </div>

                  {progressPct !== null && (
                    <div className="w-full h-2 bg-[#DBC4A5]/50 rounded-full overflow-hidden border border-[#443223]/30">
                      <div
                        className="h-full bg-[#755151]"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                  )}

                  {/* Page Progress Form */}
                  <form onSubmit={handleSaveProgress} className="grid grid-cols-2 sm:grid-cols-3 gap-2 items-end">
                    <div>
                      <label htmlFor="modal-current-page" className="block font-mono text-[10px] text-[#72583E] uppercase mb-1">
                        Current Page
                      </label>
                      <input
                        id="modal-current-page"
                        type="number"
                        min={0}
                        value={currentPageInput}
                        onChange={e => setCurrentPageInput(e.target.value)}
                        placeholder="0"
                        className="w-full px-2.5 py-1 text-xs font-mono bg-[#FCF8F2] border border-[#A08670] rounded text-[#443223]"
                      />
                    </div>
                    <div>
                      <label htmlFor="modal-total-pages" className="block font-mono text-[10px] text-[#72583E] uppercase mb-1">
                        Total Pages
                      </label>
                      <input
                        id="modal-total-pages"
                        type="number"
                        min={1}
                        value={totalPagesInput}
                        onChange={e => setTotalPagesInput(e.target.value)}
                        placeholder="Optional"
                        className="w-full px-2.5 py-1 text-xs font-mono bg-[#FCF8F2] border border-[#A08670] rounded text-[#443223]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={progressSaving}
                      className="col-span-2 sm:col-span-1 btn-secondary text-xs py-1.5 px-3 cursor-pointer disabled:opacity-50"
                    >
                      {progressSaved ? '✓ Saved' : 'Save Position'}
                    </button>
                  </form>
                  {progressError && <p className="text-[11px] text-[#784743]">{progressError}</p>}

                  {/* Session Controls */}
                  <div className="pt-2 border-t border-dashed border-[#A08670]/70 space-y-2">
                    {!activeSession ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-sans text-xs text-[#72583E]">
                          Begin a timed sitting from your last recorded page.
                        </span>
                        <button
                          type="button"
                          disabled={sessionBusy}
                          onClick={handleStartSession}
                          className="btn-primary text-xs py-1.5 px-3 cursor-pointer disabled:opacity-50"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>Start Session</span>
                        </button>
                      </div>
                    ) : !isSessionForThisBook ? (
                      <p className="font-sans text-xs text-[#72583E]">
                        You have an open reading session for{' '}
                        <strong className="text-[#443223]">{activeSession.book_title || 'another volume'}</strong>.
                        Finish or discard it in My Corner before starting a new one.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-xs uppercase text-[#755151] font-semibold">
                            {activeSession.status === 'active' ? '● Session Active' : '❚❚ Session Paused'}
                          </span>
                          <span className="font-mono text-base font-bold text-[#443223]">
                            {formatSeconds(liveSeconds)}
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="number"
                            min={activeSession.pages_start ?? 0}
                            value={sessionEndPage}
                            onChange={e => setSessionEndPage(e.target.value)}
                            placeholder="Ending page (optional)"
                            className="px-2.5 py-1 text-xs font-mono bg-[#FCF8F2] border border-[#A08670] rounded text-[#443223]"
                          />
                          <input
                            type="text"
                            value={sessionNote}
                            onChange={e => setSessionNote(e.target.value)}
                            placeholder="Session note (optional)"
                            className="px-2.5 py-1 text-xs font-sans bg-[#FCF8F2] border border-[#A08670] rounded text-[#443223]"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2 justify-end">
                          {activeSession.status === 'active' ? (
                            <button
                              type="button"
                              disabled={sessionBusy}
                              onClick={handlePauseSession}
                              className="btn-secondary text-xs py-1 px-3 cursor-pointer"
                            >
                              <Pause className="w-3.5 h-3.5" />
                              <span>Pause</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={sessionBusy}
                              onClick={handleResumeSession}
                              className="btn-secondary text-xs py-1 px-3 cursor-pointer"
                            >
                              <Play className="w-3.5 h-3.5" />
                              <span>Resume</span>
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={sessionBusy}
                            onClick={handleFinishSession}
                            className="btn-primary text-xs py-1 px-3 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Finish</span>
                          </button>
                          <button
                            type="button"
                            disabled={sessionBusy}
                            onClick={handleDiscardSession}
                            aria-label="Discard session"
                            className="p-1 rounded border border-[#784743]/40 text-[#784743] hover:bg-[#784743]/10 cursor-pointer"
                          >
                            <XCircle className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    )}
                    {sessionError && <p className="text-[11px] text-[#784743]">{sessionError}</p>}
                  </div>
                </div>

                {/* Bookmarks, Highlights & Private Marginalia */}
                <div className="p-4 bg-[#FAF4EB] border-2 border-[#443223] rounded shadow-[2px_2px_0px_#443223] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-sans text-xs font-semibold text-[#755151] flex items-center gap-1.5">
                      <PenTool className="w-3.5 h-3.5" /> Bookmarks, Highlights &amp; Private Notes
                    </span>
                    <div className="flex gap-1">
                      {([
                        { id: 'note', label: 'Note', icon: PenTool },
                        { id: 'highlight', label: 'Highlight', icon: Highlighter },
                        { id: 'bookmark', label: 'Bookmark', icon: Bookmark },
                      ] as const).map(tab => {
                        const Icon = tab.icon;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setAnnotationType(tab.id)}
                            className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer flex items-center gap-1 ${
                              annotationType === tab.id
                                ? 'bg-[#755151] text-[#FFF9F3] border-[#443223]'
                                : 'bg-[#FFF9F3] text-[#443223] border-[#A08670]'
                            }`}
                          >
                            <Icon className="w-3 h-3" />
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <form onSubmit={handleSaveAnnotation} className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        min={1}
                        value={annotationPage}
                        onChange={e => setAnnotationPage(e.target.value)}
                        placeholder="Page # (optional)"
                        className="px-2.5 py-1 text-xs font-mono bg-[#FFF9F3] border border-[#A08670] rounded text-[#443223]"
                      />
                      <input
                        type="text"
                        value={annotationLocation}
                        onChange={e => setAnnotationLocation(e.target.value)}
                        placeholder="Chapter / location (optional)"
                        className="px-2.5 py-1 text-xs font-sans bg-[#FFF9F3] border border-[#A08670] rounded text-[#443223]"
                      />
                    </div>

                    {annotationType === 'highlight' && (
                      <textarea
                        value={passageText}
                        onChange={e => setPassageText(e.target.value)}
                        placeholder="Transcribe the highlighted passage..."
                        className="w-full p-2 text-xs font-editorial italic border border-[#A08670] rounded bg-[#FFF9F3] text-[#443223] min-h-[48px]"
                      />
                    )}

                    <textarea
                      value={annotationText}
                      onChange={e => setAnnotationText(e.target.value)}
                      placeholder={
                        annotationType === 'bookmark'
                          ? 'Optional bookmark reminder...'
                          : 'Write your private note or reflection...'
                      }
                      className="w-full p-2.5 text-sm font-sans border border-[#A08670] rounded bg-[#FFF9F3] text-[#443223] focus:outline-none focus:border-[#755151] min-h-[56px]"
                    />

                    {annotationError && (
                      <p className="text-[11px] text-[#784743]">{annotationError}</p>
                    )}

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={
                          annotationSaving ||
                          (annotationType !== 'bookmark' && !annotationText.trim() && !passageText.trim())
                        }
                        className="btn-secondary text-xs py-1 px-3 disabled:opacity-50 cursor-pointer"
                      >
                        {annotationSaved ? (
                          <>
                            <Check className="w-3 h-3 text-green-700" />
                            <span>Saved!</span>
                          </>
                        ) : (
                          <span>
                            Save {annotationType === 'bookmark' ? 'Bookmark' : annotationType === 'highlight' ? 'Highlight' : 'Private Note'}
                          </span>
                        )}
                      </button>
                    </div>
                  </form>

                  {bookAnnotations.length > 0 && (
                    <div className="pt-2 border-t border-dashed border-[#A08670] space-y-2">
                      <span className="font-mono text-[10px] uppercase tracking-wider text-[#72583E] block">
                        Saved on this Volume ({bookAnnotations.length})
                      </span>
                      {bookAnnotations.map(ann => (
                        <div key={ann.id} className="p-2.5 rounded bg-[#FFF9F3] border border-[#A08670] space-y-1">
                          <div className="flex items-center justify-between text-[10px] font-mono text-[#72583E]">
                            <span className="uppercase text-[#755151] font-semibold">
                              {ann.annotation_type || 'note'}
                              {ann.page_number ? ` · p. ${ann.page_number}` : ''}
                              {ann.location_label ? ` · ${ann.location_label}` : ''}
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                aria-label="Edit annotation"
                                onClick={() => {
                                  setEditingId(ann.id);
                                  setEditNoteText(ann.note);
                                }}
                                className="text-[#443223] hover:text-[#755151] cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                aria-label="Delete annotation"
                                onClick={() => handleDeleteAnnotation(ann.id)}
                                className="text-[#784743] hover:text-red-800 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </div>
                          {ann.passage && (
                            <p className="font-editorial italic text-sm text-[#443223] border-l-2 border-[#755151] pl-2">
                              “{ann.passage}”
                            </p>
                          )}
                          {editingId === ann.id ? (
                            <div className="flex gap-1.5 pt-1">
                              <input
                                type="text"
                                value={editNoteText}
                                onChange={e => setEditNoteText(e.target.value)}
                                className="flex-1 px-2 py-1 text-xs border border-[#A08670] rounded bg-[#FCF8F2]"
                              />
                              <button
                                type="button"
                                onClick={() => handleUpdateAnnotation(ann.id)}
                                className="btn-primary text-[10px] py-1 px-2 cursor-pointer"
                              >
                                Save
                              </button>
                            </div>
                          ) : (
                            ann.note && <p className="font-sans text-xs text-[#443223]">{ann.note}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Borrower Reviews & Marginalia */}
                <div className="pt-4 border-t-2 border-dashed border-[#A08670]">
                  <div className="flex items-center justify-between mb-3">
                    <h4 className="text-[11px] font-mono uppercase tracking-wider text-[#72583E] font-medium">
                      Borrower Reviews
                    </h4>
                    <NavLink
                      to={`/reviews?bookId=${book.id}`}
                      onClick={onClose}
                      className="font-sans text-xs text-[#755151] font-semibold hover:underline"
                    >
                      Browse All Reviews →
                    </NavLink>
                  </div>

                  <div className="space-y-3">
                    {/* Review Slip 1 */}
                    <div className="p-3 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[2px_2px_0px_#443223]">
                      <div className="flex items-center justify-between border-b border-dashed border-[#A08670] pb-2 mb-2">
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded border border-[#1A1614] bg-[#FFF9F3] overflow-hidden flex items-center justify-center">
                            <PixelAvatar
                              config={{
                                skinTone: '#FFF0E5',
                                hairStyle: 'classic_bob',
                                hairColor: '#443223',
                                accessories: ['round_spectacles'],
                              }}
                              size="xs"
                              viewMode="bust"
                            />
                          </div>
                          <div>
                            <span className="font-sans text-xs font-semibold text-[#443223] block leading-tight">
                              Eleanor Vance
                            </span>
                            <span className="font-mono text-[9px] text-[#755151]">@eleanor_v · Welton Fellow</span>
                          </div>
                        </div>

                        <div className="flex text-amber-700 text-xs">
                          ★★★★★
                        </div>
                      </div>
                      <p className="font-sans text-xs text-[#443223] italic leading-relaxed">
                        "Unputdownable prose that echoes through the corridors. An essential piece of literature for anyone living between lines."
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
