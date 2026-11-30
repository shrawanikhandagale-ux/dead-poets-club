import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { safeStorage, isUuid } from '../lib/safeStorage';
import { ContentReshare } from '../types/profile';

const LOCAL_RESHARES_KEY = 'dpc_content_reshares';

class ReshareService {
  private mapRow(row: any): ContentReshare {
    const isQuote = row.content_type === 'quote';
    const liveQuote = row.quote;
    const liveFc = row.flashcard;

    if (isQuote && liveQuote) {
      return {
        id: row.id,
        user_id: row.user_id,
        content_type: 'quote',
        quote_id: row.quote_id,
        commentary: row.commentary ?? null,
        text: liveQuote.quote_text || row.snapshot_text,
        author_name: liveQuote.authors?.display_name || row.snapshot_author_name || null,
        author_slug: liveQuote.authors?.slug || null,
        work_title: liveQuote.works?.title || row.snapshot_work_title || null,
        work_id: liveQuote.works?.legacy_code || liveQuote.work_id || null,
        attribution: liveQuote.source_attribution || row.snapshot_attribution || null,
        source_removed: false,
        created_at: row.created_at,
      };
    }

    if (!isQuote && liveFc) {
      return {
        id: row.id,
        user_id: row.user_id,
        content_type: 'flashcard',
        flashcard_id: row.flashcard_id,
        commentary: row.commentary ?? null,
        text: liveFc.front_prompt || row.snapshot_text,
        author_name: row.snapshot_author_name || null,
        work_title: liveFc.works?.title || row.snapshot_work_title || null,
        work_id: liveFc.works?.legacy_code || liveFc.work_id || null,
        attribution: liveFc.back_note || row.snapshot_attribution || null,
        source_removed: false,
        created_at: row.created_at,
      };
    }

    // Fallback to preserved attribution snapshot if original source was removed or made private
    return {
      id: row.id,
      user_id: row.user_id,
      content_type: row.content_type,
      quote_id: row.quote_id ?? null,
      flashcard_id: row.flashcard_id ?? null,
      commentary: row.commentary ?? null,
      text: row.snapshot_text,
      author_name: row.snapshot_author_name ?? null,
      work_title: row.snapshot_work_title ?? null,
      attribution: row.snapshot_attribution ?? null,
      source_removed: true,
      created_at: row.created_at,
    };
  }

  public async getUserReshares(userId: string): Promise<ContentReshare[]> {
    if (!userId) return [];

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase
        .from('content_reshares')
        .select(
          `
          id, user_id, content_type, quote_id, flashcard_id, commentary,
          snapshot_text, snapshot_author_name, snapshot_work_title, snapshot_attribution, created_at,
          quote:quotes(id, quote_text, source_attribution, work_id, author_id, authors(display_name, slug), works(title, legacy_code)),
          flashcard:flashcards(id, front_prompt, back_note, work_id, is_public, works(title, legacy_code))
        `
        )
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (error) {
        if (error.code === '42P01' || error.message?.includes('does not exist')) return [];
        throw new Error(`Failed to load reshares: ${error.message}`);
      }
      return (data || []).map((row: any) => this.mapRow(row));
    }

    return this.getLocalReshares(userId);
  }

  public async reshareQuote(
    userId: string,
    quoteId: string,
    commentary?: string,
    fallback?: { text: string; authorName?: string; workTitle?: string; attribution?: string }
  ): Promise<ContentReshare> {
    const cleanCommentary = (commentary || '').trim();
    if (cleanCommentary.length > 500) {
      throw new Error('Commentary must be 500 characters or fewer.');
    }

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.rpc('reshare_quote', {
        p_quote_id: quoteId,
        p_commentary: cleanCommentary || null,
      });
      if (error) {
        throw new Error(error.message || 'Could not reshare quote.');
      }
      return this.mapRow(data);
    }

    const existing = this.getLocalReshares(userId);
    if (existing.some(r => r.content_type === 'quote' && r.quote_id === quoteId)) {
      throw new Error('You have already reshared this quote.');
    }

    const created: ContentReshare = {
      id: `rsq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      user_id: userId,
      content_type: 'quote',
      quote_id: quoteId,
      commentary: cleanCommentary || null,
      text: fallback?.text || '',
      author_name: fallback?.authorName || null,
      work_title: fallback?.workTitle || null,
      attribution: fallback?.attribution || null,
      source_removed: false,
      created_at: new Date().toISOString(),
    };
    this.saveLocalReshares(userId, [created, ...existing]);
    return created;
  }

  public async reshareFlashcard(
    userId: string,
    flashcardId: string,
    commentary?: string,
    fallback?: { text: string; workTitle?: string; attribution?: string; isPublic?: boolean; ownerId?: string }
  ): Promise<ContentReshare> {
    const cleanCommentary = (commentary || '').trim();
    if (cleanCommentary.length > 500) {
      throw new Error('Commentary must be 500 characters or fewer.');
    }

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { data, error } = await supabase.rpc('reshare_flashcard', {
        p_flashcard_id: flashcardId,
        p_commentary: cleanCommentary || null,
      });
      if (error) {
        throw new Error(error.message || 'Could not reshare flashcard.');
      }
      return this.mapRow(data);
    }

    if (fallback && fallback.isPublic === false && fallback.ownerId !== userId) {
      throw new Error('Private flashcards cannot be reshared.');
    }

    const existing = this.getLocalReshares(userId);
    if (existing.some(r => r.content_type === 'flashcard' && r.flashcard_id === flashcardId)) {
      throw new Error('You have already reshared this flashcard.');
    }

    const created: ContentReshare = {
      id: `rsf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      user_id: userId,
      content_type: 'flashcard',
      flashcard_id: flashcardId,
      commentary: cleanCommentary || null,
      text: fallback?.text || '',
      work_title: fallback?.workTitle || null,
      attribution: fallback?.attribution || null,
      source_removed: false,
      created_at: new Date().toISOString(),
    };
    this.saveLocalReshares(userId, [created, ...existing]);
    return created;
  }

  public async removeReshare(userId: string, reshareId: string): Promise<void> {
    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const { error } = await supabase.rpc('remove_reshare', {
        p_reshare_id: reshareId,
      });
      if (error) {
        throw new Error(error.message || 'Could not remove reshare.');
      }
      return;
    }

    const existing = this.getLocalReshares(userId);
    this.saveLocalReshares(
      userId,
      existing.filter(r => r.id !== reshareId)
    );
  }

  private getLocalReshares(userId: string): ContentReshare[] {
    try {
      const raw = safeStorage.getItem(LOCAL_RESHARES_KEY);
      const parsed: ContentReshare[] = raw ? JSON.parse(raw) : [];
      return parsed.filter(r => r.user_id === userId);
    } catch {
      return [];
    }
  }

  private saveLocalReshares(userId: string, userReshares: ContentReshare[]): void {
    try {
      const raw = safeStorage.getItem(LOCAL_RESHARES_KEY);
      const all: ContentReshare[] = raw ? JSON.parse(raw) : [];
      const others = all.filter(r => r.user_id !== userId);
      safeStorage.setItem(LOCAL_RESHARES_KEY, JSON.stringify([...userReshares, ...others]));
    } catch {
      // ignore storage errors
    }
  }
}

export const reshareService = new ReshareService();
