import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CafeChatMessage,
  CafeGathering,
  CafeRoomId,
  CommunityNotice,
  ReadingTogetherSession,
  ReadingTogetherStatus,
  ReportReason,
  ReportTargetType,
  RoomWhisper,
  TableShareRequest,
  TableShareStatus,
  WhisperExpiryOption,
} from '../components/cafe/cafeTypes';
import {
  cancelCafeGathering,
  cleanupRoomCommunitySession,
  clearRoomWhisper,
  createCafeGathering,
  createCommunityNotice,
  createTableShareRequest,
  dedupeById,
  deleteCafeMessage,
  deleteCommunityNotice,
  fetchCafeGatherings,
  fetchCafeMessages,
  fetchCommunityNotices,
  fetchReadingTogetherSessions,
  fetchRoomWhispers,
  fetchTableShareRequests,
  getMutedAuthorIds,
  joinReadingTogether,
  leaveReadingTogether,
  publishRoomWhisper,
  respondToTableShareRequest,
  resolveValidWorkId,
  rsvpToGathering,
  saveMutedAuthorIds,
  sendCafeMessage,
  submitCommunityReport,
  subscribeToRoomCommunity,
} from '../services/cafeCommunityService';

interface UseCafeCommunityOptions {
  roomId: CafeRoomId;
  userId: string | null;
  displayName: string;
}

export function useCafeCommunity({ roomId, userId, displayName }: UseCafeCommunityOptions) {
  const [whispers, setWhispers] = useState<RoomWhisper[]>([]);
  const [messages, setMessages] = useState<CafeChatMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [schemaPending, setSchemaPending] = useState(false);

  const [tableRequests, setTableRequests] = useState<TableShareRequest[]>([]);
  const [readingTogether, setReadingTogether] = useState<ReadingTogetherSession[]>([]);
  const [notices, setNotices] = useState<CommunityNotice[]>([]);
  const [gatherings, setGatherings] = useState<CafeGathering[]>([]);
  const [mutedAuthorIds, setMutedAuthorIds] = useState<string[]>(() => getMutedAuthorIds());
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [communityError, setCommunityError] = useState<string | null>(null);
  const [respondingRequestIds, setRespondingRequestIds] = useState<string[]>([]);

  const hasSelfWhisperRef = useRef(false);
  const hasReadingSessionRef = useRef(false);
  const inFlightRespondRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    hasSelfWhisperRef.current = Boolean(userId && whispers.some(w => w.authorId === userId));
  }, [whispers, userId]);

  useEffect(() => {
    hasReadingSessionRef.current = Boolean(
      userId && readingTogether.some(s => s.userId === userId && s.isActive)
    );
  }, [readingTogether, userId]);

  const loadWhispers = useCallback(async () => {
    const res = await fetchRoomWhispers(roomId, userId);
    if (res.schemaPending) setSchemaPending(true);
    if (res.error) setCommunityError(res.error);
    setWhispers(res.data);
  }, [roomId, userId]);

  const loadMessages = useCallback(async () => {
    setChatLoading(true);
    setChatError(null);
    const res = await fetchCafeMessages(roomId, userId, { limit: 25 });
    setChatLoading(false);
    if (res.schemaPending) setSchemaPending(true);
    if (res.error) setChatError(res.error);
    setMessages(res.data.messages);
    setHasMoreMessages(res.data.hasMore);
  }, [roomId, userId]);

  const loadOlderMessages = useCallback(async () => {
    if (messages.length === 0 || chatLoading) return;
    const oldest = messages[0].createdAt;
    const res = await fetchCafeMessages(roomId, userId, { beforeIso: oldest, limit: 25 });
    if (res.error) {
      setChatError(res.error);
      return;
    }
    setMessages(prev => dedupeById([...res.data.messages, ...prev]));
    setHasMoreMessages(res.data.hasMore);
  }, [roomId, userId, messages, chatLoading]);

  const loadTableRequests = useCallback(async () => {
    if (!userId) {
      setTableRequests([]);
      return;
    }
    const res = await fetchTableShareRequests(roomId, userId);
    if (res.schemaPending) setSchemaPending(true);
    if (res.error) setCommunityError(res.error);
    setTableRequests(res.data);
  }, [roomId, userId]);

  const loadReadingTogether = useCallback(async () => {
    const res = await fetchReadingTogetherSessions(roomId);
    if (res.schemaPending) setSchemaPending(true);
    if (res.error) setCommunityError(res.error);
    setReadingTogether(res.data);
  }, [roomId]);

  const loadNoticeboard = useCallback(async () => {
    const [nRes, gRes] = await Promise.all([
      fetchCommunityNotices(),
      fetchCafeGatherings(userId),
    ]);
    if (nRes.schemaPending || gRes.schemaPending) setSchemaPending(true);
    if (nRes.error) setCommunityError(nRes.error);
    else if (gRes.error) setCommunityError(gRes.error);
    setNotices(nRes.data);
    setGatherings(gRes.data);
  }, [userId]);

  // Initial room load + realtime subscription + room-leave cleanup
  useEffect(() => {
    let cancelled = false;
    let cleanedUp = false;

    const safeLoad = async () => {
      const [wRes, mRes, tRes, rRes, nRes, gRes] = await Promise.all([
        fetchRoomWhispers(roomId, userId),
        fetchCafeMessages(roomId, userId, { limit: 25 }),
        userId ? fetchTableShareRequests(roomId, userId) : Promise.resolve({ data: [] as TableShareRequest[], error: null }),
        fetchReadingTogetherSessions(roomId),
        fetchCommunityNotices(),
        fetchCafeGatherings(userId),
      ]);
      if (cancelled) return;
      if (wRes.schemaPending || mRes.schemaPending || rRes.schemaPending || nRes.schemaPending || gRes.schemaPending) {
        setSchemaPending(true);
      }
      if (wRes.error) setCommunityError(wRes.error);
      else if (tRes.error) setCommunityError(tRes.error);
      else if (rRes.error) setCommunityError(rRes.error);
      else if (nRes.error) setCommunityError(nRes.error);
      else if (gRes.error) setCommunityError(gRes.error);

      setWhispers(wRes.data);
      setMessages(mRes.data.messages);
      setHasMoreMessages(mRes.data.hasMore);
      if (mRes.error) setChatError(mRes.error);
      setTableRequests(tRes.data);
      setReadingTogether(rRes.data);
      setNotices(nRes.data);
      setGatherings(gRes.data);
    };

    void safeLoad();

    const unsubscribe = subscribeToRoomCommunity(roomId, {
      onWhispersChanged: () => {
        if (!cancelled) void loadWhispers();
      },
      onMessagesChanged: () => {
        if (!cancelled) void loadMessages();
      },
      onTableSharesChanged: () => {
        if (!cancelled) void loadTableRequests();
      },
      onReadingTogetherChanged: () => {
        if (!cancelled) void loadReadingTogether();
      },
      onNoticeboardChanged: () => {
        if (!cancelled) void loadNoticeboard();
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
      if (userId && !cleanedUp) {
        cleanedUp = true;
        const hadWhisper = hasSelfWhisperRef.current;
        const hadReading = hasReadingSessionRef.current;
        hasSelfWhisperRef.current = false;
        hasReadingSessionRef.current = false;
        void cleanupRoomCommunitySession({
          roomId,
          userId,
          hasWhisper: hadWhisper,
          hasReadingSession: hadReading,
        });
      }
    };
  }, [
    roomId,
    userId,
    loadWhispers,
    loadMessages,
    loadTableRequests,
    loadReadingTogether,
    loadNoticeboard,
  ]);

  const handlePublishWhisper = useCallback(
    async (text: string, expiryOption: WhisperExpiryOption): Promise<RoomWhisper | null> => {
      if (!userId) return null;
      const res = await publishRoomWhisper(roomId, userId, displayName, text, expiryOption);
      if (res.error) {
        setActionFeedback(res.error);
        return null;
      }
      if (res.data) {
        setWhispers(prev => dedupeById([res.data!, ...prev.filter(w => w.authorId !== userId)]));
      }
      return res.data;
    },
    [roomId, userId, displayName]
  );

  const handleClearWhisper = useCallback(async () => {
    if (!userId) return;
    await clearRoomWhisper(roomId, userId);
    setWhispers(prev => prev.filter(w => w.authorId !== userId));
  }, [roomId, userId]);

  const handleSendChatMessage = useCallback(
    async (body: string): Promise<boolean> => {
      if (!userId) {
        setChatError('Sign in to post in the café chat.');
        return false;
      }
      setChatError(null);
      const res = await sendCafeMessage(roomId, userId, displayName, body);
      if (res.error) {
        setChatError(res.error);
        return false;
      }
      if (res.data) {
        setMessages(prev => dedupeById([...prev, res.data!]));
      }
      return true;
    },
    [roomId, userId, displayName]
  );

  const handleDeleteChatMessage = useCallback(
    async (messageId: string) => {
      if (!userId) return;
      const res = await deleteCafeMessage(messageId, userId);
      if (res.error) {
        setChatError(res.error);
        return;
      }
      setMessages(prev => prev.filter(m => m.id !== messageId));
    },
    [userId]
  );

  const handleRequestTableShare = useCallback(
    async (recipientId: string, recipientName: string, seatId: string | null, note?: string) => {
      if (!userId) {
        setActionFeedback('Sign in to invite a member to share a table.');
        return false;
      }
      const res = await createTableShareRequest({
        roomId,
        seatId,
        requesterId: userId,
        requesterName: displayName,
        recipientId,
        recipientName,
        note,
      });
      if (res.error) {
        setActionFeedback(res.error);
        return false;
      }
      if (res.data) {
        setTableRequests(prev => dedupeById([res.data!, ...prev]));
        setActionFeedback(`Table-share invite sent to ${recipientName}.`);
      }
      return true;
    },
    [roomId, userId, displayName]
  );

  const handleRespondTableShare = useCallback(
    async (
      requestId: string,
      action: 'accepted' | 'declined' | 'cancelled'
    ): Promise<TableShareStatus | null> => {
      if (inFlightRespondRef.current.has(requestId)) {
        return null;
      }
      inFlightRespondRef.current.add(requestId);
      setRespondingRequestIds(prev => (prev.includes(requestId) ? prev : [...prev, requestId]));
      try {
        const res = await respondToTableShareRequest(requestId, action);
        if (res.error || !res.data) {
          setActionFeedback(res.error ?? 'Unable to update table-sharing request.');
          return null;
        }
        setTableRequests(prev =>
          prev.map(r => (r.id === requestId ? { ...r, status: res.data! } : r))
        );
        return res.data;
      } finally {
        inFlightRespondRef.current.delete(requestId);
        setRespondingRequestIds(prev => prev.filter(id => id !== requestId));
      }
    },
    []
  );

  const handleJoinReadingTogether = useCallback(
    async (bookTitle: string, readingStatus: ReadingTogetherStatus = 'reading', workId?: string | null) => {
      if (!userId) {
        setActionFeedback('Sign in to join the reading circle.');
        return;
      }
      const res = await joinReadingTogether({
        roomId,
        userId,
        displayName,
        bookTitle,
        workId: resolveValidWorkId(workId),
        readingStatus,
      });
      if (res.error) {
        setActionFeedback(res.error);
        return;
      }
      if (res.data) {
        setReadingTogether(prev => dedupeById([res.data!, ...prev.filter(s => s.userId !== userId)]));
      }
    },
    [roomId, userId, displayName]
  );

  const handleLeaveReadingTogether = useCallback(async () => {
    if (!userId) return;
    await leaveReadingTogether(userId);
    setReadingTogether(prev => prev.filter(s => s.userId !== userId));
  }, [userId]);

  const handleCreateNotice = useCallback(
    async (title: string, body: string, noticeType: 'announcement' | 'prompt' | 'etiquette' = 'announcement') => {
      if (!userId) return { ok: false, error: 'Sign in to post a notice.' };
      const res = await createCommunityNotice({
        authorId: userId,
        authorName: displayName,
        roomId,
        title,
        body,
        noticeType,
      });
      if (res.error || !res.data) return { ok: false, error: res.error ?? 'Failed to post notice.' };
      setNotices(prev => [res.data!, ...prev]);
      return { ok: true, error: null };
    },
    [roomId, userId, displayName]
  );

  const handleCreateGathering = useCallback(
    async (params: {
      title: string;
      description: string;
      bookTitle?: string;
      startsAt: string;
      endsAt: string;
      maxParticipants?: number;
    }) => {
      if (!userId) return { ok: false, error: 'Sign in to announce a gathering.' };
      const res = await createCafeGathering({
        hostId: userId,
        hostName: displayName,
        roomId,
        ...params,
      });
      if (res.error || !res.data) return { ok: false, error: res.error ?? 'Failed to schedule gathering.' };
      setGatherings(prev => [...prev, res.data!]);
      return { ok: true, error: null };
    },
    [roomId, userId, displayName]
  );

  const handleRsvpGathering = useCallback(
    async (gatheringId: string, status: 'going' | 'cancelled') => {
      if (!userId) {
        setActionFeedback('Sign in to RSVP for gatherings.');
        return;
      }
      const res = await rsvpToGathering(gatheringId, status);
      if (res.error) {
        setActionFeedback(res.error);
        return;
      }
      await loadNoticeboard();
    },
    [userId, loadNoticeboard]
  );

  const handleDeleteNotice = useCallback(
    async (noticeId: string) => {
      if (!userId) return { ok: false, error: 'Sign in to delete a notice.' };
      const res = await deleteCommunityNotice(noticeId, userId);
      if (res.error || !res.data) return { ok: false, error: res.error ?? 'Unable to delete notice.' };
      setNotices(prev => prev.filter(n => n.id !== noticeId));
      return { ok: true, error: null };
    },
    [userId]
  );

  const handleCancelGathering = useCallback(
    async (gatheringId: string) => {
      if (!userId) return { ok: false, error: 'Sign in to cancel a gathering.' };
      const res = await cancelCafeGathering(gatheringId, userId);
      if (res.error || !res.data) return { ok: false, error: res.error ?? 'Unable to cancel gathering.' };
      setGatherings(prev =>
        prev.map(g => (g.id === gatheringId ? { ...g, status: 'cancelled' } : g))
      );
      return { ok: true, error: null };
    },
    [userId]
  );

  const handleToggleMuteAuthor = useCallback((authorId: string) => {
    setMutedAuthorIds(prev => {
      const next = prev.includes(authorId) ? prev.filter(id => id !== authorId) : [...prev, authorId];
      saveMutedAuthorIds(next);
      return next;
    });
  }, []);

  const handleReport = useCallback(
    async (
      targetType: ReportTargetType,
      targetId: string,
      reason: ReportReason,
      reportedUserId?: string | null,
      details?: string
    ) => {
      if (!userId) {
        setActionFeedback('Sign in to submit a moderation report.');
        return false;
      }
      const res = await submitCommunityReport(userId, {
        targetType,
        targetId,
        reportedUserId,
        reason,
        details,
      });
      if (res.data && !res.error) {
        setActionFeedback('Report recorded privately for moderation.');
        return true;
      }
      setActionFeedback(res.error ?? 'Unable to submit report.');
      return false;
    },
    [userId]
  );

  return {
    whispers,
    messages,
    hasMoreMessages,
    chatLoading,
    chatError,
    communityError,
    schemaPending,
    tableRequests,
    respondingRequestIds,
    readingTogether,
    notices,
    gatherings,
    mutedAuthorIds,
    actionFeedback,
    clearActionFeedback: () => setActionFeedback(null),
    loadOlderMessages,
    handlePublishWhisper,
    handleClearWhisper,
    handleSendChatMessage,
    handleDeleteChatMessage,
    handleRequestTableShare,
    handleRespondTableShare,
    handleJoinReadingTogether,
    handleLeaveReadingTogether,
    handleCreateNotice,
    handleDeleteNotice,
    handleCreateGathering,
    handleCancelGathering,
    handleRsvpGathering,
    handleToggleMuteAuthor,
    handleReport,
  };
}
