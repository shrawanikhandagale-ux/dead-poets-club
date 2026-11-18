// ==============================================================================
// DEAD POETS CLUB (DPC) — FEDERATED CATALOGUE DISCOVERY SERVICE
// Unified Multi-Source Book Discovery: Open Library + Google Books + Gutenberg + Wikidata
// ==============================================================================

import {
  ExternalBookResult,
  FederatedSearchParams,
  FederatedSearchResponse,
  EditionSource,
} from '../types/catalogue';
import {
  openLibraryService,
  googleBooksService,
  gutenbergService,
  wikidataService,
} from './externalCatalogueService';

interface CacheEntry {
  timestamp: number;
  data: {
    rawAggregated: ExternalBookResult[];
    activeSources: Array<{
      id: string;
      name: string;
      count: number;
      status: 'fulfilled' | 'failed' | 'timeout';
      error?: string;
    }>;
  };
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export const PROVIDER_TIMEOUTS = {
  open_library: 5000,
  google_books: 5000,
  wikidata: 5000,
  gutenberg: 8500, // Gutendex needs 8.5s headroom for cold-cache PostgreSQL full-text scans
};

/**
 * Normalizes title string for literary matching and deduplication
 */
export function normalizeTitleForDedupe(title: string): string {
  return title
    .toLowerCase()
    .replace(/[—–-]/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\b(the|a|an|and|of|in|to|for|on|with|by|at|from)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normalizes author name for matching (e.g. "Bertrand Russell" vs "Russell, Bertrand")
 */
export function normalizeAuthorForDedupe(authorName: string): string {
  let name = authorName.toLowerCase().replace(/[^a-z0-9\s,]/g, '').trim();
  if (name.includes(',')) {
    const parts = name.split(',').map(p => p.trim());
    if (parts.length === 2) {
      name = `${parts[1]} ${parts[0]}`;
    }
  }
  return name.replace(/\s+/g, ' ').trim();
}

/**
 * Compares two author names for compatibility across literary repositories
 */
export function areAuthorsCompatible(nameA: string, nameB: string): boolean {
  if (!nameA || !nameB) return false;
  const a = normalizeAuthorForDedupe(nameA);
  const b = normalizeAuthorForDedupe(nameB);
  if (!a || !b || a === 'unknown author' || b === 'unknown author') return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const tokensA = a.split(' ').filter(Boolean);
  const tokensB = b.split(' ').filter(Boolean);
  if (tokensA.length >= 2 && tokensB.length >= 2) {
    return tokensA[0] === tokensB[0] && tokensA[tokensA.length - 1] === tokensB[tokensB.length - 1];
  }
  return false;
}

/**
 * Checks whether two records represent the same literary work/edition
 */
export function areBooksMatchingWork(a: ExternalBookResult, b: ExternalBookResult): boolean {
  // 1. Exact or overlapping ISBN match
  if (a.isbn && b.isbn && a.isbn.length > 0 && b.isbn.length > 0) {
    const bSet = new Set(b.isbn.map(i => i.replace(/[^0-9X]/gi, '')));
    for (const isbn of a.isbn) {
      const clean = isbn.replace(/[^0-9X]/gi, '');
      if (clean.length >= 10 && bSet.has(clean)) {
        return true;
      }
    }
  }

  // 2. Normalized Title + Primary Author match
  const normTitleA = normalizeTitleForDedupe(a.title);
  const normTitleB = normalizeTitleForDedupe(b.title);

  if (!normTitleA || !normTitleB) return false;

  const rawAuthorA = a.authors[0]?.name || '';
  const rawAuthorB = b.authors[0]?.name || '';
  const authorsCompatible = areAuthorsCompatible(rawAuthorA, rawAuthorB);

  const titlesCompatible =
    normTitleA === normTitleB ||
    (normTitleA.length > 6 && normTitleB.startsWith(normTitleA)) ||
    (normTitleB.length > 6 && normTitleA.startsWith(normTitleB));

  if (titlesCompatible && authorsCompatible) {
    // If both have publication years and they are more than 15 years apart, preserve them as distinct editions!
    if (a.firstPublishYear && b.firstPublishYear) {
      const yearDiff = Math.abs(a.firstPublishYear - b.firstPublishYear);
      if (yearDiff > 15) {
        return false; // Distinct historic/modern editions preserved
      }
    }
    return true;
  }

  return false;
}

function cleanAuthorDisplayName(name: string): string {
  return name.replace(/\s*\([^)]*\)/g, '').replace(/[,.;]$/g, '').trim();
}

/**
 * Merges two matching records into a richer unified canonical record
 */
export function mergeMatchingWorks(
  target: ExternalBookResult,
  incoming: ExternalBookResult
): ExternalBookResult {
  // Combine unique authors, filtering out redundant parenthesized variants
  const existingAuthorNorms = new Set(
    target.authors.map(a => cleanAuthorDisplayName(a.name).toLowerCase())
  );
  const mergedAuthors = [...target.authors];
  for (const author of incoming.authors) {
    const cleaned = cleanAuthorDisplayName(author.name);
    if (cleaned && cleaned.toLowerCase() !== 'unknown author' && !existingAuthorNorms.has(cleaned.toLowerCase())) {
      mergedAuthors.push({ ...author, name: cleaned });
      existingAuthorNorms.add(cleaned.toLowerCase());
    }
  }

  // Retain earliest publish year
  let firstPublishYear = target.firstPublishYear;
  if (incoming.firstPublishYear) {
    if (!firstPublishYear || incoming.firstPublishYear < firstPublishYear) {
      firstPublishYear = incoming.firstPublishYear;
    }
  }

  // Combine unique ISBNs
  const isbns = Array.from(
    new Set([...(target.isbn || []), ...(incoming.isbn || [])])
  );
  const primaryIsbn =
    isbns.find(i => i.length === 13) ||
    isbns.find(i => i.length === 10) ||
    target.primaryIsbn ||
    incoming.primaryIsbn;

  // Combine unique subjects
  const subjects = Array.from(
    new Set([...(target.subjects || []), ...(incoming.subjects || [])])
  ).slice(0, 12);

  // Combine unique languages
  const languages = Array.from(
    new Set([...(target.languages || []), ...(incoming.languages || [])])
  );

  // Prefer HTTPS cover image or incoming cover if target has none
  let coverUrl = target.coverUrl;
  if (!coverUrl && incoming.coverUrl) {
    coverUrl = incoming.coverUrl;
  } else if (incoming.coverUrl && incoming.coverUrl.startsWith('https://') && target.coverUrl && target.coverUrl.startsWith('http://')) {
    coverUrl = incoming.coverUrl;
  }

  // Combine edition sources without duplicates
  const editionSources: EditionSource[] = target.editionSources ? [...target.editionSources] : [];
  
  // Ensure target's own source is represented
  if (editionSources.length === 0) {
    editionSources.push({
      sourceId: target.sourceId,
      sourceName: target.sourceName,
      workId: target.workId,
      sourceUrl: target.sourceUrl || target.openLibraryUrl,
      downloadUrl: target.downloadUrl,
      isbn: target.primaryIsbn,
      year: target.firstPublishYear,
    });
  }

  const sourcesToAdd: EditionSource[] =
    incoming.editionSources && incoming.editionSources.length > 0
      ? incoming.editionSources
      : [
          {
            sourceId: incoming.sourceId,
            sourceName: incoming.sourceName,
            workId: incoming.workId,
            sourceUrl: incoming.sourceUrl || incoming.openLibraryUrl,
            downloadUrl: incoming.downloadUrl,
            isbn: incoming.primaryIsbn,
            year: incoming.firstPublishYear,
          },
        ];

  for (const src of sourcesToAdd) {
    const exists = editionSources.some(
      s => s.sourceId === src.sourceId && (s.workId === src.workId || (src.isbn && s.isbn === src.isbn))
    );
    if (!exists) {
      editionSources.push(src);
    }
  }

  // Combine edition counts
  const totalEditions = (target.editionCount || 1) + (incoming.editionCount || 1);

  return {
    ...target,
    title: target.title.length >= incoming.title.length ? target.title : incoming.title,
    subtitle: target.subtitle || incoming.subtitle,
    authors: mergedAuthors,
    firstPublishYear,
    isbn: isbns.length > 0 ? isbns : undefined,
    primaryIsbn,
    subjects: subjects.length > 0 ? subjects : undefined,
    languages: languages.length > 0 ? languages : undefined,
    coverUrl,
    editionCount: totalEditions,
    editionSources,
    downloadUrl: target.downloadUrl || incoming.downloadUrl,
  };
}

export class FederatedCatalogueService {
  private cache = new Map<string, CacheEntry>();

  /**
   * Helper to execute a provider search with a guaranteed timeout & abort signal
   */
  private async searchProviderWithTimeout<T>(
    providerName: string,
    timeoutMs: number,
    searchFn: (signal: AbortSignal) => Promise<T>,
    parentSignal?: AbortSignal
  ): Promise<T> {
    const controller = new AbortController();

    // Chain parent abort signal if provided
    let onParentAbort: (() => void) | undefined;
    if (parentSignal) {
      if (parentSignal.aborted) {
        controller.abort();
      } else {
        onParentAbort = () => controller.abort();
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
    }

    let timeoutId: any;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error(`${providerName} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    try {
      const result = await Promise.race([
        searchFn(controller.signal),
        timeoutPromise,
      ]);
      return result;
    } finally {
      clearTimeout(timeoutId);
      if (parentSignal && onParentAbort) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    }
  }

  /**
   * Aggregates and deduplicates a list of multi-source books into a cohesive collection
   */
  public aggregateAndDeduplicate(records: ExternalBookResult[]): ExternalBookResult[] {
    const aggregated: ExternalBookResult[] = [];

    for (const record of records) {
      let matchedIndex = -1;

      for (let i = 0; i < aggregated.length; i++) {
        if (areBooksMatchingWork(aggregated[i], record)) {
          matchedIndex = i;
          break;
        }
      }

      if (matchedIndex >= 0) {
        aggregated[matchedIndex] = mergeMatchingWorks(aggregated[matchedIndex], record);
      } else {
        // Initialize editionSources with itself
        const initialized: ExternalBookResult = {
          ...record,
          editionSources: [
            {
              sourceId: record.sourceId,
              sourceName: record.sourceName,
              workId: record.workId,
              sourceUrl: record.sourceUrl || record.openLibraryUrl,
              downloadUrl: record.downloadUrl,
              isbn: record.primaryIsbn,
              year: record.firstPublishYear,
            },
          ],
        };
        aggregated.push(initialized);
      }
    }

    return aggregated;
  }

  /**
   * Applies user-facing filters and ordering to aggregated results
   */
  public applyFiltersAndSort(
    books: ExternalBookResult[],
    params: FederatedSearchParams
  ): ExternalBookResult[] {
    let filtered = [...books];

    // 1. Language filter
    if (params.language && params.language !== 'all') {
      const targetLang = params.language.toLowerCase().trim();
      filtered = filtered.filter(b => {
        if (!b.languages || b.languages.length === 0) return true; // keep if unspecified
        return b.languages.some(l => l.toLowerCase().includes(targetLang));
      });
    }

    // 2. Publication Period filter
    if (params.period && params.period !== 'all') {
      if (params.period === 'classics') {
        filtered = filtered.filter(b => b.firstPublishYear && b.firstPublishYear < 1900);
      } else if (params.period === 'twentieth') {
        filtered = filtered.filter(
          b => b.firstPublishYear && b.firstPublishYear >= 1900 && b.firstPublishYear < 2000
        );
      } else if (params.period === 'contemporary') {
        filtered = filtered.filter(b => b.firstPublishYear && b.firstPublishYear >= 2000);
      }
    }

    // 3. Digital Edition Availability filter
    if (params.hasDigitalEdition) {
      filtered = filtered.filter(
        b => Boolean(b.downloadUrl) || Boolean(b.sourceUrl?.includes('gutenberg.org'))
      );
    }

    // 4. Genre / Subject filter
    if (params.genre && params.genre !== 'all' && params.genre !== 'All') {
      const targetGenre = params.genre.toLowerCase().trim();
      filtered = filtered.filter(b => {
        if (!b.subjects || b.subjects.length === 0) return false;
        return b.subjects.some(s => s.toLowerCase().includes(targetGenre));
      });
    }

    // 5. Sorting
    if (params.sortBy === 'year-desc') {
      filtered.sort((a, b) => (b.firstPublishYear || 0) - (a.firstPublishYear || 0));
    } else if (params.sortBy === 'year-asc') {
      filtered.sort((a, b) => (a.firstPublishYear || 9999) - (b.firstPublishYear || 9999));
    } else if (params.sortBy === 'title') {
      filtered.sort((a, b) => a.title.localeCompare(b.title));
    }

    return filtered;
  }

  /**
   * Unified federated search querying all 4 providers in parallel
   */
  public async searchFederated(
    params: FederatedSearchParams,
    signal?: AbortSignal
  ): Promise<FederatedSearchResponse> {
    const rawQuery = (params.query || params.title || params.author || '').trim();
    if (!rawQuery) {
      return {
        query: '',
        totalFound: 0,
        page: 1,
        limit: params.limit || 24,
        totalPages: 0,
        results: [],
        activeSources: [],
      };
    }

    const cacheKey = `${rawQuery.toLowerCase()}::${params.searchType || 'all'}`;
    const now = Date.now();
    let cached = this.cache.get(cacheKey);

    let rawAggregated: ExternalBookResult[];
    let activeSources: FederatedSearchResponse['activeSources'];

    if (cached && now - cached.timestamp < CACHE_TTL_MS) {
      rawAggregated = cached.data.rawAggregated;
      activeSources = cached.data.activeSources;
    } else {
      // Dispatch requests to all 4 providers in parallel with provider-specific timeouts
      const [olSettled, gbSettled, pgSettled, wdSettled] = await Promise.allSettled([
        this.searchProviderWithTimeout(
          'Open Library',
          PROVIDER_TIMEOUTS.open_library,
          sig => openLibraryService.searchBooks(params, sig),
          signal
        ),
        this.searchProviderWithTimeout(
          'Google Books',
          PROVIDER_TIMEOUTS.google_books,
          sig => googleBooksService.searchBooks(params, sig),
          signal
        ),
        this.searchProviderWithTimeout(
          'Project Gutenberg',
          PROVIDER_TIMEOUTS.gutenberg,
          sig => gutenbergService.searchBooks(params, sig),
          signal
        ),
        this.searchProviderWithTimeout(
          'Wikidata',
          PROVIDER_TIMEOUTS.wikidata,
          sig => wikidataService.searchBooks(params, sig),
          signal
        ),
      ]);

      activeSources = [];
      const collectedRecords: ExternalBookResult[] = [];

      // 1. Open Library
      if (olSettled.status === 'fulfilled') {
        const results = olSettled.value.results || [];
        collectedRecords.push(...results);
        activeSources.push({
          id: 'open_library',
          name: 'Open Library',
          count: results.length,
          status: 'fulfilled',
        });
      } else {
        const error = olSettled.reason?.message || 'Failed';
        activeSources.push({
          id: 'open_library',
          name: 'Open Library',
          count: 0,
          status: error.includes('timed out') ? 'timeout' : 'failed',
          error,
        });
      }

      // 2. Google Books
      if (gbSettled.status === 'fulfilled') {
        const results = gbSettled.value.results || [];
        collectedRecords.push(...results);
        activeSources.push({
          id: 'google_books',
          name: 'Google Books',
          count: results.length,
          status: 'fulfilled',
        });
      } else {
        const error = gbSettled.reason?.message || 'Failed';
        activeSources.push({
          id: 'google_books',
          name: 'Google Books',
          count: 0,
          status: error.includes('timed out') ? 'timeout' : 'failed',
          error,
        });
      }

      // 3. Project Gutenberg
      if (pgSettled.status === 'fulfilled') {
        const results = pgSettled.value.results || [];
        collectedRecords.push(...results);
        activeSources.push({
          id: 'gutenberg',
          name: 'Project Gutenberg',
          count: results.length,
          status: 'fulfilled',
        });
      } else {
        const error = pgSettled.reason?.message || 'Failed';
        activeSources.push({
          id: 'gutenberg',
          name: 'Project Gutenberg',
          count: 0,
          status: error.includes('timed out') ? 'timeout' : 'failed',
          error,
        });
      }

      // 4. Wikidata
      if (wdSettled.status === 'fulfilled') {
        const results = wdSettled.value.results || [];
        collectedRecords.push(...results);
        activeSources.push({
          id: 'wikidata',
          name: 'Wikidata',
          count: results.length,
          status: 'fulfilled',
        });
      } else {
        const error = wdSettled.reason?.message || 'Failed';
        activeSources.push({
          id: 'wikidata',
          name: 'Wikidata',
          count: 0,
          status: error.includes('timed out') ? 'timeout' : 'failed',
          error,
        });
      }

      // Interleave records from different providers to avoid any single provider dominating the top results
      const interleaved = this.interleaveProviders(collectedRecords);

      // Deduplicate and group into coherent literary works
      rawAggregated = this.aggregateAndDeduplicate(interleaved);

      // Cache raw aggregated list
      this.cache.set(cacheKey, {
        timestamp: now,
        data: {
          rawAggregated,
          activeSources,
        },
      });
    }

    // Apply user filters and sort
    const filtered = this.applyFiltersAndSort(rawAggregated, params);

    // Apply pagination
    const page = Math.max(1, params.page || 1);
    const limit = Math.max(1, params.limit || 24);
    const totalFound = filtered.length;
    const totalPages = Math.ceil(totalFound / limit) || 1;
    const startIndex = (page - 1) * limit;
    const paginatedResults = filtered.slice(startIndex, startIndex + limit);

    return {
      query: rawQuery,
      totalFound,
      page,
      limit,
      totalPages,
      results: paginatedResults,
      activeSources,
    };
  }

  /**
   * Interleaves results round-robin across sources so results form a cohesive balanced collection
   */
  private interleaveProviders(records: ExternalBookResult[]): ExternalBookResult[] {
    const buckets: Record<string, ExternalBookResult[]> = {};
    for (const record of records) {
      const src = record.sourceId;
      if (!buckets[src]) buckets[src] = [];
      buckets[src].push(record);
    }

    const keys = Object.keys(buckets);
    const interleaved: ExternalBookResult[] = [];
    let added = true;
    let index = 0;

    while (added) {
      added = false;
      for (const k of keys) {
        if (index < buckets[k].length) {
          interleaved.push(buckets[k][index]);
          added = true;
        }
      }
      index++;
    }

    return interleaved;
  }

  public clearCache(): void {
    this.cache.clear();
  }
}

export const federatedCatalogueService = new FederatedCatalogueService();
