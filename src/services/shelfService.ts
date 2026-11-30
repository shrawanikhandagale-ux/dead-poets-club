import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { safeStorage, STORAGE_KEYS, isUuid } from '../lib/safeStorage';
import { catalogueService } from './catalogueService';
import { ShelfItem, ShelfStatus } from '../types/book';

export const DEFAULT_DEMO_SHELVES: ShelfItem[] = [
  {
    id: 'sh_1',
    user_id: 'demo_poet_001',
    book_id: 'b1',
    status: 'currently_reading',
    started_at: '2026-10-01',
    progress_pages: 312,
    created_at: '2026-10-01',
  },
  {
    id: 'sh_2',
    user_id: 'demo_poet_001',
    book_id: 'b2',
    status: 'read',
    finished_at: '2026-09-15',
    progress_pages: 176,
    created_at: '2026-09-10',
  },
  {
    id: 'sh_3',
    user_id: 'demo_poet_001',
    book_id: 'b3',
    status: 'want_to_read',
    created_at: '2026-10-12',
  },
];

class ShelfService {
  public async getUserShelves(userId: string): Promise<ShelfItem[]> {
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase
        .from('shelves')
        .select('id, user_id, work_id, edition_id, status, started_at, finished_at, progress_pages, created_at, works(legacy_code)')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (error) {
        throw new Error(`Failed to load shelves: ${error.message}`);
      }

      return (data || []).map((row: any) => {
        const legacyCode =
          row.works?.legacy_code ||
          catalogueService.getCachedLegacyCode(row.work_id) ||
          row.work_id;
        return {
          id: row.id,
          user_id: row.user_id,
          book_id: legacyCode,
          status: row.status as ShelfStatus,
          started_at: row.started_at || undefined,
          finished_at: row.finished_at || undefined,
          progress_pages: row.progress_pages || 0,
          created_at: row.created_at,
        };
      });
    }

    try {
      const all: ShelfItem[] = JSON.parse(safeStorage.getItem(STORAGE_KEYS.SHELVES) || '[]');
      return all.filter(s => s.user_id === userId);
    } catch {
      return [];
    }
  }

  public async setBookShelf(userId: string, bookId: string, status: ShelfStatus): Promise<ShelfItem> {
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const workUuid = await catalogueService.getWorkUuidForBookId(bookId);
      if (!workUuid) {
        throw new Error(`Cannot shelve volume: could not resolve canonical work for identifier "${bookId}".`);
      }

      const todayDate = new Date().toISOString().split('T')[0];
      const payload: Record<string, unknown> = {
        user_id: userId,
        work_id: workUuid,
        status,
        updated_at: new Date().toISOString(),
      };

      if (status === 'currently_reading') {
        payload.started_at = todayDate;
        payload.finished_at = null;
      } else if (status === 'read') {
        payload.finished_at = todayDate;
      } else if (status === 'want_to_read' || status === 'paused' || status === 'abandoned') {
        payload.finished_at = null;
      }

      const query = supabase
        .from('shelves')
        .upsert(payload, { onConflict: 'user_id,work_id' });

      // Support both real PostgREST chaining (.select().single()) and minimal test mocks
      const res = typeof (query as any).select === 'function'
        ? await (query as any)
            .select('id, user_id, work_id, edition_id, status, started_at, finished_at, progress_pages, created_at')
            .single()
        : await query;

      if (res.error) {
        console.error('Supabase setBookShelf remote upsert error:', res.error);
        throw new Error(`Sanctuary archive error: ${res.error.message}`);
      }

      const row = res.data;
      return {
        id: row?.id || workUuid,
        user_id: row?.user_id || userId,
        book_id: bookId,
        status: (row?.status || status) as ShelfStatus,
        started_at: row?.started_at || (status === 'currently_reading' ? todayDate : undefined),
        finished_at: row?.finished_at || (status === 'read' ? todayDate : undefined),
        progress_pages: row?.progress_pages || 0,
        created_at: row?.created_at || new Date().toISOString(),
      };
    }

    // Local / demo mode
    const all: ShelfItem[] = JSON.parse(safeStorage.getItem(STORAGE_KEYS.SHELVES) || '[]');
    const existingIndex = all.findIndex(s => s.user_id === userId && s.book_id === bookId);

    let updated: ShelfItem;
    const todayDate = new Date().toISOString().split('T')[0];
    if (existingIndex >= 0) {
      all[existingIndex].status = status;
      if (status === 'currently_reading') {
        if (!all[existingIndex].started_at) {
          all[existingIndex].started_at = todayDate;
        }
        delete all[existingIndex].finished_at;
      } else if (status === 'read') {
        all[existingIndex].finished_at = todayDate;
      } else if (status === 'want_to_read' || status === 'paused' || status === 'abandoned') {
        delete all[existingIndex].finished_at;
      }
      updated = all[existingIndex];
    } else {
      updated = {
        id: 'sh_' + Math.random().toString(36).substring(2, 9),
        user_id: userId,
        book_id: bookId,
        status,
        started_at: status === 'currently_reading' ? todayDate : undefined,
        finished_at: status === 'read' ? todayDate : undefined,
        progress_pages: 0,
        created_at: new Date().toISOString(),
      };
      all.push(updated);
    }

    safeStorage.setItem(STORAGE_KEYS.SHELVES, JSON.stringify(all));
    return updated;
  }

  public async removeBookShelf(userId: string, bookId: string): Promise<void> {
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const workUuid = await catalogueService.getWorkUuidForBookId(bookId);
      if (!workUuid) {
        throw new Error(`Cannot remove volume: could not resolve canonical work for identifier "${bookId}".`);
      }

      const { error } = await supabase
        .from('shelves')
        .delete()
        .eq('user_id', userId)
        .eq('work_id', workUuid);

      if (error) {
        console.error('Supabase removeBookShelf error:', error);
        throw new Error(`Sanctuary archive error: ${error.message}`);
      }
      return;
    }

    const all: ShelfItem[] = JSON.parse(safeStorage.getItem(STORAGE_KEYS.SHELVES) || '[]');
    const filtered = all.filter(s => !(s.user_id === userId && s.book_id === bookId));
    safeStorage.setItem(STORAGE_KEYS.SHELVES, JSON.stringify(filtered));
  }

  public async updateShelfProgress(userId: string, bookId: string, progressPages: number): Promise<void> {
    const clamped = Math.max(0, Math.floor(progressPages));
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const workUuid = await catalogueService.getWorkUuidForBookId(bookId);
      if (!workUuid) {
        throw new Error(`Cannot update progress: could not resolve canonical work for "${bookId}".`);
      }
      const { error } = await supabase
        .from('shelves')
        .update({ progress_pages: clamped, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
        .eq('work_id', workUuid);

      if (error) {
        throw new Error(`Sanctuary archive error: ${error.message}`);
      }
      return;
    }

    const all: ShelfItem[] = JSON.parse(safeStorage.getItem(STORAGE_KEYS.SHELVES) || '[]');
    const idx = all.findIndex(s => s.user_id === userId && s.book_id === bookId);
    if (idx >= 0) {
      all[idx].progress_pages = clamped;
      safeStorage.setItem(STORAGE_KEYS.SHELVES, JSON.stringify(all));
    }
  }

  public async updateReadingProgress(
    userId: string,
    bookId: string,
    options: {
      progressPages: number;
      totalPages?: number | null;
      status?: ShelfStatus;
    }
  ): Promise<void> {
    const clampedPages = Math.max(0, Math.floor(options.progressPages));
    const cleanTotal =
      options.totalPages !== undefined && options.totalPages !== null && options.totalPages > 0
        ? Math.floor(options.totalPages)
        : undefined;

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const workUuid = await catalogueService.getWorkUuidForBookId(bookId);
      if (!workUuid) {
        throw new Error(`Cannot update progress: could not resolve canonical work for "${bookId}".`);
      }

      const todayDate = new Date().toISOString().split('T')[0];
      const targetStatus = options.status || 'currently_reading';
      const payload: Record<string, unknown> = {
        user_id: userId,
        work_id: workUuid,
        status: targetStatus,
        progress_pages: clampedPages,
        updated_at: new Date().toISOString(),
      };
      if (cleanTotal !== undefined) {
        payload.total_pages = cleanTotal;
      }
      if (targetStatus === 'currently_reading') {
        payload.started_at = todayDate;
      } else if (targetStatus === 'read') {
        payload.finished_at = todayDate;
      }

      const { error } = await supabase
        .from('shelves')
        .upsert(payload, { onConflict: 'user_id,work_id' });

      if (error) {
        throw new Error(`Sanctuary archive error: ${error.message}`);
      }
      return;
    }

    const all: ShelfItem[] = JSON.parse(safeStorage.getItem(STORAGE_KEYS.SHELVES) || '[]');
    const idx = all.findIndex(s => s.user_id === userId && s.book_id === bookId);
    if (idx >= 0) {
      all[idx].progress_pages = clampedPages;
      if (cleanTotal !== undefined) all[idx].total_pages = cleanTotal;
      if (options.status) all[idx].status = options.status;
    } else {
      all.push({
        id: 'sh_' + Math.random().toString(36).substring(2, 9),
        user_id: userId,
        book_id: bookId,
        status: options.status || 'currently_reading',
        started_at: new Date().toISOString().split('T')[0],
        progress_pages: clampedPages,
        total_pages: cleanTotal,
        created_at: new Date().toISOString(),
      });
    }
    safeStorage.setItem(STORAGE_KEYS.SHELVES, JSON.stringify(all));
  }
}

export const shelfService = new ShelfService();
