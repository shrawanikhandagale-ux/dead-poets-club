import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  addMarginaliaReply,
  calculateMarginaliaStreak,
  createBookRecommendation,
  createMarginaliaLetter,
  fetchMarginaliaLetters,
  fetchRecommendationByToken,
  importLocalMarginaliaToSupabase,
  submitPromptResponse,
} from '../services/marginaliaService';
import { safeStorage } from '../lib/safeStorage';
import { supabase } from '../lib/supabaseClient';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../supabase/pending/20261201000001_phase10_marginalia_backend.sql'
);

const CORRECTIVE_MIGRATION_PATH = path.resolve(
  __dirname,
  '../../supabase/pending/20261201000002_phase10_marginalia_privacy_and_rpcs.sql'
);

const IDEMPOTENCY_MIGRATION_PATH = path.resolve(
  __dirname,
  '../../supabase/pending/20261201000003_phase10_marginalia_import_idempotency.sql'
);

afterEach(() => {
  vi.restoreAllMocks();
  safeStorage.clear();
});

describe('Phase 10 — Marginalia Backend Integration & Security', () => {
  describe('Pure streak & validation behavior', () => {
    it('calculates consecutive UTC day streaks accurately', () => {
      expect(calculateMarginaliaStreak([])).toBe(0);
      expect(calculateMarginaliaStreak(['2026-12-01'])).toBe(1);
      expect(calculateMarginaliaStreak(['2026-12-01', '2026-11-30', '2026-11-29', '2026-11-27'])).toBe(3);
      expect(calculateMarginaliaStreak(['2026-12-01', '2026-12-01', '2026-11-30'])).toBe(2);
    });

    it('rejects empty letter, reply, and prompt response content before hitting Supabase', async () => {
      const lRes = await createMarginaliaLetter({
        authorId: 'u1',
        authorName: 'Poet',
        content: '   ',
        isAnonymous: false,
      });
      expect(lRes.data).toBeNull();
      expect(lRes.error).toBeTruthy();

      const rRes = await addMarginaliaReply({
        letterId: 'l1',
        authorId: 'u1',
        authorName: 'Poet',
        content: '',
      });
      expect(rRes.data).toBeNull();
      expect(rRes.error).toBeTruthy();

      const pRes = await submitPromptResponse({
        promptId: 'prompt-today',
        userId: 'u1',
        username: 'poet',
        displayName: 'Poet',
        content: '  ',
        isPrivate: false,
      });
      expect(pRes.data).toBeNull();
      expect(pRes.error).toBeTruthy();
    });
  });

  describe('Anonymous privacy & RPC reads', () => {
    it('fetches letters via get_marginalia_letters RPC with anonymous author masking and non-anonymous attribution', async () => {
      if (!supabase) return;

      const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: [
          {
            id: 'let-db-1',
            author_id: null,
            author_name: 'Anonymous',
            author_handle: null,
            work_id: '1adf1d09-65fe-5899-90e2-ecb3d558be9f',
            book_title: 'The Secret History',
            quote_or_page: 'Page 39',
            content: 'Beauty is terror.',
            is_anonymous: true,
            created_at: '2026-12-01T10:00:00Z',
          },
          {
            id: 'let-db-2',
            author_id: 'u1',
            author_name: 'Eleanor Vance',
            author_handle: 'eleanor_v',
            work_id: null,
            book_title: null,
            quote_or_page: null,
            content: 'Night reading.',
            is_anonymous: false,
            created_at: '2026-12-01T09:00:00Z',
          },
        ],
        error: null,
      } as never);

      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        const chain: Record<string, unknown> = {};
        chain.select = () => chain;
        chain.order = () => chain;
        chain.in = () => chain;

        if (table === 'marginalia_letter_replies') {
          chain.then = (resolve: (val: unknown) => void) =>
            resolve({
              data: [
                {
                  id: 'rep-db-1',
                  letter_id: 'let-db-1',
                  author_id: 'u2',
                  content: 'Indeed it is.',
                  created_at: '2026-12-01T10:05:00Z',
                },
              ],
              error: null,
            });
        } else if (table === 'marginalia_letter_likes') {
          chain.then = (resolve: (val: unknown) => void) =>
            resolve({
              data: [{ letter_id: 'let-db-1', user_id: 'u2' }],
              error: null,
            });
        } else if (table === 'profiles') {
          chain.then = (resolve: (val: unknown) => void) =>
            resolve({
              data: [{ id: 'u2', username: 'julian_m', display_name: 'Julian Morrow' }],
              error: null,
            });
        }
        return chain;
      }) as never);

      const res = await fetchMarginaliaLetters('u2');
      expect(rpcSpy).toHaveBeenCalledWith('get_marginalia_letters', { p_limit: 50, p_offset: 0 });
      expect(res.error).toBeNull();
      expect(res.data).toHaveLength(2);
      expect(res.data[0].author_name).toBe('Anonymous');
      expect(res.data[0].author_handle).toBeUndefined();
      expect(res.data[0].likes_count).toBe(1);
      expect(res.data[0].liked_by_user).toBe(true);
      expect(res.data[0].replies![0].author_name).toBe('Julian Morrow');
      expect(res.data[1].author_name).toBe('Eleanor Vance');
      expect(res.data[1].author_handle).toBe('eleanor_v');
    });

    it('surfaces explicit error on missing RPC/table instead of returning silent success', async () => {
      if (!supabase) return;
      vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: null,
        error: { code: '42P01', message: 'function does not exist' },
      } as never);

      const res = await fetchMarginaliaLetters('u1');
      expect(res.data).toEqual([]);
      expect(res.schemaPending).toBe(true);
      expect(res.error).toBeTruthy();
    });

    it('creates and resolves book recommendations via exact-token RPC with anonymous masking', async () => {
      if (!supabase) return;
      const insertedPayloads: unknown[] = [];

      vi.spyOn(supabase, 'from').mockImplementation((() => {
        const chain: Record<string, unknown> = {};
        chain.insert = (payload: unknown) => {
          insertedPayloads.push(payload);
          return chain;
        };
        chain.select = () => chain;
        chain.single = () =>
          Promise.resolve({
            data: {
              id: 'rec-1',
              token: 'abc12345',
              sender_id: 'u1',
              work_id: null,
              book_title: 'The Secret History',
              legacy_book_id: 'b1',
              is_anonymous: true,
              message: 'Read this in autumn.',
              created_at: '2026-12-01T10:00:00Z',
            },
            error: null,
          });
        return chain;
      }) as never);

      const rpcSpy = vi.spyOn(supabase, 'rpc').mockResolvedValue({
        data: [
          {
            id: 'rec-1',
            token: 'abc12345',
            sender_id: null,
            sender_name: 'Someone',
            work_id: null,
            book_title: 'The Secret History',
            legacy_book_id: 'b1',
            is_anonymous: true,
            message: 'Read this in autumn.',
            created_at: '2026-12-01T10:00:00Z',
          },
        ],
        error: null,
      } as never);

      const created = await createBookRecommendation({
        senderId: 'u1',
        senderName: 'Eleanor Vance',
        bookId: 'b1',
        bookTitle: 'The Secret History',
        isAnonymous: true,
        message: 'Read this in autumn.',
      });

      expect(created.error).toBeNull();
      expect(created.data?.sender_name).toBe('Someone');
      expect((insertedPayloads[0] as Record<string, unknown>).work_id).toBeNull();
      expect((insertedPayloads[0] as Record<string, unknown>).legacy_book_id).toBe('b1');

      const fetched = await fetchRecommendationByToken('abc12345');
      expect(rpcSpy).toHaveBeenCalledWith('get_book_recommendation_by_token', { p_token: 'abc12345' });
      expect(fetched.error).toBeNull();
      expect(fetched.data?.book_title).toBe('The Secret History');
      expect(fetched.data?.sender_name).toBe('Someone');
    });
  });

  describe('LocalStorage import integrity, replies, partial failure & concurrency', () => {
    it('imports letters with replies, skips fixtures, recovers from partial reply failure without duplicating the parent letter, and retains local data', async () => {
      if (!supabase) return;
      const userId = '1adf1d09-65fe-5899-90e2-ecb3d558be9f';

      const localLetters = [
        { id: 'let-1', content: 'Seed letter skipped', is_anonymous: false },
        {
          id: 'letter-custom-1',
          content: 'My local letter',
          is_anonymous: false,
          book_id: 'b1',
          replies: [
            { id: 'rep-local-1', author_name: 'Poet', content: 'First reply', created_at: 'now' },
          ],
        },
      ];
      safeStorage.setItem('dpc_community_letters', JSON.stringify(localLetters));
      safeStorage.setItem(
        'dpc_marginalia_responses',
        JSON.stringify([
          { id: 'resp-1', prompt_id: 'prompt-today', content: 'Seed resp skipped', is_private: false },
          { id: 'm-resp-custom-1', prompt_id: 'prompt-today', content: 'My local reflection', is_private: true },
        ])
      );

      let letterInserts = 0;
      let replyAttempts = 0;
      const replyPayloads: Array<Record<string, unknown>> = [];

      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        const chain: Record<string, unknown> = {};
        chain.insert = (payload: Record<string, unknown>) => {
          if (table === 'marginalia_letters') {
            letterInserts += 1;
          } else if (table === 'marginalia_letter_replies') {
            replyAttempts += 1;
            replyPayloads.push(payload);
          }
          return chain;
        };
        chain.select = () => chain;
        chain.single = () => {
          if (table === 'marginalia_letter_replies' && replyAttempts === 1) {
            return Promise.resolve({ data: null, error: { message: 'transient network error' } });
          }
          return Promise.resolve({
            data: {
              id: table === 'marginalia_letters' ? 'persisted-letter-1' : `persisted-${table}-${replyAttempts}`,
              author_id: userId,
              user_id: userId,
              prompt_id: 'prompt-today',
              work_id: null,
              book_title: null,
              quote_or_page: null,
              content: 'ok',
              is_anonymous: false,
              is_private: true,
              created_at: '2026-12-01T10:00:00Z',
            },
            error: null,
          });
        };
        return chain;
      }) as never);

      // Run 1: letter + response succeed, reply fails -> complete MUST be false!
      const run1 = await importLocalMarginaliaToSupabase(userId, 'Poet');
      expect(run1.importedLetters).toBe(1);
      expect(run1.importedReplies).toBe(0);
      expect(run1.importedResponses).toBe(1);
      expect(run1.skippedFixtures).toBe(2);
      expect(run1.failedItems).toBe(1);
      expect(run1.complete).toBe(false);
      expect(safeStorage.getItem(`dpc_marginalia_imported_v1_${userId}`)).toBeNull();
      expect(safeStorage.getItem('dpc_community_letters')).not.toBeNull();

      // Run 2 (retry): must NOT duplicate letter or response, and must retry ONLY the failed reply linked to persisted-letter-1
      const run2 = await importLocalMarginaliaToSupabase(userId, 'Poet');
      expect(letterInserts).toBe(1);
      expect(run2.importedLetters).toBe(0);
      expect(run2.importedReplies).toBe(1);
      expect(run2.failedItems).toBe(0);
      expect(run2.complete).toBe(true);
      expect(replyPayloads[1].letter_id).toBe('persisted-letter-1');
      expect(replyPayloads[1].author_id).toBe(userId);
      expect(safeStorage.getItem(`dpc_marginalia_imported_v1_${userId}`)).toBe('done');
    });

    it('shares one in-flight promise for concurrent imports of the same user while isolating different users', async () => {
      if (!supabase) return;
      const userA = '1adf1d09-65fe-5899-90e2-ecb3d558be9f';
      const userB = '2bdf1d09-65fe-5899-90e2-ecb3d558be9f';

      safeStorage.setItem(
        'dpc_community_letters',
        JSON.stringify([{ id: 'letter-custom-2', content: 'Shared local item', is_anonymous: false }])
      );

      const insertedAuthors: string[] = [];
      vi.spyOn(supabase, 'from').mockImplementation((() => {
        const chain: Record<string, unknown> = {};
        chain.insert = (payload: Record<string, unknown>) => {
          insertedAuthors.push(String(payload.author_id));
          return chain;
        };
        chain.select = () => chain;
        chain.single = () =>
          new Promise(resolve => {
            setTimeout(() => {
              resolve({
                data: {
                  id: `persisted-${insertedAuthors.length}`,
                  author_id: insertedAuthors[insertedAuthors.length - 1],
                  work_id: null,
                  book_title: null,
                  quote_or_page: null,
                  content: 'Shared local item',
                  is_anonymous: false,
                  created_at: '2026-12-01T10:00:00Z',
                },
                error: null,
              });
            }, 15);
          });
        return chain;
      }) as never);

      // Concurrent calls for userA must share one in-flight import; userB gets its own lock & ownership
      const [a1, a2, b1] = await Promise.all([
        importLocalMarginaliaToSupabase(userA, 'Alice'),
        importLocalMarginaliaToSupabase(userA, 'Alice'),
        importLocalMarginaliaToSupabase(userB, 'Bob'),
      ]);

      expect(a1).toEqual(a2);
      expect(a1.importedLetters).toBe(1);
      expect(b1.importedLetters).toBe(1);
      expect(insertedAuthors).toEqual([userA, userB]);
    });
  });

  describe('Phase 10 Pending SQL Migrations & RLS boundaries', () => {
    const baseSql = fs.readFileSync(MIGRATION_PATH, 'utf8');
    const fixSql = fs.readFileSync(CORRECTIVE_MIGRATION_PATH, 'utf8');

    it('enables RLS on all 5 Marginalia tables in base migration', () => {
      expect(baseSql).toMatch(/^\s*BEGIN;/m);
      expect(baseSql).toMatch(/COMMIT;\s*$/m);
      for (const tbl of [
        'public.marginalia_letters',
        'public.marginalia_letter_replies',
        'public.marginalia_letter_likes',
        'public.marginalia_prompt_responses',
        'public.book_recommendations',
      ]) {
        expect(baseSql).toContain(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`);
      }
      expect(baseSql).toContain('USING (is_private = false OR auth.uid() = user_id)');
    });

    it('restricts direct SELECT to owner-only and masks anonymous IDs in SECURITY DEFINER RPCs', () => {
      expect(fixSql).toContain('REVOKE SELECT ON public.marginalia_letters, public.book_recommendations FROM anon;');
      expect(fixSql).toContain('USING (auth.uid() = author_id)');
      expect(fixSql).toContain('USING (auth.uid() = sender_id)');
      expect(fixSql).toContain('CREATE OR REPLACE FUNCTION public.get_marginalia_letters');
      expect(fixSql).toContain('CREATE OR REPLACE FUNCTION public.get_book_recommendation_by_token');
      expect(fixSql).toContain('CASE WHEN l.is_anonymous THEN NULL ELSE l.author_id END AS author_id');
      expect(fixSql).toContain('CASE WHEN r.is_anonymous THEN NULL ELSE r.sender_id END AS sender_id');
      expect(fixSql).toContain("SET search_path = ''");
      expect(fixSql).toContain('REVOKE ALL ON FUNCTION public.get_marginalia_letters(INTEGER, INTEGER) FROM PUBLIC;');
      expect(fixSql).toContain('REVOKE ALL ON FUNCTION public.get_book_recommendation_by_token(TEXT) FROM PUBLIC;');
    });

    it('adds nullable legacy_source_id and per-owner partial unique indexes', () => {
      const idempSql = fs.readFileSync(IDEMPOTENCY_MIGRATION_PATH, 'utf8');
      expect(idempSql).toMatch(/^\s*BEGIN;/m);
      expect(idempSql).toMatch(/COMMIT;\s*$/m);
      expect(idempSql).toContain('uq_marginalia_letters_author_legacy_id');
      expect(idempSql).toContain('uq_marginalia_replies_author_legacy_id');
      expect(idempSql).toContain('uq_marginalia_responses_user_legacy_id');
      expect(idempSql).toContain('ON public.marginalia_letters (author_id, legacy_source_id)');
      expect(idempSql).toContain('ON public.marginalia_letter_replies (author_id, legacy_source_id)');
      expect(idempSql).toContain('ON public.marginalia_prompt_responses (user_id, legacy_source_id)');
      expect(idempSql).toContain('WHERE legacy_source_id IS NOT NULL');
    });
  });

  describe('Database-enforced 23505 conflict recovery & crash/quota simulation', () => {
    it('leaves legacy_source_id as null for normal user-created records', async () => {
      if (!supabase) return;
      const payloads: Array<Record<string, unknown>> = [];
      vi.spyOn(supabase, 'from').mockImplementation((() => {
        const chain: Record<string, unknown> = {};
        chain.insert = (p: Record<string, unknown>) => {
          payloads.push(p);
          return chain;
        };
        chain.select = () => chain;
        chain.single = () =>
          Promise.resolve({
            data: {
              id: 'normal-1',
              author_id: 'u1',
              user_id: 'u1',
              prompt_id: 'prompt-today',
              work_id: null,
              book_title: null,
              quote_or_page: null,
              content: 'Normal post',
              is_anonymous: false,
              is_private: false,
              created_at: '2026-12-01T10:00:00Z',
            },
            error: null,
          });
        return chain;
      }) as never);

      await createMarginaliaLetter({ authorId: 'u1', authorName: 'Poet', content: 'Normal letter', isAnonymous: false });
      await addMarginaliaReply({ letterId: 'normal-1', authorId: 'u1', authorName: 'Poet', content: 'Normal reply' });
      await submitPromptResponse({
        promptId: 'prompt-today',
        userId: 'u1',
        username: 'poet',
        displayName: 'Poet',
        content: 'Normal reflection',
        isPrivate: false,
      });

      expect(payloads[0].legacy_source_id).toBeNull();
      expect(payloads[1].legacy_source_id).toBeNull();
      expect(payloads[2].legacy_source_id).toBeNull();
    });

    it('recovers existing owned letter, reply (matching parent), and prompt response on 23505, and fails if no matching owned row exists', async () => {
      if (!supabase) return;
      const dupErr = { code: '23505', message: 'duplicate key value violates unique constraint' };

      // 1. Letter 23505 recovery
      vi.spyOn(supabase, 'from').mockImplementation((() => {
        const chain: Record<string, unknown> = {};
        chain.insert = () => chain;
        chain.select = () => chain;
        chain.eq = () => chain;
        chain.single = () => Promise.resolve({ data: null, error: dupErr });
        chain.maybeSingle = () =>
          Promise.resolve({
            data: {
              id: 'existing-letter-1',
              author_id: 'u1',
              work_id: null,
              book_title: null,
              quote_or_page: null,
              content: 'Recovered letter',
              is_anonymous: false,
              created_at: '2026-12-01T10:00:00Z',
            },
            error: null,
          });
        return chain;
      }) as never);

      const recLetter = await createMarginaliaLetter({
        authorId: 'u1',
        authorName: 'Poet',
        content: 'Recovered letter',
        isAnonymous: false,
        legacySourceId: 'local-let-1',
      });
      expect(recLetter.error).toBeNull();
      expect(recLetter.data?.id).toBe('existing-letter-1');

      // 2. Reply 23505 recovery (matching parent letter) vs mismatched parent (must fail)
      vi.spyOn(supabase, 'from').mockImplementation((() => {
        const chain: Record<string, unknown> = {};
        chain.insert = () => chain;
        chain.select = () => chain;
        chain.eq = () => chain;
        chain.single = () => Promise.resolve({ data: null, error: dupErr });
        chain.maybeSingle = () =>
          Promise.resolve({
            data: {
              id: 'existing-reply-1',
              letter_id: 'existing-letter-1',
              content: 'Recovered reply',
              created_at: '2026-12-01T10:01:00Z',
            },
            error: null,
          });
        return chain;
      }) as never);

      const recReply = await addMarginaliaReply({
        letterId: 'existing-letter-1',
        authorId: 'u1',
        authorName: 'Poet',
        content: 'Recovered reply',
        legacySourceId: 'local-let-1:rep-1',
      });
      expect(recReply.error).toBeNull();
      expect(recReply.data?.id).toBe('existing-reply-1');

      const mismatchReply = await addMarginaliaReply({
        letterId: 'different-letter-999',
        authorId: 'u1',
        authorName: 'Poet',
        content: 'Recovered reply',
        legacySourceId: 'local-let-1:rep-1',
      });
      expect(mismatchReply.data).toBeNull();
      expect(mismatchReply.error).toBeTruthy();

      // 3. Prompt response 23505 recovery
      vi.spyOn(supabase, 'from').mockImplementation((() => {
        const chain: Record<string, unknown> = {};
        chain.insert = () => chain;
        chain.select = () => chain;
        chain.eq = () => chain;
        chain.single = () => Promise.resolve({ data: null, error: dupErr });
        chain.maybeSingle = () =>
          Promise.resolve({
            data: {
              id: 'existing-resp-1',
              prompt_id: 'prompt-today',
              user_id: 'u1',
              work_id: null,
              book_title: null,
              content: 'Recovered reflection',
              is_private: true,
              created_at: '2026-12-01T10:02:00Z',
            },
            error: null,
          });
        return chain;
      }) as never);

      const recResp = await submitPromptResponse({
        promptId: 'prompt-today',
        userId: 'u1',
        username: 'poet',
        displayName: 'Poet',
        content: 'Recovered reflection',
        isPrivate: true,
        legacySourceId: 'local-resp-1',
      });
      expect(recResp.error).toBeNull();
      expect(recResp.data?.id).toBe('existing-resp-1');

      // 4. 23505 where no matching owned record is found MUST remain a failure
      vi.spyOn(supabase, 'from').mockImplementation((() => {
        const chain: Record<string, unknown> = {};
        chain.insert = () => chain;
        chain.select = () => chain;
        chain.eq = () => chain;
        chain.single = () => Promise.resolve({ data: null, error: dupErr });
        chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
        return chain;
      }) as never);

      const unownedConflict = await createMarginaliaLetter({
        authorId: 'u1',
        authorName: 'Poet',
        content: 'Orphan conflict',
        isAnonymous: false,
        legacySourceId: 'local-let-x',
      });
      expect(unownedConflict.data).toBeNull();
      expect(unownedConflict.error).toBeTruthy();
    });

    it('recovers persisted letter on retry after crash/localStorage quota failure without creating duplicates', async () => {
      if (!supabase) return;
      const userId = '1adf1d09-65fe-5899-90e2-ecb3d558be9f';

      safeStorage.setItem(
        'dpc_community_letters',
        JSON.stringify([
          {
            id: 'crash-let-1',
            content: 'Crash test letter',
            is_anonymous: false,
            replies: [{ id: 'crash-rep-1', author_name: 'Poet', content: 'Crash test reply', created_at: 'now' }],
          },
        ])
      );

      // Simulate localStorage map failing to save on Run 1 after DB insert succeeds
      const realSetItem = safeStorage.setItem.bind(safeStorage);
      vi.spyOn(safeStorage, 'setItem').mockImplementation((k, v) => {
        if (k.startsWith('dpc_marginalia_import_map_v1_')) {
          return; // Simulate lost/failed localStorage write
        }
        realSetItem(k, v);
      });

      const dbLetters = new Map<string, { id: string; author_id: string; content: string }>();
      const dbReplies = new Map<string, { id: string; letter_id: string; author_id: string; content: string }>();

      vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
        const chain: Record<string, unknown> = {};
        let pendingPayload: Record<string, unknown> | null = null;
        const eqFilters: Record<string, unknown> = {};

        chain.insert = (p: Record<string, unknown>) => {
          pendingPayload = p;
          return chain;
        };
        chain.select = () => chain;
        chain.eq = (col: string, val: unknown) => {
          eqFilters[col] = val;
          return chain;
        };
        chain.single = () => {
          if (table === 'marginalia_letters' && pendingPayload) {
            const key = `${pendingPayload.author_id}:${pendingPayload.legacy_source_id}`;
            if (dbLetters.has(key)) {
              return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate' } });
            }
            const row = {
              id: 'db-crash-let-1',
              author_id: String(pendingPayload.author_id),
              work_id: null,
              book_title: null,
              quote_or_page: null,
              content: String(pendingPayload.content),
              is_anonymous: false,
              created_at: '2026-12-01T10:00:00Z',
            };
            dbLetters.set(key, row);
            return Promise.resolve({ data: row, error: null });
          }
          if (table === 'marginalia_letter_replies' && pendingPayload) {
            const key = `${pendingPayload.author_id}:${pendingPayload.legacy_source_id}`;
            if (dbReplies.has(key)) {
              return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate' } });
            }
            const row = {
              id: 'db-crash-rep-1',
              letter_id: String(pendingPayload.letter_id),
              author_id: String(pendingPayload.author_id),
              content: String(pendingPayload.content),
              created_at: '2026-12-01T10:01:00Z',
            };
            dbReplies.set(key, row);
            return Promise.resolve({ data: row, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        };
        chain.maybeSingle = () => {
          if (table === 'marginalia_letters') {
            const row = dbLetters.get(`${eqFilters.author_id}:${eqFilters.legacy_source_id}`) ?? null;
            return Promise.resolve({ data: row, error: null });
          }
          if (table === 'marginalia_letter_replies') {
            const row = dbReplies.get(`${eqFilters.author_id}:${eqFilters.legacy_source_id}`) ?? null;
            return Promise.resolve({ data: row, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        };
        return chain;
      }) as never);

      // Run 1 & Run 2 both execute with empty importMap (simulating lost localStorage) -> DB enforces 1 row each!
      const run1 = await importLocalMarginaliaToSupabase(userId, 'Poet');
      const run2 = await importLocalMarginaliaToSupabase(userId, 'Poet');

      expect(run1.complete).toBe(true);
      expect(run2.complete).toBe(true);
      expect(dbLetters.size).toBe(1);
      expect(dbReplies.size).toBe(1);
      expect(Array.from(dbReplies.values())[0].letter_id).toBe('db-crash-let-1');
    });
  });
});
