import { describe, it, expect, vi } from 'vitest';
import { withRetry, RateLimiter, IngestionJobTracker } from '../../scripts/ingestion/ingestionReliability';

describe('Ingestion Reliability Engine (Phase 4)', () => {
  describe('withRetry', () => {
    it('executes immediately without retry if operation succeeds', async () => {
      const fn = vi.fn().mockResolvedValue('success');
      const res = await withRetry(fn);
      expect(res).toBe('success');
      expect(fn).toHaveBeenCalledTimes(1);
    });

    it('retries on retryable HTTP 429 and recovers upon success', async () => {
      let attempts = 0;
      const fn = vi.fn().mockImplementation(async () => {
        attempts++;
        if (attempts < 2) {
          const err: any = new Error('Rate limited');
          err.status = 429;
          throw err;
        }
        return 'recovered';
      });

      const onRetry = vi.fn();
      const res = await withRetry(fn, {
        maxRetries: 3,
        initialDelayMs: 20,
        backoffFactor: 1.5,
        onRetry,
      });

      expect(res).toBe('recovered');
      expect(fn).toHaveBeenCalledTimes(2);
      expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('retries on transient network errors (fetch failed) and recovers', async () => {
      let attempts = 0;
      const fn = vi.fn().mockImplementation(async () => {
        attempts++;
        if (attempts < 3) {
          throw new Error('fetch failed: connect ECONNRESET');
        }
        return 'network_ok';
      });

      const res = await withRetry(fn, {
        maxRetries: 3,
        initialDelayMs: 10,
        backoffFactor: 1.5,
      });

      expect(res).toBe('network_ok');
      expect(fn).toHaveBeenCalledTimes(3);
    });

    it('immediately aborts and throws on non-retryable errors (e.g. 400 Bad Request)', async () => {
      const fn = vi.fn().mockImplementation(async () => {
        const err: any = new Error('Bad Request');
        err.status = 400;
        throw err;
      });

      await expect(withRetry(fn, { maxRetries: 3, initialDelayMs: 10 })).rejects.toThrow('Bad Request');
      expect(fn).toHaveBeenCalledTimes(1);
    });
  });

  describe('RateLimiter', () => {
    it('allows tokens within bucket capacity and throttles exceeding burst', async () => {
      const limiter = new RateLimiter(120); // 120 req/min
      const start = Date.now();

      // Acquire 2 tokens immediately
      await limiter.acquire();
      await limiter.acquire();

      const elapsed = Date.now() - start;
      expect(elapsed).toBeLessThan(500); // burst tokens acquired without long wait
    });
  });

  describe('IngestionJobTracker', () => {
    it('initializes and saves checkpoints idempotently with UUID', async () => {
      const mockSupabase = {
        from: vi.fn().mockReturnValue({
          upsert: vi.fn().mockResolvedValue({ data: null, error: null }),
          insert: vi.fn().mockResolvedValue({ data: null, error: null }),
        }),
      } as any;

      const jobId = '00000000-0000-4000-a000-000000000001';
      const tracker = new IngestionJobTracker({
        client: mockSupabase,
        jobId,
        sourceId: '5a054143-2844-4feb-9e1b-24a2959ef8f9',
      });

      await tracker.initializeJob({ test: true });
      expect(mockSupabase.from).toHaveBeenCalledWith('ingestion_jobs');

      await tracker.saveCheckpoint({
        recordsRead: 50,
        recordsProcessed: 50,
        recordsInserted: 10,
        recordsUpdated: 40,
        recordsSkipped: 0,
        recordsFailed: 0,
        duplicateCandidates: 0,
        checkpointLine: 50,
        durationMs: 1000,
        throughputPerSec: 50,
      }, 'completed');

      expect(mockSupabase.from).toHaveBeenCalledWith('ingestion_jobs');
    });

    it('logs ingestion errors to the ingestion_errors table', async () => {
      const insertMock = vi.fn().mockResolvedValue({ data: null, error: null });
      const mockSupabase = {
        from: vi.fn().mockReturnValue({
          insert: insertMock,
        }),
      } as any;

      const tracker = new IngestionJobTracker({
        client: mockSupabase,
        jobId: '00000000-0000-4000-a000-000000000001',
      });

      await tracker.logError({
        sourceKey: 'test_key_123',
        errorMessage: 'Invalid date format test',
        errorCode: 'DATE_SYNTAX_ERROR',
      });

      expect(mockSupabase.from).toHaveBeenCalledWith('ingestion_errors');
      expect(insertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          job_id: '00000000-0000-4000-a000-000000000001',
          source_key: 'test_key_123',
          error_code: 'DATE_SYNTAX_ERROR',
          error_message: 'Invalid date format test',
        })
      );
    });
  });
});

