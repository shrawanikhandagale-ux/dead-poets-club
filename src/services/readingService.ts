import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { safeStorage, isUuid } from '../lib/safeStorage';
import { catalogueService } from './catalogueService';
import {
  AnnotationType,
  DailyReadingActivity,
  ReadingSession,
  ReadingStatistics,
  ShelfItem,
  UserAnnotation,
} from '../types/book';

const LOCAL_SESSIONS_KEY = 'dpc_reading_sessions';
const LOCAL_ANNOTATIONS_KEY = 'dpc_user_annotations';

function toUtcDateKey(date: Date): string {
  return date.toISOString().split('T')[0];
}

function addDaysUtc(dateKey: string, delta: number): string {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return toUtcDateKey(d);
}

/**
 * Pure, deterministic statistics calculator using only verified reading sessions and shelf progress.
 * Never fabricates page counts, reading hours, or streaks.
 */
export function computeReadingStatistics(
  sessions: ReadingSession[],
  shelves: ShelfItem[],
  referenceDate: Date = new Date()
): ReadingStatistics {
  const completedSessions = sessions.filter(s => s.status === 'completed');

  const totalReadingSeconds = completedSessions.reduce(
    (sum, s) => sum + Math.max(0, s.duration_seconds || 0),
    0
  );

  const sessionPagesTotal = completedSessions.reduce(
    (sum, s) => sum + Math.max(0, s.pages_read || 0),
    0
  );

  const shelfPagesTotal = shelves.reduce(
    (sum, s) => sum + Math.max(0, s.progress_pages || 0),
    0
  );

  const totalPagesRead = sessionPagesTotal > 0 ? sessionPagesTotal : shelfPagesTotal;

  const completedBooksCount = shelves.filter(s => s.status === 'read').length;
  const currentlyReadingCount = shelves.filter(s => s.status === 'currently_reading').length;
  const pausedCount = shelves.filter(s => s.status === 'paused').length;

  // Group activity by YYYY-MM-DD
  const activityByDate = new Map<string, { seconds: number; pages: number; sessions: number }>();
  for (const s of completedSessions) {
    if (!s.reading_date) continue;
    if ((s.duration_seconds || 0) <= 0 && (s.pages_read || 0) <= 0) continue;
    const prev = activityByDate.get(s.reading_date) || { seconds: 0, pages: 0, sessions: 0 };
    activityByDate.set(s.reading_date, {
      seconds: prev.seconds + (s.duration_seconds || 0),
      pages: prev.pages + (s.pages_read || 0),
      sessions: prev.sessions + 1,
    });
  }

  // Streaks calculated strictly from distinct reading_date values
  const sortedDates = Array.from(activityByDate.keys()).sort();
  let longestStreakDays = 0;
  let running = 0;
  let prevDate: string | null = null;
  for (const d of sortedDates) {
    if (prevDate && addDaysUtc(prevDate, 1) === d) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreakDays) longestStreakDays = running;
    prevDate = d;
  }

  const todayKey = toUtcDateKey(referenceDate);
  const yesterdayKey = addDaysUtc(todayKey, -1);
  let currentStreakDays = 0;
  let cursor = activityByDate.has(todayKey)
    ? todayKey
    : activityByDate.has(yesterdayKey)
    ? yesterdayKey
    : null;

  while (cursor && activityByDate.has(cursor)) {
    currentStreakDays += 1;
    cursor = addDaysUtc(cursor, -1);
  }

  const buildWindow = (days: number): DailyReadingActivity[] => {
    const list: DailyReadingActivity[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = addDaysUtc(todayKey, -i);
      const entry = activityByDate.get(date);
      list.push({
        date,
        minutes: entry ? Math.round(entry.seconds / 60) : 0,
        pages: entry ? entry.pages : 0,
        sessions: entry ? entry.sessions : 0,
      });
    }
    return list;
  };

  return {
    totalReadingSeconds,
    totalSessionsCount: completedSessions.length,
    completedBooksCount,
    currentlyReadingCount,
    pausedCount,
    totalPagesRead,
    currentStreakDays,
    longestStreakDays,
    weeklyActivity: buildWindow(7),
    monthlyActivity: buildWindow(30),
  };
}

class ReadingService {
  private mapSessionRow(row: any): ReadingSession {
    const legacyCode =
      row.works?.legacy_code ||
      catalogueService.getCachedLegacyCode(row.work_id) ||
      row.work_id;
    return {
      id: row.id,
      user_id: row.user_id,
      work_id: row.work_id,
      book_id: legacyCode,
      book_title: row.works?.title || row.book_title || undefined,
      edition_id: row.edition_id || undefined,
      status: row.status,
      started_at: row.started_at,
      last_resumed_at: row.last_resumed_at ?? null,
      paused_at: row.paused_at ?? null,
      ended_at: row.ended_at ?? null,
      reading_date: row.reading_date,
      duration_seconds: Number(row.duration_seconds || 0),
      pages_start: row.pages_start ?? null,
      pages_end: row.pages_end ?? null,
      pages_read: Number(row.pages_read || 0),
      session_note: row.session_note ?? null,
      created_at: row.created_at,
    };
  }

  private mapAnnotationRow(row: any): UserAnnotation {
    const legacyCode =
      row.works?.legacy_code ||
      catalogueService.getCachedLegacyCode(row.work_id) ||
      row.work_id;
    return {
      id: row.id,
      user_id: row.user_id,
      work_id: row.work_id,
      book_id: legacyCode || row.book_id || '',
      book_title: row.works?.title || row.book_title || 'Archived Volume',
      annotation_type: (row.annotation_type as AnnotationType) || (row.passage ? 'highlight' : 'note'),
      passage: row.passage || undefined,
      note: row.note || '',
      page_number: row.page_number ?? undefined,
      location_label: row.location_label || undefined,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  // ---------------------------------------------------------------------------
  // Reading Sessions
  // ---------------------------------------------------------------------------
  public async getActiveSession(userId: string): Promise<ReadingSession | null> {
    if (!userId) return null;

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase
        .from('reading_sessions')
        .select('*, works(title, legacy_code)')
        .eq('user_id', userId)
        .in('status', ['active', 'paused'])
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) {
        if (error.code === '42P01' || error.message?.includes('does not exist')) return null;
        throw new Error(`Failed to check active reading session: ${error.message}`);
      }
      return data ? this.mapSessionRow(data) : null;
    }

    const all = this.getLocalSessions(userId);
    return all.find(s => s.status === 'active' || s.status === 'paused') || null;
  }

  public async getSessionHistory(userId: string, limit = 50): Promise<ReadingSession[]> {
    if (!userId) return [];

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase
        .from('reading_sessions')
        .select('*, works(title, legacy_code)')
        .eq('user_id', userId)
        .eq('status', 'completed')
        .order('reading_date', { ascending: false })
        .order('ended_at', { ascending: false })
        .limit(limit);

      if (error) {
        if (error.code === '42P01' || error.message?.includes('does not exist')) return [];
        throw new Error(`Failed to load reading history: ${error.message}`);
      }
      return (data || []).map((row: any) => this.mapSessionRow(row));
    }

    return this.getLocalSessions(userId)
      .filter(s => s.status === 'completed')
      .slice(0, limit);
  }

  public async startSession(
    userId: string,
    bookId: string,
    bookTitle: string,
    pagesStart?: number | null
  ): Promise<ReadingSession> {
    if (pagesStart !== undefined && pagesStart !== null && (!Number.isInteger(pagesStart) || pagesStart < 0)) {
      throw new Error('Starting page must be a non-negative whole number.');
    }

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const workUuid = await catalogueService.getWorkUuidForBookId(bookId);
      if (!workUuid) {
        throw new Error(`Could not resolve canonical work for "${bookId}".`);
      }

      const { data, error } = await supabase.rpc('start_reading_session', {
        p_work_id: workUuid,
        p_edition_id: null,
        p_pages_start: pagesStart ?? null,
      });

      if (error) {
        throw new Error(error.message || 'Could not start reading session.');
      }
      return this.mapSessionRow({ ...(data as any), works: { title: bookTitle, legacy_code: bookId } });
    }

    const all = this.getLocalSessions(userId);
    if (all.some(s => s.status === 'active' || s.status === 'paused')) {
      throw new Error('An active or paused reading session is already open.');
    }

    const nowIso = new Date().toISOString();
    const created: ReadingSession = {
      id: `rs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      user_id: userId,
      work_id: bookId,
      book_id: bookId,
      book_title: bookTitle,
      status: 'active',
      started_at: nowIso,
      last_resumed_at: nowIso,
      reading_date: nowIso.split('T')[0],
      duration_seconds: 0,
      pages_start: pagesStart ?? null,
      pages_read: 0,
      created_at: nowIso,
    };
    this.saveLocalSessions(userId, [created, ...all]);
    return created;
  }

  public async pauseSession(userId: string, sessionId: string): Promise<ReadingSession> {
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.rpc('pause_reading_session', {
        p_session_id: sessionId,
      });
      if (error) throw new Error(error.message || 'Could not pause reading session.');
      return this.mapSessionRow(data);
    }

    const all = this.getLocalSessions(userId);
    const idx = all.findIndex(s => s.id === sessionId && s.status === 'active');
    if (idx === -1) throw new Error('Active reading session not found.');
    const cur = all[idx];
    const elapsed = Math.max(
      0,
      Math.floor((Date.now() - new Date(cur.last_resumed_at || cur.started_at).getTime()) / 1000)
    );
    const updated: ReadingSession = {
      ...cur,
      status: 'paused',
      duration_seconds: Math.min(86400, cur.duration_seconds + elapsed),
      paused_at: new Date().toISOString(),
      last_resumed_at: null,
    };
    all[idx] = updated;
    this.saveLocalSessions(userId, all);
    return updated;
  }

  public async resumeSession(userId: string, sessionId: string): Promise<ReadingSession> {
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.rpc('resume_reading_session', {
        p_session_id: sessionId,
      });
      if (error) throw new Error(error.message || 'Could not resume reading session.');
      return this.mapSessionRow(data);
    }

    const all = this.getLocalSessions(userId);
    const idx = all.findIndex(s => s.id === sessionId && s.status === 'paused');
    if (idx === -1) throw new Error('Paused reading session not found.');
    const updated: ReadingSession = {
      ...all[idx],
      status: 'active',
      last_resumed_at: new Date().toISOString(),
      paused_at: null,
    };
    all[idx] = updated;
    this.saveLocalSessions(userId, all);
    return updated;
  }

  public async finishSession(
    userId: string,
    sessionId: string,
    options: { pagesEnd?: number | null; sessionNote?: string; totalPages?: number | null } = {}
  ): Promise<ReadingSession> {
    const { pagesEnd, sessionNote, totalPages } = options;
    if (pagesEnd !== undefined && pagesEnd !== null && (!Number.isInteger(pagesEnd) || pagesEnd < 0)) {
      throw new Error('Ending page must be a non-negative whole number.');
    }

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.rpc('finish_reading_session', {
        p_session_id: sessionId,
        p_pages_end: pagesEnd ?? null,
        p_session_note: sessionNote?.trim() || null,
        p_total_pages: totalPages ?? null,
      });
      if (error) throw new Error(error.message || 'Could not finish reading session.');
      return this.mapSessionRow(data);
    }

    const all = this.getLocalSessions(userId);
    const idx = all.findIndex(s => s.id === sessionId && (s.status === 'active' || s.status === 'paused'));
    if (idx === -1) throw new Error('Open reading session not found.');
    const cur = all[idx];
    if (pagesEnd !== undefined && pagesEnd !== null && cur.pages_start !== null && cur.pages_start !== undefined && pagesEnd < cur.pages_start) {
      throw new Error('Ending page cannot be less than starting page.');
    }
    const elapsed =
      cur.status === 'active'
        ? Math.max(0, Math.floor((Date.now() - new Date(cur.last_resumed_at || cur.started_at).getTime()) / 1000))
        : 0;
    const pagesRead =
      pagesEnd !== undefined && pagesEnd !== null
        ? Math.max(0, pagesEnd - (cur.pages_start || 0))
        : 0;
    const updated: ReadingSession = {
      ...cur,
      status: 'completed',
      ended_at: new Date().toISOString(),
      last_resumed_at: null,
      duration_seconds: Math.min(86400, cur.duration_seconds + elapsed),
      pages_end: pagesEnd ?? null,
      pages_read: pagesRead,
      session_note: sessionNote?.trim() || null,
    };
    all[idx] = updated;
    this.saveLocalSessions(userId, all);
    return updated;
  }

  public async discardSession(userId: string, sessionId: string): Promise<void> {
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { error } = await supabase.rpc('discard_reading_session', {
        p_session_id: sessionId,
      });
      if (error) throw new Error(error.message || 'Could not discard reading session.');
      return;
    }

    const all = this.getLocalSessions(userId);
    this.saveLocalSessions(
      userId,
      all.filter(s => s.id !== sessionId)
    );
  }

  // ---------------------------------------------------------------------------
  // Bookmarks, Highlights & Private Annotations
  // ---------------------------------------------------------------------------
  public async getAnnotations(userId: string, bookId?: string): Promise<UserAnnotation[]> {
    if (!userId) return [];

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      let query = supabase
        .from('annotations')
        .select('id, user_id, work_id, passage, note, page_number, annotation_type, location_label, created_at, updated_at, works(title, legacy_code)')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (bookId) {
        const workUuid = await catalogueService.getWorkUuidForBookId(bookId);
        if (!workUuid) return [];
        query = query.eq('work_id', workUuid);
      }

      const { data, error } = await query;
      if (error) {
        throw new Error(`Failed to load annotations: ${error.message}`);
      }
      return (data || []).map((row: any) => this.mapAnnotationRow(row));
    }

    const all = this.getLocalAnnotations();
    return bookId ? all.filter(a => a.book_id === bookId) : all;
  }

  public async createAnnotation(
    userId: string,
    bookId: string,
    bookTitle: string,
    input: {
      annotationType: AnnotationType;
      passage?: string;
      note?: string;
      pageNumber?: number | null;
      locationLabel?: string;
    }
  ): Promise<UserAnnotation> {
    const cleanNote = (input.note || '').trim();
    const cleanPassage = (input.passage || '').trim();
    const cleanLocation = (input.locationLabel || '').trim();

    if (input.pageNumber !== undefined && input.pageNumber !== null && (!Number.isInteger(input.pageNumber) || input.pageNumber <= 0)) {
      throw new Error('Page number must be a positive whole number.');
    }
    if (input.annotationType !== 'bookmark' && !cleanNote && !cleanPassage) {
      throw new Error('Please enter a passage or note before saving.');
    }

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const workUuid = await catalogueService.getWorkUuidForBookId(bookId);
      if (!workUuid) {
        throw new Error(`Could not resolve canonical work for "${bookId}".`);
      }

      const payload: Record<string, unknown> = {
        user_id: userId,
        work_id: workUuid,
        annotation_type: input.annotationType,
        passage: cleanPassage || null,
        note: cleanNote || (input.annotationType === 'bookmark' ? (cleanLocation || `Bookmark${input.pageNumber ? ` · p. ${input.pageNumber}` : ''}`) : ''),
        page_number: input.pageNumber ?? null,
        location_label: cleanLocation || null,
      };

      const { data, error } = await supabase
        .from('annotations')
        .insert(payload)
        .select('id, user_id, work_id, passage, note, page_number, annotation_type, location_label, created_at, updated_at')
        .single();

      if (error) {
        throw new Error(`Could not save annotation: ${error.message}`);
      }
      return this.mapAnnotationRow({ ...(data as any), works: { title: bookTitle, legacy_code: bookId } });
    }

    const created: UserAnnotation = {
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      user_id: userId,
      book_id: bookId,
      book_title: bookTitle,
      annotation_type: input.annotationType,
      passage: cleanPassage || undefined,
      note: cleanNote || (cleanLocation || `Bookmark${input.pageNumber ? ` · p. ${input.pageNumber}` : ''}`),
      page_number: input.pageNumber ?? undefined,
      location_label: cleanLocation || undefined,
      created_at: new Date().toISOString(),
    };
    const existing = this.getLocalAnnotations();
    safeStorage.setItem(LOCAL_ANNOTATIONS_KEY, JSON.stringify([created, ...existing]));
    return created;
  }

  public async updateAnnotation(
    userId: string,
    annotationId: string,
    updates: { passage?: string; note?: string; pageNumber?: number | null; locationLabel?: string }
  ): Promise<UserAnnotation> {
    if (updates.pageNumber !== undefined && updates.pageNumber !== null && (!Number.isInteger(updates.pageNumber) || updates.pageNumber <= 0)) {
      throw new Error('Page number must be a positive whole number.');
    }

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase
        .from('annotations')
        .update({
          passage: updates.passage !== undefined ? updates.passage.trim() || null : undefined,
          note: updates.note !== undefined ? updates.note.trim() : undefined,
          page_number: updates.pageNumber !== undefined ? updates.pageNumber : undefined,
          location_label: updates.locationLabel !== undefined ? updates.locationLabel.trim() || null : undefined,
          updated_at: new Date().toISOString(),
        })
        .eq('id', annotationId)
        .eq('user_id', userId)
        .select('id, user_id, work_id, passage, note, page_number, annotation_type, location_label, created_at, updated_at, works(title, legacy_code)')
        .single();

      if (error) {
        throw new Error(`Could not update annotation: ${error.message}`);
      }
      return this.mapAnnotationRow(data);
    }

    const all = this.getLocalAnnotations();
    const idx = all.findIndex(a => a.id === annotationId);
    if (idx === -1) throw new Error('Annotation not found.');
    const updated: UserAnnotation = {
      ...all[idx],
      passage: updates.passage !== undefined ? updates.passage.trim() || undefined : all[idx].passage,
      note: updates.note !== undefined ? updates.note.trim() : all[idx].note,
      page_number: updates.pageNumber !== undefined ? updates.pageNumber ?? undefined : all[idx].page_number,
      location_label: updates.locationLabel !== undefined ? updates.locationLabel.trim() || undefined : all[idx].location_label,
      updated_at: new Date().toISOString(),
    };
    all[idx] = updated;
    safeStorage.setItem(LOCAL_ANNOTATIONS_KEY, JSON.stringify(all));
    return updated;
  }

  public async deleteAnnotation(userId: string, annotationId: string): Promise<void> {
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { error } = await supabase
        .from('annotations')
        .delete()
        .eq('id', annotationId)
        .eq('user_id', userId);

      if (error) {
        throw new Error(`Could not delete annotation: ${error.message}`);
      }
      return;
    }

    const all = this.getLocalAnnotations();
    safeStorage.setItem(
      LOCAL_ANNOTATIONS_KEY,
      JSON.stringify(all.filter(a => a.id !== annotationId))
    );
  }

  private getLocalSessions(userId: string): ReadingSession[] {
    try {
      const raw = safeStorage.getItem(LOCAL_SESSIONS_KEY);
      const parsed: ReadingSession[] = raw ? JSON.parse(raw) : [];
      return parsed.filter(s => s.user_id === userId);
    } catch {
      return [];
    }
  }

  private saveLocalSessions(userId: string, userSessions: ReadingSession[]): void {
    try {
      const raw = safeStorage.getItem(LOCAL_SESSIONS_KEY);
      const all: ReadingSession[] = raw ? JSON.parse(raw) : [];
      const others = all.filter(s => s.user_id !== userId);
      safeStorage.setItem(LOCAL_SESSIONS_KEY, JSON.stringify([...userSessions, ...others]));
    } catch {
      // ignore storage errors
    }
  }

  private getLocalAnnotations(): UserAnnotation[] {
    try {
      const raw = safeStorage.getItem(LOCAL_ANNOTATIONS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }
}

export const readingService = new ReadingService();
