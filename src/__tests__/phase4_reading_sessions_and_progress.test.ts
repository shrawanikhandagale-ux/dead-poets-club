import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { readingService, computeReadingStatistics } from '../services/readingService';
import { shelfService } from '../services/shelfService';
import { safeStorage } from '../lib/safeStorage';
import { ReadingSession, ShelfItem } from '../types/book';

describe('Phase 4: Reading Sessions, Progress, Annotations & Statistics', () => {
  beforeEach(() => {
    safeStorage.clear();
  });

  describe('1. Reading Session Lifecycle & Validation', () => {
    it('completes start -> pause -> resume -> finish lifecycle and prevents concurrent open sessions', async () => {
      const userId = 'demo_reader_1';

      const started = await readingService.startSession(userId, 'b1', 'The Secret History', 20);
      expect(started.status).toBe('active');
      expect(started.pages_start).toBe(20);

      // Duplicate open session must be rejected
      await expect(
        readingService.startSession(userId, 'b2', 'The Picture of Dorian Gray', 0)
      ).rejects.toThrow(/already open/i);

      const paused = await readingService.pauseSession(userId, started.id);
      expect(paused.status).toBe('paused');
      expect(paused.last_resumed_at).toBeNull();

      const resumed = await readingService.resumeSession(userId, started.id);
      expect(resumed.status).toBe('active');
      expect(resumed.last_resumed_at).toBeTruthy();

      const finished = await readingService.finishSession(userId, started.id, {
        pagesEnd: 55,
        sessionNote: 'Chapter 2 winter term',
      });
      expect(finished.status).toBe('completed');
      expect(finished.pages_end).toBe(55);
      expect(finished.pages_read).toBe(35);
      expect(finished.session_note).toBe('Chapter 2 winter term');

      const activeAfter = await readingService.getActiveSession(userId);
      expect(activeAfter).toBeNull();
    });

    it('rejects negative starting pages and ending pages lower than starting page', async () => {
      const userId = 'demo_reader_2';
      await expect(
        readingService.startSession(userId, 'b1', 'The Secret History', -5)
      ).rejects.toThrow(/non-negative/i);

      const sess = await readingService.startSession(userId, 'b1', 'The Secret History', 40);
      await expect(
        readingService.finishSession(userId, sess.id, { pagesEnd: 25 })
      ).rejects.toThrow(/less than starting page/i);

      await readingService.discardSession(userId, sess.id);
      expect(await readingService.getActiveSession(userId)).toBeNull();
    });
  });

  describe('2. Reading Progress & Paused Status', () => {
    it('tracks current page, total pages, and paused shelf status without duplicate records', async () => {
      const userId = 'demo_reader_3';
      await shelfService.updateReadingProgress(userId, 'b1', {
        progressPages: 120,
        totalPages: 400,
        status: 'currently_reading',
      });
      await shelfService.setBookShelf(userId, 'b1', 'paused');

      const shelves = await shelfService.getUserShelves(userId);
      const b1Shelves = shelves.filter(s => s.book_id === 'b1');
      expect(b1Shelves).toHaveLength(1);
      expect(b1Shelves[0].status).toBe('paused');
      expect(b1Shelves[0].progress_pages).toBe(120);
      expect(b1Shelves[0].total_pages).toBe(400);
    });
  });

  describe('3. Bookmarks, Highlights & Private Annotations', () => {
    it('creates, edits, and deletes bookmarks, highlights, and notes with validation', async () => {
      const userId = 'demo_reader_4';

      await expect(
        readingService.createAnnotation(userId, 'b1', 'The Secret History', {
          annotationType: 'note',
          note: '   ',
        })
      ).rejects.toThrow(/enter a passage or note/i);

      await expect(
        readingService.createAnnotation(userId, 'b1', 'The Secret History', {
          annotationType: 'bookmark',
          pageNumber: 0,
        })
      ).rejects.toThrow(/positive whole number/i);

      const bookmark = await readingService.createAnnotation(userId, 'b1', 'The Secret History', {
        annotationType: 'bookmark',
        pageNumber: 88,
        locationLabel: 'Chapter 3',
      });
      expect(bookmark.annotation_type).toBe('bookmark');
      expect(bookmark.page_number).toBe(88);

      const highlight = await readingService.createAnnotation(userId, 'b1', 'The Secret History', {
        annotationType: 'highlight',
        passage: 'Beauty is terror.',
        note: 'Opening epigraph reflection',
        pageNumber: 3,
      });
      expect(highlight.passage).toBe('Beauty is terror.');

      const updated = await readingService.updateAnnotation(userId, highlight.id, {
        note: 'Updated reflection on terror and awe',
      });
      expect(updated.note).toBe('Updated reflection on terror and awe');

      await readingService.deleteAnnotation(userId, bookmark.id);
      const remaining = await readingService.getAnnotations(userId, 'b1');
      expect(remaining).toHaveLength(1);
      expect(remaining[0].id).toBe(highlight.id);
    });
  });

  describe('4. Reading Statistics & Streak Accuracy', () => {
    it('returns zeroed metrics with no fabricated history when empty', () => {
      const stats = computeReadingStatistics([], [], new Date('2026-11-30T12:00:00Z'));
      expect(stats.totalReadingSeconds).toBe(0);
      expect(stats.totalPagesRead).toBe(0);
      expect(stats.currentStreakDays).toBe(0);
      expect(stats.longestStreakDays).toBe(0);
      expect(stats.weeklyActivity).toHaveLength(7);
      expect(stats.monthlyActivity).toHaveLength(30);
    });

    it('calculates exact reading time, pages, and streaks from verified session dates', () => {
      const sessions: ReadingSession[] = [
        {
          id: 's1',
          user_id: 'u1',
          work_id: 'w1',
          book_id: 'b1',
          status: 'completed',
          started_at: '2026-11-28T10:00:00Z',
          reading_date: '2026-11-28',
          duration_seconds: 1800,
          pages_read: 25,
          created_at: '2026-11-28T10:00:00Z',
        },
        {
          id: 's2',
          user_id: 'u1',
          work_id: 'w1',
          book_id: 'b1',
          status: 'completed',
          started_at: '2026-11-29T10:00:00Z',
          reading_date: '2026-11-29',
          duration_seconds: 2400,
          pages_read: 30,
          created_at: '2026-11-29T10:00:00Z',
        },
        {
          id: 's3',
          user_id: 'u1',
          work_id: 'w2',
          book_id: 'b2',
          status: 'completed',
          started_at: '2026-11-30T10:00:00Z',
          reading_date: '2026-11-30',
          duration_seconds: 1200,
          pages_read: 15,
          created_at: '2026-11-30T10:00:00Z',
        },
      ];
      const shelves: ShelfItem[] = [
        { id: 'sh1', user_id: 'u1', book_id: 'b1', status: 'currently_reading', progress_pages: 55, created_at: '2026-11-28' },
        { id: 'sh2', user_id: 'u1', book_id: 'b2', status: 'read', progress_pages: 176, created_at: '2026-11-20' },
      ];

      const stats = computeReadingStatistics(sessions, shelves, new Date('2026-11-30T15:00:00Z'));
      expect(stats.totalReadingSeconds).toBe(5400);
      expect(stats.totalPagesRead).toBe(70);
      expect(stats.completedBooksCount).toBe(1);
      expect(stats.currentlyReadingCount).toBe(1);
      expect(stats.currentStreakDays).toBe(3);
      expect(stats.longestStreakDays).toBe(3);
      expect(stats.weeklyActivity[6].date).toBe('2026-11-30');
      expect(stats.weeklyActivity[6].minutes).toBe(20);
      expect(stats.weeklyActivity[6].pages).toBe(15);
    });
  });

  describe('5. Phase 4 Pending Migration Safety Verification', () => {
    it('defines single-open-session index, explicit RLS, and SECURITY INVOKER RPCs', () => {
      const sqlPath = path.resolve(
        process.cwd(),
        'supabase/pending/20261130000003_phase4_reading_sessions_and_progress.sql'
      );
      const sql = fs.readFileSync(sqlPath, 'utf8');
      expect(sql).toContain('uq_one_open_reading_session_per_user');
      expect(sql).toContain('Reading Sessions SELECT Policy');
      expect(sql).toContain('Annotations UPDATE Policy');
      expect(sql).toContain('SECURITY INVOKER');
      expect(sql).toContain("SET search_path = ''");
      expect(sql).toContain("'paused'");
      expect(sql).toContain('total_pages');
    });
  });
});
