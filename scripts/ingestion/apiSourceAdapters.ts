// ==============================================================================
// DEAD POETS CLUB (DPC) — MULTI-SOURCE API INGESTION ADAPTERS
// Server/CLI-only adapters for Open Library, Google Books, Gutendex & Wikidata
// ==============================================================================

import crypto from 'node:crypto';
import { CatalogueNormalizer } from '../../src/services/catalogueNormalizer';
import {
  CanonicalAuthor,
  CanonicalEdition,
  CanonicalWork,
  IngestionMetrics,
} from '../../src/types/ingestion';
import { ExternalBookResult } from '../../src/types/catalogue';
import { IngestionPersistenceService, PersistenceResult } from './ingestionPersistence';
import { RateLimiter, withRetry } from './ingestionReliability';

export type IngestionSourceKey = 'open_library' | 'google_books' | 'gutenberg' | 'wikidata';

export interface ApiIngestionItem {
  record: ExternalBookResult;
  description?: string;
  publisher?: string;
  pageCount?: number;
}

/**
 * Validates and normalizes cover image URLs.
 * Rejects empty, non-HTTP(S), or known placeholder patterns.
 */
export function validateCoverUrl(url?: string | null): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  let cleaned = url.trim();
  if (!cleaned) return undefined;

  if (cleaned.startsWith('http://')) {
    cleaned = 'https://' + cleaned.slice(7);
  }
  if (!cleaned.startsWith('https://')) return undefined;

  if (/image_not_available|no-cover|blank\.gif/i.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

/**
 * Maps an ApiIngestionItem into normalized CanonicalAuthor, CanonicalWork, and CanonicalEdition.
 * Never stores copyrighted full-text bodies; stores bibliographic metadata & attribution only.
 */
export function externalResultToCanonical(
  item: ExternalBookResult,
  extra?: { description?: string; publisher?: string; pageCount?: number }
): {
  author: CanonicalAuthor;
  work: CanonicalWork;
  edition?: CanonicalEdition;
} {
  const primaryAuthorName = item.authors[0]?.name || 'Unknown Author';
  const authNorm = CatalogueNormalizer.normalizeAuthorName(primaryAuthorName);
  const authorKey =
    item.authors[0]?.id ||
    `${item.sourceId}_author_${authNorm.slug || 'unknown'}`;

  const author: CanonicalAuthor = {
    openLibraryKey: authorKey,
    displayName: authNorm.displayName,
    sortName: authNorm.sortName,
    slug: authNorm.slug || 'unknown-author',
    biography: '',
    aliases: [],
    enrichmentStatus: 'partially_enriched',
    qualityScore: primaryAuthorName === 'Unknown Author' ? 0.35 : 0.7,
  };

  const titleNorm = CatalogueNormalizer.normalizeTitle(item.title, item.subtitle);
  const subjectNorm = CatalogueNormalizer.mapSubjectsToGenres(item.subjects || []);
  const coverUrl = validateCoverUrl(item.coverUrl);

  let normIsbn13: string | undefined;
  let normIsbn10: string | undefined;
  for (const rawIsbn of item.isbn || []) {
    const parsed = CatalogueNormalizer.normalizeIsbn(rawIsbn);
    if (parsed.isbn13 && !normIsbn13) normIsbn13 = parsed.isbn13;
    if (parsed.isbn10 && !normIsbn10) normIsbn10 = parsed.isbn10;
  }

  const langCode = CatalogueNormalizer.normalizeLanguage(item.languages?.[0]);
  const description = (extra?.description || '').slice(0, 4000);
  const provenance = {
    source: item.sourceId,
    source_name: item.sourceName,
    attribution: item.sourceAttribution,
    source_key: item.workKey || item.workId,
    ingested_at: new Date().toISOString(),
  };

  const work: CanonicalWork = {
    openLibraryKey: item.workKey || item.workId,
    title: titleNorm.title,
    subtitle: titleNorm.subtitle,
    description,
    firstPublishedYear: item.firstPublishYear,
    originalLanguageCode: langCode,
    subjects: subjectNorm.normalizedSubjects,
    mappedGenreSlugs: subjectNorm.mappedGenreSlugs,
    authors: [
      {
        authorKey,
        authorName: authNorm.displayName,
        role: 'author',
        displayOrder: 0,
      },
    ],
    enrichmentStatus: description && coverUrl ? 'curated' : 'partially_enriched',
    qualityScore: 0.5,
    provenance,
  };
  work.qualityScore = CatalogueNormalizer.calculateQualityScore(work);

  const edition: CanonicalEdition | undefined =
    normIsbn13 || normIsbn10 || coverUrl || extra?.publisher
      ? {
          openLibraryKey: `${item.workId}_canonical_ed`,
          workKey: work.openLibraryKey,
          editionTitle: titleNorm.title,
          isbn10: normIsbn10,
          isbn13: normIsbn13,
          publisher: extra?.publisher,
          languageCode: langCode,
          pageCount: extra?.pageCount,
          coverUrl,
          format: 'paperback',
          isCanonicalEdition: true,
          enrichmentStatus: coverUrl ? 'curated' : 'partially_enriched',
          provenance,
        }
      : undefined;

  return { author, work, edition };
}

const SOURCE_RATE_LIMITERS: Record<IngestionSourceKey, RateLimiter> = {
  open_library: new RateLimiter(50),
  google_books: new RateLimiter(60),
  gutenberg: new RateLimiter(25),
  wikidata: new RateLimiter(45),
};

export const API_FETCH_TIMEOUT_MS = 15000;

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = API_FETCH_TIMEOUT_MS
): Promise<any> {
  const timeoutSignal =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined;

  const signal =
    init.signal && timeoutSignal && typeof (AbortSignal as any).any === 'function'
      ? (AbortSignal as any).any([init.signal, timeoutSignal])
      : init.signal || timeoutSignal;

  try {
    const res = await fetch(url, { ...init, signal });
    if (!res.ok) {
      const err: any = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      const timeoutErr: any = new Error(`Request timed out after ${timeoutMs}ms (${err.name})`);
      timeoutErr.code = 'ETIMEDOUT';
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    throw err;
  }
}

async function fetchOpenLibraryBatch(query: string, limit: number): Promise<ApiIngestionItem[]> {
  await SOURCE_RATE_LIMITERS.open_library.acquire();
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
    fields:
      'key,title,subtitle,author_name,author_key,first_publish_year,isbn,cover_i,subject,language,publisher,number_of_pages_median',
  });
  const json = await withRetry(() =>
    fetchJsonWithTimeout(`https://openlibrary.org/search.json?${params.toString()}`, {
      headers: {
        'User-Agent': 'DeadPoetsClub/1.0 (literary-archive-ingestion; mailto:contact@deadpoets.club)',
        Accept: 'application/json',
      },
    })
  );

  return (json.docs || []).map((doc: any): ApiIngestionItem => {
    const workId = String(doc.key || '').replace(/^\/works\//, '');
    const isbnList: string[] = Array.isArray(doc.isbn) ? doc.isbn : [];
    const coverUrl = doc.cover_i
      ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`
      : isbnList[0]
      ? `https://covers.openlibrary.org/b/isbn/${isbnList[0]}-L.jpg`
      : undefined;

    return {
      record: {
        sourceId: 'open_library',
        sourceName: 'Internet Archive Open Library',
        sourceAttribution: 'Metadata provided by Internet Archive Open Library (CC0 / ODbL)',
        workId,
        workKey: doc.key || `/works/${workId}`,
        title: String(doc.title || 'Untitled'),
        subtitle: doc.subtitle,
        authors: Array.isArray(doc.author_name)
          ? doc.author_name.map((name: string, idx: number) => ({
              name,
              id: doc.author_key?.[idx],
            }))
          : [{ name: 'Unknown Author' }],
        firstPublishYear: typeof doc.first_publish_year === 'number' ? doc.first_publish_year : undefined,
        isbn: isbnList,
        languages: Array.isArray(doc.language) ? doc.language : undefined,
        subjects: Array.isArray(doc.subject) ? doc.subject.slice(0, 10) : undefined,
        coverUrl: validateCoverUrl(coverUrl),
      },
      publisher: Array.isArray(doc.publisher) ? doc.publisher[0] : undefined,
      pageCount: typeof doc.number_of_pages_median === 'number' ? doc.number_of_pages_median : undefined,
    };
  });
}

async function fetchGoogleBooksBatch(query: string, limit: number): Promise<ApiIngestionItem[]> {
  await SOURCE_RATE_LIMITERS.google_books.acquire();
  const params = new URLSearchParams({
    q: query,
    maxResults: String(Math.min(40, limit)),
    printType: 'books',
  });
  const apiKey = process.env.GOOGLE_BOOKS_API_KEY;
  if (apiKey) params.set('key', apiKey);

  const json = await withRetry(() =>
    fetchJsonWithTimeout(`https://www.googleapis.com/books/v1/volumes?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    })
  );

  return (json.items || []).map((item: any): ApiIngestionItem => {
    const v = item.volumeInfo || {};
    const isbns: string[] = (v.industryIdentifiers || [])
      .map((i: any) => i.identifier)
      .filter(Boolean);
    const pubYearMatch = String(v.publishedDate || '').match(/^\d{4}/);
    const rawCover = v.imageLinks?.thumbnail || v.imageLinks?.smallThumbnail;

    return {
      record: {
        sourceId: 'google_books',
        sourceName: 'Google Books',
        sourceAttribution: 'Bibliographic metadata courtesy of Google Books',
        workId: `gb_${item.id}`,
        workKey: `/google_books/${item.id}`,
        title: String(v.title || 'Untitled'),
        subtitle: v.subtitle,
        authors: Array.isArray(v.authors)
          ? v.authors.map((name: string) => ({ name }))
          : [{ name: 'Unknown Author' }],
        firstPublishYear: pubYearMatch ? parseInt(pubYearMatch[0], 10) : undefined,
        isbn: isbns,
        languages: v.language ? [v.language] : undefined,
        subjects: Array.isArray(v.categories) ? v.categories : undefined,
        coverUrl: validateCoverUrl(rawCover),
      },
      description: v.description,
      publisher: v.publisher,
      pageCount: typeof v.pageCount === 'number' ? v.pageCount : undefined,
    };
  });
}

async function fetchGutenbergBatch(query: string, limit: number): Promise<ApiIngestionItem[]> {
  await SOURCE_RATE_LIMITERS.gutenberg.acquire();
  const params = new URLSearchParams({ search: query });
  const json = await withRetry(() =>
    fetchJsonWithTimeout(`https://gutendex.com/books/?${params.toString()}`, {
      headers: { Accept: 'application/json' },
    })
  );

  return (json.results || []).slice(0, limit).map((item: any): ApiIngestionItem => ({
    record: {
      sourceId: 'gutenberg',
      sourceName: 'Project Gutenberg',
      sourceAttribution: 'Public-domain bibliographic record via Project Gutenberg / Gutendex',
      workId: `pg_${item.id}`,
      workKey: `/gutenberg/${item.id}`,
      title: String(item.title || 'Untitled'),
      authors:
        Array.isArray(item.authors) && item.authors.length > 0
          ? item.authors.map((a: any) => ({
              name: CatalogueNormalizer.normalizeAuthorName(a.name).displayName,
            }))
          : [{ name: 'Unknown Author' }],
      languages: Array.isArray(item.languages) ? item.languages : ['en'],
      subjects: Array.isArray(item.subjects) ? item.subjects.slice(0, 8) : undefined,
      coverUrl: validateCoverUrl(item.formats?.['image/jpeg']),
      sourceUrl: `https://www.gutenberg.org/ebooks/${item.id}`,
    },
  }));
}

export class ApiBatchIngestor {
  private persistence: IngestionPersistenceService;

  constructor(persistence?: IngestionPersistenceService, dryRun = false) {
    this.persistence = persistence || new IngestionPersistenceService({ dryRun });
  }

  public async ingestQuery(options: {
    query: string;
    sources?: IngestionSourceKey[];
    limitPerSource?: number;
  }): Promise<PersistenceResult & { metrics: IngestionMetrics }> {
    const startTime = Date.now();
    const sources = options.sources || ['open_library', 'google_books', 'gutenberg'];
    const limit = options.limitPerSource || 20;
    const jobId = crypto.randomUUID();

    await this.persistence.initialize();

    const result: PersistenceResult = {
      insertedAuthors: 0,
      updatedAuthors: 0,
      insertedWorks: 0,
      updatedWorks: 0,
      insertedEditions: 0,
      updatedEditions: 0,
      skippedRecords: 0,
      duplicateCandidates: [],
      errors: [],
    };

    const metrics: IngestionMetrics = {
      recordsRead: 0,
      recordsProcessed: 0,
      recordsInserted: 0,
      recordsUpdated: 0,
      recordsSkipped: 0,
      recordsFailed: 0,
      duplicateCandidates: 0,
      checkpointLine: 0,
      durationMs: 0,
      throughputPerSec: 0,
    };

    for (const source of sources) {
      let items: ApiIngestionItem[] = [];
      try {
        if (source === 'open_library') items = await fetchOpenLibraryBatch(options.query, limit);
        else if (source === 'google_books') items = await fetchGoogleBooksBatch(options.query, limit);
        else if (source === 'gutenberg') items = await fetchGutenbergBatch(options.query, limit);
      } catch (err: any) {
        metrics.recordsFailed++;
        const msg = err?.message || 'Adapter fetch failed';
        result.errors.push({ sourceKey: source, message: msg });
        await this.persistence.logIngestionError(jobId, {
          sourceKey: source,
          entityType: 'composite',
          errorCode: err?.isTimeout || err?.code === 'ETIMEDOUT' ? 'API_TIMEOUT' : 'API_FETCH_ERROR',
          errorMessage: msg,
        });
        continue;
      }

      for (const item of items) {
        metrics.recordsRead++;
        try {
          const bundle = externalResultToCanonical(item.record, {
            description: item.description,
            publisher: item.publisher,
            pageCount: item.pageCount,
          });
          const authorRes = await this.persistence.persistAuthor(bundle.author, source);
          if (authorRes.isNew) result.insertedAuthors++;

          const workRes = await this.persistence.persistWork(bundle.work, source);
          if (workRes.isNew) {
            result.insertedWorks++;
            metrics.recordsInserted++;
          } else {
            result.skippedRecords++;
            metrics.recordsSkipped++;
          }

          if (bundle.edition && workRes.id) {
            if (bundle.edition.isCanonicalEdition && this.persistence.hasCanonicalEdition(workRes.id)) {
              // Work already has an authoritative canonical edition; do not overwrite or downgrade
              result.skippedRecords++;
            } else {
              bundle.edition.workId = workRes.id;
              const edRes = await this.persistence.persistEdition(bundle.edition, source);
              if (edRes.isNew) result.insertedEditions++;
            }
          }
          metrics.recordsProcessed++;
        } catch (err: any) {
          metrics.recordsFailed++;
          result.errors.push({
            sourceKey: item.record.workId,
            message: err?.message || 'Persistence error',
          });
        }
      }
    }

    metrics.durationMs = Math.max(1, Date.now() - startTime);
    metrics.throughputPerSec = Number((metrics.recordsProcessed / (metrics.durationMs / 1000)).toFixed(2));
    const errorSummary =
      result.errors.length > 0
        ? result.errors.map(e => `${e.sourceKey}: ${e.message}`).join(' | ').slice(0, 500)
        : undefined;
    await this.persistence.saveJobCheckpoint(jobId, metrics, 'completed', 'api_batch', errorSummary);

    return { ...result, metrics };
  }
}
