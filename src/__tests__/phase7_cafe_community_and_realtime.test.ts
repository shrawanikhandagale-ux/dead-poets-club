import { describe, expect, it, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  cancelCafeGathering,
  clearRoomWhisper,
  computeWhisperExpiryIso,
  createTableShareRequest,
  dedupeById,
  deleteCafeMessage,
  deleteCommunityNotice,
  formatLocalGatheringTime,
  isGatheringPast,
  isValidTableShareTransition,
  joinReadingTogether,
  publishRoomWhisper,
  respondToTableShareRequest,
  rsvpToGathering,
  sendCafeMessage,
  submitCommunityReport,
  validateChatMessageBody,
  validateWhisperText,
} from '../services/cafeCommunityService';
import { CAFE_CHAT_MAX_LENGTH, ROOM_WHISPER_MAX_LENGTH } from '../components/cafe/cafeTypes';
import { supabase } from '../lib/supabaseClient';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../supabase/pending/20261201000000_phase7_cafe_community_and_realtime.sql'
);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 7 — Café Community & Realtime Security & Regression Suite', () => {
  describe('Validation, deduplication & state transitions', () => {
    it('enforces Room Whisper non-empty and 100-char limit', () => {
      expect(validateWhisperText('   ')).toEqual({
        ok: false,
        error: 'Whisper cannot be empty.',
      });
      expect(validateWhisperText('a'.repeat(ROOM_WHISPER_MAX_LENGTH + 1)).ok).toBe(false);
      expect(validateWhisperText('  Reading Keats by the rain-streaked glass.  ')).toEqual({
        ok: true,
        text: 'Reading Keats by the rain-streaked glass.',
      });
    });

    it('enforces Shared Café Chat non-empty and 400-char limit', () => {
      expect(validateChatMessageBody('')).toEqual({
        ok: false,
        error: 'Message cannot be empty.',
      });
      expect(validateChatMessageBody('x'.repeat(CAFE_CHAT_MAX_LENGTH + 1)).ok).toBe(false);
      expect(validateChatMessageBody('  Good evening, fellow readers. ')).toEqual({
        ok: true,
        body: 'Good evening, fellow readers.',
      });
    });

    it('enforces valid table-sharing request state transitions only', () => {
      expect(isValidTableShareTransition('pending', 'accepted')).toBe(true);
      expect(isValidTableShareTransition('pending', 'declined')).toBe(true);
      expect(isValidTableShareTransition('pending', 'cancelled')).toBe(true);
      expect(isValidTableShareTransition('pending', 'expired')).toBe(true);
      expect(isValidTableShareTransition('accepted', 'declined')).toBe(false);
      expect(isValidTableShareTransition('declined', 'accepted')).toBe(false);
      expect(isValidTableShareTransition('expired', 'accepted')).toBe(false);
      expect(isValidTableShareTransition('cancelled', 'accepted')).toBe(false);
    });

    it('deduplicates realtime + paginated messages by id without losing order', () => {
      const merged = dedupeById([
        { id: 'm1', body: 'first' },
        { id: 'm2', body: 'second' },
        { id: 'm1', body: 'first-updated' },
      ]);
      expect(merged).toHaveLength(2);
      expect(merged.find(m => m.id === 'm1')?.body).toBe('first-updated');
    });

    it('computes whisper expiry ISO for timed options and null for session', () => {
      expect(computeWhisperExpiryIso('session')).toBeNull();
      const iso15 = computeWhisperExpiryIso('15m');
      expect(iso15).not.toBeNull();
      expect(Date.parse(iso15!)).toBeGreaterThan(Date.now());
    });

    it('formats gathering times and detects past gatherings accurately', () => {
      const pastIso = new Date(Date.now() - 60_000).toISOString();
      const futureIso = new Date(Date.now() + 3_600_000).toISOString();
      expect(isGatheringPast(pastIso)).toBe(true);
      expect(isGatheringPast(futureIso)).toBe(false);
      expect(formatLocalGatheringTime(futureIso)).not.toBe('Time TBA');
    });
  });

  describe('Phase 7 Pending SQL Migration Security & Integrity Verification', () => {
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

    it('is transactional and defines all Phase 7 tables with valid room IDs', () => {
      expect(sql).toMatch(/^\s*BEGIN;/m);
      expect(sql).toMatch(/COMMIT;\s*$/m);
      for (const table of [
        'public.cafe_room_whispers',
        'public.cafe_messages',
        'public.table_share_requests',
        'public.reading_together_sessions',
        'public.community_notices',
        'public.cafe_gatherings',
        'public.gathering_rsvps',
        'public.community_reports',
      ]) {
        expect(sql).toContain(table);
      }
      expect(sql).toContain("'athenaeum', 'conservatory', 'nocturne'");
    });

    it('revokes direct table_share_requests INSERT/UPDATE and enforces SECURITY DEFINER RPCs', () => {
      expect(sql).toContain('DROP POLICY IF EXISTS "table_share_insert_requester" ON public.table_share_requests;');
      expect(sql).toContain('DROP POLICY IF EXISTS "table_share_update_participants" ON public.table_share_requests;');
      expect(sql).toContain('GRANT SELECT, DELETE ON public.table_share_requests TO authenticated;');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.create_table_share_invite');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.respond_table_share');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.cancel_pending_table_shares');
      expect(sql).toContain("IF p_action = 'cancelled' AND v_row.requester_id <> v_uid THEN");
      expect(sql).toContain("IF p_action IN ('accepted', 'declined') AND v_row.recipient_id <> v_uid THEN");
      expect(sql).toContain('FOR UPDATE;');
      expect(sql).toContain('AND expires_at <= now();');
    });

    it('revokes direct gathering_rsvps INSERT/UPDATE, hides attendee user_ids from anon, and locks gathering row', () => {
      expect(sql).toContain('DROP POLICY IF EXISTS "gathering_rsvps_insert_own" ON public.gathering_rsvps;');
      expect(sql).toContain('DROP POLICY IF EXISTS "gathering_rsvps_update_own" ON public.gathering_rsvps;');
      expect(sql).toContain('GRANT SELECT ON public.gathering_rsvps TO authenticated;');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.get_gathering_rsvp_counts');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.rsvp_gathering');
      expect(sql).toContain("IF v_gathering.status <> 'scheduled' OR v_gathering.ends_at <= now() THEN");
      expect(sql).toContain('IF v_going_count >= v_gathering.max_participants THEN');
    });

    it('uses pg_advisory_xact_lock in rate-limit triggers, whisper cooldown, and atomic reading-together RPC', () => {
      expect(sql).toContain("PERFORM pg_advisory_xact_lock(hashtext('cafe_msg:' || NEW.author_id::text));");
      expect(sql).toContain("hashtext('cafe_whisper:' || NEW.author_id::text || ':' || NEW.room_id)");
      expect(sql).toContain('public.cafe_whisper_cooldowns');
      expect(sql).toContain('DROP POLICY IF EXISTS "cafe_whisper_cooldowns_select_own" ON public.cafe_whisper_cooldowns;');
      expect(sql).toContain('DROP POLICY IF EXISTS "cafe_whisper_cooldowns_insert_own" ON public.cafe_whisper_cooldowns;');
      expect(sql).toContain('DROP POLICY IF EXISTS "cafe_whisper_cooldowns_update_own" ON public.cafe_whisper_cooldowns;');
      expect(sql).not.toContain('ON public.cafe_whisper_cooldowns TO authenticated');
      expect(sql).toContain('REVOKE ALL ON FUNCTION public.enforce_cafe_whisper_cooldown() FROM PUBLIC;');
      expect(sql).toContain("IF auth.uid() IS NULL OR auth.uid() <> NEW.author_id THEN");
      expect(sql).toContain("PERFORM pg_advisory_xact_lock(hashtext('community_report:' || NEW.reporter_id::text));");
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.join_reading_together');
      expect(sql).toContain("PERFORM pg_advisory_xact_lock(hashtext('reading_together:' || v_uid::text));");
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.cleanup_expired_cafe_community_data');
      expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.cleanup_expired_cafe_community_data() TO service_role;');
    });

    it('enforces notice/gathering ownership and keeps community_reports private & out of Realtime', () => {
      expect(sql).toContain('USING (auth.uid() = author_id)');
      expect(sql).toContain('USING (auth.uid() = host_id)');
      expect(sql).toContain('ALTER TABLE public.community_reports ENABLE ROW LEVEL SECURITY;');
      expect(sql).toContain('USING (auth.uid() = reporter_id)');
      const pubSection = sql.slice(sql.indexOf('v_tables TEXT[]'));
      expect(pubSection).not.toContain('community_reports');
    });
  });

  describe('Client persistence & error reporting regressions', () => {
    it('never reports missing-table persistence failures as successful', async () => {
      if (!supabase) return;
      const missingErr = { code: '42P01', message: 'relation does not exist' };

      vi.spyOn(supabase, 'from').mockImplementation(() => {
        const chain: Record<string, unknown> = {};
        chain.upsert = () => chain;
        chain.insert = () => chain;
        chain.delete = () => chain;
        chain.update = () => chain;
        chain.eq = () => Promise.resolve({ data: null, error: missingErr });
        chain.select = () => chain;
        chain.single = () => Promise.resolve({ data: null, error: missingErr });
        chain.then = (resolve: (val: unknown) => void) => resolve({ data: null, error: missingErr });
        return chain as never;
      });
      vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: null, error: missingErr } as never);

      const wRes = await publishRoomWhisper('athenaeum', 'u1', 'Poet', 'Quiet rain.', '30m');
      expect(wRes.data).toBeNull();
      expect(wRes.error).toBeTruthy();

      const cwRes = await clearRoomWhisper('athenaeum', 'u1');
      expect(cwRes.data).toBe(false);
      expect(cwRes.error).toBeTruthy();

      const mRes = await sendCafeMessage('athenaeum', 'u1', 'Poet', 'Hello room.');
      expect(mRes.data).toBeNull();
      expect(mRes.error).toBeTruthy();

      const dmRes = await deleteCafeMessage('m1', 'u1');
      expect(dmRes.data).toBe(false);
      expect(dmRes.error).toBeTruthy();

      const rtRes = await joinReadingTogether({ roomId: 'athenaeum', userId: 'u1', displayName: 'Poet', bookTitle: 'Odes' });
      expect(rtRes.data).toBeNull();
      expect(rtRes.error).toBeTruthy();

      const repRes = await submitCommunityReport('u1', {
        targetType: 'message',
        targetId: 'm1',
        reportedUserId: 'u2',
        reason: 'spam',
      });
      expect(repRes.data).toBe(false);
      expect(repRes.error).toBeTruthy();
    });

    it('returns data: false on duplicate report (23505) and rejects self-report', async () => {
      const selfRes = await submitCommunityReport('u1', {
        targetType: 'member',
        targetId: 'u1',
        reportedUserId: 'u1',
        reason: 'other',
      });
      expect(selfRes.data).toBe(false);
      expect(selfRes.error).toContain('yourself');

      if (!supabase) return;
      vi.spyOn(supabase, 'from').mockImplementation(() => {
        return {
          insert: () => Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } }),
        } as never;
      });

      const dupRes = await submitCommunityReport('u1', {
        targetType: 'message',
        targetId: 'm1',
        reportedUserId: 'u2',
        reason: 'spam',
      });
      expect(dupRes.data).toBe(false);
      expect(dupRes.error).toContain('already reported');
    });

    it('routes table-share creation, response, RSVP, and reading-together through RPCs', async () => {
      if (!supabase) return;
      const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: {
          id: 'req-1',
          room_id: 'athenaeum',
          seat_id: 'seat-1',
          requester_id: 'u1',
          recipient_id: 'u2',
          status: 'pending',
          note: 'Share?',
          expires_at: new Date(Date.now() + 60_000).toISOString(),
          responded_at: null,
          created_at: new Date().toISOString(),
        },
        error: null,
      } as never);

      const invite = await createTableShareRequest({
        roomId: 'athenaeum',
        seatId: 'seat-1',
        requesterId: 'u1',
        requesterName: 'Alice',
        recipientId: 'u2',
        recipientName: 'Bob',
        note: 'Share?',
      });
      expect(invite.error).toBeNull();
      expect(rpcSpy).toHaveBeenCalledWith('create_table_share_invite', {
        p_room_id: 'athenaeum',
        p_seat_id: 'seat-1',
        p_recipient_id: 'u2',
        p_note: 'Share?',
      });

      await respondToTableShareRequest('req-1', 'accepted');
      expect(rpcSpy).toHaveBeenCalledWith('respond_table_share', {
        p_request_id: 'req-1',
        p_action: 'accepted',
      });

      await rsvpToGathering('g-1', 'going');
      expect(rpcSpy).toHaveBeenCalledWith('rsvp_gathering', {
        p_gathering_id: 'g-1',
        p_status: 'going',
      });
    });

    it('exposes owner-scoped notice deletion and host-scoped gathering cancellation', async () => {
      if (!supabase) return;
      const eqCalls: Array<[string, unknown]> = [];
      vi.spyOn(supabase, 'from').mockImplementation(() => {
        const chain: Record<string, unknown> = {};
        chain.delete = () => chain;
        chain.update = () => chain;
        chain.eq = (col: string, val: unknown) => {
          eqCalls.push([col, val]);
          if (eqCalls.length % 2 === 0) return Promise.resolve({ error: null });
          return chain;
        };
        return chain as never;
      });

      const delRes = await deleteCommunityNotice('n-1', 'u1');
      expect(delRes).toEqual({ data: true, error: null });
      expect(eqCalls).toContainEqual(['author_id', 'u1']);

      const cancelRes = await cancelCafeGathering('g-1', 'u1');
      expect(cancelRes).toEqual({ data: true, error: null });
      expect(eqCalls).toContainEqual(['host_id', 'u1']);
    });

    it('respondToTableShareRequest returns explicit error on missing schema and status on success', async () => {
      if (!supabase) return;
      vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({
        data: null,
        error: { code: '42P01', message: 'function does not exist' },
      } as never);

      const missingRes = await respondToTableShareRequest('req-1', 'accepted');
      expect(missingRes.data).toBeNull();
      expect(missingRes.error).toBeTruthy();
      expect(missingRes.schemaPending).toBe(true);

      vi.spyOn(supabase, 'rpc').mockResolvedValueOnce({
        data: { status: 'accepted' },
        error: null,
      } as never);

      const okRes = await respondToTableShareRequest('req-1', 'accepted');
      expect(okRes).toEqual({ data: 'accepted', error: null });
    });

    it('models enforce_cafe_whisper_cooldown across INSERT, UPDATE, DELETE+INSERT, and multi-room isolation (unit simulation)', () => {
      const cooldowns = new Map<string, number>();
      const whispers = new Map<string, string>();
      const tryWrite = (authorId: string, roomId: string, text: string, nowMs: number) => {
        const key = `${authorId}:${roomId}`;
        const last = cooldowns.get(key);
        if (last !== undefined && nowMs - last < 2000) {
          throw new Error('RATE_LIMIT: Please wait a moment before updating your whisper.');
        }
        cooldowns.set(key, nowMs);
        whispers.set(key, text);
      };

      // First whisper succeeds
      expect(() => tryWrite('u1', 'athenaeum', 'First', 10_000)).not.toThrow();
      // Immediate UPDATE rejected
      expect(() => tryWrite('u1', 'athenaeum', 'Second', 10_500)).toThrow(/RATE_LIMIT/);
      // DELETE + immediate INSERT rejected (cooldowns map is untouched by whisper delete)
      whispers.delete('u1:athenaeum');
      expect(() => tryWrite('u1', 'athenaeum', 'Bypass?', 11_000)).toThrow(/RATE_LIMIT/);
      // Different user and different room do not block
      expect(() => tryWrite('u2', 'athenaeum', 'Other user', 11_000)).not.toThrow();
      expect(() => tryWrite('u1', 'conservatory', 'Other room', 11_000)).not.toThrow();
      // Succeeds after 2s cooldown
      expect(() => tryWrite('u1', 'athenaeum', 'After cooldown', 12_100)).not.toThrow();
    });
  });
});
