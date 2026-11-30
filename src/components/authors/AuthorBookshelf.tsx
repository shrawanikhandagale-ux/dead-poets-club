import React, { useState, useEffect } from 'react';
import { Book } from '../../types/book';
import { BookCoverImage } from '../books/BookCoverImage';
import { soundEngine } from '../../lib/audioEngine';
import { motion, AnimatePresence, useReducedMotion } from 'motion/react';
import { BookOpen, ChevronLeft, ChevronRight, Star } from 'lucide-react';

interface AuthorBookshelfProps {
  authorName: string;
  works: Book[];
  onSelectWork: (book: Book) => void;
}

const SPINE_COLORS = ['#4B3227', '#6E3E44', '#3A4435', '#543B27', '#233242', '#6E543B', '#592938', '#2E2118'];

export const AuthorBookshelf: React.FC<AuthorBookshelfProps> = ({
  authorName,
  works,
  onSelectWork,
}) => {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const prefersReducedMotion = useReducedMotion();

  useEffect(() => {
    setSelectedIndex(0);
  }, [authorName, works.length]);

  if (works.length === 0) {
    return (
      <section className="catalog-card p-8 bg-[#FCF8F2] border-2 border-dashed border-[#A08670] text-center space-y-2">
        <BookOpen className="w-8 h-8 text-[#A08670] mx-auto" />
        <h3 className="font-editorial text-2xl text-[#443223]">
          No Volumes Shelved Yet
        </h3>
        <p className="font-sans text-xs sm:text-sm text-[#72583E] max-w-md mx-auto">
          No works by {authorName} are currently catalogued in the Sanctuary stacks.
        </p>
      </section>
    );
  }

  const activeBook = works[selectedIndex] || works[0];

  const handleSelect = (idx: number) => {
    soundEngine.playPageTurn();
    setSelectedIndex(idx);
  };

  const handleKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      handleSelect((idx + 1) % works.length);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      handleSelect((idx - 1 + works.length) % works.length);
    }
  };

  return (
    <section
      aria-label={`Bookshelf of works by ${authorName}`}
      className="catalog-card p-6 sm:p-8 bg-[#FCF8F2] border-2 border-[#443223] shadow-[5px_5px_0px_#443223] space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dashed border-[#A08670] pb-3">
        <div>
          <span className="font-mono text-[10px] uppercase tracking-widest text-[#755151] font-semibold block">
            AUTHOR&apos;S SHELF · {works.length} {works.length === 1 ? 'VOLUME' : 'VOLUMES'}
          </span>
          <h2 className="type-section-title text-[#443223]">
            Works on the Shelf
          </h2>
        </div>

        {works.length > 1 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleSelect((selectedIndex - 1 + works.length) % works.length)}
              aria-label="Previous book spine"
              className="p-1.5 rounded bg-[#FFF9F3] border-2 border-[#443223] text-[#443223] hover:bg-[#DBC4A5] shadow-[1.5px_1.5px_0px_#443223] cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono text-xs text-[#72583E]">
              {selectedIndex + 1} / {works.length}
            </span>
            <button
              type="button"
              onClick={() => handleSelect((selectedIndex + 1) % works.length)}
              aria-label="Next book spine"
              className="p-1.5 rounded bg-[#FFF9F3] border-2 border-[#443223] text-[#443223] hover:bg-[#DBC4A5] shadow-[1.5px_1.5px_0px_#443223] cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-end">
        {/* Horizontal Book-Spine Shelf */}
        <div className="lg:col-span-6 flex flex-col items-center">
          <div
            className="w-full flex items-end justify-start sm:justify-center gap-2 px-3 pt-10 pb-0 overflow-x-auto select-none"
            role="listbox"
            aria-label="Select a book spine to inspect"
          >
            {works.map((book, idx) => {
              const isSelected = selectedIndex === idx;
              const spineColor = SPINE_COLORS[idx % SPINE_COLORS.length];
              const height = 200 + (idx % 4) * 16;

              return (
                <button
                  key={book.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handleSelect(idx)}
                  onKeyDown={e => handleKeyDown(e, idx)}
                  aria-label={`${book.title}${book.publication_year ? ` (${book.publication_year})` : ''}`}
                  className={`book-spine flex-shrink-0 w-11 sm:w-12 px-1.5 py-3 flex items-center justify-between text-[#FAF3E8] relative font-editorial transition-transform duration-200 cursor-pointer ${
                    isSelected
                      ? 'active scale-105 -translate-y-2 ring-2 ring-[#E4A853]'
                      : 'hover:-translate-y-1 opacity-90 hover:opacity-100'
                  }`}
                  style={{
                    height: `${height}px`,
                    backgroundColor: spineColor,
                  }}
                >
                  <span className="w-full h-1 bg-[#DFC9AA]/55 mb-2 block" />
                  <span className="text-[13px] font-normal tracking-wide line-clamp-1 truncate">
                    {book.title}
                  </span>
                  <span className="font-mono text-[9px] text-[#DFC9AA] truncate opacity-85">
                    {book.publication_year || '—'}
                  </span>
                  <span className="w-full h-1 bg-[#DFC9AA]/55 mt-2 block" />
                </button>
              );
            })}
          </div>
          <div className="wooden-shelf w-full h-7 rounded-b-md" />
        </div>

        {/* Prominent Selected Book Reveal */}
        <div className="lg:col-span-6">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeBook.id}
              initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
              className="p-5 sm:p-6 rounded bg-[#FFF9F3] border-2 border-[#443223] shadow-[4px_4px_0px_#443223]"
            >
              <div className="flex flex-col sm:flex-row gap-5 items-start">
                <div className="w-28 sm:w-32 flex-shrink-0 mx-auto sm:mx-0">
                  <BookCoverImage book={activeBook} className="w-full" priority={true} />
                </div>

                <div className="flex-1 min-w-0 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {activeBook.genres.slice(0, 3).map(g => (
                      <span
                        key={g}
                        className="font-mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded bg-[#DBC4A5]/50 border border-[#72583E] text-[#443223]"
                      >
                        {g}
                      </span>
                    ))}
                  </div>

                  <h3 className="font-editorial text-2xl sm:text-3xl text-[#443223] leading-tight">
                    {activeBook.title}
                  </h3>

                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[#72583E]">
                    {activeBook.publication_year > 0 && <span>{activeBook.publication_year}</span>}
                    {activeBook.publisher && <span>· {activeBook.publisher}</span>}
                    {activeBook.pages > 0 && <span>· {activeBook.pages} pages</span>}
                    {activeBook.rating_avg > 0 && (
                      <span className="inline-flex items-center gap-1 text-[#755151] font-semibold">
                        · <Star className="w-3 h-3 fill-current" /> {activeBook.rating_avg.toFixed(1)}
                      </span>
                    )}
                  </div>

                  <p className="font-sans text-xs sm:text-sm text-[#58432D] leading-relaxed line-clamp-4">
                    {activeBook.description ||
                      'Catalogued in the Dead Poets Club literary archive. Open the volume dossier to inspect edition details or add it to your shelves.'}
                  </p>

                  <div className="pt-2 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => onSelectWork(activeBook)}
                      className="btn-primary text-xs py-2 px-4 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Open Volume Dossier</span>
                    </button>
                  </div>
                </div>
              </div>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </section>
  );
};
