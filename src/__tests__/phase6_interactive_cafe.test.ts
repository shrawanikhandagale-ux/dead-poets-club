import { describe, it, expect, beforeEach } from 'vitest';
import { CAFE_ROOMS, DESK_TRINKETS, DEMO_RESIDENT_WHISPERS } from '../components/cafe/cafeRooms';
import { CafeRoomId, ROOM_WHISPER_MAX_LENGTH } from '../components/cafe/cafeTypes';
import { cafePresenceService, sanitizePresencePayload } from '../services/cafePresenceService';
import { safeStorage } from '../lib/safeStorage';

describe('Phase 6: The Interactive Café', () => {
  beforeEach(() => {
    safeStorage.clear();
  });

  describe('1. Three Distinct Café Aesthetics & Spatial Model', () => {
    it('defines all three views with coherent bounds, seats, interactive props, and NPCs', () => {
      const roomIds: CafeRoomId[] = ['athenaeum', 'conservatory', 'nocturne'];
      for (const id of roomIds) {
        const room = CAFE_ROOMS[id];
        expect(room).toBeDefined();
        expect(room.bounds.maxX).toBeGreaterThan(room.bounds.minX);
        expect(room.bounds.maxY).toBeGreaterThan(room.bounds.minY);
        expect(room.spawnPoint.x).toBeGreaterThanOrEqual(room.bounds.minX);
        expect(room.spawnPoint.x).toBeLessThanOrEqual(room.bounds.maxX);
        expect(room.seats.length).toBeGreaterThanOrEqual(3);
        expect(room.objects.length).toBeGreaterThanOrEqual(3);
        expect(room.demoPatrons.length).toBeGreaterThanOrEqual(1);
      }

      // Three distinct palettes
      expect(CAFE_ROOMS.athenaeum.palette.wallTop).not.toBe(CAFE_ROOMS.conservatory.palette.wallTop);
      expect(CAFE_ROOMS.conservatory.palette.wallTop).not.toBe(CAFE_ROOMS.nocturne.palette.wallTop);
    });
  });

  describe('2. Seating, Table-Sharing & Interactive Props', () => {
    it('supports shareable occupied tables, desk trinkets, and bookshelf/noticeboard/window props', () => {
      const athSeats = CAFE_ROOMS.athenaeum.seats;
      const sharedSeat = athSeats.find(s => s.shareable && s.occupiedBy);
      expect(sharedSeat).toBeDefined();
      expect(sharedSeat?.occupiedBy).toBe('Julian Vance');

      const athKinds = new Set(CAFE_ROOMS.athenaeum.objects.map(o => o.kind));
      expect(athKinds.has('bookshelf')).toBe(true);
      expect(athKinds.has('window')).toBe(true);

      expect(DESK_TRINKETS.length).toBe(5);
    });
  });

  describe('3. Room Whispers & NPC Encounters', () => {
    it('scopes resident whispers per room and enforces whisper length constant', () => {
      expect(ROOM_WHISPER_MAX_LENGTH).toBe(100);
      expect(DEMO_RESIDENT_WHISPERS.athenaeum.length).toBeGreaterThan(0);
      expect(DEMO_RESIDENT_WHISPERS.conservatory.length).toBeGreaterThan(0);
      expect(DEMO_RESIDENT_WHISPERS.nocturne.length).toBeGreaterThan(0);
    });
  });

  describe('4. Multiplayer Presence Service & Identity Boundaries', () => {
    it('falls back to local mode for non-UUID guest IDs and exposes movement throttle interval', async () => {
      let statusReceived: string | undefined;
      let membersReceived: unknown[] = [];

      await cafePresenceService.joinRoom(
        'athenaeum',
        {
          userId: 'guest_local_123',
          username: 'guest',
          displayName: 'Guest',
          x: 495,
          y: 470,
          facing: 'right',
          activity: 'exploring',
        },
        {
          onMembersChange: m => {
            membersReceived = m;
          },
          onInteraction: () => {},
          onConnectionStatus: s => {
            statusReceived = s;
          },
        }
      );

      expect(statusReceived).toBe('local');
      expect(membersReceived).toEqual([]);
      expect(cafePresenceService.getThrottleIntervalMs()).toBeGreaterThanOrEqual(50);
    });

    it('sanitizes incoming presence payloads, rejects non-UUIDs, and clamps coordinates', () => {
      expect(sanitizePresencePayload(null)).toBeNull();
      expect(sanitizePresencePayload({ userId: 'not-a-uuid', x: 100, y: 100 })).toBeNull();
      expect(
        sanitizePresencePayload({
          userId: '801a1407-2829-4723-9f55-ec6d41006ae6',
          x: Number.NaN,
          y: 100,
        })
      ).toBeNull();

      const valid = sanitizePresencePayload({
        userId: '801a1407-2829-4723-9f55-ec6d41006ae6',
        username: 'elena_v',
        displayName: 'Elena',
        x: 1500,
        y: -40,
        facing: 'left',
        activity: 'seated',
        seatId: 'ath-window-desk',
      });

      expect(valid).not.toBeNull();
      expect(valid?.x).toBe(1000);
      expect(valid?.y).toBe(0);
      expect(valid?.facing).toBe('left');
      expect(valid?.activity).toBe('seated');
    });
  });
});
