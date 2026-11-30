import React, { createContext, useContext, useState, useEffect } from 'react';
import { User, Session, SignupResult } from '../types/auth';
import { Profile } from '../types/profile';
import { ShelfItem, ShelfStatus } from '../types/book';
import { localService, isSupabaseConfigured, supabase } from '../lib/supabase';
import { isLocalAuthFallbackAllowed } from '../services/authService';

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  shelves: ShelfItem[];
  isLoading: boolean;
  shelvesLoading: boolean;
  shelvesError: string | null;
  login: (emailOrUsername: string, password?: string) => Promise<{ user: User; session: Session }>;
  signup: (
    email: string,
    username: string,
    displayName: string,
    password?: string,
    avatarPreset?: string
  ) => Promise<SignupResult>;
  logout: () => Promise<void>;
  updateProfile: (updates: Partial<Profile>) => Promise<void>;
  updateBookShelf: (bookId: string, status: ShelfStatus) => Promise<void>;
  removeBookShelf: (bookId: string) => Promise<void>;
  updateShelfProgress: (bookId: string, progressPages: number) => Promise<void>;
  refreshProfile: () => Promise<void>;
  refreshShelves: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  resendConfirmationEmail: (email: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [shelves, setShelves] = useState<ShelfItem[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [shelvesLoading, setShelvesLoading] = useState<boolean>(false);
  const [shelvesError, setShelvesError] = useState<string | null>(null);

  const loadShelvesForUser = async (userId: string, isMounted = true) => {
    if (isMounted) {
      setShelvesLoading(true);
      setShelvesError(null);
    }
    try {
      const sh = await localService.getUserShelves(userId);
      if (isMounted) setShelves(sh);
    } catch (err: any) {
      console.error('Failed to load user shelves:', err);
      if (isMounted) {
        setShelvesError(err?.message || 'Could not load your shelves from the Sanctuary archive.');
      }
    } finally {
      if (isMounted) setShelvesLoading(false);
    }
  };

  // Initialize session from Supabase or (in dev/offline) local fallback storage
  useEffect(() => {
    let isMounted = true;

    const hydrateSupabaseUser = async (sbSession: any) => {
      let p = await localService.getProfile(sbSession.user.id);

      // If signup user metadata has an avatar archetype and profile is unconfigured, sync it
      if (
        supabase &&
        sbSession.user.user_metadata?.avatar_config &&
        (!p?.avatar_config?.configured ||
          p.avatar_config.baseId !== sbSession.user.user_metadata.avatar_config.baseId)
      ) {
        try {
          await supabase
            .from('profiles')
            .update({ avatar_config: sbSession.user.user_metadata.avatar_config })
            .eq('id', sbSession.user.id);
          p = await localService.getProfile(sbSession.user.id);
        } catch {
          // Non-blocking avatar sync
        }
      }

      const userObj: User = {
        id: sbSession.user.id,
        email: sbSession.user.email || '',
        username: p?.username || sbSession.user.user_metadata?.username || 'poet',
        displayName: p?.display_name || sbSession.user.user_metadata?.display_name || 'Fellow Poet',
        createdAt: sbSession.user.created_at,
      };
      if (!isMounted) return;
      setUser(userObj);
      setSession({
        user: userObj,
        token: sbSession.access_token,
        expiresAt: (sbSession.expires_at || 0) * 1000,
      });
      setProfile(p);
      await loadShelvesForUser(sbSession.user.id, isMounted);
    };

    const initAuth = async () => {
      try {
        if (isSupabaseConfigured && supabase) {
          const {
            data: { session: sbSession },
          } = await supabase.auth.getSession();
          if (sbSession?.user) {
            await hydrateSupabaseUser(sbSession);
            if (isMounted) setIsLoading(false);
            return;
          }
        }

        if (isLocalAuthFallbackAllowed()) {
          const storedSession = localService.getSession();
          if (storedSession && isMounted) {
            setSession(storedSession);
            setUser(storedSession.user);
            const p = await localService.getProfile(storedSession.user.id);
            setProfile(p);
            await loadShelvesForUser(storedSession.user.id, isMounted);
          }
        }
      } catch (err) {
        console.error('Failed to restore auth session:', err);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    initAuth();

    let subscription: { unsubscribe: () => void } | null = null;
    if (isSupabaseConfigured && supabase) {
      const { data } = supabase.auth.onAuthStateChange(async (event, sbSession) => {
        if (!isMounted) return;
        if (event === 'SIGNED_OUT' || !sbSession) {
          setUser(null);
          setSession(null);
          setProfile(null);
          setShelves([]);
          setShelvesError(null);
        } else if (
          (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') &&
          sbSession.user
        ) {
          await hydrateSupabaseUser(sbSession);
        }
      });
      subscription = data.subscription;
    }

    return () => {
      isMounted = false;
      if (subscription) subscription.unsubscribe();
    };
  }, []);

  const login = async (emailOrUsername: string, password?: string) => {
    setIsLoading(true);
    try {
      const res = await localService.login(emailOrUsername, password);
      setUser(res.user);
      setSession(res.session);
      const p = await localService.getProfile(res.user.id);
      setProfile(p);
      await loadShelvesForUser(res.user.id);
      return res;
    } finally {
      setIsLoading(false);
    }
  };

  const signup = async (
    email: string,
    username: string,
    displayName: string,
    password?: string,
    avatarPreset?: string
  ): Promise<SignupResult> => {
    setIsLoading(true);
    try {
      const res = await localService.signup(email, username, displayName, password, avatarPreset);
      if (res.emailConfirmationRequired) {
        setUser(null);
        setSession(null);
        setProfile(null);
        setShelves([]);
      } else {
        setUser(res.user);
        setSession(res.session);
        const p = await localService.getProfile(res.user.id);
        setProfile(p);
        await loadShelvesForUser(res.user.id);
      }
      return res;
    } finally {
      setIsLoading(false);
    }
  };

  const logout = async () => {
    if (isSupabaseConfigured && supabase) {
      try {
        await supabase.auth.signOut();
      } catch (err) {
        console.warn('Supabase signOut warning:', err);
      }
    }
    localService.clearSession();
    setUser(null);
    setSession(null);
    setProfile(null);
    setShelves([]);
    setShelvesError(null);
  };

  const updateProfile = async (updates: Partial<Profile>) => {
    if (!user) throw new Error('Please sign in to update your profile.');
    const updated = await localService.updateProfile(user.id, updates);
    setProfile(updated);
  };

  const updateBookShelf = async (bookId: string, status: ShelfStatus) => {
    if (!user) {
      throw new Error('Please sign in to save volumes to your personal shelves.');
    }
    const updated = await localService.setBookShelf(user.id, bookId, status);
    setShelvesError(null);
    setShelves(prev => {
      const idx = prev.findIndex(s => s.book_id === bookId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = updated;
        return copy;
      }
      return [updated, ...prev];
    });
  };

  const removeBookShelf = async (bookId: string) => {
    if (!user) {
      throw new Error('Please sign in to modify your personal shelves.');
    }
    await localService.removeBookShelf(user.id, bookId);
    setShelvesError(null);
    setShelves(prev => prev.filter(s => s.book_id !== bookId));
  };

  const updateShelfProgress = async (bookId: string, progressPages: number) => {
    if (!user) {
      throw new Error('Please sign in to update reading progress.');
    }
    await localService.updateShelfProgress(user.id, bookId, progressPages);
    setShelves(prev =>
      prev.map(s => (s.book_id === bookId ? { ...s, progress_pages: Math.max(0, Math.floor(progressPages)) } : s))
    );
  };

  const refreshProfile = async () => {
    if (!user) return;
    const p = await localService.getProfile(user.id);
    setProfile(p);
    await loadShelvesForUser(user.id);
  };

  const refreshShelves = async () => {
    if (!user) return;
    await loadShelvesForUser(user.id);
  };

  const resetPassword = async (email: string) => {
    await localService.resetPassword(email);
  };

  const resendConfirmationEmail = async (email: string) => {
    await localService.resendConfirmationEmail(email);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        profile,
        shelves,
        isLoading,
        shelvesLoading,
        shelvesError,
        login,
        signup,
        logout,
        updateProfile,
        updateBookShelf,
        removeBookShelf,
        updateShelfProgress,
        refreshProfile,
        refreshShelves,
        resetPassword,
        resendConfirmationEmail,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
