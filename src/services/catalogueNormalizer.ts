// ==============================================================================
// DEAD POETS CLUB (DPC) — METADATA NORMALIZER & DEDUPLICATION ENGINE
// ==============================================================================

import {
  CanonicalAuthor,
  CanonicalWork,
  CanonicalEdition,
  DeduplicationMatch,
  OpenLibraryRawAuthor,
  OpenLibraryRawWork,
  OpenLibraryRawEdition,
} from '../types/ingestion';

// Common stop words and leading articles across literary languages
const LEADING_ARTICLES = [
  'the ', 'a ', 'an ',
  'le ', 'la ', 'les ', 'l\'',
  'der ', 'die ', 'das ', 'ein ', 'eine ',
  'el ', 'los ', 'las ', 'un ', 'una ',
  'il ', 'lo ', 'gli ', 'i ',
];

// Mapping from Open Library language keys / ISO 639-2 to canonical 2-letter codes
const LANGUAGE_MAP: Record<string, string> = {
  eng: 'en',
  en: 'en',
  fre: 'fr',
  fra: 'fr',
  fr: 'fr',
  ger: 'de',
  deu: 'de',
  de: 'de',
  spa: 'es',
  es: 'es',
  ita: 'it',
  it: 'it',
  rus: 'ru',
  ru: 'ru',
  lat: 'la',
  la: 'la',
  grc: 'grc',
  ell: 'el',
  el: 'el',
  jpn: 'ja',
  ja: 'ja',
  zho: 'zh',
  chi: 'zh',
  zh: 'zh',
  ara: 'ar',
  ar: 'ar',
  fas: 'fa',
  per: 'fa',
  fa: 'fa',
  por: 'pt',
  pt: 'pt',
  hin: 'hi',
  hi: 'hi',
};

// Curated keywords mapping to DPC's 16 canonical genres
const GENRE_KEYWORD_MAP: Array<{ genre: string; slug: string; keywords: string[] }> = [
  {
    genre: 'Dark Academia',
    slug: 'dark-academia',
    keywords: ['dark academia', 'oxford', 'cambridge', 'boarding school', 'classical studies', 'secret society', 'academic mystery'],
  },
  {
    genre: 'Gothic',
    slug: 'gothic',
    keywords: ['gothic', 'haunted', 'vampire', 'horror', 'frankenstein', 'dracula', 'castle', 'ghost stories'],
  },
  {
    genre: 'Poetry',
    slug: 'poetry',
    keywords: ['poetry', 'poems', 'verse', 'sonnets', 'elegies', 'ballads', 'lyric poetry', 'haiku'],
  },
  {
    genre: 'Philosophy',
    slug: 'philosophy',
    keywords: ['philosophy', 'existentialism', 'ethics', 'metaphysics', 'epistemology', 'stoicism', 'nietzsche'],
  },
  {
    genre: 'Classics',
    slug: 'classics',
    keywords: ['classic literature', 'classics', 'masterpiece', 'canonical', 'ancient greek', 'roman literature'],
  },
  {
    genre: 'Literary Fiction',
    slug: 'literary-fiction',
    keywords: ['literary fiction', 'modernism', 'stream of consciousness', 'contemporary fiction', 'psychological realism'],
  },
  {
    genre: 'Drama',
    slug: 'drama',
    keywords: ['drama', 'plays', 'theater', 'theatrical', 'tragedy', 'shakespeare', 'comedy'],
  },
  {
    genre: 'Psychological Thriller',
    slug: 'psychological-thriller',
    keywords: ['psychological thriller', 'psychological fiction', 'obsession', 'madness', 'unreliable narrator', 'suspense'],
  },
  {
    genre: 'Mystery',
    slug: 'mystery',
    keywords: ['mystery', 'detective', 'crime', 'murder mystery', 'investigation', 'whodunit', 'sherlock'],
  },
  {
    genre: 'Historical Fiction',
    slug: 'historical-fiction',
    keywords: ['historical fiction', 'victorian', 'regency', 'renaissance', 'middle ages', 'world war', '19th century'],
  },
  {
    genre: 'Coming of Age',
    slug: 'coming-of-age',
    keywords: ['coming of age', 'bildungsroman', 'youth', 'adolescence', 'school life', 'growing up'],
  },
  {
    genre: 'Romance',
    slug: 'romance',
    keywords: ['romance', 'love story', 'longing', 'romanticism', 'passion', 'courtship'],
  },
  {
    genre: 'Fantasy',
    slug: 'fantasy',
    keywords: ['fantasy', 'magic', 'mythology', 'folklore', 'fairytales', 'dragons', 'wizards', 'high fantasy'],
  },
  {
    genre: 'Science Fiction',
    slug: 'science-fiction',
    keywords: ['science fiction', 'sci-fi', 'space', 'time travel', 'dystopia', 'cyberpunk', 'futuristic'],
  },
  {
    genre: 'Speculative',
    slug: 'speculative',
    keywords: ['speculative fiction', 'utopia', 'alternate history', 'surrealism', 'magical realism', 'allegory'],
  },
  {
    genre: 'Art',
    slug: 'art',
    keywords: ['art', 'aesthetics', 'painting', 'sculpture', 'architecture', 'art history', 'visual arts'],
  },
];

// Month mapping for textual date parsing
const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function isValidDate(year: number, month: number, day: number): boolean {
  if (year < 1000 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export class CatalogueNormalizer {
  /**
   * Title Normalization
   * Cleans punctuation, strips subtitles if present, derives sortTitle and deduplication key.
   */
  public static normalizeTitle(rawTitle: string, rawSubtitle?: string): {
    title: string;
    subtitle?: string;
    sortTitle: string;
    normalizedKey: string;
  } {
    if (!rawTitle || typeof rawTitle !== 'string') {
      return {
        title: 'Untitled Volume',
        sortTitle: 'untitled volume',
        normalizedKey: 'untitled volume',
      };
    }

    // Unicode normalization (NFC)
    let clean = rawTitle.normalize('NFC').trim();
    let subtitle = rawSubtitle ? rawSubtitle.normalize('NFC').trim() : undefined;

    // Detect embedded subtitle via delimiters ": " or " - " if subtitle not provided separately
    if (!subtitle && (clean.includes(': ') || clean.includes(' - '))) {
      const parts = clean.includes(': ') ? clean.split(': ') : clean.split(' - ');
      if (parts.length >= 2 && parts[0].trim().length > 0) {
        clean = parts[0].trim();
        subtitle = parts.slice(1).join(' - ').trim();
      }
    }

    // Remove wrapping quotes or brackets
    clean = clean.replace(/^["'“‘\[(]+|["'”’\])]+$/g, '').trim();

    // Derive sort title by removing leading articles
    let sortTitle = clean.toLowerCase();
    for (const article of LEADING_ARTICLES) {
      if (sortTitle.startsWith(article)) {
        sortTitle = sortTitle.slice(article.length).trim();
        break;
      }
    }

    // Normalized comparison key for matching (alphanumeric only)
    const normalizedKey = clean
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      title: clean || 'Untitled Volume',
      subtitle: subtitle || undefined,
      sortTitle: sortTitle || clean.toLowerCase(),
      normalizedKey,
    };
  }

  /**
   * Author Name Normalization & Slug Generation
   */
  public static normalizeAuthorName(rawName: string): {
    displayName: string;
    sortName: string;
    slug: string;
  } {
    if (!rawName || typeof rawName !== 'string') {
      return {
        displayName: 'Unknown Author',
        sortName: 'Author, Unknown',
        slug: 'unknown-author',
      };
    }

    const clean = rawName.normalize('NFC').trim();

    // If already in "Last, First" format
    let displayName = clean;
    let sortName = clean;

    if (clean.includes(',')) {
      const parts = clean.split(',').map(p => p.trim());
      if (parts.length === 2) {
        displayName = `${parts[1]} ${parts[0]}`.trim();
        sortName = `${parts[0]}, ${parts[1]}`.trim();
      }
    } else {
      const tokens = clean.split(/\s+/).filter(Boolean);
      if (tokens.length > 1) {
        const lastName = tokens[tokens.length - 1];
        const firstNames = tokens.slice(0, tokens.length - 1).join(' ');
        sortName = `${lastName}, ${firstNames}`;
      } else {
        sortName = clean;
      }
    }

    // Slug generation: lowercase alphanumeric + hyphens
    const slug = clean
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // remove diacritics
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'author';

    return {
      displayName,
      sortName,
      slug,
    };
  }

  /**
   * ISBN Normalization and Conversion
   */
  public static normalizeIsbn(rawIsbn?: string): {
    clean?: string;
    type: 'isbn10' | 'isbn13' | 'invalid';
    isbn13?: string;
    isbn10?: string;
  } {
    if (!rawIsbn || typeof rawIsbn !== 'string') {
      return { type: 'invalid' };
    }

    // Strip hyphens, spaces, and punctuation
    const clean = rawIsbn.toUpperCase().replace(/[^0-9X]/g, '').trim();

    if (clean.length === 10) {
      if (!/^[0-9]{9}[0-9X]$/.test(clean)) return { clean, type: 'invalid' };

      let sum = 0;
      for (let i = 0; i < 9; i++) {
        sum += parseInt(clean[i], 10) * (10 - i);
      }
      const lastChar = clean[9];
      sum += lastChar === 'X' ? 10 : parseInt(lastChar, 10);

      const isValid = sum % 11 === 0;
      if (!isValid) return { clean, type: 'invalid' };

      // Convert ISBN-10 to ISBN-13
      const base12 = '978' + clean.slice(0, 9);
      let sum13 = 0;
      for (let i = 0; i < 12; i++) {
        sum13 += parseInt(base12[i], 10) * (i % 2 === 0 ? 1 : 3);
      }
      const checkDigit = (10 - (sum13 % 10)) % 10;
      const isbn13 = base12 + checkDigit.toString();

      return {
        clean,
        type: 'isbn10',
        isbn10: clean,
        isbn13,
      };
    }

    if (clean.length === 13) {
      if (!/^[0-9]{13}$/.test(clean)) return { clean, type: 'invalid' };

      // Validate ISBN-13 check digit
      let sum = 0;
      for (let i = 0; i < 12; i++) {
        sum += parseInt(clean[i], 10) * (i % 2 === 0 ? 1 : 3);
      }
      const checkDigit = (10 - (sum % 10)) % 10;
      const isValid = parseInt(clean[12], 10) === checkDigit;

      return {
        clean,
        type: isValid ? 'isbn13' : 'invalid',
        isbn13: clean,
      };
    }

    return { clean, type: 'invalid' };
  }

  /**
   * Language Normalization
   */
  public static normalizeLanguage(rawLang?: string | Array<{ key: string }>): string {
    if (!rawLang) return 'en';

    let code = '';
    if (Array.isArray(rawLang)) {
      if (rawLang.length === 0) return 'en';
      code = (rawLang[0]?.key || '').replace(/^\/languages\//, '').trim().toLowerCase();
    } else {
      code = String(rawLang).replace(/^\/languages\//, '').trim().toLowerCase();
    }

    return LANGUAGE_MAP[code] || 'en';
  }

  /**
   * Subject Normalization & Canonical Genre Classification
   */
  public static mapSubjectsToGenres(rawSubjects?: string[]): {
    normalizedSubjects: string[];
    mappedGenreSlugs: string[];
  } {
    if (!Array.isArray(rawSubjects) || rawSubjects.length === 0) {
      return {
        normalizedSubjects: [],
        mappedGenreSlugs: ['classics'], // default fallback for literary volumes
      };
    }

    // Filter noisy and internal subjects
    const cleanedSubjects = rawSubjects
      .map(s => String(s || '').trim())
      .filter(s => {
        if (!s || s.length < 2) return false;
        const low = s.toLowerCase();
        return (
          !low.startsWith('collectionid:') &&
          !low.startsWith('nyt:') &&
          !low.startsWith('protected:') &&
          !low.startsWith('source:') &&
          !low.includes('accessible book') &&
          !low.includes('protected daisy')
        );
      });

    const uniqueSubjects = Array.from(new Set(cleanedSubjects));

    // Match keywords against DPC genres
    const matchedSlugs = new Set<string>();
    const subjectsText = uniqueSubjects.join(' ').toLowerCase();

    for (const rule of GENRE_KEYWORD_MAP) {
      for (const kw of rule.keywords) {
        if (subjectsText.includes(kw)) {
          matchedSlugs.add(rule.slug);
          break;
        }
      }
    }

    // Default to 'classics' or 'literary-fiction' if no genre matched
    if (matchedSlugs.size === 0) {
      matchedSlugs.add('literary-fiction');
    }

    return {
      normalizedSubjects: uniqueSubjects.slice(0, 15),
      mappedGenreSlugs: Array.from(matchedSlugs).slice(0, 4),
    };
  }

  /**
   * Publication Year Extractor
   */
  public static parseFirstPublishedYear(rawDate?: string | number): number | undefined {
    if (typeof rawDate === 'number' && Number.isFinite(rawDate) && rawDate > -3000 && rawDate < 2100) {
      return rawDate;
    }
    if (!rawDate || typeof rawDate !== 'string') return undefined;

    // Match 3 or 4 digit years (e.g. 1818, 1922, 850)
    const match = rawDate.match(/\b([12][0-9]{3}|[1-9][0-9]{2})\b/);
    if (match) {
      const year = parseInt(match[1], 10);
      if (year >= -3000 && year <= 2100) {
        return year;
      }
    }
    return undefined;
  }

  /**
   * Publication Date Normalizer for PostgreSQL DATE columns (YYYY-MM-DD).
   *
   * Formats handled:
   * 1. Full ISO date string (YYYY-MM-DD) -> preserved if valid calendar date.
   * 2. Full ISO timestamp (YYYY-MM-DDTHH:mm:ss...) -> extract YYYY-MM-DD if valid calendar date.
   * 3. Year-Month (YYYY-MM or "Month YYYY", e.g. "2007-05", "May 2007") -> "YYYY-MM-01".
   * 4. Year-only ("2007", 2007, "[2007]", "c2007", "c. 2008") -> "YYYY-01-01" (convention for PostgreSQL DATE column).
   * 5. English textual dates (e.g. "October 14, 1999", "14 May 2007") -> "YYYY-MM-DD".
   * 6. Malformed, uncertain (e.g. "?", "circa", "undated", "unknown", "1800s"), ranges ("1999-2000"),
   *    seasons, or missing dates safely return null without inventing precision.
   */
  public static normalizePublicationDate(rawDate?: string | number | null): string | null {
    if (rawDate === null || rawDate === undefined) return null;

    if (typeof rawDate === 'number' && Number.isFinite(rawDate)) {
      if (rawDate >= 1000 && rawDate <= 2100) {
        return `${String(rawDate).padStart(4, '0')}-01-01`;
      }
      return null;
    }

    if (typeof rawDate !== 'string') return null;
    const str = rawDate.trim();
    if (!str) return null;

    // 1. Exact ISO date: YYYY-MM-DD
    const isoMatch = str.match(/^([12][0-9]{3})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/);
    if (isoMatch) {
      const y = parseInt(isoMatch[1], 10);
      const m = parseInt(isoMatch[2], 10);
      const d = parseInt(isoMatch[3], 10);
      return isValidDate(y, m, d) ? str : null;
    }

    // 2. Full ISO timestamp: YYYY-MM-DDTHH:mm:ss...
    const isoTsMatch = str.match(/^([12][0-9]{3})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T/);
    if (isoTsMatch) {
      const y = parseInt(isoTsMatch[1], 10);
      const m = parseInt(isoTsMatch[2], 10);
      const d = parseInt(isoTsMatch[3], 10);
      return isValidDate(y, m, d) ? `${isoTsMatch[1]}-${isoTsMatch[2]}-${isoTsMatch[3]}` : null;
    }

    // 3. Year-Month: YYYY-MM
    const ymMatch = str.match(/^([12][0-9]{3})-(0[1-9]|1[0-2])$/);
    if (ymMatch) {
      const y = parseInt(ymMatch[1], 10);
      const m = parseInt(ymMatch[2], 10);
      return isValidDate(y, m, 1) ? `${ymMatch[1]}-${ymMatch[2]}-01` : null;
    }

    // Reject explicit uncertainty indicators, multi-year ranges, seasons, and relative dates
    const lower = str.toLowerCase();
    if (
      lower.includes('?') ||
      lower.includes('circa') ||
      lower.includes('ca.') ||
      lower.includes('approx') ||
      lower.includes('about') ||
      lower.includes('undated') ||
      lower.includes('unknown') ||
      lower.includes('n.d.') ||
      lower.includes('century') ||
      /\b(spring|summer|autumn|fall|winter)\b/i.test(lower) ||
      /\b\d{4}s\b/.test(lower) ||
      /\b[12]\d{3}\s*[\/\-]\s*[12]?\d{2,4}\b/.test(lower)
    ) {
      return null;
    }

    // 4. Year only: e.g. '2007', '[2007]', 'c2007', 'c. 2007'
    const yearMatch = str.match(/^(?:c\.?\s*|©\s*|\[)?([12][0-9]{3})\]?$/i);
    if (yearMatch) {
      const y = parseInt(yearMatch[1], 10);
      return isValidDate(y, 1, 1) ? `${yearMatch[1]}-01-01` : null;
    }

    // 5. Textual dates
    const cleanText = str
      .replace(/[.,]/g, ' ')
      .replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    // Pattern A: Day Month Year (e.g. 14 May 2007, 14 October 1999)
    const dmyMatch = cleanText.match(/^(\d{1,2})\s+([a-zA-Z]+)\s+([12]\d{3})$/);
    if (dmyMatch) {
      const day = parseInt(dmyMatch[1], 10);
      const month = MONTH_MAP[dmyMatch[2].toLowerCase()];
      const year = parseInt(dmyMatch[3], 10);
      if (month && isValidDate(year, month, day)) {
        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }

    // Pattern B: Month Day Year (e.g. May 14 2007, October 14 1999)
    const mdyMatch = cleanText.match(/^([a-zA-Z]+)\s+(\d{1,2})\s+([12]\d{3})$/);
    if (mdyMatch) {
      const month = MONTH_MAP[mdyMatch[1].toLowerCase()];
      const day = parseInt(mdyMatch[2], 10);
      const year = parseInt(mdyMatch[3], 10);
      if (month && isValidDate(year, month, day)) {
        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }

    // Pattern C: Month Year (e.g. October 1999, May 2007)
    const myMatch = cleanText.match(/^([a-zA-Z]+)\s+([12]\d{3})$/);
    if (myMatch) {
      const month = MONTH_MAP[myMatch[1].toLowerCase()];
      const year = parseInt(myMatch[2], 10);
      if (month && isValidDate(year, month, 1)) {
        return `${year}-${String(month).padStart(2, '0')}-01`;
      }
    }

    // Pattern D: Year Month (e.g. 1999 October)
    const ymTextMatch = cleanText.match(/^([12]\d{3})\s+([a-zA-Z]+)$/);
    if (ymTextMatch) {
      const year = parseInt(ymTextMatch[1], 10);
      const month = MONTH_MAP[ymTextMatch[2].toLowerCase()];
      if (month && isValidDate(year, month, 1)) {
        return `${year}-${String(month).padStart(2, '0')}-01`;
      }
    }

    return null;
  }

  /**
   * Quality Score Calculator (0.0 to 1.0)
   */
  public static calculateQualityScore(work: Partial<CanonicalWork>): number {
    let score = 0;

    // Has Title: 0.20
    if (work.title && work.title !== 'Untitled Volume') score += 0.20;

    // Has Description: 0.20
    if (work.description && work.description.length > 50) {
      score += 0.20;
    } else if (work.description && work.description.length > 10) {
      score += 0.10;
    }

    // Has Publication Year: 0.15
    if (work.firstPublishedYear && work.firstPublishedYear > 0) score += 0.15;

    // Has Inscribed Authors: 0.20
    if (work.authors && work.authors.length > 0) score += 0.20;

    // Has Subjects: 0.15
    if (work.subjects && work.subjects.length > 0) score += 0.15;

    // Has Mapped Genres: 0.10
    if (work.mappedGenreSlugs && work.mappedGenreSlugs.length > 0) score += 0.10;

    return Math.min(1.0, Math.max(0.0, Math.round(score * 100) / 100));
  }

  /**
   * Deduplication Matching Engine
   * Strictly prioritizes exact identifiers, uses normalized title + author for high confidence,
   * and flags fuzzy matches without blind merging.
   */
  public static detectDuplicates(
    candidate: {
      openLibraryKey: string;
      title: string;
      author?: string;
      isbn10?: string;
      isbn13?: string;
    },
    existingRecords: Array<{
      id: string;
      openLibraryKey?: string;
      title: string;
      author?: string;
      isbns?: string[];
    }>
  ): DeduplicationMatch {
    const candidateNorm = this.normalizeTitle(candidate.title);
    const candidateAuthor = candidate.author?.toLowerCase().trim();
    let bestPossibleDuplicate: DeduplicationMatch | null = null;

    for (const record of existingRecords) {
      // 1. Exact Open Library Key Match
      if (
        record.openLibraryKey &&
        candidate.openLibraryKey &&
        record.openLibraryKey.replace(/^\/(works|books|authors)\//, '') ===
          candidate.openLibraryKey.replace(/^\/(works|books|authors)\//, '')
      ) {
        return {
          matchLevel: 'exact_external_id',
          matchedEntityId: record.id,
          confidence: 1.0,
          reason: `Exact Open Library external identifier match: ${candidate.openLibraryKey}`,
          candidateTitle: record.title,
          candidateAuthor: record.author,
        };
      }

      // 2. Exact ISBN Match (for editions)
      if (record.isbns && record.isbns.length > 0) {
        if (candidate.isbn13 && record.isbns.includes(candidate.isbn13)) {
          return {
            matchLevel: 'exact_isbn',
            matchedEntityId: record.id,
            confidence: 1.0,
            reason: `Exact ISBN-13 match: ${candidate.isbn13}`,
            candidateTitle: record.title,
            candidateAuthor: record.author,
          };
        }
        if (candidate.isbn10 && record.isbns.includes(candidate.isbn10)) {
          return {
            matchLevel: 'exact_isbn',
            matchedEntityId: record.id,
            confidence: 1.0,
            reason: `Exact ISBN-10 match: ${candidate.isbn10}`,
            candidateTitle: record.title,
            candidateAuthor: record.author,
          };
        }
      }

      // 3. High-Confidence Title + Author Match
      const recordNorm = this.normalizeTitle(record.title);
      const recordAuthor = record.author?.toLowerCase().trim();

      if (candidateNorm.normalizedKey === recordNorm.normalizedKey && candidateNorm.normalizedKey.length > 3) {
        if (candidateAuthor && recordAuthor && (candidateAuthor.includes(recordAuthor) || recordAuthor.includes(candidateAuthor))) {
          return {
            matchLevel: 'high_confidence_title_author',
            matchedEntityId: record.id,
            confidence: 0.95,
            reason: `Identical normalized title and author match: "${record.title}" by "${record.author}"`,
            candidateTitle: record.title,
            candidateAuthor: record.author,
          };
        }

        // Exact title without author match -> Possible duplicate
        return {
          matchLevel: 'possible_duplicate',
          matchedEntityId: record.id,
          confidence: 0.75,
          reason: `Identical normalized title with different or missing author: "${record.title}"`,
          candidateTitle: record.title,
          candidateAuthor: record.author,
        };
      }

      // 4. Fuzzy Similarity on Title (Trigram / Substring)
      if (candidateNorm.normalizedKey.length > 8 && recordNorm.normalizedKey.length > 8) {
        const similarity = this.calculateStringSimilarity(candidateNorm.normalizedKey, recordNorm.normalizedKey);
        if (similarity >= 0.88) {
          return {
            matchLevel: 'possible_duplicate',
            matchedEntityId: record.id,
            confidence: similarity,
            reason: `Fuzzy title match (${Math.round(similarity * 100)}% similarity): "${record.title}"`,
            candidateTitle: record.title,
            candidateAuthor: record.author,
          };
        }
      }
    }

    return {
      matchLevel: 'no_match',
      confidence: 0.0,
      reason: 'No duplicate candidate detected.',
    };
  }

  /**
   * Bi-gram / Dice-coefficient similarity calculator for fast string comparison
   */
  public static calculateStringSimilarity(str1: string, str2: string): number {
    if (str1 === str2) return 1.0;
    if (str1.length < 2 || str2.length < 2) return 0.0;

    const getBigrams = (str: string): Map<string, number> => {
      const map = new Map<string, number>();
      for (let i = 0; i < str.length - 1; i++) {
        const bigram = str.substring(i, i + 2);
        map.set(bigram, (map.get(bigram) || 0) + 1);
      }
      return map;
    };

    const bigrams1 = getBigrams(str1);
    const bigrams2 = getBigrams(str2);

    let intersection = 0;
    for (const [bigram, count1] of bigrams1.entries()) {
      if (bigrams2.has(bigram)) {
        intersection += Math.min(count1, bigrams2.get(bigram)!);
      }
    }

    const totalBigrams = str1.length - 1 + (str2.length - 1);
    return (2.0 * intersection) / totalBigrams;
  }
}

