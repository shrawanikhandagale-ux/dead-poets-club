-- =============================================================================
-- DPC Phase 10 Corrective Migration: Anonymous Privacy & Recommendation RPCs
-- Target: public.marginalia_letters, public.book_recommendations
--
-- Fixes:
--   1. Revokes anon direct SELECT and restricts authenticated direct SELECT
--      on marginalia_letters and book_recommendations to owner-only.
--   2. Adds SECURITY DEFINER RPCs get_marginalia_letters() and
--      get_book_recommendation_by_token(TEXT) with SET search_path = '',
--      explicit column lists, and SQL-layer NULL masking for anonymous
--      author_id / sender_id.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Restrict direct SELECT on marginalia_letters & book_recommendations
-- -----------------------------------------------------------------------------
REVOKE SELECT ON public.marginalia_letters, public.book_recommendations FROM anon;

DROP POLICY IF EXISTS "marginalia_letters_select_public" ON public.marginalia_letters;
DROP POLICY IF EXISTS "marginalia_letters_select_own" ON public.marginalia_letters;
CREATE POLICY "marginalia_letters_select_own"
  ON public.marginalia_letters
  FOR SELECT
  TO authenticated
  USING (auth.uid() = author_id);

DROP POLICY IF EXISTS "book_recommendations_select_public" ON public.book_recommendations;
DROP POLICY IF EXISTS "book_recommendations_select_own" ON public.book_recommendations;
CREATE POLICY "book_recommendations_select_own"
  ON public.book_recommendations
  FOR SELECT
  TO authenticated
  USING (auth.uid() = sender_id);

-- -----------------------------------------------------------------------------
-- 2. Public-read RPC for Community Letters (masks author_id when is_anonymous)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_marginalia_letters(
  p_limit INTEGER DEFAULT 50,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE (
  id UUID,
  author_id UUID,
  author_name TEXT,
  author_handle TEXT,
  work_id UUID,
  book_title TEXT,
  quote_or_page TEXT,
  content TEXT,
  is_anonymous BOOLEAN,
  created_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT
    l.id,
    CASE WHEN l.is_anonymous THEN NULL ELSE l.author_id END AS author_id,
    CASE
      WHEN l.is_anonymous THEN 'Anonymous'
      ELSE COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.username), ''), 'Member')
    END AS author_name,
    CASE WHEN l.is_anonymous THEN NULL ELSE p.username END AS author_handle,
    l.work_id,
    l.book_title,
    l.quote_or_page,
    l.content,
    l.is_anonymous,
    l.created_at
  FROM public.marginalia_letters AS l
  LEFT JOIN public.profiles AS p ON p.id = l.author_id
  ORDER BY l.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
$$;

REVOKE ALL ON FUNCTION public.get_marginalia_letters(INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_marginalia_letters(INTEGER, INTEGER) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Exact-token RPC for Book Recommendations (masks sender_id when anonymous)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_book_recommendation_by_token(
  p_token TEXT
)
RETURNS TABLE (
  id UUID,
  token TEXT,
  sender_id UUID,
  sender_name TEXT,
  work_id UUID,
  book_title TEXT,
  legacy_book_id TEXT,
  is_anonymous BOOLEAN,
  message TEXT,
  created_at TIMESTAMPTZ
)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT
    r.id,
    r.token,
    CASE WHEN r.is_anonymous THEN NULL ELSE r.sender_id END AS sender_id,
    CASE
      WHEN r.is_anonymous THEN 'Someone'
      ELSE COALESCE(NULLIF(btrim(p.display_name), ''), NULLIF(btrim(p.username), ''), 'A fellow reader')
    END AS sender_name,
    r.work_id,
    r.book_title,
    r.legacy_book_id,
    r.is_anonymous,
    r.message,
    r.created_at
  FROM public.book_recommendations AS r
  LEFT JOIN public.profiles AS p ON p.id = r.sender_id
  WHERE char_length(btrim(COALESCE(p_token, ''))) BETWEEN 4 AND 40
    AND r.token = btrim(p_token)
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_book_recommendation_by_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_book_recommendation_by_token(TEXT) TO anon, authenticated;

COMMIT;
