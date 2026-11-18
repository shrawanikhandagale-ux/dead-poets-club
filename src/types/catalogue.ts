export interface ExternalBookAuthor {
  name: string;
  id?: string; // external author key or QID
  birthYear?: number;
  deathYear?: number;
}

export interface ExternalBookResult {
  sourceId: 'open_library' | 'gutenberg' | 'wikidata' | 'google_books';
  sourceName: string;
  sourceAttribution: string;
  workId: string; // e.g. "OL4321141W" or "pg_84"
  workKey: string; // e.g. "/works/OL4321141W" or "/gutenberg/84"
  title: string;
  subtitle?: string;
  authors: ExternalBookAuthor[];
  firstPublishYear?: number;
  isbn?: string[];
  primaryIsbn?: string;
  editionCount?: number;
  languages?: string[];
  subjects?: string[];
  coverId?: number;
  coverUrl?: string;
  openLibraryUrl?: string;
  sourceUrl?: string;
  downloadUrl?: string;
}

export interface ExternalSearchParams {
  query?: string;
  title?: string;
  author?: string;
  searchType?: 'all' | 'title' | 'author';
  page?: number;
  limit?: number;
}

export interface ExternalSearchResponse {
  query: string;
  totalFound: number;
  page: number;
  limit: number;
  totalPages: number;
  results: ExternalBookResult[];
}

