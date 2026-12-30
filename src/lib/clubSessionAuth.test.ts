import { afterEach, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const memoryStore = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length() {
    return memoryStore.size;
  },
  clear() {
    memoryStore.clear();
  },
  getItem(key: string) {
    return memoryStore.has(key) ? memoryStore.get(key)! : null;
  },
  key(index: number) {
    return Array.from(memoryStore.keys())[index] ?? null;
  },
  removeItem(key: string) {
    memoryStore.delete(key);
  },
  setItem(key: string, value: string) {
    memoryStore.set(key, String(value));
  },
};

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

import {
  ADMIN_EMAIL,
  ALEJANDRO_EMAIL,
  ALL_CLUB_MODULES,
  ClubUserAccessRecord,
  ClubUserSyncError,
  JAVIER_EMAIL,
  ScoutAccessConfig,
  isRouteAllowedForUser,
  resetClubSyncRuntimeStateForTests,
  setClubSyncDriverForTests,
  syncAuthenticatedClubSession,
} from './clubAccessAndSync';
import {
  canAccessAdminPanel,
  canAccessObserversModule,
  canCreateOrEditRecords,
  canDeleteRecords,
  canManageUsers,
} from './permissions';
import { useAuthStore } from '../store/useAuthStore';
import { getRegisteredSupabaseAccessToken } from './supabase';
import {
  handleClubSessionSync,
  type ClubAdminUsersDependencies,
  type FirestoreUsersRepository,
  type SupabaseUserRecord,
  type SupabaseUsersRepository,
} from '../server/clubAdminUsers';
import {
  ADMIN_AUTHORIZED_EMAIL,
  ALEJANDRO_AUTHORIZED_EMAIL,
  CLUB_USERS_COLLECTION,
  EXPECTED_FIREBASE_PROJECT_ID,
  JAVIER_AUTHORIZED_EMAIL,
  clubUserEmailToDocId,
  type ServerClubUserAccessState,
  type ServerScoutAccessState,
} from '../server/clubAuth';

const originalFetch = globalThis.fetch;

interface MockTokenRecord {
  uid: string;
  aud: string;
  email: string;
  email_verified: boolean;
  name?: string;
}

function createSessionIntegrationHarness(options: {
  adminUid?: string;
  supabaseMissingServiceKey?: boolean;
} = {}) {
  const adminUid = options.adminUid || 'uid-admin-angel-real';
  const firestoreMap = new Map<
    string,
    ServerClubUserAccessState & { id: string; updatedBy?: string }
  >();
  const supabaseMap = new Map<string, SupabaseUserRecord>();
  const tokens: Record<string, MockTokenRecord> = {};

  let scoutAccess: ServerScoutAccessState | null = {
    email: ALEJANDRO_AUTHORIZED_EMAIL,
    uid: '',
    uidLocked: false,
    active: true,
    allowedModules: ['scouting'],
  };

  let currentFirebaseUser: {
    uid: string;
    email: string | null;
    emailVerified: boolean;
    displayName?: string | null;
    getIdToken: (forceRefresh?: boolean) => Promise<string>;
  } | null = null;

  let sessionApiCalls = 0;
  let firebaseSignOutCalls = 0;
  let missingServiceKey = options.supabaseMissingServiceKey ?? false;

  const firestoreRepo: FirestoreUsersRepository = {
    async listClubUsers() {
      return Array.from(firestoreMap.values());
    },
    async getClubUser(email: string) {
      return firestoreMap.get(email.trim().toLowerCase()) || null;
    },
    async upsertClubUser(params) {
      const cleanEmail = params.email.trim().toLowerCase();
      const saved: ServerClubUserAccessState & { id: string; updatedBy?: string } = {
        id: clubUserEmailToDocId(cleanEmail),
        email: cleanEmail,
        nombre: params.nombre,
        role: params.role,
        active: params.active,
        allowedModules: [...params.allowedModules],
        uid: params.uid,
        uidLocked: params.uidLocked,
        updatedBy: params.updatedBy,
      };
      firestoreMap.set(cleanEmail, saved);
      return saved;
    },
    async sealClubUserUid(email: string, uid: string) {
      const cleanEmail = email.trim().toLowerCase();
      const existing = firestoreMap.get(cleanEmail);
      if (!existing || !existing.active) {
        throw new Error('Tu cuenta no está activa o no coincide con el perfil autorizado.');
      }
      if (existing.uidLocked || existing.uid) {
        if (existing.uid !== uid) {
          throw new Error('El UID no coincide con el vínculo autorizado y sellado.');
        }
        return existing;
      }
      const sealed = { ...existing, uid, uidLocked: true, updatedBy: cleanEmail };
      firestoreMap.set(cleanEmail, sealed);
      return sealed;
    },
    async getScoutAccess() {
      return scoutAccess ? { ...scoutAccess, allowedModules: [...scoutAccess.allowedModules] } : null;
    },
  };

  const supabaseRepo: SupabaseUsersRepository = {
    get isConfigured() {
      return !missingServiceKey;
    },
    get hasUrlOnlyMissingServiceKey() {
      return missingServiceKey;
    },
    async listUsers() {
      return { data: Array.from(supabaseMap.values()), error: null };
    },
    async upsertUserByEmail(row) {
      if (missingServiceKey) {
        return { data: null, error: 'Falta SUPABASE_SERVICE_ROLE_KEY' };
      }
      const cleanEmail = row.email.trim().toLowerCase();
      const prev = supabaseMap.get(cleanEmail);
      const saved: SupabaseUserRecord = {
        id: prev?.id || `sb-uuid-${supabaseMap.size + 1}`,
        nombre: row.nombre,
        email: cleanEmail,
        role: row.role,
        firebase_uid: row.firebase_uid,
        active: row.active,
        allowed_modules: [...row.allowed_modules],
        invited_by: row.invited_by ?? prev?.invited_by ?? null,
        updated_at: row.updated_at || new Date().toISOString(),
      };
      supabaseMap.set(cleanEmail, saved);
      return { data: saved, error: null };
    },
  };

  const deps: ClubAdminUsersDependencies = {
    getAdminConfiguredUid: () => adminUid,
    async authorizeAdmin() {
      return { ok: false, statusCode: 403, error: 'No requerido en test de sesión' };
    },
    async verifyIdToken(token: string) {
      const decoded = tokens[token];
      if (!decoded) {
        const err = new Error('Sesión no válida, revocada o caducada.') as Error & {
          statusCode?: 401 | 503;
          code?: string;
        };
        err.statusCode = 401;
        err.code = 'auth/id-token-expired';
        throw err;
      }
      return decoded as any;
    },
    firestoreRepo,
    supabaseRepo,
  };

  setClubSyncDriverForTests({
    getCurrentUser: () => currentFirebaseUser,
    ensureAlejandroAccessInitializedByAdmin: async () => ({
      email: ALEJANDRO_EMAIL,
      uid: scoutAccess?.uid || '',
      uidLocked: Boolean(scoutAccess?.uidLocked),
      nombre: 'Alejandro Saguar',
      role: 'scout',
      active: scoutAccess?.active ?? true,
      allowedModules: (scoutAccess?.allowedModules || []) as any,
      updatedBy: ADMIN_EMAIL,
    }),
    ensurePrimaryAdminInClubUsers: async (fbUser) => {
      await firestoreRepo.upsertClubUser({
        email: ADMIN_EMAIL,
        nombre: fbUser.displayName || 'Ángel Saguar',
        role: 'ADMIN',
        active: true,
        allowedModules: [...ALL_CLUB_MODULES],
        uid: fbUser.uid,
        uidLocked: true,
        updatedBy: ADMIN_EMAIL,
      });
    },
    bindAndVerifyAlejandroUid: async (fbUser) => {
      const cleanEmail = (fbUser.email || '').trim().toLowerCase();
      if (!fbUser.emailVerified || cleanEmail !== ALEJANDRO_EMAIL || !scoutAccess) {
        throw new Error('Acceso denegado: Cuenta no autorizada o correo Google no verificado.');
      }
      if (!scoutAccess.active) {
        throw new Error('El acceso para asaguar04@gmail.com se encuentra desactivado.');
      }
      if (!scoutAccess.uid && !scoutAccess.uidLocked) {
        scoutAccess = { ...scoutAccess, uid: fbUser.uid, uidLocked: true };
      } else if (scoutAccess.uid !== fbUser.uid) {
        throw new Error(
          'Alerta de seguridad: El UID de Firebase Authentication no coincide con el UID sellado para asaguar04@gmail.com.'
        );
      }
      return {
        email: ALEJANDRO_EMAIL,
        uid: scoutAccess.uid,
        uidLocked: scoutAccess.uidLocked,
        nombre: 'Alejandro Saguar',
        role: 'scout',
        active: scoutAccess.active,
        allowedModules: scoutAccess.allowedModules as any,
        updatedBy: ADMIN_EMAIL,
      } satisfies ScoutAccessConfig;
    },
    bindAndVerifyClubUser: async (fbUser) => {
      const cleanEmail = (fbUser.email || '').trim().toLowerCase();
      if (!fbUser.emailVerified || !cleanEmail || !fbUser.uid) {
        throw new Error('Acceso denegado: Se requiere una cuenta Google con correo verificado.');
      }
      const existing = await firestoreRepo.getClubUser(cleanEmail);
      if (!existing || existing.email !== cleanEmail) {
        throw new Error(`Acceso denegado: La cuenta "${cleanEmail}" no está autorizada.`);
      }
      if (!existing.active) {
        throw new Error(`El acceso para ${cleanEmail} se encuentra desactivado por el administrador.`);
      }
      if ((existing.uidLocked || existing.uid) && existing.uid !== fbUser.uid) {
        throw new Error(
          `Alerta de seguridad: El UID de Firebase Authentication no coincide con el UID sellado para ${cleanEmail}.`
        );
      }
      // Note: When unsealed, we intentionally preserve unsealed state here so /api/club/session
      // performs the atomic server-side sealClubUserUid and Supabase sync, just like in production.
      return {
        id: existing.id || `${CLUB_USERS_COLLECTION}_${cleanEmail}`,
        email: existing.email,
        uid: existing.uid,
        uidLocked: existing.uidLocked,
        nombre: existing.nombre || cleanEmail.split('@')[0],
        role: existing.role,
        active: existing.active,
        allowedModules: existing.allowedModules as any,
        updatedBy: existing.updatedBy || ADMIN_EMAIL,
      } satisfies ClubUserAccessRecord;
    },
    getAlejandroAccessConfig: async () => ({
      email: ALEJANDRO_EMAIL,
      uid: scoutAccess?.uid || '',
      uidLocked: Boolean(scoutAccess?.uidLocked),
      nombre: 'Alejandro Saguar',
      role: 'scout',
      active: scoutAccess?.active ?? true,
      allowedModules: (scoutAccess?.allowedModules || []) as any,
      updatedBy: ADMIN_EMAIL,
    }),
    getClubUserAccessByEmail: async (email) => {
      const rec = await firestoreRepo.getClubUser(email);
      if (!rec) return null;
      return {
        id: rec.id,
        email: rec.email,
        uid: rec.uid,
        uidLocked: rec.uidLocked,
        nombre: rec.nombre || rec.email.split('@')[0],
        role: rec.role,
        active: rec.active,
        allowedModules: rec.allowedModules as any,
        updatedBy: rec.updatedBy || ADMIN_EMAIL,
      };
    },
    signOutFirebase: async () => {
      firebaseSignOutCalls += 1;
      currentFirebaseUser = null;
    },
  });

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const method = String(init?.method || 'GET').toUpperCase();
    const headers = (init?.headers || {}) as Record<string, string>;
    const authHeader = headers.Authorization || headers.authorization;

    if (url === '/api/club/session' && (method === 'POST' || method === 'GET')) {
      sessionApiCalls += 1;
      const res = await handleClubSessionSync(authHeader, deps);
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: false, error: 'Ruta inesperada' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  return {
    firestoreRepo,
    firestoreMap,
    supabaseMap,
    tokens,
    setCurrentFirebaseUser(
      fbUser: {
        uid: string;
        email: string | null;
        emailVerified: boolean;
        displayName?: string | null;
        getIdToken: (forceRefresh?: boolean) => Promise<string>;
      } | null
    ) {
      currentFirebaseUser = fbUser;
    },
    setScoutAccess(next: ServerScoutAccessState | null) {
      scoutAccess = next;
    },
    setMissingServiceKey(val: boolean) {
      missingServiceKey = val;
    },
    getSessionApiCalls: () => sessionApiCalls,
    getFirebaseSignOutCalls: () => firebaseSignOutCalls,
  };
}

beforeEach(() => {
  memoryStore.clear();
  resetClubSyncRuntimeStateForTests();
  useAuthStore.setState({
    user: null,
    loading: true,
    sessionSynced: false,
    sessionError: null,
    hasSupabaseRoleClaim: false,
    lastSessionSyncAt: null,
  });
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  resetClubSyncRuntimeStateForTests();
  globalThis.fetch = originalFetch;
});

test('FASE 4 — Login ADMIN valida Firestore + /api/club/session y habilita acceso total y gestión de usuarios', async () => {
  const harness = createSessionIntegrationHarness({ adminUid: 'uid-admin-angel-real' });
  harness.tokens['token-admin-valid'] = {
    uid: 'uid-admin-angel-real',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: ADMIN_AUTHORIZED_EMAIL,
    email_verified: true,
    name: 'Ángel Saguar',
  };

  const fbAdmin = {
    uid: 'uid-admin-angel-real',
    email: ADMIN_AUTHORIZED_EMAIL,
    emailVerified: true,
    displayName: 'Ángel Saguar',
    getIdToken: async () => 'token-admin-valid',
  };
  harness.setCurrentFirebaseUser(fbAdmin);

  await useAuthStore.getState().refreshUser();
  const state = useAuthStore.getState();

  assert.equal(state.loading, false);
  assert.equal(state.sessionSynced, true);
  assert.equal(state.sessionError, null);
  assert.ok(state.user);
  assert.equal(state.user?.email, ADMIN_EMAIL);
  assert.equal(state.user?.role, 'admin');
  assert.deepEqual(state.user?.allowedModules, ALL_CLUB_MODULES);

  assert.equal(canAccessAdminPanel(state.user), true);
  assert.equal(canManageUsers(state.user), true);
  assert.equal(canDeleteRecords(state.user), true);
  assert.equal(isRouteAllowedForUser('/admin', state.user?.role, state.user?.allowedModules as any), true);
  assert.equal(harness.supabaseMap.get(ADMIN_EMAIL)?.firebase_uid, 'uid-admin-angel-real');
  assert.equal(await getRegisteredSupabaseAccessToken(), 'token-admin-valid');
});

test('FASE 4 — Login SCOUT_EDITOR sella UID en primer acceso, carga módulos autorizados y bloquea /admin y borrado', async () => {
  const harness = createSessionIntegrationHarness();
  await harness.firestoreRepo.upsertClubUser({
    email: 'ayudante.uno@club.es',
    nombre: 'Ayudante Uno',
    role: 'SCOUT_EDITOR',
    active: true,
    allowedModules: ['scouting', 'gestion-equipo'],
    uid: '',
    uidLocked: false,
    updatedBy: ADMIN_EMAIL,
  });

  harness.tokens['token-ayudante-1'] = {
    uid: 'firebase-uid-ayudante-1',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: 'ayudante.uno@club.es',
    email_verified: true,
    name: 'Ayudante Uno',
  };

  const fbAssistant = {
    uid: 'firebase-uid-ayudante-1',
    email: 'ayudante.uno@club.es',
    emailVerified: true,
    displayName: 'Ayudante Uno',
    getIdToken: async () => 'token-ayudante-1',
  };
  harness.setCurrentFirebaseUser(fbAssistant);

  await useAuthStore.getState().refreshUser();
  const state = useAuthStore.getState();

  assert.equal(state.sessionSynced, true);
  assert.equal(state.user?.role, 'SCOUT_EDITOR');
  assert.deepEqual(state.user?.allowedModules, ['scouting', 'gestion-equipo']);
  assert.equal(canCreateOrEditRecords(state.user), true);
  assert.equal(canAccessObserversModule(state.user), true);
  assert.equal(canDeleteRecords(state.user), false);
  assert.equal(canManageUsers(state.user), false);
  assert.equal(canAccessAdminPanel(state.user), false);
  assert.equal(isRouteAllowedForUser('/admin', state.user?.role, state.user?.allowedModules as any), false);
  assert.equal(isRouteAllowedForUser('/scouting', state.user?.role, state.user?.allowedModules as any), true);
  assert.equal(isRouteAllowedForUser('/campograma', state.user?.role, state.user?.allowedModules as any), false);

  // Verifica sellado automático en Firestore y sincronización en Supabase public.users
  assert.equal(harness.firestoreMap.get('ayudante.uno@club.es')?.uidLocked, true);
  assert.equal(harness.firestoreMap.get('ayudante.uno@club.es')?.uid, 'firebase-uid-ayudante-1');
  assert.equal(harness.supabaseMap.get('ayudante.uno@club.es')?.firebase_uid, 'firebase-uid-ayudante-1');
});

test('FASE 4 — Bloquea usuario no autorizado, email no verificado, suspendido y UID incorrecto cerrando sesión', async () => {
  const harness = createSessionIntegrationHarness();

  await harness.firestoreRepo.upsertClubUser({
    email: 'suspendido@club.es',
    nombre: 'Suspendido',
    role: 'SCOUT_EDITOR',
    active: false,
    allowedModules: ['scouting'],
    uid: 'uid-suspendido',
    uidLocked: true,
    updatedBy: ADMIN_EMAIL,
  });

  await harness.firestoreRepo.upsertClubUser({
    email: 'activo@club.es',
    nombre: 'Activo',
    role: 'SCOUT_EDITOR',
    active: true,
    allowedModules: ['scouting'],
    uid: 'uid-real-sellado',
    uidLocked: true,
    updatedBy: ADMIN_EMAIL,
  });

  harness.tokens['token-intruso'] = {
    uid: 'uid-intruso',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: 'intruso@gmail.com',
    email_verified: true,
  };
  harness.tokens['token-suspendido'] = {
    uid: 'uid-suspendido',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: 'suspendido@club.es',
    email_verified: true,
  };
  harness.tokens['token-spoof'] = {
    uid: 'uid-suplantado-otro',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: 'activo@club.es',
    email_verified: true,
  };

  // 1. Usuario no autorizado
  harness.setCurrentFirebaseUser({
    uid: 'uid-intruso',
    email: 'intruso@gmail.com',
    emailVerified: true,
    getIdToken: async () => 'token-intruso',
  });
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);
  assert.ok(useAuthStore.getState().sessionError);

  // 2. Email no verificado
  harness.setCurrentFirebaseUser({
    uid: 'uid-real-sellado',
    email: 'activo@club.es',
    emailVerified: false,
    getIdToken: async () => 'token-spoof',
  });
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);

  // 3. Usuario suspendido (active = false)
  harness.setCurrentFirebaseUser({
    uid: 'uid-suspendido',
    email: 'suspendido@club.es',
    emailVerified: true,
    getIdToken: async () => 'token-suspendido',
  });
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);

  // 4. UID incorrecto
  harness.setCurrentFirebaseUser({
    uid: 'uid-suplantado-otro',
    email: 'activo@club.es',
    emailVerified: true,
    getIdToken: async () => 'token-spoof',
  });
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);
  assert.ok(harness.getFirebaseSignOutCalls() >= 3);
});

test('FASE 4 — Maneja sesión caducada (401 -> forceRefresh 1 vez), rechazo de /api/club/session y cierre de sesión limpio', async () => {
  const harness = createSessionIntegrationHarness({ adminUid: 'uid-admin-angel-real' });
  harness.tokens['fresh-admin-token'] = {
    uid: 'uid-admin-angel-real',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: ADMIN_AUTHORIZED_EMAIL,
    email_verified: true,
  };

  let tokenRefreshAttempts = 0;
  const fbAdminStaleThenFresh = {
    uid: 'uid-admin-angel-real',
    email: ADMIN_AUTHORIZED_EMAIL,
    emailVerified: true,
    displayName: 'Ángel Saguar',
    getIdToken: async (forceRefresh?: boolean) => {
      tokenRefreshAttempts += 1;
      return forceRefresh ? 'fresh-admin-token' : 'expired-token';
    },
  };
  harness.setCurrentFirebaseUser(fbAdminStaleThenFresh);

  // Primer token caducado -> reintenta 1 vez con forceRefresh=true y recupera la sesión
  await useAuthStore.getState().refreshUser();
  assert.equal(tokenRefreshAttempts, 2);
  assert.equal(useAuthStore.getState().sessionSynced, true);
  assert.equal(useAuthStore.getState().user?.email, ADMIN_EMAIL);

  // Deduplicación single-flight cuando Login y onAuthStateChanged validan en paralelo
  const fbAdminFresh = {
    uid: 'uid-admin-angel-real',
    email: ADMIN_AUTHORIZED_EMAIL,
    emailVerified: true,
    displayName: 'Ángel Saguar',
    getIdToken: async () => 'fresh-admin-token',
  };
  const beforeCalls = harness.getSessionApiCalls();
  await Promise.all([
    syncAuthenticatedClubSession(fbAdminFresh),
    syncAuthenticatedClubSession(fbAdminFresh),
  ]);
  assert.equal(harness.getSessionApiCalls() - beforeCalls, 1);

  // Token permanentemente revocado (401 tras forceRefresh) -> cierra sesión y limpia estado
  harness.setCurrentFirebaseUser({
    uid: 'uid-admin-angel-real',
    email: ADMIN_AUTHORIZED_EMAIL,
    emailVerified: true,
    getIdToken: async () => 'revoked-token-forever',
  });
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);
  assert.equal(await getRegisteredSupabaseAccessToken(), null);

  // Fallo del servidor /api/club/session (503) -> no permite acceso sin sincronización
  harness.setMissingServiceKey(true);
  harness.setCurrentFirebaseUser({
    uid: 'uid-admin-angel-real',
    email: ADMIN_AUTHORIZED_EMAIL,
    emailVerified: true,
    getIdToken: async () => 'fresh-admin-token',
  });
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);

  // Recuperación tras nuevo login y cierre de sesión manual (signOut limpia caches, token y store)
  harness.setMissingServiceKey(false);
  harness.setCurrentFirebaseUser(fbAdminFresh);
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().sessionSynced, true);
  localStorage.setItem('afe_club_sync_hashes_v1', JSON.stringify({ doc1: 'abc' }));
  await useAuthStore.getState().signOut();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);
  assert.equal(localStorage.getItem('afe_club_sync_hashes_v1'), null);
  assert.equal(await getRegisteredSupabaseAccessToken(), null);
});

test('FASE 4 — Migra Alejandro (asaguar04@gmail.com) a SCOUT_EDITOR conservando UID/respaldo y no expone secretos en cliente', async () => {
  const harness = createSessionIntegrationHarness();
  harness.tokens['token-alejandro'] = {
    uid: 'uid-alejandro-ipad',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: ALEJANDRO_AUTHORIZED_EMAIL,
    email_verified: true,
    name: 'Alejandro Saguar',
  };

  harness.setCurrentFirebaseUser({
    uid: 'uid-alejandro-ipad',
    email: ALEJANDRO_AUTHORIZED_EMAIL,
    emailVerified: true,
    displayName: 'Alejandro Saguar',
    getIdToken: async () => 'token-alejandro',
  });

  await useAuthStore.getState().refreshUser();
  const state = useAuthStore.getState();

  assert.equal(state.sessionSynced, true);
  assert.equal(state.user?.email, ALEJANDRO_EMAIL);
  assert.equal(state.user?.role, 'SCOUT_EDITOR');
  assert.deepEqual(state.user?.allowedModules, ['scouting']);
  assert.equal(canCreateOrEditRecords(state.user), true);
  assert.equal(canDeleteRecords(state.user), false);
  assert.equal(canManageUsers(state.user), false);
  assert.equal(canAccessAdminPanel(state.user), false);
  assert.equal(canAccessObserversModule(state.user), true);
  assert.equal(harness.supabaseMap.get(ALEJANDRO_EMAIL)?.role, 'SCOUT_EDITOR');
  assert.equal(harness.supabaseMap.get(ALEJANDRO_EMAIL)?.firebase_uid, 'uid-alejandro-ipad');
  assert.equal(harness.firestoreMap.get(ALEJANDRO_EMAIL)?.role, 'SCOUT_EDITOR');
  assert.equal(harness.firestoreMap.get(ALEJANDRO_EMAIL)?.uid, 'uid-alejandro-ipad');
  assert.equal(harness.firestoreMap.get(ALEJANDRO_EMAIL)?.uidLocked, true);
  assert.equal((await harness.firestoreRepo.getScoutAccess())?.active, true);

  // Nunca confiar en un role falsificado en el cliente si /api/club/session falla
  harness.setCurrentFirebaseUser({
    uid: 'uid-alejandro-ipad',
    email: ALEJANDRO_AUTHORIZED_EMAIL,
    emailVerified: true,
    getIdToken: async () => 'token-invalid-after-revoke',
  });
  await assert.rejects(
    () => syncAuthenticatedClubSession(undefined, { forceRefresh: true }),
    (err: unknown) => err instanceof ClubUserSyncError && err.statusCode === 401
  );

  // Verificación estática de cero secretos privados en los archivos de FASE 4
  const clientFiles = [
    'src/pages/Login.tsx',
    'src/App.tsx',
    'src/store/useAuthStore.ts',
    'src/lib/clubAccessAndSync.ts',
  ];
  for (const rel of clientFiles) {
    const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.equal(content.includes('SUPABASE_SERVICE_ROLE_KEY'), false, rel);
    assert.equal(content.includes('FIREBASE_SERVICE_ACCOUNT_JSON'), false, rel);
  }
});

test('FASE 6 — Javier (javier.futbol@gmail.com) sella su UID real al iniciar sesión, hereda módulos habilitados de Alejandro sin alterarlo y bloquea borrado/admin', async () => {
  const harness = createSessionIntegrationHarness();
  harness.setScoutAccess({
    email: ALEJANDRO_AUTHORIZED_EMAIL,
    uid: 'uid-alejandro-existente-intacto',
    uidLocked: true,
    active: true,
    allowedModules: ['scouting', 'campograma', 'needs', 'gestion-equipo', 'estadisticas-rivales'],
  });

  // Antes de iniciar sesión, Javier no tiene UID inventado ni ficha previa requerida
  assert.equal(harness.firestoreMap.get(JAVIER_EMAIL), undefined);

  harness.tokens['token-javier-google'] = {
    uid: 'uid-javier-google-real',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: JAVIER_AUTHORIZED_EMAIL,
    email_verified: true,
    name: 'Javier',
  };

  harness.setCurrentFirebaseUser({
    uid: 'uid-javier-google-real',
    email: JAVIER_AUTHORIZED_EMAIL,
    emailVerified: true,
    displayName: 'Javier',
    getIdToken: async () => 'token-javier-google',
  });

  await useAuthStore.getState().refreshUser();
  const state = useAuthStore.getState();

  assert.equal(state.sessionSynced, true);
  assert.equal(state.sessionError, null);
  assert.equal(state.user?.email, JAVIER_EMAIL);
  assert.equal(state.user?.role, 'SCOUT_EDITOR');
  assert.deepEqual(state.user?.allowedModules, [
    'scouting',
    'campograma',
    'needs',
    'gestion-equipo',
    'estadisticas-rivales',
  ]);

  // Permisos operativos idénticos sin borrado ni administración de usuarios
  assert.equal(canCreateOrEditRecords(state.user), true);
  assert.equal(canDeleteRecords(state.user), false);
  assert.equal(canManageUsers(state.user), false);
  assert.equal(canAccessAdminPanel(state.user), false);
  assert.equal(isRouteAllowedForUser('/admin', state.user?.role, state.user?.allowedModules as any), false);
  assert.equal(isRouteAllowedForUser('/scouting', state.user?.role, state.user?.allowedModules as any), true);
  assert.equal(isRouteAllowedForUser('/gestion-equipo', state.user?.role, state.user?.allowedModules as any), true);

  // UID real sellado en Firestore y sincronizado en Supabase sin duplicados
  const javierFs = harness.firestoreMap.get(JAVIER_EMAIL);
  assert.equal(javierFs?.id, 'javier_futbol_gmail_com');
  assert.equal(javierFs?.uid, 'uid-javier-google-real');
  assert.equal(javierFs?.uidLocked, true);
  assert.equal(javierFs?.role, 'SCOUT_EDITOR');
  assert.equal(harness.supabaseMap.get(JAVIER_EMAIL)?.firebase_uid, 'uid-javier-google-real');
  assert.equal(harness.supabaseMap.get(JAVIER_EMAIL)?.role, 'SCOUT_EDITOR');

  // Alejandro permanece 100% intacto (no modificado)
  const alejandroAfter = await harness.firestoreRepo.getScoutAccess();
  assert.equal(alejandroAfter?.uid, 'uid-alejandro-existente-intacto');
  assert.equal(alejandroAfter?.uidLocked, true);
  assert.equal(harness.firestoreMap.get(ALEJANDRO_EMAIL), undefined);

  // Rechaza suplantación con otro UID de Google para javier.futbol@gmail.com
  harness.tokens['token-javier-spoof'] = {
    uid: 'uid-javier-suplantado',
    aud: EXPECTED_FIREBASE_PROJECT_ID,
    email: JAVIER_AUTHORIZED_EMAIL,
    email_verified: true,
    name: 'Javier Falso',
  };
  harness.setCurrentFirebaseUser({
    uid: 'uid-javier-suplantado',
    email: JAVIER_AUTHORIZED_EMAIL,
    emailVerified: true,
    getIdToken: async () => 'token-javier-spoof',
  });
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);

  // Rechaza si el administrador suspende a Javier (active = false)
  await harness.firestoreRepo.upsertClubUser({
    email: JAVIER_EMAIL,
    nombre: 'Javier',
    role: 'SCOUT_EDITOR',
    active: false,
    allowedModules: ['scouting'],
    uid: 'uid-javier-google-real',
    uidLocked: true,
    updatedBy: ADMIN_EMAIL,
  });
  harness.setCurrentFirebaseUser({
    uid: 'uid-javier-google-real',
    email: JAVIER_AUTHORIZED_EMAIL,
    emailVerified: true,
    getIdToken: async () => 'token-javier-google',
  });
  await useAuthStore.getState().refreshUser();
  assert.equal(useAuthStore.getState().user, null);
  assert.equal(useAuthStore.getState().sessionSynced, false);
});

