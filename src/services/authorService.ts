import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isUuid } from '../lib/safeStorage';
import { SEED_BOOKS } from '../data/seedBooks';
import { Book } from '../types/book';
import {
  AuthorFlashcard,
  AuthorProfileBundle,
  AuthorQuote,
  AuthorRecord,
} from '../types/author';

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface CacheEntry<T> {
  timestamp: number;
  data: T;
}

function mapAuthorRow(row: any): AuthorRecord {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    sortName: row.sort_name || row.display_name,
    nationality: row.nationality || undefined,
    birthYear: typeof row.birth_year === 'number' ? row.birth_year : undefined,
    deathYear: typeof row.death_year === 'number' ? row.death_year : undefined,
    biography: row.biography || '',
    portraitUrl: row.portrait_url || undefined,
  };
}

function mapWorkToBook(w: any): Book {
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
  };
}

class AuthorService {
  private listCache: CacheEntry<AuthorRecord[]> | null = null;
  private bundleCache = new Map<string, CacheEntry<AuthorProfileBundle>>();

  public clearCache(): void {
    this.listCache = null;
    this.bundleCache.clear();
  }

  public async getAuthorsList(): Promise<AuthorRecord[]> {
    if (this.listCache && Date.now() - this.listCache.timestamp < CACHE_TTL_MS) {
      return this.listCache.data;
    }

    if (isSupabaseConfigured && supabase) {
      const { data, error } = await supabase
        .from('authors')
        .select('id, slug, display_name, sort_name, nationality, birth_year, death_year, biography, portrait_url, enrichment_status')
        .order('sort_name', { ascending: true });

      if (error) {
        throw new Error(`Failed to load authors directory: ${error.message}`);
      }

      if (data && data.length > 0) {
        // Deduplicate directory entries by normalized display_name, preferring canonical/earliest records
        const byName = new Map<string, AuthorRecord>();
        for (const row of data) {
          const mapped = mapAuthorRow(row);
          const key = mapped.displayName.trim().toLowerCase();
          const existing = byName.get(key);
          if (!existing || (row.enrichment_status === 'canonical' && !existing.biography)) {
            byName.set(key, mapped);
          }
        }
        const deduped = Array.from(byName.values());
        this.listCache = { timestamp: Date.now(), data: deduped };
        return deduped;
      }
    }

    // Offline/seed fallback derived from SEED_BOOKS
    const byAuthor = new Map<string, AuthorRecord>();
    for (const b of SEED_BOOKS) {
      const slug = b.author.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (!byAuthor.has(slug)) {
        byAuthor.set(slug, {
          id: `seed_author_${slug}`,
          slug,
          displayName: b.author,
          sortName: b.author,
          biography: '',
        });
      }
    }
    const list = Array.from(byAuthor.values()).sort((a, b) => a.displayName.localeCompare(b.displayName));
    this.listCache = { timestamp: Date.now(), data: list };
    return list;
  }

  public async getAuthorProfile(slugOrIdOrName: string): Promise<AuthorProfileBundle | null> {
    const raw = decodeURIComponent(slugOrIdOrName || '').trim();
    if (!raw) return null;

    const cacheKey = raw.toLowerCase();
    const cached = this.bundleCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.data;
    }

    if (isSupabaseConfigured && supabase) {
      const baseSelect =
        'id, slug, display_name, sort_name, nationality, birth_year, death_year, biography, portrait_url';

      let authorRow: any = null;
      if (isUuid(raw)) {
        const { data, error } = await supabase
          .from('authors')
          .select(baseSelect)
          .eq('id', raw)
          .maybeSingle();
        if (error) throw new Error(`Failed to load author: ${error.message}`);
        authorRow = data;
      } else {
        // Try exact slug match first, then display_name match
        const { data: bySlug, error: slugErr } = await supabase
          .from('authors')
          .select(baseSelect)
          .ilike('slug', raw)
          .maybeSingle();
        if (slugErr) throw new Error(`Failed to load author: ${slugErr.message}`);
        authorRow = bySlug;

        if (!authorRow) {
          const { data: byName, error: nameErr } = await supabase
            .from('authors')
            .select(baseSelect)
            .ilike('display_name', raw)
            .limit(1)
            .maybeSingle();
          if (nameErr) throw new Error(`Failed to load author: ${nameErr.message}`);
          authorRow = byName;
        }

        if (!authorRow) {
          // Check author_aliases so legacy/merged slugs and name variants continue resolving
          const { data: aliasMatch } = await supabase
            .from('author_aliases')
            .select('author_id')
            .ilike('alias_name', raw)
            .limit(1)
            .maybeSingle();

          if (aliasMatch?.author_id) {
            const { data: aliasedAuthor } = await supabase
              .from('authors')
              .select(baseSelect)
              .eq('id', aliasMatch.author_id)
              .maybeSingle();
            authorRow = aliasedAuthor;
          }
        }

        if (!authorRow) {
          const escaped = raw.replace(/[%_]/g, '');
          const { data: byPartial } = await supabase
            .from('authors')
            .select(baseSelect)
            .ilike('display_name', `%${escaped}%`)
            .limit(1)
            .maybeSingle();
          authorRow = byPartial;
        }
      }

      if (!authorRow) return null;
      const author = mapAuthorRow(authorRow);

      // Collect all author IDs sharing the same display_name (e.g. canonical seed + ingested record)
      const { data: siblingAuthors } = await supabase
        .from('authors')
        .select('id, biography, portrait_url, nationality, birth_year, death_year')
        .ilike('display_name', author.displayName);

      const authorIds = Array.from(
        new Set([author.id, ...((siblingAuthors || []) as any[]).map(a => a.id)])
      );
      for (const sib of (siblingAuthors || []) as any[]) {
        if (!author.biography && sib.biography) author.biography = sib.biography;
        if (!author.portraitUrl && sib.portrait_url) author.portraitUrl = sib.portrait_url;
        if (!author.nationality && sib.nationality) author.nationality = sib.nationality;
        if (!author.birthYear && typeof sib.birth_year === 'number') author.birthYear = sib.birth_year;
        if (!author.deathYear && typeof sib.death_year === 'number') author.deathYear = sib.death_year;
      }

      // Fetch author's works via work_authors
      const { data: workLinks, error: worksErr } = await supabase
        .from('work_authors')
        .select(`
          work_id,
          work:works (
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
            )
          )
        `)
        .in('author_id', authorIds);

      if (worksErr) {
        throw new Error(`Failed to load author works: ${worksErr.message}`);
      }

      const workUuids: string[] = [];
      const workTitleByUuid = new Map<string, string>();
      const works: Book[] = [];
      const seenWorkIds = new Set<string>();

      for (const link of (workLinks || []) as any[]) {
        const w = link.work;
        if (!w || seenWorkIds.has(w.id)) continue;
        seenWorkIds.add(w.id);
        workUuids.push(w.id);
        workTitleByUuid.set(w.id, w.title);
        works.push(mapWorkToBook(w));
      }

      works.sort((a, b) => (a.publication_year || 9999) - (b.publication_year || 9999));

      // Fetch quotes from public.quotes (author_id OR work_id) + verified work featured quotes
      const quotes: AuthorQuote[] = [];
      const seenQuoteTexts = new Set<string>();

      try {
        const authorIdFilter =
          authorIds.length > 1
            ? `author_id.in.(${authorIds.join(',')})`
            : `author_id.eq.${author.id}`;
        const quoteFilter =
          workUuids.length > 0
            ? `${authorIdFilter},work_id.in.(${workUuids.join(',')})`
            : authorIdFilter;

        const { data: quoteRows } = await supabase
          .from('quotes')
          .select('id, work_id, author_id, quote_text, speaker, source_attribution')
          .or(quoteFilter);

        for (const q of (quoteRows || []) as any[]) {
          const normText = q.quote_text.trim().toLowerCase();
          if (seenQuoteTexts.has(normText)) continue;
          seenQuoteTexts.add(normText);
          quotes.push({
            id: q.id,
            workId: q.work_id || undefined,
            workTitle: q.work_id ? workTitleByUuid.get(q.work_id) : undefined,
            authorId: q.author_id || undefined,
            quoteText: q.quote_text,
            speaker: q.speaker || undefined,
            sourceAttribution: q.source_attribution || 'DPC Literary Archive',
          });
        }
      } catch {
        // Non-fatal if quotes query is unavailable
      }

      // Include verified featured_quote_text already stored on the work record
      for (const w of works) {
        if (w.quote?.text) {
          const normText = w.quote.text.trim().toLowerCase();
          if (!seenQuoteTexts.has(normText)) {
            seenQuoteTexts.add(normText);
            quotes.push({
              id: `work_quote_${w.id}`,
              workId: w.id,
              workTitle: w.title,
              authorId: author.id,
              quoteText: w.quote.text,
              speaker: w.quote.speaker,
              sourceAttribution: `${w.title}${w.publication_year ? ` (${w.publication_year})` : ''}`,
            });
          }
        }
      }

      // Fetch flashcards associated with the author's works (authenticated RLS-respecting)
      const flashcards: AuthorFlashcard[] = [];
      if (workUuids.length > 0) {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          if (sessionData?.session) {
            const { data: flashcardRows, error: fcErr } = await supabase
              .from('flashcards')
              .select('id, user_id, work_id, front_prompt, back_note, tags, is_public')
              .in('work_id', workUuids);

            if (!fcErr && flashcardRows) {
              for (const fc of flashcardRows as any[]) {
                flashcards.push({
                  id: fc.id,
                  userId: fc.user_id,
                  workId: fc.work_id || undefined,
                  workTitle: fc.work_id ? workTitleByUuid.get(fc.work_id) : undefined,
                  frontPrompt: fc.front_prompt,
                  backNote: fc.back_note,
                  tags: fc.tags || [],
                  isPublic: Boolean(fc.is_public),
                });
              }
            }
          }
        } catch {
          // Graceful empty state for unauthenticated guests or unavailable flashcards
        }
      }

      const bundle: AuthorProfileBundle = { author, works, quotes, flashcards };
      this.bundleCache.set(cacheKey, { timestamp: Date.now(), data: bundle });
      this.bundleCache.set(author.slug.toLowerCase(), { timestamp: Date.now(), data: bundle });
      return bundle;
    }

    // Seed fallback
    const matchedBooks = SEED_BOOKS.filter(
      b =>
        b.author.toLowerCase() === raw.toLowerCase() ||
        b.author.toLowerCase().includes(raw.toLowerCase()) ||
        b.author.toLowerCase().replace(/[^a-z0-9]+/g, '-') === raw.toLowerCase()
    );
    if (matchedBooks.length === 0) return null;

    const primaryName = matchedBooks[0].author;
    const slug = primaryName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const quotes: AuthorQuote[] = matchedBooks
      .filter(b => b.quote?.text)
      .map(b => ({
        id: `work_quote_${b.id}`,
        workId: b.id,
        workTitle: b.title,
        quoteText: b.quote!.text,
        speaker: b.quote!.speaker,
        sourceAttribution: `${b.title} (${b.publication_year})`,
      }));

    return {
      author: {
        id: `seed_author_${slug}`,
        slug,
        displayName: primaryName,
        sortName: primaryName,
        biography: '',
      },
      works: matchedBooks,
      quotes,
      flashcards: [],
    };
  }
}

export const authorService = new AuthorService();
