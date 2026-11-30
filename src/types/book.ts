export type ShelfStatus = 'want_to_read' | 'currently_reading' | 'paused' | 'read' | 'abandoned';

export interface Book {
  id: string;
  title: string;
  subtitle?: string;
  author: string;
  author_id?: string;
  description: string;
  cover_url: string;
  publication_year: number;
  publisher?: string;
  isbn?: string;
  language?: string;
  genres: string[];
  rating_avg: number;
  rating_count: number;
  pages: number;
  quote?: {
    text: string;
    speaker?: string;
  };
  featured?: boolean;
  homepage_collections?: string[];
}

export interface ShelfItem {
  id: string;
  user_id: string;
  book_id: string;
  work_id?: string;
  edition_id?: string;
  status: ShelfStatus;
  started_at?: string;
  finished_at?: string;
  progress_pages?: number;
  total_pages?: number;
  created_at: string;
}

export interface Review {
  id: string;
  book_id: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string;
  rating: number; // 1-5
  headline: string;
  body: string;
  quote?: string;
  mood_tags: string[];
  is_spoiler: boolean;
  mode: 'shelf' | 'margins';
  created_at: string;
  likes_count: number;
}

// 9A. Community Letters from the Margins
export interface CommunityLetter {
  id: string;
  author_name: string;
  author_handle?: string;
  avatar_color?: string;
  is_anonymous: boolean;
  book_id?: string;
  book_title?: string;
  quote_or_page?: string;
  content: string;
  created_at: string;
  likes_count: number;
  liked_by_user?: boolean;
  replies?: Array<{
    id: string;
    author_name: string;
    content: string;
    created_at: string;
  }>;
}

// 9B. Dear Marginalia Daily Prompt & Responses
export interface MarginaliaPrompt {
  id: string;
  issue_number: number;
  date_string: string;
  prompt_text: string;
  editorial_note?: string;
  suggested_book_id?: string;
}

export interface MarginaliaResponse {
  id: string;
  prompt_id: string;
  user_id: string;
  username: string;
  display_name: string;
  content: string;
  is_private: boolean;
  book_id?: string;
  book_title?: string;
  created_at: string;
  likes_count: number;
  liked_by_user?: boolean;
}

// 9C. Leave This Book for Someone (Recommendation)
export interface BookRecommendation {
  id: string;
  token: string;
  book_id: string;
  sender_name?: string;
  is_anonymous: boolean;
  message: string;
  created_at: string;
  views_count?: number;
}

// 10. Private User-Created Annotations (Bookmarks, Highlights & Notes)
export type AnnotationType = 'bookmark' | 'highlight' | 'note';

export interface UserAnnotation {
  id: string;
  user_id?: string;
  work_id?: string;
  book_id: string;
  book_title: string;
  annotation_type?: AnnotationType;
  passage?: string;
  note: string;
  page_number?: number;
  location_label?: string;
  created_at: string;
  updated_at?: string;
}

// 11. Reading Sessions & Progress Statistics
export type ReadingSessionStatus = 'active' | 'paused' | 'completed' | 'discarded';

export interface ReadingSession {
  id: string;
  user_id: string;
  work_id: string;
  book_id: string;
  book_title?: string;
  edition_id?: string;
  status: ReadingSessionStatus;
  started_at: string;
  last_resumed_at?: string | null;
  paused_at?: string | null;
  ended_at?: string | null;
  reading_date: string;
  duration_seconds: number;
  pages_start?: number | null;
  pages_end?: number | null;
  pages_read: number;
  session_note?: string | null;
  created_at: string;
}

export interface DailyReadingActivity {
  date: string;
  minutes: number;
  pages: number;
  sessions: number;
}

export interface ReadingStatistics {
  totalReadingSeconds: number;
  totalSessionsCount: number;
  completedBooksCount: number;
  currentlyReadingCount: number;
  pausedCount: number;
  totalPagesRead: number;
  currentStreakDays: number;
  longestStreakDays: number;
  weeklyActivity: DailyReadingActivity[];
  monthlyActivity: DailyReadingActivity[];
}

