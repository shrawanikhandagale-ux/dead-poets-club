-- =============================================================================
-- DPC Phase 4: Reading Sessions, Progress, Bookmarks & Annotations
-- Target: public.shelves, public.annotations, public.reading_sessions + RPCs
--
-- Safety properties:
--   1. Idempotent DDL (IF NOT EXISTS / DROP ... IF EXISTS).
--   2. Preserves existing shelves & annotations data and ownership RLS.
--   3. Enforces at most ONE open ('active' or 'paused') reading session per
--      member via partial unique index uq_one_open_reading_session_per_user.
--   4. Computes session duration and shelf progress atomically server-side
--      via SECURITY INVOKER RPCs with empty search_path.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Extend public.shelves for 'paused' status and total_pages tracking
-- -----------------------------------------------------------------------------
ALTER TABLE public.shelves
  DROP CONSTRAINT IF EXISTS shelves_status_check;

ALTER TABLE public.shelves
  ADD CONSTRAINT shelves_status_check
  CHECK (status IN ('want_to_read', 'currently_reading', 'paused', 'read', 'abandoned'));

ALTER TABLE public.shelves
  ADD COLUMN IF NOT EXISTS total_pages INTEGER NULL;

ALTER TABLE public.shelves
  DROP CONSTRAINT IF EXISTS shelves_total_pages_check;

ALTER TABLE public.shelves
  ADD CONSTRAINT shelves_total_pages_check
  CHECK (total_pages IS NULL OR total_pages > 0);

-- -----------------------------------------------------------------------------
-- 2. Extend public.annotations for bookmarks, highlights & private notes
-- -----------------------------------------------------------------------------
ALTER TABLE public.annotations
  ADD COLUMN IF NOT EXISTS annotation_type TEXT NOT NULL DEFAULT 'note';

ALTER TABLE public.annotations
  DROP CONSTRAINT IF EXISTS annotations_type_check;

ALTER TABLE public.annotations
  ADD CONSTRAINT annotations_type_check
  CHECK (annotation_type IN ('bookmark', 'highlight', 'note'));

ALTER TABLE public.annotations
  ADD COLUMN IF NOT EXISTS location_label TEXT NULL;

ALTER TABLE public.annotations
  ALTER COLUMN note SET DEFAULT '';

ALTER TABLE public.annotations
  DROP CONSTRAINT IF EXISTS annotations_note_check;

ALTER TABLE public.annotations
  ADD CONSTRAINT annotations_note_check
  CHECK (
    char_length(TRIM(BOTH FROM note)) >= 1
    OR char_length(TRIM(BOTH FROM COALESCE(passage, ''))) >= 1
    OR annotation_type = 'bookmark'
  );

DROP POLICY IF EXISTS "Owner Manage Annotations" ON public.annotations;
DROP POLICY IF EXISTS "Annotations SELECT Policy" ON public.annotations;
DROP POLICY IF EXISTS "Annotations INSERT Policy" ON public.annotations;
DROP POLICY IF EXISTS "Annotations UPDATE Policy" ON public.annotations;
DROP POLICY IF EXISTS "Annotations DELETE Policy" ON public.annotations;

CREATE POLICY "Annotations SELECT Policy"
  ON public.annotations FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY "Annotations INSERT Policy"
  ON public.annotations FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE POLICY "Annotations UPDATE Policy"
  ON public.annotations FOR UPDATE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE POLICY "Annotations DELETE Policy"
  ON public.annotations FOR DELETE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE INDEX IF NOT EXISTS idx_annotations_user_work_created
  ON public.annotations (user_id, work_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 3. Create public.reading_sessions
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reading_sessions (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_id          UUID NOT NULL REFERENCES public.works(id) ON DELETE CASCADE,
  edition_id       UUID NULL REFERENCES public.editions(id) ON DELETE SET NULL,
  status           TEXT NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'paused', 'completed', 'discarded')),
  started_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_resumed_at  TIMESTAMPTZ NULL,
  paused_at        TIMESTAMPTZ NULL,
  ended_at         TIMESTAMPTZ NULL,
  reading_date     DATE NOT NULL DEFAULT CURRENT_DATE,
  duration_seconds INTEGER NOT NULL DEFAULT 0
                     CHECK (duration_seconds >= 0 AND duration_seconds <= 86400),
  pages_start      INTEGER NULL CHECK (pages_start IS NULL OR pages_start >= 0),
  pages_end        INTEGER NULL CHECK (pages_end IS NULL OR pages_end >= 0),
  pages_read       INTEGER NOT NULL DEFAULT 0
                     CHECK (pages_read >= 0 AND pages_read <= 10000),
  session_note     TEXT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_reading_session_pages
    CHECK (pages_end IS NULL OR pages_start IS NULL OR pages_end >= pages_start),
  CONSTRAINT chk_reading_session_dates
    CHECK (ended_at IS NULL OR ended_at >= started_at)
);

-- Enforce at most ONE open ('active' or 'paused') session per member
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_open_reading_session_per_user
  ON public.reading_sessions (user_id)
  WHERE status IN ('active', 'paused');

CREATE INDEX IF NOT EXISTS idx_reading_sessions_user_date
  ON public.reading_sessions (user_id, reading_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reading_sessions_user_work
  ON public.reading_sessions (user_id, work_id);

ALTER TABLE public.reading_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.reading_sessions FROM anon, public;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reading_sessions TO authenticated;

DROP POLICY IF EXISTS "Reading Sessions SELECT Policy" ON public.reading_sessions;
DROP POLICY IF EXISTS "Reading Sessions INSERT Policy" ON public.reading_sessions;
DROP POLICY IF EXISTS "Reading Sessions UPDATE Policy" ON public.reading_sessions;
DROP POLICY IF EXISTS "Reading Sessions DELETE Policy" ON public.reading_sessions;

CREATE POLICY "Reading Sessions SELECT Policy"
  ON public.reading_sessions FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY "Reading Sessions INSERT Policy"
  ON public.reading_sessions FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE POLICY "Reading Sessions UPDATE Policy"
  ON public.reading_sessions FOR UPDATE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE POLICY "Reading Sessions DELETE Policy"
  ON public.reading_sessions FOR DELETE
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- -----------------------------------------------------------------------------
-- 4. Transactional RPCs for Reading Session Lifecycle (SECURITY INVOKER)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_reading_session(
  p_work_id     UUID,
  p_edition_id  UUID DEFAULT NULL,
  p_pages_start INTEGER DEFAULT NULL
)
RETURNS public.reading_sessions
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.reading_sessions;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required to start a reading session';
  END IF;

  IF p_pages_start IS NOT NULL AND p_pages_start < 0 THEN
    RAISE EXCEPTION 'Starting page must be non-negative';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.reading_sessions
    WHERE user_id = v_uid
      AND status IN ('active', 'paused')
  ) THEN
    RAISE EXCEPTION 'An active or paused reading session is already open';
  END IF;

  INSERT INTO public.reading_sessions (
    user_id,
    work_id,
    edition_id,
    status,
    started_at,
    last_resumed_at,
    reading_date,
    pages_start
  )
  VALUES (
    v_uid,
    p_work_id,
    p_edition_id,
    'active',
    now(),
    now(),
    CURRENT_DATE,
    p_pages_start
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.pause_reading_session(
  p_session_id UUID
)
RETURNS public.reading_sessions
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_row     public.reading_sessions;
  v_elapsed INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT *
  INTO v_row
  FROM public.reading_sessions
  WHERE id = p_session_id
    AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reading session not found';
  END IF;

  IF v_row.status <> 'active' THEN
    RAISE EXCEPTION 'Only an active reading session can be paused';
  END IF;

  v_elapsed := GREATEST(
    0,
    FLOOR(EXTRACT(EPOCH FROM (now() - COALESCE(v_row.last_resumed_at, v_row.started_at))))::INTEGER
  );

  UPDATE public.reading_sessions
  SET
    status           = 'paused',
    duration_seconds = LEAST(86400, v_row.duration_seconds + v_elapsed),
    paused_at        = now(),
    last_resumed_at  = NULL,
    updated_at       = now()
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.resume_reading_session(
  p_session_id UUID
)
RETURNS public.reading_sessions
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.reading_sessions;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT *
  INTO v_row
  FROM public.reading_sessions
  WHERE id = p_session_id
    AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reading session not found';
  END IF;

  IF v_row.status <> 'paused' THEN
    RAISE EXCEPTION 'Only a paused reading session can be resumed';
  END IF;

  UPDATE public.reading_sessions
  SET
    status          = 'active',
    last_resumed_at = now(),
    paused_at       = NULL,
    updated_at      = now()
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_reading_session(
  p_session_id   UUID,
  p_pages_end    INTEGER DEFAULT NULL,
  p_session_note TEXT DEFAULT NULL,
  p_total_pages  INTEGER DEFAULT NULL
)
RETURNS public.reading_sessions
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid        UUID := auth.uid();
  v_row        public.reading_sessions;
  v_elapsed    INTEGER := 0;
  v_final_secs INTEGER;
  v_pages_read INTEGER := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT *
  INTO v_row
  FROM public.reading_sessions
  WHERE id = p_session_id
    AND user_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reading session not found';
  END IF;

  IF v_row.status NOT IN ('active', 'paused') THEN
    RAISE EXCEPTION 'Reading session is already closed';
  END IF;

  IF p_pages_end IS NOT NULL AND p_pages_end < 0 THEN
    RAISE EXCEPTION 'Ending page must be non-negative';
  END IF;

  IF p_total_pages IS NOT NULL AND p_total_pages <= 0 THEN
    RAISE EXCEPTION 'Total pages must be positive';
  END IF;

  IF p_pages_end IS NOT NULL AND v_row.pages_start IS NOT NULL AND p_pages_end < v_row.pages_start THEN
    RAISE EXCEPTION 'Ending page cannot be less than starting page';
  END IF;

  IF v_row.status = 'active' THEN
    v_elapsed := GREATEST(
      0,
      FLOOR(EXTRACT(EPOCH FROM (now() - COALESCE(v_row.last_resumed_at, v_row.started_at))))::INTEGER
    );
  END IF;

  v_final_secs := LEAST(86400, v_row.duration_seconds + v_elapsed);

  IF p_pages_end IS NOT NULL THEN
    v_pages_read := GREATEST(0, p_pages_end - COALESCE(v_row.pages_start, 0));
  END IF;

  UPDATE public.reading_sessions
  SET
    status           = 'completed',
    ended_at         = now(),
    last_resumed_at  = NULL,
    duration_seconds = v_final_secs,
    pages_end        = p_pages_end,
    pages_read       = LEAST(10000, v_pages_read),
    session_note     = NULLIF(TRIM(BOTH FROM COALESCE(p_session_note, '')), ''),
    updated_at       = now()
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  -- Atomically sync progress onto public.shelves
  INSERT INTO public.shelves (
    user_id,
    work_id,
    edition_id,
    status,
    started_at,
    progress_pages,
    total_pages,
    updated_at
  )
  VALUES (
    v_uid,
    v_row.work_id,
    v_row.edition_id,
    'currently_reading',
    CURRENT_DATE,
    COALESCE(p_pages_end, 0),
    p_total_pages,
    now()
  )
  ON CONFLICT (user_id, work_id) DO UPDATE
  SET
    progress_pages = COALESCE(p_pages_end, public.shelves.progress_pages),
    total_pages    = COALESCE(p_total_pages, public.shelves.total_pages),
    started_at     = COALESCE(public.shelves.started_at, CURRENT_DATE),
    status         = CASE
                       WHEN public.shelves.status = 'read' THEN 'read'
                       ELSE 'currently_reading'
                     END,
    updated_at     = now();

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.discard_reading_session(
  p_session_id UUID
)
RETURNS public.reading_sessions
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.reading_sessions;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.reading_sessions
  SET
    status          = 'discarded',
    ended_at        = now(),
    last_resumed_at = NULL,
    updated_at      = now()
  WHERE id = p_session_id
    AND user_id = v_uid
    AND status IN ('active', 'paused')
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Open reading session not found';
  END IF;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.start_reading_session(UUID, UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.pause_reading_session(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.resume_reading_session(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_reading_session(UUID, INTEGER, TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.discard_reading_session(UUID) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.start_reading_session(UUID, UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pause_reading_session(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.resume_reading_session(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_reading_session(UUID, INTEGER, TEXT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.discard_reading_session(UUID) TO authenticated;

COMMIT;
