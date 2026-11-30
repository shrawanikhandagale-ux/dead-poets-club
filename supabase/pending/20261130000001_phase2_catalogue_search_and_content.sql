-- ==============================================================================
-- DEAD POETS CLUB (DPC) — PHASE 2: CATALOGUE SEARCH RPC & CONTENT FOUNDATION
-- Target: Supabase Hosted Project qdnleqyiymddxoesicvj
-- NOTE: Pending review and approval. Do NOT execute automatically.
-- ==============================================================================

-- 1. SERVER-SIDE TRIGRAM SEARCH & PAGINATION RPC
-- Leverages existing GIN pg_trgm indexes on works.title and authors.display_name
CREATE OR REPLACE FUNCTION public.search_catalogue_works(
  p_query TEXT DEFAULT '',
  p_genre TEXT DEFAULT 'All',
  p_sort TEXT DEFAULT 'rating',
  p_limit INTEGER DEFAULT 24,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
  work_id UUID,
  total_count BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH matched AS (
    SELECT DISTINCT w.id, w.title, w.first_published_year, w.benchmark_rating
    FROM public.works w
    LEFT JOIN public.work_authors wa ON wa.work_id = w.id
    LEFT JOIN public.authors a ON a.id = wa.author_id
    LEFT JOIN public.work_genres wg ON wg.work_id = w.id
    LEFT JOIN public.genres g ON g.id = wg.genre_id
    WHERE
      (p_genre IS NULL OR p_genre = '' OR p_genre = 'All' OR lower(g.name) = lower(p_genre))
      AND (
        p_query IS NULL
        OR btrim(p_query) = ''
        OR w.title ILIKE '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%' ESCAPE '\'
        OR w.description ILIKE '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%' ESCAPE '\'
        OR a.display_name ILIKE '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%' ESCAPE '\'
      )
  )
  SELECT
    m.id AS work_id,
    COUNT(*) OVER() AS total_count
  FROM matched m
  ORDER BY
    CASE WHEN p_sort = 'rating' THEN m.benchmark_rating END DESC NULLS LAST,
    CASE WHEN p_sort = 'year' THEN m.first_published_year END ASC NULLS LAST,
    m.title ASC
  LIMIT GREATEST(1, LEAST(p_limit, 48))
  OFFSET GREATEST(0, p_offset);
$$;

GRANT EXECUTE ON FUNCTION public.search_catalogue_works(TEXT, TEXT, TEXT, INTEGER, INTEGER) TO anon, authenticated;

-- 2. CONTENT FOUNDATION TABLES (Reviews, Private Annotations, Poems, Quotes, Flashcards)

-- Reviews (Public when published; Owner CRUD)
CREATE TABLE IF NOT EXISTS public.reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_id UUID NOT NULL REFERENCES public.works(id) ON DELETE CASCADE,
  rating NUMERIC(2,1) CHECK (rating IS NULL OR (rating >= 1.0 AND rating <= 5.0)),
  headline TEXT NOT NULL CHECK (char_length(trim(headline)) BETWEEN 1 AND 200),
  body TEXT NOT NULL CHECK (char_length(trim(body)) >= 1),
  quote TEXT DEFAULT NULL,
  mood_tags TEXT[] NOT NULL DEFAULT '{}',
  is_spoiler BOOLEAN NOT NULL DEFAULT false,
  mode TEXT NOT NULL DEFAULT 'shelf' CHECK (mode IN ('shelf', 'margins')),
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_reviews_work_published ON public.reviews (work_id, created_at DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS idx_reviews_user ON public.reviews (user_id, created_at DESC);

ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.reviews TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reviews TO authenticated;

CREATE POLICY "Public Read Published Reviews" ON public.reviews
  FOR SELECT USING (status = 'published' OR (select auth.uid()) = user_id);
CREATE POLICY "Owner Insert Reviews" ON public.reviews
  FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "Owner Update Reviews" ON public.reviews
  FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "Owner Delete Reviews" ON public.reviews
  FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

-- Private Annotations (Strictly owner-only)
CREATE TABLE IF NOT EXISTS public.annotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_id UUID NOT NULL REFERENCES public.works(id) ON DELETE CASCADE,
  passage TEXT DEFAULT NULL,
  note TEXT NOT NULL CHECK (char_length(trim(note)) >= 1),
  page_number INTEGER DEFAULT NULL CHECK (page_number IS NULL OR page_number > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_annotations_user_work ON public.annotations (user_id, work_id, created_at DESC);

ALTER TABLE public.annotations ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.annotations TO authenticated;

CREATE POLICY "Owner Manage Annotations" ON public.annotations
  FOR ALL TO authenticated
  USING ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

-- Public-Domain Poems Corpus (Attribution preserved)
CREATE TABLE IF NOT EXISTS public.poems (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  legacy_code VARCHAR(16) UNIQUE DEFAULT NULL,
  title TEXT NOT NULL CHECK (char_length(trim(title)) >= 1),
  poet TEXT NOT NULL CHECK (char_length(trim(poet)) >= 1),
  period TEXT DEFAULT NULL,
  theme TEXT DEFAULT NULL,
  lines TEXT[] NOT NULL,
  source_attribution TEXT NOT NULL DEFAULT 'Public Domain',
  is_public_domain BOOLEAN NOT NULL DEFAULT true,
  capsule_color VARCHAR(16) NOT NULL DEFAULT '#755151',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.poems ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.poems TO anon, authenticated;
CREATE POLICY "Public Read Poems" ON public.poems FOR SELECT USING (true);

-- Literary Quotes (Attribution & work linkage)
CREATE TABLE IF NOT EXISTS public.quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  work_id UUID REFERENCES public.works(id) ON DELETE CASCADE,
  author_id UUID REFERENCES public.authors(id) ON DELETE SET NULL,
  quote_text TEXT NOT NULL CHECK (char_length(trim(quote_text)) >= 1),
  speaker TEXT DEFAULT NULL,
  source_attribution TEXT NOT NULL DEFAULT 'DPC Literary Archive',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quotes_work ON public.quotes (work_id);

ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.quotes TO anon, authenticated;
CREATE POLICY "Public Read Quotes" ON public.quotes FOR SELECT USING (true);

-- Study Flashcards (Extensible for future discovery/study feeds)
CREATE TABLE IF NOT EXISTS public.flashcards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_id UUID REFERENCES public.works(id) ON DELETE SET NULL,
  front_prompt TEXT NOT NULL CHECK (char_length(trim(front_prompt)) >= 1),
  back_note TEXT NOT NULL CHECK (char_length(trim(back_note)) >= 1),
  tags TEXT[] NOT NULL DEFAULT '{}',
  is_public BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_flashcards_user ON public.flashcards (user_id, created_at DESC);

ALTER TABLE public.flashcards ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.flashcards TO authenticated;

CREATE POLICY "Read Own or Public Flashcards" ON public.flashcards
  FOR SELECT TO authenticated USING ((select auth.uid()) = user_id OR is_public = true);
CREATE POLICY "Owner Insert Flashcards" ON public.flashcards
  FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "Owner Update Flashcards" ON public.flashcards
  FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "Owner Delete Flashcards" ON public.flashcards
  FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);
