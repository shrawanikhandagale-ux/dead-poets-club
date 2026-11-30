-- =============================================================================
-- DPC Phase 7: Café Community & Realtime
-- Target: cafe_room_whispers, cafe_messages, table_share_requests,
--         reading_together_sessions, community_notices, cafe_gatherings,
--         gathering_rsvps, community_reports + RLS, RPCs & Realtime publication
--
-- Safety properties:
--   1. Transactional (BEGIN / COMMIT) and idempotent DDL.
--   2. RLS enabled on every table; no private profile fields, annotations,
--      reading notes, or reporter identities are ever exposed.
--   3. Concurrency-safe rate-limiting triggers (pg_advisory_xact_lock) and
--      unique indexes prevent spam, duplicate pending invites, and message dupes.
--   4. SECURITY DEFINER RPCs (with SET search_path = '', fully qualified names,
--      auth.uid() checks, FOR UPDATE row locks, and narrowly scoped grants)
--      govern table-share lifecycle, RSVP capacity, and reading-together state.
--   5. community_reports is excluded from supabase_realtime; authorized
--      moderators review/update reports via service_role (never client RLS).
--   6. gathering_rsvps attendee user_ids are hidden from anon; anon reads counts
--      via get_gathering_rsvp_counts(UUID[]).
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Shared updated_at trigger helper
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_cafe_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. Room Whispers (short-lived, room-scoped public status bubbles)
-- Retention: whispers expire at expires_at (15m / 30m / 1h / session end) and
-- are hidden from SELECT once expired. Clients clear session whispers on leave.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cafe_room_whispers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id TEXT NOT NULL CHECK (room_id IN ('athenaeum', 'conservatory', 'nocturne')),
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK (char_length(btrim(text)) BETWEEN 1 AND 100),
  expires_at TIMESTAMPTZ NULL,
  client_nonce TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_cafe_room_whispers_room_author UNIQUE (room_id, author_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cafe_room_whispers_nonce
  ON public.cafe_room_whispers (author_id, client_nonce)
  WHERE client_nonce IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cafe_room_whispers_room_expires
  ON public.cafe_room_whispers (room_id, expires_at);

-- Private cooldown tracker so DELETE + INSERT cannot bypass the 2s whisper cooldown.
CREATE TABLE IF NOT EXISTS public.cafe_whisper_cooldowns (
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL CHECK (room_id IN ('athenaeum', 'conservatory', 'nocturne')),
  last_published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (author_id, room_id)
);

ALTER TABLE public.cafe_whisper_cooldowns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cafe_whisper_cooldowns_select_own" ON public.cafe_whisper_cooldowns;
DROP POLICY IF EXISTS "cafe_whisper_cooldowns_insert_own" ON public.cafe_whisper_cooldowns;
DROP POLICY IF EXISTS "cafe_whisper_cooldowns_update_own" ON public.cafe_whisper_cooldowns;

CREATE OR REPLACE FUNCTION public.enforce_cafe_whisper_cooldown()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_last_published TIMESTAMPTZ;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() <> NEW.author_id THEN
    RAISE EXCEPTION 'FORBIDDEN: Author identity mismatch.';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext('cafe_whisper:' || NEW.author_id::text || ':' || NEW.room_id)
  );

  SELECT last_published_at
    INTO v_last_published
    FROM public.cafe_whisper_cooldowns
   WHERE author_id = NEW.author_id
     AND room_id = NEW.room_id
   FOR UPDATE;

  IF FOUND AND v_last_published > (now() - interval '2 seconds') THEN
    RAISE EXCEPTION 'RATE_LIMIT: Please wait a moment before updating your whisper.';
  END IF;

  INSERT INTO public.cafe_whisper_cooldowns (author_id, room_id, last_published_at)
  VALUES (NEW.author_id, NEW.room_id, now())
  ON CONFLICT (author_id, room_id)
  DO UPDATE SET last_published_at = now();

  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_cafe_whisper_cooldown() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_cafe_room_whispers_cooldown ON public.cafe_room_whispers;
CREATE TRIGGER trg_cafe_room_whispers_cooldown
  BEFORE INSERT OR UPDATE ON public.cafe_room_whispers
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_cafe_whisper_cooldown();

ALTER TABLE public.cafe_room_whispers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cafe_room_whispers_select_active" ON public.cafe_room_whispers;
CREATE POLICY "cafe_room_whispers_select_active"
  ON public.cafe_room_whispers
  FOR SELECT
  TO anon, authenticated
  USING (expires_at IS NULL OR expires_at > now());

DROP POLICY IF EXISTS "cafe_room_whispers_insert_own" ON public.cafe_room_whispers;
CREATE POLICY "cafe_room_whispers_insert_own"
  ON public.cafe_room_whispers
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "cafe_room_whispers_update_own" ON public.cafe_room_whispers;
CREATE POLICY "cafe_room_whispers_update_own"
  ON public.cafe_room_whispers
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = author_id)
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "cafe_room_whispers_delete_own" ON public.cafe_room_whispers;
CREATE POLICY "cafe_room_whispers_delete_own"
  ON public.cafe_room_whispers
  FOR DELETE
  TO authenticated
  USING (auth.uid() = author_id);

-- -----------------------------------------------------------------------------
-- 2. Shared Café Chat Cloud (room-scoped messages with pagination & dedupe)
-- Retention: 30-day rolling window via cleanup_expired_cafe_community_data().
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cafe_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id TEXT NOT NULL CHECK (room_id IN ('athenaeum', 'conservatory', 'nocturne')),
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 400),
  client_nonce TEXT NULL,
  edited_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_cafe_messages_author_nonce
  ON public.cafe_messages (author_id, client_nonce)
  WHERE client_nonce IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cafe_messages_room_created
  ON public.cafe_messages (room_id, created_at DESC, id DESC);

CREATE OR REPLACE FUNCTION public.enforce_cafe_message_rate_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_recent_count INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('cafe_msg:' || NEW.author_id::text));

  SELECT COUNT(*)
    INTO v_recent_count
    FROM public.cafe_messages
   WHERE author_id = NEW.author_id
     AND created_at > (now() - interval '10 seconds');

  IF v_recent_count >= 5 THEN
    RAISE EXCEPTION 'RATE_LIMIT: Please pause briefly before sending another message.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cafe_messages_rate_limit ON public.cafe_messages;
CREATE TRIGGER trg_cafe_messages_rate_limit
  BEFORE INSERT ON public.cafe_messages
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_cafe_message_rate_limit();

ALTER TABLE public.cafe_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cafe_messages_select_public" ON public.cafe_messages;
CREATE POLICY "cafe_messages_select_public"
  ON public.cafe_messages
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "cafe_messages_insert_own" ON public.cafe_messages;
CREATE POLICY "cafe_messages_insert_own"
  ON public.cafe_messages
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "cafe_messages_update_own" ON public.cafe_messages;
CREATE POLICY "cafe_messages_update_own"
  ON public.cafe_messages
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = author_id)
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "cafe_messages_delete_own" ON public.cafe_messages;
CREATE POLICY "cafe_messages_delete_own"
  ON public.cafe_messages
  FOR DELETE
  TO authenticated
  USING (auth.uid() = author_id);

-- -----------------------------------------------------------------------------
-- 3. Table-Sharing Requests (RPC-governed state machine; no direct UPDATE/INSERT)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.table_share_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id TEXT NOT NULL CHECK (room_id IN ('athenaeum', 'conservatory', 'nocturne')),
  seat_id TEXT NULL,
  requester_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'cancelled')),
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 160),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '5 minutes'),
  responded_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_table_share_no_self CHECK (requester_id <> recipient_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_table_share_pending_pair
  ON public.table_share_requests (room_id, requester_id, recipient_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_table_share_recipient_status
  ON public.table_share_requests (recipient_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_table_share_updated_at ON public.table_share_requests;
CREATE TRIGGER trg_table_share_updated_at
  BEFORE UPDATE ON public.table_share_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_cafe_updated_at();

ALTER TABLE public.table_share_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "table_share_select_participants" ON public.table_share_requests;
CREATE POLICY "table_share_select_participants"
  ON public.table_share_requests
  FOR SELECT
  TO authenticated
  USING (auth.uid() IN (requester_id, recipient_id));

DROP POLICY IF EXISTS "table_share_insert_requester" ON public.table_share_requests;
DROP POLICY IF EXISTS "table_share_update_participants" ON public.table_share_requests;

DROP POLICY IF EXISTS "table_share_delete_requester" ON public.table_share_requests;
CREATE POLICY "table_share_delete_requester"
  ON public.table_share_requests
  FOR DELETE
  TO authenticated
  USING (auth.uid() = requester_id);

CREATE OR REPLACE FUNCTION public.create_table_share_invite(
  p_room_id TEXT,
  p_seat_id TEXT,
  p_recipient_id UUID,
  p_note TEXT DEFAULT ''
)
RETURNS public.table_share_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_recipient_exists BOOLEAN;
  v_row public.table_share_requests;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Must be signed in.';
  END IF;

  IF p_room_id NOT IN ('athenaeum', 'conservatory', 'nocturne') THEN
    RAISE EXCEPTION 'INVALID_ROOM: Unsupported café room.';
  END IF;

  IF p_recipient_id IS NULL OR p_recipient_id = v_uid THEN
    RAISE EXCEPTION 'INVALID_TARGET: Cannot send a table-share invite to yourself.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = p_recipient_id
  ) INTO v_recipient_exists;

  IF NOT v_recipient_exists THEN
    RAISE EXCEPTION 'NOT_FOUND: Recipient profile does not exist.';
  END IF;

  -- Lock and expire any stale pending request for this pair so it does not block replacement
  UPDATE public.table_share_requests
     SET status = 'expired',
         responded_at = now(),
         updated_at = now()
   WHERE room_id = p_room_id
     AND requester_id = v_uid
     AND recipient_id = p_recipient_id
     AND status = 'pending'
     AND expires_at <= now();

  INSERT INTO public.table_share_requests (
    room_id, seat_id, requester_id, recipient_id, status, note
  )
  VALUES (
    p_room_id,
    NULLIF(btrim(COALESCE(p_seat_id, '')), ''),
    v_uid,
    p_recipient_id,
    'pending',
    left(btrim(COALESCE(p_note, '')), 160)
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.create_table_share_invite(TEXT, TEXT, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_table_share_invite(TEXT, TEXT, UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.respond_table_share(
  p_request_id UUID,
  p_action TEXT
)
RETURNS public.table_share_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row public.table_share_requests;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Must be signed in.';
  END IF;

  IF p_action NOT IN ('accepted', 'declined', 'cancelled', 'expired') THEN
    RAISE EXCEPTION 'INVALID_ACTION: Unsupported table-share state %', p_action;
  END IF;

  SELECT * INTO v_row
    FROM public.table_share_requests
   WHERE id = p_request_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Table-share request does not exist.';
  END IF;

  IF v_uid NOT IN (v_row.requester_id, v_row.recipient_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: Not a participant of this request.';
  END IF;

  IF v_row.status <> 'pending' THEN
    RAISE EXCEPTION 'INVALID_TRANSITION: Request is already %', v_row.status;
  END IF;

  IF p_action = 'cancelled' AND v_row.requester_id <> v_uid THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the requester may cancel.';
  END IF;

  IF p_action IN ('accepted', 'declined') AND v_row.recipient_id <> v_uid THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the recipient may accept or decline.';
  END IF;

  IF p_action IN ('accepted', 'declined') AND v_row.expires_at <= now() THEN
    UPDATE public.table_share_requests
       SET status = 'expired',
           responded_at = now(),
           updated_at = now()
     WHERE id = p_request_id
     RETURNING * INTO v_row;
    RETURN v_row;
  END IF;

  UPDATE public.table_share_requests
     SET status = p_action,
         responded_at = now(),
         updated_at = now()
   WHERE id = p_request_id
   RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.respond_table_share(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.respond_table_share(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_pending_table_shares(
  p_room_id TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_count INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RETURN 0;
  END IF;

  UPDATE public.table_share_requests
     SET status = 'cancelled',
         responded_at = now(),
         updated_at = now()
   WHERE room_id = p_room_id
     AND requester_id = v_uid
     AND status = 'pending';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_pending_table_shares(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_pending_table_shares(TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. Reading Together Sessions (public book title + reading status only)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reading_together_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id TEXT NOT NULL CHECK (room_id IN ('athenaeum', 'conservatory', 'nocturne')),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  work_id UUID NULL REFERENCES public.works(id) ON DELETE SET NULL,
  book_title TEXT NOT NULL CHECK (char_length(btrim(book_title)) BETWEEN 1 AND 180),
  reading_status TEXT NOT NULL DEFAULT 'reading' CHECK (reading_status IN ('reading', 'quiet_break', 'finished')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_reading_together_active_user
  ON public.reading_together_sessions (user_id)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_reading_together_room_active
  ON public.reading_together_sessions (room_id, is_active);

DROP TRIGGER IF EXISTS trg_reading_together_updated_at ON public.reading_together_sessions;
CREATE TRIGGER trg_reading_together_updated_at
  BEFORE UPDATE ON public.reading_together_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_cafe_updated_at();

ALTER TABLE public.reading_together_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "reading_together_select_active" ON public.reading_together_sessions;
CREATE POLICY "reading_together_select_active"
  ON public.reading_together_sessions
  FOR SELECT
  TO anon, authenticated
  USING (is_active = true OR auth.uid() = user_id);

DROP POLICY IF EXISTS "reading_together_insert_own" ON public.reading_together_sessions;
CREATE POLICY "reading_together_insert_own"
  ON public.reading_together_sessions
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "reading_together_update_own" ON public.reading_together_sessions;
CREATE POLICY "reading_together_update_own"
  ON public.reading_together_sessions
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "reading_together_delete_own" ON public.reading_together_sessions;
CREATE POLICY "reading_together_delete_own"
  ON public.reading_together_sessions
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.join_reading_together(
  p_room_id TEXT,
  p_book_title TEXT,
  p_work_id UUID DEFAULT NULL,
  p_reading_status TEXT DEFAULT 'reading'
)
RETURNS public.reading_together_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_title TEXT := left(btrim(COALESCE(p_book_title, '')), 180);
  v_row public.reading_together_sessions;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Must be signed in to join reading circle.';
  END IF;

  IF p_room_id NOT IN ('athenaeum', 'conservatory', 'nocturne') THEN
    RAISE EXCEPTION 'INVALID_ROOM: Unsupported café room.';
  END IF;

  IF char_length(v_title) < 1 THEN
    RAISE EXCEPTION 'INVALID_TITLE: Book title is required.';
  END IF;

  IF p_reading_status NOT IN ('reading', 'quiet_break', 'finished') THEN
    RAISE EXCEPTION 'INVALID_STATUS: Unsupported reading status.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('reading_together:' || v_uid::text));

  UPDATE public.reading_together_sessions
     SET is_active = false,
         updated_at = now()
   WHERE user_id = v_uid
     AND is_active = true;

  INSERT INTO public.reading_together_sessions (
    room_id, user_id, work_id, book_title, reading_status, is_active
  )
  VALUES (
    p_room_id, v_uid, p_work_id, v_title, p_reading_status, true
  )
  RETURNING * INTO v_row;

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.join_reading_together(TEXT, TEXT, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.join_reading_together(TEXT, TEXT, UUID, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. Community Noticeboard & Gatherings + RSVPs
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.community_notices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  room_id TEXT NULL CHECK (room_id IS NULL OR room_id IN ('athenaeum', 'conservatory', 'nocturne')),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
  body TEXT NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 500),
  notice_type TEXT NOT NULL DEFAULT 'announcement' CHECK (notice_type IN ('announcement', 'etiquette', 'prompt', 'gathering')),
  expires_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_community_notices_created
  ON public.community_notices (created_at DESC);

ALTER TABLE public.community_notices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "community_notices_select_active" ON public.community_notices;
CREATE POLICY "community_notices_select_active"
  ON public.community_notices
  FOR SELECT
  TO anon, authenticated
  USING (expires_at IS NULL OR expires_at > now());

DROP POLICY IF EXISTS "community_notices_insert_own" ON public.community_notices;
CREATE POLICY "community_notices_insert_own"
  ON public.community_notices
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "community_notices_update_own" ON public.community_notices;
CREATE POLICY "community_notices_update_own"
  ON public.community_notices
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = author_id)
  WITH CHECK (auth.uid() = author_id);

DROP POLICY IF EXISTS "community_notices_delete_own" ON public.community_notices;
CREATE POLICY "community_notices_delete_own"
  ON public.community_notices
  FOR DELETE
  TO authenticated
  USING (auth.uid() = author_id);

CREATE TABLE IF NOT EXISTS public.cafe_gatherings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL CHECK (room_id IN ('athenaeum', 'conservatory', 'nocturne')),
  title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 140),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  book_title TEXT NULL CHECK (book_title IS NULL OR char_length(book_title) <= 180),
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  max_participants INTEGER NOT NULL DEFAULT 16 CHECK (max_participants BETWEEN 2 AND 100),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled', 'completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_gathering_time_range CHECK (ends_at > starts_at)
);

CREATE INDEX IF NOT EXISTS idx_cafe_gatherings_starts
  ON public.cafe_gatherings (starts_at ASC);

DROP TRIGGER IF EXISTS trg_cafe_gatherings_updated_at ON public.cafe_gatherings;
CREATE TRIGGER trg_cafe_gatherings_updated_at
  BEFORE UPDATE ON public.cafe_gatherings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_cafe_updated_at();

ALTER TABLE public.cafe_gatherings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "cafe_gatherings_select_public" ON public.cafe_gatherings;
CREATE POLICY "cafe_gatherings_select_public"
  ON public.cafe_gatherings
  FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "cafe_gatherings_insert_host" ON public.cafe_gatherings;
CREATE POLICY "cafe_gatherings_insert_host"
  ON public.cafe_gatherings
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = host_id);

DROP POLICY IF EXISTS "cafe_gatherings_update_host" ON public.cafe_gatherings;
CREATE POLICY "cafe_gatherings_update_host"
  ON public.cafe_gatherings
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = host_id)
  WITH CHECK (auth.uid() = host_id);

DROP POLICY IF EXISTS "cafe_gatherings_delete_host" ON public.cafe_gatherings;
CREATE POLICY "cafe_gatherings_delete_host"
  ON public.cafe_gatherings
  FOR DELETE
  TO authenticated
  USING (auth.uid() = host_id);

CREATE TABLE IF NOT EXISTS public.gathering_rsvps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gathering_id UUID NOT NULL REFERENCES public.cafe_gatherings(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'going' CHECK (status IN ('going', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_gathering_rsvp_user UNIQUE (gathering_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_gathering_rsvps_gathering_status
  ON public.gathering_rsvps (gathering_id, status);

DROP TRIGGER IF EXISTS trg_gathering_rsvps_updated_at ON public.gathering_rsvps;
CREATE TRIGGER trg_gathering_rsvps_updated_at
  BEFORE UPDATE ON public.gathering_rsvps
  FOR EACH ROW
  EXECUTE FUNCTION public.set_cafe_updated_at();

ALTER TABLE public.gathering_rsvps ENABLE ROW LEVEL SECURITY;

-- Attendee user_ids are only visible to authenticated members; anon reads aggregate counts via RPC.
DROP POLICY IF EXISTS "gathering_rsvps_select_public" ON public.gathering_rsvps;
DROP POLICY IF EXISTS "gathering_rsvps_select_authenticated" ON public.gathering_rsvps;
CREATE POLICY "gathering_rsvps_select_authenticated"
  ON public.gathering_rsvps
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "gathering_rsvps_insert_own" ON public.gathering_rsvps;
DROP POLICY IF EXISTS "gathering_rsvps_update_own" ON public.gathering_rsvps;

DROP POLICY IF EXISTS "gathering_rsvps_delete_own" ON public.gathering_rsvps;
CREATE POLICY "gathering_rsvps_delete_own"
  ON public.gathering_rsvps
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

CREATE OR REPLACE FUNCTION public.get_gathering_rsvp_counts(
  p_gathering_ids UUID[]
)
RETURNS TABLE (gathering_id UUID, going_count BIGINT)
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = ''
AS $$
  SELECT r.gathering_id, COUNT(*)::BIGINT AS going_count
    FROM public.gathering_rsvps AS r
   WHERE r.gathering_id = ANY(p_gathering_ids)
     AND r.status = 'going'
   GROUP BY r.gathering_id;
$$;

REVOKE ALL ON FUNCTION public.get_gathering_rsvp_counts(UUID[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_gathering_rsvp_counts(UUID[]) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.rsvp_gathering(
  p_gathering_id UUID,
  p_status TEXT
)
RETURNS public.gathering_rsvps
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_gathering public.cafe_gatherings;
  v_going_count INTEGER;
  v_rsvp public.gathering_rsvps;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Must be signed in to RSVP.';
  END IF;

  IF p_status NOT IN ('going', 'cancelled') THEN
    RAISE EXCEPTION 'INVALID_STATUS: RSVP status must be going or cancelled.';
  END IF;

  SELECT * INTO v_gathering
    FROM public.cafe_gatherings
   WHERE id = p_gathering_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Gathering does not exist.';
  END IF;

  IF v_gathering.status <> 'scheduled' OR v_gathering.ends_at <= now() THEN
    RAISE EXCEPTION 'GATHERING_CLOSED: This gathering is no longer open for RSVP.';
  END IF;

  IF p_status = 'going' THEN
    SELECT COUNT(*)
      INTO v_going_count
      FROM public.gathering_rsvps
     WHERE gathering_id = p_gathering_id
       AND status = 'going'
       AND user_id <> v_uid;

    IF v_going_count >= v_gathering.max_participants THEN
      RAISE EXCEPTION 'GATHERING_FULL: This gathering has reached capacity.';
    END IF;
  END IF;

  INSERT INTO public.gathering_rsvps (gathering_id, user_id, status)
  VALUES (p_gathering_id, v_uid, p_status)
  ON CONFLICT (gathering_id, user_id)
  DO UPDATE SET status = EXCLUDED.status, updated_at = now()
  RETURNING * INTO v_rsvp;

  RETURN v_rsvp;
END;
$$;

REVOKE ALL ON FUNCTION public.rsvp_gathering(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rsvp_gathering(UUID, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 6. Moderation, Reporting & Safety
-- Confidentiality: reporter-only SELECT; reported users never see reporter_id.
-- Moderator access: authorized moderators review & resolve reports via
-- service_role / Supabase Studio (never exposed via client RLS or Realtime).
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.community_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('whisper', 'message', 'member', 'notice', 'gathering')),
  target_id TEXT NOT NULL CHECK (char_length(btrim(target_id)) BETWEEN 1 AND 120),
  reported_user_id UUID NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  reason TEXT NOT NULL CHECK (reason IN ('spam', 'harassment', 'inappropriate', 'impersonation', 'other')),
  details TEXT NOT NULL DEFAULT '' CHECK (char_length(details) <= 400),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_community_reports_open_target
  ON public.community_reports (reporter_id, target_type, target_id)
  WHERE status IN ('open', 'reviewing');

CREATE OR REPLACE FUNCTION public.enforce_community_report_rate_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_hourly_count INTEGER;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('community_report:' || NEW.reporter_id::text));

  SELECT COUNT(*)
    INTO v_hourly_count
    FROM public.community_reports
   WHERE reporter_id = NEW.reporter_id
     AND created_at > (now() - interval '1 hour');

  IF v_hourly_count >= 5 THEN
    RAISE EXCEPTION 'RATE_LIMIT: Report limit reached. Please try again later.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_community_reports_rate_limit ON public.community_reports;
CREATE TRIGGER trg_community_reports_rate_limit
  BEFORE INSERT ON public.community_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_community_report_rate_limit();

ALTER TABLE public.community_reports ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "community_reports_select_reporter_only" ON public.community_reports;
CREATE POLICY "community_reports_select_reporter_only"
  ON public.community_reports
  FOR SELECT
  TO authenticated
  USING (auth.uid() = reporter_id);

DROP POLICY IF EXISTS "community_reports_insert_reporter_only" ON public.community_reports;
CREATE POLICY "community_reports_insert_reporter_only"
  ON public.community_reports
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = reporter_id
    AND status = 'open'
    AND (reported_user_id IS NULL OR reported_user_id <> auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 7. Retention Cleanup Helper (service_role / manual / optional pg_cron)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_expired_cafe_community_data()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_whispers_deleted INTEGER := 0;
  v_requests_expired INTEGER := 0;
  v_messages_deleted INTEGER := 0;
  v_notices_deleted INTEGER := 0;
BEGIN
  DELETE FROM public.cafe_room_whispers
   WHERE expires_at IS NOT NULL
     AND expires_at < (now() - interval '1 hour');
  GET DIAGNOSTICS v_whispers_deleted = ROW_COUNT;

  UPDATE public.table_share_requests
     SET status = 'expired',
         responded_at = now(),
         updated_at = now()
   WHERE status = 'pending'
     AND expires_at <= now();
  GET DIAGNOSTICS v_requests_expired = ROW_COUNT;

  DELETE FROM public.cafe_messages
   WHERE created_at < (now() - interval '30 days');
  GET DIAGNOSTICS v_messages_deleted = ROW_COUNT;

  DELETE FROM public.community_notices
   WHERE expires_at IS NOT NULL
     AND expires_at < (now() - interval '7 days');
  GET DIAGNOSTICS v_notices_deleted = ROW_COUNT;

  RETURN jsonb_build_object(
    'whispers_deleted', v_whispers_deleted,
    'requests_expired', v_requests_expired,
    'messages_deleted', v_messages_deleted,
    'notices_deleted', v_notices_deleted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_cafe_community_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_cafe_community_data() TO service_role;

-- -----------------------------------------------------------------------------
-- 8. Grants & Supabase Realtime Publication
-- -----------------------------------------------------------------------------
REVOKE ALL ON public.cafe_room_whispers, public.cafe_whisper_cooldowns, public.cafe_messages,
  public.table_share_requests, public.reading_together_sessions,
  public.community_notices, public.cafe_gatherings,
  public.gathering_rsvps, public.community_reports FROM PUBLIC, anon, authenticated;

GRANT SELECT ON public.cafe_room_whispers, public.cafe_messages,
  public.reading_together_sessions, public.community_notices,
  public.cafe_gatherings TO anon, authenticated;

GRANT SELECT ON public.gathering_rsvps TO authenticated;
GRANT DELETE ON public.gathering_rsvps TO authenticated;

GRANT INSERT, UPDATE, DELETE ON public.cafe_room_whispers, public.cafe_messages,
  public.reading_together_sessions, public.community_notices,
  public.cafe_gatherings TO authenticated;

GRANT SELECT, DELETE ON public.table_share_requests TO authenticated;
GRANT SELECT, INSERT ON public.community_reports TO authenticated;

DO $$
DECLARE
  v_table TEXT;
  v_tables TEXT[] := ARRAY[
    'cafe_room_whispers',
    'cafe_messages',
    'table_share_requests',
    'reading_together_sessions',
    'community_notices',
    'cafe_gatherings',
    'gathering_rsvps'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = v_table
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
    END IF;
  END LOOP;
END;
$$;

COMMIT;
