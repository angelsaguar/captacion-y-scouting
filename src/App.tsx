import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Toaster } from '@/components/ui/sonner';
import { toast } from 'sonner';
import { useAuthStore } from '@/store/useAuthStore';
import {
  getRedirectResult,
  onAuthStateChanged,
} from 'firebase/auth';
import { auth } from '@/lib/firebase';
import { syncJugadorasToDatabaseAndLocalStorage } from '@/lib/seedJugadoras';
import { migrateAllStoredMatches } from '@/lib/matchDuration';
import {
  ClubModuleId,
  clearClubSyncHashCache,
  isControlledRecoveryInProgress,
  isRouteAllowedForUser,
  isStrictAdminEmail,
  subscribeToClubSyncUpdates,
  subscribeToClubUserAccess,
  syncAllClubDataWithFirestore,
  syncAuthenticatedClubSession,
} from '@/lib/clubAccessAndSync';
import {
  canAccessAdminPanel,
  canAccessObserversModule,
  isAdminUser,
  isScoutEditorUser,
} from '@/lib/permissions';
import {
  clearAllRffmPlayerStatsLocalCache,
  hydrateRffmPlayerStatsFromIndexedDb,
  runWeeklyCompetitionSyncIfNeeded,
} from '@/lib/rffmPlayerStatsStore';
import { hydrateCompetitionMatchesFromIndexedDb } from '@/lib/teamCompetitions';
import {
  hydrateScoutingLocalPlayersFromIndexedDb,
  resetScoutingPlayersMemoryCacheOnLogout,
} from '@/lib/scoutingPlayersStore';
import { importRayoVallecanoBActasToSeniorFemenino } from '@/lib/rffmRosterImporter';
import Layout from '@/components/layout/Layout';
import Login from '@/pages/Login';
import Register from '@/pages/Register';
import Home from '@/pages/Home';
import GestionEquipo from '@/pages/GestionEquipo';
import Dashboard from '@/pages/Dashboard';
import Players from '@/pages/Players';
import PlayerDetail from '@/pages/PlayerDetail';
import PlayerForm from '@/pages/PlayerForm';
import Comparison from '@/pages/Comparison';
import Analytics from '@/pages/Analytics';
import Admin from '@/pages/Admin';
import Profile from '@/pages/Profile';
import Observers from '@/pages/Observers';
import Needs from '@/pages/Needs';
import Coaches from '@/pages/Coaches';
import Campograma from '@/pages/Campograma';
import EstadisticasRivales from '@/pages/EstadisticasRivales';
import { TooltipProvider } from '@/components/ui/tooltip';

function ProtectedModuleRoute({ children }: { children: React.ReactElement }) {
  const { user } = useAuthStore();
  const location = useLocation();

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  const allowed = isRouteAllowedForUser(
    location.pathname,
    user.role,
    (user.allowedModules || []) as ClubModuleId[]
  );

  if (!allowed) {
    return <Navigate to="/" replace />;
  }

  return children;
}

const SESSION_REVALIDATE_INTERVAL_MS = 15 * 60 * 1000;

export default function App() {
  const {
    user,
    setUser,
    applyVerifiedSession,
    signOut,
    refreshUser,
    loading,
  } = useAuthStore();

  useEffect(() => {
    let disposed = false;
    let latestAuthSeq = 0;
    let unsubScoutAccess: (() => void) | null = null;

    // Handle redirect result for iPadOS / Safari standalone mode
    getRedirectResult(auth).catch((err) => {
      console.warn('Redirect sign-in check:', err);
    });

    const unsubFirebase = onAuthStateChanged(auth, async (fbUser) => {
      const authSeq = ++latestAuthSeq;

      if (unsubScoutAccess) {
        unsubScoutAccess();
        unsubScoutAccess = null;
      }

      if (!fbUser) {
        clearAllRffmPlayerStatsLocalCache();
        resetScoutingPlayersMemoryCacheOnLogout();
        clearClubSyncHashCache();
        setUser(null);
        return;
      }

      if (!fbUser.email || !fbUser.emailVerified) {
        await signOut('Acceso denegado: Se requiere una cuenta Google con correo verificado.');
        return;
      }

      try {
        const sessionResult = await syncAuthenticatedClubSession(fbUser);
        if (disposed || authSeq !== latestAuthSeq) return;

        applyVerifiedSession(sessionResult);

        const verifiedEmail = sessionResult.identity.email;

        if (!isStrictAdminEmail(verifiedEmail)) {
          unsubScoutAccess = subscribeToClubUserAccess(verifiedEmail, (updatedCfg) => {
            if (disposed || authSeq !== latestAuthSeq) return;
            if (
              !updatedCfg ||
              !updatedCfg.active ||
              (updatedCfg.uidLocked && updatedCfg.uid && updatedCfg.uid !== fbUser.uid)
            ) {
              signOut('Tu acceso ha sido desactivado o revocado por el administrador.').catch(() => {});
              toast.error('Tu acceso ha sido desactivado por el administrador.');
              return;
            }
            const current = useAuthStore.getState().user;
            if (current && current.email === updatedCfg.email) {
              if (current.role !== updatedCfg.role) {
                refreshUser({ forceRefresh: true }).catch(() => {});
                return;
              }
              setUser({
                ...current,
                nombre: fbUser.displayName || updatedCfg.nombre,
                role: updatedCfg.role,
                allowedModules: updatedCfg.allowedModules,
                uidLocked: updatedCfg.uidLocked,
                active: updatedCfg.active,
              });
            }
          });
        }

        window.dispatchEvent(new CustomEvent('lapoveda_firebase_auth_ready'));
      } catch (err: any) {
        if (disposed || authSeq !== latestAuthSeq) return;
        console.warn('Club session verification rejected:', err);
        const errMsg =
          typeof err?.message === 'string' && err.message
            ? err.message
            : 'No se pudo verificar la sesión autorizada en el servidor.';
        await signOut(errMsg).catch(() => {});
      }
    });

    return () => {
      disposed = true;
      if (unsubScoutAccess) unsubScoutAccess();
      unsubFirebase();
    };
  }, [applyVerifiedSession, refreshUser, setUser, signOut]);

  // Revalidate session cleanly when tab returns to focus after extended inactivity
  useEffect(() => {
    if (!user) return;
    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const state = useAuthStore.getState();
      if (!state.user) return;
      const elapsed = Date.now() - (state.lastSessionSyncAt || 0);
      if (elapsed > SESSION_REVALIDATE_INTERVAL_MS) {
        state.refreshUser().catch(() => {});
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [user?.id]);

  // Pull latest club data when returning to tab/PWA (iPad/mobile continuity)
  useEffect(() => {
    if (!user || (!isAdminUser(user) && !isScoutEditorUser(user))) return;
    let lastFocusPullAt = 0;
    const handleDataFocusSync = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (isControlledRecoveryInProgress()) return;
      const now = Date.now();
      if (now - lastFocusPullAt < 20_000) return;
      lastFocusPullAt = now;
      syncAllClubDataWithFirestore({ direction: 'pull' }).catch(() => {});
    };
    window.addEventListener('focus', handleDataFocusSync);
    document.addEventListener('visibilitychange', handleDataFocusSync);
    return () => {
      window.removeEventListener('focus', handleDataFocusSync);
      document.removeEventListener('visibilitychange', handleDataFocusSync);
    };
  }, [user?.id, user?.role, (user?.allowedModules || []).join(',')]);

  // PII Protection & Cross-Device Sync: Only load player rosters and sync after verified login
  useEffect(() => {
    if (loading) return;
    if (!user) {
      clearAllRffmPlayerStatsLocalCache();
      resetScoutingPlayersMemoryCacheOnLogout();
      clearClubSyncHashCache();
      return;
    }
    if (!isAdminUser(user) && !isScoutEditorUser(user)) return;

    let cancelled = false;
    let unsubscribeClubSync = () => {};
    migrateAllStoredMatches();

    Promise.all([
      hydrateCompetitionMatchesFromIndexedDb().catch(() => ({ hydratedCount: 0, migratedCount: 0 })),
      hydrateRffmPlayerStatsFromIndexedDb().catch(() => ({ hydratedCount: 0, migratedCount: 0 })),
      hydrateScoutingLocalPlayersFromIndexedDb().catch(() => ({
        hydratedCount: 0,
        migratedCount: 0,
        verified: false,
        legacyRemoved: false,
        checksum: '',
      })),
    ])
      .then(() => {
        if (cancelled) return;
        // Pull authoritative cloud rosters & tombstones BEFORE running initial fallback seeds
        return syncAllClubDataWithFirestore({ direction: 'bidirectional' });
      })
      .then(() => {
        if (cancelled) return;
        return syncJugadorasToDatabaseAndLocalStorage();
      })
      .then(() => {
        if (cancelled) return;
        unsubscribeClubSync = subscribeToClubSyncUpdates({
          email: user.email,
          role: user.role,
          allowedModules: (user.allowedModules || []) as ClubModuleId[],
        });
        importRayoVallecanoBActasToSeniorFemenino({ skipCloudPush: false }).catch((err) => {
          console.warn('Automatic RFFM Rayo B roster import notice:', err);
        });
        const canAccessRivals =
          isAdminUser(user) || (user.allowedModules || []).includes('estadisticas-rivales');
        if (canAccessRivals) {
          runWeeklyCompetitionSyncIfNeeded({ includeMissingMatches: false }).catch((err) => {
            console.warn('Weekly RFFM competition sync notice:', err);
          });
        }
      })
      .catch((err) => {
        console.warn('Background Firestore club sync notice:', err);
      });

    return () => {
      cancelled = true;
      unsubscribeClubSync();
    };
  }, [loading, user?.id, user?.email, user?.role, (user?.allowedModules || []).join(',')]);

  if (loading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <div className="animate-pulse text-xl font-bold tracking-tighter text-blue-600">
          CLUB SCOUTING...
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={!user ? <Login /> : <Navigate to="/" />} />
          <Route path="/register" element={!user ? <Register /> : <Navigate to="/" />} />

          {/* Main Portal Landing Home */}
          <Route path="/" element={user ? <Home /> : <Navigate to="/login" />} />

          <Route element={user ? <Layout /> : <Navigate to="/login" />}>
            <Route
              path="/scouting"
              element={
                <ProtectedModuleRoute>
                  <Dashboard />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/gestion-equipo"
              element={
                <ProtectedModuleRoute>
                  <GestionEquipo />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/players"
              element={
                <ProtectedModuleRoute>
                  <Players />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/players/new"
              element={
                <ProtectedModuleRoute>
                  <PlayerForm />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/players/:id"
              element={
                <ProtectedModuleRoute>
                  <PlayerDetail />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/players/:id/edit"
              element={
                <ProtectedModuleRoute>
                  <PlayerForm />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/comparison"
              element={
                <ProtectedModuleRoute>
                  <Comparison />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/analytics"
              element={
                <ProtectedModuleRoute>
                  <Analytics />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/observers"
              element={canAccessObserversModule(user) ? <Observers /> : <Navigate to="/" />}
            />
            <Route
              path="/needs"
              element={
                <ProtectedModuleRoute>
                  <Needs />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/coaches"
              element={
                <ProtectedModuleRoute>
                  <Coaches />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/campograma"
              element={
                <ProtectedModuleRoute>
                  <Campograma />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/estadisticas-rivales"
              element={
                <ProtectedModuleRoute>
                  <EstadisticasRivales />
                </ProtectedModuleRoute>
              }
            />
            <Route
              path="/admin"
              element={canAccessAdminPanel(user) ? <Admin /> : <Navigate to="/" />}
            />
            <Route path="/profile" element={<Profile />} />
          </Route>

          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
        <Toaster position="top-right" />
      </BrowserRouter>
    </TooltipProvider>
  );
}
