import React, { useState, useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { localService } from '../lib/supabase';
import { SEED_BOOKS } from '../data/seedBooks';
import { BookCard } from '../components/books/BookCard';
import { BookDetailModal } from '../components/books/BookDetailModal';
import { Book, ReadingSession, ShelfStatus, UserAnnotation } from '../types/book';
import { PixelAvatar } from '../components/avatar/PixelAvatar';
import { readingService, computeReadingStatistics } from '../services/readingService';
import { fetchUserMarginaliaStreak } from '../services/marginaliaService';
import { ReadingDashboard } from '../components/reading/ReadingDashboard';
import {
  Bookmark,
  BookOpen,
  Clock,
  PauseCircle,
  CheckCircle2,
  Archive,
  Grid3X3,
  PenTool,
  Trash2,
  Award,
  BarChart2,
  Flame,
} from 'lucide-react';

const SHELF_STATUS_TABS: { id: ShelfStatus; label: string; icon: any }[] = [
  { id: 'currently_reading', label: 'Currently Reading', icon: Clock },
  { id: 'paused', label: 'Paused', icon: PauseCircle },
  { id: 'want_to_read', label: 'Want to Read', icon: Bookmark },
  { id: 'read', label: 'Read & Completed', icon: CheckCircle2 },
  { id: 'abandoned', label: 'Set Aside', icon: Archive },
];

export const ShelvesPage: React.FC = () => {
  const { user, profile, shelves, shelvesLoading, shelvesError, refreshShelves } = useAuth();
  const [books, setBooks] = useState<Book[]>(SEED_BOOKS);
  const [booksLoading, setBooksLoading] = useState<boolean>(true);
  const [activeMainTab, setActiveMainTab] = useState<'shelves' | 'companion' | 'annotations' | 'milestones'>('shelves');
  const [activeShelfStatus, setActiveShelfStatus] = useState<ShelfStatus>('currently_reading');
  const [selectedBook, setSelectedBook] = useState<Book | null>(null);
  const [annotations, setAnnotations] = useState<UserAnnotation[]>([]);
  const [activeSession, setActiveSession] = useState<ReadingSession | null>(null);
  const [sessionHistory, setSessionHistory] = useState<ReadingSession[]>([]);
  const [readingLoading, setReadingLoading] = useState<boolean>(false);
  const [marginaliaStreak, setMarginaliaStreak] = useState<number>(0);
  const [marginaliaStreakLoading, setMarginaliaStreakLoading] = useState<boolean>(false);
  const [marginaliaStreakError, setMarginaliaStreakError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    localService
      .getBooks()
      .then(data => {
        if (isMounted && data && data.length > 0) {
          setBooks(data);
        }
      })
      .finally(() => {
        if (isMounted) setBooksLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  const loadReadingCompanion = async () => {
    if (!user?.id) return;
    setReadingLoading(true);
    try {
      const [active, history, notes] = await Promise.all([
        readingService.getActiveSession(user.id).catch(() => null),
        readingService.getSessionHistory(user.id, 50).catch(() => []),
        readingService.getAnnotations(user.id).catch(() => []),
      ]);
      setActiveSession(active);
      setSessionHistory(history);
      setAnnotations(notes);
    } finally {
      setReadingLoading(false);
    }
  };

  useEffect(() => {
    loadReadingCompanion();
  }, [user?.id]);

  useEffect(() => {
    let active = true;
    if (!user?.id) {
      setMarginaliaStreak(0);
      setMarginaliaStreakError(null);
      setMarginaliaStreakLoading(false);
      return () => {
        active = false;
      };
    }

    setMarginaliaStreakLoading(true);
    setMarginaliaStreakError(null);
    void fetchUserMarginaliaStreak(user.id).then(res => {
      if (!active) return;
      setMarginaliaStreakLoading(false);
      if (res.error) {
        setMarginaliaStreak(0);
        setMarginaliaStreakError(res.error);
      } else {
        setMarginaliaStreak(res.data);
      }
    });

    return () => {
      active = false;
    };
  }, [user?.id]);

  const handleDeleteAnnotation = async (id: string) => {
    if (!user?.id) return;
    try {
      await readingService.deleteAnnotation(user.id, id);
      setAnnotations(prev => prev.filter(a => a.id !== id));
    } catch {
      // ignore error
    }
  };

  const stats = computeReadingStatistics(sessionHistory, shelves);
  const completedBooksCount = stats.completedBooksCount;
  const loggedReadingHours =
    stats.totalReadingSeconds > 0
      ? (stats.totalReadingSeconds / 3600).toFixed(1)
      : '0';

  // Real Crossword streak (Section 14)
  const crosswordStreak = parseInt(localStorage.getItem('dpc_crossword_streak') || '0', 10);

  // Filter books in active shelf
  const shelfItems = shelves.filter(s => s.status === activeShelfStatus);
  const booksInActiveShelf = shelfItems
    .map(item => books.find(b => b.id === item.book_id))
    .filter((b): b is Book => Boolean(b));

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 text-[#443223]">
      {/* 1. Header Stamp: Personal Literary Record */}
      <div className="catalog-card p-6 sm:p-8 bg-[#FCF8F2] border-3 border-[#443223] shadow-[6px_6px_0px_#443223]">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          {/* Member Card & Avatar */}
          <div className="lg:col-span-6 flex items-center gap-4">
            <div className="w-16 h-20 rounded border-2 border-[#443223] bg-[#1A1614] flex flex-col items-center justify-center p-1 shadow-[2px_2px_0px_#443223] flex-shrink-0 relative">
              <PixelAvatar
                config={profile?.avatar_config}
                size="sm"
                viewMode="full"
              />
              <span className="w-2.5 h-2.5 rounded-full bg-green-500 border border-[#1A1614] absolute -bottom-1 -right-1" />
            </div>

            <div>
              <div className="inline-flex items-center gap-1.5 starburst-badge text-[9px] py-0.5 px-2 mb-1 bg-[#755151]">
                <Award className="w-3 h-3 text-[#FFF9F3]" />
                <span>OFFICIAL ARCHIVES PASSPORT</span>
              </div>
              <h1 className="type-page-title text-[#443223]">
                {profile?.display_name || user?.displayName || user?.username || 'Member'}’s Reading Hub
              </h1>
              <p className="font-mono text-xs text-[#72583E] mt-0.5">
                Card No: DPC-{user?.id?.slice(0, 6).toUpperCase() || '1889-X'} · Welton Academy Borrower
              </p>
            </div>
          </div>

          {/* Real Metrics Ticker Bar */}
          <div className="lg:col-span-6 grid grid-cols-3 gap-3 text-center">
            {/* Reading Hours */}
            <div className="p-3 bg-[#FFF9F3] border-2 border-[#443223] rounded shadow-[2px_2px_0px_#443223]">
              <Clock className="w-4 h-4 text-[#755151] mx-auto mb-1" />
              <span className="font-editorial text-2xl block text-[#443223]">
                {loggedReadingHours} hrs
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-[#72583E] block">
                Reading Time
              </span>
            </div>

            {/* Crossword Streak */}
            <div className="p-3 bg-[#FFF9F3] border-2 border-[#443223] rounded shadow-[2px_2px_0px_#443223]">
              <Grid3X3 className="w-4 h-4 text-pink-700 mx-auto mb-1" />
              <span className="font-editorial text-2xl block text-[#443223]">
                {crosswordStreak} Days
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-[#72583E] block">
                Crossword Streak
              </span>
            </div>

            {/* Reading Streak */}
            <div className="p-3 bg-[#FFF9F3] border-2 border-[#443223] rounded shadow-[2px_2px_0px_#443223]">
              <Flame className="w-4 h-4 text-amber-600 mx-auto mb-1" />
              <span className="font-editorial text-2xl block text-[#443223]">
                {stats.currentStreakDays} {stats.currentStreakDays === 1 ? 'Day' : 'Days'}
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-[#72583E] block">
                Reading Streak
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Main Navigation Tabs: Shelves vs Private Annotations vs Milestones */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b-2 border-[#443223] pb-4">
        <div className="flex items-center gap-2 overflow-x-auto">
          <button
            onClick={() => setActiveMainTab('shelves')}
            className={`px-4 py-2 rounded text-xs font-sans font-semibold transition-all border-2 cursor-pointer flex items-center gap-2 ${
              activeMainTab === 'shelves'
                ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[3px_3px_0px_#443223]'
                : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]'
            }`}
          >
            <Bookmark className="w-3.5 h-3.5" />
            <span>Shelved Volumes</span>
            <span className="text-[11px] font-mono opacity-80">({shelves.length})</span>
          </button>

          <button
            onClick={() => setActiveMainTab('companion')}
            className={`px-4 py-2 rounded text-xs font-sans font-semibold transition-all border-2 cursor-pointer flex items-center gap-2 ${
              activeMainTab === 'companion'
                ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[3px_3px_0px_#443223]'
                : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]'
            }`}
          >
            <BarChart2 className="w-3.5 h-3.5" />
            <span>Reading Companion</span>
          </button>

          <button
            onClick={() => setActiveMainTab('annotations')}
            className={`px-4 py-2 rounded text-xs font-sans font-semibold transition-all border-2 cursor-pointer flex items-center gap-2 ${
              activeMainTab === 'annotations'
                ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[3px_3px_0px_#443223]'
                : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            <span>Private Annotations</span>
            <span className="text-[11px] font-mono opacity-80">({annotations.length})</span>
          </button>

          <button
            onClick={() => setActiveMainTab('milestones')}
            className={`px-4 py-2 rounded text-xs font-sans font-semibold transition-all border-2 cursor-pointer flex items-center gap-2 ${
              activeMainTab === 'milestones'
                ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[3px_3px_0px_#443223]'
                : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]'
            }`}
          >
            <Award className="w-3.5 h-3.5" />
            <span>Reading Milestones</span>
          </button>
        </div>

        <NavLink to="/library" className="btn-primary text-xs py-2 px-3.5 inline-flex items-center gap-1.5">
          <BookOpen className="w-3.5 h-3.5" />
          <span>Add Volumes to Shelf</span>
        </NavLink>
      </div>

      {/* 3. SHELVES VIEW */}
      {activeMainTab === 'shelves' && (
        <div className="space-y-6">
          {/* Sub-tabs for Shelf Status */}
          <div className="flex flex-wrap gap-2 border-b-2 border-dashed border-[#A08670] pb-4">
            {SHELF_STATUS_TABS.map(tab => {
              const Icon = tab.icon;
              const count = shelves.filter(s => s.status === tab.id).length;
              const isActive = activeShelfStatus === tab.id;

              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveShelfStatus(tab.id)}
                  className={`flex items-center gap-2 px-3.5 py-1.5 rounded text-xs font-sans font-semibold transition-all border-2 cursor-pointer ${
                    isActive
                      ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[2px_2px_0px_#443223]'
                      : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]'
                  }`}
                >
                  <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-[#FFF9F3]' : 'text-[#755151]'}`} />
                  <span>{tab.label}</span>
                  <span className={`text-[10px] font-mono px-1.5 rounded-full ${
                    isActive ? 'bg-white/20 text-white' : 'bg-[#DBC4A5] text-[#443223]'
                  }`}>
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Error or Loading Banner */}
          {shelvesError && (
            <div className="p-4 rounded bg-[#784743]/15 border-2 border-[#784743] text-xs font-sans text-[#50201d] flex items-center justify-between gap-4">
              <span>{shelvesError}</span>
              <button
                type="button"
                onClick={() => refreshShelves()}
                className="px-3 py-1 rounded bg-[#755151] text-[#FFF9F3] font-semibold cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {/* Grid of Shelved Books */}
          {shelvesLoading || booksLoading ? (
            <div className="catalog-card p-12 text-center bg-[#FCF8F2] border-2 border-dashed border-[#A08670]">
              <p className="font-mono text-xs uppercase tracking-wider text-[#72583E]">
                Consulting your library shelves...
              </p>
            </div>
          ) : booksInActiveShelf.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
              {booksInActiveShelf.map(book => (
                <BookCard key={book.id} book={book} onSelect={setSelectedBook} />
              ))}
            </div>
          ) : (
            <div className="catalog-card p-12 text-center bg-[#FCF8F2] border-2 border-dashed border-[#A08670]">
              <Bookmark className="w-12 h-12 text-[#A08670] mx-auto mb-3" />
              <h3 className="font-editorial text-2xl text-[#443223]">Nothing stacked here yet</h3>
              <p className="font-sans text-sm text-[#72583E] mt-1 max-w-sm mx-auto">
                Another shelf waiting for the ever-growing pile of things we swear we’ll read.
              </p>
              <NavLink to="/library" className="btn-secondary text-xs mt-4 inline-flex">
                Browse the Grand Library
              </NavLink>
            </div>
          )}
        </div>
      )}

      {/* 3B. READING COMPANION & STATS VIEW */}
      {activeMainTab === 'companion' && (
        <ReadingDashboard
          stats={stats}
          activeSession={activeSession}
          recentSessions={sessionHistory}
          loading={readingLoading}
          onPauseSession={async id => {
            if (!user?.id) return;
            const updated = await readingService.pauseSession(user.id, id);
            setActiveSession(updated);
          }}
          onResumeSession={async id => {
            if (!user?.id) return;
            const updated = await readingService.resumeSession(user.id, id);
            setActiveSession(updated);
          }}
          onFinishSession={async (id, opts) => {
            if (!user?.id) return;
            await readingService.finishSession(user.id, id, opts);
            await Promise.all([loadReadingCompanion(), refreshShelves()]);
          }}
          onDiscardSession={async id => {
            if (!user?.id) return;
            await readingService.discardSession(user.id, id);
            setActiveSession(null);
          }}
        />
      )}

      {/* 4. PRIVATE ANNOTATIONS VIEW (Section 10 & 13) */}
      {activeMainTab === 'annotations' && (
        <div className="space-y-6">
          <div className="pb-3 border-b border-dashed border-[#A08670]">
            <h3 className="type-section-title text-[#443223]">
              Private Reading Notes &amp; Marginalia
            </h3>
            <p className="font-sans text-sm text-[#72583E] mt-0.5">
              These thoughts belong only to your eyes. Kept strictly distinct from public reviews and community walls.
            </p>
          </div>

          {annotations.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {annotations.map(ann => (
                <div
                  key={ann.id}
                  className="p-5 bg-[#FCF8F2] border-2 border-[#443223] shadow-[3px_3px_0px_#443223] rounded flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between border-b border-dashed border-[#A08670] pb-2 mb-3">
                      <span className="font-sans text-xs font-semibold text-[#755151] flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5" />
                        {ann.book_title}
                      </span>
                      <span className="text-[11px] font-mono text-[#A08670]">
                        {ann.created_at}
                      </span>
                    </div>

                    <p className="font-handwritten text-2xl text-[#3D2B1F] leading-snug mb-3">
                      "{ann.note}"
                    </p>
                  </div>

                  <div className="flex justify-end pt-2 border-t border-dashed border-[#A08670]">
                    <button
                      onClick={() => handleDeleteAnnotation(ann.id)}
                      className="text-xs font-sans font-medium text-red-700 hover:text-red-900 flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove Note</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="catalog-card p-10 text-center bg-[#FCF8F2] border-2 border-dashed border-[#A08670]">
              <PenTool className="w-10 h-10 text-[#A08670] mx-auto mb-2" />
              <h4 className="font-editorial text-2xl text-[#443223]">
                No private annotations recorded yet
              </h4>
              <p className="font-sans text-sm text-[#72583E] mt-1 max-w-sm mx-auto">
                Open any book dossier from the Library and inscribe private notes in the marginalia box.
              </p>
            </div>
          )}
        </div>
      )}

      {/* 5. READING MILESTONES VIEW */}
      {activeMainTab === 'milestones' && (
        <div className="space-y-6">
          <div className="pb-3 border-b border-dashed border-[#A08670]">
            <h3 className="type-section-title text-[#443223]">
              Archival Reading Passports &amp; Milestones
            </h3>
            <p className="font-sans text-sm text-[#72583E] mt-0.5">
              Authentic accomplishments earned through literary devotion.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
            <div className="p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223]">
              <div className="w-10 h-10 rounded bg-[#755151]/20 border border-[#755151] flex items-center justify-center mb-3 text-[#755151]">
                <BookOpen className="w-5 h-5" />
              </div>
              <h4 className="font-editorial text-xl text-[#443223]">
                Welton Scholar
              </h4>
              <p className="font-sans text-sm text-[#72583E] mt-1">
                Completed {completedBooksCount} volumes from the club repository.
              </p>
            </div>

            <div className="p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223]">
              <div className="w-10 h-10 rounded bg-[#72583E]/20 border border-[#72583E] flex items-center justify-center mb-3 text-[#72583E]">
                <Clock className="w-5 h-5" />
              </div>
              <h4 className="font-editorial text-xl text-[#443223]">
                Nocturnal Reader
              </h4>
              <p className="font-sans text-sm text-[#72583E] mt-1">
                {loggedReadingHours} confirmed hours spent between the lines.
              </p>
            </div>

            <div className="p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223]">
              <div className="w-10 h-10 rounded bg-pink-700/20 border border-pink-700 flex items-center justify-center mb-3 text-pink-700">
                <Grid3X3 className="w-5 h-5" />
              </div>
              <h4 className="font-editorial text-xl text-[#443223]">
                Sunday Lexicographer
              </h4>
              <p className="font-sans text-sm text-[#72583E] mt-1">
                {crosswordStreak} consecutive literary crosswords solved.
              </p>
            </div>

            <div className="p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded shadow-[3px_3px_0px_#443223]">
              <div className="w-10 h-10 rounded bg-amber-700/15 border border-amber-700 flex items-center justify-center mb-3 text-amber-700">
                <Flame className="w-5 h-5" />
              </div>
              <h4 className="font-editorial text-xl text-[#443223]">
                Marginalia Correspondent
              </h4>
              <p className="font-sans text-sm text-[#72583E] mt-1">
                {marginaliaStreakLoading
                  ? 'Checking your Marginalia streak...'
                  : marginaliaStreakError
                    ? 'Unable to load Marginalia streak right now.'
                    : marginaliaStreak > 0
                      ? `${marginaliaStreak} consecutive ${marginaliaStreak === 1 ? 'day' : 'days'} inscribed in Dear Marginalia.`
                      : 'No Marginalia streak inscribed yet.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Book Modal */}
      {selectedBook && (
        <BookDetailModal
          book={selectedBook}
          isOpen={!!selectedBook}
          onClose={() => setSelectedBook(null)}
        />
      )}
    </div>
  );
};
