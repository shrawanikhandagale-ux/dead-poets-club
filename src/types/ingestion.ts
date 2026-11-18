// ==============================================================================
// DEAD POETS CLUB (DPC) — INGESTION & CANONICAL METADATA TYPES
// ==============================================================================

export type IngestionJobType = 'dump_stream' | 'dump_file' | 'api_batch' | 'targeted_seed';
export type IngestionJobStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type IngestionEntityType = 'author' | 'work' | 'edition' | 'composite';
export type MetadataEnrichmentStatus = 'raw' | 'partially_enriched' | 'curated' | 'canonical' | 'needs_review';

export interface IngestionFilterCriteria {
  /** Target literary genres to classify under */
  targetGenres?: string[];
  /** Keywords in subjects to require (e.g. ['fiction', 'poetry', 'drama', 'literature']) */
  requiredSubjectKeywords?: string[];
  /** Excluded subjects (e.g. ['textbooks', 'manuals', 'coloring books']) */
  excludedSubjectKeywords?: string[];
  /** Language codes to accept (e.g. ['en', 'eng', 'fr', 'de']) */
  languages?: string[];
  /** Minimum publication year */
  minYear?: number;
  /** Maximum publication year */
  maxYear?: number;
  /** Whether cover is required */
  requireCover?: boolean;
  /** Maximum records to process in this run */
  maxRecords?: number;
}

export interface IngestionCheckpoint {
  jobId: string;
  lastCheckpointKey?: string;
  lastCheckpointLine: number;
  byteOffset: number;
  recordsRead: number;
  recordsProcessed: number;
  recordsInserted: number;
  recordsUpdated: number;
  recordsSkipped: number;
  recordsFailed: number;
  duplicateCandidates: number;
  timestamp: string;
}

export interface IngestionMetrics {
  recordsRead: number;
  recordsProcessed: number;
  recordsInserted: number;
  recordsUpdated: number;
  recordsSkipped: number;
  recordsFailed: number;
  duplicateCandidates: number;
  checkpointLine: number;
  durationMs: number;
  throughputPerSec: number;
}

// ------------------------------------------------------------------------------
// Raw Open Library Record Definitions (from tab-separated dumps & API)
// ------------------------------------------------------------------------------

export interface OpenLibraryAuthorBio {
  type?: string;
  value?: string;
}

export interface OpenLibraryRawAuthor {
  key: string; // e.g. "/authors/OL22242A"
  name: string;
  personal_name?: string;
  birth_date?: string;
  death_date?: string;
  bio?: string | OpenLibraryAuthorBio;
  photos?: number[];
  alternate_names?: string[];
  wikipedia?: string;
}

export interface OpenLibraryRawWork {
  key: string; // e.g. "/works/OL45804W"
  title: string;
  subtitle?: string;
  original_title?: string;
  description?: string | { type?: string; value?: string };
  authors?: Array<{
    type?: { key?: string };
    author?: { key?: string };
  }>;
  first_publish_date?: string;
  subjects?: string[];
  covers?: number[];
}

export interface OpenLibraryRawEdition {
  key: string; // e.g. "/books/OL7353617M"
  title: string;
  subtitle?: string;
  works?: Array<{ key: string }>;
  authors?: Array<{ key: string }>;
  isbn_10?: string[];
  isbn_13?: string[];
  publishers?: string[];
  publish_date?: string;
  number_of_pages?: number;
  languages?: Array<{ key: string }>;
  covers?: number[];
  physical_format?: string;
  edition_name?: string;
}

// ------------------------------------------------------------------------------
// Canonical Normalized Entities (DPC Database Representation)
// ------------------------------------------------------------------------------

export interface CanonicalAuthor {
  id?: string;
  slug: string;
  displayName: string;
  sortName: string;
  biography: string;
  nationality?: string;
  birthYear?: number;
  deathYear?: number;
  portraitUrl?: string;
  openLibraryKey: string;
  aliases: Array<{ name: string; type: 'pseudonym' | 'variant' | 'translation' }>;
  enrichmentStatus: MetadataEnrichmentStatus;
  qualityScore: number;
}

export interface CanonicalWorkAuthorLink {
  authorId?: string;
  authorKey: string;
  authorName: string;
  role: 'author' | 'co_author' | 'translator' | 'editor' | 'illustrator' | 'preface_by' | 'introduction_by' | 'afterword_by' | 'contributor' | 'narrator' | 'adapted_by';
  displayOrder: number;
}

export interface CanonicalWork {
  id?: string;
  title: string;
  subtitle?: string;
  originalTitle?: string;
  description: string;
  firstPublishedYear?: number;
  originalLanguageCode?: string;
  openLibraryKey: string;
  authors: CanonicalWorkAuthorLink[];
  subjects: string[];
  mappedGenreSlugs: string[];
  enrichmentStatus: MetadataEnrichmentStatus;
  qualityScore: number;
  provenance: Record<string, any>;
}

export interface CanonicalEdition {
  id?: string;
  workId?: string;
  workKey: string;
  openLibraryKey: string;
  editionTitle?: string;
  isbn10?: string;
  isbn13?: string;
  publisher?: string;
  publicationDate?: string;
  languageCode: string;
  pageCount?: number;
  coverUrl?: string;
  format: 'paperback' | 'hardcover' | 'mass_market' | 'ebook' | 'audiobook';
  isCanonicalEdition: boolean;
  contributors?: Array<{
    authorKey: string;
    authorName: string;
    role: 'translator' | 'editor' | 'illustrator' | 'narrator' | 'cover_artist' | 'introduction_by' | 'afterword_by' | 'contributor';
    displayOrder: number;
  }>;
  enrichmentStatus: MetadataEnrichmentStatus;
  provenance: Record<string, any>;
}

// ------------------------------------------------------------------------------
// Deduplication & Matching Types
// ------------------------------------------------------------------------------

export type DuplicateMatchLevel =
  | 'exact_external_id'
  | 'exact_isbn'
  | 'high_confidence_title_author'
  | 'possible_duplicate'
  | 'no_match';

export interface DeduplicationMatch {
  matchLevel: DuplicateMatchLevel;
  matchedEntityId?: string;
  confidence: number;
  reason: string;
  candidateTitle?: string;
  candidateAuthor?: string;
}

