import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useSearchParams, useNavigate, NavLink } from 'react-router-dom';
import { authorService } from '../services/authorService';
import { AuthorProfileBundle, AuthorRecord } from '../types/author';
import { Book } from '../types/book';
import { BookDetailModal } from '../components/books/BookDetailModal';
import { AuthorBookshelf } from '../components/authors/AuthorBookshelf';
import { QuoteFlashcardDeck } from '../components/authors/QuoteFlashcardDeck';
import { soundEngine } from '../lib/audioEngine';
import {
  BookOpen,
  Feather,
  Loader2,
  AlertCircle,
  Search,
  Sparkles,
  ArrowRight,
  Globe,
} from 'lucide-react';

function formatLifespan(birthYear?: number, deathYear?: number): string | null {
  if (!birthYear && !deathYear) return null;
  if (birthYear && deathYear) return `${birthYear} – ${deathYear}`;
  if (birthYear) return `b. ${birthYear}`;
  return `d. ${deathYear}`;
}

export const AuthorSpotlightPage: React.FC = () => {
  const { authorSlug } = useParams<{ authorSlug: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const queryAuthor = searchParams.get('author') || '';
  const targetIdentifier = authorSlug || queryAuthor;

  const [authorsList, setAuthorsList] = useState<AuthorRecord[]>([]);
  const [authorFilter, setAuthorFilter] = useState('');
  const [bundle, setBundle] = useState<AuthorProfileBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [portraitError, setPortraitError] = useState(false);
  const [modalBook, setModalBook] = useState<Book | null>(null);

  const loadAuthorData = async () => {
    setLoading(true);
    setError(null);
    setPortraitError(false);

    try {
      const list = await authorService.getAuthorsList();
      setAuthorsList(list);

      const lookupKey = targetIdentifier || list[0]?.slug || '';
      if (!lookupKey) {
        setBundle(null);
        return;
      }

      const loaded = await authorService.getAuthorProfile(lookupKey);
      setBundle(loaded);
    } catch (err: any) {
      setError(err?.message || 'Could not load author profile from the Sanctuary archives.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAuthorData();
  }, [targetIdentifier]);

  const filteredAuthors = useMemo(() => {
    const q = authorFilter.trim().toLowerCase();
    if (!q) return authorsList.slice(0, 14);
    return authorsList.filter(a => a.displayName.toLowerCase().includes(q)).slice(0, 14);
  }, [authorsList, authorFilter]);

  const handleSelectAuthor = (author: AuthorRecord) => {
    soundEngine.playClick();
    navigate(`/authors/${encodeURIComponent(author.slug)}`);
  };

  const author = bundle?.author;
  const works = bundle?.works || [];
  const quotes = bundle?.quotes || [];
  const flashcards = bundle?.flashcards || [];
  const lifespan = formatLifespan(author?.birthYear, author?.deathYear);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header */}
      <div className="border-b-2 border-[#443223] pb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 starburst-badge mb-3">
            <Feather className="w-3.5 h-3.5 text-[#FFF9F3]" />
            <span>LITERARY ARCHIVE · AUTHOR DOSSIER</span>
          </div>
          <h1 className="type-page-title text-[#443223]">
            Author Profiles
          </h1>
          <p className="font-sans text-sm sm:text-base text-[#72583E] mt-1.5 max-w-xl leading-relaxed">
            Portraits, catalogued shelves, and attributed passages from the Dead Poets Club collection.
          </p>
        </div>

        {author && (
          <NavLink
            to={`/library?search=${encodeURIComponent(author.displayName)}`}
            className="btn-secondary text-xs py-2 px-3.5 self-start md:self-auto inline-flex items-center gap-1.5"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Search {author.displayName} in Library</span>
          </NavLink>
        )}
      </div>

      {/* Author Directory Filter & Ribbon */}
      {authorsList.length > 0 && (
        <div className="space-y-3 pb-4 border-b-2 border-dashed border-[#A08670]">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span className="font-mono text-[11px] font-medium text-[#755151] uppercase tracking-wider">
              Archive Directory ({authorsList.length} Authors)
            </span>
            <div className="relative w-full sm:w-64">
              <input
                type="text"
                value={authorFilter}
                onChange={e => setAuthorFilter(e.target.value)}
                placeholder="Find an author..."
                aria-label="Filter authors"
                className="w-full px-3 py-1.5 pl-8 rounded font-sans text-xs bg-[#FFF9F3] border-2 border-[#A08670] text-[#443223] placeholder-[#A08670] focus:outline-none focus:border-[#443223]"
              />
              <Search className="w-3.5 h-3.5 text-[#72583E] absolute left-2.5 top-2" />
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {filteredAuthors.map(item => {
              const isSelected = author?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectAuthor(item)}
                  className={`px-3 py-1.5 rounded font-sans text-xs font-semibold transition-all border-2 cursor-pointer flex-shrink-0 ${
                    isSelected
                      ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[2px_2px_0px_#443223]'
                      : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]'
                  }`}
                >
                  {item.displayName}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Loading State */}
      {loading && (
        <div className="catalog-card p-16 text-center bg-[#FCF8F2] border-2 border-[#443223]">
          <Loader2 className="w-8 h-8 text-[#755151] animate-spin mx-auto mb-3" />
          <p className="font-mono text-xs uppercase tracking-wider text-[#72583E]">
            Opening Author Dossier...
          </p>
        </div>
      )}

      {/* Error State */}
      {!loading && error && (
        <div className="p-5 rounded bg-[#FFF0F0] border-2 border-[#C97A7E] flex items-center justify-between gap-4 text-xs text-[#5C2328]">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 flex-shrink-0 text-[#C97A7E]" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={loadAuthorData}
            className="px-3.5 py-1.5 rounded bg-[#8B3A3E] text-[#FFF9F3] font-semibold cursor-pointer"
          >
            Retry
          </button>
        </div>
      )}

      {/* Empty / Not Found State */}
      {!loading && !error && !author && (
        <div className="catalog-card p-12 text-center bg-[#FCF8F2] border-2 border-dashed border-[#A08670] space-y-3">
          <Feather className="w-10 h-10 text-[#A08670] mx-auto" />
          <h2 className="font-editorial text-2xl text-[#443223]">
            Author Record Not Found
          </h2>
          <p className="font-sans text-sm text-[#72583E] max-w-md mx-auto">
            We could not locate an archival profile for “{targetIdentifier}”. Select an author from the directory above or browse the Library.
          </p>
          <NavLink to="/library" className="btn-primary text-xs py-2 px-4 inline-flex">
            Browse Library Catalogue
          </NavLink>
        </div>
      )}

      {/* Main Editorial Author Profile */}
      {!loading && !error && author && (
        <div className="space-y-10">
          {/* A. AUTHOR INTRODUCTION (Portrait First) */}
          <section
            aria-label={`Introduction to ${author.displayName}`}
            className="catalog-card p-6 sm:p-10 bg-[#FCF8F2] border-2 border-[#443223] shadow-[5px_5px_0px_#443223]"
          >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              {/* Portrait First */}
              <div className="lg:col-span-4 flex justify-center">
                <div className="relative p-2 bg-[#FFF9F3] border-3 border-[#443223] rounded shadow-[5px_5px_0px_#443223] -rotate-1 max-w-xs w-full">
                  <div className="w-full h-72 sm:h-80 bg-[#2A231E] rounded overflow-hidden border border-[#A08670] relative flex items-center justify-center">
                    {author.portraitUrl && !portraitError ? (
                      <img
                        src={author.portraitUrl}
                        alt={`Portrait of ${author.displayName}`}
                        onError={() => setPortraitError(true)}
                        className="w-full h-full object-cover grayscale contrast-115"
                      />
                    ) : (
                      <div className="p-6 text-center text-[#DBC4A5] flex flex-col items-center justify-center">
                        <Feather className="w-10 h-10 text-[#DBC4A5] mb-3 opacity-60" />
                        <span className="font-editorial text-2xl text-[#FAF3E8]">
                          {author.displayName}
                        </span>
                        <span className="font-mono text-[10px] uppercase tracking-wider opacity-70 mt-1">
                          {lifespan || 'Archival Author'}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Author Name, Metadata & Concise Biography */}
              <div className="lg:col-span-8 space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  {(author.nationality || lifespan) && (
                    <div className="inline-flex items-center gap-1.5 starburst-badge">
                      <Sparkles className="w-3 h-3 text-[#FFF9F3]" />
                      <span>
                        {[author.nationality, lifespan].filter(Boolean).join(' · ')}
                      </span>
                    </div>
                  )}
                  <span className="font-mono text-[11px] text-[#72583E] inline-flex items-center gap-1">
                    <Globe className="w-3.5 h-3.5" />
                    <span>{works.length} {works.length === 1 ? 'Work' : 'Works'} in Archive</span>
                  </span>
                </div>

                <h2 className="type-hero text-[#443223]">
                  {author.displayName}
                </h2>

                <p className="font-sans text-sm sm:text-base text-[#58432D] leading-relaxed max-w-2xl">
                  {author.biography?.trim()
                    ? author.biography
                    : `Catalogued in the Dead Poets Club archive. Explore ${author.displayName}'s shelved editions and attributed passages below.`}
                </p>
              </div>
            </div>
          </section>

          {/* B. AUTHOR'S HORIZONTAL BOOK-SPINE BOOKSHELF */}
          <AuthorBookshelf
            authorName={author.displayName}
            works={works}
            onSelectWork={setModalBook}
          />

          {/* C. LITERARY QUOTE FLASHCARDS */}
          <QuoteFlashcardDeck
            authorName={author.displayName}
            quotes={quotes}
            flashcards={flashcards}
          />

          {/* D. AUTHOR'S LITERARY WORKS & RELATED CONTENT */}
          {works.length > 0 && (
            <section
              aria-label={`Bibliography of ${author.displayName}`}
              className="catalog-card p-6 sm:p-8 bg-[#FCF8F2] border-2 border-[#443223] shadow-[4px_4px_0px_#443223] space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-[#A08670] pb-3">
                <h2 className="type-section-title text-[#443223]">
                  Catalogued Bibliography
                </h2>
                <span className="font-mono text-[11px] uppercase tracking-wider text-[#72583E]">
                  {works.length} Verified {works.length === 1 ? 'Entry' : 'Entries'}
                </span>
              </div>

              <div className="divide-y divide-dashed divide-[#A08670]/60">
                {works.map(work => (
                  <div
                    key={work.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => setModalBook(work)}
                        className="font-editorial text-xl text-[#443223] hover:text-[#755151] transition-colors text-left cursor-pointer"
                      >
                        {work.title}
                      </button>
                      <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-[#72583E] mt-0.5">
                        {work.publication_year > 0 && <span>{work.publication_year}</span>}
                        {work.isbn && <span>· ISBN {work.isbn}</span>}
                        {work.language && <span className="uppercase">· {work.language}</span>}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => setModalBook(work)}
                        className="btn-secondary text-xs py-1.5 px-3 cursor-pointer"
                      >
                        Inspect Dossier
                      </button>
                      <NavLink
                        to={`/library?search=${encodeURIComponent(work.title)}`}
                        className="text-xs font-sans font-semibold text-[#755151] hover:underline inline-flex items-center gap-1 px-2 py-1"
                      >
                        <span>In Library</span>
                        <ArrowRight className="w-3 h-3" />
                      </NavLink>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* Book Detail Modal */}
      {modalBook && (
        <BookDetailModal
          book={modalBook}
          isOpen={!!modalBook}
          onClose={() => setModalBook(null)}
        />
      )}
    </div>
  );
};
