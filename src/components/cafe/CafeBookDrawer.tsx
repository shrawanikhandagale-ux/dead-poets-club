import React, { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { Book } from '../../types/book';
import { catalogueService } from '../../services/catalogueService';
import { useAuth } from '../../context/AuthContext';
import { BookCoverImage } from '../books/BookCoverImage';
import { BookOpen, Check, Sparkles, X } from 'lucide-react';

interface CafeBookDrawerProps {
  isOpen: boolean;
  currentBookId?: string;
  onGrabBook: (book: Book) => void;
  onClose: () => void;
}

export const CafeBookDrawer: React.FC<CafeBookDrawerProps> = ({
  isOpen,
  currentBookId,
  onGrabBook,
  onClose,
}) => {
  const { user, updateBookShelf } = useAuth();
  const [books, setBooks] = useState<Book[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let mounted = true;
    setLoading(true);
    setError(null);
    catalogueService
      .getBooks()
      .then(list => {
        if (mounted) setBooks(list.slice(0, 8));
      })
      .catch((err: any) => {
        if (mounted) setError(err?.message || 'Could not reach the café shelves.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const bookOfTheWeek = books[0] || null;
  const shelfBooks = books.slice(1);

  const handleGrab = async (book: Book) => {
    setSavingId(book.id);
    setStatusNote(null);
    try {
      if (user) {
        await updateBookShelf(book.id, 'currently_reading');
        setStatusNote(`Shelved "${book.title}" as Currently Reading.`);
      } else {
        setStatusNote(`Reading "${book.title}" here in the café (sign in to save to your shelves).`);
      }
      onGrabBook(book);
    } catch {
      onGrabBook(book);
      setStatusNote(`Reading "${book.title}" in the café.`);
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Café Bookshelf and Book of the Week"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
    >
      <div className="relative w-full max-w-2xl max-h-[85vh] overflow-y-auto bg-[#FCF8F2] border-3 border-[#443223] rounded-lg shadow-[8px_8px_0px_#443223] p-6 text-[#443223] space-y-5">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Café Bookshelf"
          className="absolute top-4 right-4 p-1.5 rounded bg-[#FFF9F3] border-2 border-[#443223] hover:bg-[#DBC4A5] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div>
          <span className="font-mono text-[10px] uppercase tracking-widest text-[#755151] font-semibold block">
            CAFÉ STACKS · PULL A VOLUME TO YOUR TABLE
          </span>
          <h2 className="font-editorial text-3xl text-[#443223]">
            The Sanctuary Bookshelf
          </h2>
        </div>

        {statusNote && (
          <div className="p-3 rounded bg-[#3A4435]/15 border border-[#3A4435] text-xs font-sans text-[#252D21] flex items-center gap-2">
            <Check className="w-4 h-4 text-[#3A4435] flex-shrink-0" />
            <span>{statusNote}</span>
          </div>
        )}

        {loading ? (
          <p className="font-mono text-xs text-[#72583E] py-8 text-center">
            Pulling volumes from the oak shelves...
          </p>
        ) : error ? (
          <p className="font-sans text-xs text-[#784743] py-6 text-center">{error}</p>
        ) : (
          <>
            {bookOfTheWeek && (
              <div className="p-4 rounded-lg bg-[#FFF9F3] border-2 border-[#443223] shadow-[3px_3px_0px_#443223] flex flex-col sm:flex-row gap-4 items-start">
                <div className="w-20 flex-shrink-0">
                  <BookCoverImage book={bookOfTheWeek} className="w-20" />
                </div>
                <div className="flex-1 space-y-1.5">
                  <span className="inline-flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded bg-[#6E3E44] text-[#FAF3E8]">
                    <Sparkles className="w-3 h-3 text-[#E4A853]" />
                    Book of the Week
                  </span>
                  <h3 className="font-editorial text-2xl text-[#443223] leading-tight">
                    {bookOfTheWeek.title}
                  </h3>
                  <p className="font-mono text-xs text-[#72583E]">
                    by {bookOfTheWeek.author}
                  </p>
                  <p className="font-sans text-xs text-[#58432D] line-clamp-2">
                    {bookOfTheWeek.description}
                  </p>
                  <button
                    type="button"
                    disabled={savingId === bookOfTheWeek.id}
                    onClick={() => handleGrab(bookOfTheWeek)}
                    className="btn-primary text-xs py-1.5 px-3 mt-1 cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>
                      {currentBookId === bookOfTheWeek.id ? 'Reading Now' : 'Grab & Read Here'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {shelfBooks.map(book => (
                <div
                  key={book.id}
                  className="p-3 rounded bg-[#FFF9F3] border border-[#A08670] flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-editorial text-lg text-[#443223] truncate leading-tight">
                      {book.title}
                    </p>
                    <p className="font-mono text-[10px] text-[#72583E] truncate">
                      {book.author}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingId === book.id}
                    onClick={() => handleGrab(book)}
                    className={`px-2.5 py-1 rounded text-[11px] font-sans font-semibold border cursor-pointer flex-shrink-0 ${
                      currentBookId === book.id
                        ? 'bg-[#3A4435] text-[#FAF3E8] border-[#443223]'
                        : 'bg-[#FCF8F2] text-[#443223] border-[#443223] hover:bg-[#DBC4A5]'
                    }`}
                  >
                    {currentBookId === book.id ? 'Reading' : 'Grab'}
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="pt-2 border-t border-dashed border-[#A08670] flex justify-between items-center text-xs">
          <NavLink to="/library" onClick={onClose} className="font-mono text-[#755151] underline">
            Open Full Grand Library →
          </NavLink>
          <button type="button" onClick={onClose} className="btn-secondary text-xs py-1 px-3 cursor-pointer">
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
