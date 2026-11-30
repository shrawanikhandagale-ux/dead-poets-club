import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { profileService, DEFAULT_DEMO_PROFILE } from '../services/profileService';
import { reshareService } from '../services/reshareService';
import { safeStorage, STORAGE_KEYS } from '../lib/safeStorage';

describe('Phase 5: Member Profiles, My Corner, Reshares & Bag Persistence', () => {
  beforeEach(() => {
    safeStorage.clear();
    safeStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify([{ ...DEFAULT_DEMO_PROFILE }]));
  });

  describe('1. Profile Editing, Validation & Bag Persistence', () => {
    it('persists literary intro, favourites, privacy settings, and up to 6 bag items', async () => {
      const updated = await profileService.updateProfile(DEFAULT_DEMO_PROFILE.id, {
        display_name: 'Elena Rostova',
        literary_intro: 'Reading Rilke by candlelight.',
        favorite_genres: ['Poetry', 'Modernism'],
        favorite_books: ['Duino Elegies', 'The Waves'],
        favorite_authors: ['Rainer Maria Rilke', 'Virginia Woolf'],
        bag_items: ['fountain_pen', 'pocket_verse', 'pressed_violet'],
        privacy_settings: {
          profile_public: true,
          shelves_public: false,
          stats_public: true,
        },
      });

      expect(updated.display_name).toBe('Elena Rostova');
      expect(updated.literary_intro).toBe('Reading Rilke by candlelight.');
      expect(updated.favorite_books).toEqual(['Duino Elegies', 'The Waves']);
      expect(updated.favorite_authors).toEqual(['Rainer Maria Rilke', 'Virginia Woolf']);
      expect(updated.bag_items).toEqual(['fountain_pen', 'pocket_verse', 'pressed_violet']);
      expect(updated.privacy_settings.shelves_public).toBe(false);
    });

    it('rejects invalid display name, reading goal, and more than 6 bag items', async () => {
      await expect(
        profileService.updateProfile(DEFAULT_DEMO_PROFILE.id, { display_name: '   ' })
      ).rejects.toThrow(/between 1 and 80/i);

      await expect(
        profileService.updateProfile(DEFAULT_DEMO_PROFILE.id, { reading_goal: 0 })
      ).rejects.toThrow(/between 1 and 365/i);

      await expect(
        profileService.updateProfile(DEFAULT_DEMO_PROFILE.id, {
          bag_items: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
        })
      ).rejects.toThrow(/at most 6/i);
    });
  });

  describe('2. Quote & Flashcard Reshares', () => {
    it('reshares quotes and flashcards with intact attribution, prevents duplicates, and removes reshares', async () => {
      const userId = 'demo_poet_001';

      const quoteReshare = await reshareService.reshareQuote(
        userId,
        'q-rilke-1',
        'A passage to return to every autumn.',
        {
          text: 'Live the questions now.',
          authorName: 'Rainer Maria Rilke',
          workTitle: 'Letters to a Young Poet',
          attribution: 'Letters to a Young Poet (1929)',
        }
      );

      expect(quoteReshare.content_type).toBe('quote');
      expect(quoteReshare.author_name).toBe('Rainer Maria Rilke');
      expect(quoteReshare.work_title).toBe('Letters to a Young Poet');
      expect(quoteReshare.commentary).toBe('A passage to return to every autumn.');

      // Duplicate reshare must be rejected
      await expect(
        reshareService.reshareQuote(userId, 'q-rilke-1', 'Duplicate attempt')
      ).rejects.toThrow(/already reshared/i);

      // Private flashcard from another user must be rejected
      await expect(
        reshareService.reshareFlashcard(userId, 'fc-private', '', {
          text: 'Private note',
          isPublic: false,
          ownerId: 'other_member',
        })
      ).rejects.toThrow(/Private flashcards/i);

      // Public flashcard reshare succeeds
      const fcReshare = await reshareService.reshareFlashcard(userId, 'fc-public-1', '', {
        text: 'What is negative capability?',
        workTitle: 'Letters of John Keats',
        attribution: 'Keats, 1817',
        isPublic: true,
        ownerId: 'other_member',
      });
      expect(fcReshare.content_type).toBe('flashcard');

      const list = await reshareService.getUserReshares(userId);
      expect(list).toHaveLength(2);

      await reshareService.removeReshare(userId, quoteReshare.id);
      const afterRemove = await reshareService.getUserReshares(userId);
      expect(afterRemove).toHaveLength(1);
      expect(afterRemove[0].id).toBe(fcReshare.id);
    });
  });

  describe('3. Phase 5 Pending Migration Security & Privacy Verification', () => {
    it('enforces owner-only user_settings, restricted get_public_profile RPC, flashcard guest policy, and bag allow-list', () => {
      const sqlPath = path.resolve(
        process.cwd(),
        'supabase/pending/20261130000004_phase5_profiles_reshares_and_bag.sql'
      );
      const sql = fs.readFileSync(sqlPath, 'utf8');
      expect(sql).toContain('BEGIN;');
      expect(sql).toContain('COMMIT;');
      expect(sql).toContain('REVOKE ALL ON public.user_settings FROM anon, public;');
      expect(sql).toContain('Owner Read User Settings');
      expect(sql).toContain('public.get_public_profile');
      expect(sql).toContain('Anon Read Public Flashcards');
      expect(sql).toContain('USING (is_public = true)');
      expect(sql).toContain('public.content_reshares');
      expect(sql).toContain('uq_reshare_user_quote');
      expect(sql).toContain('uq_reshare_user_flashcard');
      expect(sql).toContain('chk_user_settings_bag_limit');
      expect(sql).toContain("'fountain_pen'");
      expect(sql).toContain('get_public_reading_summary');
      expect(sql).toContain('reshare_quote');
      expect(sql).toContain('reshare_flashcard');
      expect(sql).toContain('remove_reshare');
      expect(sql).toContain('SECURITY INVOKER');
      expect(sql).toContain('SECURITY DEFINER');
      expect(sql).toContain("SET search_path = ''");
      // Ensure get_public_profile does not expose reading_goal or internal visibility flags
      const rpcSection = sql.slice(
        sql.indexOf('CREATE OR REPLACE FUNCTION public.get_public_profile'),
        sql.indexOf('REVOKE ALL ON FUNCTION public.get_public_profile')
      );
      expect(rpcSection).not.toContain('reading_goal');
      expect(rpcSection).not.toContain('shelves_public');
      expect(rpcSection).not.toContain('stats_public');
    });

    it('never treats missing/private settings as public for non-owners in profileService', () => {
      const svcPath = path.resolve(process.cwd(), 'src/services/profileService.ts');
      const src = fs.readFileSync(svcPath, 'utf8');
      const nonOwnerSection = src.slice(
        src.indexOf('Non-owner path:'),
        src.indexOf('public async updateProfile')
      );
      expect(nonOwnerSection).toContain("supabase.rpc('get_public_profile'");
      expect(nonOwnerSection).toContain('publicRow?.profile_public === true');
      expect(nonOwnerSection).not.toContain('userSettings?.profile_public ?? true');
    });
  });
});
