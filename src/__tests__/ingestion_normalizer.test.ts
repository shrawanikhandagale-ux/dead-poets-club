import { describe, it, expect } from 'vitest';
import { CatalogueNormalizer } from '../services/catalogueNormalizer';

describe('CatalogueNormalizer - Milestone 01', () => {
  describe('normalizeTitle', () => {
    it('cleans leading/trailing punctuation and trims whitespace', () => {
      const res = CatalogueNormalizer.normalizeTitle('  “The Metamorphosis”  ');
      expect(res.title).toBe('The Metamorphosis');
      expect(res.sortTitle).toBe('metamorphosis');
      expect(res.normalizedKey).toBe('the metamorphosis');
    });

    it('separates subtitle when delimited by colon or dash', () => {
      const res1 = CatalogueNormalizer.normalizeTitle('Frankenstein: The Modern Prometheus');
      expect(res1.title).toBe('Frankenstein');
      expect(res1.subtitle).toBe('The Modern Prometheus');

      const res2 = CatalogueNormalizer.normalizeTitle('The Trial - Der Process');
      expect(res2.title).toBe('The Trial');
      expect(res2.subtitle).toBe('Der Process');
    });

    it('derives accurate sortTitle by stripping multilingual leading articles', () => {
      expect(CatalogueNormalizer.normalizeTitle('The Picture of Dorian Gray').sortTitle).toBe('picture of dorian gray');
      expect(CatalogueNormalizer.normalizeTitle('A Room of One\'s Own').sortTitle).toBe('room of one\'s own');
      expect(CatalogueNormalizer.normalizeTitle('L\'Étranger').sortTitle).toBe('étranger');
      expect(CatalogueNormalizer.normalizeTitle('Die Verwandlung').sortTitle).toBe('verwandlung');
      expect(CatalogueNormalizer.normalizeTitle('El Aleph').sortTitle).toBe('aleph');
    });

    it('handles blank or missing titles safely', () => {
      const res = CatalogueNormalizer.normalizeTitle('');
      expect(res.title).toBe('Untitled Volume');
      expect(res.sortTitle).toBe('untitled volume');
    });
  });

  describe('normalizeAuthorName', () => {
    it('normalizes First Last format and produces sortName and clean slug', () => {
      const res = CatalogueNormalizer.normalizeAuthorName('Virginia Woolf');
      expect(res.displayName).toBe('Virginia Woolf');
      expect(res.sortName).toBe('Woolf, Virginia');
      expect(res.slug).toBe('virginia-woolf');
    });

    it('normalizes Last, First format correctly', () => {
      const res = CatalogueNormalizer.normalizeAuthorName('Kafka, Franz');
      expect(res.displayName).toBe('Franz Kafka');
      expect(res.sortName).toBe('Kafka, Franz');
      expect(res.slug).toBe('kafka-franz');
    });

    it('strips accents and special characters when generating slugs', () => {
      const res = CatalogueNormalizer.normalizeAuthorName('Emily Brontë');
      expect(res.slug).toBe('emily-bronte');
    });
  });

  describe('normalizeIsbn', () => {
    it('validates and formats valid ISBN-10 and converts to ISBN-13', () => {
      const res = CatalogueNormalizer.normalizeIsbn('0-14-044913-2');
      expect(res.type).toBe('isbn10');
      expect(res.isbn10).toBe('0140449132');
      expect(res.isbn13).toBe('9780140449136');
    });

    it('validates clean valid ISBN-13', () => {
      const res = CatalogueNormalizer.normalizeIsbn('978-0-8052-1040-8');
      expect(res.type).toBe('isbn13');
      expect(res.isbn13).toBe('9780805210408');
    });

    it('rejects invalid or corrupted ISBNs', () => {
      expect(CatalogueNormalizer.normalizeIsbn('12345').type).toBe('invalid');
      expect(CatalogueNormalizer.normalizeIsbn('0143105249').type).toBe('invalid'); // bad check digit
    });
  });

  describe('normalizeLanguage', () => {
    it('maps ISO 639-2 codes to ISO 639-1', () => {
      expect(CatalogueNormalizer.normalizeLanguage('eng')).toBe('en');
      expect(CatalogueNormalizer.normalizeLanguage('/languages/fre')).toBe('fr');
      expect(CatalogueNormalizer.normalizeLanguage([{ key: '/languages/ger' }])).toBe('de');
      expect(CatalogueNormalizer.normalizeLanguage([{ key: '/languages/rus' }])).toBe('ru');
    });

    it('defaults to en when missing', () => {
      expect(CatalogueNormalizer.normalizeLanguage(undefined)).toBe('en');
      expect(CatalogueNormalizer.normalizeLanguage([])).toBe('en');
    });
  });

  describe('mapSubjectsToGenres', () => {
    it('filters noisy internal tags and classifies into DPC canonical genres', () => {
      const raw = [
        'collectionid:scandocs',
        'Gothic fiction',
        'nyt:bestseller',
        'Horror',
        'Haunted houses',
        'protected:daisy',
      ];
      const res = CatalogueNormalizer.mapSubjectsToGenres(raw);

      expect(res.normalizedSubjects).toContain('Gothic fiction');
      expect(res.normalizedSubjects).toContain('Horror');
      expect(res.normalizedSubjects).not.toContain('collectionid:scandocs');
      expect(res.normalizedSubjects).not.toContain('nyt:bestseller');

      expect(res.mappedGenreSlugs).toContain('gothic');
    });

    it('maps multiple genres accurately from literary subjects', () => {
      const res = CatalogueNormalizer.mapSubjectsToGenres([
        'Dark Academia',
        'Classical studies',
        'Psychological thriller',
      ]);
      expect(res.mappedGenreSlugs).toContain('dark-academia');
      expect(res.mappedGenreSlugs).toContain('psychological-thriller');
    });
  });

  describe('detectDuplicates', () => {
    const existingCatalogue = [
      {
        id: 'work-1',
        title: 'The Secret History',
        author: 'Donna Tartt',
        openLibraryKey: 'OL12345W',
        isbns: ['9780140167771'],
      },
      {
        id: 'work-2',
        title: 'Dead Poets Society',
        author: 'N.H. Kleinbaum',
        openLibraryKey: 'OL67890W',
      },
    ];

    it('detects exact Open Library key match', () => {
      const match = CatalogueNormalizer.detectDuplicates(
        {
          openLibraryKey: '/works/OL12345W',
          title: 'A Different Title',
        },
        existingCatalogue
      );
      expect(match.matchLevel).toBe('exact_external_id');
      expect(match.matchedEntityId).toBe('work-1');
      expect(match.confidence).toBe(1.0);
    });

    it('detects exact ISBN match', () => {
      const match = CatalogueNormalizer.detectDuplicates(
        {
          openLibraryKey: 'OL99999W',
          title: 'Some Work',
          isbn13: '9780140167771',
        },
        existingCatalogue
      );
      expect(match.matchLevel).toBe('exact_isbn');
      expect(match.matchedEntityId).toBe('work-1');
      expect(match.confidence).toBe(1.0);
    });

    it('detects high-confidence title + author match', () => {
      const match = CatalogueNormalizer.detectDuplicates(
        {
          openLibraryKey: 'OL88888W',
          title: 'The Secret History',
          author: 'Donna Tartt',
        },
        existingCatalogue
      );
      expect(match.matchLevel).toBe('high_confidence_title_author');
      expect(match.matchedEntityId).toBe('work-1');
      expect(match.confidence).toBe(0.95);
    });

    it('flags possible duplicate when title matches but author differs', () => {
      const match = CatalogueNormalizer.detectDuplicates(
        {
          openLibraryKey: 'OL77777W',
          title: 'The Secret History',
          author: 'Procopius of Caesarea',
        },
        existingCatalogue
      );
      expect(match.matchLevel).toBe('possible_duplicate');
      expect(match.matchedEntityId).toBe('work-1');
      expect(match.confidence).toBe(0.75);
    });

    it('returns no_match when records are completely distinct', () => {
      const match = CatalogueNormalizer.detectDuplicates(
        {
          openLibraryKey: 'OL55555W',
          title: 'The Metamorphosis',
          author: 'Franz Kafka',
        },
        existingCatalogue
      );
      expect(match.matchLevel).toBe('no_match');
      expect(match.matchedEntityId).toBeUndefined();
    });
  });

  describe('normalizePublicationDate', () => {
    it('normalizes year-only values to YYYY-01-01', () => {
      expect(CatalogueNormalizer.normalizePublicationDate('2007')).toBe('2007-01-01');
      expect(CatalogueNormalizer.normalizePublicationDate('1999')).toBe('1999-01-01');
      expect(CatalogueNormalizer.normalizePublicationDate('2008')).toBe('2008-01-01');
      expect(CatalogueNormalizer.normalizePublicationDate(2007)).toBe('2007-01-01');
      expect(CatalogueNormalizer.normalizePublicationDate('[2007]')).toBe('2007-01-01');
      expect(CatalogueNormalizer.normalizePublicationDate('c1999')).toBe('1999-01-01');
      expect(CatalogueNormalizer.normalizePublicationDate('c. 2008')).toBe('2008-01-01');
      expect(CatalogueNormalizer.normalizePublicationDate('© 1984')).toBe('1984-01-01');
    });

    it('preserves full valid ISO dates and timestamps', () => {
      expect(CatalogueNormalizer.normalizePublicationDate('2007-05-14')).toBe('2007-05-14');
      expect(CatalogueNormalizer.normalizePublicationDate('1999-10-01')).toBe('1999-10-01');
      expect(CatalogueNormalizer.normalizePublicationDate('2007-05-14T12:00:00Z')).toBe('2007-05-14');
      expect(CatalogueNormalizer.normalizePublicationDate('2024-02-29')).toBe('2024-02-29'); // valid leap year
    });

    it('normalizes textual full dates to YYYY-MM-DD', () => {
      expect(CatalogueNormalizer.normalizePublicationDate('May 14, 2007')).toBe('2007-05-14');
      expect(CatalogueNormalizer.normalizePublicationDate('14 May 2007')).toBe('2007-05-14');
      expect(CatalogueNormalizer.normalizePublicationDate('October 14th, 1999')).toBe('1999-10-14');
      expect(CatalogueNormalizer.normalizePublicationDate('14th October 1999')).toBe('1999-10-14');
    });

    it('normalizes year-month values to YYYY-MM-01', () => {
      expect(CatalogueNormalizer.normalizePublicationDate('2007-05')).toBe('2007-05-01');
      expect(CatalogueNormalizer.normalizePublicationDate('October 1999')).toBe('1999-10-01');
      expect(CatalogueNormalizer.normalizePublicationDate('Oct. 1999')).toBe('1999-10-01');
      expect(CatalogueNormalizer.normalizePublicationDate('1999 October')).toBe('1999-10-01');
    });

    it('rejects calendar-invalid or malformed dates as null', () => {
      expect(CatalogueNormalizer.normalizePublicationDate('2025-02-31')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('2023-02-29')).toBeNull(); // non-leap year
      expect(CatalogueNormalizer.normalizePublicationDate('not-a-date')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('35 May 2007')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('   ')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate(999)).toBeNull(); // out of range
      expect(CatalogueNormalizer.normalizePublicationDate(3000)).toBeNull(); // out of range
    });

    it('handles uncertain, decade, range, or vague dates safely as null without inventing precision', () => {
      expect(CatalogueNormalizer.normalizePublicationDate('1999?')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('circa 1800s')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('1800s')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('ca. 1920')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('approx. 1950')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('undated')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('unknown')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('n.d.')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('Spring 2005')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('1999-2000')).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate('1999/2000')).toBeNull();
    });

    it('handles null and undefined safely as null', () => {
      expect(CatalogueNormalizer.normalizePublicationDate(null)).toBeNull();
      expect(CatalogueNormalizer.normalizePublicationDate(undefined)).toBeNull();
    });
  });
});
