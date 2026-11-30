import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { safeStorage, STORAGE_KEYS, isUuid } from '../lib/safeStorage';
import {
  Profile,
  DEFAULT_AVATAR_CONFIG,
  AvatarConfig,
  PublicReadingSummary,
} from '../types/profile';

export function getArchetypeAvatarConfig(archetypeId?: string): Partial<AvatarConfig> {
  switch (archetypeId) {
    case 'romantic_poet':
      return {
        baseId: 'romantic_poet',
        outerwear: 'cozy_cardigan',
        outerwearColor: '#6E3E44',
        accessories: ['neck_scarf'],
        heldItem: 'leather_journal',
      };
    case 'nocturnal_archivist':
      return {
        baseId: 'nocturnal_archivist',
        outerwear: 'trench_coat',
        outerwearColor: '#1A1614',
        accessories: ['wire_rims'],
        heldItem: 'antique_book',
      };
    case 'classic_scholar':
    default:
      return {
        baseId: 'classic_scholar',
        outerwear: 'tweed_blazer',
        outerwearColor: '#72583E',
        accessories: ['round_spectacles'],
        heldItem: 'antique_book',
      };
  }
}

export const DEFAULT_DEMO_PROFILE: Profile = {
  id: 'demo_poet_001',
  username: 'keats_apprentice',
  display_name: "Lord Byron's Raven",
  bio: 'Haunting old libraries, drinking black tea, and whispering verse to gargoyles.',
  reading_goal: 24,
  books_read_count: 7,
  favorite_genres: ['Dark Academia', 'Gothic', 'Poetry', 'Literary Fiction'],
  privacy_settings: {
    profile_public: true,
    shelves_public: true,
    stats_public: false,
  },
  avatar_config: {
    ...DEFAULT_AVATAR_CONFIG,
    configured: true,
    mbti: 'INTJ',
    heldItem: 'antique_book',
    equippedBadge: 'secret_society_key',
  },
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
};

class ProfileService {
  public getLocalProfiles(): Profile[] {
    try {
      const raw = JSON.parse(safeStorage.getItem(STORAGE_KEYS.PROFILES) || '[]');
      return raw.map((p: Profile) => ({
        ...p,
        avatar_config: {
          ...DEFAULT_AVATAR_CONFIG,
          ...(p.avatar_config || {}),
        },
      }));
    } catch {
      return [];
    }
  }

  public async getProfile(userIdOrUsername: string): Promise<Profile | null> {
    const isMock = userIdOrUsername.startsWith('demo_') || userIdOrUsername.startsWith('poet_') || userIdOrUsername.startsWith('legacy_');
    if (!isMock && isSupabaseConfigured && supabase) {
      const isUUID = isUuid(userIdOrUsername);
      const query = supabase
        .from('profiles')
        .select('id, username, display_name, avatar_config, created_at, updated_at');

      const { data: profileData, error: profileError } = isUUID
        ? await query.eq('id', userIdOrUsername).maybeSingle()
        : await query.ilike('username', userIdOrUsername).maybeSingle();

      if (profileError) {
        console.warn('Supabase getProfile error:', profileError.message);
        return null;
      }

      if (!profileData) {
        return null;
      }

      const { data: sessionData } = await supabase.auth.getSession();
      const currentUserId = sessionData?.session?.user?.id;
      const isOwner = Boolean(currentUserId && currentUserId === profileData.id);

      if (isOwner) {
        let userSettings: any = null;
        try {
          const { data: settingsData, error: settingsErr } = await supabase
            .from('user_settings')
            .select(
              'bio, literary_intro, reading_goal, favorite_genres, favorite_books, favorite_authors, bag_items, profile_public, shelves_public, stats_public'
            )
            .eq('user_id', profileData.id)
            .maybeSingle();

          if (!settingsErr && settingsData) {
            userSettings = settingsData;
          } else {
            // Backward-compatible fallback before Phase 5 migration is applied
            const { data: baseSettings } = await supabase
              .from('user_settings')
              .select('bio, reading_goal, favorite_genres, shelves_public, stats_public')
              .eq('user_id', profileData.id)
              .maybeSingle();
            userSettings = baseSettings;
          }
        } catch {
          // Non-fatal if settings query fails
        }

        return {
          id: profileData.id,
          username: profileData.username,
          display_name: profileData.display_name,
          bio: userSettings?.bio || '',
          literary_intro: userSettings?.literary_intro || '',
          reading_goal: userSettings?.reading_goal ?? 12,
          books_read_count: 0,
          favorite_genres: userSettings?.favorite_genres || [],
          favorite_books: userSettings?.favorite_books || [],
          favorite_authors: userSettings?.favorite_authors || [],
          bag_items: userSettings?.bag_items || [],
          privacy_settings: {
            profile_public: userSettings?.profile_public ?? true,
            shelves_public: userSettings?.shelves_public ?? true,
            stats_public: userSettings?.stats_public ?? false,
          },
          avatar_config: { ...DEFAULT_AVATAR_CONFIG, ...(profileData.avatar_config || {}) },
          created_at: profileData.created_at,
          updated_at: profileData.updated_at,
        };
      }

      // Non-owner path: fetch ONLY approved public fields via restricted RPC
      let publicRow: any = null;
      try {
        const { data: rpcData, error: rpcErr } = await supabase.rpc('get_public_profile', {
          p_user_id: profileData.id,
        });
        if (!rpcErr && Array.isArray(rpcData) && rpcData.length > 0) {
          publicRow = rpcData[0];
        }
      } catch {
        publicRow = null;
      }

      const profilePublic = publicRow?.profile_public === true;
      if (!profilePublic) {
        return {
          id: profileData.id,
          username: profileData.username,
          display_name: profileData.display_name,
          bio: '',
          literary_intro: '',
          reading_goal: 0,
          books_read_count: 0,
          favorite_genres: [],
          favorite_books: [],
          favorite_authors: [],
          bag_items: [],
          privacy_settings: {
            profile_public: false,
            shelves_public: false,
            stats_public: false,
          },
          avatar_config: { ...DEFAULT_AVATAR_CONFIG, ...(profileData.avatar_config || {}) },
          created_at: profileData.created_at,
          updated_at: profileData.updated_at,
        };
      }

      return {
        id: profileData.id,
        username: profileData.username,
        display_name: profileData.display_name,
        bio: publicRow.bio || '',
        literary_intro: publicRow.literary_intro || '',
        reading_goal: 0,
        books_read_count: 0,
        favorite_genres: publicRow.favorite_genres || [],
        favorite_books: publicRow.favorite_books || [],
        favorite_authors: publicRow.favorite_authors || [],
        bag_items: publicRow.bag_items || [],
        privacy_settings: {
          profile_public: true,
          shelves_public: true,
          stats_public: false,
        },
        avatar_config: { ...DEFAULT_AVATAR_CONFIG, ...(profileData.avatar_config || {}) },
        created_at: profileData.created_at,
        updated_at: profileData.updated_at,
      };
    }

    const profiles = this.getLocalProfiles();
    const found = profiles.find(
      p => p.id === userIdOrUsername || p.username.toLowerCase() === userIdOrUsername.toLowerCase()
    );
    if (!found) return null;
    return {
      ...found,
      avatar_config: {
        ...DEFAULT_AVATAR_CONFIG,
        ...(found.avatar_config || {}),
      },
    };
  }

  public async updateProfile(userId: string, updates: Partial<Profile>): Promise<Profile> {
    if (updates.display_name !== undefined) {
      const trimmed = updates.display_name.trim();
      if (!trimmed || trimmed.length > 80) {
        throw new Error('Display name must be between 1 and 80 characters.');
      }
    }
    if (updates.username !== undefined) {
      const cleanUser = updates.username.toLowerCase().trim();
      if (!/^[a-z0-9_]{3,24}$/.test(cleanUser)) {
        throw new Error('Username must be 3–24 lowercase letters, numbers, or underscores.');
      }
    }
    if (updates.bio !== undefined && updates.bio.length > 600) {
      throw new Error('Bio must be 600 characters or fewer.');
    }
    if (updates.literary_intro !== undefined && updates.literary_intro.length > 600) {
      throw new Error('Literary introduction must be 600 characters or fewer.');
    }
    if (updates.reading_goal !== undefined && (updates.reading_goal < 1 || updates.reading_goal > 365)) {
      throw new Error('Annual reading goal must be between 1 and 365 volumes.');
    }
    if (updates.bag_items !== undefined && updates.bag_items.length > 6) {
      throw new Error('You may carry at most 6 items in your bag.');
    }

    if (isUuid(userId) && isSupabaseConfigured && supabase) {
      const currentProfile = await this.getProfile(userId);
      const mergedAvatar = updates.avatar_config
        ? { ...DEFAULT_AVATAR_CONFIG, ...(currentProfile?.avatar_config || {}), ...updates.avatar_config }
        : undefined;

      const profilePayload: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (updates.display_name !== undefined) profilePayload.display_name = updates.display_name.trim();
      if (updates.username !== undefined) profilePayload.username = updates.username.toLowerCase().trim();
      if (mergedAvatar !== undefined) profilePayload.avatar_config = mergedAvatar;

      const settingsPayload: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      let hasSettingsUpdate = false;
      if (updates.bio !== undefined) {
        settingsPayload.bio = updates.bio;
        hasSettingsUpdate = true;
      }
      if (updates.reading_goal !== undefined) {
        settingsPayload.reading_goal = updates.reading_goal;
        hasSettingsUpdate = true;
      }
      if (updates.favorite_genres !== undefined) {
        settingsPayload.favorite_genres = updates.favorite_genres;
        hasSettingsUpdate = true;
      }
      if (updates.literary_intro !== undefined) {
        settingsPayload.literary_intro = updates.literary_intro.trim();
        hasSettingsUpdate = true;
      }
      if (updates.favorite_books !== undefined) {
        settingsPayload.favorite_books = updates.favorite_books;
        hasSettingsUpdate = true;
      }
      if (updates.favorite_authors !== undefined) {
        settingsPayload.favorite_authors = updates.favorite_authors;
        hasSettingsUpdate = true;
      }
      if (updates.bag_items !== undefined) {
        settingsPayload.bag_items = updates.bag_items;
        hasSettingsUpdate = true;
      }
      if (updates.privacy_settings?.profile_public !== undefined) {
        settingsPayload.profile_public = updates.privacy_settings.profile_public;
        hasSettingsUpdate = true;
      }
      if (updates.privacy_settings?.shelves_public !== undefined) {
        settingsPayload.shelves_public = updates.privacy_settings.shelves_public;
        hasSettingsUpdate = true;
      }
      if (updates.privacy_settings?.stats_public !== undefined) {
        settingsPayload.stats_public = updates.privacy_settings.stats_public;
        hasSettingsUpdate = true;
      }

      const [profileRes, settingsRes] = await Promise.all([
        Object.keys(profilePayload).length > 1
          ? supabase.from('profiles').update(profilePayload).eq('id', userId)
          : Promise.resolve({ error: null }),
        hasSettingsUpdate
          ? supabase.from('user_settings').update(settingsPayload).eq('user_id', userId)
          : Promise.resolve({ error: null }),
      ]);

      if (profileRes.error) {
        throw new Error(`Profile update failed: ${profileRes.error.message}`);
      }
      if (settingsRes.error) {
        throw new Error(`Settings update failed: ${settingsRes.error.message}`);
      }

      const refreshed = await this.getProfile(userId);
      if (refreshed) return refreshed;
      throw new Error('Profile could not be reloaded after update.');
    }

    // Local / demo fallback
    const profiles = this.getLocalProfiles();
    const index = profiles.findIndex(p => p.id === userId);
    if (index === -1) throw new Error('Profile not found');

    const existing = profiles[index];
    const mergedAvatar = updates.avatar_config
      ? { ...DEFAULT_AVATAR_CONFIG, ...(existing.avatar_config || {}), ...updates.avatar_config }
      : existing.avatar_config || DEFAULT_AVATAR_CONFIG;

    profiles[index] = {
      ...existing,
      ...updates,
      avatar_config: mergedAvatar,
      updated_at: new Date().toISOString(),
    };
    safeStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(profiles));
    return profiles[index];
  }

  public async getPublicReadingSummary(userId: string): Promise<PublicReadingSummary | null> {
    if (!isUuid(userId) || !isSupabaseConfigured || !supabase) return null;
    try {
      const { data, error } = await supabase.rpc('get_public_reading_summary', {
        p_user_id: userId,
      });
      if (error || !data || !Array.isArray(data) || data.length === 0) return null;
      const row = data[0];
      return {
        total_reading_seconds: Number(row.total_reading_seconds || 0),
        completed_sessions: Number(row.completed_sessions || 0),
        total_pages_read: Number(row.total_pages_read || 0),
      };
    } catch {
      return null;
    }
  }
}

export const profileService = new ProfileService();
