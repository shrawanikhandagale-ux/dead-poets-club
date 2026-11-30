import { supabase, isSupabaseConfigured } from './supabaseClient';
import { safeStorage, STORAGE_KEYS } from './safeStorage';
import { authService, DEFAULT_DEMO_USER } from '../services/authService';
import { profileService, DEFAULT_DEMO_PROFILE, getArchetypeAvatarConfig } from '../services/profileService';
import { catalogueService } from '../services/catalogueService';
import { shelfService, DEFAULT_DEMO_SHELVES } from '../services/shelfService';
import { Book, ShelfItem, ShelfStatus } from '../types/book';
import { Profile } from '../types/profile';
import { User, Session, SignupResult } from '../types/auth';

export { supabase, isSupabaseConfigured, safeStorage, getArchetypeAvatarConfig };

class LocalServiceFacade {
  constructor() {
    this.init();
  }

  public init() {
    if (!safeStorage.getItem(STORAGE_KEYS.PROFILES)) {
      safeStorage.setItem(STORAGE_KEYS.PROFILES, JSON.stringify([DEFAULT_DEMO_PROFILE]));
    }
    if (!safeStorage.getItem(STORAGE_KEYS.USERS)) {
      safeStorage.setItem(STORAGE_KEYS.USERS, JSON.stringify([DEFAULT_DEMO_USER]));
    }
    if (!safeStorage.getItem(STORAGE_KEYS.SHELVES)) {
      safeStorage.setItem(STORAGE_KEYS.SHELVES, JSON.stringify(DEFAULT_DEMO_SHELVES));
    }
  }

  public resetStorage() {
    safeStorage.clear();
    catalogueService.clearCache();
    this.init();
  }

  // Catalogue ID mapping & queries
  public getWorkUuidForBookId(bookId: string): Promise<string | null> {
    return catalogueService.getWorkUuidForBookId(bookId);
  }

  public getLegacyCodeForWorkId(workId: string): Promise<string> {
    return catalogueService.getLegacyCodeForWorkId(workId);
  }

  public getBooks(): Promise<Book[]> {
    return catalogueService.getBooks();
  }

  public getBookById(id: string): Promise<Book | null> {
    return catalogueService.getBookById(id);
  }

  // Auth operations
  public getSession(): Session | null {
    return authService.getSession();
  }

  public setSession(session: Session): void {
    authService.setSession(session);
  }

  public clearSession(): void {
    authService.clearSession();
  }

  public checkUsernameAvailable(username: string): Promise<boolean> {
    return authService.checkUsernameAvailable(username);
  }

  public signup(
    email: string,
    username: string,
    displayName: string,
    password?: string,
    avatarPreset?: string
  ): Promise<SignupResult> {
    return authService.signup(email, username, displayName, password, avatarPreset);
  }

  public resendConfirmationEmail(email: string): Promise<void> {
    return authService.resendConfirmationEmail(email);
  }

  public login(emailOrUsername: string, password?: string): Promise<{ user: User; session: Session }> {
    return authService.login(emailOrUsername, password);
  }

  public resetPassword(email: string): Promise<void> {
    return authService.resetPassword(email);
  }

  public updatePassword(newPassword: string): Promise<void> {
    return authService.updatePassword(newPassword);
  }

  // Profile operations
  public getProfiles(): Profile[] {
    return profileService.getLocalProfiles();
  }

  public getUsers(): User[] {
    return authService.getUsers();
  }

  public getProfile(userIdOrUsername: string): Promise<Profile | null> {
    return profileService.getProfile(userIdOrUsername);
  }

  public updateProfile(userId: string, updates: Partial<Profile>): Promise<Profile> {
    return profileService.updateProfile(userId, updates);
  }

  // Shelves operations
  public getUserShelves(userId: string): Promise<ShelfItem[]> {
    return shelfService.getUserShelves(userId);
  }

  public setBookShelf(userId: string, bookId: string, status: ShelfStatus): Promise<ShelfItem> {
    return shelfService.setBookShelf(userId, bookId, status);
  }

  public removeBookShelf(userId: string, bookId: string): Promise<void> {
    return shelfService.removeBookShelf(userId, bookId);
  }

  public updateShelfProgress(userId: string, bookId: string, progressPages: number): Promise<void> {
    return shelfService.updateShelfProgress(userId, bookId, progressPages);
  }
}

export const localService = new LocalServiceFacade();
