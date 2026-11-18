-- =============================================================================
-- DEAD POETS CLUB — MILESTONE 01: LITERARY DATABASE FOUNDATION
-- Target: Supabase PostgreSQL
-- Additive migration. Does not delete catalogue records.
-- =============================================================================

-- 0. PRE-FLIGHT: verify the Open Library metadata source exists.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.metadata_sources
    WHERE id = '5a054143-2844-4feb-9e1b-24a2959ef8f9'::uuid
  ) THEN
    RAISE EXCEPTION
      'Open Library metadata_sources UUID is missing. Stop migration and verify metadata_sources.';
  END IF;
END $$;

-- 1. LANGUAGE REFERENCE TAXONOMY
CREATE TABLE IF NOT EXISTS public.languages (
  code VARCHAR(10) PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(trim(name)) >= 1),
  native_name TEXT DEFAULT NULL,
  iso_639_1 VARCHAR(2) DEFAULT NULL,
  iso_639_2 VARCHAR(3) DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.languages
  (code, name, native_name, iso_639_1, iso_639_2)
VALUES
  ('en', 'English', 'English', 'en', 'eng'),
  ('eng', 'English (Archival)', 'English', 'en', 'eng'),
  ('fr', 'French', 'Français', 'fr', 'fra'),
  ('fra', 'French (Archival)', 'Français', 'fr', 'fra'),
  ('de', 'German', 'Deutsch', 'de', 'deu'),
  ('deu', 'German (Archival)', 'Deutsch', 'de', 'deu'),
  ('es', 'Spanish', 'Español', 'es', 'spa'),
  ('spa', 'Spanish (Archival)', 'Español', 'es', 'spa'),
  ('it', 'Italian', 'Italiano', 'it', 'ita'),
  ('ita', 'Italian (Archival)', 'Italiano', 'it', 'ita'),
  ('ru', 'Russian', 'Русский', 'ru', 'rus'),
  ('rus', 'Russian (Archival)', 'Русский', 'ru', 'rus'),
  ('la', 'Latin', 'Latīna', 'la', 'lat'),
  ('lat', 'Latin (Archival)', 'Latīna', 'la', 'lat'),
  ('el', 'Greek', 'Ελληνικά', 'el', 'ell'),
  ('ell', 'Greek (Archival)', 'Ελληνικά', 'el', 'ell'),
  ('grc', 'Ancient Greek', 'Ἑλληνική', NULL, 'grc'),
  ('ja', 'Japanese', '日本語', 'ja', 'jpn'),
  ('jpn', 'Japanese (Archival)', '日本語', 'ja', 'jpn'),
  ('zh', 'Chinese', '中文', 'zh', 'zho'),
  ('zho', 'Chinese (Archival)', '中文', 'zh', 'zho'),
  ('ar', 'Arabic', 'العربية', 'ar', 'ara'),
  ('ara', 'Arabic (Archival)', 'العربية', 'ar', 'ara'),
  ('fa', 'Persian', 'فارسی', 'fa', 'fas'),
  ('fas', 'Persian (Archival)', 'فارسی', 'fa', 'fas'),
  ('pt', 'Portuguese', 'Português', 'pt', 'por'),
  ('por', 'Portuguese (Archival)', 'Português', 'pt', 'por'),
  ('hi', 'Hindi', 'हिन्दी', 'hi', 'hin'),
  ('hin', 'Hindi (Archival)', 'हिन्दी', 'hi', 'hin')
ON CONFLICT (code) DO NOTHING;

-- NOTE: Do not add a foreign key from works.original_language_code yet.
-- First populate a comprehensive language registry and standardise codes.

-- 2. ENHANCE CANONICAL ENTITIES

ALTER TABLE public.authors
  ADD COLUMN IF NOT EXISTS source_id UUID
    REFERENCES public.metadata_sources(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_record_id TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS enrichment_status TEXT NOT NULL DEFAULT 'canonical'
    CHECK (enrichment_status IN
      ('raw', 'partially_enriched', 'curated', 'canonical', 'needs_review')),
  ADD COLUMN IF NOT EXISTS quality_score NUMERIC(3,2) NOT NULL DEFAULT 1.00
    CHECK (quality_score BETWEEN 0.00 AND 1.00);

ALTER TABLE public.works
  ADD COLUMN IF NOT EXISTS source_id UUID
    REFERENCES public.metadata_sources(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_record_id TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS original_language_code VARCHAR(10) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS enrichment_status TEXT NOT NULL DEFAULT 'canonical'
    CHECK (enrichment_status IN
      ('raw', 'partially_enriched', 'curated', 'canonical', 'needs_review')),
  ADD COLUMN IF NOT EXISTS quality_score NUMERIC(3,2) NOT NULL DEFAULT 1.00
    CHECK (quality_score BETWEEN 0.00 AND 1.00);

ALTER TABLE public.editions
  ADD COLUMN IF NOT EXISTS source_id UUID
    REFERENCES public.metadata_sources(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_record_id TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS provenance JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS enrichment_status TEXT NOT NULL DEFAULT 'canonical'
    CHECK (enrichment_status IN
      ('raw', 'partially_enriched', 'curated', 'canonical', 'needs_review'));

ALTER TABLE public.external_identifiers
  ADD COLUMN IF NOT EXISTS identifier_type VARCHAR(50) NOT NULL DEFAULT 'primary';

ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS subject_type TEXT NOT NULL DEFAULT 'topic'
    CHECK (subject_type IN ('topic', 'place', 'person', 'era', 'genre', 'theme')),
  ADD COLUMN IF NOT EXISTS normalized_name TEXT DEFAULT NULL;

-- 3. REPLACE ONLY THE INTENDED WORK-AUTHOR ROLE CONSTRAINT.
ALTER TABLE public.work_authors
  DROP CONSTRAINT IF EXISTS work_authors_role_check;

ALTER TABLE public.work_authors
  ADD CONSTRAINT work_authors_role_check CHECK (
    role IN (
      'author', 'co_author', 'translator', 'editor', 'illustrator',
      'preface_by', 'introduction_by', 'afterword_by', 'contributor',
      'narrator', 'adapted_by'
    )
  );

-- 4. EDITION-SPECIFIC CONTRIBUTORS
CREATE TABLE IF NOT EXISTS public.edition_contributors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  edition_id UUID NOT NULL
    REFERENCES public.editions(id) ON DELETE CASCADE,
  author_id UUID NOT NULL
    REFERENCES public.authors(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'contributor'
    CHECK (role IN (
      'translator', 'editor', 'illustrator', 'narrator',
      'cover_artist', 'introduction_by', 'afterword_by', 'contributor'
    )),
  display_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_edition_contributor
    UNIQUE (edition_id, author_id, role)
);

-- 5. SUBJECT-TO-GENRE MAPPINGS
CREATE TABLE IF NOT EXISTS public.subject_genre_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id UUID NOT NULL
    REFERENCES public.subjects(id) ON DELETE CASCADE,
  genre_id UUID NOT NULL
    REFERENCES public.genres(id) ON DELETE CASCADE,
  confidence NUMERIC(3,2) NOT NULL DEFAULT 1.00
    CHECK (confidence BETWEEN 0.00 AND 1.00),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_subject_genre_map UNIQUE (subject_id, genre_id)
);

-- 6. INGESTION JOBS
CREATE TABLE IF NOT EXISTS public.ingestion_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id UUID
    REFERENCES public.metadata_sources(id) ON DELETE SET NULL
    DEFAULT '5a054143-2844-4feb-9e1b-24a2959ef8f9'::uuid,
  job_type TEXT NOT NULL DEFAULT 'dump_file'
    CHECK (job_type IN ('dump_stream', 'dump_file', 'api_batch', 'targeted_seed')),
  entity_type TEXT NOT NULL DEFAULT 'composite'
    CHECK (entity_type IN ('author', 'work', 'edition', 'composite')),
  dump_date DATE DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  batch_size INTEGER NOT NULL DEFAULT 500 CHECK (batch_size > 0),
  records_read BIGINT NOT NULL DEFAULT 0,
  records_processed BIGINT NOT NULL DEFAULT 0,
  records_inserted BIGINT NOT NULL DEFAULT 0,
  records_updated BIGINT NOT NULL DEFAULT 0,
  records_skipped BIGINT NOT NULL DEFAULT 0,
  records_failed BIGINT NOT NULL DEFAULT 0,
  last_checkpoint_key TEXT DEFAULT NULL,
  last_checkpoint_line BIGINT DEFAULT 0,
  byte_offset BIGINT NOT NULL DEFAULT 0,
  filter_criteria JSONB NOT NULL DEFAULT '{}'::jsonb,
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_summary TEXT DEFAULT NULL,
  started_at TIMESTAMPTZ DEFAULT NULL,
  completed_at TIMESTAMPTZ DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. RAW STAGING AND ERROR TRACKING
CREATE TABLE IF NOT EXISTS public.ingestion_staging (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID
    REFERENCES public.ingestion_jobs(id) ON DELETE CASCADE,
  source_id UUID NOT NULL
    REFERENCES public.metadata_sources(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('author', 'work', 'edition')),
  source_key TEXT NOT NULL
    CHECK (char_length(trim(source_key)) >= 1),
  raw_payload JSONB NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'staged'
    CHECK (status IN (
      'staged', 'parsed', 'normalized', 'persisted',
      'ignored', 'failed', 'duplicate'
    )),
  target_id UUID DEFAULT NULL,
  rejection_reason TEXT DEFAULT NULL,
  error_message TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ DEFAULT NULL,
  CONSTRAINT uq_staging_source_entity_key
    UNIQUE (source_id, entity_type, source_key)
);

CREATE TABLE IF NOT EXISTS public.ingestion_errors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID
    REFERENCES public.ingestion_jobs(id) ON DELETE CASCADE,
  source_key TEXT DEFAULT NULL,
  entity_type TEXT DEFAULT NULL,
  error_code TEXT DEFAULT NULL,
  error_message TEXT NOT NULL,
  raw_data TEXT DEFAULT NULL,
  stack_trace TEXT DEFAULT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. INDEXES
CREATE INDEX IF NOT EXISTS idx_works_source_fk
  ON public.works (source_id);
CREATE INDEX IF NOT EXISTS idx_works_enrichment
  ON public.works (enrichment_status);
CREATE INDEX IF NOT EXISTS idx_editions_source_fk
  ON public.editions (source_id);
CREATE INDEX IF NOT EXISTS idx_authors_source_fk
  ON public.authors (source_id);
CREATE INDEX IF NOT EXISTS idx_edition_contributors_edition_fk
  ON public.edition_contributors (edition_id);
CREATE INDEX IF NOT EXISTS idx_edition_contributors_author_fk
  ON public.edition_contributors (author_id);
CREATE INDEX IF NOT EXISTS idx_subject_genre_subject_fk
  ON public.subject_genre_mappings (subject_id);
CREATE INDEX IF NOT EXISTS idx_subject_genre_genre_fk
  ON public.subject_genre_mappings (genre_id);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_status
  ON public.ingestion_jobs (status);
CREATE INDEX IF NOT EXISTS idx_staging_job_status
  ON public.ingestion_staging (job_id, status);
CREATE INDEX IF NOT EXISTS idx_staging_source_key
  ON public.ingestion_staging (source_id, entity_type, source_key);
CREATE INDEX IF NOT EXISTS idx_ingestion_errors_job
  ON public.ingestion_errors (job_id);
CREATE INDEX IF NOT EXISTS idx_external_id_type
  ON public.external_identifiers (source_id, identifier_type, external_key);

-- 9. GRANTS AND ROW-LEVEL SECURITY
GRANT SELECT ON public.languages TO anon, authenticated;
GRANT SELECT ON public.subject_genre_mappings TO anon, authenticated;
GRANT SELECT ON public.edition_contributors TO anon, authenticated;

GRANT ALL ON public.languages,
              public.subject_genre_mappings,
              public.edition_contributors,
              public.ingestion_jobs,
              public.ingestion_staging,
              public.ingestion_errors
TO service_role;

ALTER TABLE public.languages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subject_genre_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.edition_contributors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingestion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingestion_staging ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingestion_errors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public Read Languages" ON public.languages;
CREATE POLICY "Public Read Languages"
  ON public.languages FOR SELECT USING (true);

DROP POLICY IF EXISTS "Public Read Subject Genre Mappings"
  ON public.subject_genre_mappings;
CREATE POLICY "Public Read Subject Genre Mappings"
  ON public.subject_genre_mappings FOR SELECT USING (true);

DROP POLICY IF EXISTS "Public Read Edition Contributors"
  ON public.edition_contributors;
CREATE POLICY "Public Read Edition Contributors"
  ON public.edition_contributors FOR SELECT USING (true);

-- No anon/authenticated policies are created for ingestion operational tables.
-- service_role bypasses RLS and is used only by the server-side ingestion worker.
