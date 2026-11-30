-- ==============================================================================
-- DEAD POETS CLUB (DPC) — PHASE 1: SECURITY HARDENING & INDEXES (PENDING REVIEW)
-- Target: Supabase Hosted Project qdnleqyiymddxoesicvj
-- NOTE: Do NOT run automatically. Review and approve before applying.
-- ==============================================================================

-- 1. Legacy table hardening: public.books & public.blog
--    public.books currently has RLS disabled (critical Supabase Security Advisor lint).
--    Verify no data exists in public.books/public.blog before dropping, OR enable RLS.
--    Option A (Recommended if legacy tables are unused):
-- DROP TABLE IF EXISTS public.books CASCADE;
-- DROP TABLE IF EXISTS public.blog CASCADE;

--    Option B (Non-destructive RLS enablement with deny-all default; anon/authenticated have no grants):
ALTER TABLE IF EXISTS public.books ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.blog ENABLE ROW LEVEL SECURITY;

-- 2. Missing Foreign Key Covering Indexes (Supabase Performance Advisor)
CREATE INDEX IF NOT EXISTS idx_external_identifiers_author_fk
  ON public.external_identifiers (author_id) WHERE author_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_external_identifiers_work_fk
  ON public.external_identifiers (work_id) WHERE work_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_external_identifiers_edition_fk
  ON public.external_identifiers (edition_id) WHERE edition_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_source_fk
  ON public.ingestion_jobs (source_id) WHERE source_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shelves_edition_work_fk
  ON public.shelves (edition_id, work_id) WHERE edition_id IS NOT NULL;
