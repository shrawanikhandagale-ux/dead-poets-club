import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupRoomCommunitySession,
  getIncomingPendingInvites,
  joinReadingTogether,
  resolveSeatForAcceptedInvite,
  resolveValidWorkId,
  respondToTableShareRequest,
} from '../services/cafeCommunityService';
import { CAFE_ROOMS } from '../components/cafe/cafeRooms';
import { TableShareRequest } from '../components/cafe/cafeTypes';
import { supabase } from '../lib/supabaseClient';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 9 — Café Integration Remediation', () => {
  describe('FIX 1: Room-leaving & unmount cleanup', () => {
    it('cleans up pending table shares, active self whisper, and active reading session without touching cafe_messages', async () => {
      if (!supabase) return;
      const fromTables: string[] = [];
      const rpcCalls: Array<{ fn: string; args: unknown }> = [];

      vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string, args: unknown) => {
        rpcCalls.push({ fn, args });
        return Promise.resolve({ data: 1, error: null });
      }) as never);

      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        fromTables.push(table);
        const chain: Record<string, unknown> = {};
        chain.delete = () => chain;
        chain.update = () => chain;
        chain.eq = () => chain;
        chain.then = (resolve: (val: unknown) => void) => resolve({ error: null });
        return chain;
      }) as never);

      await cleanupRoomCommunitySession({
        roomId: 'athenaeum',
        userId: 'user-1',
        hasWhisper: true,
        hasReadingSession: true,
      });

      expect(rpcCalls).toEqual([
        { fn: 'cancel_pending_table_shares', args: { p_room_id: 'athenaeum' } },
      ]);
      expect(fromTables).toContain('cafe_room_whispers');
      expect(fromTables).toContain('reading_together_sessions');
      expect(fromTables).not.toContain('cafe_messages');
      expect(fromTables).not.toContain('community_notices');
    });

    it('avoids unnecessary whisper/reading cleanup when user has no active whisper or reading session', async () => {
      if (!supabase) return;
      const fromTables: string[] = [];
      const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: 0, error: null } as never);
      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        fromTables.push(table);
        const chain: Record<string, unknown> = {};
        chain.delete = () => chain;
        chain.update = () => chain;
        chain.eq = () => chain;
        chain.then = (resolve: (val: unknown) => void) => resolve({ error: null });
        return chain;
      }) as never);

      await cleanupRoomCommunitySession({
        roomId: 'conservatory',
        userId: 'user-1',
        hasWhisper: false,
        hasReadingSession: false,
      });

      expect(rpcSpy).toHaveBeenCalledWith('cancel_pending_table_shares', { p_room_id: 'conservatory' });
      expect(fromTables).toEqual([]);
    });
  });

  describe('FIX 2: Incoming table-share invitations & seating resolution', () => {
    const futureIso = new Date(Date.now() + 120_000).toISOString();
    const pastIso = new Date(Date.now() - 60_000).toISOString();

    const makeReq = (overrides: Partial<TableShareRequest>): TableShareRequest => ({
      id: 'req-1',
      roomId: 'athenaeum',
      seatId: CAFE_ROOMS.athenaeum.seats[0].id,
      requesterId: 'user-a',
      requesterName: 'Keats',
      recipientId: 'user-b',
      recipientName: 'Shelley',
      status: 'pending',
      note: 'Pull up a chair.',
      expiresAt: futureIso,
      createdAt: new Date().toISOString(),
      ...overrides,
    });

    it('surfaces incoming pending invites for recipient while excluding outgoing, expired, responded, and dismissed invites', () => {
      const requests: TableShareRequest[] = [
        makeReq({ id: 'incoming-valid' }),
        makeReq({ id: 'outgoing', requesterId: 'user-b', recipientId: 'user-a' }),
        makeReq({ id: 'expired', expiresAt: pastIso }),
        makeReq({ id: 'already-accepted', status: 'accepted' }),
        makeReq({ id: 'already-declined', status: 'declined' }),
        makeReq({ id: 'dismissed-local' }),
      ];

      const visible = getIncomingPendingInvites(requests, 'user-b', ['dismissed-local']);
      expect(visible.map(r => r.id)).toEqual(['incoming-valid']);
    });

    it('resolves exact requested seat or falls back to a shareable seat on acceptance', () => {
      const seats = CAFE_ROOMS.athenaeum.seats;
      const target = seats[1];
      expect(resolveSeatForAcceptedInvite(seats, target.id)?.id).toBe(target.id);

      const fallback = resolveSeatForAcceptedInvite(seats, 'nonexistent-seat');
      expect(fallback).not.toBeNull();
      expect(seats.some(s => s.id === fallback!.id)).toBe(true);
    });

    it('propagates accepted, declined, and server-expired statuses from respondToTableShareRequest without mutating unrelated requests', async () => {
      if (!supabase) return;
      vi.spyOn(supabase, 'rpc')
        .mockResolvedValueOnce({ data: { status: 'accepted' }, error: null } as never)
        .mockResolvedValueOnce({ data: { status: 'declined' }, error: null } as never)
        .mockResolvedValueOnce({ data: { status: 'expired' }, error: null } as never);

      const acc = await respondToTableShareRequest('req-1', 'accepted');
      expect(acc).toEqual({ data: 'accepted', error: null });

      const dec = await respondToTableShareRequest('req-2', 'declined');
      expect(dec).toEqual({ data: 'declined', error: null });

      const exp = await respondToTableShareRequest('req-3', 'accepted');
      expect(exp).toEqual({ data: 'expired', error: null });
    });
  });

  describe('FIX 3: Reading-together workId UUID validation', () => {
    it('accepts valid UUIDs and coerces null, seed IDs (b1), and malformed UUIDs to null', () => {
      const validUuid = '1adf1d09-65fe-5899-90e2-ecb3d558be9f';
      expect(resolveValidWorkId(validUuid)).toBe(validUuid);
      expect(resolveValidWorkId(`  ${validUuid}  `)).toBe(validUuid);
      expect(resolveValidWorkId(null)).toBeNull();
      expect(resolveValidWorkId(undefined)).toBeNull();
      expect(resolveValidWorkId('b1')).toBeNull();
      expect(resolveValidWorkId('not-a-uuid-123')).toBeNull();
    });

    it('sends p_work_id: null for seeded book ID b1 while preserving bookTitle in joinReadingTogether', async () => {
      if (!supabase) return;
      const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: {
          id: 'rt-1',
          room_id: 'athenaeum',
          user_id: 'u1',
          work_id: null,
          book_title: 'The Secret History',
          reading_status: 'reading',
          is_active: true,
          joined_at: new Date().toISOString(),
        },
        error: null,
      } as never);

      const res = await joinReadingTogether({
        roomId: 'athenaeum',
        userId: 'u1',
        displayName: 'Poet',
        bookTitle: 'The Secret History',
        workId: 'b1',
        readingStatus: 'reading',
      });

      expect(res.error).toBeNull();
      expect(res.data?.bookTitle).toBe('The Secret History');
      expect(rpcSpy).toHaveBeenCalledWith('join_reading_together', {
        p_room_id: 'athenaeum',
        p_book_title: 'The Secret History',
        p_work_id: null,
        p_reading_status: 'reading',
      });
    });
  });
});
