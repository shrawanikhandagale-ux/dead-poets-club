import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { safeStorage, STORAGE_KEYS } from '../lib/safeStorage';
import { profileService, getArchetypeAvatarConfig } from './profileService';
import { User, Session, SignupResult } from '../types/auth';
import { Profile, DEFAULT_AVATAR_CONFIG, AvatarConfig } from '../types/profile';

export const DEFAULT_DEMO_USER: User = {
  id: 'demo_poet_001',
  email: 'schillinger@deadpoets.club',
  username: 'keats_apprentice',
  displayName: "Lord Byron's Raven",
  createdAt: new Date().toISOString(),
};

export function isLocalAuthFallbackAllowed(): boolean {
  return !isSupabaseConfigured || Boolean(import.meta.env.DEV) || import.meta.env.MODE === 'test';
}

class AuthService {
  public getUsers(): User[] {
    try {
      return JSON.parse(safeStorage.getItem(STORAGE_KEYS.USERS) || '[]');
    } catch {
      return [];
    }
  }

  public getSession(): Session | null {
    if (isSupabaseConfigured && !isLocalAuthFallbackAllowed()) {
      return null;
    }
    try {
      const data = safeStorage.getItem(STORAGE_KEYS.SESSION);
      if (!data) return null;
      const session: Session = JSON.parse(data);
      if (session.expiresAt < Date.now()) {
        this.clearSession();
        return null;
      }
      return session;
    } catch {
      return null;
    }
  }

  public setSession(session: Session): void {
    safeStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
  }

  public clearSession(): void {
    safeStorage.removeItem(STORAGE_KEYS.SESSION);
  }

  public async checkUsernameAvailable(username: string): Promise<boolean> {
    const clean = username.trim().toLowerCase();
    if (clean.length < 3) return false;

    if (isLocalAuthFallbackAllowed()) {
      const profiles = profileService.getLocalProfiles();
      if (profiles.some(p => p.username.toLowerCase() === clean)) {
        return false;
      }
    }

    if (isSupabaseConfigured && supabase) {
      const { data, error } = await supabase
        .from('profiles')
        .select('id')
        .ilike('username', clean)
        .limit(1);
      if (!error && data) {
        return data.length === 0;
      }
    }
    return true;
  }

  public async signup(
    email: string,
    username: string,
    displayName: string,
    password?: string,
    avatarPreset?: string
  ): Promise<SignupResult> {
    const cleanUsername = username.trim().toLowerCase();
    const cleanEmail = email.trim().toLowerCase();
    const cleanDisplayName = displayName.trim();

    const isAvail = await this.checkUsernameAvailable(cleanUsername);
    if (!isAvail) {
      throw new Error(`Username "@${cleanUsername}" is already taken by another poet.`);
    }

    const archetypeConfig = getArchetypeAvatarConfig(avatarPreset);
    const initialAvatarConfig: AvatarConfig = {
      ...DEFAULT_AVATAR_CONFIG,
      ...archetypeConfig,
      configured: false,
    };

    if (isSupabaseConfigured && supabase) {
      if (!password) {
        if (!isLocalAuthFallbackAllowed()) {
          throw new Error('A passphrase of at least 6 characters is required to join the Sanctuary.');
        }
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            data: {
              username: cleanUsername,
              display_name: cleanDisplayName,
              avatar_config: initialAvatarConfig,
            },
          },
        });
        if (error) throw error;
        if (!data.user) {
          throw new Error('Registration did not return a user record.');
        }

        // When email confirmation is required, Supabase returns a null session
        if (!data.session) {
          const pendingUser: User = {
            id: data.user.id,
            email: data.user.email || cleanEmail,
            username: cleanUsername,
            displayName: cleanDisplayName,
            createdAt: data.user.created_at,
          };
          return {
            user: pendingUser,
            session: null,
            emailConfirmationRequired: true,
          };
        }

        let assignedUsername = cleanUsername;
        let assignedDisplayName = cleanDisplayName;
        try {
          const profile = await profileService.getProfile(data.user.id);
          if (profile) {
            assignedUsername = profile.username;
            assignedDisplayName = profile.display_name;
          }
        } catch {
          // Use metadata fallback if profile read races with trigger
        }

        const newUser: User = {
          id: data.user.id,
          email: data.user.email || cleanEmail,
          username: assignedUsername,
          displayName: assignedDisplayName,
          createdAt: data.user.created_at,
        };
        const session: Session = {
          user: newUser,
          token: data.session.access_token,
          expiresAt: data.session.expires_at ? data.session.expires_at * 1000 : Date.now() + 86400000 * 7,
        };
        return { user: newUser, session, emailConfirmationRequired: false };
      }
    }

    if (!isLocalAuthFallbackAllowed()) {
      throw new Error('Authentication service is unavailable.');
    }

    // Local / test-only fallback
    const newUser: User = {
      id: 'poet_' + Math.random().toString(36).substring(2, 9),
      email: cleanEmail,
      username: cleanUsername,
      displayName: cleanDisplayName,
      createdAt: new Date().toISOString(),
    };

    const newProfile: Profile = {
      id: newUser.id,
      username: newUser.username,
      display_name: newUser.displayName,
      bio: 'A passionate reader who wanders through dusty stacks and ink-stained pages.',
      reading_goal: 12,
      books_read_count: 0,
      favorite_genres: ['Dark Academia', 'Classics'],
      privacy_settings: {
        profile_public: true,
        shelves_public: true,
        stats_public: false,
      },
      avatar_config: initialAvatarConfig,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const users = this.getUsers();
    users.push(newUser);
    safeStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify(users));

    const profiles = profileService.getLocalProfiles();
    profiles.push(newProfile);
    safeStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify(profiles));

    const session: Session = {
      user: newUser,
      token: 'jwt_' + Math.random().toString(36),
      expiresAt: Date.now() + 86400000 * 7,
    };
    this.setSession(session);

    return { user: newUser, session, emailConfirmationRequired: false };
  }

  public async resendConfirmationEmail(email: string): Promise<void> {
    const cleanEmail = email.trim().toLowerCase();
    if (isSupabaseConfigured && supabase) {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: cleanEmail,
      });
      if (error) throw error;
    }
  }

  public async login(
    emailOrUsername: string,
    password?: string
  ): Promise<{ user: User; session: Session }> {
    const cleanIdentifier = emailOrUsername.trim();

    // 1. Instant Demo Login (strictly gated to dev/test or unconfigured offline mode)
    if (cleanIdentifier === 'keats_apprentice' && !password) {
      if (!isLocalAuthFallbackAllowed()) {
        throw new Error('Instant demo login is disabled in production. Please sign in with your email and passphrase.');
      }
      const demoSession: Session = {
        user: DEFAULT_DEMO_USER,
        token: 'dpc_mock_jwt_token',
        expiresAt: Date.now() + 86400000 * 7,
      };
      this.setSession(demoSession);
      return { user: DEFAULT_DEMO_USER, session: demoSession };
    }

    // 2. Real Supabase Auth (Email + Password)
    if (isSupabaseConfigured && supabase) {
      if (!password) {
        if (!isLocalAuthFallbackAllowed()) {
          throw new Error('Please enter your passphrase to sign in.');
        }
      } else {
        if (!cleanIdentifier.includes('@')) {
          throw new Error(
            'Supabase authentication requires your registered email address to sign in.'
          );
        }

        const { data, error } = await supabase.auth.signInWithPassword({
          email: cleanIdentifier.toLowerCase(),
          password,
        });
        if (error) throw error;
        if (!data.user || !data.session?.access_token) {
          throw new Error('Authentication completed but no session was established.');
        }

        const p = await profileService.getProfile(data.user.id);

        if (
          data.user.user_metadata?.avatar_config &&
          (!p?.avatar_config?.configured ||
            p.avatar_config.baseId !== data.user.user_metadata.avatar_config.baseId)
        ) {
          try {
            await supabase
              .from('profiles')
              .update({ avatar_config: data.user.user_metadata.avatar_config })
              .eq('id', data.user.id);
          } catch {
            // Non-blocking sync warning
          }
        }

        const user: User = {
          id: data.user.id,
          email: data.user.email || cleanIdentifier.toLowerCase(),
          username: p?.username || data.user.user_metadata?.username || cleanIdentifier.split('@')[0],
          displayName: p?.display_name || data.user.user_metadata?.display_name || 'Fellow Poet',
          createdAt: data.user.created_at,
        };
        const session: Session = {
          user,
          token: data.session.access_token,
          expiresAt: data.session.expires_at ? data.session.expires_at * 1000 : Date.now() + 86400000 * 7,
        };
        return { user, session };
      }
    }

    if (!isLocalAuthFallbackAllowed()) {
      throw new Error('Authentication service is unavailable.');
    }

    // 3. Local / test-only fallback
    const users = this.getUsers();
    const query = cleanIdentifier.toLowerCase();
    const user = users.find(u => u.email.toLowerCase() === query || u.username.toLowerCase() === query);
    if (!user) {
      throw new Error('No local poet account found for that handle or email.');
    }

    const session: Session = {
      user,
      token: 'jwt_' + Math.random().toString(36),
      expiresAt: Date.now() + 86400000 * 7,
    };
    this.setSession(session);
    return { user, session };
  }

  public async resetPassword(email: string): Promise<void> {
    const cleanEmail = email.trim().toLowerCase();
    if (isSupabaseConfigured && supabase) {
      const redirectTo = `${window.location.origin}/login?reset=true`;
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo,
      });
      if (error) throw error;
    }
  }

  public async updatePassword(newPassword: string): Promise<void> {
    if (isSupabaseConfigured && supabase) {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;
    }
  }
}

export const authService = new AuthService();
