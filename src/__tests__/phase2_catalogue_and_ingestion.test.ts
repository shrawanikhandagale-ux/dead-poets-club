import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { catalogueService } from '../services/catalogueService';
import {
  validateCoverUrl,
  externalResultToCanonical,
  ApiBatchIngestor,
} from '../../scripts/ingestion/apiSourceAdapters';
import { IngestionPersistenceService } from '../../scripts/ingestion/ingestionPersistence';

describe('Phase 2: Catalogue Expansion, Pagination, Normalization & Idempotency', () => {
  beforeEach(() => {
    catalogueService.clearCache();
    vi.restoreAllMocks();
  });

  describe('1. Paginated Catalogue & Search', () => {
    it('paginates catalogue results and returns total counts and genres', async () => {
      const page1 = await catalogueService.getBooksPaginated({ page: 1, pageSize: 12, sortBy: 'rating' });
      expect(page1.books.length).toBeGreaterThan(0);
      expect(page1.books.length).toBeLessThanOrEqual(12);
      expect(page1.total).toBeGreaterThanOrEqual(34);
      expect(page1.totalPages).toBeGreaterThanOrEqual(3);
      expect(page1.availableGenres).toContain('All');
    });

    it('filters by genre and searches by title/author', async () => {
      const poetryPage = await catalogueService.getBooksPaginated({ genre: 'Poetry', pageSize: 24 });
      expect(poetryPage.books.length).toBeGreaterThan(0);
      expect(poetryPage.books.every(b => b.genres.some(g => g.toLowerCase().includes('poetry')))).toBe(true);

      const searchRes = await catalogueService.getBooksPaginated({ search: 'Secret History', pageSize: 24 });
      expect(searchRes.books.some(b => b.title.includes('Secret History'))).toBe(true);
    });

    it('preserves legacy b1..b34 ID compatibility', async () => {
      const book = await catalogueService.getBookById('b1');
      expect(book).not.toBeNull();
      expect(book?.title).toBe('The Secret History');
    });
  });

  describe('2. Cover Validation & Metadata Normalization', () => {
    it('normalizes http cover URLs to https and rejects placeholders', () => {
      expect(validateCoverUrl('http://covers.openlibrary.org/b/id/123-L.jpg')).toBe(
        'https://covers.openlibrary.org/b/id/123-L.jpg'
      );
      expect(validateCoverUrl('https://books.google.com/image_not_available.gif')).toBeUndefined();
      expect(validateCoverUrl('')).toBeUndefined();
      expect(validateCoverUrl('ftp://invalid.example/cover.jpg')).toBeUndefined();
    });

    it('gracefully normalizes external records with missing metadata', () => {
      const bundle = externalResultToCanonical({
        sourceId: 'gutenberg',
        sourceName: 'Project Gutenberg',
        sourceAttribution: 'Public domain via Gutendex',
        workId: 'pg_999',
        workKey: '/gutenberg/999',
        title: 'Leaves of Grass: Selected Verse',
        authors: [],
        subjects: ['Poetry', 'American literature'],
      });

      expect(bundle.author.displayName).toBe('Unknown Author');
      expect(bundle.work.title).toBe('Leaves of Grass');
      expect(bundle.work.subtitle).toBe('Selected Verse');
      expect(bundle.work.mappedGenreSlugs).toContain('poetry');
      expect(bundle.edition).toBeUndefined();
    });
  });

  describe('3. Repeated API Ingestion Idempotency', () => {
    it('prevents duplicate insertions when the same external batch is ingested twice', async () => {
      const mockFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({
          docs: [
            {
              key: '/works/OL12345W',
              title: 'The Symposium',
              author_name: ['Plato'],
              author_key: ['/authors/OL1A'],
              first_publish_year: 1892,
              isbn: ['9780140449273'],
              subject: ['Philosophy', 'Classics'],
            },
          ],
        }),
      } as any);

      const persistence = new IngestionPersistenceService({ dryRun: true });
      const ingestor = new ApiBatchIngestor(persistence, true);

      const firstRun = await ingestor.ingestQuery({
        query: 'Symposium',
        sources: ['open_library'],
        limitPerSource: 5,
      });
      expect(firstRun.insertedWorks).toBe(1);
      expect(firstRun.skippedRecords).toBe(0);

      const secondRun = await ingestor.ingestQuery({
        query: 'Symposium',
        sources: ['open_library'],
        limitPerSource: 5,
      });
      expect(secondRun.insertedWorks).toBe(0);
      expect(secondRun.skippedRecords).toBeGreaterThanOrEqual(1);

      mockFetch.mockRestore();
    });
  });

  describe('4. Phase 2.2 Regression: Preloaded Author Dedupe, Canonical Edition Collision & SQL Safety', () => {
    it('matches pre-existing work by normalized title + author from work_authors preload', async () => {
      const mockClient: any = {
        from: vi.fn((table: string) => {
          if (table === 'metadata_sources') {
            return {
              select: vi.fn().mockResolvedValue({
                data: [{ id: 'src-ol', source_key: 'open_library' }],
              }),
            };
          }
          if (table === 'authors') {
            return {
              select: vi.fn().mockResolvedValue({
                data: [{ id: 'auth-1', display_name: 'Oscar Wilde', slug: 'oscar-wilde', source_record_id: 'OL1A' }],
              }),
            };
          }
          if (table === 'works') {
            return {
              select: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'work-existing-1',
                    title: 'The Picture of Dorian Gray',
                    source_record_id: 'OL_SEED_3',
                    work_authors: [{ display_order: 0, author: { display_name: 'Oscar Wilde' } }],
                  },
                ],
              }),
            };
          }
          if (table === 'editions') {
            return {
              select: vi.fn().mockResolvedValue({
                data: [
                  {
                    id: 'ed-existing-1',
                    work_id: 'work-existing-1',
                    isbn_10: null,
                    isbn_13: '9780141439570',
                    source_record_id: 'OL_ED_SEED_3',
                    is_canonical_edition: true,
                  },
                ],
              }),
            };
          }
          if (table === 'external_identifiers') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    maybeSingle: vi.fn().mockResolvedValue({ data: null }),
                  }),
                }),
              }),
              insert: vi.fn().mockResolvedValue({ error: null }),
            };
          }
          return { select: vi.fn().mockResolvedValue({ data: [] }) };
        }),
      };

      const persistence = new IngestionPersistenceService({ client: mockClient });
      await persistence.initialize();

      const res = await persistence.persistWork(
        {
          openLibraryKey: '/works/OL_NEW_KEY_999',
          title: 'The Picture of Dorian Gray',
          description: '',
          subjects: [],
          mappedGenreSlugs: ['classics'],
          authors: [{ authorKey: 'OL1A', authorName: 'Oscar Wilde', role: 'author', displayOrder: 0 }],
          enrichmentStatus: 'partially_enriched',
          qualityScore: 0.7,
          provenance: {},
        },
        'open_library'
      );

      expect(res.isNew).toBe(false);
      expect(res.id).toBe('work-existing-1');
      expect(persistence.hasCanonicalEdition('work-existing-1')).toBe(true);
    });

    it('prevents inserting a second canonical edition and handles 23505 safely without hiding other errors', async () => {
      const editionInsertMock = vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({ data: { id: 'ed-new-1' }, error: null }),
        }),
      });

      const mockClient: any = {
        from: vi.fn((table: string) => {
          if (table === 'editions') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    maybeSingle: vi.fn().mockResolvedValue({ data: null }),
                  }),
                }),
              }),
              insert: editionInsertMock,
            };
          }
          if (table === 'external_identifiers') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    maybeSingle: vi.fn().mockResolvedValue({ data: null }),
                  }),
                }),
              }),
              insert: vi.fn().mockResolvedValue({ error: null }),
            };
          }
          return { select: vi.fn().mockResolvedValue({ data: [] }) };
        }),
      };

      const persistence = new IngestionPersistenceService({ client: mockClient });

      // 1. New work receives its first canonical edition
      const firstEd = await persistence.persistEdition(
        {
          openLibraryKey: 'ed_first_1',
          workId: 'work-new-1',
          workKey: '/works/new1',
          languageCode: 'en',
          format: 'paperback',
          isCanonicalEdition: true,
          enrichmentStatus: 'curated',
          provenance: {},
        },
        'open_library'
      );
      expect(firstEd.isNew).toBe(true);
      expect(editionInsertMock).toHaveBeenCalledTimes(1);

      // 2. Attempting a second canonical edition for the same work is skipped without downgrading or inserting
      const secondEd = await persistence.persistEdition(
        {
          openLibraryKey: 'ed_second_2',
          workId: 'work-new-1',
          workKey: '/works/new1',
          languageCode: 'en',
          format: 'paperback',
          isCanonicalEdition: true,
          enrichmentStatus: 'curated',
          provenance: {},
        },
        'google_books'
      );
      expect(secondEd.isNew).toBe(false);
      expect(editionInsertMock).toHaveBeenCalledTimes(1);

      // 3. Unrelated DB errors on insert are still thrown (never hidden)
      const failingClient: any = {
        from: vi.fn((table: string) => {
          if (table === 'editions') {
            return {
              select: vi.fn().mockReturnValue({
                eq: vi.fn().mockReturnValue({
                  eq: vi.fn().mockReturnValue({
                    maybeSingle: vi.fn().mockResolvedValue({ data: null }),
                  }),
                }),
              }),
              insert: vi.fn().mockReturnValue({
                select: vi.fn().mockReturnValue({
                  single: vi.fn().mockResolvedValue({
                    data: null,
                    error: { code: '42501', message: 'permission denied' },
                  }),
                }),
              }),
            };
          }
          return {};
        }),
      };
      const failingPersistence = new IngestionPersistenceService({ client: failingClient });
      await expect(
        failingPersistence.persistEdition(
          {
            openLibraryKey: 'ed_fail_1',
            workId: 'work-fail-1',
            workKey: '/works/fail1',
            languageCode: 'en',
            format: 'paperback',
            isCanonicalEdition: true,
            enrichmentStatus: 'curated',
            provenance: {},
          },
          'open_library'
        )
      ).rejects.toMatchObject({ code: '42501' });
    });

    it('handles literal % and _ in search queries safely', async () => {
      const res = await catalogueService.getBooksPaginated({
        search: '100%_test',
        pageSize: 12,
      });
      expect(Array.isArray(res.books)).toBe(true);
      expect(res.page).toBe(1);
    });

    it('verifies Phase 2 SQL migration has separate Flashcard policies and ILIKE escaping', () => {
      const sqlPath = path.resolve('supabase/pending/20261130000001_phase2_catalogue_search_and_content.sql');
      const sql = fs.readFileSync(sqlPath, 'utf8');

      expect(sql).not.toMatch(/Owner Manage Flashcards[\s\S]*FOR ALL/i);
      expect(sql).toMatch(/CREATE POLICY "Owner Insert Flashcards" ON public\.flashcards[\s\S]*FOR INSERT TO authenticated/i);
      expect(sql).toMatch(/CREATE POLICY "Owner Update Flashcards" ON public\.flashcards[\s\S]*FOR UPDATE TO authenticated[\s\S]*USING[\s\S]*WITH CHECK/i);
      expect(sql).toMatch(/CREATE POLICY "Owner Delete Flashcards" ON public\.flashcards[\s\S]*FOR DELETE TO authenticated/i);
      expect(sql).toMatch(/ESCAPE '\\'/i);
    });
  });

  describe('5. Phase 2.4 Hardening: Timeout/Abort Handling & api_batch Telemetry', () => {
    it('handles source timeout/abort cleanly without corrupting other sources and logs api_batch job_type', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
        const u = String(url);
        if (u.includes('openlibrary.org')) {
          const timeoutErr = new Error('The operation was aborted due to timeout');
          timeoutErr.name = 'TimeoutError';
          throw timeoutErr;
        }
        return {
          ok: true,
          json: async () => ({
            results: [
              {
                id: 99901,
                title: 'Sonnets to Orpheus',
                authors: [{ name: 'Rainer Maria Rilke' }],
                languages: ['de'],
                subjects: ['Poetry'],
                formats: { 'image/jpeg': 'https://www.gutenberg.org/cache/epub/99901/pg99901.cover.medium.jpg' },
              },
            ],
          }),
        } as any;
      });

      const persistence = new IngestionPersistenceService({ dryRun: true });
      const saveCheckpointSpy = vi.spyOn(persistence, 'saveJobCheckpoint');
      const logErrorSpy = vi.spyOn(persistence, 'logIngestionError');
      const ingestor = new ApiBatchIngestor(persistence, true);

      const res = await ingestor.ingestQuery({
        query: 'Rilke',
        sources: ['open_library', 'gutenberg'],
        limitPerSource: 2,
      });

      // Open Library timed out and was recorded in errors, while Gutenberg still succeeded cleanly
      expect(res.errors.length).toBe(1);
      expect(res.errors[0].sourceKey).toBe('open_library');
      expect(res.errors[0].message).toMatch(/timed out/i);
      expect(res.insertedWorks).toBe(1);
      expect(res.insertedEditions).toBe(1);

      expect(logErrorSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          sourceKey: 'open_library',
          errorCode: 'API_TIMEOUT',
        })
      );

      expect(saveCheckpointSpy).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        'completed',
        'api_batch',
        expect.stringContaining('open_library:')
      );

      fetchSpy.mockRestore();
    });
  });
});
