import React, { useCallback, useEffect, useState } from 'react';
import {
  CafeMemberInteraction,
  CafeMemberPresence,
  CafeRoomId,
  DemoNpcPatron,
  DeskTrinketId,
  ROOM_WHISPER_MAX_LENGTH,
  RoomInteractiveObject,
  RoomSeat,
  RoomWhisper,
  TableShareRequest,
  WhisperExpiryOption,
} from '../components/cafe/cafeTypes';
import { CAFE_ROOMS, DEMO_RESIDENT_WHISPERS } from '../components/cafe/cafeRooms';
import { CafeRoomSelect } from '../components/cafe/CafeRoomSelect';
import { CafeWalkableRoom } from '../components/cafe/CafeWalkableRoom';
import { CafeFirstPersonDesk } from '../components/cafe/CafeFirstPersonDesk';
import { RoomWhisperComposer } from '../components/cafe/RoomWhisperComposer';
import { CafeBookDrawer } from '../components/cafe/CafeBookDrawer';
import { CafeNoticeboardModal } from '../components/cafe/CafeNoticeboardModal';
import { Book } from '../types/book';
import { soundEngine, SoundState } from '../lib/audioEngine';
import { cafePresenceService } from '../services/cafePresenceService';
import { useAuth } from '../context/AuthContext';
import { useCafeCommunity } from '../hooks/useCafeCommunity';
import {
  getIncomingPendingInvites,
  resolveSeatForAcceptedInvite,
  resolveValidWorkId,
} from '../services/cafeCommunityService';
import {
  ArrowLeft,
  Check,
  Clock,
  Eye,
  EyeOff,
  MessageSquare,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

type CafeMode = 'select' | 'walk' | 'seated';

const EXPIRY_DURATION_MS: Record<Exclude<WhisperExpiryOption, 'session'>, number> = {
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
};

export const CafePage: React.FC = () => {
  const { user, profile } = useAuth();

  const [mode, setMode] = useState<CafeMode>('walk');
  const [booksDrawerOpen, setBooksDrawerOpen] = useState(false);
  const [noticeboardOpen, setNoticeboardOpen] = useState(false);
  const [grabbedBook, setGrabbedBook] = useState<Book | null>(null);
  const [npcDialogueIdx, setNpcDialogueIdx] = useState(0);
  const [remoteMembers, setRemoteMembers] = useState<CafeMemberPresence[]>([]);
  const [presenceStatus, setPresenceStatus] = useState<'connected' | 'disconnected' | 'local'>('local');
  const [activeRoomId, setActiveRoomId] = useState<CafeRoomId>(() => {
    try {
      const saved = localStorage.getItem('dpc_cafe_room') as CafeRoomId;
      if (saved && CAFE_ROOMS[saved]) return saved;
    } catch {}
    return 'athenaeum';
  });

  const [activeSeat, setActiveSeat] = useState<RoomSeat | null>(null);
  const [savedWalkPos, setSavedWalkPos] = useState<{ x: number; y: number } | undefined>(undefined);
  const [quietMode, setQuietMode] = useState(false);
  const [whispersOpen, setWhispersOpen] = useState(false);
  const [inspectionToast, setInspectionToast] = useState<{
    title: string;
    note: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);

  // Desk keepsake customization persisted locally
  const [selectedTrinket, setSelectedTrinket] = useState<DeskTrinketId>(() => {
    try {
      return (localStorage.getItem('dpc_cafe_trinket') as DeskTrinketId) || 'candle';
    } catch {
      return 'candle';
    }
  });

  const handleSelectTrinket = (id: DeskTrinketId) => {
    setSelectedTrinket(id);
    try {
      localStorage.setItem('dpc_cafe_trinket', id);
    } catch {}
  };

  // Persistent Focus Timer across Sit / Stand transitions
  const [timerSeconds, setTimerSeconds] = useState<number>(0);
  const [timerRunning, setTimerRunning] = useState<boolean>(false);

  useEffect(() => {
    if (!timerRunning) return;
    const id = window.setInterval(() => {
      setTimerSeconds(prev => {
        if (prev <= 1) {
          setTimerRunning(false);
          soundEngine.playChime(783.99);
          setInspectionToast({
            title: 'Focus Session Complete',
            note: 'You stayed with the page. Stretch your shoulders before the next chapter.',
          });
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning]);

  const handleStartTimer = (minutes: number) => {
    soundEngine.playChime(587.33);
    setTimerSeconds(minutes * 60);
    setTimerRunning(true);
  };

  // Sound engine sync
  const [soundState, setSoundState] = useState<SoundState>(soundEngine.getState());
  useEffect(() => soundEngine.subscribe(setSoundState), []);

  // Room Whispers: single active ephemeral status bubble scoped to current Cafeteria room
  const [activeWhisper, setActiveWhisper] = useState<RoomWhisper | null>(null);
  const [reportedWhisperIds, setReportedWhisperIds] = useState<string[]>([]);
  const [dismissedInviteIds, setDismissedInviteIds] = useState<string[]>([]);

  const activeRoom = CAFE_ROOMS[activeRoomId];
  const userHandle = user?.username ? `@${user.username}` : profile?.display_name || 'You';
  const community = useCafeCommunity({
    roomId: activeRoomId,
    userId: user?.id ?? null,
    displayName: userHandle,
  });
  const combinedRoomWhispers = [
    ...community.whispers.filter(w => !w.isSelf),
    ...DEMO_RESIDENT_WHISPERS[activeRoomId],
  ];
  const incomingInvites = getIncomingPendingInvites(
    community.tableRequests,
    user?.id,
    dismissedInviteIds
  );

  useEffect(() => {
    setDismissedInviteIds([]);
  }, [activeRoomId]);

  const handleRespondTableInvite = useCallback(
    async (invite: TableShareRequest, action: 'accepted' | 'declined') => {
      const status = await community.handleRespondTableShare(invite.id, action);
      if (action === 'accepted' && status === 'accepted') {
        const targetSeat = resolveSeatForAcceptedInvite(activeRoom.seats, invite.seatId);
        if (targetSeat) {
          setActiveSeat(targetSeat);
          setSavedWalkPos({ x: targetSeat.x, y: targetSeat.y });
          setMode('seated');
        }
        setInspectionToast({
          title: 'Shared Table',
          note: `Joined ${invite.requesterName} at ${targetSeat?.label ?? 'a shared table'}.`,
        });
      } else if (status === 'expired') {
        setInspectionToast({
          title: 'Invitation Expired',
          note: `${invite.requesterName}'s table-share invitation has expired.`,
        });
      }
    },
    [activeRoom.seats, community.handleRespondTableShare]
  );

  // Expire active Room Whisper automatically when its TTL elapses
  useEffect(() => {
    if (!activeWhisper?.expiresAt) return;
    const msLeft = activeWhisper.expiresAt - Date.now();
    if (msLeft <= 0) {
      setActiveWhisper(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setActiveWhisper(null);
    }, msLeft);
    return () => window.clearTimeout(timer);
  }, [activeWhisper]);

  // Ensure leaving the Cafeteria clears ephemeral room presence
  useEffect(() => {
    return () => {
      setActiveWhisper(null);
      cafePresenceService.leaveRoom();
    };
  }, []);

  // Join Supabase Realtime Presence channel for the active café room
  useEffect(() => {
    if (mode === 'select' || !user?.id) {
      setRemoteMembers([]);
      setPresenceStatus('local');
      return;
    }

    const spawn = savedWalkPos || CAFE_ROOMS[activeRoomId].spawnPoint;
    cafePresenceService.joinRoom(
      activeRoomId,
      {
        userId: user.id,
        username: user.username || 'poet',
        displayName: profile?.display_name || user.displayName || 'Member',
        avatarConfig: profile?.avatar_config || {},
        x: spawn.x,
        y: spawn.y,
        facing: 'right',
        activity: mode === 'seated' ? 'seated' : grabbedBook ? 'reading' : 'exploring',
        seatId: activeSeat?.id ?? null,
        readingTitle: grabbedBook?.title ?? null,
      },
      {
        onMembersChange: setRemoteMembers,
        onConnectionStatus: setPresenceStatus,
        onInteraction: (inter: CafeMemberInteraction) => {
          soundEngine.playChime(659.25);
          setInspectionToast({
            title:
              inter.kind === 'share_table'
                ? `Table-Share Request from @${inter.fromUsername}`
                : `Greeting from @${inter.fromUsername}`,
            note: inter.text,
          });
        },
      }
    );

    return () => {
      cafePresenceService.leaveRoom();
    };
  }, [activeRoomId, mode === 'select', user?.id]);

  const handleEnterRoom = (roomId: CafeRoomId) => {
    setActiveRoomId(roomId);
    setActiveSeat(null);
    setActiveWhisper(null); // Clear active whisper on room switch so bubbles never duplicate across rooms
    setSavedWalkPos(CAFE_ROOMS[roomId].spawnPoint);
    setInspectionToast(null);
    setMode('walk');
    try {
      localStorage.setItem('dpc_cafe_room', roomId);
    } catch {}
    if (soundState.isPlaying) {
      soundEngine.playRoomPreset(CAFE_ROOMS[roomId].soundPreset);
    }
  };

  const handleSitAtSeat = useCallback((seat: RoomSeat, playerPos: { x: number; y: number }) => {
    setSavedWalkPos(playerPos);
    setActiveSeat(seat);
    setInspectionToast(null);
    setMode('seated');
  }, []);

  const handleStandUp = useCallback(() => {
    setMode('walk');
  }, []);

  const handleSwitchAtmosphere = useCallback(
    (roomId: CafeRoomId) => {
      if (roomId === activeRoomId) return;
      soundEngine.playChime(523.25);
      setActiveRoomId(roomId);
      setActiveWhisper(null);
      setInspectionToast(null);
      if (mode === 'seated') {
        const nextSeat = CAFE_ROOMS[roomId].seats[0] || null;
        setActiveSeat(nextSeat);
      }
      try {
        localStorage.setItem('dpc_cafe_room', roomId);
      } catch {}
      if (soundState.isPlaying) {
        soundEngine.playRoomPreset(CAFE_ROOMS[roomId].soundPreset);
      }
    },
    [activeRoomId, mode, soundState.isPlaying]
  );

  const handleRequestShareTable = useCallback(
    (seat: RoomSeat, playerPos: { x: number; y: number }) => {
      setSavedWalkPos(playerPos);
      setInspectionToast({
        title: `Shared Table · ${seat.occupiedBy || 'Resident Reader'}`,
        note: `“Pull up the opposite chair — ${seat.whisper}”`,
        actionLabel: 'Share This Table',
        onAction: () => {
          setActiveSeat(seat);
          setInspectionToast(null);
          setMode('seated');
        },
      });
    },
    []
  );

  const handleInteractNpc = useCallback(
    (npc: DemoNpcPatron) => {
      const line = npc.thoughts[npcDialogueIdx % npc.thoughts.length];
      setNpcDialogueIdx(prev => prev + 1);
      setInspectionToast({
        title: `${npc.name} · ${npc.roleLabel} (Reading: ${npc.readingBook})`,
        note: `“${line}”`,
      });
    },
    [npcDialogueIdx]
  );

  // Sync seat / reading activity transitions immediately to Presence
  useEffect(() => {
    if (mode === 'select' || !user?.id || presenceStatus !== 'connected') return;
    const pos =
      mode === 'seated' && activeSeat
        ? { x: activeSeat.x, y: activeSeat.y }
        : savedWalkPos || CAFE_ROOMS[activeRoomId].spawnPoint;

    cafePresenceService.trackActivityChange({
      username: user.username || 'poet',
      displayName: profile?.display_name || user.displayName || 'Member',
      avatarConfig: profile?.avatar_config || {},
      x: pos.x,
      y: pos.y,
      facing: activeSeat?.facing || 'right',
      isWalking: false,
      activity: mode === 'seated' ? 'seated' : grabbedBook ? 'reading' : 'exploring',
      seatId: mode === 'seated' ? activeSeat?.id ?? null : null,
      readingTitle: grabbedBook?.title ?? null,
    });
  }, [mode, activeSeat?.id, grabbedBook?.id, presenceStatus]);

  const handlePositionChange = useCallback(
    (pos: { x: number; y: number; facing: 'left' | 'right'; isWalking: boolean }) => {
      if (!user?.id) return;
      cafePresenceService.updateSelfState({
        username: user.username || 'poet',
        displayName: profile?.display_name || user.displayName || 'Member',
        avatarConfig: profile?.avatar_config || {},
        x: pos.x,
        y: pos.y,
        facing: pos.facing,
        isWalking: pos.isWalking,
        activity: mode === 'seated' ? 'seated' : grabbedBook ? 'reading' : 'exploring',
        seatId: activeSeat?.id ?? null,
        readingTitle: grabbedBook?.title ?? null,
      });
    },
    [user?.id, user?.username, user?.displayName, profile?.display_name, profile?.avatar_config, mode, grabbedBook, activeSeat?.id]
  );

  const handleInteractMember = useCallback(
    async (member: CafeMemberPresence) => {
      if (!user?.id) {
        setInspectionToast({
          title: `@${member.username}`,
          note: 'Sign in to greet fellow club members in the café.',
        });
        return;
      }
      const isSeated = member.activity === 'seated';
      const msg = isSeated
        ? `May I share your table, @${member.username}?`
        : `Warm evening, @${member.username}. Enjoying the rain?`;
      await cafePresenceService.sendMemberInteraction(
        member.userId,
        user.username || 'poet',
        isSeated ? 'share_table' : 'greet',
        msg
      );
      if (isSeated) {
        await community.handleRequestTableShare(
          member.userId,
          member.displayName,
          member.seatId ?? null,
          msg
        );
      }
      setInspectionToast({
        title: `Sent to @${member.username}`,
        note: msg,
      });
    },
    [user?.id, user?.username, community.handleRequestTableShare]
  );

  const handleInspectObject = useCallback(
    (obj: RoomInteractiveObject) => {
      if (obj.kind === 'noticeboard') {
        setNoticeboardOpen(true);
        return;
      }

      if (obj.actionType === 'open_whispers') {
        setWhispersOpen(true);
        setInspectionToast({
          title: obj.label,
          note: obj.inspectionNote,
        });
        return;
      }

      if (obj.actionType === 'toggle_audio') {
        if (!soundState.isPlaying) {
          soundEngine.playRoomPreset(activeRoom.soundPreset);
        } else {
          soundEngine.togglePlayPause();
        }
        setInspectionToast({
          title: obj.label,
          note: !soundState.isPlaying
            ? `${obj.inspectionNote} (Room ambience started)`
            : `${obj.inspectionNote} (Ambience paused)`,
        });
        return;
      }

      if (obj.actionType === 'open_library' || obj.kind === 'bookshelf') {
        setBooksDrawerOpen(true);
        return;
      }

      setInspectionToast({
        title: obj.label,
        note: obj.inspectionNote,
      });
    },
    [activeRoom.soundPreset, soundState.isPlaying]
  );

  const handlePublishWhisper = useCallback(
    (rawText: string, expiryOption: WhisperExpiryOption) => {
      const cleaned = rawText.trim().slice(0, ROOM_WHISPER_MAX_LENGTH);
      if (!cleaned) return;
      soundEngine.playClick();
      const now = Date.now();
      const expiresAt =
        expiryOption === 'session' ? null : now + EXPIRY_DURATION_MS[expiryOption];

      setActiveWhisper({
        id: `rw-${activeRoomId}-${now}`,
        roomId: activeRoomId,
        authorId: user?.id || 'local-reader',
        authorName: userHandle,
        text: cleaned,
        createdAt: now,
        expiresAt,
        expiryOption,
        isSelf: true,
      });
      if (user?.id) {
        void community.handlePublishWhisper(cleaned, expiryOption);
      }
    },
    [activeRoomId, user?.id, userHandle, community.handlePublishWhisper]
  );

  const handleClearWhisper = useCallback(() => {
    soundEngine.playClick();
    setActiveWhisper(null);
    if (user?.id) {
      void community.handleClearWhisper();
    }
  }, [user?.id, community.handleClearWhisper]);

  const handleToggleMuteAuthor = useCallback(
    (authorId: string) => {
      soundEngine.playClick();
      community.handleToggleMuteAuthor(authorId);
    },
    [community.handleToggleMuteAuthor]
  );

  const handleReportWhisper = useCallback((whisperId: string) => {
    soundEngine.playClick();
    setReportedWhisperIds(prev => (prev.includes(whisperId) ? prev : [...prev, whisperId]));
  }, []);

  if (mode === 'select') {
    return (
      <CafeRoomSelect
        onEnterRoom={handleEnterRoom}
        activeTimerSeconds={timerSeconds}
      />
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-5 lg:py-8 space-y-4">
      {/* Top Room Navigation & Atmosphere Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#B59C84]/60">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              setActiveWhisper(null); // Leaving room clears active Room Whisper
              setMode('select');
              setActiveSeat(null);
            }}
            className="btn-secondary text-xs py-1.5 px-3"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Rooms</span>
          </button>

          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-editorial text-2xl sm:text-3xl font-normal text-[#2E2118]">
                {activeRoom.name}
              </h1>
              <span className="font-mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded bg-[#EFE2CF] border border-[#B59C84] text-[#684F38]">
                {mode === 'seated' && activeSeat
                  ? `Seated · ${activeSeat.label}`
                  : 'Exploring'}
              </span>
              {grabbedBook && (
                <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#3A4435] text-[#FAF3E8]">
                  Reading: {grabbedBook.title}
                </span>
              )}
              <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#1B1410] text-[#E4A853] border border-[#7C5C40]">
                {presenceStatus === 'connected'
                  ? `Live · ${remoteMembers.length + 1} in room`
                  : 'Local Sanctuary'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 mt-1">
              {(['athenaeum', 'conservatory', 'nocturne'] as CafeRoomId[]).map(rId => (
                <button
                  key={rId}
                  type="button"
                  onClick={() => handleSwitchAtmosphere(rId)}
                  aria-pressed={activeRoomId === rId}
                  className={`px-2 py-0.5 rounded font-mono text-[10px] uppercase tracking-wider border cursor-pointer transition-colors ${
                    activeRoomId === rId
                      ? 'bg-[#6E3E44] text-[#FAF3E8] border-[#2E2118]'
                      : 'bg-[#FCF7EE] text-[#684F38] border-[#B59C84] hover:border-[#2E2118]'
                  }`}
                >
                  {CAFE_ROOMS[rId].name.replace('The ', '')}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Controls: Timer Badge, Sound, Quiet Mode, Whispers */}
        <div className="flex flex-wrap items-center gap-2">
          {timerSeconds > 0 && (
            <div className="px-2.5 py-1.5 rounded bg-[#6E3E44] text-[#FAF3E8] border border-[#2E2118] font-mono text-xs font-semibold flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-[#E4A853]" />
              <span>
                {Math.floor(timerSeconds / 60).toString().padStart(2, '0')}:
                {(timerSeconds % 60).toString().padStart(2, '0')}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              if (!soundState.isPlaying) soundEngine.playRoomPreset(activeRoom.soundPreset);
              else soundEngine.togglePlayPause();
            }}
            className={`px-3 py-1.5 rounded border-2 font-sans text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
              soundState.isPlaying && !soundState.isMuted
                ? 'bg-[#3A4435] text-[#FAF3E8] border-[#2E2118]'
                : 'bg-[#FCF7EE] text-[#2E2118] border-[#B59C84]'
            }`}
          >
            {soundState.isPlaying && !soundState.isMuted ? (
              <Volume2 className="w-3.5 h-3.5 text-[#E4A853]" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" />
            )}
            <span>{soundState.isPlaying ? 'Sound On' : 'Play Sound'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              setQuietMode(prev => !prev);
            }}
            className={`px-3 py-1.5 rounded border-2 font-sans text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
              quietMode
                ? 'bg-[#6E3E44] text-[#FAF3E8] border-[#2E2118]'
                : 'bg-[#FCF7EE] text-[#2E2118] border-[#B59C84]'
            }`}
          >
            {quietMode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{quietMode ? 'Quiet Mode' : 'Quiet Off'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              setWhispersOpen(prev => !prev);
            }}
            className={`px-3 py-1.5 rounded border-2 font-sans text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
              activeWhisper
                ? 'bg-[#6E3E44] text-[#FAF3E8] border-[#2E2118]'
                : 'bg-[#FCF7EE] text-[#2E2118] border-[#B59C84] hover:border-[#2E2118]'
            }`}
          >
            <MessageSquare className={`w-3.5 h-3.5 ${activeWhisper ? 'text-[#E4A853]' : 'text-[#6E3E44]'}`} />
            <span>{activeWhisper ? 'Whispering' : 'Whisper'}</span>
          </button>
        </div>
      </div>

      {/* Main Play / First-Person Viewport + Optional Collapsible Room Whisper Composer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className={whispersOpen ? 'lg:col-span-8' : 'lg:col-span-12'}>
          <AnimatePresence mode="wait">
            {mode === 'walk' ? (
              <motion.div
                key={`walk-${activeRoomId}`}
                initial={{ opacity: 0, scale: 0.99 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 1.02 }}
                transition={{ duration: 0.25 }}
              >
                <CafeWalkableRoom
                  room={activeRoom}
                  quietMode={quietMode}
                  initialPosition={savedWalkPos}
                  playerWhisper={activeWhisper && activeWhisper.roomId === activeRoomId ? activeWhisper : null}
                  residentWhispers={combinedRoomWhispers}
                  mutedAuthorIds={community.mutedAuthorIds}
                  remoteMembers={remoteMembers}
                  onPositionChange={handlePositionChange}
                  onInteractMember={handleInteractMember}
                  onSitAtSeat={handleSitAtSeat}
                  onInspectObject={handleInspectObject}
                  onInteractNpc={handleInteractNpc}
                  onRequestShareTable={handleRequestShareTable}
                />
              </motion.div>
            ) : (
              activeSeat && (
                <motion.div
                  key={`seat-${activeRoomId}-${activeSeat.id}`}
                  initial={{ opacity: 0, scale: 0.97 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.3 }}
                >
                  <CafeFirstPersonDesk
                    room={activeRoom}
                    seat={activeSeat}
                    soundState={soundState}
                    timerSeconds={timerSeconds}
                    timerRunning={timerRunning}
                    activeWhisper={activeWhisper && activeWhisper.roomId === activeRoomId ? activeWhisper : null}
                    onOpenWhispers={() => setWhispersOpen(true)}
                    onStartTimer={handleStartTimer}
                    onToggleTimer={() => setTimerRunning(prev => !prev)}
                    onResetTimer={() => {
                      setTimerRunning(false);
                      setTimerSeconds(0);
                    }}
                    selectedTrinket={selectedTrinket}
                    onSelectTrinket={handleSelectTrinket}
                    onStandUp={handleStandUp}
                  />
                </motion.div>
              )
            )}
          </AnimatePresence>

          {/* Incoming Table-Share Invitation Banner (visible even when drawer is closed) */}
          <AnimatePresence>
            {incomingInvites.length > 0 && (
              <motion.div
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }}
                className="mt-3 p-3.5 rounded-lg bg-[#F5ECDE] border-2 border-[#6E3E44] shadow-[3px_3px_0px_#2E2118] flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2.5">
                  <Users className="w-4 h-4 text-[#6E3E44] mt-0.5 flex-shrink-0" />
                  <div>
                    <span className="font-mono text-[11px] font-semibold text-[#6E3E44] uppercase tracking-wider block">
                      Table-Share Invitation
                    </span>
                    <p className="text-sm font-sans text-[#2E2118]">
                      <strong>{incomingInvites[0].requesterName}</strong> invites you to share a table
                      {incomingInvites[0].note ? ` — “${incomingInvites[0].note}”` : '.'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={community.respondingRequestIds.includes(incomingInvites[0].id)}
                    onClick={() => void handleRespondTableInvite(incomingInvites[0], 'accepted')}
                    className="btn-primary text-xs py-1.5 px-3 flex items-center gap-1 disabled:opacity-45"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Accept</span>
                  </button>
                  <button
                    type="button"
                    disabled={community.respondingRequestIds.includes(incomingInvites[0].id)}
                    onClick={() => void handleRespondTableInvite(incomingInvites[0], 'declined')}
                    className="btn-secondary text-xs py-1.5 px-3 disabled:opacity-45"
                  >
                    Decline
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDismissedInviteIds(prev => [...prev, incomingInvites[0].id])
                    }
                    className="p-1 rounded hover:bg-[#EFE2CF] cursor-pointer"
                    aria-label="Dismiss table-share invitation"
                  >
                    <X className="w-4 h-4 text-[#684F38]" />
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Object Inspection Dialogue Banner */}
          <AnimatePresence>
            {inspectionToast && (
              <motion.div
                role="status"
                aria-live="polite"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }}
                className="mt-3 p-3.5 rounded-lg bg-[#FCF7EE] border-2 border-[#2E2118] shadow-[3px_3px_0px_#2E2118] flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2.5">
                  <Sparkles className="w-4 h-4 text-[#6E3E44] mt-0.5 flex-shrink-0" />
                  <div>
                    <span className="font-mono text-[11px] font-medium text-[#6E3E44] uppercase tracking-wider block">
                      {inspectionToast.title}
                    </span>
                    <p className="text-sm font-sans text-[#2E2118]">{inspectionToast.note}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {inspectionToast.actionLabel && inspectionToast.onAction && (
                    <button
                      type="button"
                      onClick={inspectionToast.onAction}
                      className="btn-primary text-xs py-1.5 px-3"
                    >
                      {inspectionToast.actionLabel}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setInspectionToast(null)}
                    className="p-1 rounded hover:bg-[#EFE2CF] cursor-pointer"
                    aria-label="Dismiss inspection note"
                  >
                    <X className="w-4 h-4 text-[#684F38]" />
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Collapsible Room Whisper & Community Drawer */}
        {whispersOpen && (
          <div className="lg:col-span-4">
            <RoomWhisperComposer
              room={activeRoom}
              userHandle={userHandle}
              currentUserId={user?.id ?? null}
              activeWhisper={activeWhisper && activeWhisper.roomId === activeRoomId ? activeWhisper : null}
              roomResidentsWhispers={combinedRoomWhispers}
              mutedAuthorIds={community.mutedAuthorIds}
              reportedWhisperIds={reportedWhisperIds}
              quietMode={quietMode}
              onPublishWhisper={handlePublishWhisper}
              onClearWhisper={handleClearWhisper}
              onToggleMuteAuthor={handleToggleMuteAuthor}
              onReportWhisper={(whisperId) => handleReportWhisper(whisperId)}
              onClose={() => setWhispersOpen(false)}
              chatMessages={community.messages}
              hasMoreMessages={community.hasMoreMessages}
              chatLoading={community.chatLoading}
              chatError={community.chatError}
              communityError={community.communityError}
              schemaPending={community.schemaPending}
              actionFeedback={community.actionFeedback}
              presenceStatus={presenceStatus}
              onSendChatMessage={community.handleSendChatMessage}
              onDeleteChatMessage={community.handleDeleteChatMessage}
              onLoadOlderMessages={community.loadOlderMessages}
              readingTogether={community.readingTogether}
              currentBookTitle={grabbedBook?.title ?? null}
              onJoinReadingTogether={(title, status) =>
                community.handleJoinReadingTogether(title, status, resolveValidWorkId(grabbedBook?.id))
              }
              onLeaveReadingTogether={community.handleLeaveReadingTogether}
              tableRequests={community.tableRequests}
              respondingRequestIds={community.respondingRequestIds}
              onRespondTableShare={async (requestId, action) => {
                const req = community.tableRequests.find(r => r.id === requestId);
                if (req && (action === 'accepted' || action === 'declined')) {
                  await handleRespondTableInvite(req, action);
                } else {
                  await community.handleRespondTableShare(requestId, action);
                }
              }}
              onSubmitReport={community.handleReport}
            />
          </div>
        )}
      </div>
      <CafeBookDrawer
        isOpen={booksDrawerOpen}
        currentBookId={grabbedBook?.id}
        onGrabBook={book => setGrabbedBook(book)}
        onClose={() => setBooksDrawerOpen(false)}
      />

      <CafeNoticeboardModal
        isOpen={noticeboardOpen}
        room={activeRoom}
        residentWhispers={combinedRoomWhispers}
        notices={community.notices}
        gatherings={community.gatherings}
        currentUserId={user?.id ?? null}
        onCreateNotice={community.handleCreateNotice}
        onDeleteNotice={community.handleDeleteNotice}
        onCreateGathering={community.handleCreateGathering}
        onCancelGathering={community.handleCancelGathering}
        onRsvpGathering={community.handleRsvpGathering}
        onOpenWhispers={() => setWhispersOpen(true)}
        onClose={() => setNoticeboardOpen(false)}
      />
    </div>
  );
};
