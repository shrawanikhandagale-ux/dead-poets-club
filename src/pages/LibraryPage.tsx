import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SEED_BOOKS } from '../data/seedBooks';
import { catalogueService } from '../services/catalogueService';
import { BookCard } from '../components/books/BookCard';
import { BookCoverImage } from '../components/books/BookCoverImage';
import { BookDetailModal } from '../components/books/BookDetailModal';
import { ExternalBookCard } from '../components/books/ExternalBookCard';
import { ExternalBookDetailModal } from '../components/books/ExternalBookDetailModal';
import { Book } from '../types/book';
import { ExternalBookResult, FederatedSearchParams, FederatedSearchResponse } from '../types/catalogue';
import { federatedCatalogueService } from '../services/federatedCatalogueService';
import { motion, AnimatePresence } from 'motion/react';
import {
  GenreArtworkPoetry,
  GenreArtworkPhilosophy,
  GenreArtworkRomance,
  GenreArtworkMystery,
  GenreArtworkClassics,
  GenreArtworkFantasy,
  GenreArtworkLiteraryFiction,
} from '../components/landing/GenreArtwork';
import {
  Search,
  Filter,
  BookOpen,
  Sparkles,
  Feather,
  MessageSquareQuote,
  Star,
  Compass,
  ExternalLink,
  Loader2,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Library,
} from 'lucide-react';
import { PixelAvatar } from '../components/avatar/PixelAvatar';
import { soundEngine } from '../lib/audioEngine';

const LIBRARY_GENRE_PANELS = [
  {
    name: 'Poetry',
    accentColor: '#6E3E44',
    bgColor: '#FAF2EE',
    textColor: '#572E2E',
    patternStyle: 'radial-gradient(circle, #6E3E44 0.75px, transparent 0.75px)',
    Artwork: GenreArtworkPoetry,
    quote: '“Words and ideas can change the world.”',
    motif: 'Keats · Dickinson · Whitman',
  },
  {
    name: 'Philosophy',
    accentColor: '#3A4435',
    bgColor: '#EFF2EC',
    textColor: '#252D21',
    patternStyle: 'linear-gradient(135deg, rgba(58, 68, 53, 0.08) 25%, transparent 25%)',
    Artwork: GenreArtworkPhilosophy,
    quote: '“One must imagine Sisyphus happy.”',
    motif: 'Camus · Aurelius · Dostoevsky',
  },
  {
    name: 'Romance',
    accentColor: '#755151',
    bgColor: '#FAF0F2',
    textColor: '#5E2835',
    patternStyle: 'radial-gradient(ellipse at top, rgba(117, 81, 81, 0.12), transparent 70%)',
    Artwork: GenreArtworkRomance,
    quote: '“Whatever our souls are made of, his and mine are the same.”',
    motif: 'Austen · Brontë · Miller',
  },
  {
    name: 'Mystery',
    accentColor: '#1E2D3D',
    bgColor: '#EEF2F7',
    textColor: '#152130',
    patternStyle: 'repeating-linear-gradient(45deg, rgba(30, 45, 61, 0.05) 0, rgba(30, 45, 61, 0.05) 1px, transparent 0, transparent 12px)',
    Artwork: GenreArtworkMystery,
    quote: '“Pain and suffering are always inevitable for a deep heart.”',
    motif: 'Tartt · Rio · Zafón',
  },
  {
    name: 'Classics',
    accentColor: '#543B27',
    bgColor: '#F8F4EE',
    textColor: '#362316',
    patternStyle: 'radial-gradient(circle, rgba(84, 59, 39, 0.08) 1px, transparent 1px)',
    Artwork: GenreArtworkClassics,
    quote: '“I am no bird; and no net ensnares me.”',
    motif: 'Shelley · Wilde · Hugo',
  },
  {
    name: 'Fantasy',
    accentColor: '#4B3A5C',
    bgColor: '#F4F0F7',
    textColor: '#382845',
    patternStyle: 'radial-gradient(circle at 80% 20%, rgba(75, 58, 92, 0.15), transparent 60%)',
    Artwork: GenreArtworkFantasy,
    quote: '“We are all stardust and stories.”',
    motif: 'Clarke · Morgenstern · Kuang',
  },
  {
    name: 'Literary Fiction',
    accentColor: '#6E7056',
    bgColor: '#F1F1E9',
    textColor: '#333425',
    patternStyle: 'linear-gradient(to right, rgba(110, 112, 86, 0.08) 1px, transparent 1px)',
    Artwork: GenreArtworkLiteraryFiction,
    quote: '“Life is not a series of gig lamps; it is a luminous halo.”',
    motif: 'Woolf · Murakami · Ishiguro',
  },
];

const SPINE_PALETTE = ['#4B3227', '#6E543B', '#6E3E44', '#2E2118', '#58412F', '#3A4435', '#233242', '#7A4950'];

export const LibraryPage: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const currentTab = searchParams.get('tab') || 'books';
  const initialGenre = searchParams.get('genre') || 'All';

  const [books, setBooks] = useState<Book[]>([]);
  const [genres, setGenres] = useState<string[]>(['All']);
  const [catPage, setCatPage] = useState(1);
  const [catTotal, setCatTotal] = useState(0);
  const [catTotalPages, setCatTotalPages] = useState(1);
  const [catLoading, setCatLoading] = useState(true);
  const [catError, setCatError] = useState<string | null>(null);
  const [selectedSpineIndex, setSelectedSpineIndex] = useState(0);

  const [selectedBook, setSelectedBook] = useState<Book | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedGenre, setSelectedGenre] = useState<string>(initialGenre);
  const [sortBy, setSortBy] = useState<'title' | 'year' | 'rating'>('rating');

  // External Discovery (Federated Multi-Source) State
  const initialExtQuery = searchParams.get('extQuery') || '';
  const [extQuery, setExtQuery] = useState(initialExtQuery);
  const [extSearchType, setExtSearchType] = useState<'all' | 'title' | 'author'>('all');
  const [extPeriod, setExtPeriod] = useState<'all' | 'classics' | 'twentieth' | 'contemporary'>('all');
  const [extLanguage, setExtLanguage] = useState<string>('all');
  const [extSort, setExtSort] = useState<'relevance' | 'year-desc' | 'year-asc' | 'title'>('relevance');
  const [extDigitalOnly, setExtDigitalOnly] = useState(false);
  const [extPage, setExtPage] = useState(1);
  const [extLoading, setExtLoading] = useState(false);
  const [extError, setExtError] = useState<string | null>(null);
  const [extResults, setExtResults] = useState<ExternalBookResult[]>([]);
  const [extTotalFound, setExtTotalFound] = useState(0);
  const [extTotalPages, setExtTotalPages] = useState(0);
  const [extHasSearched, setExtHasSearched] = useState(false);
  const [extLastSearched, setExtLastSearched] = useState('');
  const [extActiveSources, setExtActiveSources] = useState<FederatedSearchResponse['activeSources']>([]);
  const [selectedExternalBook, setSelectedExternalBook] = useState<ExternalBookResult | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);

  // Debounce search input for scalable server queries
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setCatPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Load paginated catalogue from Supabase (with seed fallback)
  const loadCataloguePage = async (pageToLoad = catPage) => {
    setCatLoading(true);
    setCatError(null);
    try {
      const res = await catalogueService.getBooksPaginated({
        page: pageToLoad,
        pageSize: 24,
        search: debouncedSearch,
        genre: selectedGenre,
        sortBy,
      });
      setBooks(res.books);
      setCatTotal(res.total);
      setCatTotalPages(res.totalPages);
      setCatPage(res.page);
      setGenres(res.availableGenres);
      setSelectedSpineIndex(0);
    } catch (err: any) {
      setCatError(err?.message || 'Could not load the library catalogue.');
    } finally {
      setCatLoading(false);
    }
  };

  useEffect(() => {
    loadCataloguePage(catPage);
  }, [catPage, debouncedSearch, selectedGenre, sortBy]);

  const performExternalSearch = async (
    queryText: string,
    type: 'all' | 'title' | 'author' = extSearchType,
    pageToLoad = 1,
    overrides?: {
      period?: 'all' | 'classics' | 'twentieth' | 'contemporary';
      language?: string;
      sortBy?: 'relevance' | 'year-desc' | 'year-asc' | 'title';
      hasDigitalEdition?: boolean;
    }
  ) => {
    const trimmed = queryText.trim();
    if (!trimmed) {
      setExtResults([]);
      setExtTotalFound(0);
      setExtTotalPages(0);
      setExtHasSearched(false);
      setExtError(null);
      setExtActiveSources([]);
      return;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setExtLoading(true);
    setExtError(null);
    setExtHasSearched(true);
    setExtLastSearched(trimmed);
    setExtPage(pageToLoad);

    try {
      const searchParamsObj: FederatedSearchParams = {
        searchType: type,
        page: pageToLoad,
        limit: 24,
        period: overrides?.period ?? extPeriod,
        language: overrides?.language ?? extLanguage,
        sortBy: overrides?.sortBy ?? extSort,
        hasDigitalEdition: overrides?.hasDigitalEdition ?? extDigitalOnly,
      };
      if (type === 'title') {
        searchParamsObj.title = trimmed;
      } else if (type === 'author') {
        searchParamsObj.author = trimmed;
      } else {
        searchParamsObj.query = trimmed;
      }

      const response = await federatedCatalogueService.searchFederated(searchParamsObj, controller.signal);
      setExtResults(response.results);
      setExtTotalFound(response.totalFound);
      setExtTotalPages(response.totalPages);
      setExtActiveSources(response.activeSources);
    } catch (err: any) {
      if (err.name === 'AbortError') return;
      setExtError(err?.message || 'Failed to search wider stacks.');
      setExtResults([]);
    } finally {
      setExtLoading(false);
    }
  };

  // Auto-search if navigated with ?tab=discovery&extQuery=...
  useEffect(() => {
    const tabParam = searchParams.get('tab');
    const queryParam = searchParams.get('extQuery');
    if (tabParam === 'discovery' && queryParam && queryParam !== extLastSearched) {
      setExtQuery(queryParam);
      performExternalSearch(queryParam, extSearchType, 1);
    }
  }, [searchParams]);

  const spineBooks = books.slice(0, 10);
  const activeSpineBook = spineBooks[selectedSpineIndex] || spineBooks[0];

  const handleTabChange = (tab: 'books' | 'reviews' | 'discovery', defaultQuery?: string) => {
    soundEngine.playClick();
    const newParams = new URLSearchParams(searchParams);
    if (tab === 'reviews') {
      newParams.set('tab', 'reviews');
      newParams.delete('extQuery');
    } else if (tab === 'discovery') {
      newParams.set('tab', 'discovery');
      if (defaultQuery) {
        newParams.set('extQuery', defaultQuery);
      }
    } else {
      newParams.delete('tab');
      newParams.delete('extQuery');
    }
    setSearchParams(newParams);

    if (tab === 'discovery' && defaultQuery) {
      setExtQuery(defaultQuery);
      performExternalSearch(defaultQuery, 'all', 1);
    }
  };

  // Sample curated reviews for the Reviews tab
  const curatedReviews: Array<{
    id: string;
    book: Book;
    author: string;
    username: string;
    date: string;
    rating: number;
    avatar: Partial<import('../types/profile').AvatarConfig>;
    text: string;
  }> = [
      {
        id: 'rev-1',
        book: SEED_BOOKS[0],
        author: 'Eleanor Vance',
        username: 'eleanor_v',
        date: 'Autumn 1889',
        rating: 5,
        avatar: { skinTone: '#FFF0E5', hairStyle: 'classic_bob', hairColor: '#443223', accessories: ['round_spectacles'] },
        text: 'The tension in Tartt’s prose is palpable from Julian’s first lecture on terror and beauty. A transcendent masterpiece that echoes endlessly through academic cloisters.',
      },
      {
        id: 'rev-2',
        book: SEED_BOOKS[1],
        author: 'Julian Morrow',
        username: 'julian_m',
        date: 'Winter 1889',
        rating: 5,
        avatar: { skinTone: '#EAD4BA', hairStyle: 'shaggy_mess', hairColor: '#1A1614', accessories: ['wire_rims'] },
        text: 'Words and ideas truly can change the world. Keating taught us that poetry is the very essence of human passion and freedom.',
      },
      {
        id: 'rev-3',
        book: SEED_BOOKS[2],
        author: 'Beatrix King',
        username: 'beatrix_k',
        date: 'Spring 1890',
        rating: 4.8,
        avatar: { skinTone: '#D4AA7D', hairStyle: 'wavy_locks', hairColor: '#8D3F37', accessories: ['french_beret'] },
        text: 'Wilde’s aesthetic philosophy is razor-sharp. Dorian’s portrait becomes the ultimate psychological mirror of artistic corruption.',
      },
      {
        id: 'rev-4',
        book: SEED_BOOKS[3],
        author: 'Miles Bennett',
        username: 'miles_b',
        date: 'Autumn 2017',
        rating: 4.7,
        avatar: { skinTone: '#66442E', hairStyle: 'slick_back', hairColor: '#1A1614', accessories: ['wire_rims'] },
        text: 'Seven Shakespearean actors playing tragic roles that bleed into real life. Rio weaves theatrical passion with devastating dark academia suspense.',
      },
      {
        id: 'rev-5',
        book: SEED_BOOKS[4],
        author: 'Sora Lin',
        username: 'sora_l',
        date: 'Winter 1987',
        rating: 4.9,
        avatar: { skinTone: '#FFF0E5', hairStyle: 'classic_bob', hairColor: '#1A1614', accessories: ['round_spectacles'] },
        text: 'Murakami writes loneliness and memory with acoustic purity. The vinyl record hiss and rainy Tokyo streets linger long after the final page.',
      },
      {
        id: 'rev-6',
        book: SEED_BOOKS[5],
        author: 'Theodore Price',
        username: 'theodore_p',
        date: 'Spring 1987',
        rating: 5,
        avatar: { skinTone: '#EAD4BA', hairStyle: 'side_part', hairColor: '#72583E', accessories: ['round_spectacles'] },
        text: 'Toni Morrison’s Beloved is profound, haunted, and unflinching. Claiming ownership of oneself is the truest poetic defiance.',
      },
    ];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      {/* Header */}
      <div className="border-b-2 border-[#443223] pb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 starburst-badge mb-3">
            {currentTab === 'discovery' ? (
              <Compass className="w-3.5 h-3.5 text-[#FFF9F3]" />
            ) : (
              <BookOpen className="w-3.5 h-3.5 text-[#FFF9F3]" />
            )}
            <span>
              {currentTab === 'discovery'
                ? 'GLOBAL OPEN ARCHIVE · WIDER STACKS'
                : 'CURATED STACKS · ARCHIVAL REPOSITORY'}
            </span>
          </div>
          <h1 className="type-page-title text-[#443223]">
            {currentTab === 'reviews'
              ? 'Borrower Reviews & Marginalia'
              : currentTab === 'discovery'
              ? 'The Wider Stacks'
              : 'The Grand Library Catalogue'}
          </h1>
          <p className="font-sans text-sm sm:text-base text-[#72583E] mt-1.5 max-w-xl leading-relaxed">
            {currentTab === 'reviews'
              ? 'Go on. Read what the books did to everyone else.'
              : currentTab === 'discovery'
              ? 'Search millions of archival editions across the Open Library open repository.'
              : 'Another room full of things we swear we’ll finish before winter.'}
          </p>
        </div>

        {/* Tab Switcher Pills */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => handleTabChange('books')}
            className={`px-4 py-2 rounded font-sans text-xs font-semibold border-2 transition-all cursor-pointer flex items-center gap-2 ${
              currentTab === 'books'
                ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[2px_2px_0px_#443223]'
                : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]/40'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Volumes ({catTotal || books.length})</span>
          </button>

          <button
            onClick={() => handleTabChange('reviews')}
            className={`px-4 py-2 rounded font-sans text-xs font-semibold border-2 transition-all cursor-pointer flex items-center gap-2 ${currentTab === 'reviews'
              ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[2px_2px_0px_#443223]'
              : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]/40'
              }`}
          >
            <MessageSquareQuote className="w-3.5 h-3.5" />
            <span>Borrower Reviews ({curatedReviews.length})</span>
          </button>

          <button
            onClick={() => handleTabChange('discovery')}
            className={`px-4 py-2 rounded font-sans text-xs font-semibold border-2 transition-all cursor-pointer flex items-center gap-2 ${
              currentTab === 'discovery'
                ? 'bg-[#755151] text-[#FFF9F3] border-[#443223] shadow-[2px_2px_0px_#443223]'
                : 'bg-[#FCF8F2] text-[#443223] border-[#A08670] hover:bg-[#DBC4A5]/40'
            }`}
          >
            <Compass className="w-3.5 h-3.5" />
            <span>Explore Wider Stacks</span>
          </button>
        </div>
      </div>

      {currentTab === 'reviews' ? (
        /* Reviews View */
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {curatedReviews.map(rev => (
              <div
                key={rev.id}
                className="catalog-card p-5 bg-[#FCF8F2] border-2 border-[#443223] shadow-[4px_4px_0px_#443223] flex flex-col justify-between"
              >
                <div>
                  {/* Top user row */}
                  <div className="flex items-center justify-between border-b border-dashed border-[#A08670] pb-3 mb-3">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded border border-[#1A1614] bg-[#FFF9F3] overflow-hidden flex items-center justify-center">
                        <PixelAvatar config={rev.avatar} size="xs" viewMode="bust" />
                      </div>
                      <div>
                        <span className="font-sans text-xs font-semibold text-[#443223] block leading-tight">
                          {rev.author}
                        </span>
                        <span className="font-mono text-[10px] text-[#755151]">
                          @{rev.username} · {rev.date}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 text-xs font-mono font-medium text-[#755151]">
                      <Star className="w-3.5 h-3.5 fill-current text-[#755151]" />
                      <span>{rev.rating.toFixed(1)}</span>
                    </div>
                  </div>

                  {/* Book Reference */}
                  <div className="mb-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-[#A08670] block">
                      MARGINALIA ON
                    </span>
                    <button
                      onClick={() => setSelectedBook(rev.book)}
                      className="font-editorial text-lg text-[#755151] hover:underline text-left block"
                    >
                      {rev.book.title}
                    </button>
                  </div>

                  {/* Review Text */}
                  <p className="font-sans text-sm text-[#443223] leading-relaxed bg-[#FFF9F3] p-3 rounded border border-[#DBC4A5]">
                    “{rev.text}”
                  </p>
                </div>

                <div className="pt-3 border-t border-[#A08670] mt-3 flex items-center justify-between">
                  <span className="text-[10px] font-mono text-[#72583E]">
                    VERIFIED BORROWER
                  </span>
                  <button
                    onClick={() => setSelectedBook(rev.book)}
                    className="text-xs font-sans font-semibold text-[#FFF9F3] bg-[#755151] px-2.5 py-1 rounded border border-[#443223] hover:brightness-110"
                  >
                    View Volume
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : currentTab === 'discovery' ? (
        /* Wider Stacks Discovery View */
        <div className="space-y-6">
          {/* Discovery Search & Literary Filter Box */}
          <div className="catalog-card p-5 bg-[#FCF8F2] border-2 border-[#443223] shadow-[4px_4px_0px_#443223] space-y-4">
            <div className="flex flex-col md:flex-row gap-3">
              <div className="relative flex-1">
                <input
                  type="text"
                  value={extQuery}
                  onChange={e => setExtQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      performExternalSearch(extQuery, extSearchType, 1);
                    }
                  }}
                  placeholder="Search the global literary commons by title, author, or philosophical curiosity..."
                  className="w-full px-4 py-2.5 pl-10 rounded font-sans text-sm bg-[#FFF9F3] border-2 border-[#A08670] text-[#443223] placeholder-[#A08670] focus:outline-none focus:border-[#443223]"
                />
                <Search className="w-4 h-4 text-[#72583E] absolute left-3.5 top-3.5" />
              </div>

              <div className="flex items-center gap-2">
                <select
                  value={extSearchType}
                  onChange={e => {
                    const newType = e.target.value as 'all' | 'title' | 'author';
                    setExtSearchType(newType);
                    if (extHasSearched && extLastSearched) {
                      performExternalSearch(extLastSearched, newType, 1);
                    }
                  }}
                  className="h-full py-2.5 px-3 rounded text-xs font-sans font-semibold bg-[#FFF9F3] border-2 border-[#A08670] text-[#443223] outline-none focus:border-[#443223]"
                >
                  <option value="all">All Fields</option>
                  <option value="title">By Title</option>
                  <option value="author">By Author</option>
                </select>

                <button
                  type="button"
                  disabled={extLoading || !extQuery.trim()}
                  onClick={() => performExternalSearch(extQuery, extSearchType, 1)}
                  className="py-2.5 px-5 rounded bg-[#755151] hover:bg-[#855d5d] disabled:opacity-50 text-[#FFF9F3] font-sans text-xs font-semibold border-2 border-[#443223] shadow-[2px_2px_0px_#443223] transition-all cursor-pointer flex items-center gap-2 whitespace-nowrap"
                >
                  {extLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Consulting Archives...</span>
                    </>
                  ) : (
                    <>
                      <Search className="w-4 h-4" />
                      <span>Search Stacks</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Literary Filters Bar (Period, Language, Sort, Digital Edition) */}
            <div className="pt-3 border-t border-dashed border-[#A08670]/60 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2.5">
                {/* Era / Period */}
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] text-[#72583E] uppercase tracking-wider">Era:</span>
                  <select
                    value={extPeriod}
                    onChange={e => {
                      const newPeriod = e.target.value as any;
                      setExtPeriod(newPeriod);
                      if (extHasSearched && extLastSearched) {
                        performExternalSearch(extLastSearched, extSearchType, 1, { period: newPeriod });
                      }
                    }}
                    className="py-1 px-2 rounded text-[11px] font-sans font-medium bg-[#FFF9F3] border border-[#A08670] text-[#443223] outline-none"
                  >
                    <option value="all">All Eras</option>
                    <option value="classics">Classics (&lt; 1900)</option>
                    <option value="twentieth">20th Century (1900–1999)</option>
                    <option value="contemporary">Contemporary (2000+)</option>
                  </select>
                </div>

                {/* Language */}
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] text-[#72583E] uppercase tracking-wider">Language:</span>
                  <select
                    value={extLanguage}
                    onChange={e => {
                      const newLang = e.target.value;
                      setExtLanguage(newLang);
                      if (extHasSearched && extLastSearched) {
                        performExternalSearch(extLastSearched, extSearchType, 1, { language: newLang });
                      }
                    }}
                    className="py-1 px-2 rounded text-[11px] font-sans font-medium bg-[#FFF9F3] border border-[#A08670] text-[#443223] outline-none"
                  >
                    <option value="all">All Languages</option>
                    <option value="en">English</option>
                    <option value="fr">French</option>
                    <option value="de">German</option>
                    <option value="es">Spanish</option>
                    <option value="la">Latin</option>
                    <option value="grc">Ancient Greek</option>
                    <option value="ru">Russian</option>
                    <option value="it">Italian</option>
                  </select>
                </div>

                {/* Sort Order */}
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] text-[#72583E] uppercase tracking-wider">Order:</span>
                  <select
                    value={extSort}
                    onChange={e => {
                      const newSort = e.target.value as any;
                      setExtSort(newSort);
                      if (extHasSearched && extLastSearched) {
                        performExternalSearch(extLastSearched, extSearchType, 1, { sortBy: newSort });
                      }
                    }}
                    className="py-1 px-2 rounded text-[11px] font-sans font-medium bg-[#FFF9F3] border border-[#A08670] text-[#443223] outline-none"
                  >
                    <option value="relevance">Curated Relevance</option>
                    <option value="year-asc">Earliest First</option>
                    <option value="year-desc">Newest First</option>
                    <option value="title">Title (A–Z)</option>
                  </select>
                </div>
              </div>

              {/* Digital Text Available Checkbox */}
              <label className="flex items-center gap-1.5 cursor-pointer font-sans text-[11px] text-[#443223] select-none">
                <input
                  type="checkbox"
                  checked={extDigitalOnly}
                  onChange={e => {
                    const newDigital = e.target.checked;
                    setExtDigitalOnly(newDigital);
                    if (extHasSearched && extLastSearched) {
                      performExternalSearch(extLastSearched, extSearchType, 1, { hasDigitalEdition: newDigital });
                    }
                  }}
                  className="rounded border-[#A08670] text-[#755151] focus:ring-0"
                />
                <span className="font-medium">Free Digital Text Only</span>
              </label>
            </div>

            {/* Provenance Scope Notice */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-dashed border-[#A08670]/40 text-[10px] font-mono text-[#72583E]">
              <div className="flex items-center gap-1.5">
                <ExternalLink className="w-3 h-3 text-[#755151]" />
                <span>Federated literary commons: Open Library, Google Books, Project Gutenberg &amp; Cultural Archives</span>
              </div>
              <span className="text-[#A08670]">External volumes accessible for reading &amp; archival exploration</span>
            </div>
          </div>

          {/* Error Banner */}
          {extError && (
            <div className="p-4 rounded bg-[#FFF0F0] border-2 border-[#C97A7E] flex items-start justify-between gap-3 text-xs text-[#5C2328]">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 flex-shrink-0 text-[#C97A7E] mt-0.5" />
                <div>
                  <p className="font-semibold text-[#8B3A3E]">Archive Discovery Notice</p>
                  <p className="mt-0.5 text-[#5C2328]">{extError}</p>
                </div>
              </div>
              <button
                onClick={() => performExternalSearch(extLastSearched || extQuery, extSearchType, extPage)}
                className="px-3 py-1 rounded bg-[#8B3A3E] text-[#FFF9F3] font-sans text-xs font-semibold hover:brightness-110 flex-shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {/* Loading State */}
          {extLoading && (
            <div className="catalog-card p-16 text-center bg-[#FCF8F2] border-2 border-[#443223] shadow-[4px_4px_0px_#443223]">
              <Loader2 className="w-10 h-10 text-[#755151] animate-spin mx-auto mb-4" />
              <h3 className="font-editorial text-2xl text-[#443223] mb-1">
                Consulting the Global Literary Archives...
              </h3>
              <p className="font-sans text-sm text-[#72583E]">
                Paging through millions of historical volumes, editions, and transcripts across the wider stacks.
              </p>
            </div>
          )}

          {/* Initial Exploration Prompt (No search performed yet) */}
          {!extLoading && !extHasSearched && (
            <div className="catalog-card p-10 bg-[#FCF8F2] border-2 border-dashed border-[#A08670] text-center space-y-5">
              <div className="w-12 h-12 rounded-full bg-[#EAD4BA]/40 border-2 border-[#443223] flex items-center justify-center mx-auto text-[#755151]">
                <Library className="w-6 h-6" />
              </div>
              <div className="max-w-lg mx-auto">
                <h3 className="font-editorial text-2xl text-[#443223] mb-2">
                  Step Beyond the Sanctuary Walls
                </h3>
                <p className="font-sans text-sm text-[#72583E] leading-relaxed">
                  The Dead Poets Club sanctuary curates an expanding archive of literary classics and modern editions. Through the Wider Stacks, you can also search millions of archival editions, digital transcriptions, and philosophic monuments from around the globe.
                </p>
              </div>

              <div>
                <p className="font-mono text-[11px] text-[#A08670] uppercase tracking-wider mb-2.5">
                  Suggested Curiosities
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {[
                    'Franz Kafka',
                    'Virginia Woolf',
                    'Albert Camus',
                    'Fyodor Dostoevsky',
                    'Gothic Fiction',
                    'James Joyce',
                    'Mary Shelley',
                    'Edgar Allan Poe',
                  ].map(suggestion => (
                    <button
                      key={suggestion}
                      onClick={() => {
                        setExtQuery(suggestion);
                        performExternalSearch(suggestion, 'all', 1);
                      }}
                      className="px-3 py-1.5 rounded bg-[#FFF9F3] hover:bg-[#DBC4A5] border border-[#443223] font-sans text-xs font-semibold text-[#443223] shadow-[1px_1px_0px_#443223] transition-all cursor-pointer"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Zero Results State */}
          {!extLoading && extHasSearched && extResults.length === 0 && !extError && (
            <div className="catalog-card p-12 text-center bg-[#FCF8F2] border-2 border-dashed border-[#A08670]">
              <BookOpen className="w-12 h-12 text-[#A08670] mx-auto mb-3" />
              <h3 className="font-editorial text-2xl text-[#443223] mb-1">
                No volumes discovered in the wider stacks.
              </h3>
              <p className="font-sans text-sm text-[#72583E] max-w-md mx-auto">
                We couldn’t locate any archival editions matching “{extLastSearched}”. Try broadening your keywords or adjusting filters.
              </p>
              <div className="flex justify-center gap-3 mt-4">
                <button
                  onClick={() => {
                    setExtQuery('');
                    setExtHasSearched(false);
                    setExtResults([]);
                  }}
                  className="btn-secondary text-xs"
                >
                  Clear Search
                </button>
              </div>
            </div>
          )}

          {/* Search Results Display */}
          {!extLoading && extResults.length > 0 && (
            <div className="space-y-6">
              {/* Meta bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-1">
                <p className="font-sans text-xs text-[#72583E]">
                  Discovered{' '}
                  <span className="font-semibold text-[#443223]">
                    {extTotalFound.toLocaleString()}
                  </span>{' '}
                  archival volumes for “<span className="text-[#443223] font-medium">{extLastSearched}</span>”
                  {extActiveSources.filter(s => s.status === 'fulfilled' && s.count > 0).length > 1 && (
                    <span className="text-[11px] font-mono text-[#755151]">
                      {' '}(federated across {extActiveSources.filter(s => s.status === 'fulfilled' && s.count > 0).length} literary archives)
                    </span>
                  )}
                </p>
                <span className="font-mono text-xs text-[#755151]">
                  Page {extPage} of {extTotalPages || 1}
                </span>
              </div>

              {/* External Books Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
                {extResults.map(book => (
                  <ExternalBookCard
                    key={book.workId || book.workKey}
                    book={book}
                    onSelect={setSelectedExternalBook}
                  />
                ))}
              </div>

              {/* Pagination Controls */}
              {extTotalPages > 1 && (
                <div className="catalog-card p-4 bg-[#FCF8F2] border-2 border-[#443223] flex items-center justify-between">
                  <button
                    disabled={extPage <= 1 || extLoading}
                    onClick={() => {
                      const prevPage = extPage - 1;
                      performExternalSearch(extLastSearched, extSearchType, prevPage);
                      window.scrollTo({ top: 180, behavior: 'smooth' });
                    }}
                    className="px-4 py-2 rounded bg-[#FFF9F3] hover:bg-[#DBC4A5] disabled:opacity-40 disabled:cursor-not-allowed border-2 border-[#443223] font-sans text-xs font-semibold text-[#443223] shadow-[2px_2px_0px_#443223] transition-all flex items-center gap-1.5"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Previous 24</span>
                  </button>

                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-medium text-[#443223]">
                      Page {extPage} of {extTotalPages}
                    </span>
                  </div>

                  <button
                    disabled={extPage >= extTotalPages || extLoading}
                    onClick={() => {
                      const nextPage = extPage + 1;
                      performExternalSearch(extLastSearched, extSearchType, nextPage);
                      window.scrollTo({ top: 180, behavior: 'smooth' });
                    }}
                    className="px-4 py-2 rounded bg-[#FFF9F3] hover:bg-[#DBC4A5] disabled:opacity-40 disabled:cursor-not-allowed border-2 border-[#443223] font-sans text-xs font-semibold text-[#443223] shadow-[2px_2px_0px_#443223] transition-all flex items-center gap-1.5"
                  >
                    <span>Next 24</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        /* Catalogue Books View */
        <>
          {/* Search & Filter Bar */}
          <div className="catalog-card p-4 bg-[#FCF8F2] border-2 border-[#443223] flex flex-col md:flex-row gap-4 items-center justify-between">
            {/* Search Input */}
            <div className="relative w-full md:w-96">
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Looking for a particular rabbit hole?"
                className="w-full px-4 py-2 pl-9 rounded font-sans text-sm bg-[#FFF9F3] border-2 border-[#A08670] text-[#443223] placeholder-[#A08670] focus:outline-none focus:border-[#443223]"
              />
              <Search className="w-4 h-4 text-[#72583E] absolute left-3 top-2.5" />
            </div>

            {/* Filters */}
            <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
              {/* Genre select */}
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono font-medium text-[#72583E] uppercase">Genre</span>
                <select
                  value={selectedGenre}
                  onChange={e => {
                    setSelectedGenre(e.target.value);
                    setCatPage(1);
                  }}
                  className="text-xs font-sans font-semibold bg-[#FFF9F3] border-2 border-[#A08670] text-[#443223] rounded px-3 py-1.5 outline-none focus:border-[#443223]"
                >
                  {genres.map(g => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </div>

              {/* Sort By */}
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono font-medium text-[#72583E] uppercase">Sort</span>
                <select
                  value={sortBy}
                  onChange={e => {
                    setSortBy(e.target.value as 'title' | 'year' | 'rating');
                    setCatPage(1);
                  }}
                  className="text-xs font-sans font-semibold bg-[#FFF9F3] border-2 border-[#A08670] text-[#443223] rounded px-3 py-1.5 outline-none focus:border-[#443223]"
                >
                  <option value="rating">Highest Rated</option>
                  <option value="year">Publication Year</option>
                  <option value="title">Title (A-Z)</option>
                </select>
              </div>
            </div>
          </div>

          {/* Horizontal Book-Spine Shelf Interaction */}
          {!catLoading && !catError && spineBooks.length > 0 && (
            <div className="catalog-card p-5 sm:p-6 bg-[#FCF8F2] border-2 border-[#443223] shadow-[4px_4px_0px_#443223]">
              <div className="flex items-center justify-between mb-4">
                <span className="font-mono text-[11px] uppercase tracking-wider text-[#755151] font-semibold">
                  On This Shelf · Click a Spine to Pull &amp; Inspect
                </span>
                <span className="font-mono text-[11px] text-[#72583E]">
                  Showing {books.length} of {catTotal} volumes
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-end">
                <div className="lg:col-span-7 flex flex-col items-center">
                  <div
                    className="w-full flex items-end justify-start sm:justify-center gap-1.5 sm:gap-2 px-2 pt-8 pb-0 overflow-x-auto select-none"
                    role="group"
                    aria-label="Library shelf spines"
                  >
                    {spineBooks.map((book, idx) => {
                      const isSelected = selectedSpineIndex === idx;
                      const spineColor = SPINE_PALETTE[idx % SPINE_PALETTE.length];
                      const height = 185 + (idx % 4) * 14;
                      return (
                        <button
                          key={book.id}
                          type="button"
                          onClick={() => {
                            soundEngine.playPageTurn();
                            setSelectedSpineIndex(idx);
                          }}
                          aria-pressed={isSelected}
                          aria-label={`Inspect ${book.title} by ${book.author}`}
                          className={`book-spine flex-shrink-0 w-9 sm:w-10 px-1 py-2.5 flex items-center justify-between text-[#FAF3E8] relative font-editorial transition-transform duration-200 cursor-pointer ${
                            isSelected ? 'active scale-105 -translate-y-2 ring-2 ring-[#E4A853]' : 'hover:-translate-y-1'
                          }`}
                          style={{ height: `${height}px`, backgroundColor: spineColor }}
                        >
                          <span className="w-full h-1 bg-[#DFC9AA]/55 mb-1.5 block" />
                          <span className="text-[12px] font-normal tracking-wide line-clamp-1 truncate">
                            {book.title}
                          </span>
                          <span className="font-mono text-[8px] text-[#DFC9AA] truncate opacity-85">
                            {book.author}
                          </span>
                          <span className="w-full h-1 bg-[#DFC9AA]/55 mt-1.5 block" />
                        </button>
                      );
                    })}
                  </div>
                  <div className="wooden-shelf w-full h-6 rounded-b-md" />
                </div>

                <div className="lg:col-span-5">
                  <AnimatePresence mode="wait">
                    {activeSpineBook && (
                      <motion.div
                        key={activeSpineBook.id}
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        transition={{ duration: 0.2 }}
                        className="p-4 rounded bg-[#FFF9F3] border-2 border-[#443223] shadow-[3px_3px_0px_#443223] flex gap-4 items-start"
                      >
                        <div className="w-20 sm:w-24 flex-shrink-0">
                          <BookCoverImage book={activeSpineBook} className="w-full" />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <span className="font-mono text-[10px] uppercase tracking-wider text-[#755151]">
                            {activeSpineBook.genres[0] || 'Literary Archive'}
                          </span>
                          <h3 className="font-editorial text-xl text-[#443223] leading-snug line-clamp-2">
                            {activeSpineBook.title}
                          </h3>
                          <p className="font-mono text-[11px] text-[#72583E] truncate">
                            {activeSpineBook.author} {activeSpineBook.publication_year ? `· ${activeSpineBook.publication_year}` : ''}
                          </p>
                          <p className="font-sans text-xs text-[#684F38] line-clamp-2 leading-relaxed">
                            {activeSpineBook.description || 'An archival volume in the Dead Poets Club stacks.'}
                          </p>
                          <button
                            type="button"
                            onClick={() => setSelectedBook(activeSpineBook)}
                            className="btn-primary text-xs py-1.5 px-3 mt-1"
                          >
                            Open Dossier →
                          </button>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </div>
          )}

          {/* Error Banner */}
          {catError && (
            <div className="p-4 rounded bg-[#FFF0F0] border-2 border-[#C97A7E] flex items-center justify-between gap-3 text-xs text-[#5C2328]">
              <span>{catError}</span>
              <button
                type="button"
                onClick={() => loadCataloguePage(catPage)}
                className="px-3 py-1 rounded bg-[#8B3A3E] text-[#FFF9F3] font-semibold cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {/* Book Grid */}
          {catLoading ? (
            <div className="catalog-card p-14 text-center bg-[#FCF8F2] border-2 border-[#443223]">
              <Loader2 className="w-8 h-8 text-[#755151] animate-spin mx-auto mb-3" />
              <p className="font-mono text-xs uppercase tracking-wider text-[#72583E]">
                Unpacking the Sanctuary Stacks...
              </p>
            </div>
          ) : books.length === 0 ? (
            <div className="catalog-card p-12 text-center bg-[#FCF8F2] border-2 border-dashed border-[#A08670]">
              <BookOpen className="w-12 h-12 text-[#A08670] mx-auto mb-3" />
              <h3 className="font-editorial text-2xl text-[#443223] mb-1">
                This book has wandered off.
              </h3>
              <p className="font-sans text-sm text-[#72583E] max-w-md mx-auto">
                Authors are notoriously difficult to keep in one place. Try another shelf, reset your filters, or search the global Open Library stacks.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 mt-5">
                <button
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedGenre('All');
                    setCatPage(1);
                  }}
                  className="btn-secondary text-xs"
                >
                  Reset Local Filters
                </button>
                {searchQuery.trim() && (
                  <button
                    onClick={() => handleTabChange('discovery', searchQuery.trim())}
                    className="btn-primary text-xs flex items-center gap-1.5"
                  >
                    <Compass className="w-3.5 h-3.5" />
                    <span>Search Wider Stacks for "{searchQuery.trim()}"</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
                {books.map(book => (
                  <BookCard
                    key={book.id}
                    book={book}
                    onSelect={setSelectedBook}
                  />
                ))}
              </div>

              {/* Catalogue Pagination */}
              {catTotalPages > 1 && (
                <div className="catalog-card p-4 bg-[#FCF8F2] border-2 border-[#443223] flex items-center justify-between">
                  <button
                    type="button"
                    disabled={catPage <= 1 || catLoading}
                    onClick={() => {
                      setCatPage(p => Math.max(1, p - 1));
                      window.scrollTo({ top: 180, behavior: 'smooth' });
                    }}
                    className="px-4 py-2 rounded bg-[#FFF9F3] hover:bg-[#DBC4A5] disabled:opacity-40 disabled:cursor-not-allowed border-2 border-[#443223] font-sans text-xs font-semibold text-[#443223] shadow-[2px_2px_0px_#443223] transition-all flex items-center gap-1.5 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Previous 24</span>
                  </button>

                  <span className="font-mono text-xs font-medium text-[#443223]">
                    Page {catPage} of {catTotalPages} ({catTotal} volumes)
                  </span>

                  <button
                    type="button"
                    disabled={catPage >= catTotalPages || catLoading}
                    onClick={() => {
                      setCatPage(p => Math.min(catTotalPages, p + 1));
                      window.scrollTo({ top: 180, behavior: 'smooth' });
                    }}
                    className="px-4 py-2 rounded bg-[#FFF9F3] hover:bg-[#DBC4A5] disabled:opacity-40 disabled:cursor-not-allowed border-2 border-[#443223] font-sans text-xs font-semibold text-[#443223] shadow-[2px_2px_0px_#443223] transition-all flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Next 24</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Tall Illustrated Vertical Genre Panels (Exclusively on Library Page) */}
          <section className="pt-8 border-t-2 border-dashed border-[#A08670]/70">
            <div className="pb-4 mb-6">
              <div className="flex items-center gap-2 mb-1">
                <span className="font-mono text-[11px] font-semibold text-[#755151] uppercase tracking-wider">
                  GENRE ARCHIVES · DISTINCT IDENTITIES
                </span>
                <span className="font-handwritten text-base text-[#755151] italic">
                  “Every genre carries its own soul”
                </span>
              </div>
              <h2 className="type-section-title text-[#443223]">
                Browse by Illustrated Chapter
              </h2>
              <p className="font-sans text-xs text-[#72583E] mt-1 max-w-2xl">
                Select a tall bookmark panel to filter the Sanctuary catalogue by genre.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3.5">
              {LIBRARY_GENRE_PANELS.map(g => {
                const ArtworkComponent = g.Artwork;
                const isSelected = selectedGenre.toLowerCase() === g.name.toLowerCase();
                return (
                  <button
                    key={g.name}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick();
                      setSelectedGenre(isSelected ? 'All' : g.name);
                      setCatPage(1);
                      window.scrollTo({ top: 120, behavior: 'smooth' });
                    }}
                    className={`group p-3.5 rounded-lg flex flex-col justify-between min-h-[300px] transition-all duration-300 hover:-translate-y-2 text-left border-2 border-[#2E2118] shadow-[3px_3px_0px_#2E2118] relative overflow-hidden cursor-pointer ${
                      isSelected ? 'ring-2 ring-[#E4A853] -translate-y-1' : ''
                    }`}
                    style={{
                      backgroundColor: g.bgColor,
                      backgroundImage: g.patternStyle,
                    }}
                  >
                    <div
                      className="w-full py-1 px-2 text-center rounded text-[10px] font-mono font-bold text-white uppercase tracking-wider shadow-sm"
                      style={{ backgroundColor: g.accentColor }}
                    >
                      {g.name}
                    </div>

                    <div className="py-2 text-center flex flex-col items-center flex-1 justify-center w-full">
                      <div className="my-2 group-hover:scale-105 transition-transform duration-300">
                        <ArtworkComponent className="w-20 h-20" />
                      </div>
                      <h3
                        className="font-editorial text-lg leading-tight mb-1 mt-1"
                        style={{ color: g.textColor }}
                      >
                        {g.name}
                      </h3>
                      <p className="font-editorial italic text-xs leading-snug opacity-90 px-1 text-[#2E2118]">
                        {g.quote}
                      </p>
                    </div>

                    <div className="pt-2 border-t border-dashed border-[#2E2118]/25 text-center mt-auto w-full">
                      <span className="font-mono text-[9px] text-[#2E2118]/75 block truncate">
                        {g.motif}
                      </span>
                      <span className="font-mono text-[10px] font-bold text-[#2E2118] block mt-1">
                        {isSelected ? 'Active Filter ✓' : 'Filter Stacks →'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        </>
      )}

      {/* Book Detail Modal */}
      {selectedBook && (
        <BookDetailModal
          book={selectedBook}
          isOpen={!!selectedBook}
          onClose={() => setSelectedBook(null)}
        />
      )}

      {/* External Book Detail Modal */}
      {selectedExternalBook && (
        <ExternalBookDetailModal
          book={selectedExternalBook}
          isOpen={!!selectedExternalBook}
          onClose={() => setSelectedExternalBook(null)}
        />
      )}
    </div>
  );
};
