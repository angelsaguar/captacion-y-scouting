import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

// Polyfill browser globals before importing modules that touch localStorage
const memoryStore = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => memoryStore.get(k) ?? null,
  setItem: (k: string, v: string) => {
    memoryStore.set(k, String(v));
  },
  removeItem: (k: string) => {
    memoryStore.delete(k);
  },
  clear: () => {
    memoryStore.clear();
  },
};

import {
  ALL_CLUB_MODULE_IDS,
  assertAdminDeletePermission,
  assertCanDeleteIfActorActive,
  canAccessAdminPanel,
  canAccessObserversModule,
  canCreateOrEditRecords,
  canDeleteRecords,
  canManageUsers,
  getRoleDisplayLabel,
  isAdminUser,
  isLegacyScoutUser,
  isScoutEditorUser,
  normalizeRole,
  registerRbacActorGetter,
} from './permissions';
import { isRouteAllowedForUser } from './clubAccessAndSync';
import { registerSupabaseAuthActorGetter, supabase } from './supabase';
import {
  ADMIN_AUTHORIZED_EMAIL,
  ALEJANDRO_AUTHORIZED_EMAIL,
  evaluateDecodedClubToken,
  EXPECTED_FIREBASE_PROJECT_ID,
  type ServerClubUserAccessState,
  type ServerScoutAccessState,
} from '../server/clubAuth';

const adminActor = {
  role: 'admin' as const,
  email: ADMIN_AUTHORIZED_EMAIL,
  active: true,
  allowedModules: [...ALL_CLUB_MODULE_IDS],
};

const assistantActor = {
  role: 'SCOUT_EDITOR' as const,
  email: 'ayudante.uno@ejemplo.local',
  active: true,
  allowedModules: [...ALL_CLUB_MODULE_IDS],
};

const suspendedAssistantActor = {
  ...assistantActor,
  active: false,
};

const legacyScoutActor = {
  role: 'scout' as const,
  email: ALEJANDRO_AUTHORIZED_EMAIL,
  active: true,
  allowedModules: ['estadisticas-rivales', 'gestion-equipo'],
};

test('normalizeRole & helper predicates enforce ADMIN vs SCOUT_EDITOR vs legacy scout', () => {
  assert.equal(normalizeRole('admin'), 'ADMIN');
  assert.equal(normalizeRole('ADMIN'), 'ADMIN');
  assert.equal(normalizeRole('SCOUT_EDITOR'), 'SCOUT_EDITOR');
  assert.equal(normalizeRole('scout'), 'SCOUT_LEGACY');
  assert.equal(normalizeRole(null), null);

  assert.equal(isAdminUser(adminActor), true);
  assert.equal(isAdminUser(assistantActor), false);
  assert.equal(isScoutEditorUser(assistantActor), true);
  assert.equal(isLegacyScoutUser(legacyScoutActor), true);

  // Create & edit permissions
  assert.equal(canCreateOrEditRecords(adminActor), true);
  assert.equal(canCreateOrEditRecords(assistantActor), true);
  assert.equal(canCreateOrEditRecords(legacyScoutActor), true);
  assert.equal(canCreateOrEditRecords(suspendedAssistantActor), false);
  assert.equal(canCreateOrEditRecords(null), false);

  // Delete, user management, and admin panel are strictly ADMIN-only
  assert.equal(canDeleteRecords(adminActor), true);
  assert.equal(canDeleteRecords(assistantActor), false);
  assert.equal(canDeleteRecords(legacyScoutActor), false);
  assert.equal(canDeleteRecords(suspendedAssistantActor), false);

  assert.equal(canManageUsers(adminActor), true);
  assert.equal(canManageUsers(assistantActor), false);
  assert.equal(canAccessAdminPanel(adminActor), true);
  assert.equal(canAccessAdminPanel(assistantActor), false);

  // Observers module: allowed for ADMIN and SCOUT_EDITOR, denied for legacy scout
  assert.equal(canAccessObserversModule(adminActor), true);
  assert.equal(canAccessObserversModule(assistantActor), true);
  assert.equal(canAccessObserversModule(legacyScoutActor), false);

  assert.equal(getRoleDisplayLabel('admin'), 'ADMINISTRADOR');
  assert.equal(getRoleDisplayLabel('SCOUT_EDITOR'), 'AYUDANTE (SIN BORRADO)');
  assert.equal(getRoleDisplayLabel('scout'), 'OBSERVADOR');
});

test('assertAdminDeletePermission & assertCanDeleteIfActorActive block non-admin deletions when actor is active', () => {
  assert.doesNotThrow(() => assertAdminDeletePermission(adminActor, 'eliminar jugadora'));
  assert.throws(() => assertAdminDeletePermission(assistantActor, 'eliminar jugadora'), /Permiso denegado/);
  assert.throws(() => assertAdminDeletePermission(suspendedAssistantActor, 'eliminar jugadora'), /Permiso denegado/);

  try {
    registerRbacActorGetter(() => null);
    assert.doesNotThrow(() => assertCanDeleteIfActorActive('eliminar partido'));

    registerRbacActorGetter(() => assistantActor);
    assert.throws(() => assertCanDeleteIfActorActive('eliminar partido'), /Permiso denegado/);

    registerRbacActorGetter(() => adminActor);
    assert.doesNotThrow(() => assertCanDeleteIfActorActive('eliminar partido'));
  } finally {
    registerRbacActorGetter(null);
  }
});

test('isRouteAllowedForUser grants all sports modules to SCOUT_EDITOR while blocking /admin', () => {
  const allMods = [...ALL_CLUB_MODULE_IDS];
  const sportsRoutes = [
    '/',
    '/profile',
    '/scouting',
    '/players',
    '/players/new',
    '/players/p-123',
    '/players/p-123/edit',
    '/comparison',
    '/analytics',
    '/observers',
    '/needs',
    '/coaches',
    '/campograma',
    '/gestion-equipo',
    '/estadisticas-rivales',
  ];

  for (const route of sportsRoutes) {
    assert.equal(
      isRouteAllowedForUser(route, 'SCOUT_EDITOR', allMods),
      true,
      `Expected SCOUT_EDITOR to access ${route}`
    );
    assert.equal(
      isRouteAllowedForUser(route, 'admin', allMods),
      true,
      `Expected admin to access ${route}`
    );
  }

  // Strictly forbidden admin routes for assistants & legacy scouts
  assert.equal(isRouteAllowedForUser('/admin', 'SCOUT_EDITOR', allMods), false);
  assert.equal(isRouteAllowedForUser('/admin/users', 'SCOUT_EDITOR', allMods), false);
  assert.equal(isRouteAllowedForUser('/admin', 'scout', allMods), false);
  assert.equal(isRouteAllowedForUser('/admin', 'admin', []), true);

  // Module restriction works per-user
  assert.equal(isRouteAllowedForUser('/campograma', 'SCOUT_EDITOR', ['scouting']), false);
  assert.equal(isRouteAllowedForUser('/observers', 'scout', allMods), false);
});

test('Local Supabase query builder allows SCOUT_EDITOR insert/upsert/update and blocks delete & users mutations', async () => {
  memoryStore.clear();
  try {
    registerSupabaseAuthActorGetter(() => assistantActor);

    // Assistant can insert & upsert player + attributes
    const insertRes = await supabase.from('players').insert({
      id: 'p_test_1',
      nombre: 'Laura',
      apellidos: 'Gómez',
      estado: 'Seguimiento',
    });
    assert.equal(insertRes.error, null);

    const upsertAttr1 = await supabase
      .from('player_attributes')
      .upsert(
        [{ player_id: 'p_test_1', atributo: 'Velocidad', valor: 8 }],
        { onConflict: 'player_id,atributo' }
      );
    assert.equal(upsertAttr1.error, null);

    const upsertAttr2 = await supabase
      .from('player_attributes')
      .upsert(
        [{ player_id: 'p_test_1', atributo: 'Velocidad', valor: 9 }],
        { onConflict: 'player_id,atributo' }
      );
    assert.equal(upsertAttr2.error, null);

    const attrsRead = await supabase
      .from('player_attributes')
      .select('*')
      .eq('player_id', 'p_test_1');
    assert.equal(attrsRead.error, null);
    assert.equal(attrsRead.data.length, 1);
    assert.equal(attrsRead.data[0].valor, 9);

    // Assistant CANNOT delete any record
    const delPlayerRes = await supabase.from('players').delete().eq('id', 'p_test_1');
    assert.equal(delPlayerRes.error?.code, '42501');

    const delAttrRes = await supabase.from('player_attributes').delete().eq('player_id', 'p_test_1');
    assert.equal(delAttrRes.error?.code, '42501');

    // Assistant CANNOT modify public.users
    const userInsertRes = await supabase.from('users').insert({ email: 'hack@test.local', role: 'admin' });
    assert.equal(userInsertRes.error?.code, '42501');

    const userUpdateRes = await supabase.from('users').update({ role: 'admin' }).eq('email', assistantActor.email);
    assert.equal(userUpdateRes.error?.code, '42501');

    // Suspended assistant is completely blocked
    registerSupabaseAuthActorGetter(() => suspendedAssistantActor);
    const suspendedSelect = await supabase.from('players').select('*');
    assert.equal(suspendedSelect.error?.code, '42501');

    // Admin CAN delete and manage users
    registerSupabaseAuthActorGetter(() => adminActor);
    const adminUserWrite = await supabase.from('users').insert({ email: 'staff@test.local', role: 'SCOUT_EDITOR' });
    assert.equal(adminUserWrite.error, null);

    const adminDelete = await supabase.from('players').delete().eq('id', 'p_test_1');
    assert.equal(adminDelete.error, null);
  } finally {
    registerSupabaseAuthActorGetter(() => undefined);
    memoryStore.clear();
  }
});

test('Server evaluateDecodedClubToken enforces UID lock, active flag, and module permissions for club_users', () => {
  const clubUser: ServerClubUserAccessState = {
    email: 'ayudante1@club.local',
    uid: 'uid-assistant-1',
    uidLocked: true,
    active: true,
    role: 'SCOUT_EDITOR',
    allowedModules: ['scouting', 'campograma', 'needs', 'gestion-equipo', 'estadisticas-rivales'],
  };

  const token = (overrides: Record<string, unknown> = {}) =>
    ({
      uid: 'uid-assistant-1',
      aud: EXPECTED_FIREBASE_PROJECT_ID,
      email: 'ayudante1@club.local',
      email_verified: true,
      ...overrides,
    }) as any;

  const okRes = evaluateDecodedClubToken(token(), ['scouting'], null, 'admin-uid', clubUser);
  assert.equal(okRes.allowed, true);
  assert.equal(okRes.role, 'SCOUT_EDITOR');

  assert.equal(
    evaluateDecodedClubToken(token(), ['scouting'], null, 'admin-uid', { ...clubUser, active: false }).allowed,
    false
  );
  assert.equal(
    evaluateDecodedClubToken(token({ uid: 'wrong-uid' }), ['scouting'], null, 'admin-uid', clubUser).allowed,
    false
  );
  assert.equal(
    evaluateDecodedClubToken(token(), ['scouting'], null, 'admin-uid', { ...clubUser, uidLocked: false }).allowed,
    false
  );
  assert.equal(
    evaluateDecodedClubToken(token(), ['campograma'], null, 'admin-uid', {
      ...clubUser,
      allowedModules: ['scouting'],
    }).allowed,
    false
  );

  // Alejandro resolves to SCOUT_EDITOR both on transition fallback and unified club_users
  const legacyScout: ServerScoutAccessState = {
    email: ALEJANDRO_AUTHORIZED_EMAIL,
    uid: 'alejandro-uid',
    uidLocked: true,
    active: true,
    allowedModules: ['estadisticas-rivales'],
  };
  const legacyRes = evaluateDecodedClubToken(
    token({ uid: 'alejandro-uid', email: ALEJANDRO_AUTHORIZED_EMAIL }),
    ['estadisticas-rivales'],
    legacyScout,
    'admin-uid',
    null
  );
  assert.equal(legacyRes.allowed, true);
  assert.equal(legacyRes.role, 'SCOUT_EDITOR');

  const unifiedAlejandroRes = evaluateDecodedClubToken(
    token({ uid: 'alejandro-uid', email: ALEJANDRO_AUTHORIZED_EMAIL }),
    ['scouting'],
    legacyScout,
    'admin-uid',
    {
      email: ALEJANDRO_AUTHORIZED_EMAIL,
      nombre: 'Alejandro Saguar',
      role: 'SCOUT_EDITOR',
      uid: 'alejandro-uid',
      uidLocked: true,
      active: true,
      allowedModules: ['scouting', 'estadisticas-rivales'],
    }
  );
  assert.equal(unifiedAlejandroRes.allowed, true);
  assert.equal(unifiedAlejandroRes.role, 'SCOUT_EDITOR');
});

test('Firestore rules and Supabase SQL migration maintain strict non-admin delete & escalation blocks', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const sqlPath = path.resolve(process.cwd(), 'supabase/migrations/20261229_multiuser_rbac_rls.sql');

  const rules = fs.readFileSync(rulesPath, 'utf8');
  assert.match(rules, /function isBootstrappedAdmin\(\)/);
  assert.match(rules, /function isAdmin\(\)/);
  assert.match(rules, /function isActiveScoutEditor\(\)/);
  assert.match(rules, /match \/club_users\/\{userId\}/);
  assert.match(rules, /allow delete:\s*if .*isAdmin\(\)/);
  assert.match(rules, /isDeletedSyncDoc/);

  const sql = fs.readFileSync(sqlPath, 'utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.is_admin\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.is_active_staff\(\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.protect_users_privileged_columns\(\)/);
  assert.match(sql, /coalesce\(auth\.jwt\(\) ->> 'role', ''\) = 'service_role'/);
  assert.match(sql, /FOR DELETE[\s\S]*USING \(public\.is_admin\(\)\)/);
});

test('FASE 5 — PlayerForm, GestionEquipo, Profile, and domain delete helpers enforce RBAC and zero hardcoded secrets', async () => {
  const { deleteRivalCrest } = await import('./rivalCrests');
  const { deleteSessionFile } = await import('./fileStorage');
  const { resetTeamCompetitionConfig, resetAllTeamCompetitionConfigs } = await import('./teamCompetitions');

  // 1. PlayerForm must allow ADMIN and SCOUT_EDITOR edits via canCreateOrEditRecords
  const playerFormSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/PlayerForm.tsx'), 'utf8');
  assert.equal(playerFormSrc.includes("user.role !== 'admin' && user.role !== 'scout'"), false);
  assert.equal(playerFormSrc.includes("user?.role !== 'admin' && user?.role !== 'scout'"), false);
  assert.match(playerFormSrc, /canCreateOrEditRecords\(user\)/);

  // 2. GestionEquipo must gate estadisticas_rivales by isAdminUser or allowedModules.includes('estadisticas-rivales')
  const gestionEquipoSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/GestionEquipo.tsx'), 'utf8');
  assert.match(gestionEquipoSrc, /estadisticas-rivales/);
  assert.match(gestionEquipoSrc, /canViewEstadisticasRivales/);

  // 3. Profile must not expose hardcoded static registration secret
  const profileSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/Profile.tsx'), 'utf8');
  assert.equal(profileSrc.includes('afe_secret_2026'), false);
  assert.equal(profileSrc.includes('VITE_REGISTRATION_KEY'), false);

  // 4. Domain delete helpers must block active SCOUT_EDITOR and allow ADMIN
  try {
    registerRbacActorGetter(() => assistantActor);
    await assert.rejects(() => deleteRivalCrest('rival-x'), /Permiso denegado/);
    await assert.rejects(() => deleteSessionFile('file-x'), /Permiso denegado/);
    assert.throws(() => resetTeamCompetitionConfig('SENIOR FEMENINO'), /Permiso denegado/);
    assert.throws(() => resetAllTeamCompetitionConfigs(), /Permiso denegado/);

    registerRbacActorGetter(() => adminActor);
    await assert.doesNotReject(() => deleteRivalCrest('non-existent-rival'));
    assert.doesNotThrow(() => resetTeamCompetitionConfig('CADETE A'));
  } finally {
    registerRbacActorGetter(null);
    memoryStore.clear();
  }
});
