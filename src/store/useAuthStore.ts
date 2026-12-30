import { create } from 'zustand';
import {
  registerSupabaseAccessTokenGetter,
  registerSupabaseAuthActorGetter,
  supabase,
} from '../lib/supabase';
import { User } from '../types';
import {
  ADMIN_EMAIL,
  ALEJANDRO_EMAIL,
  ALL_CLUB_MODULES,
  CLUB_MODULES,
  ClubSessionSyncResult,
  clearClubSyncHashCache,
  getActiveClubAuthUser,
  isStrictAdminEmail,
  isStrictAlejandroEmail,
  signOutFirebaseSession,
  syncAuthenticatedClubSession,
} from '../lib/clubAccessAndSync';
import { clearAllRffmPlayerStatsLocalCache } from '../lib/rffmPlayerStatsStore';
import { resetScoutingPlayersMemoryCacheOnLogout } from '../lib/scoutingPlayersStore';
import { registerRbacActorGetter } from '../lib/permissions';

interface AuthState {
  user: User | null;
  loading: boolean;
  sessionSynced: boolean;
  sessionError: string | null;
  hasSupabaseRoleClaim: boolean;
  lastSessionSyncAt: number | null;
  setUser: (user: User | null) => void;
  applyVerifiedSession: (session: ClubSessionSyncResult) => void;
  signOut: (errorMessage?: string | null) => Promise<void>;
  refreshUser: (options?: { forceRefresh?: boolean }) => Promise<void>;
}

function normalizeAuthorizedUser(user: User): User | null {
  const cleanEmail = (user.email || '').trim().toLowerCase();
  const isPrimaryAdmin = isStrictAdminEmail(cleanEmail);
  const isAlejandro = isStrictAlejandroEmail(cleanEmail);
  const isAuthorizedClubUser =
    user.active !== false && (user.role === 'ADMIN' || user.role === 'SCOUT_EDITOR');

  if (!isPrimaryAdmin && !isAlejandro && !isAuthorizedClubUser) {
    return null;
  }

  if (isPrimaryAdmin) {
    return {
      ...user,
      role: 'admin',
      email: ADMIN_EMAIL,
      active: true,
      allowedModules: CLUB_MODULES.map((m) => m.id),
    };
  }
  if (isAlejandro) {
    return {
      ...user,
      role: 'scout',
      email: ALEJANDRO_EMAIL,
      allowedModules: Array.isArray(user.allowedModules) ? user.allowedModules : [],
    };
  }
  if (user.role === 'ADMIN') {
    return {
      ...user,
      email: cleanEmail,
      active: true,
      allowedModules: [...ALL_CLUB_MODULES],
    };
  }
  return {
    ...user,
    role: 'SCOUT_EDITOR',
    email: cleanEmail,
    active: user.active !== false,
    allowedModules: Array.isArray(user.allowedModules) ? user.allowedModules : [],
  };
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  loading: true,
  sessionSynced: false,
  sessionError: null,
  hasSupabaseRoleClaim: false,
  lastSessionSyncAt: null,
  setUser: (user) => {
    if (!user) {
      set({
        user: null,
        loading: false,
        sessionSynced: false,
        hasSupabaseRoleClaim: false,
        lastSessionSyncAt: null,
      });
      return;
    }

    const normalized = normalizeAuthorizedUser(user);
    if (!normalized) {
      supabase.auth.signOut().catch(() => {});
      signOutFirebaseSession().catch(() => {});
      set({
        user: null,
        loading: false,
        sessionSynced: false,
        hasSupabaseRoleClaim: false,
        lastSessionSyncAt: null,
      });
      return;
    }

    set({ user: normalized, loading: false, sessionError: null });
  },
  applyVerifiedSession: (session) => {
    const normalized = normalizeAuthorizedUser(session.user);
    if (!normalized) {
      supabase.auth.signOut().catch(() => {});
      signOutFirebaseSession().catch(() => {});
      set({
        user: null,
        loading: false,
        sessionSynced: false,
        sessionError: 'Rol o cuenta no autorizada en Captación y Scouting.',
        hasSupabaseRoleClaim: false,
        lastSessionSyncAt: null,
      });
      return;
    }

    set({
      user: normalized,
      loading: false,
      sessionSynced: true,
      sessionError: null,
      hasSupabaseRoleClaim: Boolean(session.hasSupabaseRoleClaim),
      lastSessionSyncAt: Date.now(),
    });
  },
  signOut: async (errorMessage = null) => {
    clearAllRffmPlayerStatsLocalCache();
    resetScoutingPlayersMemoryCacheOnLogout();
    clearClubSyncHashCache();
    try {
      await supabase.auth.signOut();
    } catch {
      // ignore local signout error
    }
    try {
      await signOutFirebaseSession();
    } catch {
      // ignore firebase signout error
    }
    set({
      user: null,
      loading: false,
      sessionSynced: false,
      sessionError: errorMessage,
      hasSupabaseRoleClaim: false,
      lastSessionSyncAt: null,
    });
  },
  refreshUser: async (options) => {
    try {
      const fbUser = getActiveClubAuthUser();
      if (!fbUser || !fbUser.email) {
        await useAuthStore.getState().signOut(null);
        return;
      }
      if (!fbUser.emailVerified) {
        await useAuthStore
          .getState()
          .signOut('Acceso denegado: Se requiere una cuenta Google con correo verificado.');
        return;
      }

      const sessionResult = await syncAuthenticatedClubSession(fbUser, options);
      useAuthStore.getState().applyVerifiedSession(sessionResult);
    } catch (error: any) {
      console.error('Auth refresh failed:', error);
      const message =
        typeof error?.message === 'string' && error.message
          ? error.message
          : 'No se pudo validar tu sesión con el servidor.';
      await useAuthStore.getState().signOut(message);
    }
  },
}));

registerRbacActorGetter(() => useAuthStore.getState().user);
registerSupabaseAuthActorGetter(() => useAuthStore.getState().user);
registerSupabaseAccessTokenGetter(async () => {
  const state = useAuthStore.getState();
  const fbUser = getActiveClubAuthUser();
  if (!fbUser || !fbUser.emailVerified || !state.user || !state.sessionSynced) {
    return null;
  }
  if (typeof fbUser.getIdToken !== 'function') {
    return null;
  }
  try {
    return await fbUser.getIdToken();
  } catch {
    return null;
  }
});
