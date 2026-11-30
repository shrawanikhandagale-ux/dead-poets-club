#!/usr/bin/env node
// ==============================================================================
// DEAD POETS CLUB (DPC) — OPEN LIBRARY BULK INGESTION CLI RUNNER
// ==============================================================================

import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { BulkIngestionWorker } from './ingestion/bulkIngestionWorker';
import { IngestionPersistenceService } from './ingestion/ingestionPersistence';
import { ApiBatchIngestor, IngestionSourceKey } from './ingestion/apiSourceAdapters';
import { IngestionFilterCriteria } from '../src/types/ingestion';

// Safely attempt to load local server env files if available (Node 20+)
try {
  if (typeof (process as any).loadEnvFile === 'function') {
    const candidates = ['.env.local', 'dpc/.env.local', '.env'];
    for (const file of candidates) {
      if (fs.existsSync(file)) {
        try {
          (process as any).loadEnvFile(file);
        } catch {}
      }
    }
  }
} catch {
  // Ignore env loading errors and fall back to process.env
}

// Simple argument parser
function parseArgs(): {
  file?: string;
  stream?: string;
  apiQuery?: string;
  sources?: IngestionSourceKey[];
  dryRun: boolean;
  batchSize: number;
  maxRecords?: number;
  resumeFrom: number;
  minYear?: number;
  maxYear?: number;
  requireCover: boolean;
  filterLiterary: boolean;
  supabaseUrl?: string;
} {
  const args = process.argv.slice(2);
  const options = {
    file: undefined as string | undefined,
    stream: undefined as string | undefined,
    apiQuery: undefined as string | undefined,
    sources: undefined as IngestionSourceKey[] | undefined,
    dryRun: false,
    batchSize: 50,
    maxRecords: undefined as number | undefined,
    resumeFrom: 0,
    minYear: undefined as number | undefined,
    maxYear: undefined as number | undefined,
    requireCover: false,
    filterLiterary: true,
    supabaseUrl: undefined as string | undefined,
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--service-key' || arg === '--key') {
      console.error('[SECURITY ERROR] Passing the service-role key via CLI arguments is strictly prohibited.');
      console.error('Set SUPABASE_SERVICE_ROLE_KEY in your environment or gitignored .env.local file.');
      process.exit(1);
    } else if (arg === '--file' && args[i + 1]) {
      options.file = args[++i];
    } else if (arg === '--stream' && args[i + 1]) {
      options.stream = args[++i];
    } else if (arg === '--api-query' && args[i + 1]) {
      options.apiQuery = args[++i];
    } else if (arg === '--sources' && args[i + 1]) {
      options.sources = args[++i].split(',').map(s => s.trim()) as IngestionSourceKey[];
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--batch-size' && args[i + 1]) {
      options.batchSize = parseInt(args[++i], 10) || 50;
    } else if (arg === '--max-records' && args[i + 1]) {
      options.maxRecords = parseInt(args[++i], 10);
    } else if (arg === '--resume-from' && args[i + 1]) {
      options.resumeFrom = parseInt(args[++i], 10) || 0;
    } else if (arg === '--min-year' && args[i + 1]) {
      options.minYear = parseInt(args[++i], 10);
    } else if (arg === '--max-year' && args[i + 1]) {
      options.maxYear = parseInt(args[++i], 10);
    } else if (arg === '--require-cover') {
      options.requireCover = true;
    } else if (arg === '--no-filter-literary') {
      options.filterLiterary = false;
    } else if (arg === '--url' && args[i + 1]) {
      options.supabaseUrl = args[++i];
    }
  }

  return options;
}

async function main() {
  const args = parseArgs();

  const supabaseUrl =
    args.supabaseUrl ||
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    'https://qdnleqyiymddxoesicvj.supabase.co';

  // Loaded strictly from process environment or ignored local env file
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env['SUPABASE_SERVICE_ROLE+KEY'];

  console.log('================================================================');
  console.log('       DEAD POETS CLUB — OPEN LIBRARY BULK INGESTION RUNNER     ');
  console.log('================================================================');
  console.log(` Target Host:  ${supabaseUrl}`);
  console.log(` Mode:         ${args.dryRun ? 'DRY RUN (Evaluation only)' : 'PERSISTENCE (Live Writes)'}`);
  console.log(` Auth Tier:    ${serviceKey ? 'service_role administrative (loaded securely from environment)' : 'Public anon / restricted'}`);
  console.log(` Batch Size:   ${args.batchSize}`);
  console.log(` Resume Line:  ${args.resumeFrom}`);
  if (args.file) console.log(` Dump File:    ${args.file}`);
  if (args.stream) console.log(` Stream URL:   ${args.stream}`);
  if (args.maxRecords) console.log(` Max Records:  ${args.maxRecords}`);
  console.log('----------------------------------------------------------------\n');

  // Guard: Do not attempt unprivileged live writes
  if (!args.dryRun && !serviceKey) {
    console.error('================================================================');
    console.error('[SECURITY GUARD] Administrative service-role key is required for live writes!');
    console.error('To preserve database security, the service-role key must NOT be stored');
    console.error('in frontend client code, browser bundles, or passed via CLI flags.');
    console.error('');
    console.error('Provide the key via one of the following secure server-side methods:');
    console.error('  1. Environment:    SUPABASE_SERVICE_ROLE_KEY=<KEY> npm run ingest');
    console.error('  2. Server .env:    Add SUPABASE_SERVICE_ROLE_KEY=<KEY> to gitignored .env.local');
    console.error('  3. Or test safely: Pass --dry-run for offline verification');
    console.error('================================================================\n');
    process.exit(1);
  }

  // Default to sample dump if no file/stream provided
  let filePath = args.file;
  if (!filePath && !args.stream) {
    filePath = path.resolve('scripts/fixtures/openlibrary_sample_dump.txt.gz');
    console.log(`[Info] No source specified. Using bundled Open Library sample: ${filePath}\n`);
  }

  const filterCriteria: IngestionFilterCriteria = {
    minYear: args.minYear,
    maxYear: args.maxYear,
    requireCover: args.requireCover,
    maxRecords: args.maxRecords,
    targetGenres: ['Classics', 'Dark Academia', 'Poetry', 'Philosophy', 'Gothic', 'Literary Fiction'],
    requiredSubjectKeywords: args.filterLiterary
      ? ['fiction', 'poetry', 'literature', 'drama', 'classics', 'gothic', 'philosophy', 'essays']
      : undefined,
  };

  const persistenceService = new IngestionPersistenceService({
    supabaseUrl,
    supabaseServiceKey: serviceKey,
    dryRun: args.dryRun,
  });

  if (args.apiQuery) {
    console.log(`[API Batch Mode] Query: "${args.apiQuery}" | Sources: ${(args.sources || ['open_library', 'google_books', 'gutenberg']).join(', ')}\n`);
    const ingestor = new ApiBatchIngestor(persistenceService, args.dryRun);
    const res = await ingestor.ingestQuery({
      query: args.apiQuery,
      sources: args.sources,
      limitPerSource: args.maxRecords || 20,
    });
    console.log('================================================================');
    console.log('                 API BATCH INGESTION COMPLETE                   ');
    console.log('================================================================');
    console.log(` Inserted Authors:  ${res.insertedAuthors}`);
    console.log(` Inserted Works:    ${res.insertedWorks}`);
    console.log(` Inserted Editions: ${res.insertedEditions}`);
    console.log(` Skipped (Dedupe):  ${res.skippedRecords}`);
    console.log(` Errors:            ${res.errors.length}`);
    console.log('================================================================\n');
    return;
  }

  const worker = new BulkIngestionWorker({
    sourceType: args.stream ? 'stream' : 'file',
    filePath,
    streamUrl: args.stream,
    batchSize: args.batchSize,
    dryRun: args.dryRun,
    resumeFromLine: args.resumeFrom,
    filterCriteria,
    persistenceService,
    onProgress: metrics => {
      process.stdout.write(
        `\r[Progress] Read: ${metrics.recordsRead} | Processed: ${metrics.recordsProcessed} | Inserted: ${metrics.recordsInserted} | Updated: ${metrics.recordsUpdated} | Skipped: ${metrics.recordsSkipped} | Speed: ${metrics.throughputPerSec} rec/s`
      );
    },
  });

  try {
    const startTime = Date.now();
    const result = await worker.execute();
    const totalElapsedSec = ((Date.now() - startTime) / 1000).toFixed(2);

    console.log('\n\n================================================================');
    console.log('                   INGESTION BATCH COMPLETE                     ');
    console.log('================================================================');
    console.log(` Status:               Completed Successfully`);
    console.log(` Execution Time:       ${totalElapsedSec}s`);
    console.log(` Records Read:         ${result.metrics.recordsRead}`);
    console.log(` Records Processed:    ${result.metrics.recordsProcessed}`);
    console.log(` Records Inserted:     ${result.metrics.recordsInserted}`);
    console.log(`   - Authors:          ${result.insertedAuthors}`);
    console.log(`   - Works:            ${result.insertedWorks}`);
    console.log(`   - Editions:         ${result.insertedEditions}`);
    console.log(` Records Updated:      ${result.metrics.recordsUpdated}`);
    console.log(` Records Skipped:      ${result.metrics.recordsSkipped}`);
    console.log(` Duplicate Candidates: ${result.duplicateCandidates.length}`);
    console.log(` Errors:               ${result.errors.length}`);
    console.log(` Final Throughput:     ${result.metrics.throughputPerSec} rec/sec`);
    console.log('================================================================\n');

    if (result.duplicateCandidates.length > 0) {
      console.log('Duplicate Candidates Flagged (Safe Deduplication):');
      result.duplicateCandidates.slice(0, 5).forEach((d, idx) => {
        console.log(`  [${idx + 1}] "${d.title}" -> ${d.reason} (Confidence: ${(d.confidence * 100).toFixed(1)}%)`);
      });
      console.log('');
    }

    if (result.errors.length > 0) {
      console.log('Errors Encountered:');
      result.errors.slice(0, 5).forEach((e, idx) => {
        console.log(`  [${idx + 1}] Key: ${e.sourceKey} -> ${e.message}`);
      });
      console.log('');
    }
  } catch (err: any) {
    console.error('\n\n[FATAL] Ingestion batch failed:', err);
    process.exit(1);
  }
}

main();
