import { afterEach, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const memoryStore = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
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
  } satisfies Storage,
  configurable: true,
  writable: true,
});

import {
  ADMIN_EMAIL,
  ALL_CLUB_MODULES,
  ClubUserSyncError,
  listClubUsersByAdmin,
  listClubUsersWithSyncStatusByAdmin,
  resetClubSyncRuntimeStateForTests,
  retryClubUserSyncByAdmin,
  setClubSyncDriverForTests,
  upsertClubUserByAdmin,
} from './clubAccessAndSync';
import { registerRbacActorGetter } from './permissions';
import {
  handleGetAdminUsers,
  handleUpsertAdminUser,
  type ClubAdminUsersDependencies,
  type FirestoreUsersRepository,
  type SupabaseUserRecord,
  type SupabaseUsersRepository,
} from '../server/clubAdminUsers';
import {
  ADMIN_AUTHORIZED_EMAIL,
  clubUserEmailToDocId,
  EXPECTED_FIREBASE_PROJECT_ID,
  type ServerClubUserAccessState,
} from '../server/clubAuth';

const originalFetch = globalThis.fetch;

function createInMemoryBackendHarness(options: {
  supabaseConfigured?: boolean;
  hasUrlOnlyMissingServiceKey?: boolean;
  failSupabaseUpsert?: boolean;
  failSupabaseList?: boolean;
} = {}) {
  const firestoreMap = new Map<
    string,
    ServerClubUserAccessState & { id: string; updatedBy?: string }
  >();
  const supabaseMap = new Map<string, SupabaseUserRecord>();

  let supabaseConfigured = options.supabaseConfigured ?? true;
  let hasUrlOnlyMissingServiceKey = options.hasUrlOnlyMissingServiceKey ?? false;
  let failSupabaseUpsert = options.failSupabaseUpsert ?? false;
  let failSupabaseList = options.failSupabaseList ?? false;
  let actorRole: 'ADMIN' | 'SCOUT_EDITOR' = 'ADMIN';
  let actorEmail = ADMIN_AUTHORIZED_EMAIL;

  const firestoreRepo: FirestoreUsersRepository = {
    async listClubUsers() {
      return Array.from(firestoreMap.values());
    },
    async getClubUser(email: string) {
      return firestoreMap.get(email.trim().toLowerCase()) || null;
    },
    async upsertClubUser(params) {
      const cleanEmail = params.email.trim().toLowerCase();
      const record: ServerClubUserAccessState & { id: string; updatedBy?: string } = {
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
      firestoreMap.set(cleanEmail, record);
      return record;
    },
    async sealClubUserUid(email: string, uid: string) {
      const existing = firestoreMap.get(email.trim().toLowerCase());
      if (!existing) throw new Error('No encontrado');
      const updated = { ...existing, uid, uidLocked: true };
      firestoreMap.set(existing.email, updated);
      return updated;
    },
    async getScoutAccess() {
      return null;
    },
  };

  const supabaseRepo: SupabaseUsersRepository = {
    get isConfigured() {
      return supabaseConfigured;
    },
    get hasUrlOnlyMissingServiceKey() {
      return hasUrlOnlyMissingServiceKey;
    },
    async listUsers() {
      if (hasUrlOnlyMissingServiceKey) {
        return { data: [], error: 'Falta SUPABASE_SERVICE_ROLE_KEY en el servidor.' };
      }
      if (!supabaseConfigured) return { data: [], error: null };
      if (failSupabaseList) {
        return { data: [], error: 'Timeout consultando public.users' };
      }
      return { data: Array.from(supabaseMap.values()), error: null };
    },
    async upsertUserByEmail(row) {
      if (hasUrlOnlyMissingServiceKey) {
        return { data: null, error: 'Falta SUPABASE_SERVICE_ROLE_KEY en el servidor.' };
      }
      if (!supabaseConfigured) return { data: null, error: null };
      if (failSupabaseUpsert) {
        return { data: null, error: 'Connection refused to Supabase Postgres' };
      }
      const cleanEmail = row.email.trim().toLowerCase();
      const existing = supabaseMap.get(cleanEmail);
      const saved: SupabaseUserRecord = {
        id: existing?.id || `sb-${supabaseMap.size + 1}`,
        nombre: row.nombre,
        email: cleanEmail,
        role: row.role,
        firebase_uid: row.firebase_uid,
        active: row.active,
        allowed_modules: [...row.allowed_modules],
        invited_by: row.invited_by ?? null,
        updated_at: row.updated_at || new Date().toISOString(),
      };
      supabaseMap.set(cleanEmail, saved);
      return { data: saved, error: null };
    },
  };

  const deps: ClubAdminUsersDependencies = {
    async authorizeAdmin(authHeader) {
      if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return { ok: false, statusCode: 401, error: 'No autenticado.' };
      }
      if (actorRole !== 'ADMIN') {
        return {
          ok: false,
          statusCode: 403,
          error: 'Acceso restringido exclusivamente al Administrador Principal.',
        };
      }
      return {
        ok: true,
        identity: {
          uid: 'admin-uid-1',
          email: actorEmail,
          role: 'admin',
        },
      };
    },
    async verifyIdToken() {
      return {
        uid: 'admin-uid-1',
        aud: EXPECTED_FIREBASE_PROJECT_ID,
        email: actorEmail,
        email_verified: true,
      } as any;
    },
    getAdminConfiguredUid: () => 'admin-uid-1',
    firestoreRepo,
    supabaseRepo,
  };

  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: actorRole === 'ADMIN' ? 'admin-uid-1' : 'scout-uid-1',
      email: actorEmail,
      emailVerified: true,
      getIdToken: async () => 'mock-firebase-id-token',
    }),
  });

  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input);
    const method = String(init?.method || 'GET').toUpperCase();
    const headers = (init?.headers || {}) as Record<string, string>;
    const authHeader = headers.Authorization || headers.authorization;

    if (url === '/api/admin/users' && method === 'GET') {
      const res = await handleGetAdminUsers(authHeader, deps);
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (url === '/api/admin/users' && method === 'POST') {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const res = await handleUpsertAdminUser(authHeader, body, deps);
      return new Response(JSON.stringify(res.body), {
        status: res.statusCode,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ ok: false, error: 'Ruta inesperada en test' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  return {
    firestoreMap,
    supabaseMap,
    setFailureFlags(flags: {
      supabaseConfigured?: boolean;
      hasUrlOnlyMissingServiceKey?: boolean;
      failSupabaseUpsert?: boolean;
      failSupabaseList?: boolean;
    }) {
      if (flags.supabaseConfigured !== undefined) supabaseConfigured = flags.supabaseConfigured;
      if (flags.hasUrlOnlyMissingServiceKey !== undefined) {
        hasUrlOnlyMissingServiceKey = flags.hasUrlOnlyMissingServiceKey;
      }
      if (flags.failSupabaseUpsert !== undefined) failSupabaseUpsert = flags.failSupabaseUpsert;
      if (flags.failSupabaseList !== undefined) failSupabaseList = flags.failSupabaseList;
    },
    setActor(role: 'ADMIN' | 'SCOUT_EDITOR', email: string) {
      actorRole = role;
      actorEmail = email;
    },
  };
}

beforeEach(() => {
  memoryStore.clear();
  registerRbacActorGetter(null);
  resetClubSyncRuntimeStateForTests();
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  registerRbacActorGetter(null);
  resetClubSyncRuntimeStateForTests();
  globalThis.fetch = originalFetch;
});

test('FASE 3 — Alta, edición, suspensión, reactivación y prevención de duplicados sincronizados entre Firestore y Supabase vía /api/admin/users', async () => {
  const harness = createInMemoryBackendHarness();

  // Seed admin principal en Firestore + Supabase
  await upsertClubUserByAdmin({
    email: ADMIN_EMAIL,
    nombre: 'Ángel Saguar',
    role: 'ADMIN',
    active: true,
  });

  // 1. Alta de ayudante
  const created = await upsertClubUserByAdmin({
    email: 'Ayudante.Temporal@Club.Local',
    nombre: 'Ayudante Temporal',
    role: 'SCOUT_EDITOR',
    active: true,
    allowedModules: ['scouting', 'gestion-equipo'],
  });
  assert.equal(created.email, 'ayudante.temporal@club.local');
  assert.equal(created.role, 'SCOUT_EDITOR');
  assert.equal(created.active, true);
  assert.equal(created.syncState?.status, 'synced');
  assert.equal(created.syncState?.firestoreSynced, true);
  assert.equal(created.syncState?.supabaseSynced, true);
  assert.equal(harness.firestoreMap.size, 2);
  assert.equal(harness.supabaseMap.size, 2);

  // 2. Edición (nombre, módulos y reenvío con diferente capitalización no duplica)
  const edited = await upsertClubUserByAdmin({
    email: '  AYUDANTE.TEMPORAL@club.local ',
    nombre: 'Ayudante Editado',
    role: 'SCOUT_EDITOR',
    allowedModules: ['scouting', 'campograma', 'estadisticas-rivales'],
  });
  assert.equal(edited.nombre, 'Ayudante Editado');
  assert.deepEqual(edited.allowedModules, ['scouting', 'campograma', 'estadisticas-rivales']);
  assert.equal(edited.syncState?.status, 'synced');
  assert.equal(harness.firestoreMap.size, 2, 'No debe duplicar documentos en Firestore');
  assert.equal(harness.supabaseMap.size, 2, 'No debe duplicar filas en Supabase public.users');

  // 3. Suspensión
  const suspended = await upsertClubUserByAdmin({
    email: 'ayudante.temporal@club.local',
    active: false,
  });
  assert.equal(suspended.active, false);
  assert.equal(suspended.syncState?.status, 'synced');
  assert.equal(harness.supabaseMap.get('ayudante.temporal@club.local')?.active, false);

  // 4. Reactivación
  const reactivated = await upsertClubUserByAdmin({
    email: 'ayudante.temporal@club.local',
    active: true,
  });
  assert.equal(reactivated.active, true);
  assert.equal(reactivated.syncState?.status, 'synced');
  assert.equal(harness.supabaseMap.get('ayudante.temporal@club.local')?.active, true);

  // 5. Listado enriquecido
  const listRes = await listClubUsersWithSyncStatusByAdmin();
  assert.equal(listRes.users.length, 2);
  assert.equal(listRes.users[0].email, ADMIN_EMAIL);
  assert.equal(listRes.users[1].syncState?.status, 'synced');
  const compatList = await listClubUsersByAdmin();
  assert.equal(compatList.length, 2);
});

test('FASE 3 — Fallo de sincronización con Supabase impide dar el alta por completada y permite reintento idempotente sin duplicar', async () => {
  const harness = createInMemoryBackendHarness({ failSupabaseUpsert: true });

  // Intentar alta mientras Supabase falla -> debe lanzar ClubUserSyncError
  let caughtErr: ClubUserSyncError | null = null;
  try {
    await upsertClubUserByAdmin({
      email: 'fallo.sync@club.local',
      nombre: 'Prueba Fallo',
      role: 'SCOUT_EDITOR',
      active: true,
      allowedModules: [...ALL_CLUB_MODULES],
    });
  } catch (err) {
    caughtErr = err as ClubUserSyncError;
  }

  assert.ok(caughtErr instanceof ClubUserSyncError);
  assert.equal(caughtErr.statusCode, 502);
  assert.equal(caughtErr.syncState?.firestoreSynced, true);
  assert.equal(caughtErr.syncState?.supabaseSynced, false);
  assert.equal(caughtErr.syncState?.status, 'supabase_error');
  assert.equal(caughtErr.syncState?.recoverable, true);
  assert.equal(harness.firestoreMap.size, 1);
  assert.equal(harness.supabaseMap.size, 0);

  // El listado refleja claramente que está pendiente de Supabase
  const pendingList = await listClubUsersWithSyncStatusByAdmin();
  assert.equal(pendingList.users.length, 1);
  assert.equal(pendingList.users[0].syncState?.status, 'pending_supabase');

  // También falla de forma explícita (503) si falta SUPABASE_SERVICE_ROLE_KEY
  harness.setFailureFlags({ failSupabaseUpsert: false, hasUrlOnlyMissingServiceKey: true });
  await assert.rejects(
    () => retryClubUserSyncByAdmin(pendingList.users[0]),
    (err: unknown) =>
      err instanceof ClubUserSyncError &&
      err.statusCode === 503 &&
      err.syncState?.status === 'pending_supabase'
  );

  // Se restaura la conectividad y se reintenta la sincronización sin duplicados
  harness.setFailureFlags({ hasUrlOnlyMissingServiceKey: false, failSupabaseUpsert: false });
  const recovered = await retryClubUserSyncByAdmin(pendingList.users[0]);
  assert.equal(recovered.syncState?.status, 'synced');
  assert.equal(recovered.syncState?.supabaseSynced, true);
  assert.equal(harness.firestoreMap.size, 1);
  assert.equal(harness.supabaseMap.size, 1);
  assert.equal(harness.supabaseMap.get('fallo.sync@club.local')?.role, 'SCOUT_EDITOR');
});

test('FASE 3 — Protege al Administrador Principal, bloquea gestión por SCOUT_EDITOR y verifica integración en Admin.tsx', async () => {
  const harness = createInMemoryBackendHarness();

  // Protección del Administrador Principal en cliente y backend
  await assert.rejects(
    () =>
      upsertClubUserByAdmin({
        email: ADMIN_EMAIL,
        role: 'SCOUT_EDITOR',
      }),
    (err: unknown) => err instanceof ClubUserSyncError && err.statusCode === 403
  );
  await assert.rejects(
    () =>
      upsertClubUserByAdmin({
        email: ADMIN_EMAIL,
        active: false,
      }),
    (err: unknown) => err instanceof ClubUserSyncError && err.statusCode === 403
  );

  // Bloqueo a SCOUT_EDITOR tanto por actor registrado como por servidor (403)
  registerRbacActorGetter(() => ({
    role: 'SCOUT_EDITOR',
    email: 'ayudante@club.local',
    active: true,
    allowedModules: [...ALL_CLUB_MODULES],
  }));
  await assert.rejects(
    () => listClubUsersWithSyncStatusByAdmin(),
    (err: unknown) => err instanceof ClubUserSyncError && err.statusCode === 403
  );
  await assert.rejects(
    () => upsertClubUserByAdmin({ email: 'otro@club.local', role: 'SCOUT_EDITOR' }),
    (err: unknown) => err instanceof ClubUserSyncError && err.statusCode === 403
  );

  // Aunque no haya actor local registrado, el endpoint /api/admin/users rechaza al SCOUT_EDITOR con 403
  registerRbacActorGetter(null);
  harness.setActor('SCOUT_EDITOR', 'ayudante@club.local');
  await assert.rejects(
    () => listClubUsersWithSyncStatusByAdmin(),
    (err: unknown) => err instanceof ClubUserSyncError && err.statusCode === 403
  );

  // Verificación estática de Admin.tsx y clubAccessAndSync.ts
  const adminSource = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Admin.tsx'), 'utf8');
  assert.match(adminSource, /listClubUsersWithSyncStatusByAdmin/);
  assert.match(adminSource, /retryClubUserSyncByAdmin/);
  assert.match(adminSource, /ClubUserSyncError/);
  assert.match(adminSource, /canManageUsers/);
  assert.equal(adminSource.includes('SUPABASE_SERVICE_ROLE_KEY'), false);
  assert.equal(adminSource.includes('FIREBASE_SERVICE_ACCOUNT_JSON'), false);

  // Verificar que ensureJavierAccessInitializedByAdmin ya no contiene escritura fallback en navegador sobre club_users
  const clubSyncSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/clubAccessAndSync.ts'),
    'utf8'
  );
  const ensureJavierBody = clubSyncSource.slice(
    clubSyncSource.indexOf('export async function ensureJavierAccessInitializedByAdmin'),
    clubSyncSource.indexOf('function normalizeApiClubUserRecord')
  );
  assert.equal(ensureJavierBody.includes('setDoc('), false);
  assert.equal(ensureJavierBody.includes('updateDoc('), false);
});

test('PROBLEMA 1 y 2 — Alta por formulario usa /api/admin/users y resincroniza Javier con 5 módulos sin duplicados ni permisos para SCOUT_EDITOR', async () => {
  const harness = createInMemoryBackendHarness();
  const javierEmail = 'javier.futbol@gmail.com';
  const javierUuid = 'c359adfd-a10e-479d-978e-a91c1ae90ffe';

  harness.firestoreMap.set(javierEmail, {
    id: 'javier_futbol_gmail_com',
    email: javierEmail,
    nombre: 'Javier',
    role: 'SCOUT_EDITOR',
    active: true,
    allowedModules: [...ALL_CLUB_MODULES],
    uid: 'fb-uid-javier',
    uidLocked: true,
    updatedBy: ADMIN_EMAIL,
  });
  harness.supabaseMap.set(javierEmail, {
    id: javierUuid,
    nombre: 'Javier',
    email: javierEmail,
    role: 'SCOUT_EDITOR',
    firebase_uid: 'fb-uid-javier',
    active: true,
    allowed_modules: [],
    invited_by: ADMIN_EMAIL,
  });

  const listAfterSync = await listClubUsersWithSyncStatusByAdmin();
  const javierSynced = listAfterSync.users.find((u) => u.email === javierEmail);
  assert.ok(javierSynced);
  assert.equal(javierSynced.syncState?.status, 'synced');
  assert.deepEqual(harness.supabaseMap.get(javierEmail)?.allowed_modules, [...ALL_CLUB_MODULES]);
  assert.equal(harness.supabaseMap.get(javierEmail)?.id, javierUuid);

  // Alta desde formulario «Habilitar nuevo ayudante o administrador por correo electrónico»
  const added = await upsertClubUserByAdmin({
    email: 'segundo.ayudante@club.es',
    nombre: 'Segundo Ayudante',
    role: 'SCOUT_EDITOR',
    active: true,
    allowedModules: ['scouting', 'campograma'],
  });
  assert.equal(added.syncState?.status, 'synced');
  assert.equal(harness.firestoreMap.get('segundo.ayudante@club.es')?.role, 'SCOUT_EDITOR');
  assert.equal(harness.supabaseMap.get('segundo.ayudante@club.es')?.role, 'SCOUT_EDITOR');

  // Un SCOUT_EDITOR no puede habilitar usuarios desde /api/admin/users
  harness.setActor('SCOUT_EDITOR', javierEmail);
  await assert.rejects(
    () =>
      upsertClubUserByAdmin({
        email: 'tercero@club.es',
        role: 'SCOUT_EDITOR',
        active: true,
      }),
    (err: unknown) => err instanceof ClubUserSyncError && err.statusCode === 403
  );
});
