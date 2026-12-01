-- =============================================================================
-- DPC Phase 10: Database-Enforced Import Idempotency
-- Target: public.marginalia_letters, public.marginalia_letter_replies,
--         public.marginalia_prompt_responses
--
-- Purpose:
--   Guarantees cross-tab and crash-safe idempotency for localStorage imports
--   via nullable legacy_source_id columns and per-owner partial unique indexes.
--   Normal user-created records leave legacy_source_id NULL and are unaffected.
-- =============================================================================

BEGIN;

ALTER TABLE public.marginalia_letters
  ADD COLUMN IF NOT EXISTS legacy_source_id TEXT NULL;

ALTER TABLE public.marginalia_letter_replies
  ADD COLUMN IF NOT EXISTS legacy_source_id TEXT NULL;

ALTER TABLE public.marginalia_prompt_responses
  ADD COLUMN IF NOT EXISTS legacy_source_id TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_marginalia_letters_author_legacy_id
  ON public.marginalia_letters (author_id, legacy_source_id)
  WHERE legacy_source_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_marginalia_replies_author_legacy_id
  ON public.marginalia_letter_replies (author_id, legacy_source_id)
  WHERE legacy_source_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_marginalia_responses_user_legacy_id
  ON public.marginalia_prompt_responses (user_id, legacy_source_id)
  WHERE legacy_source_id IS NOT NULL;

COMMIT;
