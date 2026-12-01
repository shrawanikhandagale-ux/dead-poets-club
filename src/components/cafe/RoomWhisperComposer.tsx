import React, { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import {
  BookOpen,
  Check,
  Flag,
  MessageSquare,
  Send,
  Shield,
  Sparkles,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  CAFE_CHAT_MAX_LENGTH,
  CafeChatMessage,
  CafeRoomDefinition,
  ROOM_WHISPER_MAX_LENGTH,
  ReadingTogetherSession,
  ReadingTogetherStatus,
  ReportReason,
  ReportTargetType,
  RoomWhisper,
  TableShareRequest,
  WhisperExpiryOption,
} from './cafeTypes';
import { PixelSpeechBubble } from './PixelSpeechBubble';
import { useTypewriterSound } from '../../hooks/useTypewriterSound';

interface RoomWhisperComposerProps {
  room: CafeRoomDefinition;
  userHandle: string;
  currentUserId?: string | null;
  activeWhisper: RoomWhisper | null;
  roomResidentsWhispers: RoomWhisper[];
  mutedAuthorIds: string[];
  reportedWhisperIds: string[];
  quietMode: boolean;
  onPublishWhisper: (text: string, expiryOption: WhisperExpiryOption) => void;
  onClearWhisper: () => void;
  onToggleMuteAuthor: (authorId: string) => void;
  onReportWhisper: (whisperId: string, authorName: string) => void;
  onClose: () => void;
  // Phase 7 Café Community & Realtime props
  chatMessages?: CafeChatMessage[];
  hasMoreMessages?: boolean;
  chatLoading?: boolean;
  chatError?: string | null;
  communityError?: string | null;
  schemaPending?: boolean;
  actionFeedback?: string | null;
  presenceStatus?: 'connected' | 'disconnected' | 'local';
  onSendChatMessage?: (body: string) => Promise<boolean>;
  onDeleteChatMessage?: (messageId: string) => Promise<void>;
  onLoadOlderMessages?: () => Promise<void>;
  readingTogether?: ReadingTogetherSession[];
  currentBookTitle?: string | null;
  onJoinReadingTogether?: (bookTitle: string, status: ReadingTogetherStatus) => Promise<void>;
  onLeaveReadingTogether?: () => Promise<void>;
  tableRequests?: TableShareRequest[];
  respondingRequestIds?: string[];
  onRespondTableShare?: (requestId: string, action: 'accepted' | 'declined' | 'cancelled') => Promise<unknown>;
  onSubmitReport?: (
    targetType: ReportTargetType,
    targetId: string,
    reason: ReportReason,
    reportedUserId?: string | null
  ) => Promise<boolean>;
}

type DrawerTab = 'chat' | 'whisper' | 'reading';

const EXPIRY_OPTIONS: { value: WhisperExpiryOption; label: string }[] = [
  { value: '15m', label: '15m' },
  { value: '30m', label: '30m' },
  { value: '1h', label: '1h' },
  { value: 'session', label: 'Until leave' },
];

const formatRemaining = (expiresAt: number | null): string => {
  if (!expiresAt) return 'Active while in room';
  const diffMs = Math.max(0, expiresAt - Date.now());
  const mins = Math.ceil(diffMs / 60000);
  if (mins <= 1) return '<1 min left';
  return `${mins} min left`;
};

const formatChatTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};

/**
 * RoomWhisperComposer
 * Unified Phase 7 Café Community Drawer:
 *  - Shared Café Chat Cloud (room-scoped realtime chat, distinct from NPC dialogue)
 *  - Room Whisper (single floating pixel bubble above avatar)
 *  - Reading Circle & Table-Share Invites
 */
export const RoomWhisperComposer: React.FC<RoomWhisperComposerProps> = ({
  room,
  userHandle,
  currentUserId,
  activeWhisper,
  roomResidentsWhispers,
  mutedAuthorIds,
  reportedWhisperIds,
  quietMode,
  onPublishWhisper,
  onClearWhisper,
  onToggleMuteAuthor,
  onReportWhisper,
  onClose,
  chatMessages = [],
  hasMoreMessages = false,
  chatLoading = false,
  chatError = null,
  communityError = null,
  schemaPending = false,
  actionFeedback = null,
  presenceStatus = 'local',
  onSendChatMessage,
  onDeleteChatMessage,
  onLoadOlderMessages,
  readingTogether = [],
  currentBookTitle,
  onJoinReadingTogether,
  onLeaveReadingTogether,
  tableRequests = [],
  respondingRequestIds = [],
  onRespondTableShare,
  onSubmitReport,
}) => {
  const [activeTab, setActiveTab] = useState<DrawerTab>('chat');
  const [draft, setDraft] = useState(activeWhisper?.text ?? '');
  const [chatDraft, setChatDraft] = useState('');
  const [bookDraft, setBookDraft] = useState(currentBookTitle ?? '');
  const [expiryOption, setExpiryOption] = useState<WhisperExpiryOption>(
    activeWhisper?.expiryOption ?? '30m'
  );
  const [reportBanner, setReportBanner] = useState<string | null>(null);
  const typewriter = useTypewriterSound();

  useEffect(() => {
    setDraft(activeWhisper?.text ?? '');
    if (activeWhisper?.expiryOption) {
      setExpiryOption(activeWhisper.expiryOption);
    }
  }, [activeWhisper, room.id]);

  useEffect(() => {
    if (currentBookTitle) setBookDraft(currentBookTitle);
  }, [currentBookTitle]);

  const trimmedWhisper = draft.trim();
  const canPublishWhisper =
    trimmedWhisper.length > 0 && trimmedWhisper.length <= ROOM_WHISPER_MAX_LENGTH;
  const previewText =
    trimmedWhisper || activeWhisper?.text || 'Quietly ruining another page corner.';

  const trimmedChat = chatDraft.trim();
  const canSendChat =
    Boolean(onSendChatMessage) &&
    trimmedChat.length > 0 &&
    trimmedChat.length <= CAFE_CHAT_MAX_LENGTH;

  const visibleMessages = chatMessages.filter(m => !mutedAuthorIds.includes(m.authorId));
  const pendingRequests = tableRequests.filter(r => r.status === 'pending');
  const myReadingSession = readingTogether.find(s => currentUserId && s.userId === currentUserId);

  const handleWhisperSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canPublishWhisper) return;
    onPublishWhisper(trimmedWhisper, expiryOption);
  };

  const handleChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSendChat || !onSendChatMessage) return;
    const ok = await onSendChatMessage(trimmedChat);
    if (ok) setChatDraft('');
  };

  return (
    <aside
      aria-label="Café Community Drawer"
      className="catalog-card p-4 bg-[#FCF7EE] text-[#2E2118] flex flex-col gap-3 max-h-[640px] overflow-y-auto"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 border-b border-dashed border-[#B59C84] pb-2.5">
        <div>
          <div className="flex items-center gap-1.5">
            <MessageSquare className="w-4 h-4 text-[#6E3E44]" />
            <h2 className="font-editorial text-2xl text-[#2E2118]">
              {room.name}
            </h2>
          </div>
          <p className="font-mono text-[10px] text-[#684F38] mt-0.5">
            {presenceStatus === 'connected' ? 'Live Room Channel' : 'Local Sanctuary'} ·{' '}
            {pendingRequests.length > 0
              ? `${pendingRequests.length} table invite${pendingRequests.length > 1 ? 's' : ''}`
              : 'Shared Community Cloud'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-[#EFE2CF] text-[#684F38] cursor-pointer"
          aria-label="Close Room Whisper drawer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-3 gap-1 bg-[#EFE2CF] p-1 rounded border border-[#C5AF98]">
        {(
          [
            { id: 'chat', label: 'Café Chat', icon: MessageSquare },
            { id: 'whisper', label: 'Whisper', icon: Sparkles },
            { id: 'reading', label: 'Circle', icon: BookOpen },
          ] as const
        ).map(tab => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-2 py-1.5 rounded font-sans text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                isActive
                  ? 'bg-[#6E3E44] text-[#FAF3E8]'
                  : 'text-[#5A422E] hover:bg-[#E4D2BA]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {schemaPending && (
        <div className="p-2 rounded bg-[#FFF4E0] border border-[#B59C84] text-[11px] text-[#5A422E]">
          Local-only preview: shared persistence is offline until the Phase 7 migration is applied.
        </div>
      )}

      {!currentUserId && (
        <div className="p-2 rounded bg-[#F5ECDE] border border-[#C5AF98] text-[11px] text-[#5A422E]">
          Sign in to post messages, share tables, or submit reports.
          <NavLink to="/login?returnTo=/cafe" className="font-semibold text-[#6E3E44] underline ml-1.5">
            Sign in
          </NavLink>
        </div>
      )}

      {presenceStatus === 'disconnected' && (
        <div className="p-2 rounded bg-[#F8E7E7] border border-[#6E3E44]/40 text-[11px] text-[#6E3E44]">
          Connection interrupted — changes may not save until reconnected.
        </div>
      )}

      {(communityError || actionFeedback) && (
        <div className="p-2 rounded bg-[#EFE2CF] border border-[#6E3E44]/50 text-xs text-[#2E2118]">
          {actionFeedback || communityError}
        </div>
      )}

      {reportBanner && (
        <div className="p-2 rounded bg-[#EFE2CF] border border-[#6E3E44]/50 text-xs text-[#2E2118] flex items-center justify-between gap-2">
          <span>{reportBanner}</span>
          <button
            type="button"
            onClick={() => setReportBanner(null)}
            className="text-xs font-sans font-semibold text-[#6E3E44] cursor-pointer"
          >
            OK
          </button>
        </div>
      )}

      {/* TAB 1: SHARED CAFÉ CHAT CLOUD */}
      {activeTab === 'chat' && (
        <div className="flex flex-col gap-2.5">
          <div className="p-2 rounded bg-[#F5ECDE] border border-[#D4C0A9] text-[11px] text-[#5A422E] flex items-center justify-between">
            <span>Shared member chat inside {room.name}</span>
            <span className="font-mono text-[10px] text-[#6E3E44]">
              {visibleMessages.length} msg{visibleMessages.length === 1 ? '' : 's'}
            </span>
          </div>

          {hasMoreMessages && onLoadOlderMessages && (
            <button
              type="button"
              onClick={() => void onLoadOlderMessages()}
              className="btn-secondary text-[11px] py-1 px-2 self-center"
            >
              Load earlier messages
            </button>
          )}

          <div className="space-y-2 max-h-[270px] overflow-y-auto pr-1">
            {chatLoading && visibleMessages.length === 0 ? (
              <p className="text-xs text-[#684F38] italic py-6 text-center">
                Listening to the room...
              </p>
            ) : visibleMessages.length === 0 ? (
              <div className="py-6 text-center space-y-1 bg-[#FFFDF9] rounded border border-dashed border-[#CDB8A1] px-3">
                <p className="text-xs font-semibold text-[#5A422E]">
                  Quiet tables in {room.name}.
                </p>
                <p className="text-[11px] text-[#8C7158]">
                  Share a thought, poem line, or reading check-in with fellow members.
                </p>
              </div>
            ) : (
              visibleMessages.map(msg => {
                const isOwn = Boolean(currentUserId && msg.authorId === currentUserId);
                return (
                  <div
                    key={msg.id}
                    className={`p-2.5 rounded border text-xs space-y-1 ${
                      isOwn
                        ? 'bg-[#F7EFE3] border-[#6E3E44]/50'
                        : 'bg-[#FFFDF9] border-[#CDB8A1]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="font-sans font-semibold text-[#6E3E44] truncate">
                          {msg.authorName}
                        </span>
                        <span className="font-mono text-[10px] text-[#8C7158]">
                          {formatChatTime(msg.createdAt)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        {isOwn && onDeleteChatMessage ? (
                          <button
                            type="button"
                            onClick={() => void onDeleteChatMessage(msg.id)}
                            aria-label="Delete message"
                            title="Delete message"
                            className="p-1 rounded text-[#6E3E44] hover:bg-[#EFE2CF] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => onToggleMuteAuthor(msg.authorId)}
                              aria-label={`Mute ${msg.authorName}`}
                              title="Mute member"
                              className="p-1 rounded text-[#684F38] hover:bg-[#EFE2CF] cursor-pointer"
                            >
                              <VolumeX className="w-3 h-3" />
                            </button>
                            {onSubmitReport && (
                              <button
                                type="button"
                                onClick={async () => {
                                  const ok = await onSubmitReport('message', msg.id, 'inappropriate', msg.authorId);
                                  if (ok) {
                                    setReportBanner(`Reported message from ${msg.authorName} privately.`);
                                  } else {
                                    setReportBanner('Unable to submit report. Please sign in or try again.');
                                  }
                                }}
                                aria-label={`Report message from ${msg.authorName}`}
                                title="Report message"
                                className="p-1 rounded text-[#684F38] hover:text-[#6E3E44] hover:bg-[#EFE2CF] cursor-pointer"
                              >
                                <Flag className="w-3 h-3" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-[#2E2118] leading-snug break-words">{msg.body}</p>
                  </div>
                );
              })
            )}
          </div>

          {chatError && (
            <p className="text-[11px] font-medium text-[#6E3E44] bg-[#F8E7E7] border border-[#6E3E44]/40 rounded px-2.5 py-1.5">
              {chatError}
            </p>
          )}

          <form onSubmit={e => void handleChatSubmit(e)} className="space-y-2 pt-1 border-t border-dashed border-[#B59C84]">
            <div className="flex items-center justify-between">
              <label htmlFor="cafe-chat-input" className="font-sans text-xs font-semibold text-[#684F38]">
                Post to {room.name}
              </label>
              <span className="font-mono text-[10px] text-[#8C7158]">
                {chatDraft.length}/{CAFE_CHAT_MAX_LENGTH}
              </span>
            </div>
            <div className="flex gap-1.5">
              <input
                id="cafe-chat-input"
                type="text"
                maxLength={CAFE_CHAT_MAX_LENGTH}
                value={chatDraft}
                onChange={e => setChatDraft(e.target.value.slice(0, CAFE_CHAT_MAX_LENGTH))}
                onKeyDown={typewriter.handleKeyDown}
                placeholder={currentUserId ? 'Say hello to the room...' : 'Sign in to join café chat'}
                disabled={!currentUserId}
                className="flex-1 px-2.5 py-1.5 text-xs font-sans bg-[#FFFDF9] border-2 border-[#B59C84] rounded text-[#2E2118] placeholder:text-[#9A816A] focus:outline-none focus:border-[#6E3E44] disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={!currentUserId || !canSendChat}
                aria-label="Send café chat message"
                className="btn-primary text-xs px-3 py-1.5 disabled:opacity-45"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 2: ROOM WHISPER */}
      {activeTab === 'whisper' && (
        <div className="flex flex-col gap-3">
          {/* Live Speech Bubble Preview */}
          <div className="rounded-md bg-[#2A1F18] border border-[#1B1410] px-3 py-4 flex flex-col items-center justify-center relative overflow-hidden">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#DFC9AA]/75 mb-2">
              {activeWhisper ? `Live · ${formatRemaining(activeWhisper.expiresAt)}` : 'Bubble Preview'}
            </span>
            <PixelSpeechBubble
              text={previewText}
              authorLabel={userHandle}
              isSelf={true}
              maxWidthClass="max-w-[220px]"
            />
            {quietMode && (
              <span className="mt-2 font-sans text-xs text-[#E4A853]">
                Quiet Mode is hiding other residents&apos; bubbles.
              </span>
            )}
          </div>

          <form onSubmit={handleWhisperSubmit} className="space-y-2.5">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="room-whisper-input"
                  className="font-sans text-xs font-semibold text-[#684F38]"
                >
                  Your active whisper
                </label>
                <span
                  className={`font-mono text-[11px] ${
                    draft.length >= ROOM_WHISPER_MAX_LENGTH ? 'text-[#6E3E44] font-semibold' : 'text-[#8C7158]'
                  }`}
                >
                  {draft.length}/{ROOM_WHISPER_MAX_LENGTH}
                </span>
              </div>
              <textarea
                id="room-whisper-input"
                rows={2}
                maxLength={ROOM_WHISPER_MAX_LENGTH}
                value={draft}
                onChange={e => setDraft(e.target.value.slice(0, ROOM_WHISPER_MAX_LENGTH))}
                onKeyDown={typewriter.handleKeyDown}
                placeholder="What book, mug, or existential detour are you on?"
                className="w-full px-3 py-2 text-xs font-sans bg-[#FFFDF9] border-2 border-[#B59C84] rounded text-[#2E2118] placeholder:text-[#9A816A] focus:outline-none focus:border-[#6E3E44] resize-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="font-sans text-xs font-medium text-[#684F38]">Expires</span>
              <div className="flex flex-wrap items-center gap-1">
                {EXPIRY_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setExpiryOption(opt.value)}
                    className={`px-2 py-0.5 rounded font-mono text-[11px] border cursor-pointer transition-colors ${
                      expiryOption === opt.value
                        ? 'bg-[#6E3E44] text-[#FAF3E8] border-[#2E2118]'
                        : 'bg-[#F7EFE3] text-[#5A422E] border-[#C5AF98] hover:border-[#2E2118]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 pt-0.5">
              <button
                type="submit"
                disabled={!canPublishWhisper}
                className="btn-primary text-xs py-2 px-3 flex-1 justify-center disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{activeWhisper ? 'Update Whisper' : 'Pin Above Head'}</span>
              </button>

              {activeWhisper && (
                <button
                  type="button"
                  onClick={() => {
                    onClearWhisper();
                    setDraft('');
                  }}
                  className="btn-secondary text-xs py-2 px-2.5 text-[#6E3E44]"
                  title="Clear active whisper"
                  aria-label="Clear active whisper"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </form>

          {/* Occupants in Room + Moderation Hooks */}
          <div className="pt-2 border-t border-dashed border-[#B59C84] space-y-2">
            <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-[#684F38] flex items-center gap-1">
              <Shield className="w-3 h-3 text-[#6E3E44]" />
              <span>In This Room ({roomResidentsWhispers.length})</span>
            </span>

            <div className="space-y-2">
              {roomResidentsWhispers.map(w => {
                const isMuted = mutedAuthorIds.includes(w.authorId);
                const isReported = reportedWhisperIds.includes(w.id);
                return (
                  <div
                    key={w.id}
                    className="p-2.5 rounded bg-[#FFFDF9] border border-[#CDB8A1] text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-sans font-semibold text-[#6E3E44] truncate">
                        {w.authorName}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onToggleMuteAuthor(w.authorId)}
                          aria-label={isMuted ? `Unmute ${w.authorName}` : `Mute ${w.authorName}`}
                          className={`px-2 py-0.5 rounded border text-[11px] font-sans font-medium flex items-center gap-1 cursor-pointer ${
                            isMuted
                              ? 'bg-[#6E3E44] text-[#FAF3E8] border-[#2E2118]'
                              : 'bg-[#F7EFE3] text-[#5A422E] border-[#C5AF98] hover:border-[#2E2118]'
                          }`}
                        >
                          {isMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                          <span>{isMuted ? 'Muted' : 'Mute'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isReported}
                          onClick={async () => {
                            onReportWhisper(w.id, w.authorName);
                            if (w.isDemo) {
                              setReportBanner(`Hid resident bubble from ${w.authorName} locally.`);
                              return;
                            }
                            if (!onSubmitReport) {
                              setReportBanner('Unable to submit report right now.');
                              return;
                            }
                            const ok = await onSubmitReport('whisper', w.id, 'inappropriate', w.authorId);
                            setReportBanner(
                              ok
                                ? `Flagged ${w.authorName}'s whisper for moderation.`
                                : 'Unable to submit report. Please sign in or try again.'
                            );
                          }}
                          aria-label={`Report ${w.authorName}`}
                          className="p-1 rounded border border-[#C5AF98] bg-[#F7EFE3] text-[#684F38] hover:border-[#6E3E44] hover:text-[#6E3E44] disabled:opacity-45 cursor-pointer"
                        >
                          <Flag className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    <p className={`text-[11px] leading-snug ${isMuted ? 'line-through text-[#9A816A]' : 'text-[#2E2118]'}`}>
                      {w.text}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: READING TOGETHER & TABLE-SHARING INVITES */}
      {activeTab === 'reading' && (
        <div className="flex flex-col gap-3">
          {/* Table-Sharing Invites */}
          {pendingRequests.length > 0 && onRespondTableShare && (
            <div className="space-y-2 p-2.5 rounded bg-[#F5ECDE] border border-[#6E3E44]/40">
              <span className="font-mono text-[10px] uppercase tracking-wider text-[#6E3E44] font-semibold flex items-center gap-1">
                <Users className="w-3 h-3" /> Pending Table Invites ({pendingRequests.length})
              </span>
              {pendingRequests.map(req => {
                const isRecipient = currentUserId === req.recipientId;
                const isBusy = respondingRequestIds.includes(req.id);
                return (
                  <div key={req.id} className="p-2 rounded bg-[#FFFDF9] border border-[#CDB8A1] text-xs space-y-1.5">
                    <div className="font-semibold text-[#2E2118]">
                      {isRecipient
                        ? `${req.requesterName} asks to share a table`
                        : `Waiting for ${req.recipientName}`}
                    </div>
                    {req.note && <p className="text-[11px] text-[#5A422E] italic">“{req.note}”</p>}
                    <div className="flex gap-1.5">
                      {isRecipient ? (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void onRespondTableShare(req.id, 'accepted')}
                            className="btn-primary text-[11px] py-1 px-2 flex items-center gap-1 disabled:opacity-45"
                          >
                            <Check className="w-3 h-3" /> Accept
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void onRespondTableShare(req.id, 'declined')}
                            className="btn-secondary text-[11px] py-1 px-2 disabled:opacity-45"
                          >
                            Decline
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void onRespondTableShare(req.id, 'cancelled')}
                          className="btn-secondary text-[11px] py-1 px-2 disabled:opacity-45"
                        >
                          Cancel Invite
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Reading Together Join/Leave */}
          <div className="p-3 rounded bg-[#FFFDF9] border border-[#CDB8A1] space-y-2">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#684F38] block">
              Quiet Reading Circle · Public Title Only
            </span>
            {myReadingSession ? (
              <div className="space-y-2">
                <p className="text-xs text-[#2E2118]">
                  Reading <strong className="text-[#6E3E44]">{myReadingSession.bookTitle}</strong> alongside the room.
                </p>
                {onLeaveReadingTogether && (
                  <button
                    type="button"
                    onClick={() => void onLeaveReadingTogether()}
                    className="btn-secondary text-xs py-1 px-2.5"
                  >
                    Leave Reading Circle
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <input
                  type="text"
                  value={bookDraft}
                  onChange={e => setBookDraft(e.target.value)}
                  placeholder="Book title you're reading..."
                  disabled={!currentUserId}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#FCF7EE] border border-[#B59C84] rounded text-[#2E2118]"
                />
                {onJoinReadingTogether && (
                  <button
                    type="button"
                    disabled={!currentUserId || !bookDraft.trim()}
                    onClick={() => void onJoinReadingTogether(bookDraft.trim(), 'reading')}
                    className="btn-primary text-xs py-1.5 px-3 w-full justify-center disabled:opacity-45"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Join Quiet Reading</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Active Readers in Room */}
          <div className="space-y-1.5">
            <span className="font-mono text-[10px] uppercase tracking-wider text-[#684F38] block">
              Reading in {room.name} ({readingTogether.length})
            </span>
            {readingTogether.length === 0 ? (
              <p className="text-xs text-[#8C7158] italic">
                No members have joined the reading circle yet.
              </p>
            ) : (
              readingTogether.map(s => (
                <div
                  key={s.id}
                  className="p-2 rounded bg-[#FFFDF9] border border-[#CDB8A1] text-xs flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-[#6E3E44] block truncate">{s.displayName}</span>
                    <span className="text-[11px] text-[#2E2118] truncate block">{s.bookTitle}</span>
                  </div>
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#EFE2CF] text-[#5A422E] uppercase">
                    {s.readingStatus.replace('_', ' ')}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
