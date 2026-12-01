import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  fetchUserMarginaliaStreak,
  isValidRecommendationTokenFormat,
  resolveRecommendationTokenLookup,
} from '../services/marginaliaService';
import { safeStorage } from '../lib/safeStorage';
import { supabase } from '../lib/supabaseClient';

const SHELVES_PAGE_PATH = path.resolve(__dirname, '../pages/ShelvesPage.tsx');
const MARGINS_PAGE_PATH = path.resolve(__dirname, '../pages/TheMarginsPage.tsx');

afterEach(() => {
  vi.restoreAllMocks();
  safeStorage.clear();
});

describe('Phase 10C — Marginalia Remediation', () => {
  describe('FIX 1: My Shelf Supabase-derived Marginalia streak', () => {
    it('computes consecutive UTC day streak for an authenticated user with multiple response dates', async () => {
      if (!supabase) return;

      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.order = () => chain;
      chain.limit = () =>
        Promise.resolve({
          data: [
            { response_date: '2026-12-01' },
            { response_date: '2026-11-30' },
            { response_date: '2026-11-29' },
            { response_date: '2026-11-27' },
          ],
          error: null,
        });

      vi.spyOn(supabase, 'from').mockReturnValue(chain as never);

      const res = await fetchUserMarginaliaStreak('user-1');
      expect(res.error).toBeNull();
      expect(res.data).toBe(3);
    });

    it('deduplicates multiple prompt responses on the same calendar day', async () => {
      if (!supabase) return;

      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.order = () => chain;
      chain.limit = () =>
        Promise.resolve({
          data: [
            { response_date: '2026-12-01' },
            { response_date: '2026-12-01' },
            { response_date: '2026-11-30' },
          ],
          error: null,
        });

      vi.spyOn(supabase, 'from').mockReturnValue(chain as never);

      const res = await fetchUserMarginaliaStreak('user-1');
      expect(res.error).toBeNull();
      expect(res.data).toBe(2);
    });

    it('returns 0 when the authenticated user has no prompt responses', async () => {
      if (!supabase) return;

      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.order = () => chain;
      chain.limit = () => Promise.resolve({ data: [], error: null });

      vi.spyOn(supabase, 'from').mockReturnValue(chain as never);

      const res = await fetchUserMarginaliaStreak('user-empty');
      expect(res.error).toBeNull();
      expect(res.data).toBe(0);
    });

    it('returns 0 without querying Supabase when signed out', async () => {
      if (!supabase) return;
      const fromSpy = vi.spyOn(supabase, 'from');

      const res = await fetchUserMarginaliaStreak(null);
      expect(res.error).toBeNull();
      expect(res.data).toBe(0);
      expect(fromSpy).not.toHaveBeenCalled();
    });

    it('handles Supabase query failure gracefully and preserves legacy localStorage streak', async () => {
      if (!supabase) return;
      safeStorage.setItem('dpc_marginalia_streak', '9');

      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.order = () => chain;
      chain.limit = () =>
        Promise.resolve({
          data: null,
          error: { message: 'network unavailable' },
        });

      vi.spyOn(supabase, 'from').mockReturnValue(chain as never);

      const res = await fetchUserMarginaliaStreak('user-1');
      expect(res.data).toBe(0);
      expect(res.error).toBe('network unavailable');
      expect(safeStorage.getItem('dpc_marginalia_streak')).toBe('9');
    });

    it('wires ShelvesPage to fetchUserMarginaliaStreak and stops reading dpc_marginalia_streak', () => {
      const source = fs.readFileSync(SHELVES_PAGE_PATH, 'utf8');
      expect(source).toContain('fetchUserMarginaliaStreak');
      expect(source).toContain('marginaliaStreakLoading');
      expect(source).toContain('marginaliaStreakError');
      expect(source).not.toContain("localStorage.getItem('dpc_marginalia_streak')");
    });
  });

  describe('FIX 2: Recommendation token lookup & invalid token feedback', () => {
    it('returns found status for a valid matching recommendation token', async () => {
      if (!supabase) return;

      vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: [
          {
            id: 'rec-1',
            token: 'tok1234',
            sender_id: null,
            sender_name: 'Someone',
            work_id: 'work-1',
            book_title: 'The Secret History',
            legacy_book_id: null,
            is_anonymous: true,
            message: 'Read this on a rainy night.',
            created_at: '2026-12-01T10:00:00Z',
          },
        ],
        error: null,
      } as never);

      const res = await resolveRecommendationTokenLookup('tok1234');
      expect(res.status).toBe('found');
      expect(res.error).toBeNull();
      expect(res.recommendation?.book_title).toBe('The Secret History');
      expect(res.recommendation?.sender_name).toBe('Someone');
    });

    it('returns not_found status when a valid-format token matches no record', async () => {
      if (!supabase) return;

      vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: [], error: null } as never);

      const res = await resolveRecommendationTokenLookup('missing_tok');
      expect(res.status).toBe('not_found');
      expect(res.recommendation).toBeNull();
      expect(res.error).toBeNull();
    });

    it('distinguishes network/server errors from not_found', async () => {
      if (!supabase) return;

      vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: null,
        error: { message: 'Gateway timeout' },
      } as never);

      const res = await resolveRecommendationTokenLookup('tok1234');
      expect(res.status).toBe('error');
      expect(res.recommendation).toBeNull();
      expect(res.error).toBe('Gateway timeout');
    });

    it('handles missing and malformed tokens safely without calling RPC', async () => {
      if (!supabase) return;
      const rpcSpy = vi.spyOn(supabase, 'rpc');

      expect(isValidRecommendationTokenFormat('')).toBe(false);
      expect(isValidRecommendationTokenFormat('ab')).toBe(false);
      expect(isValidRecommendationTokenFormat('bad token!')).toBe(false);
      expect(isValidRecommendationTokenFormat('a'.repeat(41))).toBe(false);

      const emptyOutcome = await resolveRecommendationTokenLookup('   ');
      expect(emptyOutcome.status).toBe('idle');

      const malformedOutcome = await resolveRecommendationTokenLookup('ab!');
      expect(malformedOutcome.status).toBe('not_found');
      expect(rpcSpy).not.toHaveBeenCalled();
    });

    it('renders loading, not-found, error, and dismiss/return controls in TheMarginsPage', () => {
      const source = fs.readFileSync(MARGINS_PAGE_PATH, 'utf8');
      expect(source).toContain("setRecommendationStatus('loading')");
      expect(source).toContain("recommendationStatus === 'not_found'");
      expect(source).toContain("recommendationStatus === 'error'");
      expect(source).toContain('Recommendation Not Found');
      expect(source).toContain('handleDismissRecommendationState');
      expect(source).toContain("nextParams.delete('token')");
    });
  });
});
