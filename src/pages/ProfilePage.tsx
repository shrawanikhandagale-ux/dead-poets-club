import React, { useState, useEffect } from 'react';
import { useParams, NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { localService } from '../lib/supabase';
import { POEM_CORPUS, Poem } from '../data/poems';
import { SEED_BOOKS } from '../data/seedBooks';
import { PixelAvatar } from '../components/avatar/PixelAvatar';
import { InventoryPanel } from '../components/avatar/InventoryPanel';
import { DEFAULT_AVATAR_CONFIG, Profile, ContentReshare, PublicReadingSummary } from '../types/profile';
import { ReadingSession, ShelfItem } from '../types/book';
import { readingService, computeReadingStatistics } from '../services/readingService';
import { reshareService } from '../services/reshareService';
import { profileService } from '../services/profileService';
import { WhatsInMyBag } from '../components/profile/WhatsInMyBag';
import {
  BookOpen,
  Award,
  RotateCw,
  Palette,
  ScrollText,
  Edit3,
  Lock,
  Repeat2,
  Trash2,
  Sparkles,
  Flame,
  Calendar,
  Heart,
  Feather,
  MessageSquare,
  Compass,
  Clock,
  Check,
} from 'lucide-react';

export const ProfilePage: React.FC = () => {
  const { username } = useParams<{ username: string }>();
  const { user, profile: ownProfile, shelves: ownShelves, updateProfile } = useAuth();

  const isOwner = !username || user?.username?.toLowerCase() === username.toLowerCase();
  const [viewedProfile, setViewedProfile] = useState<Profile | null>(null);
  const [viewedShelvesCount, setViewedShelvesCount] = useState<number>(0);
  const [profileLoading, setProfileLoading] = useState<boolean>(!isOwner);
  const [profileNotFound, setProfileNotFound] = useState<boolean>(false);

  const [isCardFlipped, setIsCardFlipped] = useState(false);
  const [activeTab, setActiveTab] = useState<'corner' | 'card' | 'avatar' | 'saved_poems' | 'edit'>('corner');

  // My Corner live data
  const [viewedShelves, setViewedShelves] = useState<ShelfItem[]>([]);
  const [sessions, setSessions] = useState<ReadingSession[]>([]);
  const [publicSummary, setPublicSummary] = useState<PublicReadingSummary | null>(null);
  const [reshares, setReshares] = useState<ContentReshare[]>([]);

  // Edit Profile form state
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editBio, setEditBio] = useState('');
  const [editLiteraryIntro, setEditLiteraryIntro] = useState('');
  const [editFavoriteGenres, setEditFavoriteGenres] = useState('');
  const [editFavoriteBooks, setEditFavoriteBooks] = useState('');
  const [editFavoriteAuthors, setEditFavoriteAuthors] = useState('');
  const [editReadingGoal, setEditReadingGoal] = useState<number>(12);
  const [editProfilePublic, setEditProfilePublic] = useState<boolean>(true);
  const [editShelvesPublic, setEditShelvesPublic] = useState<boolean>(true);
  const [editStatsPublic, setEditStatsPublic] = useState<boolean>(false);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [profileSaveMsg, setProfileSaveMsg] = useState<string | null>(null);
  const [profileSaveErr, setProfileSaveErr] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    if (isOwner) {
      setViewedProfile(ownProfile);
      setProfileLoading(false);
      setProfileNotFound(false);
      return;
    }

    if (!username) return;
    setProfileLoading(true);
    setProfileNotFound(false);
    localService
      .getProfile(username)
      .then(async found => {
        if (!isMounted) return;
        if (!found) {
          setProfileNotFound(true);
          setViewedProfile(null);
          return;
        }
        setViewedProfile(found);
        try {
          const isPublic = found.privacy_settings?.profile_public === true;
          const [sh, pubSum, userReshares] = await Promise.all([
            isPublic ? localService.getUserShelves(found.id).catch(() => []) : Promise.resolve([]),
            isPublic ? profileService.getPublicReadingSummary(found.id).catch(() => null) : Promise.resolve(null),
            isPublic ? reshareService.getUserReshares(found.id).catch(() => []) : Promise.resolve([]),
          ]);
          if (isMounted) {
            setViewedShelves(sh);
            setViewedShelvesCount(sh.filter(s => s.status === 'read').length);
            setPublicSummary(pubSum);
            setReshares(userReshares);
          }
        } catch {
          if (isMounted) setViewedShelvesCount(0);
        }
      })
      .finally(() => {
        if (isMounted) setProfileLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [username, isOwner, ownProfile]);

  const activeProfile = isOwner ? ownProfile : viewedProfile;

  useEffect(() => {
    if (!isOwner || !ownProfile?.id) return;
    let mounted = true;
    Promise.all([
      readingService.getSessionHistory(ownProfile.id, 50).catch(() => []),
      reshareService.getUserReshares(ownProfile.id).catch(() => []),
    ]).then(([sess, rs]) => {
      if (!mounted) return;
      setSessions(sess);
      setReshares(rs);
    });
    return () => {
      mounted = false;
    };
  }, [isOwner, ownProfile?.id]);

  useEffect(() => {
    if (isOwner && ownProfile) {
      setEditDisplayName(ownProfile.display_name || '');
      setEditBio(ownProfile.bio || '');
      setEditLiteraryIntro(ownProfile.literary_intro || '');
      setEditFavoriteGenres((ownProfile.favorite_genres || []).join(', '));
      setEditFavoriteBooks((ownProfile.favorite_books || []).join(', '));
      setEditFavoriteAuthors((ownProfile.favorite_authors || []).join(', '));
      setEditReadingGoal(ownProfile.reading_goal || 12);
      setEditProfilePublic(ownProfile.privacy_settings?.profile_public ?? true);
      setEditShelvesPublic(ownProfile.privacy_settings?.shelves_public ?? true);
      setEditStatsPublic(ownProfile.privacy_settings?.stats_public ?? false);
    }
  }, [isOwner, ownProfile]);

  const parseCsv = (val: string) =>
    val
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 10);

  const handleSaveProfileSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || isSavingProfile) return;
    setIsSavingProfile(true);
    setProfileSaveMsg(null);
    setProfileSaveErr(null);
    try {
      await updateProfile({
        display_name: editDisplayName.trim() || ownProfile?.display_name || 'Fellow Poet',
        bio: editBio.trim(),
        literary_intro: editLiteraryIntro.trim(),
        favorite_genres: parseCsv(editFavoriteGenres),
        favorite_books: parseCsv(editFavoriteBooks),
        favorite_authors: parseCsv(editFavoriteAuthors),
        reading_goal: Math.max(1, Number(editReadingGoal) || 12),
        privacy_settings: {
          profile_public: editProfilePublic,
          shelves_public: editShelvesPublic,
          stats_public: editStatsPublic,
        },
      });
      setProfileSaveMsg('Sanctuary profile and privacy settings saved.');
    } catch (err: any) {
      setProfileSaveErr(err?.message || 'Failed to save profile settings.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  if (profileLoading) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-16 text-center font-mono text-xs text-[#72583E]">
        Retrieving borrower passport from the archives...
      </div>
    );
  }

  if (profileNotFound || (!isOwner && !activeProfile)) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center space-y-4">
        <h1 className="type-page-title text-[#443223]">Poet Not Found</h1>
        <p className="font-sans text-sm text-[#72583E]">
          No borrower passport matches <span className="font-mono">@{username}</span>.
        </p>
        <NavLink to="/library" className="btn-primary text-xs py-2 px-4 inline-flex">
          Return to Library
        </NavLink>
      </div>
    );
  }

  const profile = activeProfile;
  const avatarConfig = profile?.avatar_config || DEFAULT_AVATAR_CONFIG;

  if (!isOwner && profile?.privacy_settings?.profile_public === false) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-[#FCF8F2] border-2 border-[#443223] flex items-center justify-center mx-auto">
          <Lock className="w-5 h-5 text-[#755151]" />
        </div>
        <h1 className="type-page-title text-[#443223]">
          {profile.display_name} (@{profile.username})
        </h1>
        <p className="font-sans text-sm text-[#72583E]">
          This member keeps their Sanctuary corner private.
        </p>
        <NavLink to="/library" className="btn-secondary text-xs py-2 px-4 inline-flex">
          Return to Library
        </NavLink>
      </div>
    );
  }

  const displayedShelves = isOwner ? ownShelves : viewedShelves;
  const readBooks = isOwner ? ownShelves.filter(s => s.status === 'read').length : viewedShelvesCount;
  const ownerStats = computeReadingStatistics(sessions, ownShelves);
  const readingHours = isOwner
    ? Math.round((ownerStats.totalReadingSeconds / 3600) * 10) / 10
    : publicSummary
    ? Math.round((publicSummary.total_reading_seconds / 3600) * 10) / 10
    : 0;
  const totalPagesRead = isOwner
    ? ownerStats.totalPagesRead
    : publicSummary?.total_pages_read || 0;
  const reviewsCount = 0;
  const crosswordStreak = isOwner ? parseInt(localStorage.getItem('dpc_crossword_streak') || '0', 10) : 0;

  // Saved Poems State
  const savedPoemIds: string[] = (() => {
    try {
      return JSON.parse(localStorage.getItem('dpc_saved_poems') || '["p1", "p3"]');
    } catch {
      return ['p1', 'p3'];
    }
  })();

  const savedPoems: Poem[] = POEM_CORPUS.filter(p => savedPoemIds.includes(p.id));

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 lg:py-12">
      {/* Header Stamp */}
      <div className="flex flex-wrap items-center justify-between pb-6 mb-8 border-b-2 border-[#443223] gap-4">
        <div>
          <div className="inline-flex items-center gap-2 starburst-badge mb-2">
            <Award className="w-3.5 h-3.5 text-[#FFF9F3]" />
            <span>DEAD POETS CLUB · OFFICIAL MEMBER PASSPORT</span>
          </div>
          <h1 className="type-page-title text-[#443223]">
            {profile?.display_name || username || 'Member'}’s Library Identity
          </h1>
          <p className="font-mono text-xs text-[#72583E] mt-1">
            Library card ID: DPC-1889-X · Registered at the Welton Academy Archives
          </p>
        </div>

        {/* Tab Controls & Edit Character CTA */}
        <div className="flex items-center gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('corner')}
            className={`btn-secondary text-xs py-2 px-3.5 ${
              activeTab === 'corner' ? 'bg-[#755151] text-white border-[#443223]' : ''
            }`}
          >
            <Feather className="w-3.5 h-3.5" />
            <span>My Corner</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('card')}
            className={`btn-secondary text-xs py-2 px-3.5 ${
              activeTab === 'card' ? 'bg-[#755151] text-white border-[#443223]' : ''
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Library Card</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('avatar')}
            className={`btn-secondary text-xs py-2 px-3.5 ${
              activeTab === 'avatar' ? 'bg-[#755151] text-white border-[#443223]' : ''
            }`}
          >
            <Palette className="w-3.5 h-3.5" />
            <span>Pixel Sprite & Relics</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('saved_poems')}
            className={`btn-secondary text-xs py-2 px-3.5 ${
              activeTab === 'saved_poems' ? 'bg-[#755151] text-white border-[#443223]' : ''
            }`}
          >
            <ScrollText className="w-3.5 h-3.5" />
            <span>Poem Vault ({savedPoems.length})</span>
          </button>

          {isOwner && (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('edit')}
                className={`btn-secondary text-xs py-2 px-3.5 ${
                  activeTab === 'edit' ? 'bg-[#755151] text-white border-[#443223]' : ''
                }`}
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>Edit Profile &amp; Privacy</span>
              </button>
              <NavLink
                to="/character-creator"
                className="btn-primary text-xs py-2 px-3.5 flex items-center gap-1.5"
              >
                <Palette className="w-3.5 h-3.5" />
                <span>Edit Character</span>
              </NavLink>
            </>
          )}
        </div>
      </div>

      {/* ========================================================= */}
      {/* TAB 0: MY CORNER (Editorial Literary Profile & Reshares)  */}
      {/* ========================================================= */}
      {activeTab === 'corner' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Column: Portrait, Intro, Genres, Favourites, Satchel */}
          <div className="lg:col-span-4 space-y-5">
            <div className="p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded-lg shadow-[4px_4px_0px_#443223] space-y-4">
              <div className="flex items-center gap-4">
                <div className="w-20 h-24 rounded border-2 border-[#443223] bg-[#1A1614] flex items-center justify-center p-1 flex-shrink-0">
                  <PixelAvatar config={avatarConfig} size="sm" viewMode="full" />
                </div>
                <div>
                  <h2 className="font-editorial text-2xl text-[#443223] leading-tight">
                    {profile?.display_name}
                  </h2>
                  <p className="font-mono text-xs text-[#755151]">@{profile?.username}</p>
                  {profile?.reading_goal ? (
                    <p className="font-mono text-[10px] uppercase tracking-wider text-[#72583E] mt-1">
                      Goal: {readBooks} / {profile.reading_goal} volumes
                    </p>
                  ) : null}
                </div>
              </div>

              {(profile?.literary_intro || profile?.bio) && (
                <div className="pt-3 border-t border-dashed border-[#A08670] space-y-2">
                  {profile.literary_intro && (
                    <p className="font-editorial italic text-lg text-[#443223] leading-snug">
                      “{profile.literary_intro}”
                    </p>
                  )}
                  {profile.bio && (
                    <p className="font-sans text-xs text-[#58432D] leading-relaxed">
                      {profile.bio}
                    </p>
                  )}
                </div>
              )}

              {(profile?.favorite_genres?.length || 0) > 0 && (
                <div className="pt-2 flex flex-wrap gap-1.5">
                  {profile!.favorite_genres.map(g => (
                    <span
                      key={g}
                      className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#DBC4A5]/50 border border-[#72583E] text-[#443223]"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}

              {((profile?.favorite_books?.length || 0) > 0 || (profile?.favorite_authors?.length || 0) > 0) && (
                <div className="pt-3 border-t border-dashed border-[#A08670] space-y-2 text-xs">
                  {(profile?.favorite_books?.length || 0) > 0 && (
                    <div>
                      <span className="font-mono text-[10px] uppercase text-[#755151] block">
                        Favourite Books
                      </span>
                      <span className="font-sans text-[#443223]">
                        {profile!.favorite_books!.join(' · ')}
                      </span>
                    </div>
                  )}
                  {(profile?.favorite_authors?.length || 0) > 0 && (
                    <div>
                      <span className="font-mono text-[10px] uppercase text-[#755151] block">
                        Favourite Authors
                      </span>
                      <span className="font-sans text-[#443223]">
                        {profile!.favorite_authors!.join(' · ')}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <WhatsInMyBag
              selectedIds={profile?.bag_items || []}
              isOwner={isOwner}
              onSave={async nextIds => {
                await updateProfile({ bag_items: nextIds });
              }}
            />
          </div>

          {/* Right Column: Shelves Summary, Reading Activity & Reshares */}
          <div className="lg:col-span-8 space-y-6">
            {/* Shelves & Progress */}
            <div className="p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded-lg shadow-[4px_4px_0px_#443223] space-y-3">
              <div className="flex items-center justify-between border-b border-dashed border-[#A08670] pb-2">
                <h3 className="font-editorial text-2xl text-[#443223]">
                  Shelves &amp; Reading Progress
                </h3>
                {isOwner && (
                  <NavLink to="/shelves" className="font-mono text-xs text-[#755151] underline">
                    Open Reading Hub →
                  </NavLink>
                )}
              </div>

              {!isOwner && !profile?.privacy_settings?.shelves_public ? (
                <p className="font-sans text-xs text-[#72583E] italic">
                  This member keeps their reading shelves private.
                </p>
              ) : displayedShelves.length === 0 ? (
                <p className="font-sans text-xs text-[#72583E]">
                  No volumes shelved yet.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {displayedShelves.slice(0, 6).map(item => {
                    const b = SEED_BOOKS.find(x => x.id === item.book_id);
                    return (
                      <div key={item.id} className="p-3 rounded bg-[#FFF9F3] border border-[#A08670] flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-sans text-xs font-semibold text-[#443223] truncate">
                            {b?.title || item.book_id}
                          </p>
                          <p className="font-mono text-[10px] uppercase text-[#755151]">
                            {item.status.replace(/_/g, ' ')}
                            {item.progress_pages ? ` · p. ${item.progress_pages}` : ''}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Reshared Quotes & Flashcards */}
            <div className="p-5 bg-[#FCF8F2] border-2 border-[#443223] rounded-lg shadow-[4px_4px_0px_#443223] space-y-4">
              <div className="flex items-center justify-between border-b border-dashed border-[#A08670] pb-2">
                <h3 className="font-editorial text-2xl text-[#443223] flex items-center gap-2">
                  <Repeat2 className="w-5 h-5 text-[#755151]" />
                  <span>Reshared Passages &amp; Flashcards</span>
                </h3>
                <span className="font-mono text-xs text-[#72583E]">{reshares.length}</span>
              </div>

              {reshares.length === 0 ? (
                <p className="font-sans text-xs text-[#72583E]">
                  No reshared quotes or flashcards yet. Reshare passages from any Author Profile.
                </p>
              ) : (
                <div className="space-y-3">
                  {reshares.map(rs => (
                    <div key={rs.id} className="p-4 rounded bg-[#FFF9F3] border border-[#A08670] space-y-2">
                      <div className="flex items-center justify-between text-[10px] font-mono text-[#72583E]">
                        <span className="uppercase text-[#755151] font-semibold">
                          Reshared {rs.content_type}
                          {rs.source_removed ? ' · Archival Snapshot' : ''}
                        </span>
                        {isOwner && (
                          <button
                            type="button"
                            onClick={async () => {
                              if (!ownProfile?.id) return;
                              await reshareService.removeReshare(ownProfile.id, rs.id);
                              setReshares(prev => prev.filter(x => x.id !== rs.id));
                            }}
                            aria-label="Remove reshare"
                            className="text-[#784743] hover:text-red-800 cursor-pointer flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>

                      <p className="font-editorial italic text-lg text-[#2E2118] leading-snug">
                        “{rs.text}”
                      </p>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-[#72583E]">
                        {rs.author_name && (
                          rs.author_slug ? (
                            <NavLink to={`/authors/${rs.author_slug}`} className="underline text-[#755151]">
                              — {rs.author_name}
                            </NavLink>
                          ) : (
                            <span>— {rs.author_name}</span>
                          )
                        )}
                        {rs.work_title && <span>· {rs.work_title}</span>}
                        {rs.attribution && <span>· {rs.attribution}</span>}
                      </div>

                      {rs.commentary && (
                        <p className="font-sans text-xs text-[#443223] pt-2 border-t border-dashed border-[#A08670]/60">
                          {rs.commentary}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* TAB 1: LIBRARY CARD PASSPORT (3D Flip Card)               */}
      {/* ========================================================= */}
      {activeTab === 'card' && (
        <div className="flex flex-col items-center">
          {/* Flip Hint */}
          <button
            type="button"
            onClick={() => setIsCardFlipped(!isCardFlipped)}
            className="flex items-center gap-2 text-xs font-sans font-semibold text-[#755151] mb-4 hover:underline cursor-pointer"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>{isCardFlipped ? 'Record Stamps' : 'Borrower Identity'}</span>
          </button>

          {/* 3D Flip Card Container */}
          <div
            onClick={() => setIsCardFlipped(!isCardFlipped)}
            className="w-full max-w-xl aspect-[1.58/1] cursor-pointer perspective-1000 select-none"
          >
            <div
              className={`relative w-full h-full transition-transform duration-700 transform-style-3d ${
                isCardFlipped ? 'rotate-y-180' : ''
              }`}
              style={{
                transformStyle: 'preserve-3d',
                transform: isCardFlipped ? 'rotateY(180deg)' : 'rotateY(0deg)',
              }}
            >
              {/* CARD FRONT: Light Academia Borrower Passport */}
              <div
                className="absolute inset-0 w-full h-full rounded-xl border-3 border-[#443223] bg-[#FCF8F2] p-5 sm:p-7 flex flex-col justify-between shadow-[8px_8px_0px_#443223] backface-hidden"
                style={{ backfaceVisibility: 'hidden' }}
              >
                {/* Header */}
                <div className="flex items-center justify-between border-b-2 border-[#443223] pb-2.5">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded bg-[#755151] border-2 border-[#443223] flex items-center justify-center text-white font-editorial text-base leading-none">
                      DP
                    </div>
                    <div>
                      <h3 className="font-editorial text-lg font-normal text-[#443223] leading-none">
                        DEAD POETS CLUB
                      </h3>
                      <p className="font-mono text-[10px] text-[#72583E] tracking-wider uppercase mt-0.5">
                        Official Borrower Identification
                      </p>
                    </div>
                  </div>

                  <span className="font-mono text-xs font-semibold text-[#755151] border border-[#755151] px-2 py-0.5 rounded">
                    CLASS OF 1889
                  </span>
                </div>

                {/* Body Details & Prominent Pixel Avatar */}
                <div className="grid grid-cols-12 gap-4 items-center py-2">
                  {/* Pixel Avatar Photo Stamp */}
                  <div className="col-span-4 flex flex-col items-center justify-center">
                    <div className="w-24 sm:w-28 h-32 rounded border-2 border-[#1A1614] bg-[#FFF9F3] flex flex-col items-center justify-center shadow-[3px_3px_0px_#1A1614] relative overflow-hidden p-1">
                      <PixelAvatar
                        config={avatarConfig}
                        size="md"
                        viewMode="full"
                      />
                      <div className="absolute bottom-1 bg-[#1A1614] text-[#FFF9F3] px-1.5 py-0.5 text-[8px] font-mono uppercase font-bold rounded">
                        * {avatarConfig.mbti || 'INTJ'}
                      </div>
                    </div>
                  </div>

                  {/* Cardholder Information & Stats */}
                  <div className="col-span-8 space-y-2 text-xs text-[#443223]">
                    <div>
                      <span className="font-mono text-[10px] text-[#A08670] uppercase block">NAME OF READER:</span>
                      <span className="font-editorial text-lg font-normal text-[#443223] border-b border-dashed border-[#A08670] block truncate">
                        {profile?.display_name || username || 'Wanderer'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div>
                        <span className="font-mono text-[10px] text-[#A08670] uppercase block">POET HANDLE:</span>
                        <span className="font-mono font-semibold text-[#755151]">@{profile?.username || username}</span>
                      </div>
                      <div>
                        <span className="font-mono text-[10px] text-[#A08670] uppercase block">FAVORITE GENRE:</span>
                        <span className="font-sans font-semibold truncate block">Dark Academia</span>
                      </div>
                    </div>

                    <div className="pt-1">
                      <span className="font-mono text-[10px] text-[#A08670] uppercase block">BIOGRAPHY:</span>
                      <p className="font-sans text-[11px] text-[#72583E] italic line-clamp-2 leading-relaxed">
                        "{profile?.bio || 'Haunting dusty stacks, drinking black tea, and whispering verse to gargoyles.'}"
                      </p>
                    </div>
                  </div>
                </div>

                {/* Footer Barcode */}
                <div className="flex items-center justify-between pt-2 border-t border-dashed border-[#A08670]">
                  <div className="flex items-center gap-0.5 h-5">
                    {Array.from({ length: 28 }).map((_, i) => (
                      <div
                        key={i}
                        className="bg-[#443223]"
                        style={{
                          width: i % 3 === 0 ? '3px' : '1.5px',
                          height: i % 4 === 0 ? '100%' : '75%',
                        }}
                      />
                    ))}
                  </div>

                  <span className="font-mono text-[10px] text-[#72583E]">
                    VALID FOR ALL ROOMS, SHELVES & CAFÉ
                  </span>
                </div>
              </div>

              {/* CARD BACK: Due-Date Stamp Sheet & Milestone Statistics */}
              <div
                className="absolute inset-0 w-full h-full rounded-xl border-3 border-[#443223] bg-[#F5ECE1] p-5 sm:p-7 flex flex-col justify-between shadow-[8px_8px_0px_#443223] backface-hidden"
                style={{
                  backfaceVisibility: 'hidden',
                  transform: 'rotateY(180deg)',
                }}
              >
                <div className="border-b-2 border-[#443223] pb-2 flex items-center justify-between">
                  <span className="font-mono text-xs font-semibold text-[#443223] uppercase">
                    BORROWER RECORD & MILESTONE STAMPS
                  </span>
                  <span className="font-mono text-[10px] text-[#755151]">
                    DATE DUE IN ARCHIVES
                  </span>
                </div>

                {/* Stamp Grid (4 Real Milestone Statistics) */}
                <div className="grid grid-cols-4 gap-2 py-3">
                  {/* 1. Books Read */}
                  <div className="border-2 border-dashed border-[#A08670] p-2 rounded text-center bg-[#FFF9F3]">
                    <span className="font-mono text-[8px] text-[#A08670] block uppercase">BOOKS READ</span>
                    <span className="font-editorial text-xl font-normal text-[#443223]">{readBooks}</span>
                    <span className="font-handwritten text-[11px] text-[#755151] block rotate-2">Verified ✓</span>
                  </div>

                  {/* 2. Reading Hours Logged */}
                  <div className="border-2 border-dashed border-[#A08670] p-2 rounded text-center bg-[#FFF9F3]">
                    <span className="font-mono text-[8px] text-[#A08670] block uppercase">HOURS LOGGED</span>
                    <span className="font-editorial text-xl font-normal text-[#443223]">{readingHours}h</span>
                    <span className="font-handwritten text-[11px] text-green-800 block -rotate-2">Archived 📜</span>
                  </div>

                  {/* 3. Reviews Written */}
                  <div className="border-2 border-dashed border-[#A08670] p-2 rounded text-center bg-[#FFF9F3]">
                    <span className="font-mono text-[8px] text-[#A08670] block uppercase">REVIEWS</span>
                    <span className="font-editorial text-xl font-normal text-[#755151]">{reviewsCount}</span>
                    <span className="font-handwritten text-[11px] text-[#72583E] block rotate-3">Critical 🖋️</span>
                  </div>

                  {/* 4. Crossword Streak */}
                  <div className="border-2 border-dashed border-[#A08670] p-2 rounded text-center bg-[#FFF9F3]">
                    <span className="font-mono text-[8px] text-[#A08670] block uppercase">CROSSWORD</span>
                    <span className="font-editorial text-xl font-normal text-[#755151]">{crosswordStreak} d</span>
                    <span className="font-handwritten text-[11px] text-red-800 block -rotate-3">On Fire 🔥</span>
                  </div>
                </div>

                {/* Vintage Ink Society Stamps */}
                <div className="flex items-center justify-around border-t-2 border-dashed border-[#A08670] pt-2">
                  <div className="border-2 border-red-800 text-red-800 px-2.5 py-0.5 text-[10px] font-mono font-semibold -rotate-3 rounded">
                    OCT 2026 · ADMITTED
                  </div>
                  <div className="border-2 border-[#443223] text-[#443223] px-2.5 py-0.5 text-[10px] font-mono font-semibold rotate-2 rounded">
                    SECRET SOCIETY VERIFIED
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* TAB 2: PIXEL SPRITE & EQUIPMENT INVENTORY PANEL           */}
      {/* ========================================================= */}
      {activeTab === 'avatar' && (
        <div className="space-y-8">
          <div className="catalog-card p-6 sm:p-8 bg-[#FFFDF9] border-3 border-[#1A1614] shadow-[6px_6px_0px_#1A1614] rounded">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 mb-6 border-b-2 border-[#1A1614]">
              <div>
                <h2 className="type-section-title text-[#1A1614]">
                  Archival Equipment & Sprite Sheet
                </h2>
                <p className="font-sans text-sm text-[#72583E] mt-1">
                  Active pixel configuration used across the Grand Library, Café tables, and review slips.
                </p>
              </div>

              {isOwner && (
                <NavLink
                  to="/character-creator"
                  className="btn-primary text-xs py-2.5 px-4 flex items-center gap-2 self-start sm:self-auto"
                >
                  <Palette className="w-3.5 h-3.5" />
                  <span>Open Character Atelier</span>
                </NavLink>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
              {/* Character Stage Preview */}
              <div className="md:col-span-5 flex flex-col items-center p-6 bg-[#FCF8F2] border-2 border-[#1A1614] rounded shadow-[3px_3px_0px_#1A1614]">
                <div className="font-mono text-xs font-bold text-[#1A1614] border-2 border-[#1A1614] bg-[#FFF9F3] px-4 py-1 mb-4 shadow-[2px_2px_0px_#1A1614]">
                  [ {profile?.display_name || username || 'POET'} ]
                </div>

                <div className="py-2">
                  <PixelAvatar
                    config={avatarConfig}
                    size="xl"
                    viewMode="full"
                  />
                </div>

                <div className="w-32 h-2.5 bg-[#1A1614]/20 rounded-full mt-2" />

                <div className="mt-4 font-mono text-xs text-[#72583E] text-center space-y-1">
                  <div>* MBTI: <span className="font-bold text-[#1A1614]">{avatarConfig.mbti || 'INTJ'}</span></div>
                  <div>* Handheld: <span className="font-bold text-[#755151] capitalize">{avatarConfig.heldItem?.replace('_', ' ') || 'None'}</span></div>
                </div>
              </div>

              {/* Equipment Inventory Panel */}
              <div className="md:col-span-7">
                <InventoryPanel
                  config={avatarConfig}
                  interactive={false}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* TAB 3: SAVED POEMS VAULT                                  */}
      {/* ========================================================= */}
      {activeTab === 'saved_poems' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <h2 className="type-section-title text-[#443223]">
              Personal Poem Vault
            </h2>
            <span className="font-mono text-xs text-[#72583E]">
              {savedPoems.length} Verses Preserved from the Gumball Jar
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {savedPoems.map(poem => (
              <div
                key={poem.id}
                className="catalog-card p-6 bg-[#FCF8F2] border-2 border-[#443223] shadow-[4px_4px_0px_#443223]"
              >
                <div className="flex items-center justify-between border-b border-dashed border-[#A08670] pb-2 mb-3">
                  <span className="font-mono text-xs font-semibold text-[#755151]">
                    {poem.period}
                  </span>
                  <span className="text-xs font-mono px-2 py-0.5 bg-[#DBC4A5]/40 border border-[#72583E] text-[#443223]">
                    {poem.theme}
                  </span>
                </div>

                <h3 className="font-editorial text-2xl font-normal text-[#443223] mb-1">
                  {poem.title}
                </h3>
                <p className="font-mono text-xs text-[#72583E] mb-4">
                  by {poem.poet}
                </p>

                <div className="bg-[#FFF9F3] p-4 rounded border border-[#A08670] font-editorial text-base text-[#443223] leading-relaxed max-h-48 overflow-y-auto">
                  {poem.lines.slice(0, 8).map((line, i) => (
                    <p key={i}>{line}</p>
                  ))}
                  {poem.lines.length > 8 && (
                    <p className="text-xs font-sans text-[#A08670] italic pt-2">... (tap for full poem)</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* TAB 4: EDIT PROFILE & PRIVACY SETTINGS                    */}
      {/* ========================================================= */}
      {isOwner && activeTab === 'edit' && (
        <form
          onSubmit={handleSaveProfileSettings}
          className="max-w-2xl mx-auto catalog-card p-6 sm:p-8 bg-[#FCF8F2] border-3 border-[#443223] shadow-[6px_6px_0px_#443223] space-y-5"
        >
          <div>
            <h2 className="type-section-title text-[#443223]">Edit Profile &amp; Privacy</h2>
            <p className="font-sans text-xs text-[#72583E] mt-1">
              Changes persist directly to your Sanctuary profile and private settings.
            </p>
          </div>

          {profileSaveMsg && (
            <div className="p-3 rounded bg-[#75816a]/20 border border-[#75816a] text-xs font-sans text-[#252D21]">
              {profileSaveMsg}
            </div>
          )}
          {profileSaveErr && (
            <div className="p-3 rounded bg-[#784743]/15 border border-[#784743] text-xs font-sans text-[#50201d]">
              {profileSaveErr}
            </div>
          )}

          <div>
            <label className="block font-mono text-xs uppercase text-[#72583E] mb-1">
              Display Name
            </label>
            <input
              type="text"
              value={editDisplayName}
              onChange={e => setEditDisplayName(e.target.value)}
              required
              className="w-full px-3 py-2 rounded border-2 border-[#A08670] bg-[#FFF9F3] text-sm font-sans text-[#443223] focus:outline-none focus:border-[#755151]"
            />
          </div>

          <div>
            <label className="block font-mono text-xs uppercase text-[#72583E] mb-1">
              Literary Introduction
            </label>
            <input
              type="text"
              maxLength={600}
              value={editLiteraryIntro}
              onChange={e => setEditLiteraryIntro(e.target.value)}
              className="w-full px-3 py-2 rounded border-2 border-[#A08670] bg-[#FFF9F3] text-sm font-editorial italic text-[#443223] focus:outline-none focus:border-[#755151]"
              placeholder="A single line that introduces your reading sensibility..."
            />
          </div>

          <div>
            <label className="block font-mono text-xs uppercase text-[#72583E] mb-1">
              Biography
            </label>
            <textarea
              maxLength={600}
              value={editBio}
              onChange={e => setEditBio(e.target.value)}
              rows={3}
              className="w-full px-3 py-2 rounded border-2 border-[#A08670] bg-[#FFF9F3] text-sm font-sans text-[#443223] focus:outline-none focus:border-[#755151]"
              placeholder="Write a brief note about your literary tastes..."
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block font-mono text-[10px] uppercase text-[#72583E] mb-1">
                Preferred Genres (comma-separated)
              </label>
              <input
                type="text"
                value={editFavoriteGenres}
                onChange={e => setEditFavoriteGenres(e.target.value)}
                placeholder="Poetry, Gothic"
                className="w-full px-3 py-1.5 rounded border-2 border-[#A08670] bg-[#FFF9F3] text-xs font-sans text-[#443223]"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-[#72583E] mb-1">
                Favourite Books (comma-separated)
              </label>
              <input
                type="text"
                value={editFavoriteBooks}
                onChange={e => setEditFavoriteBooks(e.target.value)}
                placeholder="Jane Eyre, The Trial"
                className="w-full px-3 py-1.5 rounded border-2 border-[#A08670] bg-[#FFF9F3] text-xs font-sans text-[#443223]"
              />
            </div>
            <div>
              <label className="block font-mono text-[10px] uppercase text-[#72583E] mb-1">
                Favourite Authors (comma-separated)
              </label>
              <input
                type="text"
                value={editFavoriteAuthors}
                onChange={e => setEditFavoriteAuthors(e.target.value)}
                placeholder="Rilke, Virginia Woolf"
                className="w-full px-3 py-1.5 rounded border-2 border-[#A08670] bg-[#FFF9F3] text-xs font-sans text-[#443223]"
              />
            </div>
          </div>

          <div>
            <label className="block font-mono text-xs uppercase text-[#72583E] mb-1">
              Annual Reading Goal (Books)
            </label>
            <input
              type="number"
              min={1}
              max={500}
              value={editReadingGoal}
              onChange={e => setEditReadingGoal(parseInt(e.target.value, 10) || 1)}
              className="w-32 px-3 py-2 rounded border-2 border-[#A08670] bg-[#FFF9F3] text-sm font-mono text-[#443223] focus:outline-none focus:border-[#755151]"
            />
          </div>

          <div className="pt-2 border-t border-dashed border-[#A08670] space-y-2.5">
            <p className="font-mono text-xs uppercase text-[#72583E]">Privacy Controls</p>
            <label className="flex items-center gap-2.5 text-sm font-sans text-[#443223] cursor-pointer">
              <input
                type="checkbox"
                checked={editProfilePublic}
                onChange={e => setEditProfilePublic(e.target.checked)}
                className="accent-[#755151] w-4 h-4"
              />
              <span>Make my Sanctuary profile visible to other club members</span>
            </label>
            <label className="flex items-center gap-2.5 text-sm font-sans text-[#443223] cursor-pointer">
              <input
                type="checkbox"
                checked={editShelvesPublic}
                onChange={e => setEditShelvesPublic(e.target.checked)}
                className="accent-[#755151] w-4 h-4"
              />
              <span>Allow other club members to view my reading shelves</span>
            </label>
            <label className="flex items-center gap-2.5 text-sm font-sans text-[#443223] cursor-pointer">
              <input
                type="checkbox"
                checked={editStatsPublic}
                onChange={e => setEditStatsPublic(e.target.checked)}
                className="accent-[#755151] w-4 h-4"
              />
              <span>Display my reading statistics publicly on my passport</span>
            </label>
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={isSavingProfile}
              className="btn-primary text-xs py-2.5 px-5 cursor-pointer disabled:opacity-60"
            >
              {isSavingProfile ? 'Saving...' : 'Save Profile & Privacy'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
