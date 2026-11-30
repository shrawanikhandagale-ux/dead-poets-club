// ==============================================================================
// DEAD POETS CLUB (DPC) — OPEN LIBRARY BULK INGESTION WORKER
// ==============================================================================

import fs from 'fs';
import zlib from 'zlib';
import readline from 'readline';
import crypto from 'node:crypto';
import { Readable } from 'stream';
import {
  IngestionFilterCriteria,
  IngestionMetrics,
  CanonicalWork,
  CanonicalAuthor,
  CanonicalEdition,
  OpenLibraryRawWork,
  OpenLibraryRawAuthor,
  OpenLibraryRawEdition,
} from '../../src/types/ingestion';
import { CatalogueNormalizer } from '../../src/services/catalogueNormalizer';
import { IngestionPersistenceService, PersistenceResult } from './ingestionPersistence';

export interface BulkWorkerConfig {
  jobId?: string;
  sourceType: 'file' | 'stream' | 'api_seed';
  filePath?: string;
  streamUrl?: string;
  batchSize?: number;
  dryRun?: boolean;
  resumeFromLine?: number;
  filterCriteria?: IngestionFilterCriteria;
  onProgress?: (metrics: IngestionMetrics) => void;
  persistenceService?: IngestionPersistenceService;
}

export class BulkIngestionWorker {
  private config: Required<Omit<BulkWorkerConfig, 'filePath' | 'streamUrl' | 'onProgress' | 'persistenceService'>> & {
    filePath?: string;
    streamUrl?: string;
    onProgress?: (metrics: IngestionMetrics) => void;
  };
  private persistence: IngestionPersistenceService;

  private metrics: IngestionMetrics = {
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

  private startTime: number = 0;
  private isAborted: boolean = false;

  constructor(config: BulkWorkerConfig) {
    const isUuid = config.jobId && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(config.jobId);
    this.config = {
      jobId: isUuid ? config.jobId! : crypto.randomUUID(),
      sourceType: config.sourceType,
      batchSize: config.batchSize || 100,
      dryRun: config.dryRun ?? false,
      resumeFromLine: config.resumeFromLine || 0,
      filterCriteria: config.filterCriteria || {},
      filePath: config.filePath,
      streamUrl: config.streamUrl,
      onProgress: config.onProgress,
    };

    this.persistence =
      config.persistenceService ||
      new IngestionPersistenceService({ dryRun: this.config.dryRun });
  }

  /**
   * Main Execution Entrypoint
   */
  public async execute(signal?: AbortSignal): Promise<PersistenceResult & { metrics: IngestionMetrics }> {
    this.startTime = Date.now();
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

    if (signal) {
      signal.addEventListener('abort', () => {
        this.isAborted = true;
      });
    }

    try {
      if (this.config.sourceType === 'file' && this.config.filePath) {
        await this.processDumpFile(this.config.filePath, result);
      } else if (this.config.sourceType === 'stream' && this.config.streamUrl) {
        await this.processRemoteStream(this.config.streamUrl, result);
      } else {
        throw new Error(`Unsupported or unconfigured ingestion source: ${this.config.sourceType}`);
      }

      await this.persistence.saveJobCheckpoint(this.config.jobId, this.metrics, 'completed');
    } catch (err: any) {
      await this.persistence.saveJobCheckpoint(this.config.jobId, this.metrics, 'failed');
      throw err;
    }

    this.updateMetrics();
    return { ...result, metrics: this.metrics };
  }

  /**
   * Memory-efficient streaming processor for local dump files (.txt or .txt.gz)
   */
  private async processDumpFile(filePath: string, result: PersistenceResult): Promise<void> {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Dump file not found on disk: ${filePath}`);
    }

    const isGzipped = filePath.endsWith('.gz');
    let inputStream: Readable = fs.createReadStream(filePath);

    if (isGzipped) {
      const gunzip = zlib.createGunzip();
      inputStream = inputStream.pipe(gunzip);
    }

    const rl = readline.createInterface({
      input: inputStream,
      crlfDelay: Infinity,
    });

    let currentLine = 0;
    const batch: Array<{ type: string; key: string; json: any }> = [];

    for await (const line of rl) {
      if (this.isAborted) break;

      currentLine++;
      this.metrics.recordsRead++;

      // Checkpoint resume: skip lines up to resumeFromLine without parsing
      if (currentLine <= this.config.resumeFromLine) {
        continue;
      }

      const parsed = this.parseDumpLine(line);
      if (!parsed) {
        this.metrics.recordsFailed++;
        continue;
      }

      batch.push(parsed);

      if (batch.length >= this.config.batchSize) {
        await this.flushBatch(batch, result, currentLine);
        batch.length = 0;

        // Max records safety limit for testing & controlled batches
        if (
          this.config.filterCriteria.maxRecords &&
          this.metrics.recordsProcessed >= this.config.filterCriteria.maxRecords
        ) {
          break;
        }
      }
    }

    if (batch.length > 0 && !this.isAborted) {
      await this.flushBatch(batch, result, currentLine);
    }
  }

  /**
   * Streams a remote Open Library dump or sample directly over HTTP
   */
  private async processRemoteStream(url: string, result: PersistenceResult): Promise<void> {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'DeadPoetsClubIngestionWorker/1.0 (academic literary catalogue expansion)',
        Accept: 'application/octet-stream, text/plain',
      },
    });

    if (!res.ok || !res.body) {
      throw new Error(`Failed to stream from remote dump URL: HTTP ${res.status} ${res.statusText}`);
    }

    // Convert Web ReadableStream to Node Readable
    const nodeReadable = Readable.fromWeb(res.body as any);
    let inputStream: Readable = nodeReadable;

    if (url.endsWith('.gz')) {
      const gunzip = zlib.createGunzip();
      inputStream = nodeReadable.pipe(gunzip);
    }

    const rl = readline.createInterface({
      input: inputStream,
      crlfDelay: Infinity,
    });

    let currentLine = 0;
    const batch: Array<{ type: string; key: string; json: any }> = [];

    for await (const line of rl) {
      if (this.isAborted) break;

      currentLine++;
      this.metrics.recordsRead++;

      if (currentLine <= this.config.resumeFromLine) continue;

      const parsed = this.parseDumpLine(line);
      if (!parsed) {
        this.metrics.recordsFailed++;
        continue;
      }

      batch.push(parsed);

      if (batch.length >= this.config.batchSize) {
        await this.flushBatch(batch, result, currentLine);
        batch.length = 0;

        if (
          this.config.filterCriteria.maxRecords &&
          this.metrics.recordsProcessed >= this.config.filterCriteria.maxRecords
        ) {
          break;
        }
      }
    }

    if (batch.length > 0 && !this.isAborted) {
      await this.flushBatch(batch, result, currentLine);
    }
  }

  /**
   * Parses an Open Library dump line: type \t key \t revision \t last_modified \t JSON_data
   */
  public parseDumpLine(line: string): { type: string; key: string; json: any } | null {
    if (!line || typeof line !== 'string') return null;

    const trimmed = line.trim();
    if (!trimmed) return null;

    const tabIndex1 = trimmed.indexOf('\t');
    if (tabIndex1 === -1) return null;

    const tabIndex2 = trimmed.indexOf('\t', tabIndex1 + 1);
    if (tabIndex2 === -1) return null;

    const tabIndex3 = trimmed.indexOf('\t', tabIndex2 + 1);
    if (tabIndex3 === -1) return null;

    const tabIndex4 = trimmed.indexOf('\t', tabIndex3 + 1);
    if (tabIndex4 === -1) return null;

    const type = trimmed.substring(0, tabIndex1).trim();
    const key = trimmed.substring(tabIndex1 + 1, tabIndex2).trim();
    const rawJson = trimmed.substring(tabIndex4 + 1).trim();

    try {
      const json = JSON.parse(rawJson);
      return { type, key, json };
    } catch {
      return null;
    }
  }

  /**
   * Flushes a batch of parsed records through normalization, filtering, and persistence
   */
  private async flushBatch(
    batch: Array<{ type: string; key: string; json: any }>,
    result: PersistenceResult,
    currentLine: number
  ): Promise<void> {
    for (const item of batch) {
      try {
        if (item.type.includes('work') || item.key.startsWith('/works/')) {
          await this.processWorkRecord(item.key, item.json as OpenLibraryRawWork, result);
        } else if (item.type.includes('author') || item.key.startsWith('/authors/')) {
          await this.processAuthorRecord(item.key, item.json as OpenLibraryRawAuthor, result);
        } else if (item.type.includes('edition') || item.key.startsWith('/books/')) {
          await this.processEditionRecord(item.key, item.json as OpenLibraryRawEdition, result);
        } else {
          this.metrics.recordsSkipped++;
          result.skippedRecords++;
        }
      } catch (err: any) {
        this.metrics.recordsFailed++;
        const errorMsg = err?.message || 'Ingestion processing failure';
        result.errors.push({
          sourceKey: item.key,
          message: errorMsg,
        });
        await this.persistence.logIngestionError(this.config.jobId, {
          sourceKey: item.key,
          entityType: item.type.includes('author') ? 'author' : item.type.includes('edition') ? 'edition' : 'work',
          errorMessage: errorMsg,
          rawData: item.json,
          stackTrace: err?.stack,
        });
      }

      this.metrics.recordsProcessed++;
    }

    this.metrics.checkpointLine = currentLine;
    this.updateMetrics();

    if (this.config.onProgress) {
      this.config.onProgress(this.metrics);
    }

    // Persist checkpoint periodically
    await this.persistence.saveJobCheckpoint(this.config.jobId, this.metrics, 'running');
  }

  /**
   * Work Record Processing: Filtering, Normalization, Deduplication, and Persistence
   */
  public async processWorkRecord(
    key: string,
    rawWork: OpenLibraryRawWork,
    result: PersistenceResult
  ): Promise<boolean> {
    // 1. Literary Filtering
    if (!this.passesLiteraryFilter(rawWork)) {
      this.metrics.recordsSkipped++;
      result.skippedRecords++;
      return false;
    }

    // 2. Normalization
    const titleNorm = CatalogueNormalizer.normalizeTitle(rawWork.title, rawWork.subtitle);
    const subjectNorm = CatalogueNormalizer.mapSubjectsToGenres(rawWork.subjects);
    const pubYear = CatalogueNormalizer.parseFirstPublishedYear(rawWork.first_publish_date);

    // Extract description text
    let desc = '';
    if (typeof rawWork.description === 'string') {
      desc = rawWork.description;
    } else if (rawWork.description && typeof rawWork.description.value === 'string') {
      desc = rawWork.description.value;
    }

    // Authors mapping
    const authorsList = (rawWork.authors || []).map((a, idx) => {
      const authorKey = a.author?.key || `/authors/unknown_${idx}`;
      return {
        authorKey,
        authorName: 'Unknown Author',
        role: 'author' as const,
        displayOrder: idx,
      };
    });

    const canonicalWork: CanonicalWork = {
      title: titleNorm.title,
      subtitle: titleNorm.subtitle,
      originalTitle: rawWork.original_title,
      description: desc,
      firstPublishedYear: pubYear,
      openLibraryKey: key,
      authors: authorsList,
      subjects: subjectNorm.normalizedSubjects,
      mappedGenreSlugs: subjectNorm.mappedGenreSlugs,
      enrichmentStatus: 'partially_enriched',
      qualityScore: 0,
      provenance: {
        source_key: key,
        raw_covers: rawWork.covers,
        raw_first_publish_date: rawWork.first_publish_date || null,
      },
    };

    canonicalWork.qualityScore = CatalogueNormalizer.calculateQualityScore(canonicalWork);

    // 3. Deduplication & Persistence
    const persistResult = await this.persistence.persistWork(canonicalWork);

    if (persistResult.match && persistResult.match.matchLevel === 'possible_duplicate') {
      this.metrics.duplicateCandidates++;
      result.duplicateCandidates.push({
        title: canonicalWork.title,
        reason: persistResult.match.reason,
        confidence: persistResult.match.confidence,
      });
    }

    if (persistResult.isNew) {
      this.metrics.recordsInserted++;
      result.insertedWorks++;
    } else {
      this.metrics.recordsUpdated++;
      result.updatedWorks++;
    }

    return true;
  }

  /**
   * Author Record Processing
   */
  public async processAuthorRecord(
    key: string,
    rawAuthor: OpenLibraryRawAuthor,
    result: PersistenceResult
  ): Promise<boolean> {
    if (!rawAuthor.name || rawAuthor.name.trim().length === 0) {
      this.metrics.recordsSkipped++;
      result.skippedRecords++;
      return false;
    }

    const norm = CatalogueNormalizer.normalizeAuthorName(rawAuthor.name);
    const birthYear = CatalogueNormalizer.parseFirstPublishedYear(rawAuthor.birth_date);
    const deathYear = CatalogueNormalizer.parseFirstPublishedYear(rawAuthor.death_date);

    let bioText = '';
    if (typeof rawAuthor.bio === 'string') {
      bioText = rawAuthor.bio;
    } else if (rawAuthor.bio && typeof rawAuthor.bio.value === 'string') {
      bioText = rawAuthor.bio.value;
    }

    let portraitUrl: string | undefined;
    if (Array.isArray(rawAuthor.photos) && rawAuthor.photos.length > 0 && rawAuthor.photos[0] > 0) {
      portraitUrl = `https://covers.openlibrary.org/a/id/${rawAuthor.photos[0]}-L.jpg`;
    }

    const aliases = (rawAuthor.alternate_names || []).map(alt => ({
      name: alt,
      type: 'variant' as const,
    }));

    let cleanDeathYear = deathYear;
    if (birthYear && cleanDeathYear && cleanDeathYear < birthYear) {
      cleanDeathYear = undefined;
    }

    const canonicalAuthor: CanonicalAuthor = {
      slug: norm.slug,
      displayName: norm.displayName,
      sortName: norm.sortName,
      biography: bioText,
      birthYear,
      deathYear: cleanDeathYear,
      portraitUrl,
      openLibraryKey: key,
      aliases,
      enrichmentStatus: 'partially_enriched',
      qualityScore: bioText.length > 50 ? 0.8 : 0.5,
    };

    const res = await this.persistence.persistAuthor(canonicalAuthor);
    if (res.isNew) {
      this.metrics.recordsInserted++;
      result.insertedAuthors++;
    } else {
      this.metrics.recordsUpdated++;
      result.updatedAuthors++;
    }

    return true;
  }

  /**
   * Edition Record Processing
   */
  public async processEditionRecord(
    key: string,
    rawEdition: OpenLibraryRawEdition,
    result: PersistenceResult
  ): Promise<boolean> {
    if (!rawEdition.title || rawEdition.title.trim().length === 0) {
      this.metrics.recordsSkipped++;
      result.skippedRecords++;
      return false;
    }

    const workKey = rawEdition.works?.[0]?.key || '';
    const normIsbn10 = CatalogueNormalizer.normalizeIsbn(rawEdition.isbn_10?.[0]);
    const normIsbn13 = CatalogueNormalizer.normalizeIsbn(rawEdition.isbn_13?.[0]);
    const langCode = CatalogueNormalizer.normalizeLanguage(rawEdition.languages);

    let coverUrl: string | undefined;
    if (Array.isArray(rawEdition.covers) && rawEdition.covers.length > 0 && rawEdition.covers[0] > 0) {
      coverUrl = `https://covers.openlibrary.org/b/id/${rawEdition.covers[0]}-L.jpg`;
    } else if (normIsbn13.isbn13) {
      coverUrl = `https://covers.openlibrary.org/b/isbn/${normIsbn13.isbn13}-L.jpg`;
    }

    const normalizedPubDate = CatalogueNormalizer.normalizePublicationDate(rawEdition.publish_date);

    const canonicalEdition: CanonicalEdition = {
      workKey,
      openLibraryKey: key,
      editionTitle: rawEdition.edition_name || rawEdition.subtitle || undefined,
      isbn10: normIsbn10.isbn10,
      isbn13: normIsbn13.isbn13 || normIsbn10.isbn13,
      publisher: rawEdition.publishers?.[0],
      publicationDate: normalizedPubDate || undefined,
      languageCode: langCode,
      pageCount: rawEdition.number_of_pages,
      coverUrl,
      format: (rawEdition.physical_format?.toLowerCase().includes('hard') ? 'hardcover' : 'paperback') as any,
      isCanonicalEdition: false,
      enrichmentStatus: 'partially_enriched',
      provenance: {
        source_key: key,
        raw_publish_date: rawEdition.publish_date || null,
      },
    };

    const res = await this.persistence.persistEdition(canonicalEdition);
    if (res.isNew) {
      this.metrics.recordsInserted++;
      result.insertedEditions++;
    } else {
      this.metrics.recordsUpdated++;
      result.updatedEditions++;
    }

    return true;
  }

  /**
   * Filter rule: prioritizes literary works while screening out manuals and non-literary dumps
   */
  public passesLiteraryFilter(rawWork: OpenLibraryRawWork): boolean {
    const title = (rawWork.title || '').toLowerCase();
    const subjects = (rawWork.subjects || []).map(s => s.toLowerCase());
    const criteria = this.config.filterCriteria;

    // Reject non-literary subjects
    const excluded = criteria.excludedSubjectKeywords || [
      'textbooks',
      'handbooks',
      'manuals',
      'accounting',
      'taxation',
      'diet',
      'weight loss',
      'coloring book',
      'catalogs',
    ];

    for (const ex of excluded) {
      if (title.includes(ex) || subjects.some(s => s.includes(ex))) {
        return false;
      }
    }

    // Publication Year Filter
    if (criteria.minYear || criteria.maxYear) {
      const year = CatalogueNormalizer.parseFirstPublishedYear(rawWork.first_publish_date);
      if (year) {
        if (criteria.minYear && year < criteria.minYear) return false;
        if (criteria.maxYear && year > criteria.maxYear) return false;
      }
    }

    // Cover requirement
    if (criteria.requireCover) {
      if (!Array.isArray(rawWork.covers) || rawWork.covers.length === 0) {
        return false;
      }
    }

    // If requiredSubjectKeywords specified, check match
    if (criteria.requiredSubjectKeywords && criteria.requiredSubjectKeywords.length > 0) {
      const hasRequired = criteria.requiredSubjectKeywords.some(kw =>
        subjects.some(s => s.includes(kw.toLowerCase())) || title.includes(kw.toLowerCase())
      );
      if (!hasRequired) return false;
    }

    return true;
  }

  private updateMetrics(): void {
    const elapsed = Date.now() - this.startTime;
    this.metrics.durationMs = Math.max(1, elapsed);
    this.metrics.throughputPerSec = Math.round(
      (this.metrics.recordsProcessed / (this.metrics.durationMs / 1000)) * 10
    ) / 10;
  }
}

