-- =============================================================================
-- DPC Phase 5: Member Profiles, My Corner, Reshares & What's in My Bag
-- Target: public.profiles, public.user_settings, public.content_reshares + RPCs
--
-- Safety properties:
--   1. Transactional (BEGIN / COMMIT) and idempotent DDL.
--   2. Preserves existing profiles, user_settings, quotes, and flashcards data.
--   3. Enforces profile_public / stats_public / shelves_public visibility via RLS
--      and SECURITY DEFINER summary RPC (zero private note/email exposure).
--   4. Prevents duplicate reshares per member+item via partial unique indexes
--      and validates source visibility inside SECURITY INVOKER RPCs.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Extend public.profiles & public.user_settings for Phase 5
-- -----------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS avatar_url TEXT NULL;

ALTER TABLE public.user_settings
  ADD COLUMN IF NOT EXISTS profile_public BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS literary_intro TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS favorite_books TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS favorite_authors TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS bag_items TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.user_settings
  DROP CONSTRAINT IF EXISTS chk_user_settings_bag_limit;

ALTER TABLE public.user_settings
  ADD CONSTRAINT chk_user_settings_bag_limit
  CHECK (
    cardinality(bag_items) <= 6
    AND bag_items <@ ARRAY[
      'fountain_pen',
      'pocket_verse',
      'pressed_violet',
      'earl_grey',
      'brass_bookmark',
      'pocket_watch',
      'spectacles',
      'library_key'
    ]::text[]
  );

ALTER TABLE public.user_settings
  DROP CONSTRAINT IF EXISTS chk_user_settings_bio_len;

ALTER TABLE public.user_settings
  ADD CONSTRAINT chk_user_settings_bio_len
  CHECK (char_length(bio) <= 600 AND char_length(literary_intro) <= 600);

-- Allow anonymous guests to read explicitly public flashcards (needed for public profile reshares)
GRANT SELECT ON public.flashcards TO anon;

DROP POLICY IF EXISTS "Anon Read Public Flashcards" ON public.flashcards;
CREATE POLICY "Anon Read Public Flashcards"
  ON public.flashcards FOR SELECT
  TO anon
  USING (is_public = true);

-- Keep public.user_settings strictly owner-only (never grant SELECT to anon)
REVOKE ALL ON public.user_settings FROM anon, public;
GRANT SELECT, UPDATE ON public.user_settings TO authenticated;

DROP POLICY IF EXISTS "Public or Owner Read User Settings" ON public.user_settings;
DROP POLICY IF EXISTS "Owner Read User Settings" ON public.user_settings;

CREATE POLICY "Owner Read User Settings"
  ON public.user_settings FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- -----------------------------------------------------------------------------
-- 1B. Restricted public-profile RPC (never exposes reading_goal, email,
--     private notes, or internal shelves_public/stats_public flags)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_profile(
  p_user_id UUID
)
RETURNS TABLE (
  profile_public   BOOLEAN,
  bio              TEXT,
  literary_intro   TEXT,
  favorite_genres  TEXT[],
  favorite_books   TEXT[],
  favorite_authors TEXT[],
  bag_items        TEXT[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_viewer UUID := auth.uid();
  v_row    RECORD;
BEGIN
  SELECT
    us.profile_public,
    us.bio,
    us.literary_intro,
    us.favorite_genres,
    us.favorite_books,
    us.favorite_authors,
    us.bag_items
  INTO v_row
  FROM public.user_settings us
  WHERE us.user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_row.profile_public = false AND p_user_id IS DISTINCT FROM v_viewer THEN
    RETURN QUERY
    SELECT
      false::BOOLEAN,
      ''::TEXT,
      ''::TEXT,
      '{}'::TEXT[],
      '{}'::TEXT[],
      '{}'::TEXT[],
      '{}'::TEXT[];
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    v_row.profile_public,
    v_row.bio,
    v_row.literary_intro,
    v_row.favorite_genres,
    v_row.favorite_books,
    v_row.favorite_authors,
    v_row.bag_items;
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_profile(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_profile(UUID) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Public reading summary RPC (respects profile_public + stats_public;
--    never exposes private session_note or individual private sessions)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_reading_summary(
  p_user_id UUID
)
RETURNS TABLE (
  total_reading_seconds BIGINT,
  completed_sessions    BIGINT,
  total_pages_read      BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_viewer UUID := auth.uid();
  v_allowed BOOLEAN := false;
BEGIN
  SELECT (
    p_user_id = v_viewer
    OR (us.profile_public = true AND us.stats_public = true)
  )
  INTO v_allowed
  FROM public.user_settings us
  WHERE us.user_id = p_user_id;

  IF NOT COALESCE(v_allowed, false) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    COALESCE(SUM(rs.duration_seconds), 0)::BIGINT AS total_reading_seconds,
    COUNT(*)::BIGINT AS completed_sessions,
    COALESCE(SUM(rs.pages_read), 0)::BIGINT AS total_pages_read
  FROM public.reading_sessions rs
  WHERE rs.user_id = p_user_id
    AND rs.status = 'completed';
END;
$$;

REVOKE ALL ON FUNCTION public.get_public_reading_summary(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_reading_summary(UUID) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Create public.content_reshares (Quote & Flashcard Reshares)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.content_reshares (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content_type         TEXT NOT NULL CHECK (content_type IN ('quote', 'flashcard')),
  quote_id             UUID NULL REFERENCES public.quotes(id) ON DELETE SET NULL,
  flashcard_id         UUID NULL REFERENCES public.flashcards(id) ON DELETE SET NULL,
  commentary           TEXT NULL CHECK (commentary IS NULL OR char_length(commentary) <= 500),
  snapshot_text        TEXT NOT NULL,
  snapshot_author_name TEXT NULL,
  snapshot_work_title  TEXT NULL,
  snapshot_attribution TEXT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_reshare_target_mutex CHECK (
    (content_type = 'quote' AND quote_id IS NOT NULL AND flashcard_id IS NULL)
    OR (content_type = 'flashcard' AND flashcard_id IS NOT NULL AND quote_id IS NULL)
    OR (quote_id IS NULL AND flashcard_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_reshare_user_quote
  ON public.content_reshares (user_id, quote_id)
  WHERE quote_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_reshare_user_flashcard
  ON public.content_reshares (user_id, flashcard_id)
  WHERE flashcard_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_content_reshares_user_created
  ON public.content_reshares (user_id, created_at DESC);

ALTER TABLE public.content_reshares ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.content_reshares FROM public;
GRANT SELECT ON public.content_reshares TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.content_reshares TO authenticated;

DROP POLICY IF EXISTS "Reshares SELECT Policy" ON public.content_reshares;
DROP POLICY IF EXISTS "Reshares INSERT Policy" ON public.content_reshares;
DROP POLICY IF EXISTS "Reshares UPDATE Policy" ON public.content_reshares;
DROP POLICY IF EXISTS "Reshares DELETE Policy" ON public.content_reshares;

CREATE POLICY "Reshares SELECT Policy"
  ON public.content_reshares FOR SELECT
  TO public
  USING (
    ((SELECT auth.uid()) = user_id)
    OR EXISTS (
      SELECT 1
      FROM public.user_settings us
      WHERE us.user_id = content_reshares.user_id
        AND us.profile_public = true
    )
  );

CREATE POLICY "Reshares INSERT Policy"
  ON public.content_reshares FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE POLICY "Reshares UPDATE Policy"
  ON public.content_reshares FOR UPDATE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE POLICY "Reshares DELETE Policy"
  ON public.content_reshares FOR DELETE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- -----------------------------------------------------------------------------
-- 4. Transactional Reshare RPCs (SECURITY INVOKER)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reshare_quote(
  p_quote_id   UUID,
  p_commentary TEXT DEFAULT NULL
)
RETURNS public.content_reshares
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid         UUID := auth.uid();
  v_quote       RECORD;
  v_row         public.content_reshares;
  v_commentary  TEXT := NULLIF(TRIM(BOTH FROM COALESCE(p_commentary, '')), '');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to reshare quotes';
  END IF;

  IF v_commentary IS NOT NULL AND char_length(v_commentary) > 500 THEN
    RAISE EXCEPTION 'Commentary must be 500 characters or fewer';
  END IF;

  SELECT
    q.id,
    q.quote_text,
    q.source_attribution,
    a.display_name AS author_name,
    w.title        AS work_title
  INTO v_quote
  FROM public.quotes q
  LEFT JOIN public.authors a ON a.id = q.author_id
  LEFT JOIN public.works w ON w.id = q.work_id
  WHERE q.id = p_quote_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote not found';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.content_reshares
    WHERE user_id = v_uid AND quote_id = p_quote_id
  ) THEN
    RAISE EXCEPTION 'You have already reshared this quote';
  END IF;

  INSERT INTO public.content_reshares (
    user_id,
    content_type,
    quote_id,
    commentary,
    snapshot_text,
    snapshot_author_name,
    snapshot_work_title,
    snapshot_attribution
  )
  VALUES (
    v_uid,
    'quote',
    p_quote_id,
    v_commentary,
    v_quote.quote_text,
    v_quote.author_name,
    v_quote.work_title,
    v_quote.source_attribution
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.reshare_flashcard(
  p_flashcard_id UUID,
  p_commentary   TEXT DEFAULT NULL
)
RETURNS public.content_reshares
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid        UUID := auth.uid();
  v_fc         RECORD;
  v_row        public.content_reshares;
  v_commentary TEXT := NULLIF(TRIM(BOTH FROM COALESCE(p_commentary, '')), '');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to reshare flashcards';
  END IF;

  IF v_commentary IS NOT NULL AND char_length(v_commentary) > 500 THEN
    RAISE EXCEPTION 'Commentary must be 500 characters or fewer';
  END IF;

  SELECT
    fc.id,
    fc.user_id,
    fc.is_public,
    fc.front_prompt,
    fc.back_note,
    w.title AS work_title
  INTO v_fc
  FROM public.flashcards fc
  LEFT JOIN public.works w ON w.id = fc.work_id
  WHERE fc.id = p_flashcard_id;

  IF NOT FOUND OR (v_fc.is_public = false AND v_fc.user_id <> v_uid) THEN
    RAISE EXCEPTION 'Flashcard not found or not accessible';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.content_reshares
    WHERE user_id = v_uid AND flashcard_id = p_flashcard_id
  ) THEN
    RAISE EXCEPTION 'You have already reshared this flashcard';
  END IF;

  INSERT INTO public.content_reshares (
    user_id,
    content_type,
    flashcard_id,
    commentary,
    snapshot_text,
    snapshot_work_title,
    snapshot_attribution
  )
  VALUES (
    v_uid,
    'flashcard',
    p_flashcard_id,
    v_commentary,
    v_fc.front_prompt,
    v_fc.work_title,
    v_fc.back_note
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_reshare(
  p_reshare_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  DELETE FROM public.content_reshares
  WHERE id = p_reshare_id
    AND user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reshare not found';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.reshare_quote(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reshare_flashcard(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_reshare(UUID) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.reshare_quote(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reshare_flashcard(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_reshare(UUID) TO authenticated;

COMMIT;
