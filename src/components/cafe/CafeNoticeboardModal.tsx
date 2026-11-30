import React, { useState } from 'react';
import {
  CafeGathering,
  CafeRoomDefinition,
  CommunityNotice,
  RoomWhisper,
} from './cafeTypes';
import {
  Calendar,
  Check,
  MessageSquare,
  Pin,
  Plus,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { formatLocalGatheringTime, isGatheringPast } from '../../services/cafeCommunityService';

interface CafeNoticeboardModalProps {
  isOpen: boolean;
  room: CafeRoomDefinition;
  residentWhispers: RoomWhisper[];
  notices?: CommunityNotice[];
  gatherings?: CafeGathering[];
  currentUserId?: string | null;
  onCreateNotice?: (
    title: string,
    body: string,
    noticeType?: 'announcement' | 'prompt' | 'etiquette'
  ) => Promise<{ ok: boolean; error: string | null }>;
  onDeleteNotice?: (noticeId: string) => Promise<{ ok: boolean; error: string | null }>;
  onCreateGathering?: (params: {
    title: string;
    description: string;
    bookTitle?: string;
    startsAt: string;
    endsAt: string;
    maxParticipants?: number;
  }) => Promise<{ ok: boolean; error: string | null }>;
  onCancelGathering?: (gatheringId: string) => Promise<{ ok: boolean; error: string | null }>;
  onRsvpGathering?: (gatheringId: string, status: 'going' | 'cancelled') => Promise<void>;
  onOpenWhispers: () => void;
  onClose: () => void;
}

export const CafeNoticeboardModal: React.FC<CafeNoticeboardModalProps> = ({
  isOpen,
  room,
  residentWhispers,
  notices = [],
  gatherings = [],
  currentUserId,
  onCreateNotice,
  onDeleteNotice,
  onCreateGathering,
  onCancelGathering,
  onRsvpGathering,
  onOpenWhispers,
  onClose,
}) => {
  const [tab, setTab] = useState<'gatherings' | 'notices'>('gatherings');
  const [showNoticeForm, setShowNoticeForm] = useState(false);
  const [showGatheringForm, setShowGatheringForm] = useState(false);
  const [noticeTitle, setNoticeTitle] = useState('');
  const [noticeBody, setNoticeBody] = useState('');
  const [gTitle, setGTitle] = useState('');
  const [gBook, setGBook] = useState('');
  const [gDesc, setGDesc] = useState('');
  const [gStart, setGStart] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleNoticeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateNotice) return;
    setFormError(null);
    const res = await onCreateNotice(noticeTitle, noticeBody, 'announcement');
    if (!res.ok) {
      setFormError(res.error);
      return;
    }
    setNoticeTitle('');
    setNoticeBody('');
    setShowNoticeForm(false);
  };

  const handleGatheringSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateGathering) return;
    setFormError(null);
    if (!gStart) {
      setFormError('Please select a start date and time.');
      return;
    }
    const startDate = new Date(gStart);
    if (Number.isNaN(startDate.getTime())) {
      setFormError('Please select a valid start date and time.');
      return;
    }
    const endDate = new Date(startDate.getTime() + 60 * 60_000);
    const res = await onCreateGathering({
      title: gTitle,
      description: gDesc,
      bookTitle: gBook || undefined,
      startsAt: startDate.toISOString(),
      endsAt: endDate.toISOString(),
    });
    if (!res.ok) {
      setFormError(res.error);
      return;
    }
    setGTitle('');
    setGBook('');
    setGDesc('');
    setGStart('');
    setShowGatheringForm(false);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Café Community Noticeboard"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
    >
      <div className="relative w-full max-w-xl max-h-[85vh] overflow-y-auto bg-[#FCF8F2] border-3 border-[#443223] rounded-lg shadow-[8px_8px_0px_#443223] p-6 text-[#443223] space-y-4">
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Noticeboard"
          className="absolute top-4 right-4 p-1.5 rounded bg-[#FFF9F3] border-2 border-[#443223] hover:bg-[#DBC4A5] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div>
          <span className="font-mono text-[10px] uppercase tracking-widest text-[#755151] font-semibold block">
            PINNED AT {room.name.toUpperCase()}
          </span>
          <h2 className="font-editorial text-3xl text-[#443223] flex items-center gap-2">
            <Pin className="w-5 h-5 text-[#755151]" />
            <span>Community Noticeboard</span>
          </h2>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-2 border-b border-[#CDB8A1] pb-2">
          <button
            type="button"
            onClick={() => setTab('gatherings')}
            className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
              tab === 'gatherings'
                ? 'bg-[#6E3E44] text-[#FAF3E8]'
                : 'bg-[#FAF4EB] text-[#443223] border border-[#A08670]'
            }`}
          >
            Gatherings ({gatherings.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('notices')}
            className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
              tab === 'notices'
                ? 'bg-[#6E3E44] text-[#FAF3E8]'
                : 'bg-[#FAF4EB] text-[#443223] border border-[#A08670]'
            }`}
          >
            Notices &amp; Whispers ({notices.length})
          </button>
        </div>

        {formError && (
          <p className="text-xs text-[#6E3E44] bg-[#F8E7E7] border border-[#6E3E44]/40 rounded px-3 py-1.5">
            {formError}
          </p>
        )}

        {tab === 'gatherings' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase text-[#72583E]">
                Scheduled Reading Gatherings (Local Timezone)
              </span>
              {currentUserId && onCreateGathering && (
                <button
                  type="button"
                  onClick={() => setShowGatheringForm(prev => !prev)}
                  className="btn-secondary text-xs py-1 px-2.5 flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" /> Announce Gathering
                </button>
              )}
            </div>

            {showGatheringForm && (
              <form onSubmit={e => void handleGatheringSubmit(e)} className="p-3 rounded bg-[#FFF9F3] border-2 border-[#443223] space-y-2">
                <input
                  type="text"
                  required
                  value={gTitle}
                  onChange={e => setGTitle(e.target.value)}
                  placeholder="Gathering title (e.g. Midnight Keats Read-Along)"
                  className="w-full px-2.5 py-1.5 text-xs border border-[#A08670] rounded bg-white"
                />
                <input
                  type="text"
                  value={gBook}
                  onChange={e => setGBook(e.target.value)}
                  placeholder="Book or poem focus (optional)"
                  className="w-full px-2.5 py-1.5 text-xs border border-[#A08670] rounded bg-white"
                />
                <input
                  type="datetime-local"
                  required
                  value={gStart}
                  onChange={e => setGStart(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs border border-[#A08670] rounded bg-white"
                />
                <textarea
                  rows={2}
                  value={gDesc}
                  onChange={e => setGDesc(e.target.value)}
                  placeholder="Short note for attendees..."
                  className="w-full px-2.5 py-1.5 text-xs border border-[#A08670] rounded bg-white resize-none"
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowGatheringForm(false)} className="btn-secondary text-xs py-1 px-2.5">
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary text-xs py-1 px-3">
                    Publish Gathering
                  </button>
                </div>
              </form>
            )}

            {gatherings.length === 0 ? (
              <p className="text-xs text-[#72583E] italic p-3 rounded bg-[#FAF4EB] border border-[#A08670]">
                No upcoming gatherings scheduled yet. Host one for fellow readers!
              </p>
            ) : (
              <div className="space-y-2.5">
                {gatherings.map(g => {
                  const past = isGatheringPast(g.endsAt) || g.status !== 'scheduled';
                  const isGoing = g.myRsvpStatus === 'going';
                  return (
                    <div key={g.id} className="p-3 rounded bg-[#FFF9F3] border-2 border-[#443223] space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="font-sans text-sm font-bold text-[#443223]">{g.title}</h3>
                          <p className="font-mono text-[10px] text-[#755151]">
                            Hosted by {g.hostName} · {g.roomId}
                          </p>
                        </div>
                        <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#EFE2CF] text-[#443223] flex items-center gap-1">
                          <Users className="w-3 h-3" /> {g.goingCount}/{g.maxParticipants}
                        </span>
                      </div>
                      {g.bookTitle && (
                        <p className="text-xs text-[#3A4435] font-medium">Book: {g.bookTitle}</p>
                      )}
                      {g.description && <p className="text-xs text-[#443223]">{g.description}</p>}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="font-mono text-[10px] text-[#72583E] flex items-center gap-1">
                          <Calendar className="w-3 h-3" /> {formatLocalGatheringTime(g.startsAt)}
                        </span>
                        {past ? (
                          <span className="font-mono text-[10px] uppercase text-[#8C7158]">
                            {g.status === 'cancelled' ? 'Cancelled' : 'Ended'}
                          </span>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            {currentUserId && currentUserId === g.hostId && onCancelGathering && (
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await onCancelGathering(g.id);
                                  if (!res.ok) setFormError(res.error);
                                }}
                                className="btn-secondary text-xs py-1 px-2 text-[#6E3E44]"
                              >
                                Cancel
                              </button>
                            )}
                            {currentUserId && onRsvpGathering && (
                              <button
                                type="button"
                                onClick={() => void onRsvpGathering(g.id, isGoing ? 'cancelled' : 'going')}
                                className={`text-xs py-1 px-2.5 rounded font-semibold flex items-center gap-1 cursor-pointer ${
                                  isGoing
                                    ? 'bg-[#3A4435] text-[#FAF3E8]'
                                    : 'btn-primary'
                                }`}
                              >
                                {isGoing && <Check className="w-3 h-3" />}
                                <span>{isGoing ? 'Going (Cancel)' : 'RSVP Going'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'notices' && (
          <div className="space-y-3">
            <div className="p-3.5 rounded bg-[#FFF9F3] border-2 border-[#443223] shadow-[2px_2px_0px_#443223] space-y-1">
              <span className="font-mono text-[10px] uppercase text-[#755151] font-semibold flex items-center gap-1">
                <Sparkles className="w-3 h-3" /> House Etiquette
              </span>
              <p className="font-sans text-xs text-[#443223] leading-relaxed">
                Linger as long as the rain lasts. Leave a short whisper at your table, ask a fellow reader to share a booth, or pull a volume from the oak stacks.
              </p>
            </div>

            {currentUserId && onCreateNotice && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowNoticeForm(prev => !prev)}
                  className="btn-secondary text-xs py-1 px-2.5 flex items-center gap-1"
                >
                  <Plus className="w-3 h-3" /> Pin a Notice
                </button>
              </div>
            )}

            {showNoticeForm && (
              <form onSubmit={e => void handleNoticeSubmit(e)} className="p-3 rounded bg-[#FFF9F3] border border-[#A08670] space-y-2">
                <input
                  type="text"
                  required
                  value={noticeTitle}
                  onChange={e => setNoticeTitle(e.target.value)}
                  placeholder="Notice headline..."
                  className="w-full px-2.5 py-1.5 text-xs border border-[#A08670] rounded bg-white"
                />
                <textarea
                  rows={2}
                  required
                  value={noticeBody}
                  onChange={e => setNoticeBody(e.target.value)}
                  placeholder="Share a literary prompt or announcement..."
                  className="w-full px-2.5 py-1.5 text-xs border border-[#A08670] rounded bg-white resize-none"
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowNoticeForm(false)} className="btn-secondary text-xs py-1 px-2.5">
                    Cancel
                  </button>
                  <button type="submit" className="btn-primary text-xs py-1 px-3">
                    Pin Notice
                  </button>
                </div>
              </form>
            )}

            {notices.length > 0 && (
              <div className="space-y-2">
                {notices.map(n => (
                  <div key={n.id} className="p-3 rounded bg-[#FFF9F3] border border-[#A08670] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-sans text-xs font-bold text-[#443223]">{n.title}</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-[#755151]">{n.authorName}</span>
                        {currentUserId && currentUserId === n.authorId && onDeleteNotice && (
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await onDeleteNotice(n.id);
                              if (!res.ok) setFormError(res.error);
                            }}
                            className="font-mono text-[10px] text-[#6E3E44] underline cursor-pointer"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-xs text-[#443223]">{n.body}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="p-3.5 rounded bg-[#FAF4EB] border border-[#A08670] space-y-2">
              <span className="font-mono text-[10px] uppercase text-[#72583E] block">
                Recent Room Whispers ({residentWhispers.length})
              </span>
              {residentWhispers.length === 0 ? (
                <p className="font-sans text-xs text-[#72583E] italic">The room is quiet right now.</p>
              ) : (
                <ul className="space-y-2">
                  {residentWhispers.map(w => (
                    <li key={w.id} className="text-xs font-sans text-[#443223] border-l-2 border-[#755151] pl-2.5">
                      <span className="font-mono text-[10px] text-[#755151] block">{w.authorName}</span>
                      “{w.text}”
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenWhispers();
            }}
            className="btn-primary text-xs py-1.5 px-3 cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Open Café Chat</span>
          </button>
        </div>
      </div>
    </div>
  );
};
