import { supabase as rawSupabase } from '../lib/supabaseClient';
import { isUuid } from '../lib/safeStorage';

function getSupabase() {
  if (!rawSupabase) {
    throw new Error('SUPABASE_UNCONFIGURED');
  }
  return rawSupabase;
}
import {
  CAFE_CHAT_MAX_LENGTH,
  CafeChatMessage,
  CafeGathering,
  CafeRoomId,
  CommunityNotice,
  CommunityReportPayload,
  NoticeType,
  ROOM_WHISPER_MAX_LENGTH,
  ReadingTogetherSession,
  ReadingTogetherStatus,
  RoomSeat,
  RoomWhisper,
  TableShareRequest,
  TableShareStatus,
  WhisperExpiryOption,
} from '../components/cafe/cafeTypes';

const MUTED_AUTHORS_STORAGE_KEY = 'dpc_cafe_muted_authors_v1';

export interface CommunityResult<T> {
  data: T;
  error: string | null;
  schemaPending?: boolean;
}

interface PublicProfileSummary {
  id: string;
  username: string | null;
  display_name: string | null;
}

// ---------------------------------------------------------------------------
// Pure validation, deduplication & state-transition helpers (also unit-tested)
// ---------------------------------------------------------------------------

export function validateWhisperText(raw: string): { ok: true; text: string } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: false, error: 'Whisper cannot be empty.' };
  if (text.length > ROOM_WHISPER_MAX_LENGTH) {
    return { ok: false, error: `Whisper must be ${ROOM_WHISPER_MAX_LENGTH} characters or fewer.` };
  }
  return { ok: true, text };
}

export function validateChatMessageBody(raw: string): { ok: true; body: string } | { ok: false; error: string } {
  const body = raw.trim();
  if (!body) return { ok: false, error: 'Message cannot be empty.' };
  if (body.length > CAFE_CHAT_MAX_LENGTH) {
    return { ok: false, error: `Message must be ${CAFE_CHAT_MAX_LENGTH} characters or fewer.` };
  }
  return { ok: true, body };
}

export function isValidTableShareTransition(current: TableShareStatus, next: TableShareStatus): boolean {
  if (current !== 'pending') return false;
  return next === 'accepted' || next === 'declined' || next === 'expired' || next === 'cancelled';
}

export function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    map.set(item.id, item);
  }
  return Array.from(map.values());
}

export function computeWhisperExpiryIso(option: WhisperExpiryOption): string | null {
  const now = Date.now();
  switch (option) {
    case '15m':
      return new Date(now + 15 * 60_000).toISOString();
    case '30m':
      return new Date(now + 30 * 60_000).toISOString();
    case '1h':
      return new Date(now + 60 * 60_000).toISOString();
    case 'session':
    default:
      return null;
  }
}

export function formatLocalGatheringTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Time TBA';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

export function isGatheringPast(endsAtIso: string): boolean {
  const ts = Date.parse(endsAtIso);
  return Number.isFinite(ts) && ts <= Date.now();
}

export function resolveValidWorkId(workId?: string | null): string | null {
  if (!workId) return null;
  const trimmed = workId.trim();
  return isUuid(trimmed) ? trimmed : null;
}

export function getIncomingPendingInvites(
  requests: TableShareRequest[],
  userId: string | null | undefined,
  dismissedIds: string[] = [],
  nowMs: number = Date.now()
): TableShareRequest[] {
  if (!userId) return [];
  return requests.filter(r => {
    if (r.recipientId !== userId) return false;
    if (r.status !== 'pending') return false;
    if (dismissedIds.includes(r.id)) return false;
    const exp = Date.parse(r.expiresAt);
    return Number.isNaN(exp) || exp > nowMs;
  });
}

export function resolveSeatForAcceptedInvite(
  seats: RoomSeat[],
  inviteSeatId: string | null
): RoomSeat | null {
  if (inviteSeatId) {
    const exact = seats.find(s => s.id === inviteSeatId);
    if (exact) return exact;
  }
  return seats.find(s => s.shareable) || seats[0] || null;
}

export function getMutedAuthorIds(): string[] {
  try {
    const raw = localStorage.getItem(MUTED_AUTHORS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveMutedAuthorIds(ids: string[]): void {
  try {
    localStorage.setItem(MUTED_AUTHORS_STORAGE_KEY, JSON.stringify(Array.from(new Set(ids))));
  } catch {
    // Ignore storage quota errors
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const SCHEMA_PENDING_ERROR = 'Community persistence is unavailable (Phase 7 migration pending).';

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

function createNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function fetchPublicProfileMap(userIds: string[]): Promise<Map<string, PublicProfileSummary>> {
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  const map = new Map<string, PublicProfileSummary>();
  if (uniqueIds.length === 0) return map;

  const { data } = await getSupabase()
    .from('profiles')
    .select('id, username, display_name')
    .in('id', uniqueIds);

  if (Array.isArray(data)) {
    for (const row of data as PublicProfileSummary[]) {
      map.set(row.id, row);
    }
  }
  return map;
}

function resolveAuthorLabel(profile: PublicProfileSummary | undefined, fallbackId: string): string {
  if (profile?.display_name?.trim()) return profile.display_name.trim();
  if (profile?.username?.trim()) return `@${profile.username.trim()}`;
  return `Member ${fallbackId.slice(0, 6)}`;
}

// Client-side rate-limit trackers
const recentChatTimestamps: number[] = [];
let lastWhisperAt = 0;

// ---------------------------------------------------------------------------
// 1. Real-time Room Whispers
// ---------------------------------------------------------------------------

export async function fetchRoomWhispers(
  roomId: CafeRoomId,
  currentUserId?: string | null
): Promise<CommunityResult<RoomWhisper[]>> {
  try {
    const nowIso = new Date().toISOString();
    const { data, error } = await getSupabase()
      .from('cafe_room_whispers')
      .select('id, room_id, author_id, text, expires_at, created_at')
      .eq('room_id', roomId)
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order('updated_at', { ascending: false })
      .limit(40);

    if (error) {
      if (isMissingRelationError(error)) return { data: [], error: null, schemaPending: true };
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      room_id: CafeRoomId;
      author_id: string;
      text: string;
      expires_at: string | null;
      created_at: string;
    }>;

    const profiles = await fetchPublicProfileMap(rows.map(r => r.author_id));
    const whispers: RoomWhisper[] = rows.map(r => ({
      id: r.id,
      roomId: r.room_id,
      authorId: r.author_id,
      authorName: resolveAuthorLabel(profiles.get(r.author_id), r.author_id),
      text: r.text,
      createdAt: Date.parse(r.created_at) || Date.now(),
      expiresAt: r.expires_at ? Date.parse(r.expires_at) : null,
      expiryOption: r.expires_at ? '30m' : 'session',
      isSelf: Boolean(currentUserId && r.author_id === currentUserId),
      isDemo: false,
    }));

    return { data: whispers, error: null };
  } catch (err) {
    return { data: [], error: getErrorMessage(err, 'Unable to load room whispers.') };
  }
}

export async function publishRoomWhisper(
  roomId: CafeRoomId,
  authorId: string,
  authorName: string,
  rawText: string,
  expiryOption: WhisperExpiryOption
): Promise<CommunityResult<RoomWhisper | null>> {
  const valid = validateWhisperText(rawText);
  if (!valid.ok) return { data: null, error: valid.error };

  const now = Date.now();
  if (now - lastWhisperAt < 2000) {
    return { data: null, error: 'Please wait a moment before updating your whisper.' };
  }
  lastWhisperAt = now;

  const expiresAtIso = computeWhisperExpiryIso(expiryOption);
  const nonce = createNonce();

  try {
    const { data, error } = await getSupabase()
      .from('cafe_room_whispers')
      .upsert(
        {
          room_id: roomId,
          author_id: authorId,
          text: valid.text,
          expires_at: expiresAtIso,
          client_nonce: nonce,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'room_id,author_id' }
      )
      .select('id, room_id, author_id, text, expires_at, created_at')
      .single();

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: SCHEMA_PENDING_ERROR, schemaPending: true };
      }
      return { data: null, error: error.message };
    }

    return {
      data: {
        id: data.id,
        roomId: data.room_id,
        authorId: data.author_id,
        authorName,
        text: data.text,
        createdAt: Date.parse(data.created_at) || now,
        expiresAt: data.expires_at ? Date.parse(data.expires_at) : null,
        expiryOption,
        isSelf: true,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to publish whisper.') };
  }
}

export async function clearRoomWhisper(roomId: CafeRoomId, authorId: string): Promise<CommunityResult<boolean>> {
  try {
    const { error } = await getSupabase()
      .from('cafe_room_whispers')
      .delete()
      .eq('room_id', roomId)
      .eq('author_id', authorId);

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: false, error: SCHEMA_PENDING_ERROR, schemaPending: true };
      }
      return { data: false, error: error.message };
    }
    return { data: true, error: null };
  } catch (err) {
    return { data: false, error: getErrorMessage(err, 'Unable to clear whisper.') };
  }
}

// ---------------------------------------------------------------------------
// 2. Shared Café Chat Cloud (paginated + realtime + owner delete/edit)
// ---------------------------------------------------------------------------

export async function fetchCafeMessages(
  roomId: CafeRoomId,
  currentUserId?: string | null,
  options?: { beforeIso?: string; limit?: number }
): Promise<CommunityResult<{ messages: CafeChatMessage[]; hasMore: boolean }>> {
  const limit = options?.limit ?? 25;
  try {
    let query = getSupabase()
      .from('cafe_messages')
      .select('id, room_id, author_id, body, edited_at, created_at, client_nonce')
      .eq('room_id', roomId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);

    if (options?.beforeIso) {
      query = query.lt('created_at', options.beforeIso);
    }

    const { data, error } = await query;
    if (error) {
      if (isMissingRelationError(error)) {
        return { data: { messages: [], hasMore: false }, error: null, schemaPending: true };
      }
      return { data: { messages: [], hasMore: false }, error: error.message };
    }

    const rawRows = (data ?? []) as Array<{
      id: string;
      room_id: CafeRoomId;
      author_id: string;
      body: string;
      edited_at: string | null;
      created_at: string;
      client_nonce: string | null;
    }>;

    const hasMore = rawRows.length > limit;
    const pageRows = rawRows.slice(0, limit).reverse();
    const profiles = await fetchPublicProfileMap(pageRows.map(r => r.author_id));

    const messages: CafeChatMessage[] = pageRows.map(r => ({
      id: r.id,
      roomId: r.room_id,
      authorId: r.author_id,
      authorName: resolveAuthorLabel(profiles.get(r.author_id), r.author_id),
      body: r.body,
      editedAt: r.edited_at,
      createdAt: r.created_at,
      clientNonce: r.client_nonce,
      isSelf: Boolean(currentUserId && r.author_id === currentUserId),
    }));

    return { data: { messages, hasMore }, error: null };
  } catch (err) {
    return {
      data: { messages: [], hasMore: false },
      error: getErrorMessage(err, 'Unable to load café chat.'),
    };
  }
}

export async function sendCafeMessage(
  roomId: CafeRoomId,
  authorId: string,
  authorName: string,
  rawBody: string
): Promise<CommunityResult<CafeChatMessage | null>> {
  const valid = validateChatMessageBody(rawBody);
  if (!valid.ok) return { data: null, error: valid.error };

  const now = Date.now();
  while (recentChatTimestamps.length > 0 && now - recentChatTimestamps[0] > 10_000) {
    recentChatTimestamps.shift();
  }
  if (recentChatTimestamps.length >= 5) {
    return { data: null, error: 'Slow down a touch — max 5 messages per 10 seconds.' };
  }
  recentChatTimestamps.push(now);

  const clientNonce = createNonce();
  try {
    const { data, error } = await getSupabase()
      .from('cafe_messages')
      .insert({
        room_id: roomId,
        author_id: authorId,
        body: valid.body,
        client_nonce: clientNonce,
      })
      .select('id, room_id, author_id, body, edited_at, created_at, client_nonce')
      .single();

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: SCHEMA_PENDING_ERROR, schemaPending: true };
      }
      return { data: null, error: error.message };
    }

    return {
      data: {
        id: data.id,
        roomId: data.room_id,
        authorId: data.author_id,
        authorName,
        body: data.body,
        editedAt: data.edited_at,
        createdAt: data.created_at,
        clientNonce: data.client_nonce,
        isSelf: true,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to send message.') };
  }
}

export async function deleteCafeMessage(messageId: string, authorId: string): Promise<CommunityResult<boolean>> {
  try {
    const { error } = await getSupabase()
      .from('cafe_messages')
      .delete()
      .eq('id', messageId)
      .eq('author_id', authorId);

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: false, error: SCHEMA_PENDING_ERROR, schemaPending: true };
      }
      return { data: false, error: error.message };
    }
    return { data: true, error: null };
  } catch (err) {
    return { data: false, error: getErrorMessage(err, 'Unable to delete message.') };
  }
}

// ---------------------------------------------------------------------------
// 3. Real Table-Sharing Requests (consent-based seating)
// ---------------------------------------------------------------------------

export async function fetchTableShareRequests(
  roomId: CafeRoomId,
  userId: string
): Promise<CommunityResult<TableShareRequest[]>> {
  try {
    const { data, error } = await getSupabase()
      .from('table_share_requests')
      .select('id, room_id, seat_id, requester_id, recipient_id, status, note, expires_at, responded_at, created_at')
      .eq('room_id', roomId)
      .or(`requester_id.eq.${userId},recipient_id.eq.${userId}`)
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) {
      if (isMissingRelationError(error)) return { data: [], error: null, schemaPending: true };
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      room_id: CafeRoomId;
      seat_id: string | null;
      requester_id: string;
      recipient_id: string;
      status: TableShareStatus;
      note: string;
      expires_at: string;
      responded_at: string | null;
      created_at: string;
    }>;

    const profiles = await fetchPublicProfileMap(rows.flatMap(r => [r.requester_id, r.recipient_id]));
    const requests: TableShareRequest[] = rows.map(r => ({
      id: r.id,
      roomId: r.room_id,
      seatId: r.seat_id,
      requesterId: r.requester_id,
      requesterName: resolveAuthorLabel(profiles.get(r.requester_id), r.requester_id),
      recipientId: r.recipient_id,
      recipientName: resolveAuthorLabel(profiles.get(r.recipient_id), r.recipient_id),
      status: r.status,
      note: r.note,
      expiresAt: r.expires_at,
      respondedAt: r.responded_at,
      createdAt: r.created_at,
    }));

    return { data: requests, error: null };
  } catch (err) {
    return { data: [], error: getErrorMessage(err, 'Unable to load table-sharing requests.') };
  }
}

export async function createTableShareRequest(params: {
  roomId: CafeRoomId;
  seatId: string | null;
  requesterId: string;
  requesterName: string;
  recipientId: string;
  recipientName: string;
  note?: string;
}): Promise<CommunityResult<TableShareRequest | null>> {
  if (params.requesterId === params.recipientId) {
    return { data: null, error: 'You cannot send a table-sharing request to yourself.' };
  }

  const note = (params.note ?? '').trim().slice(0, 160);
  try {
    const { data, error } = await getSupabase().rpc('create_table_share_invite', {
      p_room_id: params.roomId,
      p_seat_id: params.seatId,
      p_recipient_id: params.recipientId,
      p_note: note,
    });

    if (error) {
      if (isMissingRelationError(error)) {
        return {
          data: null,
          error: SCHEMA_PENDING_ERROR,
          schemaPending: true,
        };
      }
      if (error.code === '23505') {
        return { data: null, error: 'A pending table-sharing invite already exists with this member.' };
      }
      return { data: null, error: error.message };
    }

    const row = data as {
      id: string;
      room_id: CafeRoomId;
      seat_id: string | null;
      requester_id: string;
      recipient_id: string;
      status: TableShareStatus;
      note: string;
      expires_at: string;
      responded_at: string | null;
      created_at: string;
    };

    return {
      data: {
        id: row.id,
        roomId: row.room_id,
        seatId: row.seat_id,
        requesterId: row.requester_id,
        requesterName: params.requesterName,
        recipientId: row.recipient_id,
        recipientName: params.recipientName,
        status: row.status,
        note: row.note,
        expiresAt: row.expires_at,
        respondedAt: row.responded_at,
        createdAt: row.created_at,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to send table-sharing request.') };
  }
}

export async function respondToTableShareRequest(
  requestId: string,
  action: 'accepted' | 'declined' | 'cancelled' | 'expired'
): Promise<CommunityResult<TableShareStatus | null>> {
  try {
    const { data, error } = await getSupabase().rpc('respond_table_share', {
      p_request_id: requestId,
      p_action: action,
    });

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: SCHEMA_PENDING_ERROR, schemaPending: true };
      }
      return { data: null, error: error.message };
    }

    const row = data as { status?: TableShareStatus } | null;
    return { data: row?.status ?? action, error: null };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to update table-sharing request.') };
  }
}

export async function cancelPendingTableSharesOnLeave(roomId: CafeRoomId, _userId: string): Promise<void> {
  try {
    await getSupabase().rpc('cancel_pending_table_shares', {
      p_room_id: roomId,
    });
  } catch {
    // Best-effort cleanup on room switch / unmount
  }
}

// ---------------------------------------------------------------------------
// 4. Reading Together Sessions (public book title + reading status only)
// ---------------------------------------------------------------------------

export async function fetchReadingTogetherSessions(
  roomId: CafeRoomId
): Promise<CommunityResult<ReadingTogetherSession[]>> {
  try {
    const { data, error } = await getSupabase()
      .from('reading_together_sessions')
      .select('id, room_id, user_id, work_id, book_title, reading_status, is_active, joined_at')
      .eq('room_id', roomId)
      .eq('is_active', true)
      .order('joined_at', { ascending: false })
      .limit(30);

    if (error) {
      if (isMissingRelationError(error)) return { data: [], error: null, schemaPending: true };
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      room_id: CafeRoomId;
      user_id: string;
      work_id: string | null;
      book_title: string;
      reading_status: ReadingTogetherStatus;
      is_active: boolean;
      joined_at: string;
    }>;

    const profiles = await fetchPublicProfileMap(rows.map(r => r.user_id));
    return {
      data: rows.map(r => ({
        id: r.id,
        roomId: r.room_id,
        userId: r.user_id,
        displayName: resolveAuthorLabel(profiles.get(r.user_id), r.user_id),
        workId: r.work_id,
        bookTitle: r.book_title,
        readingStatus: r.reading_status,
        isActive: r.is_active,
        joinedAt: r.joined_at,
      })),
      error: null,
    };
  } catch (err) {
    return { data: [], error: getErrorMessage(err, 'Unable to load reading-together circle.') };
  }
}

export async function joinReadingTogether(params: {
  roomId: CafeRoomId;
  userId: string;
  displayName: string;
  bookTitle: string;
  workId?: string | null;
  readingStatus?: ReadingTogetherStatus;
}): Promise<CommunityResult<ReadingTogetherSession | null>> {
  const title = params.bookTitle.trim().slice(0, 180);
  if (!title) return { data: null, error: 'Book title is required to read together.' };

  try {
    const { data, error } = await getSupabase().rpc('join_reading_together', {
      p_room_id: params.roomId,
      p_book_title: title,
      p_work_id: resolveValidWorkId(params.workId),
      p_reading_status: params.readingStatus ?? 'reading',
    });

    if (error) {
      if (isMissingRelationError(error)) {
        return {
          data: null,
          error: SCHEMA_PENDING_ERROR,
          schemaPending: true,
        };
      }
      return { data: null, error: error.message };
    }

    const row = data as {
      id: string;
      room_id: CafeRoomId;
      user_id: string;
      work_id: string | null;
      book_title: string;
      reading_status: ReadingTogetherStatus;
      is_active: boolean;
      joined_at: string;
    };

    return {
      data: {
        id: row.id,
        roomId: row.room_id,
        userId: row.user_id,
        displayName: params.displayName,
        workId: row.work_id,
        bookTitle: row.book_title,
        readingStatus: row.reading_status,
        isActive: row.is_active,
        joinedAt: row.joined_at,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to join reading-together session.') };
  }
}

export async function leaveReadingTogether(userId: string): Promise<void> {
  try {
    await getSupabase()
      .from('reading_together_sessions')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('is_active', true);
  } catch {
    // Best-effort cleanup
  }
}

export async function cleanupRoomCommunitySession(params: {
  roomId: CafeRoomId;
  userId: string;
  hasWhisper: boolean;
  hasReadingSession: boolean;
}): Promise<void> {
  const tasks: Promise<unknown>[] = [
    cancelPendingTableSharesOnLeave(params.roomId, params.userId),
  ];
  if (params.hasWhisper) {
    tasks.push(clearRoomWhisper(params.roomId, params.userId));
  }
  if (params.hasReadingSession) {
    tasks.push(leaveReadingTogether(params.userId));
  }
  await Promise.allSettled(tasks);
}

// ---------------------------------------------------------------------------
// 5. Community Noticeboard & Gatherings + RSVPs
// ---------------------------------------------------------------------------

export async function fetchCommunityNotices(): Promise<CommunityResult<CommunityNotice[]>> {
  try {
    const nowIso = new Date().toISOString();
    const { data, error } = await getSupabase()
      .from('community_notices')
      .select('id, author_id, room_id, title, body, notice_type, expires_at, created_at')
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order('created_at', { ascending: false })
      .limit(20);

    if (error) {
      if (isMissingRelationError(error)) return { data: [], error: null, schemaPending: true };
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      author_id: string;
      room_id: CafeRoomId | null;
      title: string;
      body: string;
      notice_type: NoticeType;
      expires_at: string | null;
      created_at: string;
    }>;

    const profiles = await fetchPublicProfileMap(rows.map(r => r.author_id));
    return {
      data: rows.map(r => ({
        id: r.id,
        authorId: r.author_id,
        authorName: resolveAuthorLabel(profiles.get(r.author_id), r.author_id),
        roomId: r.room_id,
        title: r.title,
        body: r.body,
        noticeType: r.notice_type,
        expiresAt: r.expires_at,
        createdAt: r.created_at,
      })),
      error: null,
    };
  } catch (err) {
    return { data: [], error: getErrorMessage(err, 'Unable to load community notices.') };
  }
}

export async function createCommunityNotice(params: {
  authorId: string;
  authorName: string;
  roomId: CafeRoomId | null;
  title: string;
  body: string;
  noticeType?: NoticeType;
}): Promise<CommunityResult<CommunityNotice | null>> {
  const title = params.title.trim();
  const body = params.body.trim();
  if (!title || title.length > 120) return { data: null, error: 'Notice title must be 1–120 characters.' };
  if (!body || body.length > 500) return { data: null, error: 'Notice body must be 1–500 characters.' };

  try {
    const { data, error } = await getSupabase()
      .from('community_notices')
      .insert({
        author_id: params.authorId,
        room_id: params.roomId,
        title,
        body,
        notice_type: params.noticeType ?? 'announcement',
      })
      .select('id, author_id, room_id, title, body, notice_type, expires_at, created_at')
      .single();

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: 'Noticeboard persistence requires Phase 7 migration.', schemaPending: true };
      }
      return { data: null, error: error.message };
    }

    return {
      data: {
        id: data.id,
        authorId: data.author_id,
        authorName: params.authorName,
        roomId: data.room_id,
        title: data.title,
        body: data.body,
        noticeType: data.notice_type,
        expiresAt: data.expires_at,
        createdAt: data.created_at,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to post notice.') };
  }
}

export async function deleteCommunityNotice(
  noticeId: string,
  authorId: string
): Promise<CommunityResult<boolean>> {
  try {
    const { error } = await getSupabase()
      .from('community_notices')
      .delete()
      .eq('id', noticeId)
      .eq('author_id', authorId);

    if (error) {
      if (isMissingRelationError(error)) return { data: false, error: SCHEMA_PENDING_ERROR, schemaPending: true };
      return { data: false, error: error.message };
    }
    return { data: true, error: null };
  } catch (err) {
    return { data: false, error: getErrorMessage(err, 'Unable to delete notice.') };
  }
}

export async function cancelCafeGathering(
  gatheringId: string,
  hostId: string
): Promise<CommunityResult<boolean>> {
  try {
    const { error } = await getSupabase()
      .from('cafe_gatherings')
      .update({ status: 'cancelled' })
      .eq('id', gatheringId)
      .eq('host_id', hostId);

    if (error) {
      if (isMissingRelationError(error)) return { data: false, error: SCHEMA_PENDING_ERROR, schemaPending: true };
      return { data: false, error: error.message };
    }
    return { data: true, error: null };
  } catch (err) {
    return { data: false, error: getErrorMessage(err, 'Unable to cancel gathering.') };
  }
}

export async function fetchCafeGatherings(
  currentUserId?: string | null
): Promise<CommunityResult<CafeGathering[]>> {
  try {
    const { data, error } = await getSupabase()
      .from('cafe_gatherings')
      .select('id, host_id, room_id, title, description, book_title, starts_at, ends_at, max_participants, status, created_at')
      .order('starts_at', { ascending: true })
      .limit(20);

    if (error) {
      if (isMissingRelationError(error)) return { data: [], error: null, schemaPending: true };
      return { data: [], error: error.message };
    }

    const rows = (data ?? []) as Array<{
      id: string;
      host_id: string;
      room_id: CafeRoomId;
      title: string;
      description: string;
      book_title: string | null;
      starts_at: string;
      ends_at: string;
      max_participants: number;
      status: 'scheduled' | 'cancelled' | 'completed';
      created_at: string;
    }>;

    const gatheringIds = rows.map(r => r.id);
    const profiles = await fetchPublicProfileMap(rows.map(r => r.host_id));

    const counts = new Map<string, number>();
    const myRsvps = new Map<string, 'going' | 'cancelled'>();

    if (gatheringIds.length > 0) {
      if (currentUserId) {
        const { data: rsvps } = await getSupabase()
          .from('gathering_rsvps')
          .select('gathering_id, user_id, status')
          .in('gathering_id', gatheringIds);

        if (Array.isArray(rsvps)) {
          for (const rsvp of rsvps as Array<{ gathering_id: string; user_id: string; status: 'going' | 'cancelled' }>) {
            if (rsvp.status === 'going') {
              counts.set(rsvp.gathering_id, (counts.get(rsvp.gathering_id) ?? 0) + 1);
            }
            if (rsvp.user_id === currentUserId) {
              myRsvps.set(rsvp.gathering_id, rsvp.status);
            }
          }
        }
      } else {
        const { data: countRows } = await getSupabase().rpc('get_gathering_rsvp_counts', {
          p_gathering_ids: gatheringIds,
        });
        if (Array.isArray(countRows)) {
          for (const c of countRows as Array<{ gathering_id: string; going_count: number }>) {
            counts.set(c.gathering_id, Number(c.going_count) || 0);
          }
        }
      }
    }

    return {
      data: rows.map(r => ({
        id: r.id,
        hostId: r.host_id,
        hostName: resolveAuthorLabel(profiles.get(r.host_id), r.host_id),
        roomId: r.room_id,
        title: r.title,
        description: r.description,
        bookTitle: r.book_title,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
        maxParticipants: r.max_participants,
        status: r.status,
        goingCount: counts.get(r.id) ?? 0,
        myRsvpStatus: myRsvps.get(r.id) ?? null,
        createdAt: r.created_at,
      })),
      error: null,
    };
  } catch (err) {
    return { data: [], error: getErrorMessage(err, 'Unable to load gatherings.') };
  }
}

export async function createCafeGathering(params: {
  hostId: string;
  hostName: string;
  roomId: CafeRoomId;
  title: string;
  description: string;
  bookTitle?: string;
  startsAt: string;
  endsAt: string;
  maxParticipants?: number;
}): Promise<CommunityResult<CafeGathering | null>> {
  const title = params.title.trim();
  if (!title || title.length > 140) return { data: null, error: 'Gathering title must be 1–140 characters.' };
  if (Date.parse(params.endsAt) <= Date.parse(params.startsAt)) {
    return { data: null, error: 'Gathering end time must be after start time.' };
  }

  try {
    const { data, error } = await getSupabase()
      .from('cafe_gatherings')
      .insert({
        host_id: params.hostId,
        room_id: params.roomId,
        title,
        description: params.description.trim().slice(0, 500),
        book_title: params.bookTitle?.trim().slice(0, 180) || null,
        starts_at: params.startsAt,
        ends_at: params.endsAt,
        max_participants: params.maxParticipants ?? 16,
      })
      .select('id, host_id, room_id, title, description, book_title, starts_at, ends_at, max_participants, status, created_at')
      .single();

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: null, error: 'Gatherings persistence requires Phase 7 migration.', schemaPending: true };
      }
      return { data: null, error: error.message };
    }

    return {
      data: {
        id: data.id,
        hostId: data.host_id,
        hostName: params.hostName,
        roomId: data.room_id,
        title: data.title,
        description: data.description,
        bookTitle: data.book_title,
        startsAt: data.starts_at,
        endsAt: data.ends_at,
        maxParticipants: data.max_participants,
        status: data.status,
        goingCount: 0,
        myRsvpStatus: null,
        createdAt: data.created_at,
      },
      error: null,
    };
  } catch (err) {
    return { data: null, error: getErrorMessage(err, 'Unable to schedule gathering.') };
  }
}

export async function rsvpToGathering(
  gatheringId: string,
  status: 'going' | 'cancelled'
): Promise<CommunityResult<boolean>> {
  try {
    const { error } = await getSupabase().rpc('rsvp_gathering', {
      p_gathering_id: gatheringId,
      p_status: status,
    });

    if (error) {
      if (isMissingRelationError(error)) return { data: false, error: 'RSVP requires Phase 7 migration.', schemaPending: true };
      return { data: false, error: error.message };
    }
    return { data: true, error: null };
  } catch (err) {
    return { data: false, error: getErrorMessage(err, 'Unable to update RSVP.') };
  }
}

// ---------------------------------------------------------------------------
// 6. Moderation & Reporting
// ---------------------------------------------------------------------------

export async function submitCommunityReport(
  reporterId: string,
  payload: CommunityReportPayload
): Promise<CommunityResult<boolean>> {
  if (payload.reportedUserId && payload.reportedUserId === reporterId) {
    return { data: false, error: 'You cannot report yourself.' };
  }

  try {
    const { error } = await getSupabase().from('community_reports').insert({
      reporter_id: reporterId,
      target_type: payload.targetType,
      target_id: payload.targetId.slice(0, 120),
      reported_user_id: payload.reportedUserId ?? null,
      reason: payload.reason,
      details: (payload.details ?? '').trim().slice(0, 400),
      status: 'open',
    });

    if (error) {
      if (isMissingRelationError(error)) {
        return { data: false, error: SCHEMA_PENDING_ERROR, schemaPending: true };
      }
      if (error.code === '23505') {
        return { data: false, error: 'You have already reported this item.' };
      }
      return { data: false, error: error.message };
    }
    return { data: true, error: null };
  } catch (err) {
    return { data: false, error: getErrorMessage(err, 'Unable to submit report.') };
  }
}

// ---------------------------------------------------------------------------
// 7. Realtime Room Subscription
// ---------------------------------------------------------------------------

export function subscribeToRoomCommunity(
  roomId: CafeRoomId,
  handlers: {
    onWhispersChanged: () => void;
    onMessagesChanged: () => void;
    onTableSharesChanged: () => void;
    onReadingTogetherChanged: () => void;
    onNoticeboardChanged?: () => void;
  }
): () => void {
  if (!rawSupabase) return () => {};
  const channel = rawSupabase
    .channel(`dpc:community:${roomId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'cafe_room_whispers', filter: `room_id=eq.${roomId}` },
      handlers.onWhispersChanged
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'cafe_messages', filter: `room_id=eq.${roomId}` },
      handlers.onMessagesChanged
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'table_share_requests', filter: `room_id=eq.${roomId}` },
      handlers.onTableSharesChanged
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'reading_together_sessions', filter: `room_id=eq.${roomId}` },
      handlers.onReadingTogetherChanged
    );

  if (handlers.onNoticeboardChanged) {
    channel
      .on('postgres_changes', { event: '*', schema: 'public', table: 'community_notices' }, handlers.onNoticeboardChanged)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cafe_gatherings' }, handlers.onNoticeboardChanged)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'gathering_rsvps' }, handlers.onNoticeboardChanged);
  }

  channel.subscribe();

  return () => {
    void rawSupabase?.removeChannel(channel);
  };
}
