import { Book } from './book';

export interface AuthorRecord {
  id: string;
  slug: string;
  displayName: string;
  sortName: string;
  nationality?: string;
  birthYear?: number;
  deathYear?: number;
  biography: string;
  portraitUrl?: string;
}

export interface AuthorQuote {
  id: string;
  workId?: string;
  workTitle?: string;
  authorId?: string;
  quoteText: string;
  speaker?: string;
  sourceAttribution: string;
}

export interface AuthorFlashcard {
  id: string;
  userId: string;
  workId?: string;
  workTitle?: string;
  frontPrompt: string;
  backNote: string;
  tags: string[];
  isPublic: boolean;
}

export interface AuthorProfileBundle {
  author: AuthorRecord;
  works: Book[];
  quotes: AuthorQuote[];
  flashcards: AuthorFlashcard[];
}
