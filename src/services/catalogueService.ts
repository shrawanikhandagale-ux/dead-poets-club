import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isUuid } from '../lib/safeStorage';
import { SEED_BOOKS } from '../data/seedBooks';
import { Book } from '../types/book';

export interface CatalogueQueryParams {
  page?: number;
  pageSize?: number;
  search?: string;
  genre?: string;
  sortBy?: 'rating' | 'year' | 'title';
}

export interface CataloguePageResult {
  books: Book[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  availableGenres: string[];
  source: 'supabase' | 'seed';
}

class CatalogueService {
  private workIdToLegacyMap = new Map<string, string>();
  private legacyToWorkIdMap = new Map<string, string>();

  public clearCache(): void {
    this.workIdToLegacyMap.clear();
    this.legacyToWorkIdMap.clear();
  }

  public getCachedLegacyCode(workId: string): string | undefined {
    return this.workIdToLegacyMap.get(workId);
  }

  public async getWorkUuidForBookId(bookId: string): Promise<string | null> {
    if (isUuid(bookId)) return bookId;

    if (this.legacyToWorkIdMap.has(bookId)) {
      return this.legacyToWorkIdMap.get(bookId)!;
    }

    if (isSupabaseConfigured && supabase) {
      try {
        const { data, error } = await supabase
          .from('works')
          .select('id, legacy_code')
          .eq('legacy_code', bookId)
          .maybeSingle();

        if (!error && data?.id) {
          this.legacyToWorkIdMap.set(bookId, data.id);
          this.workIdToLegacyMap.set(data.id, bookId);
          return data.id;
        }
      } catch (err) {
        console.warn(`Error resolving UUID for bookId "${bookId}":`, err);
      }
    }

    return null;
  }

  public async getLegacyCodeForWorkId(workId: string): Promise<string> {
    if (this.workIdToLegacyMap.has(workId)) {
      return this.workIdToLegacyMap.get(workId)!;
    }

    if (isSupabaseConfigured && supabase) {
      try {
        const { data, error } = await supabase
          .from('works')
          .select('id, legacy_code')
          .eq('id', workId)
          .maybeSingle();

        if (!error && data?.legacy_code) {
          this.workIdToLegacyMap.set(workId, data.legacy_code);
          this.legacyToWorkIdMap.set(data.legacy_code, workId);
          return data.legacy_code;
        }
      } catch (err) {
        console.warn(`Error resolving legacy code for workId "${workId}":`, err);
      }
    }

    return workId;
  }

  public async getBooks(): Promise<Book[]> {
    if (isSupabaseConfigured && supabase) {
      try {
        const { data, error } = await supabase
          .from('works')
          .select(`
            id,
            legacy_code,
            title,
            subtitle,
            description,
            first_published_year,
            benchmark_rating,
            benchmark_review_count,
            featured_quote_text,
            featured_quote_speaker,
            is_club_select,
            editions (
              id,
              publisher,
              isbn_13,
              isbn_10,
              language_code,
              page_count,
              cover_url,
              is_canonical_edition
            ),
            work_authors (
              role,
              display_order,
              author:authors (
                id,
                display_name
              )
            ),
            work_genres (
              genre:genres (
                name,
                slug
              )
            ),
            collection_works (
              position,
              collection:collections (
                slug,
                name
              )
            )
          `);

        if (!error && data && data.length > 0) {
          for (const w of data) {
            if (w.id && w.legacy_code) {
              this.workIdToLegacyMap.set(w.id, w.legacy_code);
              this.legacyToWorkIdMap.set(w.legacy_code, w.id);
            }
          }

          const mapped: Book[] = data.map((w: any) => {
            const canonicalEdition =
              (w.editions || []).find((e: any) => e.is_canonical_edition) ||
              w.editions?.[0];

            const sortedAuthors = (w.work_authors || [])
              .slice()
              .sort((a: any, b: any) => (a.display_order ?? 0) - (b.display_order ?? 0));
            const primaryAuthor = sortedAuthors[0];

            const genres = (w.work_genres || [])
              .map((wg: any) => wg.genre?.name)
              .filter(Boolean);

            const collections = (w.collection_works || [])
              .slice()
              .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0))
              .map((cw: any) => cw.collection?.slug)
              .filter(Boolean);

            return {
              id: w.legacy_code || w.id,
              title: w.title,
              subtitle: w.subtitle || undefined,
              author: primaryAuthor?.author?.display_name || 'Unknown Author',
              author_id: primaryAuthor?.author?.id,
              description: w.description || '',
              cover_url: canonicalEdition?.cover_url || '',
              publication_year: w.first_published_year || 0,
              publisher: canonicalEdition?.publisher || undefined,
              isbn: canonicalEdition?.isbn_13 || canonicalEdition?.isbn_10 || undefined,
              language: canonicalEdition?.language_code || 'en',
              genres,
              rating_avg: Number(w.benchmark_rating) || 0,
              rating_count: Number(w.benchmark_review_count) || 0,
              pages: canonicalEdition?.page_count || 320,
              quote: w.featured_quote_text
                ? {
                    text: w.featured_quote_text,
                    speaker: w.featured_quote_speaker || undefined,
                  }
                : undefined,
              featured: Boolean(w.is_club_select),
              homepage_collections: collections,
            };
          });

          // Sort canonical b1..b34 first in numeric order, then ingested works alphabetically
          mapped.sort((a, b) => {
            const aIsLegacy = /^b\d+$/.test(a.id);
            const bIsLegacy = /^b\d+$/.test(b.id);
            if (aIsLegacy && bIsLegacy) {
              return (parseInt(a.id.slice(1), 10) || 0) - (parseInt(b.id.slice(1), 10) || 0);
            }
            if (aIsLegacy) return -1;
            if (bIsLegacy) return 1;
            return a.title.localeCompare(b.title);
          });

          return mapped;
        }
      } catch (err) {
        console.warn('Supabase getBooks fallback:', err);
      }
    }
    return SEED_BOOKS;
  }

  private mapWorkRowToBook(w: any): Book {
    if (w.id && w.legacy_code) {
      this.workIdToLegacyMap.set(w.id, w.legacy_code);
      this.legacyToWorkIdMap.set(w.legacy_code, w.id);
    }

    const canonicalEdition =
      (w.editions || []).find((e: any) => e.is_canonical_edition) ||
      w.editions?.[0];

    const sortedAuthors = (w.work_authors || [])
      .slice()
      .sort((a: any, b: any) => (a.display_order ?? 0) - (b.display_order ?? 0));
    const primaryAuthor = sortedAuthors[0];

    const genres = (w.work_genres || [])
      .map((wg: any) => wg.genre?.name)
      .filter(Boolean);

    const collections = (w.collection_works || [])
      .slice()
      .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0))
      .map((cw: any) => cw.collection?.slug)
      .filter(Boolean);

    return {
      id: w.legacy_code || w.id,
      title: w.title,
      subtitle: w.subtitle || undefined,
      author: primaryAuthor?.author?.display_name || 'Unknown Author',
      author_id: primaryAuthor?.author?.id,
      description: w.description || '',
      cover_url: canonicalEdition?.cover_url || '',
      publication_year: w.first_published_year || 0,
      publisher: canonicalEdition?.publisher || undefined,
      isbn: canonicalEdition?.isbn_13 || canonicalEdition?.isbn_10 || undefined,
      language: canonicalEdition?.language_code || 'en',
      genres,
      rating_avg: Number(w.benchmark_rating) || 0,
      rating_count: Number(w.benchmark_review_count) || 0,
      pages: canonicalEdition?.page_count || 320,
      quote: w.featured_quote_text
        ? {
            text: w.featured_quote_text,
            speaker: w.featured_quote_speaker || undefined,
          }
        : undefined,
      featured: Boolean(w.is_club_select),
      homepage_collections: collections,
    };
  }

  public async getBooksPaginated(params: CatalogueQueryParams = {}): Promise<CataloguePageResult> {
    const page = Math.max(1, params.page || 1);
    const pageSize = Math.min(48, Math.max(1, params.pageSize || 24));
    const search = (params.search || '').trim();
    const genre = (params.genre || 'All').trim();
    const sortBy = params.sortBy || 'rating';

    if (isSupabaseConfigured && supabase) {
      try {
        // Fetch available genres
        const { data: genreRows } = await supabase
          .from('genres')
          .select('name')
          .order('name', { ascending: true });
        const availableGenres = ['All', ...(genreRows || []).map((g: any) => g.name)];

        const genreJoin =
          genre !== 'All'
            ? `work_genres!inner ( genre:genres!inner ( name, slug ) )`
            : `work_genres ( genre:genres ( name, slug ) )`;

        let query = supabase
          .from('works')
          .select(
            `
            id,
            legacy_code,
            title,
            subtitle,
            description,
            first_published_year,
            benchmark_rating,
            benchmark_review_count,
            featured_quote_text,
            featured_quote_speaker,
            is_club_select,
            editions (
              id,
              publisher,
              isbn_13,
              isbn_10,
              language_code,
              page_count,
              cover_url,
              is_canonical_edition
            ),
            work_authors (
              role,
              display_order,
              author:authors (
                id,
                display_name
              )
            ),
            ${genreJoin},
            collection_works (
              position,
              collection:collections (
                slug,
                name
              )
            )
          `,
            { count: 'exact' }
          );

        if (genre !== 'All') {
          query = query.ilike('work_genres.genre.name', genre);
        }

        if (search) {
          const escaped = search.replace(/[%_]/g, '');
          query = query.or(`title.ilike.%${escaped}%,description.ilike.%${escaped}%`);
        }

        if (sortBy === 'rating') {
          query = query.order('benchmark_rating', { ascending: false }).order('title', { ascending: true });
        } else if (sortBy === 'year') {
          query = query.order('first_published_year', { ascending: true, nullsFirst: false });
        } else {
          query = query.order('title', { ascending: true });
        }

        const from = (page - 1) * pageSize;
        const to = from + pageSize - 1;
        const { data, count, error } = await query.range(from, to);

        if (!error && data) {
          const total = count ?? data.length;
          // If search returned 0 on title/description, also check author display_name
          if (search && total === 0 && genre === 'All') {
            const allBooks = await this.getBooks();
            const q = search.toLowerCase();
            const matched = allBooks
              .filter(
                b =>
                  b.title.toLowerCase().includes(q) ||
                  b.author.toLowerCase().includes(q) ||
                  b.description.toLowerCase().includes(q) ||
                  (b.isbn && b.isbn.toLowerCase().includes(q))
              )
              .sort((a, b) => {
                if (sortBy === 'rating') return b.rating_avg - a.rating_avg;
                if (sortBy === 'year') return a.publication_year - b.publication_year;
                return a.title.localeCompare(b.title);
              });
            return {
              books: matched.slice(from, to + 1),
              total: matched.length,
              page,
              pageSize,
              totalPages: Math.max(1, Math.ceil(matched.length / pageSize)),
              availableGenres,
              source: 'supabase',
            };
          }

          return {
            books: data.map((w: any) => this.mapWorkRowToBook(w)),
            total,
            page,
            pageSize,
            totalPages: Math.max(1, Math.ceil(total / pageSize)),
            availableGenres,
            source: 'supabase',
          };
        }
      } catch (err) {
        console.warn('Supabase getBooksPaginated fallback:', err);
      }
    }

    // Seed fallback pagination
    const q = search.toLowerCase();
    const genreSet = new Set<string>();
    SEED_BOOKS.forEach(b => b.genres.forEach(g => genreSet.add(g)));
    const availableGenres = ['All', ...Array.from(genreSet).sort()];

    const filtered = SEED_BOOKS.filter(book => {
      const matchesSearch =
        !q ||
        book.title.toLowerCase().includes(q) ||
        book.author.toLowerCase().includes(q) ||
        book.description.toLowerCase().includes(q) ||
        (book.isbn && book.isbn.toLowerCase().includes(q));
      const matchesGenre =
        genre === 'All' || book.genres.some(g => g.toLowerCase().includes(genre.toLowerCase()));
      return matchesSearch && matchesGenre;
    }).sort((a, b) => {
      if (sortBy === 'rating') return b.rating_avg - a.rating_avg;
      if (sortBy === 'year') return a.publication_year - b.publication_year;
      return a.title.localeCompare(b.title);
    });

    const from = (page - 1) * pageSize;
    return {
      books: filtered.slice(from, from + pageSize),
      total: filtered.length,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(filtered.length / pageSize)),
      availableGenres,
      source: 'seed',
    };
  }

  public async getBookById(id: string): Promise<Book | null> {
    const books = await this.getBooks();
    return books.find(b => b.id === id) || null;
  }
}

export const catalogueService = new CatalogueService();
