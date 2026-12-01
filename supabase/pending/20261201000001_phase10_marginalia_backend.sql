-- =============================================================================
-- DPC Phase 10: Marginalia Backend Integration
-- Target: marginalia_letters, marginalia_letter_replies, marginalia_letter_likes,
--         marginalia_prompt_responses, book_recommendations + RLS & Indexes
--
-- Safety properties:
--   1. Transactional (BEGIN / COMMIT) and idempotent DDL.
--   2. RLS enabled on every table; owner-only INSERT/UPDATE/DELETE via auth.uid().
--   3. Private prompt responses (is_private = true) are visible ONLY to owner.
--   4. Reuses public.profiles(id) and public.works(id) without duplicating books.
--   5. No unnecessary SECURITY DEFINER functions.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Community Letters
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.marginalia_letters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_id UUID NULL REFERENCES public.works(id) ON DELETE SET NULL,
  book_title TEXT NULL CHECK (book_title IS NULL OR char_length(book_title) <= 180),
  quote_or_page TEXT NULL CHECK (quote_or_page IS NULL OR char_length(quote_or_page) <= 120),
  content TEXT NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 2000),
  is_anonymous BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_marginalia_letters_created
  ON public.marginalia_letters (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_marginalia_letters_work
  ON public.marginalia_letters (work_id)
  WHERE work_id IS NOT NULL;

ALTER TABLE public.marginalia_letters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "marginalia_letters_select_public" ON public.marginalia_letters;
CREATE POLICY "marginalia_letters_select_public"
  ON public.marginalia_letters
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "marginalia_letters_insert_own" ON public.marginalia_letters;
CREATE POLICY "marginalia_letters_insert_own"
  ON public.marginalia_letters
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "marginalia_letters_update_own" ON public.marginalia_letters;
CREATE POLICY "marginalia_letters_update_own"
  ON public.marginalia_letters
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = author_id)
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "marginalia_letters_delete_own" ON public.marginalia_letters;
CREATE POLICY "marginalia_letters_delete_own"
  ON public.marginalia_letters
  FOR DELETE
  TO authenticated
  USING (auth.uid() = author_id);

-- -----------------------------------------------------------------------------
-- 2. Letter Replies
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.marginalia_letter_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  letter_id UUID NOT NULL REFERENCES public.marginalia_letters(id) ON DELETE CASCADE,
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content TEXT NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_marginalia_replies_letter_created
  ON public.marginalia_letter_replies (letter_id, created_at ASC);

ALTER TABLE public.marginalia_letter_replies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "marginalia_replies_select_public" ON public.marginalia_letter_replies;
CREATE POLICY "marginalia_replies_select_public"
  ON public.marginalia_letter_replies
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "marginalia_replies_insert_own" ON public.marginalia_letter_replies;
CREATE POLICY "marginalia_replies_insert_own"
  ON public.marginalia_letter_replies
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "marginalia_replies_delete_own" ON public.marginalia_letter_replies;
CREATE POLICY "marginalia_replies_delete_own"
  ON public.marginalia_letter_replies
  FOR DELETE
  TO authenticated
  USING (auth.uid() = author_id);

-- -----------------------------------------------------------------------------
-- 3. Letter Likes (1 like per user per letter)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.marginalia_letter_likes (
  letter_id UUID NOT NULL REFERENCES public.marginalia_letters(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (letter_id, user_id)
);

ALTER TABLE public.marginalia_letter_likes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "marginalia_likes_select_public" ON public.marginalia_letter_likes;
CREATE POLICY "marginalia_likes_select_public"
  ON public.marginalia_letter_likes
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "marginalia_likes_insert_own" ON public.marginalia_letter_likes;
CREATE POLICY "marginalia_likes_insert_own"
  ON public.marginalia_letter_likes
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "marginalia_likes_delete_own" ON public.marginalia_letter_likes;
CREATE POLICY "marginalia_likes_delete_own"
  ON public.marginalia_letter_likes
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 4. Dear Marginalia Prompt Responses (supports is_private)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.marginalia_prompt_responses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  prompt_id TEXT NOT NULL CHECK (char_length(btrim(prompt_id)) BETWEEN 1 AND 80),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_id UUID NULL REFERENCES public.works(id) ON DELETE SET NULL,
  book_title TEXT NULL CHECK (book_title IS NULL OR char_length(book_title) <= 180),
  content TEXT NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 2000),
  is_private BOOLEAN NOT NULL DEFAULT false,
  response_date DATE NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')::date,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_marginalia_responses_prompt_created
  ON public.marginalia_prompt_responses (prompt_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_marginalia_responses_user_date
  ON public.marginalia_prompt_responses (user_id, response_date DESC);

ALTER TABLE public.marginalia_prompt_responses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "marginalia_responses_select_public_or_own" ON public.marginalia_prompt_responses;
CREATE POLICY "marginalia_responses_select_public_or_own"
  ON public.marginalia_prompt_responses
  FOR SELECT
  TO anon, authenticated
  USING (is_private = false OR auth.uid() = user_id);

DROP POLICY IF EXISTS "marginalia_responses_insert_own" ON public.marginalia_prompt_responses;
CREATE POLICY "marginalia_responses_insert_own"
  ON public.marginalia_prompt_responses
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "marginalia_responses_delete_own" ON public.marginalia_prompt_responses;
CREATE POLICY "marginalia_responses_delete_own"
  ON public.marginalia_prompt_responses
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- -----------------------------------------------------------------------------
-- 5. Book Recommendations ("Leave This Book for Someone")
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.book_recommendations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token TEXT NOT NULL UNIQUE CHECK (char_length(btrim(token)) BETWEEN 4 AND 40),
  sender_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_id UUID NULL REFERENCES public.works(id) ON DELETE SET NULL,
  book_title TEXT NOT NULL CHECK (char_length(btrim(book_title)) BETWEEN 1 AND 180),
  legacy_book_id TEXT NULL,
  is_anonymous BOOLEAN NOT NULL DEFAULT false,
  message TEXT NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_book_recommendations_created
  ON public.book_recommendations (created_at DESC);

ALTER TABLE public.book_recommendations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "book_recommendations_select_public" ON public.book_recommendations;
CREATE POLICY "book_recommendations_select_public"
  ON public.book_recommendations
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "book_recommendations_insert_own" ON public.book_recommendations;
CREATE POLICY "book_recommendations_insert_own"
  ON public.book_recommendations
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = sender_id);

DROP POLICY IF EXISTS "book_recommendations_delete_own" ON public.book_recommendations;
CREATE POLICY "book_recommendations_delete_own"
  ON public.book_recommendations
  FOR DELETE
  TO authenticated
  USING (auth.uid() = sender_id);

-- -----------------------------------------------------------------------------
-- 6. Grants
-- -----------------------------------------------------------------------------
REVOKE ALL ON public.marginalia_letters, public.marginalia_letter_replies,
  public.marginalia_letter_likes, public.marginalia_prompt_responses,
  public.book_recommendations FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.marginalia_letters, public.marginalia_letter_replies,
  public.marginalia_letter_likes, public.marginalia_prompt_responses,
  public.book_recommendations TO anon, authenticated;

GRANT INSERT, UPDATE, DELETE ON public.marginalia_letters TO authenticated;
GRANT INSERT, DELETE ON public.marginalia_letter_replies,
  public.marginalia_letter_likes, public.marginalia_prompt_responses,
  public.book_recommendations TO authenticated;

COMMIT;
