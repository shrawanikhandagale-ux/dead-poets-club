import {
  ExternalBookResult,
  ExternalBookAuthor,
  ExternalSearchParams,
  ExternalSearchResponse,
} from '../types/catalogue';

const OPEN_LIBRARY_SEARCH_URL = 'https://openlibrary.org/search.json';
const OPEN_LIBRARY_BASE_URL = 'https://openlibrary.org';
const OPEN_LIBRARY_COVER_BASE = 'https://covers.openlibrary.org/b';
const DEFAULT_LIMIT = 24;
const CACHE_TTL_MS = 1000 * 60 * 10; // 10 minutes cache

interface CacheEntry {
  timestamp: number;
  data: ExternalSearchResponse;
}

export class OpenLibraryService {
  private cache = new Map<string, CacheEntry>();

  /**
   * Normalizes a raw Open Library document into a type-safe ExternalBookResult
   */
  public normalizeDoc(doc: any): ExternalBookResult | null {
    if (!doc || typeof doc !== 'object') return null;

    const rawKey: string = String(doc.key || '').trim();
    if (!rawKey) return null;

    // Normalize work ID (e.g. "/works/OL4321141W" -> "OL4321141W")
    const workId = rawKey.replace(/^\/works\//, '');
    const workKey = rawKey.startsWith('/') ? rawKey : `/works/${rawKey}`;

    const title: string = String(doc.title || 'Untitled Volume').trim();
    const subtitle: string | undefined = doc.subtitle ? String(doc.subtitle).trim() : undefined;

    // Authors mapping
    const authorNames: string[] = Array.isArray(doc.author_name)
      ? doc.author_name.map((n: any) => String(n).trim()).filter(Boolean)
      : doc.author_name
      ? [String(doc.author_name).trim()]
      : [];

    const authorKeys: string[] = Array.isArray(doc.author_key)
      ? doc.author_key.map((k: any) => String(k).trim()).filter(Boolean)
      : doc.author_key
      ? [String(doc.author_key).trim()]
      : [];

    const authors = authorNames.length > 0
      ? authorNames.map((name, idx) => ({
          name,
          id: authorKeys[idx] || undefined,
        }))
      : [{ name: 'Unknown Author' }];

    // First publish year
    let firstPublishYear: number | undefined;
    if (typeof doc.first_publish_year === 'number' && Number.isFinite(doc.first_publish_year)) {
      firstPublishYear = doc.first_publish_year;
    } else if (doc.first_publish_year) {
      const parsed = parseInt(String(doc.first_publish_year), 10);
      if (!Number.isNaN(parsed)) firstPublishYear = parsed;
    }

    // ISBNs
    const isbnList: string[] = Array.isArray(doc.isbn)
      ? doc.isbn.map((i: any) => String(i).replace(/[^0-9X]/gi, '').trim()).filter(Boolean)
      : [];

    // Find primary ISBN (prefer 13-digit ISBN, then 10-digit)
    const primaryIsbn =
      isbnList.find(i => i.length === 13) ||
      isbnList.find(i => i.length === 10) ||
      isbnList[0] ||
      undefined;

    // Edition count
    const editionCount =
      typeof doc.edition_count === 'number' && doc.edition_count > 0
        ? doc.edition_count
        : undefined;

    // Languages
    const languages: string[] | undefined = Array.isArray(doc.language)
      ? Array.from(new Set<string>(doc.language.map((l: any) => String(l).trim()).filter(Boolean))).slice(0, 5)
      : undefined;

    // Subjects
    const subjects: string[] | undefined = Array.isArray(doc.subject)
      ? Array.from(
          new Set<string>(
            doc.subject
              .map((s: any) => String(s).trim())
              .filter((s: string) => s.length > 0 && !s.startsWith('collectionid:') && !s.startsWith('nyt:'))
          )
        ).slice(0, 8)
      : undefined;

    // Cover handling
    const coverId =
      typeof doc.cover_i === 'number' && doc.cover_i > 0 ? doc.cover_i : undefined;

    let coverUrl: string | undefined;
    if (coverId) {
      coverUrl = `${OPEN_LIBRARY_COVER_BASE}/id/${coverId}-L.jpg`;
    } else if (primaryIsbn) {
      coverUrl = `${OPEN_LIBRARY_COVER_BASE}/isbn/${primaryIsbn}-L.jpg`;
    }

    return {
      sourceId: 'open_library',
      sourceName: 'Internet Archive Open Library',
      sourceAttribution: 'Metadata provided by the Internet Archive Open Library (Open Data under CC0 / ODbL)',
      workId,
      workKey,
      title,
      subtitle,
      authors,
      firstPublishYear,
      isbn: isbnList.length > 0 ? isbnList.slice(0, 20) : undefined,
      primaryIsbn,
      editionCount,
      languages,
      subjects,
      coverId,
      coverUrl,
      openLibraryUrl: `${OPEN_LIBRARY_BASE_URL}${workKey}`,
    };
  }

  /**
   * Search Open Library catalog by query, title, or author with pagination
   */
  public async searchBooks(
    params: ExternalSearchParams,
    signal?: AbortSignal
  ): Promise<ExternalSearchResponse> {
    const rawQuery = (params.query || '').trim();
    const rawTitle = (params.title || '').trim();
    const rawAuthor = (params.author || '').trim();
    const searchType = params.searchType || 'all';

    // Disallow completely blank queries to prevent spamming Open Library with global dump requests
    if (!rawQuery && !rawTitle && !rawAuthor) {
      return {
        query: '',
        totalFound: 0,
        page: 1,
        limit: params.limit || DEFAULT_LIMIT,
        totalPages: 0,
        results: [],
      };
    }

    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || DEFAULT_LIMIT));

    // Construct deterministic cache key
    const cacheKey = `${searchType}:${rawQuery}:${rawTitle}:${rawAuthor}:${page}:${limit}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.data;
    }

    const urlParams = new URLSearchParams();
    if (searchType === 'title' && (rawTitle || rawQuery)) {
      urlParams.set('title', rawTitle || rawQuery);
    } else if (searchType === 'author' && (rawAuthor || rawQuery)) {
      urlParams.set('author', rawAuthor || rawQuery);
    } else {
      if (rawQuery) urlParams.set('q', rawQuery);
      if (rawTitle) urlParams.set('title', rawTitle);
      if (rawAuthor) urlParams.set('author', rawAuthor);
    }

    urlParams.set('page', String(page));
    urlParams.set('limit', String(limit));
    // Request only necessary fields to reduce payload size and server load
    urlParams.set(
      'fields',
      'key,title,subtitle,author_name,author_key,first_publish_year,isbn,edition_count,language,subject,cover_i'
    );

    const targetUrl = `${OPEN_LIBRARY_SEARCH_URL}?${urlParams.toString()}`;

    try {
      const response = await fetch(targetUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
        },
        signal,
      });

      if (response.status === 429) {
        throw new Error(
          'Open Library archives are currently experiencing heavy traffic (Rate limit 429). Please wait a moment before trying again.'
        );
      }

      if (!response.ok) {
        throw new Error(
          `Open Library archive error: HTTP ${response.status} (${response.statusText || 'Request failed'})`
        );
      }

      const payload = await response.json();
      if (!payload || typeof payload !== 'object' || !Array.isArray(payload.docs)) {
        throw new Error('Malformed or unreadable response received from Open Library archive.');
      }

      const totalFound = Number(payload.numFound ?? payload.num_found ?? 0);
      const totalPages = Math.ceil(totalFound / limit);

      const results: ExternalBookResult[] = [];
      for (const doc of payload.docs) {
        const normalized = this.normalizeDoc(doc);
        if (normalized) {
          results.push(normalized);
        }
      }

      const searchResponse: ExternalSearchResponse = {
        query: rawQuery || rawTitle || rawAuthor,
        totalFound,
        page,
        limit,
        totalPages,
        results,
      };

      // Store in memory cache
      this.cache.set(cacheKey, {
        timestamp: Date.now(),
        data: searchResponse,
      });

      return searchResponse;
    } catch (err: any) {
      if (err.name === 'AbortError') {
        throw err;
      }
      if (err.message && err.message.includes('Open Library')) {
        throw err;
      }
      throw new Error(
        `Unable to reach Open Library archives. Please verify your connection or retry shortly. (${err?.message || 'Network error'})`
      );
    }
  }

  /**
   * Clears in-memory search cache
   */
  public clearCache(): void {
    this.cache.clear();
  }
}

export const openLibraryService = new OpenLibraryService();

// ==============================================================================
// PROJECT GUTENBERG SERVICE (via Gutendex Open API)
// ==============================================================================

const GUTENDEX_BASE_URL = 'https://gutendex.com/books';

export class GutenbergService {
  private cache = new Map<string, { timestamp: number; data: ExternalSearchResponse }>();

  public normalizeBook(book: any): ExternalBookResult | null {
    if (!book || typeof book !== 'object') return null;

    const id = String(book.id || '').trim();
    if (!id) return null;

    const workId = `pg_${id}`;
    const workKey = `/gutenberg/${id}`;
    const title = String(book.title || 'Untitled Volume').trim();

    // Map authors
    const authors: ExternalBookAuthor[] = (book.authors || []).map((a: any) => {
      let displayName = String(a.name || 'Unknown Author').trim();
      // Gutenberg formats names as "Last, First (Birth-Death)" or "Last, First"
      if (displayName.includes(',')) {
        const parts = displayName.split(',').map((p: string) => p.trim());
        if (parts.length === 2) {
          displayName = `${parts[1]} ${parts[0]}`;
        }
      }
      return {
        name: displayName,
        birthYear: a.birth_year ? parseInt(String(a.birth_year), 10) : undefined,
        deathYear: a.death_year ? parseInt(String(a.death_year), 10) : undefined,
      };
    });

    if (authors.length === 0) {
      authors.push({ name: 'Unknown Author' });
    }

    // Cover image
    const formats = book.formats || {};
    const coverUrl = formats['image/jpeg'] || formats['image/png'] || undefined;

    // Subjects and Bookshelves
    const subjects: string[] = [
      ...(Array.isArray(book.subjects) ? book.subjects : []),
      ...(Array.isArray(book.bookshelves) ? book.bookshelves : []),
    ]
      .map(s => String(s).trim())
      .filter(s => s.length > 0)
      .slice(0, 10);

    const downloadUrl = formats['text/html'] || formats['application/epub+zip'] || formats['text/plain; charset=utf-8'];

    return {
      sourceId: 'gutenberg',
      sourceName: 'Project Gutenberg',
      sourceAttribution: 'Public-domain literary works transcribed by Project Gutenberg.',
      workId,
      workKey,
      title,
      authors,
      languages: Array.isArray(book.languages) ? book.languages : ['en'],
      subjects,
      coverUrl,
      sourceUrl: `https://www.gutenberg.org/ebooks/${id}`,
      downloadUrl,
    };
  }

  public async searchBooks(
    params: ExternalSearchParams,
    signal?: AbortSignal
  ): Promise<ExternalSearchResponse> {
    const rawQuery = (params.query || params.title || params.author || '').trim();
    if (!rawQuery) {
      return { query: '', totalFound: 0, page: 1, limit: 20, totalPages: 0, results: [] };
    }

    const page = Math.max(1, params.page || 1);
    const cacheKey = `${rawQuery.toLowerCase()}::${page}`;
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
      return cached.data;
    }

    // Prepare search term: simplify long punctuation or special characters
    const cleanSearch = rawQuery.replace(/[—–"']/g, ' ').replace(/\s+/g, ' ').trim();

    const urlParams = new URLSearchParams();
    urlParams.set('search', cleanSearch);
    if (page > 1) {
      urlParams.set('page', String(page));
    }

    const targetUrl = `${GUTENDEX_BASE_URL}/?${urlParams.toString()}`;

    // Gutenberg retry helper (tries once with backoff if network error or 5xx)
    const executeFetch = async (currentSignal?: AbortSignal): Promise<Response> => {
      return fetch(targetUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'DeadPoetsClub/1.0 (literary-archive-research; mailto:contact@deadpoets.club)',
          Accept: 'application/json',
          'Accept-Encoding': 'gzip, deflate, br',
        },
        signal: currentSignal,
      });
    };

    let response: Response;
    try {
      response = await executeFetch(signal);
    } catch (err: any) {
      // If caller aborted or timed out, do not retry
      if (err.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      // Retry once on transient network drop
      try {
        await new Promise(r => setTimeout(r, 400));
        response = await executeFetch(signal);
      } catch (retryErr) {
        throw err; // rethrow original error
      }
    }

    if (!response.ok) {
      throw new Error(`Project Gutenberg / Gutendex HTTP ${response.status}: ${response.statusText}`);
    }

    const payload: any = await response.json();
    const totalFound = Number(payload.count || 0);
    const results: ExternalBookResult[] = (payload.results || [])
      .map((b: any) => this.normalizeBook(b))
      .filter((r: ExternalBookResult | null): r is ExternalBookResult => r !== null);

    const data: ExternalSearchResponse = {
      query: rawQuery,
      totalFound,
      page,
      limit: results.length,
      totalPages: Math.ceil(totalFound / 32),
      results,
    };

    this.cache.set(cacheKey, {
      timestamp: Date.now(),
      data,
    });

    return data;
  }

  public async getBook(id: number | string): Promise<ExternalBookResult | null> {
    const cleanId = String(id).replace(/^pg_/, '');
    const url = `${GUTENDEX_BASE_URL}/${cleanId}`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'DeadPoetsClub/1.0 (literary-archive-research; mailto:contact@deadpoets.club)',
        Accept: 'application/json',
      },
    });

    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Project Gutenberg HTTP ${response.status}`);
    }

    const data: any = await response.json();
    return this.normalizeBook(data);
  }
}

export const gutenbergService = new GutenbergService();

// ==============================================================================
// WIKIDATA SERVICE (Author & Work Enrichment via MediaWiki API)
// ==============================================================================

const WIKIDATA_API_URL = 'https://www.wikidata.org/w/api.php';

export class WikidataService {
  public async searchEntities(
    query: string,
    limit: number = 5
  ): Promise<Array<{ id: string; label: string; description?: string; uri: string }>> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const urlParams = new URLSearchParams({
      action: 'wbsearchentities',
      search: trimmed,
      language: 'en',
      type: 'item',
      limit: String(limit),
      format: 'json',
    });

    const response = await fetch(`${WIKIDATA_API_URL}?${urlParams.toString()}`, {
      headers: {
        'User-Agent': 'DeadPoetsClub/1.0 (literary-archive-research; mailto:contact@deadpoets.club)',
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error(`Wikidata HTTP ${response.status}: ${response.statusText}`);
    }

    const data: any = await response.json();
    return (data.search || []).map((s: any) => ({
      id: s.id,
      label: s.label,
      description: s.description,
      uri: s.concepturi || `http://www.wikidata.org/entity/${s.id}`,
    }));
  }

  public async getEntityData(qid: string): Promise<any | null> {
    const cleanQid = qid.trim();
    const url = `https://www.wikidata.org/wiki/Special:EntityData/${cleanQid}.json`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'DeadPoetsClub/1.0 (literary-archive-research; mailto:contact@deadpoets.club)',
        Accept: 'application/json',
      },
    });

    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Wikidata EntityData HTTP ${response.status}`);

    const data: any = await response.json();
    return data.entities?.[cleanQid] || null;
  }

  public async searchBooks(
    params: ExternalSearchParams,
    signal?: AbortSignal
  ): Promise<ExternalSearchResponse> {
    const rawQuery = (params.query || params.title || params.author || '').trim();
    if (!rawQuery) {
      return { query: '', totalFound: 0, page: 1, limit: 10, totalPages: 0, results: [] };
    }

    try {
      const entities = await this.searchEntities(rawQuery, Math.min(20, params.limit || 10));
      const results: ExternalBookResult[] = entities
        .filter((e: any) => {
          const desc = String(e.description || '').toLowerCase();
          if (
            desc.includes('disambiguation') ||
            desc.includes('wikimedia category') ||
            desc.includes('family name') ||
            desc.includes('given name')
          ) {
            return false;
          }
          return true;
        })
        .map((e: any) => this.normalizeEntity(e))
        .filter((r: ExternalBookResult | null): r is ExternalBookResult => r !== null);

      return {
        query: rawQuery,
        totalFound: results.length,
        page: params.page || 1,
        limit: params.limit || 10,
        totalPages: 1,
        results,
      };
    } catch {
      return { query: rawQuery, totalFound: 0, page: 1, limit: 10, totalPages: 0, results: [] };
    }
  }

  public normalizeEntity(entity: any): ExternalBookResult | null {
    if (!entity || !entity.id || !entity.label) return null;
    const cleanId = String(entity.id).trim();
    const title = String(entity.label).trim();
    const desc = String(entity.description || '').trim();

    // Extract author if mentioned in description ("by ...")
    let author = 'Unknown Author';
    const byMatch = desc.match(/(?:by|written by)\s+([^,.;]+)/i);
    if (byMatch) {
      author = byMatch[1].trim();
    }

    // Extract year if present in description (e.g. 1935)
    let firstPublishYear: number | undefined;
    const yearMatch = desc.match(/\b(1[4-9]\d{2}|20\d{2})\b/);
    if (yearMatch) {
      firstPublishYear = parseInt(yearMatch[1], 10);
    }

    return {
      sourceId: 'wikidata',
      sourceName: 'Wikidata',
      sourceAttribution: 'Structured cultural metadata from Wikidata (CC0)',
      workId: `wd_${cleanId}`,
      workKey: `/wikidata/${cleanId}`,
      title,
      subtitle: desc || undefined,
      authors: [{ name: author }],
      firstPublishYear,
      sourceUrl: entity.uri || `https://www.wikidata.org/wiki/${cleanId}`,
    };
  }
}

export const wikidataService = new WikidataService();

// ==============================================================================
// GOOGLE BOOKS SERVICE (with quota, normalization & credential diagnostics)
// ==============================================================================

export class GoogleBooksService {
  private apiKey: string | null = null;

  private readEnvKey(): string | null {
    const procKey = typeof process !== 'undefined' ? process.env?.GOOGLE_BOOKS_API_KEY : undefined;
    const viteKey = (import.meta as any)?.env?.VITE_GOOGLE_BOOKS_API_KEY;
    return procKey || viteKey || null;
  }

  constructor() {
    this.apiKey = this.readEnvKey();
  }

  private getApiKey(): string | null {
    return this.apiKey || this.readEnvKey();
  }

  public getStatus(): { isConfigured: boolean; requiresKey: boolean } {
    return {
      isConfigured: Boolean(this.getApiKey()),
      requiresKey: true,
    };
  }

  /**
   * Normalizes a Google Books volume item into an ExternalBookResult
   */
  public normalizeVolume(volume: any): ExternalBookResult | null {
    if (!volume || typeof volume !== 'object') return null;

    const rawId = String(volume.id || '').trim();
    if (!rawId) return null;

    const workId = `gb_${rawId}`;
    const workKey = `/googlebooks/${rawId}`;

    const info = volume.volumeInfo && typeof volume.volumeInfo === 'object' ? volume.volumeInfo : {};
    const title = String(info.title || 'Untitled Volume').trim();
    const subtitle = info.subtitle ? String(info.subtitle).trim() : undefined;

    // Authors mapping
    const rawAuthors: string[] = Array.isArray(info.authors)
      ? info.authors.map((a: any) => String(a).trim()).filter(Boolean)
      : info.authors
      ? [String(info.authors).trim()]
      : [];

    const authors: ExternalBookAuthor[] =
      rawAuthors.length > 0
        ? rawAuthors.map((name: string) => ({ name }))
        : [{ name: 'Unknown Author' }];

    // Publication year
    let firstPublishYear: number | undefined;
    if (info.publishedDate) {
      const match = String(info.publishedDate).trim().match(/^(\d{4})/);
      if (match) {
        const parsed = parseInt(match[1], 10);
        if (!Number.isNaN(parsed) && parsed > 0 && parsed <= 2100) {
          firstPublishYear = parsed;
        }
      }
    }

    // ISBN parsing
    const isbnList: string[] = [];
    if (Array.isArray(info.industryIdentifiers)) {
      for (const item of info.industryIdentifiers) {
        const rawIdentifier = item?.identifier || (typeof item === 'string' ? item : null);
        if (rawIdentifier) {
          const clean = String(rawIdentifier).replace(/[^0-9X]/gi, '').trim();
          if (clean) isbnList.push(clean);
        }
      }
    }

    const primaryIsbn =
      isbnList.find((i: string) => i.length === 13) ||
      isbnList.find((i: string) => i.length === 10) ||
      isbnList[0] ||
      undefined;

    // Languages
    const languages: string[] | undefined = info.language
      ? [String(info.language).trim().toLowerCase()]
      : undefined;

    // Categories / Subjects
    const subjects: string[] | undefined = Array.isArray(info.categories)
      ? Array.from(
          new Set<string>(
            info.categories.map((c: any) => String(c).trim()).filter(Boolean)
          )
        )
      : undefined;

    // Cover URL (Google Books uses http:// by default in imageLinks; enforce https://)
    const rawCover =
      info.imageLinks?.extraLarge ||
      info.imageLinks?.large ||
      info.imageLinks?.medium ||
      info.imageLinks?.thumbnail ||
      info.imageLinks?.smallThumbnail ||
      info.imageLinks?.small;

    const coverUrl = rawCover ? String(rawCover).replace(/^http:\/\//i, 'https://') : undefined;

    // Source URL
    const sourceUrl =
      info.canonicalVolumeLink ||
      info.infoLink ||
      info.previewLink ||
      `https://books.google.com/books?id=${rawId}`;

    return {
      sourceId: 'google_books',
      sourceName: 'Google Books',
      sourceAttribution: 'Metadata provided courtesy of the Google Books API',
      workId,
      workKey,
      title,
      subtitle,
      authors,
      firstPublishYear,
      isbn: isbnList.length > 0 ? isbnList : undefined,
      primaryIsbn,
      languages,
      subjects: subjects && subjects.length > 0 ? subjects : undefined,
      coverUrl,
      sourceUrl,
    };
  }

  public async searchBooks(
    params: ExternalSearchParams,
    signal?: AbortSignal
  ): Promise<ExternalSearchResponse> {
    const rawQuery = (params.query || params.title || params.author || '').trim();
    if (!rawQuery) {
      return { query: '', totalFound: 0, page: 1, limit: 10, totalPages: 0, results: [] };
    }

    const urlParams = new URLSearchParams();
    urlParams.set('q', rawQuery);
    urlParams.set('maxResults', String(Math.min(40, params.limit || 10)));
    urlParams.set('printType', 'books');

    const isBrowser = typeof window !== 'undefined' && typeof window.document !== 'undefined';
    let targetUrl: string;

    if (isBrowser) {
      // Use secure server-side endpoint proxy in browser so GOOGLE_BOOKS_API_KEY is not exposed to client
      targetUrl = `/api/books/google?${urlParams.toString()}`;
    } else {
      const key = this.getApiKey();
      if (key) {
        urlParams.set('key', key);
      }
      targetUrl = `https://www.googleapis.com/books/v1/volumes?${urlParams.toString()}`;
    }

    const response = await fetch(targetUrl, {
      signal,
      headers: {
        'User-Agent': 'DeadPoetsClub/1.0 (literary-archive-research; mailto:contact@deadpoets.club)',
        Accept: 'application/json',
      },
    });

    if (response.status === 429) {
      throw new Error(
        'Google Books API: 429 Quota Exceeded (Queries per day limit reached). An authenticated GOOGLE_BOOKS_API_KEY is required to lift IP quota restrictions.'
      );
    }

    if (response.status === 403) {
      throw new Error(
        'Google Books API: 403 Forbidden. Access is blocked or requires an authenticated API key.'
      );
    }

    if (!response.ok) {
      throw new Error(`Google Books API HTTP ${response.status}: ${response.statusText}`);
    }

    const data: any = await response.json();
    const rawItems: any[] = Array.isArray(data.items) ? data.items : [];
    const results: ExternalBookResult[] = rawItems
      .map((item: any) => this.normalizeVolume(item))
      .filter((r: ExternalBookResult | null): r is ExternalBookResult => r !== null);

    const totalFound = typeof data.totalItems === 'number' ? data.totalItems : results.length;
    const limit = params.limit || 10;
    const totalPages = Math.ceil(totalFound / limit) || 1;

    return {
      query: rawQuery,
      totalFound,
      page: params.page || 1,
      limit,
      totalPages,
      results,
    };
  }
}

export const googleBooksService = new GoogleBooksService();
