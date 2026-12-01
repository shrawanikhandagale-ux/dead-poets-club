import { supabase as rawSupabase } from '../lib/supabaseClient';
import { isUuid, safeStorage } from '../lib/safeStorage';
import { BookRecommendation, CommunityLetter, MarginaliaResponse } from '../types/book';

export interface MarginaliaResult<T> {
  data: T;
  error: string | null;
  schemaPending?: boolean;
}

interface PublicProfileRow {
  id: string;
  username: string | null;
  display_name: string | null;
}

const SEED_LETTER_IDS = new Set(['let-1', 'let-2', 'let-3', 'let-4']);
const SEED_RESPONSE_IDS = new Set(['resp-1', 'resp-2']);
const IMPORT_FLAG_PREFIX = 'dpc_marginalia_imported_v1_';
const IMPORT_MAP_PREFIX = 'dpc_marginalia_import_map_v1_';
const SCHEMA_PENDING_MSG = 'Marginalia persistence is unavailable (Phase 10 migration pending).';

export interface MarginaliaImportResult {
  importedLetters: number;
  importedReplies: number;
  importedResponses: number;
  skippedFixtures: number;
  failedItems: number;
  complete: boolean;
  schemaPending?: boolean;
}

interface LocalImportMap {
  letters: Record<string, string>;
  replies: Record<string, boolean>;
  responses: Record<string, boolean>;
}

const activeImportPromises = new Map<string, Promise<MarginaliaImportResult>>();

function getSupabase() {
  if (!rawSupabase) {
    throw new Error('SUPABASE_UNCONFIGURED');
  }
  return rawSupabase;
}

function isMissingRelationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  return (
    e.code === '42P01' ||
    e.code === 'PGRST205' ||
    Boolean(e.message && (e.message.includes('does not exist') || e.message.includes('schema cache')))
  );
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string') {
    return (err as { message: string }).message;
  }
  return fallback;
}

export function resolveValidWorkUuid(bookId?: string | null): string | null {
  if (!bookId) return null;
  const trimmed = bookId.trim();
  return isUuid(trimmed) ? trimmed : null;
}

export function calculateMarginaliaStreak(responseDates: string[]): number {
  const uniqueSorted = Array.from(new Set(responseDates.filter(Boolean))).sort().reverse();
  if (uniqueSorted.length === 0) return 0;

  let streak = 1;
  for (let i = 1; i < uniqueSorted.length; i++) {
    const prev = Date.parse(`${uniqueSorted[i - 1]}T00:00:00Z`);
    const curr = Date.parse(`${uniqueSorted[i]}T00:00:00Z`);
    if (Math.round((prev - curr) / 86_400_000) === 1) {
      streak += 1;
    } else {
      break;
    }
  }
  return streak;
}

export async function fetchUserMarginaliaStreak(
  userId?: string | null
): Promise<MarginaliaResult<number>> {
  if (!userId) {
    return { data: 0, error: null };
  }

  try {
    const { data, error } = await getSupabase()
      .from('marginalia_prompt_responses')
      .select('response_date')
      .eq('user_id', userId)
      .order('response_date', { ascending: false })
      .limit(60);

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: 0, error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      return { data: 0, error: error.message };
    }

    const dates = Array.isArray(data)
      ? (data as Array<{ response_date: string }>).map(d => d.response_date)
      : [];

    return {
      data: calculateMarginaliaStreak(dates),
      error: null,
    };
  } catch (err) {
    return {
      data: 0,
      error: getErrorMessage(err, 'Unable to load Marginalia streak.'),
    };
  }
}

async function fetchProfileMap(userIds: string[]): Promise<Map<string, PublicProfileRow>> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  const map = new Map<string, PublicProfileRow>();
  if (uniqueIds.length === 0) return map;

  const { data } = await getSupabase()
    .from('profiles')
    .select('id, username, display_name')
    .in('id', uniqueIds);

  if (Array.isArray(data)) {
    for (const row of data as PublicProfileRow[]) {
      map.set(row.id, row);
    }
  }
  return map;
}

function formatDisplayName(p: PublicProfileRow | undefined, fallbackId: string): string {
  if (p?.display_name?.trim()) return p.display_name.trim();
  if (p?.username?.trim()) return p.username.trim();
  return `Member ${fallbackId.slice(0, 6)}`;
}

// ---------------------------------------------------------------------------
// 9A. Community Letters, Replies & Likes
// ---------------------------------------------------------------------------

export async function fetchMarginaliaLetters(
  currentUserId?: string | null
): Promise<MarginaliaResult<CommunityLetter[]>> {
  try {
    const { data: letterRows, error } = await getSupabase().rpc('get_marginalia_letters', {
      p_limit: 50,
      p_offset: 0,
    });

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: [], error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      return { data: [], error: error.message };
    }

    const letters = (letterRows ?? []) as Array<{
      id: string;
      author_id: string | null;
      author_name: string;
      author_handle: string | null;
      work_id: string | null;
      book_title: string | null;
      quote_or_page: string | null;
      content: string;
      is_anonymous: boolean;
      created_at: string;
    }>;

    if (letters.length === 0) return { data: [], error: null };

    const letterIds = letters.map(l => l.id);
    const [{ data: replyRows }, { data: likeRows }] = await Promise.all([
      getSupabase()
        .from('marginalia_letter_replies')
        .select('id, letter_id, author_id, content, created_at')
        .in('letter_id', letterIds)
        .order('created_at', { ascending: true }),
      getSupabase()
        .from('marginalia_letter_likes')
        .select('letter_id, user_id')
        .in('letter_id', letterIds),
    ]);

    const replies = (replyRows ?? []) as Array<{
      id: string;
      letter_id: string;
      author_id: string;
      content: string;
      created_at: string;
    }>;
    const likes = (likeRows ?? []) as Array<{ letter_id: string; user_id: string }>;

    const profiles = await fetchProfileMap(replies.map(r => r.author_id));

    const repliesByLetter = new Map<string, CommunityLetter['replies']>();
    for (const r of replies) {
      const list = repliesByLetter.get(r.letter_id) ?? [];
      list.push({
        id: r.id,
        author_name: formatDisplayName(profiles.get(r.author_id), r.author_id),
        content: r.content,
        created_at: r.created_at,
      });
      repliesByLetter.set(r.letter_id, list);
    }

    const likeCounts = new Map<string, number>();
    const likedByMe = new Set<string>();
    for (const lk of likes) {
      likeCounts.set(lk.letter_id, (likeCounts.get(lk.letter_id) ?? 0) + 1);
      if (currentUserId && lk.user_id === currentUserId) {
        likedByMe.add(lk.letter_id);
      }
    }

    return {
      data: letters.map(l => ({
        id: l.id,
        author_name: l.is_anonymous ? 'Anonymous' : l.author_name,
        author_handle: l.is_anonymous ? undefined : (l.author_handle ?? undefined),
        avatar_color: '#755151',
        is_anonymous: l.is_anonymous,
        book_id: l.work_id ?? undefined,
        book_title: l.book_title ?? undefined,
        quote_or_page: l.quote_or_page ?? undefined,
        content: l.content,
        created_at: l.created_at,
        likes_count: likeCounts.get(l.id) ?? 0,
        liked_by_user: likedByMe.has(l.id),
        replies: repliesByLetter.get(l.id) ?? [],
      })),
      error: null,
    };
  } catch (err) {
    return { data: [], error: getErrorMessage(err, 'Unable to load community letters.') };
  }
}

export async function createMarginaliaLetter(params: {
  authorId: string;
  authorName: string;
  authorHandle?: string;
  bookId?: string | null;
  bookTitle?: string | null;
  quoteOrPage?: string | null;
  content: string;
  isAnonymous: boolean;
  legacySourceId?: string | null;
}): Promise<MarginaliaResult<CommunityLetter | null>> {
  const content = params.content.trim();
  if (!content || content.length > 2000) {
    return { data: null, error: 'Letter content must be 1–2000 characters.' };
  }
  const legacySourceId = params.legacySourceId?.trim() || null;

  try {
    const { data, error } = await getSupabase()
      .from('marginalia_letters')
      .insert({
        author_id: params.authorId,
        work_id: resolveValidWorkUuid(params.bookId),
        book_title: params.bookTitle?.trim().slice(0, 180) || null,
        quote_or_page: params.quoteOrPage?.trim().slice(0, 120) || null,
        content,
        is_anonymous: params.isAnonymous,
        legacy_source_id: legacySourceId,
      })
      .select('id, author_id, work_id, book_title, quote_or_page, content, is_anonymous, created_at')
      .single();

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      if (error.code === '23505' && legacySourceId) {
        const { data: existing, error: lookupError } = await getSupabase()
          .from('marginalia_letters')
          .select('id, author_id, work_id, book_title, quote_or_page, content, is_anonymous, created_at')
          .eq('author_id', params.authorId)
          .eq('legacy_source_id', legacySourceId)
          .maybeSingle();

        if (!lookupError && existing) {
          return {
            data: {
              id: existing.id,
              author_name: existing.is_anonymous ? 'Anonymous' : params.authorName,
              author_handle: existing.is_anonymous ? undefined : params.authorHandle,
              avatar_color: '#755151',
              is_anonymous: existing.is_anonymous,
              book_id: existing.work_id ?? undefined,
              book_title: existing.book_title ?? undefined,
              quote_or_page: existing.quote_or_page ?? undefined,
              content: existing.content,
              created_at: existing.created_at,
              likes_count: 0,
              liked_by_user: false,
              replies: [],
            },
            error: null,
          };
        }
      }
      return { data: null, error: error.message };
    }

    return {
      data: {
        id: data.id,
        author_name: data.is_anonymous ? 'Anonymous' : params.authorName,
        author_handle: data.is_anonymous ? undefined : params.authorHandle,
        avatar_color: '#755151',
        is_anonymous: data.is_anonymous,
        book_id: data.work_id ?? undefined,
        book_title: data.book_title ?? undefined,
        quote_or_page: data.quote_or_page ?? undefined,
        content: data.content,
        created_at: data.created_at,
        likes_count: 0,
        liked_by_user: false,
        replies: [],
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to publish letter.') };
  }
}

export async function addMarginaliaReply(params: {
  letterId: string;
  authorId: string;
  authorName: string;
  content: string;
  legacySourceId?: string | null;
}): Promise<MarginaliaResult<{ id: string; author_name: string; content: string; created_at: string } | null>> {
  const content = params.content.trim();
  if (!content || content.length > 1000) {
    return { data: null, error: 'Reply must be 1–1000 characters.' };
  }
  const legacySourceId = params.legacySourceId?.trim() || null;

  try {
    const { data, error } = await getSupabase()
      .from('marginalia_letter_replies')
      .insert({
        letter_id: params.letterId,
        author_id: params.authorId,
        content,
        legacy_source_id: legacySourceId,
      })
      .select('id, content, created_at')
      .single();

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      if (error.code === '23505' && legacySourceId) {
        const { data: existing, error: lookupError } = await getSupabase()
          .from('marginalia_letter_replies')
          .select('id, letter_id, content, created_at')
          .eq('author_id', params.authorId)
          .eq('legacy_source_id', legacySourceId)
          .maybeSingle();

        if (!lookupError && existing && existing.letter_id === params.letterId) {
          return {
            data: {
              id: existing.id,
              author_name: params.authorName,
              content: existing.content,
              created_at: existing.created_at,
            },
            error: null,
          };
        }
      }
      return { data: null, error: error.message };
    }

    return {
      data: {
        id: data.id,
        author_name: params.authorName,
        content: data.content,
        created_at: data.created_at,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to post reply.') };
  }
}

export async function toggleMarginaliaLetterLike(
  letterId: string,
  userId: string,
  currentlyLiked: boolean
): Promise<MarginaliaResult<boolean>> {
  try {
    const query = currentlyLiked
      ? getSupabase()
          .from('marginalia_letter_likes')
          .delete()
          .eq('letter_id', letterId)
          .eq('user_id', userId)
      : getSupabase()
          .from('marginalia_letter_likes')
          .insert({ letter_id: letterId, user_id: userId });

    const { error } = await query;
    if (error) {
      if (isMissingRelationError(error)) {
        return { data: false, error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      return { data: false, error: error.message };
    }
    return { data: !currentlyLiked, error: null };
  } catch (err) {
    return { data: false, error: getErrorMessage(err, 'Unable to update like.') };
  }
}

// ---------------------------------------------------------------------------
// 9B. Dear Marginalia Prompt Responses & Streak
// ---------------------------------------------------------------------------

export async function fetchPromptResponses(
  promptId: string,
  currentUserId?: string | null
): Promise<MarginaliaResult<{ responses: MarginaliaResponse[]; streak: number }>> {
  try {
    const { data, error } = await getSupabase()
      .from('marginalia_prompt_responses')
      .select('id, prompt_id, user_id, work_id, book_title, content, is_private, response_date, created_at')
      .eq('prompt_id', promptId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: { responses: [], streak: 0 }, error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      return { data: { responses: [], streak: 0 }, error: error.message };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      prompt_id: string;
      user_id: string;
      work_id: string | null;
      book_title: string | null;
      content: string;
      is_private: boolean;
      response_date: string;
      created_at: string;
    }>;

    const profiles = await fetchProfileMap(rows.map(r => r.user_id));

    let streak = 0;
    if (currentUserId) {
      const streakRes = await fetchUserMarginaliaStreak(currentUserId);
      streak = streakRes.data;
    }

    return {
      data: {
        responses: rows.map(r => {
          const prof = profiles.get(r.user_id);
          return {
            id: r.id,
            prompt_id: r.prompt_id,
            user_id: r.user_id,
            username: prof?.username ?? 'member',
            display_name: formatDisplayName(prof, r.user_id),
            content: r.content,
            is_private: r.is_private,
            book_id: r.work_id ?? undefined,
            book_title: r.book_title ?? undefined,
            created_at: r.created_at,
            likes_count: 0,
            liked_by_user: false,
          };
        }),
        streak,
      },
      error: null,
    };
  } catch (err) {
    return {
      data: { responses: [], streak: 0 },
      error: getErrorMessage(err, 'Unable to load prompt responses.'),
    };
  }
}

export async function submitPromptResponse(params: {
  promptId: string;
  userId: string;
  username: string;
  displayName: string;
  content: string;
  isPrivate: boolean;
  bookId?: string | null;
  bookTitle?: string | null;
  legacySourceId?: string | null;
}): Promise<MarginaliaResult<MarginaliaResponse | null>> {
  const content = params.content.trim();
  if (!content || content.length > 2000) {
    return { data: null, error: 'Response must be 1–2000 characters.' };
  }
  const legacySourceId = params.legacySourceId?.trim() || null;

  try {
    const { data, error } = await getSupabase()
      .from('marginalia_prompt_responses')
      .insert({
        prompt_id: params.promptId,
        user_id: params.userId,
        work_id: resolveValidWorkUuid(params.bookId),
        book_title: params.bookTitle?.trim().slice(0, 180) || null,
        content,
        is_private: params.isPrivate,
        legacy_source_id: legacySourceId,
      })
      .select('id, prompt_id, user_id, work_id, book_title, content, is_private, created_at')
      .single();

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      if (error.code === '23505' && legacySourceId) {
        const { data: existing, error: lookupError } = await getSupabase()
          .from('marginalia_prompt_responses')
          .select('id, prompt_id, user_id, work_id, book_title, content, is_private, created_at')
          .eq('user_id', params.userId)
          .eq('legacy_source_id', legacySourceId)
          .maybeSingle();

        if (!lookupError && existing) {
          return {
            data: {
              id: existing.id,
              prompt_id: existing.prompt_id,
              user_id: existing.user_id,
              username: params.username,
              display_name: params.displayName,
              content: existing.content,
              is_private: existing.is_private,
              book_id: existing.work_id ?? undefined,
              book_title: existing.book_title ?? undefined,
              created_at: existing.created_at,
              likes_count: 0,
              liked_by_user: false,
            },
            error: null,
          };
        }
      }
      return { data: null, error: error.message };
    }

    return {
      data: {
        id: data.id,
        prompt_id: data.prompt_id,
        user_id: data.user_id,
        username: params.username,
        display_name: params.displayName,
        content: data.content,
        is_private: data.is_private,
        book_id: data.work_id ?? undefined,
        book_title: data.book_title ?? undefined,
        created_at: data.created_at,
        likes_count: 0,
        liked_by_user: false,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to save prompt response.') };
  }
}

// ---------------------------------------------------------------------------
// 9C. Book Recommendations
// ---------------------------------------------------------------------------

export async function fetchBookRecommendations(): Promise<MarginaliaResult<BookRecommendation[]>> {
  try {
    const { data, error } = await getSupabase()
      .from('book_recommendations')
      .select('id, token, sender_id, work_id, book_title, legacy_book_id, is_anonymous, message, created_at')
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: [], error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      token: string;
      sender_id: string;
      work_id: string | null;
      book_title: string;
      legacy_book_id: string | null;
      is_anonymous: boolean;
      message: string;
      created_at: string;
    }>;

    const profiles = await fetchProfileMap(rows.filter(r => !r.is_anonymous).map(r => r.sender_id));
    return {
      data: rows.map(r => ({
        id: r.id,
        token: r.token,
        book_id: r.work_id ?? r.legacy_book_id ?? '',
        sender_name: r.is_anonymous ? 'Someone' : formatDisplayName(profiles.get(r.sender_id), r.sender_id),
        is_anonymous: r.is_anonymous,
        message: r.message,
        created_at: r.created_at,
      })),
      error: null,
    };
  } catch (err) {
    return { data: [], error: getErrorMessage(err, 'Unable to load recommendations.') };
  }
}

export async function fetchRecommendationByToken(
  token: string
): Promise<MarginaliaResult<(BookRecommendation & { book_title: string }) | null>> {
  const clean = token.trim();
  if (!clean) return { data: null, error: null };

  try {
    const { data, error } = await getSupabase().rpc('get_book_recommendation_by_token', {
      p_token: clean,
    });

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      return { data: null, error: error.message };
    }

    const rows = (Array.isArray(data) ? data : data ? [data] : []) as Array<{
      id: string;
      token: string;
      sender_id: string | null;
      sender_name: string;
      work_id: string | null;
      book_title: string;
      legacy_book_id: string | null;
      is_anonymous: boolean;
      message: string;
      created_at: string;
    }>;

    const row = rows[0];
    if (!row) return { data: null, error: null };

    return {
      data: {
        id: row.id,
        token: row.token,
        book_id: row.work_id ?? row.legacy_book_id ?? '',
        book_title: row.book_title,
        sender_name: row.is_anonymous ? 'Someone' : row.sender_name,
        is_anonymous: row.is_anonymous,
        message: row.message,
        created_at: row.created_at,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to load recommendation.') };
  }
}

export type RecommendationLookupStatus = 'idle' | 'loading' | 'found' | 'not_found' | 'error';

export interface RecommendationLookupResolution {
  status: RecommendationLookupStatus;
  recommendation: (BookRecommendation & { book_title: string }) | null;
  error: string | null;
}

export function isValidRecommendationTokenFormat(token?: string | null): boolean {
  const trimmed = token?.trim() || '';
  return trimmed.length >= 4 && trimmed.length <= 40 && /^[a-zA-Z0-9_-]+$/.test(trimmed);
}

export async function resolveRecommendationTokenLookup(
  token?: string | null
): Promise<RecommendationLookupResolution> {
  const trimmed = token?.trim() || '';
  if (!trimmed) {
    return { status: 'idle', recommendation: null, error: null };
  }
  if (!isValidRecommendationTokenFormat(trimmed)) {
    return { status: 'not_found', recommendation: null, error: null };
  }

  const res = await fetchRecommendationByToken(trimmed);
  if (res.error) {
    return { status: 'error', recommendation: null, error: res.error };
  }
  if (res.data) {
    return { status: 'found', recommendation: res.data, error: null };
  }
  return { status: 'not_found', recommendation: null, error: null };
}

export async function createBookRecommendation(params: {
  senderId: string;
  senderName: string;
  bookId: string;
  bookTitle: string;
  isAnonymous: boolean;
  message: string;
}): Promise<MarginaliaResult<BookRecommendation | null>> {
  const token = Math.random().toString(36).substring(2, 10);
  const message = params.message.trim() || 'I left this book for you between the lines of the club.';
  const workId = resolveValidWorkUuid(params.bookId);

  try {
    const { data, error } = await getSupabase()
      .from('book_recommendations')
      .insert({
        token,
        sender_id: params.senderId,
        work_id: workId,
        book_title: params.bookTitle.trim().slice(0, 180),
        legacy_book_id: workId ? null : params.bookId,
        is_anonymous: params.isAnonymous,
        message: message.slice(0, 500),
      })
      .select('id, token, sender_id, work_id, book_title, legacy_book_id, is_anonymous, message, created_at')
      .single();

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: SCHEMA_PENDING_MSG, schemaPending: true };
      }
      return { data: null, error: error.message };
    }

    return {
      data: {
        id: data.id,
        token: data.token,
        book_id: data.work_id ?? data.legacy_book_id ?? '',
        sender_name: data.is_anonymous ? 'Someone' : params.senderName,
        is_anonymous: data.is_anonymous,
        message: data.message,
        created_at: data.created_at,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to seal recommendation.') };
  }
}

// ---------------------------------------------------------------------------
// Idempotent localStorage -> Supabase Migration Helper
// ---------------------------------------------------------------------------

function readImportMap(mapKey: string): LocalImportMap {
  try {
    const raw = safeStorage.getItem(mapKey);
    if (!raw) return { letters: {}, replies: {}, responses: {} };
    const parsed = JSON.parse(raw) as Partial<LocalImportMap>;
    return {
      letters: parsed.letters ?? {},
      replies: parsed.replies ?? {},
      responses: parsed.responses ?? {},
    };
  } catch {
    return { letters: {}, replies: {}, responses: {} };
  }
}

function saveImportMap(mapKey: string, map: LocalImportMap): void {
  safeStorage.setItem(mapKey, JSON.stringify(map));
}

async function runLocalMarginaliaImport(
  userId: string,
  userDisplayName: string
): Promise<MarginaliaImportResult> {
  const result: MarginaliaImportResult = {
    importedLetters: 0,
    importedReplies: 0,
    importedResponses: 0,
    skippedFixtures: 0,
    failedItems: 0,
    complete: false,
  };

  if (!userId || !isUuid(userId)) {
    return result;
  }

  const flagKey = `${IMPORT_FLAG_PREFIX}${userId}`;
  if (safeStorage.getItem(flagKey) === 'done') {
    return { ...result, complete: true };
  }

  const mapKey = `${IMPORT_MAP_PREFIX}${userId}`;
  const importMap = readImportMap(mapKey);

  try {
    const rawLetters = safeStorage.getItem('dpc_community_letters');
    if (rawLetters) {
      const parsed = JSON.parse(rawLetters) as CommunityLetter[];
      for (const l of parsed) {
        if (!l?.id || SEED_LETTER_IDS.has(l.id)) {
          result.skippedFixtures += 1;
          continue;
        }
        if (!l.content?.trim()) continue;

        let persistedLetterId = importMap.letters[l.id];
        if (!persistedLetterId) {
          const res = await createMarginaliaLetter({
            authorId: userId,
            authorName: userDisplayName,
            bookId: l.book_id ?? null,
            bookTitle: l.book_title ?? null,
            quoteOrPage: l.quote_or_page ?? null,
            content: l.content,
            isAnonymous: Boolean(l.is_anonymous),
            legacySourceId: l.id,
          });
          if (res.schemaPending) {
            return { ...result, schemaPending: true, complete: false };
          }
          if (res.error || !res.data) {
            result.failedItems += 1;
            continue;
          }
          persistedLetterId = res.data.id;
          importMap.letters[l.id] = persistedLetterId;
          saveImportMap(mapKey, importMap);
          result.importedLetters += 1;
        }

        if (Array.isArray(l.replies) && persistedLetterId) {
          for (let idx = 0; idx < l.replies.length; idx++) {
            const reply: NonNullable<CommunityLetter['replies']>[number] = l.replies[idx];
            if (!reply?.content?.trim()) continue;
            const replyKey = `${l.id}:${reply.id || idx}`;
            if (importMap.replies[replyKey]) continue;

            const repRes = await addMarginaliaReply({
              letterId: persistedLetterId,
              authorId: userId,
              authorName: reply.author_name || userDisplayName,
              content: reply.content,
              legacySourceId: replyKey,
            });
            if (repRes.schemaPending) {
              return { ...result, schemaPending: true, complete: false };
            }
            if (repRes.error || !repRes.data) {
              result.failedItems += 1;
              continue;
            }
            importMap.replies[replyKey] = true;
            saveImportMap(mapKey, importMap);
            result.importedReplies += 1;
          }
        }
      }
    }

    const rawResponses = safeStorage.getItem('dpc_marginalia_responses');
    if (rawResponses) {
      const parsed = JSON.parse(rawResponses) as MarginaliaResponse[];
      for (const r of parsed) {
        if (!r?.id || SEED_RESPONSE_IDS.has(r.id)) {
          result.skippedFixtures += 1;
          continue;
        }
        if (!r.content?.trim() || importMap.responses[r.id]) continue;

        const res = await submitPromptResponse({
          promptId: r.prompt_id || 'prompt-today',
          userId,
          username: r.username || 'member',
          displayName: userDisplayName,
          content: r.content,
          isPrivate: Boolean(r.is_private),
          bookId: r.book_id ?? null,
          bookTitle: r.book_title ?? null,
          legacySourceId: r.id,
        });
        if (res.schemaPending) {
          return { ...result, schemaPending: true, complete: false };
        }
        if (res.error || !res.data) {
          result.failedItems += 1;
          continue;
        }
        importMap.responses[r.id] = true;
        saveImportMap(mapKey, importMap);
        result.importedResponses += 1;
      }
    }

    if (result.failedItems === 0) {
      safeStorage.setItem(flagKey, 'done');
      result.complete = true;
    }
  } catch {
    result.failedItems += 1;
  }

  return result;
}

export function importLocalMarginaliaToSupabase(
  userId: string,
  userDisplayName: string
): Promise<MarginaliaImportResult> {
  if (!userId || !isUuid(userId)) {
    return Promise.resolve({
      importedLetters: 0,
      importedReplies: 0,
      importedResponses: 0,
      skippedFixtures: 0,
      failedItems: 0,
      complete: false,
    });
  }

  const existing = activeImportPromises.get(userId);
  if (existing) {
    return existing;
  }

  const promise = runLocalMarginaliaImport(userId, userDisplayName).finally(() => {
    activeImportPromises.delete(userId);
  });
  activeImportPromises.set(userId, promise);
  return promise;
}
