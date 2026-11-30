// ==============================================================================
// DEAD POETS CLUB (DPC) — INGESTION PERSISTENCE SERVICE
// ==============================================================================

import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  CanonicalAuthor,
  CanonicalWork,
  CanonicalEdition,
  IngestionJobStatus,
  IngestionJobType,
  IngestionMetrics,
  DeduplicationMatch,
} from '../../src/types/ingestion';
import { CatalogueNormalizer } from '../../src/services/catalogueNormalizer';
import { SEED_BOOKS } from '../../src/data/seedBooks';

export interface PersistenceResult {
  insertedAuthors: number;
  updatedAuthors: number;
  insertedWorks: number;
  updatedWorks: number;
  insertedEditions: number;
  updatedEditions: number;
  skippedRecords: number;
  duplicateCandidates: Array<{
    title: string;
    reason: string;
    confidence: number;
  }>;
  errors: Array<{
    sourceKey: string;
    message: string;
  }>;
}

export class IngestionPersistenceService {
  private client: SupabaseClient | null = null;
  private openLibrarySourceId: string | null = null;
  private sourceIds = new Map<string, string>();
  private isDryRun: boolean = false;

  // In-memory cache of existing catalogue items for fast deduplication & ID resolution
  private existingAuthors = new Map<string, { id: string; name: string; slug: string; olKey?: string; birthYear?: number }>();
  private existingAuthorNames = new Map<string, { id: string; name: string; slug: string; birthYear?: number }>();
  private existingWorks = new Map<string, { id: string; title: string; author?: string; olKey?: string }>();
  private existingEditions = new Map<string, { id: string; isbn13?: string; olKey?: string }>();
  private existingIsbns = new Set<string>();
  private worksWithCanonicalEdition = new Set<string>();

  constructor(options?: {
    supabaseUrl?: string;
    supabaseServiceKey?: string;
    dryRun?: boolean;
    client?: SupabaseClient;
  }) {
    this.isDryRun = options?.dryRun ?? false;

    if (options?.client) {
      this.client = options.client;
    } else {
      const url =
        options?.supabaseUrl ||
        process.env.SUPABASE_URL ||
        process.env.VITE_SUPABASE_URL ||
        'https://qdnleqyiymddxoesicvj.supabase.co';

      const key =
        options?.supabaseServiceKey ||
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.SUPABASE_SERVICE_KEY ||
        process.env['SUPABASE_SERVICE_ROLE+KEY'] ||
        process.env.VITE_SUPABASE_ANON_KEY;

      if (url && key) {
        this.client = createClient(url, key, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
      }
    }
  }

  /**
   * Initializes source UUID and preloads existing catalogue for deduplication
   */
  public async initialize(): Promise<void> {
    if (this.isDryRun) {
      for (const b of SEED_BOOKS) {
        if (b.isbn) this.existingIsbns.add(b.isbn);
      }
      return;
    }

    if (!this.client) return;

    try {
      // 1. Fetch all metadata sources
      const { data: sourcesData } = await this.client
        .from('metadata_sources')
        .select('id, source_key');

      if (sourcesData) {
        for (const s of sourcesData) {
          this.sourceIds.set(s.source_key, s.id);
        }
        this.openLibrarySourceId = this.sourceIds.get('open_library') || null;
      }

      // 2. Preload existing authors, aliases, and author external identifiers
      const { data: authorsData } = await this.client
        .from('authors')
        .select('id, display_name, slug, source_record_id, birth_year, enrichment_status');

      if (authorsData) {
        const authorById = new Map<string, { id: string; name: string; slug: string; olKey?: string; birthYear?: number }>();

        // Prefer canonical / earliest rows when indexing by normalized name
        const sortedAuthors = (authorsData as any[]).slice().sort((a, b) => {
          if (a.enrichment_status === 'canonical' && b.enrichment_status !== 'canonical') return -1;
          if (b.enrichment_status === 'canonical' && a.enrichment_status !== 'canonical') return 1;
          return 0;
        });

        for (const a of sortedAuthors) {
          const entry = {
            id: a.id,
            name: a.display_name,
            slug: a.slug,
            olKey: a.source_record_id,
            birthYear: typeof a.birth_year === 'number' ? a.birth_year : undefined,
          };
          authorById.set(a.id, entry);
          this.existingAuthors.set(a.slug, entry);
          if (a.source_record_id) {
            this.existingAuthors.set(a.source_record_id.replace(/^\/authors\//, ''), entry);
          }
          const normName = CatalogueNormalizer.normalizeAuthorName(a.display_name).displayName.toLowerCase();
          if (normName && !this.existingAuthorNames.has(normName)) {
            this.existingAuthorNames.set(normName, entry);
          }
        }

        // Preload all author external_identifiers so merged/multi-ID provider keys resolve directly
        try {
          const { data: extAuthorRows } = await this.client
            .from('external_identifiers')
            .select('author_id, external_key');

          if (extAuthorRows) {
            for (const ext of extAuthorRows as any[]) {
              if (!ext.author_id) continue;
              const entry = authorById.get(ext.author_id);
              const cleanKey = String(ext.external_key || '').replace(/^\/authors\//, '').trim();
              if (entry && cleanKey && !this.existingAuthors.has(cleanKey)) {
                this.existingAuthors.set(cleanKey, entry);
              }
            }
          }
        } catch {
          // Non-blocking if external_identifiers is unavailable in minimal test mocks
        }
      }

      const { data: aliasRows } = await this.client
        .from('author_aliases')
        .select('author_id, alias_name');

      if (aliasRows) {
        for (const al of aliasRows as any[]) {
          const key = String(al.alias_name || '').trim().toLowerCase();
          if (key && !this.existingAuthorNames.has(key)) {
            this.existingAuthorNames.set(key, {
              id: al.author_id,
              name: al.alias_name,
              slug: key,
            });
          }
        }
      }

      // 3. Preload existing works with primary author & external identifiers
      const { data: worksData } = await this.client
        .from('works')
        .select('id, title, source_record_id, work_authors(display_order, author:authors(display_name))');

      if (worksData) {
        for (const w of worksData as any[]) {
          const sortedAuthors = (w.work_authors || [])
            .slice()
            .sort((a: any, b: any) => (a.display_order ?? 0) - (b.display_order ?? 0));
          const primaryAuthor = sortedAuthors[0]?.author?.display_name || undefined;

          const normKey = CatalogueNormalizer.normalizeTitle(w.title).normalizedKey;
          this.existingWorks.set(normKey, {
            id: w.id,
            title: w.title,
            author: primaryAuthor,
            olKey: w.source_record_id,
          });
          if (w.source_record_id) {
            this.existingWorks.set(w.source_record_id.replace(/^\/works\//, ''), {
              id: w.id,
              title: w.title,
              author: primaryAuthor,
              olKey: w.source_record_id,
            });
          }
        }
      }

      // 4. Preload existing editions, ISBNs & canonical-edition ownership
      const { data: editionsData } = await this.client
        .from('editions')
        .select('id, work_id, isbn_10, isbn_13, source_record_id, is_canonical_edition');

      if (editionsData) {
        for (const e of editionsData as any[]) {
          if (e.isbn_10) this.existingIsbns.add(e.isbn_10);
          if (e.isbn_13) this.existingIsbns.add(e.isbn_13);
          if (e.is_canonical_edition && e.work_id) {
            this.worksWithCanonicalEdition.add(e.work_id);
          }
          if (e.source_record_id) {
            this.existingEditions.set(e.source_record_id.replace(/^\/books\//, ''), {
              id: e.id,
              isbn13: e.isbn_13,
              olKey: e.source_record_id,
            });
          }
        }
      }
    } catch (err) {
      console.warn('IngestionPersistenceService initialize warning:', err);
    }
  }

  public getSourceId(sourceKey: string = 'open_library'): string | null {
    return this.sourceIds.get(sourceKey) || this.openLibrarySourceId;
  }

  public hasCanonicalEdition(workId: string): boolean {
    return this.worksWithCanonicalEdition.has(workId);
  }

  /**
   * Persists or updates an author idempotently
   */
  public async persistAuthor(
    author: CanonicalAuthor,
    sourceKey: string = 'open_library'
  ): Promise<{ id: string; isNew: boolean }> {
    const cleanOlKey = author.openLibraryKey.replace(/^\/(authors|gutenberg|wikidata)\//, '');
    const normDisplayName = CatalogueNormalizer.normalizeAuthorName(author.displayName).displayName.toLowerCase();

    const cachedByKey = this.existingAuthors.get(cleanOlKey) || this.existingAuthors.get(author.slug);
    if (cachedByKey) {
      return { id: cachedByKey.id, isNew: false };
    }

    // Exact normalized name / alias match (guarded by birthYear compatibility so distinct authors are never merged)
    const cachedByName = normDisplayName ? this.existingAuthorNames.get(normDisplayName) : undefined;
    if (cachedByName) {
      const birthYearsConflict =
        typeof author.birthYear === 'number' &&
        typeof cachedByName.birthYear === 'number' &&
        Math.abs(author.birthYear - cachedByName.birthYear) > 2;

      if (!birthYearsConflict) {
        this.existingAuthors.set(cleanOlKey, cachedByName);
        if (!this.isDryRun && this.client) {
          await this.linkExternalIdentifier('author', cachedByName.id, cleanOlKey, sourceKey);
          if (author.slug && author.slug !== cachedByName.slug) {
            try {
              await this.client
                .from('author_aliases')
                .upsert(
                  { author_id: cachedByName.id, alias_name: author.slug, alias_type: 'variant' },
                  { onConflict: 'author_id,alias_name' }
                );
            } catch {
              // Non-blocking alias preservation
            }
          }
        }
        return { id: cachedByName.id, isNew: false };
      }
    }

    if (this.isDryRun || !this.client) {
      const mockId = `mock_author_${author.slug}`;
      const entry = {
        id: mockId,
        name: author.displayName,
        slug: author.slug,
        olKey: cleanOlKey,
        birthYear: author.birthYear,
      };
      this.existingAuthors.set(cleanOlKey, entry);
      this.existingAuthors.set(author.slug, entry);
      if (normDisplayName) this.existingAuthorNames.set(normDisplayName, entry);
      return { id: mockId, isNew: true };
    }

    // Insert new author
    let deathYear = author.deathYear || null;
    if (author.birthYear && deathYear && deathYear < author.birthYear) {
      deathYear = null;
    }

    const targetSourceId = this.getSourceId(sourceKey);

    const authorPayload: any = {
      slug: author.slug,
      display_name: author.displayName,
      sort_name: author.sortName,
      biography: author.biography || '',
      birth_year: author.birthYear || null,
      death_year: deathYear,
      portrait_url: author.portraitUrl || null,
      source_id: targetSourceId,
      source_record_id: cleanOlKey,
      provenance: {
        source: sourceKey,
        source_key: author.openLibraryKey,
        ingested_at: new Date().toISOString(),
      },
      enrichment_status: author.enrichmentStatus || 'partially_enriched',
      quality_score: author.qualityScore || 0.60,
    };

    const { data, error } = await this.client
      .from('authors')
      .insert(authorPayload)
      .select('id')
      .single();

    if (error) {
      // If collision on slug with different name, make slug unique with suffix
      if (error.code === '23505') {
        const uniqueSlug = `${author.slug}-${cleanOlKey.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
        authorPayload.slug = uniqueSlug;
        const retry = await this.client
          .from('authors')
          .insert(authorPayload)
          .select('id')
          .single();

        if (retry.error) throw retry.error;
        const authorId = retry.data.id;
        await this.linkExternalIdentifier('author', authorId, cleanOlKey, sourceKey);
        this.existingAuthors.set(cleanOlKey, { id: authorId, name: author.displayName, slug: uniqueSlug });
        return { id: authorId, isNew: true };
      }
      throw error;
    }

    const authorId = data.id;
    await this.linkExternalIdentifier('author', authorId, cleanOlKey, sourceKey);
    this.existingAuthors.set(cleanOlKey, { id: authorId, name: author.displayName, slug: author.slug });

    return { id: authorId, isNew: true };
  }

  /**
   * Persists a canonical work and its links (authors, genres, subjects, external_identifiers)
   */
  public async persistWork(
    work: CanonicalWork,
    sourceKey: string = 'open_library'
  ): Promise<{ id: string; isNew: boolean; match?: DeduplicationMatch }> {
    const cleanOlKey = work.openLibraryKey.replace(/^\/(works|gutenberg|wikidata)\//, '');
    const titleNorm = CatalogueNormalizer.normalizeTitle(work.title);

    // Fast O(1) Open Library Key check
    const cachedWork = this.existingWorks.get(cleanOlKey);
    if (cachedWork) {
      return {
        id: cachedWork.id,
        isNew: false,
        match: {
          matchLevel: 'exact_external_id',
          matchedEntityId: cachedWork.id,
          confidence: 1.0,
          reason: `Exact Open Library external identifier match: ${cleanOlKey}`,
          candidateTitle: cachedWork.title,
        },
      };
    }

    // Deduplication check
    const existingList = Array.from(this.existingWorks.values()).map(w => ({
      id: w.id,
      title: w.title,
      author: w.author,
      openLibraryKey: w.olKey,
    }));

    const primaryAuthorName = work.authors[0]?.authorName;
    const match = CatalogueNormalizer.detectDuplicates(
      {
        openLibraryKey: cleanOlKey,
        title: work.title,
        author: primaryAuthorName,
      },
      existingList
    );

    // Exact identifier match -> existing work
    if (match.matchLevel === 'exact_external_id' && match.matchedEntityId) {
      this.existingWorks.set(cleanOlKey, {
        id: match.matchedEntityId,
        title: work.title,
        author: primaryAuthorName,
        olKey: cleanOlKey,
      });
      return { id: match.matchedEntityId, isNew: false, match };
    }

    // High confidence title + author match -> avoid creating duplicate
    if (match.matchLevel === 'high_confidence_title_author' && match.matchedEntityId) {
      await this.linkExternalIdentifier('work', match.matchedEntityId, cleanOlKey, sourceKey);
      this.existingWorks.set(cleanOlKey, {
        id: match.matchedEntityId,
        title: work.title,
        author: primaryAuthorName,
        olKey: cleanOlKey,
      });
      return { id: match.matchedEntityId, isNew: false, match };
    }

    if (this.isDryRun || !this.client) {
      const mockId = `mock_work_${cleanOlKey}`;
      this.existingWorks.set(cleanOlKey, {
        id: mockId,
        title: work.title,
        author: primaryAuthorName,
        olKey: cleanOlKey,
      });
      this.existingWorks.set(titleNorm.normalizedKey, {
        id: mockId,
        title: work.title,
        author: primaryAuthorName,
        olKey: cleanOlKey,
      });
      return { id: mockId, isNew: true, match };
    }

    // 1. Insert Work
    const targetSourceId = this.getSourceId(sourceKey);
    const workPayload: any = {
      title: work.title,
      subtitle: work.subtitle || null,
      original_title: work.originalTitle || null,
      description: work.description || '',
      first_published_year: work.firstPublishedYear || null,
      original_language_code: work.originalLanguageCode || null,
      source_id: targetSourceId,
      source_record_id: cleanOlKey,
      provenance: {
        source: sourceKey,
        source_key: work.openLibraryKey,
        ingested_at: new Date().toISOString(),
        ...work.provenance,
      },
      enrichment_status: work.enrichmentStatus || 'partially_enriched',
      quality_score: work.qualityScore || 0.50,
    };

    const { data, error } = await this.client
      .from('works')
      .insert(workPayload)
      .select('id')
      .single();

    if (error) throw error;
    const workId = data.id;

    // 2. Link External Identifier
    await this.linkExternalIdentifier('work', workId, cleanOlKey, sourceKey);

    // 3. Link Authors
    for (const authorLink of work.authors) {
      try {
        let targetAuthorId = authorLink.authorId;
        if (!targetAuthorId) {
          const authNorm = CatalogueNormalizer.normalizeAuthorName(authorLink.authorName);
          const authorRes = await this.persistAuthor({
            slug: authNorm.slug,
            displayName: authNorm.displayName,
            sortName: authNorm.sortName,
            biography: '',
            openLibraryKey: authorLink.authorKey,
            aliases: [],
            enrichmentStatus: 'partially_enriched',
            qualityScore: 0.5,
          });
          targetAuthorId = authorRes.id;
        }

        await this.client.from('work_authors').upsert(
          {
            work_id: workId,
            author_id: targetAuthorId,
            role: authorLink.role || 'author',
            display_order: authorLink.displayOrder || 0,
          },
          { onConflict: 'work_id,author_id,role' }
        );
      } catch (err) {
        console.warn('Author linking warning:', err);
      }
    }

    // 4. Link Genres
    if (work.mappedGenreSlugs && work.mappedGenreSlugs.length > 0) {
      for (const slug of work.mappedGenreSlugs) {
        try {
          const { data: genre } = await this.client
            .from('genres')
            .select('id')
            .eq('slug', slug)
            .maybeSingle();

          if (genre) {
            await this.client
              .from('work_genres')
              .upsert({ work_id: workId, genre_id: genre.id }, { onConflict: 'work_id,genre_id' });
          }
        } catch {}
      }
    }

    // 5. Update local cache
    this.existingWorks.set(cleanOlKey, {
      id: workId,
      title: work.title,
      author: primaryAuthorName,
      olKey: cleanOlKey,
    });
    this.existingWorks.set(titleNorm.normalizedKey, {
      id: workId,
      title: work.title,
      author: primaryAuthorName,
      olKey: cleanOlKey,
    });

    return { id: workId, isNew: true, match };
  }

  /**
   * Persists a canonical edition linked to a canonical work
   */
  public async persistEdition(
    edition: CanonicalEdition,
    sourceKey: string = 'open_library'
  ): Promise<{ id: string; isNew: boolean }> {
    const cleanOlKey = edition.openLibraryKey.replace(/^\/(books|gutenberg|wikidata)\//, '');

    // Check existing by Open Library Key or ISBN
    const cachedEdition = this.existingEditions.get(cleanOlKey);
    if (cachedEdition) {
      return { id: cachedEdition.id, isNew: false };
    }
    if (edition.isbn13 && this.existingIsbns.has(edition.isbn13)) {
      return { id: 'existing_isbn_match', isNew: false };
    }
    if (edition.isbn10 && this.existingIsbns.has(edition.isbn10)) {
      return { id: 'existing_isbn_match', isNew: false };
    }

    // Resolve targetWorkId
    let targetWorkId = edition.workId;
    if (!targetWorkId && edition.workKey) {
      const cleanWorkKey = edition.workKey.replace(/^\/(works|gutenberg|wikidata)\//, '');
      const cached = this.existingWorks.get(cleanWorkKey);
      if (cached) {
        targetWorkId = cached.id;
      } else if (this.client) {
        const { data: dbWork } = await this.client
          .from('works')
          .select('id')
          .eq('source_record_id', cleanWorkKey)
          .maybeSingle();
        if (dbWork) {
          targetWorkId = dbWork.id;
        } else if (this.openLibrarySourceId) {
          const { data: extWork } = await this.client
            .from('external_identifiers')
            .select('work_id')
            .eq('external_key', cleanWorkKey)
            .maybeSingle();
          if (extWork?.work_id) {
            targetWorkId = extWork.work_id;
          }
        }
      }
    }

    if (!targetWorkId) {
      if (this.isDryRun) {
        const cleanWorkKey = (edition.workKey || 'unknown').replace(/^\/(works|gutenberg|wikidata)\//, '');
        targetWorkId = `mock_work_${cleanWorkKey}`;
      } else {
        console.warn(`[Ingestion] Parent work not found for edition ${cleanOlKey} (${edition.workKey})`);
        return { id: '', isNew: false };
      }
    }

    if (this.isDryRun || !this.client) {
      if (edition.isCanonicalEdition && this.worksWithCanonicalEdition.has(targetWorkId)) {
        return { id: `existing_canonical_${targetWorkId}`, isNew: false };
      }
      if (edition.isbn13) this.existingIsbns.add(edition.isbn13);
      if (edition.isbn10) this.existingIsbns.add(edition.isbn10);
      if (edition.isCanonicalEdition) {
        this.worksWithCanonicalEdition.add(targetWorkId);
      }
      this.existingEditions.set(cleanOlKey, { id: `mock_edition_${cleanOlKey}`, isbn13: edition.isbn13, olKey: cleanOlKey });
      return { id: `mock_edition_${cleanOlKey}`, isNew: true };
    }

    // Prevent creating a second canonical edition for a work that already has one
    if (edition.isCanonicalEdition) {
      if (this.worksWithCanonicalEdition.has(targetWorkId)) {
        return { id: `existing_canonical_${targetWorkId}`, isNew: false };
      }
      const { data: existingCanonical } = await this.client
        .from('editions')
        .select('id')
        .eq('work_id', targetWorkId)
        .eq('is_canonical_edition', true)
        .maybeSingle();

      if (existingCanonical?.id) {
        this.worksWithCanonicalEdition.add(targetWorkId);
        return { id: existingCanonical.id, isNew: false };
      }
    }

    const normalizedPubDate = CatalogueNormalizer.normalizePublicationDate(edition.publicationDate);
    const targetSourceId = this.getSourceId(sourceKey);

    const editionPayload: any = {
      work_id: targetWorkId,
      edition_title: edition.editionTitle || null,
      isbn_10: edition.isbn10 || null,
      isbn_13: edition.isbn13 || null,
      publisher: edition.publisher || null,
      publication_date: normalizedPubDate,
      language_code: edition.languageCode || 'en',
      page_count: edition.pageCount || null,
      cover_url: edition.coverUrl || null,
      format: edition.format || 'paperback',
      is_canonical_edition: Boolean(edition.isCanonicalEdition),
      source_id: targetSourceId,
      source_record_id: cleanOlKey,
      provenance: {
        source: sourceKey,
        source_key: edition.openLibraryKey,
        raw_publish_date: edition.provenance?.raw_publish_date ?? edition.publicationDate ?? null,
        ingested_at: new Date().toISOString(),
        ...edition.provenance,
      },
      enrichment_status: edition.enrichmentStatus || 'partially_enriched',
    };

    const { data, error } = await this.client
      .from('editions')
      .insert(editionPayload)
      .select('id')
      .single();

    if (error) {
      // Handle expected unique constraint collisions safely without hiding unrelated errors
      if (error.code === '23505') {
        const constraintText = `${error.message || ''} ${error.details || ''}`;
        if (/uq_canonical_edition_per_work|idx_editions_isbn13_unique|idx_editions_isbn10_unique/i.test(constraintText)) {
          if (/uq_canonical_edition_per_work/i.test(constraintText)) {
            this.worksWithCanonicalEdition.add(targetWorkId);
          }
          return { id: `existing_edition_conflict_${targetWorkId}`, isNew: false };
        }
      }
      throw error;
    }
    const editionId = data.id;

    if (edition.isbn13) this.existingIsbns.add(edition.isbn13);
    if (edition.isbn10) this.existingIsbns.add(edition.isbn10);
    if (edition.isCanonicalEdition) {
      this.worksWithCanonicalEdition.add(targetWorkId);
    }
    this.existingEditions.set(cleanOlKey, { id: editionId, isbn13: edition.isbn13, olKey: cleanOlKey });

    await this.linkExternalIdentifier('edition', editionId, cleanOlKey, sourceKey);

    return { id: editionId, isNew: true };
  }

  /**
   * Helper to insert external identifier records
   */
  public async linkExternalIdentifier(
    entityType: 'author' | 'work' | 'edition',
    entityId: string,
    externalKey: string,
    sourceKey: string = 'open_library'
  ): Promise<void> {
    const targetSourceId = this.getSourceId(sourceKey);
    if (this.isDryRun || !this.client || !targetSourceId) return;

    try {
      // Guard against silent relinking to a different entity
      const { data: existing } = await this.client
        .from('external_identifiers')
        .select('id, author_id, work_id, edition_id')
        .eq('source_id', targetSourceId)
        .eq('external_key', externalKey)
        .maybeSingle();

      if (existing) {
        const existingTargetId = existing.author_id || existing.work_id || existing.edition_id;
        if (existingTargetId && existingTargetId !== entityId) {
          console.warn(
            `[Security] External identifier conflict: ${externalKey} is already linked to ${existingTargetId}. Cannot silently relink to ${entityId}.`
          );
          return;
        }
        await this.client
          .from('external_identifiers')
          .update({ last_verified_at: new Date().toISOString() })
          .eq('id', existing.id);
        return;
      }

      const payload: any = {
        source_id: targetSourceId,
        external_key: externalKey,
        verified: true,
        last_verified_at: new Date().toISOString(),
      };
      if (entityType === 'author') payload.author_id = entityId;
      if (entityType === 'work') payload.work_id = entityId;
      if (entityType === 'edition') payload.edition_id = entityId;

      await this.client.from('external_identifiers').insert(payload);
    } catch (err) {
      console.warn(`External identifier link warning (${entityType}):`, err);
    }
  }

  /**
   * Saves or updates ingestion job checkpoint
   */
  public async saveJobCheckpoint(
    jobId: string,
    metrics: IngestionMetrics,
    status: IngestionJobStatus = 'running',
    jobType: IngestionJobType = 'dump_file',
    errorSummary?: string
  ): Promise<void> {
    if (this.isDryRun || !this.client) return;

    try {
      const payload: any = {
        id: jobId,
        status,
        records_read: metrics.recordsRead,
        records_processed: metrics.recordsProcessed,
        records_inserted: metrics.recordsInserted,
        records_updated: metrics.recordsUpdated,
        records_skipped: metrics.recordsSkipped,
        records_failed: metrics.recordsFailed,
        last_checkpoint_line: metrics.checkpointLine,
        metrics: {
          duration_ms: metrics.durationMs,
          throughput_per_sec: metrics.throughputPerSec,
          duplicate_candidates: metrics.duplicateCandidates,
        },
        error_summary: errorSummary || null,
        updated_at: new Date().toISOString(),
        completed_at: status === 'completed' || status === 'failed' ? new Date().toISOString() : null,
      };

      if (this.openLibrarySourceId) {
        payload.source_id = this.openLibrarySourceId;
      }
      payload.job_type = jobType;
      payload.entity_type = 'composite';

      await this.client.from('ingestion_jobs').upsert(payload, { onConflict: 'id' });
    } catch (err) {
      console.warn('Save job checkpoint warning:', err);
    }
  }

  /**
   * Records an ingestion error in the persistent ingestion_errors table
   */
  public async logIngestionError(
    jobId: string,
    error: {
      sourceKey?: string;
      entityType?: string;
      errorCode?: string;
      errorMessage: string;
      rawData?: any;
      stackTrace?: string;
    }
  ): Promise<void> {
    if (this.isDryRun || !this.client) return;

    try {
      await this.client.from('ingestion_errors').insert({
        job_id: jobId,
        source_key: error.sourceKey || null,
        entity_type: error.entityType || 'work',
        error_code: error.errorCode || 'INGESTION_ERROR',
        error_message: error.errorMessage,
        raw_data: error.rawData ? JSON.stringify(error.rawData).substring(0, 1500) : null,
        stack_trace: error.stackTrace ? error.stackTrace.substring(0, 2000) : null,
      });
    } catch (err) {
      console.warn('Log error warning:', err);
    }
  }
}

