import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';
import { BulkIngestionWorker } from '../../scripts/ingestion/bulkIngestionWorker';
import { IngestionPersistenceService } from '../../scripts/ingestion/ingestionPersistence';

describe('BulkIngestionWorker - Milestone 01', () => {
  const sampleDumpGzPath = path.resolve('scripts/fixtures/openlibrary_sample_dump.txt.gz');
  const sampleDumpTxtPath = path.resolve('scripts/fixtures/openlibrary_sample_dump.txt');

  describe('parseDumpLine', () => {
    const worker = new BulkIngestionWorker({
      sourceType: 'file',
      filePath: sampleDumpTxtPath,
      dryRun: true,
    });

    it('parses a valid tab-separated Open Library dump line', () => {
      const line = '/type/work\t/works/OL45804W\t1\t2026-01-01T00:00:00Z\t{"title": "The Metamorphosis"}';
      const parsed = worker.parseDumpLine(line);

      expect(parsed).not.toBeNull();
      expect(parsed?.type).toBe('/type/work');
      expect(parsed?.key).toBe('/works/OL45804W');
      expect(parsed?.json.title).toBe('The Metamorphosis');
    });

    it('rejects corrupted or incomplete dump lines gracefully', () => {
      expect(worker.parseDumpLine('')).toBeNull();
      expect(worker.parseDumpLine('single_token')).toBeNull();
      expect(worker.parseDumpLine('/type/work\t/works/OL1\t1\t2026\t{not-json}')).toBeNull();
    });
  });

  describe('passesLiteraryFilter', () => {
    const worker = new BulkIngestionWorker({
      sourceType: 'file',
      filePath: sampleDumpTxtPath,
      dryRun: true,
      filterCriteria: {
        minYear: 1800,
        maxYear: 2026,
        excludedSubjectKeywords: ['accounting', 'taxation', 'manuals', 'textbooks'],
      },
    });

    it('accepts literary classics and poetry', () => {
      const literaryWork = {
        key: '/works/OL1',
        title: 'The Trial',
        subjects: ['Existentialism', 'Dark Academia', 'Fiction'],
        first_publish_date: '1925',
      };
      expect(worker.passesLiteraryFilter(literaryWork)).toBe(true);
    });

    it('rejects works matching excluded keywords such as accounting or textbooks', () => {
      const nonLiteraryWork = {
        key: '/works/OL2',
        title: 'Accounting Principles & Corporate Taxation 101',
        subjects: ['Accounting', 'Taxation', 'Manuals'],
        first_publish_date: '2015',
      };
      expect(worker.passesLiteraryFilter(nonLiteraryWork)).toBe(false);
    });

    it('rejects works outside the specified year range', () => {
      const ancientWork = {
        key: '/works/OL3',
        title: 'Epic of Gilgamesh',
        subjects: ['Poetry', 'Mythology'],
        first_publish_date: '1200', // prior to minYear 1800
      };
      expect(worker.passesLiteraryFilter(ancientWork)).toBe(false);
    });
  });

  describe('Streaming Dump Execution & Checkpointing', () => {
    it('processes gzipped dump file line-by-line in dry-run mode and calculates metrics', async () => {
      const progressUpdates: any[] = [];
      const worker = new BulkIngestionWorker({
        sourceType: 'file',
        filePath: sampleDumpGzPath,
        batchSize: 5,
        dryRun: true,
        onProgress: m => progressUpdates.push({ ...m }),
      });

      const result = await worker.execute();


      expect(result.metrics.recordsRead).toBeGreaterThanOrEqual(18);
      expect(result.metrics.recordsProcessed).toBeGreaterThanOrEqual(18);
      expect(result.insertedAuthors).toBe(5);
      expect(result.insertedWorks).toBe(8); // 8 literary works pass filter; 1 accounting textbook skipped
      expect(result.insertedEditions).toBe(3); // 3 new editions
      expect(result.updatedEditions).toBe(2); // 2 editions (Crime & Punishment, Metamorphosis) matched existing canonical seed ISBNs
      expect(result.skippedRecords).toBe(1); // 1 non-literary textbook skipped by filter
      expect(result.errors).toHaveLength(0);
      expect(progressUpdates.length).toBeGreaterThan(0);
    });

    it('resumes from a checkpoint line without reprocessing skipped records', async () => {
      // Run from line 10 onwards
      const persistence = new IngestionPersistenceService({ dryRun: true });
      const worker = new BulkIngestionWorker({
        sourceType: 'file',
        filePath: sampleDumpTxtPath,
        batchSize: 5,
        resumeFromLine: 10,
        dryRun: true,
        persistenceService: persistence,
      });

      const result = await worker.execute();


      // Total records read includes all lines in the file, but processed only lines > 10
      expect(result.metrics.recordsRead).toBeGreaterThanOrEqual(18);
      expect(result.metrics.recordsProcessed).toBeLessThan(12);
    });

    it('idempotently avoids duplicating existing works on rerun', async () => {
      const persistence = new IngestionPersistenceService({ dryRun: true });

      const worker1 = new BulkIngestionWorker({
        sourceType: 'file',
        filePath: sampleDumpTxtPath,
        batchSize: 50,
        dryRun: true,
        persistenceService: persistence,
      });

      const res1 = await worker1.execute();
      expect(res1.insertedWorks).toBe(8);

      // Re-run the exact same dump using the same persistence instance
      const worker2 = new BulkIngestionWorker({
        sourceType: 'file',
        filePath: sampleDumpTxtPath,
        batchSize: 50,
        dryRun: true,
        persistenceService: persistence,
      });

      const res2 = await worker2.execute();
      // On re-run, no new works are inserted; all 8 are matched and updated
      expect(res2.insertedWorks).toBe(0);
      expect(res2.updatedWorks).toBe(8);
      expect(res2.metrics.recordsInserted).toBe(0);
    });
  });
});
