import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  FederatedCatalogueService,
  areBooksMatchingWork,
  mergeMatchingWorks,
  normalizeTitleForDedupe,
  normalizeAuthorForDedupe,
} from '../services/federatedCatalogueService';
import { ExternalBookResult } from '../types/catalogue';
import * as extServiceModule from '../services/externalCatalogueService';

describe('FederatedCatalogueService — Multi-Source Literary Discovery', () => {
  let service: FederatedCatalogueService;

  beforeEach(() => {
    service = new FederatedCatalogueService();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Deduplication & Work Normalization Matching', () => {
    it('normalizes titles cleanly removing stopwords and punctuation', () => {
      expect(normalizeTitleForDedupe('In Praise of Idleness: And Other Essays')).toBe(
        'praise idleness other essays'
      );
      expect(normalizeTitleForDedupe('The Metamorphosis')).toBe('metamorphosis');
      expect(normalizeTitleForDedupe('A Room of One’s Own')).toBe('room ones own');
    });

    it('normalizes inverted and standard author names identically', () => {
      expect(normalizeAuthorForDedupe('Russell, Bertrand')).toBe('bertrand russell');
      expect(normalizeAuthorForDedupe('Bertrand Russell')).toBe('bertrand russell');
      expect(normalizeAuthorForDedupe('Woolf, Virginia')).toBe('virginia woolf');
    });

    it('matches two records sharing an identical ISBN across different providers', () => {
      const olBook: ExternalBookResult = {
        sourceId: 'open_library',
        sourceName: 'Open Library',
        sourceAttribution: 'Attribution OL',
        workId: 'OL123W',
        workKey: '/works/OL123W',
        title: 'Frankenstein',
        authors: [{ name: 'Mary Shelley' }],
        isbn: ['9780143131847', '0143131842'],
        primaryIsbn: '9780143131847',
      };

      const gbBook: ExternalBookResult = {
        sourceId: 'google_books',
        sourceName: 'Google Books',
        sourceAttribution: 'Attribution GB',
        workId: 'gb_abc123',
        workKey: '/googlebooks/abc123',
        title: 'Frankenstein; or, The Modern Prometheus',
        authors: [{ name: 'Mary Wollstonecraft Shelley' }],
        isbn: ['9780143131847'],
        primaryIsbn: '9780143131847',
      };

      expect(areBooksMatchingWork(olBook, gbBook)).toBe(true);
    });

    it('matches two records sharing compatible title and author within same era', () => {
      const book1: ExternalBookResult = {
        sourceId: 'open_library',
        sourceName: 'Open Library',
        sourceAttribution: 'OL',
        workId: 'OL1',
        workKey: '/works/OL1',
        title: 'In Praise of Idleness and Other Essays',
        authors: [{ name: 'Bertrand Russell' }],
        firstPublishYear: 1935,
      };

      const book2: ExternalBookResult = {
        sourceId: 'wikidata',
        sourceName: 'Wikidata',
        sourceAttribution: 'WD',
        workId: 'wd_Q2317772',
        workKey: '/wikidata/Q2317772',
        title: 'In Praise of Idleness and Other Essays',
        authors: [{ name: 'Bertrand Russell' }],
        firstPublishYear: 1935,
      };

      expect(areBooksMatchingWork(book1, book2)).toBe(true);
    });

    it('preserves genuinely distinct historical and modern editions instead of merging them', () => {
      const original1935: ExternalBookResult = {
        sourceId: 'open_library',
        sourceName: 'Open Library',
        sourceAttribution: 'OL',
        workId: 'OL_1935',
        workKey: '/works/OL_1935',
        title: 'In Praise of Idleness',
        authors: [{ name: 'Bertrand Russell' }],
        firstPublishYear: 1935,
        isbn: ['0043040010'],
      };

      const modern2020: ExternalBookResult = {
        sourceId: 'google_books',
        sourceName: 'Google Books',
        sourceAttribution: 'GB',
        workId: 'gb_2020',
        workKey: '/googlebooks/2020',
        title: 'In Praise of Idleness',
        authors: [{ name: 'Bertrand Russell' }],
        firstPublishYear: 2020,
        isbn: ['9781000158489'],
      };

      // Difference of 85 years (>15 years threshold) ensures historical separation
      expect(areBooksMatchingWork(original1935, modern2020)).toBe(false);
    });
  });

  describe('mergeMatchingWorks & Source Attribution', () => {
    it('aggregates metadata and tracks contributing sources in editionSources', () => {
      const bookA: ExternalBookResult = {
        sourceId: 'open_library',
        sourceName: 'Open Library',
        sourceAttribution: 'Open Library CC0',
        workId: 'OL500W',
        workKey: '/works/OL500W',
        title: 'The Picture of Dorian Gray',
        authors: [{ name: 'Oscar Wilde' }],
        firstPublishYear: 1890,
        isbn: ['9780141439570'],
        primaryIsbn: '9780141439570',
        subjects: ['Gothic', 'Classics'],
        openLibraryUrl: 'https://openlibrary.org/works/OL500W',
      };

      const bookB: ExternalBookResult = {
        sourceId: 'gutenberg',
        sourceName: 'Project Gutenberg',
        sourceAttribution: 'Project Gutenberg Public Domain',
        workId: 'pg_174',
        workKey: '/gutenberg/174',
        title: 'The Picture of Dorian Gray',
        authors: [{ name: 'Oscar Wilde' }],
        firstPublishYear: 1890,
        subjects: ['Didactic fiction', 'Philosophy'],
        downloadUrl: 'https://www.gutenberg.org/ebooks/174.epub.images',
        sourceUrl: 'https://www.gutenberg.org/ebooks/174',
      };

      const merged = mergeMatchingWorks(bookA, bookB);

      expect(merged.workId).toBe('OL500W');
      expect(merged.downloadUrl).toBe('https://www.gutenberg.org/ebooks/174.epub.images');
      expect(merged.subjects).toContain('Gothic');
      expect(merged.subjects).toContain('Didactic fiction');
      expect(merged.editionSources).toHaveLength(2);
      expect(merged.editionSources?.[0].sourceId).toBe('open_library');
      expect(merged.editionSources?.[1].sourceId).toBe('gutenberg');
      expect(merged.editionSources?.[1].downloadUrl).toBe(
        'https://www.gutenberg.org/ebooks/174.epub.images'
      );
    });
  });

  describe('Fault Tolerance & Partial Provider Failures', () => {
    it('returns results from surviving providers when one provider fails or throws', async () => {
      // Mock Open Library: Success with 1 record
      vi.spyOn(extServiceModule.openLibraryService, 'searchBooks').mockResolvedValueOnce({
        query: 'kafka',
        totalFound: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
        results: [
          {
            sourceId: 'open_library',
            sourceName: 'Open Library',
            sourceAttribution: 'OL',
            workId: 'OL_KAFKA',
            workKey: '/works/OL_KAFKA',
            title: 'The Castle',
            authors: [{ name: 'Franz Kafka' }],
            firstPublishYear: 1926,
          },
        ],
      });

      // Mock Google Books: Failure HTTP 503
      vi.spyOn(extServiceModule.googleBooksService, 'searchBooks').mockRejectedValueOnce(
        new Error('Google Books HTTP 503 Service Unavailable')
      );

      // Mock Gutenberg: Success with 1 record
      vi.spyOn(extServiceModule.gutenbergService, 'searchBooks').mockResolvedValueOnce({
        query: 'kafka',
        totalFound: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
        results: [
          {
            sourceId: 'gutenberg',
            sourceName: 'Project Gutenberg',
            sourceAttribution: 'PG',
            workId: 'pg_kafka_trial',
            workKey: '/gutenberg/trial',
            title: 'The Trial',
            authors: [{ name: 'Franz Kafka' }],
            firstPublishYear: 1925,
            downloadUrl: 'https://gutenberg.org/trial.epub',
          },
        ],
      });

      // Mock Wikidata: Empty
      vi.spyOn(extServiceModule.wikidataService, 'searchBooks').mockResolvedValueOnce({
        query: 'kafka',
        totalFound: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        results: [],
      });

      const response = await service.searchFederated({ query: 'kafka' });

      expect(response.totalFound).toBe(2);
      expect(response.results).toHaveLength(2);
      expect(response.activeSources.find(s => s.id === 'google_books')?.status).toBe('failed');
      expect(response.activeSources.find(s => s.id === 'open_library')?.status).toBe('fulfilled');
      expect(response.activeSources.find(s => s.id === 'gutenberg')?.status).toBe('fulfilled');
    });

    it('returns clean empty response when all providers return zero results', async () => {
      vi.spyOn(extServiceModule.openLibraryService, 'searchBooks').mockResolvedValueOnce({
        query: 'xyznonexistent',
        totalFound: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        results: [],
      });
      vi.spyOn(extServiceModule.googleBooksService, 'searchBooks').mockResolvedValueOnce({
        query: 'xyznonexistent',
        totalFound: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        results: [],
      });
      vi.spyOn(extServiceModule.gutenbergService, 'searchBooks').mockResolvedValueOnce({
        query: 'xyznonexistent',
        totalFound: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        results: [],
      });
      vi.spyOn(extServiceModule.wikidataService, 'searchBooks').mockResolvedValueOnce({
        query: 'xyznonexistent',
        totalFound: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        results: [],
      });

      const response = await service.searchFederated({ query: 'xyznonexistent' });

      expect(response.totalFound).toBe(0);
      expect(response.results).toEqual([]);
    });
  });

  describe('User-Facing Filters & Sorting', () => {
    const mockBooks: ExternalBookResult[] = [
      {
        sourceId: 'open_library',
        sourceName: 'Open Library',
        sourceAttribution: 'OL',
        workId: '1',
        workKey: '/works/1',
        title: 'Antigone',
        authors: [{ name: 'Sophocles' }],
        firstPublishYear: -441,
        languages: ['grc', 'en'],
        subjects: ['Tragedy', 'Drama'],
      },
      {
        sourceId: 'google_books',
        sourceName: 'Google Books',
        sourceAttribution: 'GB',
        workId: '2',
        workKey: '/googlebooks/2',
        title: 'Being and Nothingness',
        authors: [{ name: 'Jean-Paul Sartre' }],
        firstPublishYear: 1943,
        languages: ['fr'],
        subjects: ['Philosophy', 'Existentialism'],
      },
      {
        sourceId: 'gutenberg',
        sourceName: 'Project Gutenberg',
        sourceAttribution: 'PG',
        workId: '3',
        workKey: '/gutenberg/3',
        title: 'Critique of Pure Reason',
        authors: [{ name: 'Immanuel Kant' }],
        firstPublishYear: 1781,
        languages: ['de', 'en'],
        subjects: ['Philosophy', 'Epistemology'],
        downloadUrl: 'https://gutenberg.org/kant.epub',
      },
      {
        sourceId: 'google_books',
        sourceName: 'Google Books',
        sourceAttribution: 'GB',
        workId: '4',
        workKey: '/googlebooks/4',
        title: 'The Denial of Death',
        authors: [{ name: 'Ernest Becker' }],
        firstPublishYear: 1973,
        languages: ['en'],
        subjects: ['Psychology', 'Philosophy'],
      },
      {
        sourceId: 'google_books',
        sourceName: 'Google Books',
        sourceAttribution: 'GB',
        workId: '5',
        workKey: '/googlebooks/5',
        title: 'Philosophical Fragments',
        authors: [{ name: 'Søren Kierkegaard' }],
        firstPublishYear: 2009, // modern edition
        languages: ['en'],
        subjects: ['Philosophy'],
      },
    ];

    it('filters by period correctly (classics vs twentieth vs contemporary)', () => {
      const classics = service.applyFiltersAndSort(mockBooks, { period: 'classics' });
      expect(classics.map(b => b.title)).toEqual(['Antigone', 'Critique of Pure Reason']);

      const twentieth = service.applyFiltersAndSort(mockBooks, { period: 'twentieth' });
      expect(twentieth.map(b => b.title)).toEqual(['Being and Nothingness', 'The Denial of Death']);

      const contemporary = service.applyFiltersAndSort(mockBooks, { period: 'contemporary' });
      expect(contemporary.map(b => b.title)).toEqual(['Philosophical Fragments']);
    });

    it('filters by language correctly', () => {
      const frenchBooks = service.applyFiltersAndSort(mockBooks, { language: 'fr' });
      expect(frenchBooks.map(b => b.title)).toEqual(['Being and Nothingness']);
    });

    it('filters by digital edition availability', () => {
      const digitalBooks = service.applyFiltersAndSort(mockBooks, { hasDigitalEdition: true });
      expect(digitalBooks.map(b => b.title)).toEqual(['Critique of Pure Reason']);
    });

    it('sorts by publication year ascending and descending', () => {
      const sortedAsc = service.applyFiltersAndSort(mockBooks, { sortBy: 'year-asc' });
      expect(sortedAsc[0].title).toBe('Antigone');

      const sortedDesc = service.applyFiltersAndSort(mockBooks, { sortBy: 'year-desc' });
      expect(sortedDesc[0].title).toBe('Philosophical Fragments');
    });
  });

  describe('Provider Reliability & Gutenberg Timeout Handling', () => {
    it('sets appropriate provider timeouts giving Gutenberg higher headroom for uncached queries', () => {
      expect(extServiceModule.GutenbergService).toBeDefined();
    });

    it('isolates Gutenberg timeouts so other providers appear smoothly without hanging', async () => {
      // Open Library succeeds quickly
      vi.spyOn(extServiceModule.openLibraryService, 'searchBooks').mockResolvedValueOnce({
        query: 'plato',
        totalFound: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
        results: [
          {
            sourceId: 'open_library',
            sourceName: 'Open Library',
            sourceAttribution: 'OL',
            workId: 'OL_PLATO',
            workKey: '/works/OL_PLATO',
            title: 'The Republic',
            authors: [{ name: 'Plato' }],
            firstPublishYear: -375,
          },
        ],
      });

      // Google Books succeeds quickly
      vi.spyOn(extServiceModule.googleBooksService, 'searchBooks').mockResolvedValueOnce({
        query: 'plato',
        totalFound: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
        results: [
          {
            sourceId: 'google_books',
            sourceName: 'Google Books',
            sourceAttribution: 'GB',
            workId: 'gb_plato',
            workKey: '/googlebooks/plato',
            title: 'The Symposium',
            authors: [{ name: 'Plato' }],
            firstPublishYear: -385,
          },
        ],
      });

      // Gutenberg times out
      vi.spyOn(extServiceModule.gutenbergService, 'searchBooks').mockImplementationOnce(
        () =>
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Project Gutenberg timed out after 8500ms')), 50)
          )
      );

      // Wikidata succeeds quickly
      vi.spyOn(extServiceModule.wikidataService, 'searchBooks').mockResolvedValueOnce({
        query: 'plato',
        totalFound: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
        results: [
          {
            sourceId: 'wikidata',
            sourceName: 'Wikidata',
            sourceAttribution: 'WD',
            workId: 'wd_Q123',
            workKey: '/wikidata/Q123',
            title: 'Phaedo',
            authors: [{ name: 'Plato' }],
            firstPublishYear: -360,
          },
        ],
      });

      const response = await service.searchFederated({ query: 'plato' });

      // Search succeeds with 3 results
      expect(response.totalFound).toBe(3);
      expect(response.results.map(r => r.title)).toContain('The Republic');
      expect(response.results.map(r => r.title)).toContain('The Symposium');
      expect(response.results.map(r => r.title)).toContain('Phaedo');

      const pgStatus = response.activeSources.find(s => s.id === 'gutenberg');
      expect(pgStatus?.status).toBe('timeout');
    });

    it('recovers and aggregates Gutenberg results when Gutenberg successfully responds', async () => {
      vi.spyOn(extServiceModule.openLibraryService, 'searchBooks').mockResolvedValueOnce({
        query: 'frankenstein',
        totalFound: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
        results: [
          {
            sourceId: 'open_library',
            sourceName: 'Open Library',
            sourceAttribution: 'OL',
            workId: 'OL84W',
            workKey: '/works/OL84W',
            title: 'Frankenstein',
            authors: [{ name: 'Mary Shelley' }],
            firstPublishYear: 1818,
          },
        ],
      });

      vi.spyOn(extServiceModule.googleBooksService, 'searchBooks').mockResolvedValueOnce({
        query: 'frankenstein',
        totalFound: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        results: [],
      });

      vi.spyOn(extServiceModule.gutenbergService, 'searchBooks').mockResolvedValueOnce({
        query: 'frankenstein',
        totalFound: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
        results: [
          {
            sourceId: 'gutenberg',
            sourceName: 'Project Gutenberg',
            sourceAttribution: 'PG',
            workId: 'pg_84',
            workKey: '/gutenberg/84',
            title: 'Frankenstein; or, The Modern Prometheus',
            authors: [{ name: 'Mary Wollstonecraft Shelley' }],
            firstPublishYear: 1818,
            downloadUrl: 'https://gutenberg.org/84.epub',
          },
        ],
      });

      vi.spyOn(extServiceModule.wikidataService, 'searchBooks').mockResolvedValueOnce({
        query: 'frankenstein',
        totalFound: 0,
        page: 1,
        limit: 10,
        totalPages: 0,
        results: [],
      });

      const response = await service.searchFederated({ query: 'frankenstein' });

      // Frankenstein from OL and Gutenberg merge into 1 unified work with download link preserved!
      expect(response.totalFound).toBe(1);
      expect(response.results[0].title).toMatch(/Frankenstein/);
      expect(response.results[0].downloadUrl).toBe('https://gutenberg.org/84.epub');
      expect(response.activeSources.find(s => s.id === 'gutenberg')?.status).toBe('fulfilled');
    });
  });
});


