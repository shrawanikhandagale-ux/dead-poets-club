import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isUuid } from '../lib/safeStorage';
import {
  CafeMemberInteraction,
  CafeMemberPresence,
  CafeRoomId,
} from '../components/cafe/cafeTypes';
import { AvatarConfig } from '../types/profile';

const BROADCAST_THROTTLE_MS = 80;
const STALE_PRESENCE_MS = 35_000;

export interface CafePresenceCallbacks {
  onMembersChange: (members: CafeMemberPresence[]) => void;
  onInteraction: (interaction: CafeMemberInteraction) => void;
  onConnectionStatus?: (status: 'connected' | 'disconnected' | 'local') => void;
}

export function sanitizePresencePayload(raw: any): CafeMemberPresence | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.userId !== 'string' || !isUuid(raw.userId)) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return {
    userId: raw.userId,
    username: String(raw.username || 'poet').slice(0, 32),
    displayName: String(raw.displayName || 'Member').slice(0, 80),
    avatarConfig: raw.avatarConfig && typeof raw.avatarConfig === 'object' ? raw.avatarConfig : {},
    x: Math.max(0, Math.min(1000, x)),
    y: Math.max(0, Math.min(600, y)),
    facing: raw.facing === 'left' ? 'left' : 'right',
    isWalking: Boolean(raw.isWalking),
    activity:
      raw.activity === 'seated' || raw.activity === 'reading' ? raw.activity : 'exploring',
    seatId: typeof raw.seatId === 'string' ? raw.seatId.slice(0, 64) : null,
    readingTitle: typeof raw.readingTitle === 'string' ? raw.readingTitle.slice(0, 120) : null,
    updatedAt: Date.now(),
  };
}

class CafePresenceService {
  private channel: RealtimeChannel | null = null;
  private activeRoomId: CafeRoomId | null = null;
  private selfUserId: string | null = null;
  private membersMap: Map<string, CafeMemberPresence> = new Map();
  private lastBroadcastAt = 0;
  private pendingState: CafeMemberPresence | null = null;
  private throttleTimer: number | null = null;
  private pruneTimer: number | null = null;
  private joinGen = 0;
  private callbacks: CafePresenceCallbacks | null = null;

  private sanitizePresence(raw: any): CafeMemberPresence | null {
    return sanitizePresencePayload(raw);
  }

  public async joinRoom(
    roomId: CafeRoomId,
    selfInfo: {
      userId: string;
      username: string;
      displayName: string;
      avatarConfig?: Partial<AvatarConfig> | null;
      x: number;
      y: number;
      facing: 'left' | 'right';
      activity: 'exploring' | 'seated' | 'reading';
      seatId?: string | null;
      readingTitle?: string | null;
    },
    callbacks: CafePresenceCallbacks
  ): Promise<void> {
    const gen = ++this.joinGen;
    await this.leaveRoom();
    if (gen !== this.joinGen) return;
    this.callbacks = callbacks;

    if (!isSupabaseConfigured || !supabase || !isUuid(selfInfo.userId)) {
      callbacks.onConnectionStatus?.('local');
      callbacks.onMembersChange([]);
      return;
    }

    // Verify authenticated identity from session rather than trusting client-supplied ID alone
    const { data: sessionData } = await supabase.auth.getSession();
    if (gen !== this.joinGen) return;
    const verifiedUid = sessionData?.session?.user?.id;
    if (!verifiedUid || verifiedUid !== selfInfo.userId) {
      callbacks.onConnectionStatus?.('local');
      callbacks.onMembersChange([]);
      return;
    }

    this.activeRoomId = roomId;
    this.selfUserId = verifiedUid;
    this.membersMap.clear();

    const initialPresence: CafeMemberPresence = {
      userId: verifiedUid,
      username: selfInfo.username,
      displayName: selfInfo.displayName,
      avatarConfig: selfInfo.avatarConfig || {},
      x: selfInfo.x,
      y: selfInfo.y,
      facing: selfInfo.facing,
      isWalking: false,
      activity: selfInfo.activity,
      seatId: selfInfo.seatId ?? null,
      readingTitle: selfInfo.readingTitle ?? null,
      updatedAt: Date.now(),
    };

    const channel = supabase.channel(`dpc:cafe:${roomId}`, {
      config: {
        presence: { key: verifiedUid },
        broadcast: { self: false },
      },
    });

    channel
      .on('presence', { event: 'sync' }, () => {
        this.syncFromPresenceState(channel.presenceState<CafeMemberPresence>());
      })
      .on('presence', { event: 'leave' }, ({ key }) => {
        if (key && this.membersMap.has(key)) {
          this.membersMap.delete(key);
          this.emitMembers();
        }
      })
      .on('broadcast', { event: 'move' }, ({ payload }) => {
        const sanitized = this.sanitizePresence(payload);
        if (!sanitized || sanitized.userId === this.selfUserId) return;
        this.membersMap.set(sanitized.userId, sanitized);
        this.emitMembers();
      })
      .on('broadcast', { event: 'member_interact' }, ({ payload }) => {
        const inter = payload as CafeMemberInteraction | undefined;
        if (
          !inter ||
          inter.toUserId !== this.selfUserId ||
          typeof inter.fromUserId !== 'string' ||
          !isUuid(inter.fromUserId)
        ) {
          return;
        }
        this.callbacks?.onInteraction({
          ...inter,
          fromUsername: String(inter.fromUsername || 'poet').slice(0, 32),
          text: String(inter.text || '').slice(0, 140),
        });
      });

    this.channel = channel;
    this.pruneTimer = window.setInterval(() => this.emitMembers(), 10_000);

    channel.subscribe(async status => {
      if (status === 'SUBSCRIBED') {
        this.callbacks?.onConnectionStatus?.('connected');
        await channel.track(initialPresence);
      } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR') {
        this.callbacks?.onConnectionStatus?.('disconnected');
      }
    });
  }

  public updateSelfState(state: Omit<CafeMemberPresence, 'userId' | 'updatedAt'>): void {
    if (!this.channel || !this.selfUserId) return;

    const payload: CafeMemberPresence = {
      ...state,
      userId: this.selfUserId,
      updatedAt: Date.now(),
    };

    const now = Date.now();
    const elapsed = now - this.lastBroadcastAt;

    if (elapsed >= BROADCAST_THROTTLE_MS) {
      this.flushBroadcast(payload);
    } else {
      this.pendingState = payload;
      if (this.throttleTimer === null) {
        this.throttleTimer = window.setTimeout(() => {
          this.throttleTimer = null;
          if (this.pendingState) {
            const toSend = this.pendingState;
            this.pendingState = null;
            this.flushBroadcast(toSend);
          }
        }, BROADCAST_THROTTLE_MS - elapsed);
      }
    }
  }

  public async trackActivityChange(state: Omit<CafeMemberPresence, 'userId' | 'updatedAt'>): Promise<void> {
    if (!this.channel || !this.selfUserId) return;
    const payload: CafeMemberPresence = {
      ...state,
      userId: this.selfUserId,
      updatedAt: Date.now(),
    };
    this.flushBroadcast(payload);
    await this.channel.track(payload);
  }

  public async sendMemberInteraction(
    toUserId: string,
    fromUsername: string,
    kind: 'greet' | 'share_table',
    text: string
  ): Promise<void> {
    if (!this.channel || !this.selfUserId || toUserId === this.selfUserId) return;
    const payload: CafeMemberInteraction = {
      id: `mi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      fromUserId: this.selfUserId,
      fromUsername,
      toUserId,
      kind,
      text: text.slice(0, 140),
      createdAt: Date.now(),
    };
    await this.channel.send({
      type: 'broadcast',
      event: 'member_interact',
      payload,
    });
  }

  public async leaveRoom(): Promise<void> {
    if (this.throttleTimer !== null) {
      window.clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    if (this.pruneTimer !== null) {
      window.clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    this.pendingState = null;
    this.membersMap.clear();

    if (this.channel && supabase) {
      const ch = this.channel;
      this.channel = null;
      this.activeRoomId = null;
      this.selfUserId = null;
      try {
        await ch.untrack();
        await supabase.removeChannel(ch);
      } catch {
        // Non-fatal cleanup
      }
    }
  }

  public getThrottleIntervalMs(): number {
    return BROADCAST_THROTTLE_MS;
  }

  private flushBroadcast(payload: CafeMemberPresence): void {
    if (!this.channel) return;
    this.lastBroadcastAt = Date.now();
    this.channel.send({
      type: 'broadcast',
      event: 'move',
      payload,
    });
  }

  private syncFromPresenceState(state: Record<string, CafeMemberPresence[]>): void {
    const nextMap = new Map<string, CafeMemberPresence>();
    const now = Date.now();

    for (const [key, entries] of Object.entries(state)) {
      if (key === this.selfUserId || !entries || entries.length === 0) continue;
      const latest = entries[entries.length - 1];
      if (!latest || !latest.userId || latest.userId === this.selfUserId) continue;
      const existing = this.membersMap.get(latest.userId);
      // Prefer fresher broadcast coordinates if newer than presence snapshot
      const chosen =
        existing && existing.updatedAt > (latest.updatedAt || 0) ? existing : latest;
      if (now - (chosen.updatedAt || now) <= STALE_PRESENCE_MS) {
        nextMap.set(latest.userId, chosen);
      }
    }

    this.membersMap = nextMap;
    this.emitMembers();
  }

  private emitMembers(): void {
    const now = Date.now();
    const list: CafeMemberPresence[] = [];
    for (const [uid, member] of this.membersMap.entries()) {
      if (now - member.updatedAt > STALE_PRESENCE_MS) {
        this.membersMap.delete(uid);
        continue;
      }
      list.push(member);
    }
    this.callbacks?.onMembersChange(list);
  }
}

export const cafePresenceService = new CafePresenceService();
