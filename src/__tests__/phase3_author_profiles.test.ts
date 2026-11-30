import { describe, it, expect, vi, beforeEach } from 'vitest';
import { authorService } from '../services/authorService';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { IngestionPersistenceService } from '../../scripts/ingestion/ingestionPersistence';

describe('Phase 3: Author Profiles, Bookshelf Works & Literary Content', () => {
  beforeEach(() => {
    authorService.clearCache();
    vi.restoreAllMocks();
  });

  describe('1. Live Author Directory & Relationships', () => {
    it('fetches real authors from the catalogue and caches results', async () => {
      const authors = await authorService.getAuthorsList();
      expect(authors.length).toBeGreaterThan(20);
      expect(authors.some(a => a.displayName.includes('Rilke'))).toBe(true);

      // Second call uses cache cleanly
      const cached = await authorService.getAuthorsList();
      expect(cached.length).toBe(authors.length);
    });

    it('resolves author profile by slug, display name, and special characters', async () => {
      const bySlug = await authorService.getAuthorProfile('tartt');
      expect(bySlug).not.toBeNull();
      expect(bySlug?.author.displayName).toBe('Donna Tartt');
      expect(bySlug?.works.length).toBeGreaterThanOrEqual(1);
      expect(bySlug?.works.some(w => w.title === 'The Secret History')).toBe(true);
      expect(bySlug?.quotes.length).toBeGreaterThanOrEqual(1);
      expect(bySlug?.quotes[0].sourceAttribution).toContain('The Secret History');

      // Special characters / accented name lookup
      const bronte = await authorService.getAuthorProfile('Emily Brontë');
      expect(bronte).not.toBeNull();
      expect(bronte?.works.some(w => w.title === 'Wuthering Heights')).toBe(true);
    });

    it('resolves newly ingested Rainer Maria Rilke works and verified quotes', async () => {
      const rilke = await authorService.getAuthorProfile('Rainer Maria Rilke');
      expect(rilke).not.toBeNull();
      expect(rilke?.works.length).toBeGreaterThanOrEqual(2);
      expect(rilke?.works.some(w => w.title === 'Letters to a Young Poet')).toBe(true);
      expect(rilke?.quotes.some(q => q.quoteText.includes('Let life happen to you'))).toBe(true);
    });
  });

  describe('2. Empty, Missing & Error States', () => {
    it('returns null for an unknown author identifier', async () => {
      const missing = await authorService.getAuthorProfile('nonexistent_poet_xyz_999');
      expect(missing).toBeNull();
    });

    it('throws an explicit error when authors query fails so UI error state can render', async () => {
      if (!isSupabaseConfigured || !supabase) return;

      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        if (table === 'authors') {
          return {
            select: vi.fn().mockReturnValue({
              order: vi.fn().mockResolvedValue({
                data: null,
                error: { message: 'connection timeout' },
              }),
            }),
          } as any;
        }
        return {} as any;
      }) as any);

      await expect(authorService.getAuthorsList()).rejects.toThrow(/Failed to load authors directory/);
    });

    it('gracefully handles unavailable flashcards without breaking author profile', async () => {
      if (!isSupabaseConfigured || !supabase) return;

      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        if (table === 'authors') {
          return {
            select: vi.fn().mockReturnValue({
              ilike: vi.fn().mockReturnValue({
                data: [],
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: '11111111-1111-1111-1111-111111111111',
                    slug: 'test-poet',
                    display_name: 'Test Poet',
                    sort_name: 'Poet, Test',
                    biography: '',
                  },
                  error: null,
                }),
              }),
            }),
          } as any;
        }
        if (table === 'work_authors') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    work_id: '22222222-2222-2222-2222-222222222222',
                    work: {
                      id: '22222222-2222-2222-2222-222222222222',
                      title: 'Test Verse',
                      description: '',
                      editions: [],
                      work_authors: [],
                      work_genres: [],
                    },
                  },
                ],
                error: null,
              }),
            }),
          } as any;
        }
        if (table === 'quotes') {
          return {
            select: vi.fn().mockReturnValue({
              or: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          } as any;
        }
        if (table === 'flashcards') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: null,
                error: { message: 'permission denied for table flashcards' },
              }),
            }),
          } as any;
        }
        return {} as any;
      }) as any);

      const bundle = await authorService.getAuthorProfile('test-poet');
      expect(bundle).not.toBeNull();
      expect(bundle?.author.displayName).toBe('Test Poet');
      expect(bundle?.works.length).toBe(1);
      expect(bundle?.flashcards).toEqual([]);
      expect(bundle?.quotes).toEqual([]);
    });
  });

  describe('3. Phase 3.1 Canonical Author Identity & Deduplication', () => {
    it('resolves a merged/legacy slug via author_aliases while preserving works', async () => {
      if (!isSupabaseConfigured || !supabase) return;

      const canonicalId = '801a1407-2829-4723-9f55-ec6d41006ae6';
      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        if (table === 'authors') {
          return {
            select: vi.fn().mockReturnValue({
              ilike: vi.fn().mockReturnValue({
                data: [],
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
                limit: vi.fn().mockReturnValue({
                  maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
                }),
              }),
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: {
                    id: canonicalId,
                    slug: 'rilke',
                    display_name: 'Rainer Maria Rilke',
                    sort_name: 'Rilke, Rainer Maria',
                    biography: 'Bohemian-Austrian poet.',
                  },
                  error: null,
                }),
              }),
            }),
          } as any;
        }
        if (table === 'author_aliases') {
          return {
            select: vi.fn().mockReturnValue({
              ilike: vi.fn().mockReturnValue({
                limit: vi.fn().mockReturnValue({
                  maybeSingle: vi.fn().mockResolvedValue({
                    data: { author_id: canonicalId },
                    error: null,
                  }),
                }),
              }),
            }),
          } as any;
        }
        if (table === 'work_authors') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [
                  {
                    work_id: 'w-1',
                    work: {
                      id: 'w-1',
                      legacy_code: 'b34',
                      title: 'Letters to a Young Poet',
                      description: '',
                      editions: [],
                      work_authors: [],
                      work_genres: [],
                    },
                  },
                ],
                error: null,
              }),
            }),
          } as any;
        }
        if (table === 'quotes') {
          return {
            select: vi.fn().mockReturnValue({
              or: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          } as any;
        }
        return { select: vi.fn().mockReturnValue({ in: vi.fn().mockResolvedValue({ data: [] }) }) } as any;
      }) as any);

      const resolved = await authorService.getAuthorProfile('rilke-rainer-maria');
      expect(resolved).not.toBeNull();
      expect(resolved?.author.id).toBe(canonicalId);
      expect(resolved?.author.slug).toBe('rilke');
      expect(resolved?.works.some(w => w.title === 'Letters to a Young Poet')).toBe(true);
    });

    it('reuses canonical author by normalized name/alias during ingestion and refuses to merge distinct birthYears', async () => {
      const persistence = new IngestionPersistenceService({ dryRun: true });

      const first = await persistence.persistAuthor(
        {
          slug: 'alexandre-dumas',
          displayName: 'Alexandre Dumas',
          sortName: 'Dumas, Alexandre',
          biography: '',
          birthYear: 1802,
          openLibraryKey: 'OL100A',
          aliases: [],
          enrichmentStatus: 'canonical',
          qualityScore: 1,
        },
        'open_library'
      );
      expect(first.isNew).toBe(true);

      // Same person from Gutenberg ("Dumas, Alexandre" normalized) with matching birthYear -> reused
      const samePerson = await persistence.persistAuthor(
        {
          slug: 'dumas-alexandre',
          displayName: 'Alexandre Dumas',
          sortName: 'Dumas, Alexandre',
          biography: '',
          birthYear: 1802,
          openLibraryKey: 'pg_auth_1184',
          aliases: [],
          enrichmentStatus: 'partially_enriched',
          qualityScore: 0.7,
        },
        'gutenberg'
      );
      expect(samePerson.isNew).toBe(false);
      expect(samePerson.id).toBe(first.id);

      // Different person with same name but conflicting birthYear (1824 vs 1802) -> NOT merged
      const differentPerson = await persistence.persistAuthor(
        {
          slug: 'alexandre-dumas-fils',
          displayName: 'Alexandre Dumas',
          sortName: 'Dumas, Alexandre',
          biography: '',
          birthYear: 1824,
          openLibraryKey: 'OL200A',
          aliases: [],
          enrichmentStatus: 'partially_enriched',
          qualityScore: 0.7,
        },
        'open_library'
      );
      expect(differentPerson.isNew).toBe(true);
      expect(differentPerson.id).not.toBe(first.id);
    });
  });
});
