// ==============================================================================
// DEAD POETS CLUB (DPC) — INGESTION RELIABILITY ENGINE
// ==============================================================================

import { SupabaseClient } from '@supabase/supabase-js';
import { IngestionJobStatus, IngestionMetrics } from '../../src/types/ingestion';

export interface RetryOptions {
  maxRetries?: number;
  initialDelayMs?: number;
  backoffFactor?: number;
  maxDelayMs?: number;
  retryableStatuses?: number[];
  onRetry?: (error: any, attempt: number, delayMs: number) => void;
}

/**
 * Execute an async operation with exponential backoff retry for transient network/HTTP failures.
 */
export async function withRetry<T>(
  operation: () => Promise<T>,
  options: RetryOptions = {}
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3;
  let delay = options.initialDelayMs ?? 400;
  const backoffFactor = options.backoffFactor ?? 2;
  const maxDelay = options.maxDelayMs ?? 5000;
  const retryable = options.retryableStatuses ?? [429, 500, 502, 503, 504];

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (err: any) {
      const status = err.status || err.statusCode;
      const isStatusRetryable = status && retryable.includes(status);
      const isNetworkRetryable =
        err.code === 'ECONNRESET' ||
        err.code === 'ETIMEDOUT' ||
        err.code === 'UND_ERR_CONNECT_TIMEOUT' ||
        (typeof err.message === 'string' && (
          err.message.includes('fetch failed') ||
          err.message.includes('network timeout') ||
          err.message.includes('rate limit')
        ));

      if (attempt === maxRetries || (!isStatusRetryable && !isNetworkRetryable)) {
        throw err;
      }

      // Add small jitter to avoid thundering herd
      const jitter = Math.floor(Math.random() * 100);
      const waitTime = Math.min(maxDelay, delay + jitter);

      if (options.onRetry) {
        options.onRetry(err, attempt, waitTime);
      }

      await new Promise(resolve => setTimeout(resolve, waitTime));
      delay *= backoffFactor;
    }
  }

  throw new Error('Retry attempts exhausted');
}

/**
 * Token-bucket rate limiter for API requests.
 */
export class RateLimiter {
  private tokens: number;
  private readonly maxTokens: number;
  private readonly refillRatePerSecond: number;
  private lastRefillTimestamp: number;

  constructor(requestsPerMinute: number = 60) {
    this.maxTokens = Math.max(1, Math.floor(requestsPerMinute / 2));
    this.tokens = this.maxTokens;
    this.refillRatePerSecond = requestsPerMinute / 60;
    this.lastRefillTimestamp = Date.now();
  }

  public async acquire(): Promise<void> {
    this.refill();

    if (this.tokens >= 1) {
      this.tokens -= 1;
      return;
    }

    const tokensNeeded = 1 - this.tokens;
    const waitMs = Math.ceil((tokensNeeded / this.refillRatePerSecond) * 1000);
    await new Promise(resolve => setTimeout(resolve, waitMs));
    this.refill();
    this.tokens = Math.max(0, this.tokens - 1);
  }

  private refill(): void {
    const now = Date.now();
    const elapsedSec = (now - this.lastRefillTimestamp) / 1000;
    this.tokens = Math.min(this.maxTokens, this.tokens + elapsedSec * this.refillRatePerSecond);
    this.lastRefillTimestamp = now;
  }
}

/**
 * Persistent Ingestion Job Tracker & Checkpoint Manager
 */
export class IngestionJobTracker {
  private client: SupabaseClient | null = null;
  private jobId: string;
  private sourceId: string | null = null;
  private jobType: 'dump_file' | 'dump_stream' | 'api_batch' | 'targeted_seed';

  constructor(options: {
    client?: SupabaseClient | null;
    jobId: string;
    sourceId?: string | null;
    jobType?: 'dump_file' | 'dump_stream' | 'api_batch' | 'targeted_seed';
  }) {
    this.client = options.client || null;
    this.jobId = options.jobId;
    this.sourceId = options.sourceId || null;
    this.jobType = options.jobType || 'api_batch';
  }

  public async initializeJob(filterCriteria: Record<string, any> = {}): Promise<void> {
    if (!this.client) return;

    try {
      const payload: any = {
        id: this.jobId,
        job_type: this.jobType,
        entity_type: 'composite',
        status: 'running',
        started_at: new Date().toISOString(),
        filter_criteria: filterCriteria,
        records_read: 0,
        records_processed: 0,
        records_inserted: 0,
        records_updated: 0,
        records_skipped: 0,
        records_failed: 0,
        last_checkpoint_line: 0,
        updated_at: new Date().toISOString(),
      };

      if (this.sourceId) payload.source_id = this.sourceId;

      await this.client.from('ingestion_jobs').upsert(payload, { onConflict: 'id' });
    } catch (err) {
      console.warn('Initialize job warning:', err);
    }
  }

  public async saveCheckpoint(
    metrics: IngestionMetrics,
    status: IngestionJobStatus = 'running',
    errorSummary?: string
  ): Promise<void> {
    if (!this.client) return;

    try {
      const payload: any = {
        id: this.jobId,
        status,
        records_read: metrics.recordsRead,
        records_processed: metrics.recordsProcessed,
        records_inserted: metrics.recordsInserted,
        records_updated: metrics.recordsUpdated,
        records_skipped: metrics.recordsSkipped,
        records_failed: metrics.recordsFailed,
        last_checkpoint_line: metrics.checkpointLine,
        metrics: {
          duration_ms: metrics.durationMs,
          throughput_per_sec: metrics.throughputPerSec,
          duplicate_candidates: metrics.duplicateCandidates,
        },
        error_summary: errorSummary || null,
        updated_at: new Date().toISOString(),
        completed_at: status === 'completed' || status === 'failed' ? new Date().toISOString() : null,
      };

      if (this.sourceId) payload.source_id = this.sourceId;

      await this.client.from('ingestion_jobs').upsert(payload, { onConflict: 'id' });
    } catch (err) {
      console.warn('Save checkpoint warning:', err);
    }
  }

  public async logError(error: {
    sourceKey?: string;
    entityType?: string;
    errorCode?: string;
    errorMessage: string;
    rawData?: any;
    stackTrace?: string;
  }): Promise<void> {
    if (!this.client) return;

    try {
      await this.client.from('ingestion_errors').insert({
        job_id: this.jobId,
        source_key: error.sourceKey || null,
        entity_type: error.entityType || 'work',
        error_code: error.errorCode || 'INGESTION_ERROR',
        error_message: error.errorMessage,
        raw_data: error.rawData ? JSON.stringify(error.rawData).substring(0, 1500) : null,
        stack_trace: error.stackTrace ? error.stackTrace.substring(0, 2000) : null,
      });
    } catch (err) {
      console.warn('Log error warning:', err);
    }
  }
}

