import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MobileNav } from '../components/navigation/MobileNav';
import {
  calculateMarginaliaStreak,
  isValidRecommendationTokenFormat,
  resolveRecommendationTokenLookup,
} from '../services/marginaliaService';
import { supabase } from '../lib/supabaseClient';

const APP_PATH = path.resolve(__dirname, '../App.tsx');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Phase 12 — Route Splitting, MobileNav Accessibility & Boundary Coverage', () => {
  describe('MobileNav SSR accessibility & route rendering', () => {
    it('renders a labelled mobile navigation landmark with all four primary destinations', () => {
      const html = renderToStaticMarkup(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/'] },
          React.createElement(MobileNav)
        )
      );

      expect(html).toContain('aria-label="Mobile Navigation"');
      expect(html).toContain('href="/"');
      expect(html).toContain('href="/library"');
      expect(html).toContain('href="/cafe"');
      expect(html).toContain('href="/margins"');
      expect(html).toContain('The Atrium');
      expect(html).toContain('Library');
      expect(html).toContain('Cafeteria');
      expect(html).toContain('Community');
    });

    it('marks The Atrium active on /atrium alias and Community active on /margins', () => {
      const atriumHtml = renderToStaticMarkup(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/atrium'] },
          React.createElement(MobileNav)
        )
      );
      expect(atriumHtml).toContain('scale-105 font-semibold');

      const marginsHtml = renderToStaticMarkup(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/margins'] },
          React.createElement(MobileNav)
        )
      );
      expect(marginsHtml).toContain('scale-105 font-semibold');
    });
  });

  describe('Streak & recommendation token boundary behavior', () => {
    it('calculates streaks accurately across year boundaries and unsorted/duplicate dates', () => {
      expect(
        calculateMarginaliaStreak([
          '2025-12-30',
          '2026-01-01',
          '2025-12-31',
          '2025-12-31',
          '2025-12-28',
        ])
      ).toBe(3);
    });

    it('enforces exact 4..40 alphanumeric/dash/underscore bounds for recommendation tokens', () => {
      expect(isValidRecommendationTokenFormat('abc')).toBe(false);
      expect(isValidRecommendationTokenFormat('abcd')).toBe(true);
      expect(isValidRecommendationTokenFormat('a_b-1234')).toBe(true);
      expect(isValidRecommendationTokenFormat('a'.repeat(40))).toBe(true);
      expect(isValidRecommendationTokenFormat('a'.repeat(41))).toBe(false);
      expect(isValidRecommendationTokenFormat('bad token')).toBe(false);
    });

    it('trims whitespace on valid tokens and handles unexpected RPC rejections as error', async () => {
      if (!supabase) return;

      const rpcSpy = vi.spyOn(supabase, 'rpc').mockRejectedValue(new Error('Connection reset'));
      const res = await resolveRecommendationTokenLookup('  tok_9999  ');

      expect(rpcSpy).toHaveBeenCalledWith('get_book_recommendation_by_token', {
        p_token: 'tok_9999',
      });
      expect(res.status).toBe('error');
      expect(res.recommendation).toBeNull();
      expect(res.error).toBe('Connection reset');
    });
  });

  describe('App.tsx route-splitting & Suspense fallback invariants', () => {
    it('lazy-loads all 10 feature routes inside an accessible Suspense fallback while preserving ProtectedRoute', () => {
      const source = fs.readFileSync(APP_PATH, 'utf8');
      expect(source).toContain('Suspense');
      expect(source).toContain('role="status"');
      expect(source).toContain('aria-live="polite"');
      expect(source).toContain('<ProtectedRoute>');

      const lazyPages = [
        'LibraryPage',
        'ReviewsPage',
        'TheMarginsPage',
        'ShelvesPage',
        'ProfilePage',
        'CafePage',
        'CrosswordPage',
        'PoemJarPage',
        'AuthorSpotlightPage',
        'CharacterCreatorPage',
      ];
      for (const page of lazyPages) {
        expect(source).toContain(`const ${page} = lazy(`);
      }
    });
  });
});
