import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { MotionConfig } from 'motion/react';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { AppLayout } from './components/layout/AppLayout';
import { ProtectedRoute } from './components/auth/ProtectedRoute';
import { LandingPage } from './pages/LandingPage';
import { LoginPage } from './pages/auth/LoginPage';
import { SignupPage } from './pages/auth/SignupPage';
import { ForgotPasswordPage } from './pages/auth/ForgotPasswordPage';
import { NotFoundPage } from './pages/NotFoundPage';

const LibraryPage = lazy(() => import('./pages/LibraryPage').then(m => ({ default: m.LibraryPage })));
const ReviewsPage = lazy(() => import('./pages/ReviewsPage').then(m => ({ default: m.ReviewsPage })));
const TheMarginsPage = lazy(() => import('./pages/TheMarginsPage').then(m => ({ default: m.TheMarginsPage })));
const ShelvesPage = lazy(() => import('./pages/ShelvesPage').then(m => ({ default: m.ShelvesPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then(m => ({ default: m.ProfilePage })));
const CafePage = lazy(() => import('./pages/CafePage').then(m => ({ default: m.CafePage })));
const CrosswordPage = lazy(() => import('./pages/CrosswordPage').then(m => ({ default: m.CrosswordPage })));
const PoemJarPage = lazy(() => import('./pages/PoemJarPage').then(m => ({ default: m.PoemJarPage })));
const AuthorSpotlightPage = lazy(() =>
  import('./pages/AuthorSpotlightPage').then(m => ({ default: m.AuthorSpotlightPage }))
);
const CharacterCreatorPage = lazy(() =>
  import('./pages/CharacterCreatorPage').then(m => ({ default: m.CharacterCreatorPage }))
);

const RouteFallback: React.FC = () => (
  <div
    role="status"
    aria-live="polite"
    className="min-h-[60vh] flex items-center justify-center p-8 text-center"
  >
    <p className="font-mono text-xs uppercase tracking-widest text-[#72583E]">
      Opening Sanctuary Chamber...
    </p>
  </div>
);

export const App: React.FC = () => {
  return (
    <MotionConfig reducedMotion="user">
      <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
            {/* Public Auth Routes */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />

            {/* Core Layout Routes */}
            <Route element={<AppLayout />}>
              {/* Primary Navigation Destinations (Section 3) */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/library" element={<LibraryPage />} />
              <Route path="/cafe" element={<CafePage />} />
              <Route path="/reviews" element={<ReviewsPage />} />
              <Route path="/margins" element={<TheMarginsPage />} />
              <Route
                path="/shelves"
                element={
                  <ProtectedRoute>
                    <ShelvesPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/my-shelf"
                element={
                  <ProtectedRoute>
                    <ShelvesPage />
                  </ProtectedRoute>
                }
              />

              {/* Secondary Club Quarters & Profiles */}
              <Route path="/authors" element={<AuthorSpotlightPage />} />
              <Route path="/authors/:authorSlug" element={<AuthorSpotlightPage />} />
              <Route path="/crossword" element={<CrosswordPage />} />
              <Route path="/poems" element={<PoemJarPage />} />
              <Route
                path="/character-creator"
                element={
                  <ProtectedRoute>
                    <CharacterCreatorPage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/avatar"
                element={
                  <ProtectedRoute>
                    <CharacterCreatorPage />
                  </ProtectedRoute>
                }
              />
              <Route path="/atrium" element={<LandingPage />} />
              <Route path="/clubhouse" element={<LandingPage />} />
              <Route path="/profile/:username" element={<ProfilePage />} />
              <Route
                path="/profile"
                element={
                  <ProtectedRoute>
                    <ProfilePage />
                  </ProtectedRoute>
                }
              />
              <Route
                path="/me"
                element={
                  <ProtectedRoute>
                    <ProfilePage />
                  </ProtectedRoute>
                }
              />
              <Route path="*" element={<NotFoundPage />} />
            </Route>

            {/* Fallback */}
            <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
    </MotionConfig>
  );
};
