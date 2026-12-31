import { afterEach, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';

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
  applyLocalPlayerDeletionTombstones,
  getAllTeamDeletedTombstonesFromStorage,
  getScoutingDeletedList,
  getTeamRosterCloudMeta,
  getTeamRosterDeletedTombstones,
  isPlayerOwnedByAnotherTeam,
  isStrictScopedPlayerMatch,
  isTeamRosterStorageKey,
  mergeTeamRosterRecords,
  reconcilePlayersDirectoryList,
  reconcileSingleRosterPair,
  setTeamRosterCloudMeta,
} from './rosterSync';
import {
  resetClubSyncRuntimeStateForTests,
  setClubSyncDriverForTests,
  syncAllClubDataWithFirestore,
} from './clubAccessAndSync';
import { resetCompetitionMatchesMemoryCacheForTests } from './teamCompetitions';
import { resetRffmPlayerStatsMemoryCacheForTests } from './rffmPlayerStatsStore';
import { syncJugadorasToDatabaseAndLocalStorage } from './seedJugadoras';

function createDriver(initialDocs: Record<string, any> = {}, userEmail = 'javier.futbol@gmail.com') {
  const cloudDocs = new Map<string, Record<string, any>>(Object.entries(initialDocs));
  const writes: Array<{ docId: string; record: Record<string, any> }> = [];
  const allModules = [
    'scouting',
    'campograma',
    'needs',
    'gestion-equipo',
    'estadisticas-rivales',
  ] as const;

  const docId = userEmail.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const mockAccessRecord = {
    id: docId,
    docId,
    email: userEmail,
    nombre: 'Javier',
    role: 'SCOUT_EDITOR' as const,
    active: true,
    uidLocked: true,
    uid: 'scout-uid-javier',
    allowedModules: [...allModules],
    updatedBy: 'angel.saguar@telefonica.net',
  };

  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'scout-uid-javier',
      email: userEmail,
      emailVerified: true,
      getIdToken: async () => 'test-firebase-token',
    }),
    getClubUserAccessByEmail: async () => mockAccessRecord,
    bindAndVerifyClubUser: async () => mockAccessRecord,
    getAlejandroAccessConfig: async () => ({
      active: true,
      email: userEmail,
      nombre: 'Alejandro',
      role: 'scout' as const,
      uid: 'scout-uid-javier',
      uidLocked: true,
      allowedModules: [...allModules],
      updatedBy: 'angel.saguar@telefonica.net',
    }),
    bindAndVerifyAlejandroUid: async () => ({
      active: true,
      email: userEmail,
      nombre: 'Alejandro',
      role: 'scout' as const,
      uid: 'scout-uid-javier',
      uidLocked: true,
      allowedModules: [...allModules],
      updatedBy: 'angel.saguar@telefonica.net',
    }),
    fetchClubSyncDocs: async () =>
      Array.from(cloudDocs.entries()).map(([id, data]) => ({ id, data })),
    writeClubSyncDoc: async (docId, record) => {
      writes.push({ docId, record });
      cloudDocs.set(docId, record);
    },
    fetchTeamMatchesFromFirestore: async () => [],
    upsertTeamMatchesToFirestore: async () => {},
    fetchMatchPlansFromFirestore: async () => [],
    upsertMatchPlansToFirestore: async () => {},
    fetchSupabaseTable: async () => [],
  });

  return { cloudDocs, writes };
}

beforeEach(() => {
  memoryStore.clear();
  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  resetClubSyncRuntimeStateForTests();
});

afterEach(() => {
  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  resetClubSyncRuntimeStateForTests();
});

test('Infantil B on iPad/mobile with 13 stale players & wrong photos adopts authoritative 22-player cloud roster and real photos', () => {
  const desktopPlayers = Array.from({ length: 22 }, (_, i) => ({
    id: `infb-${i + 1}`,
    codjugador: `COD-INFB-${i + 1}`,
    nombre: `Jugador${i + 1}`,
    apellidos: `InfantilB ${i + 1}`,
    dorsal: String(i + 1),
    posicion: 'Mediocentro',
    equipo_asignado: 'INFANTIL B',
    foto_url: `https://cdn.example.com/infb-${i + 1}.jpg`,
    _updatedAtMs: 2_000_000,
  }));

  // iPad only has 13 old entries without timestamps and with corrupted photos
  const staleIpadPlayers = desktopPlayers.slice(0, 13).map((p, idx) => ({
    id: p.id,
    codjugador: p.codjugador,
    nombre: p.nombre,
    apellidos: p.apellidos,
    dorsal: p.dorsal,
    posicion: p.posicion,
    foto_url: `https://cdn.example.com/wrong-photo-${12 - idx}.jpg`,
  }));

  const merged = mergeTeamRosterRecords({
    cloudItems: desktopPlayers,
    localItems: staleIpadPlayers,
    deletedPlayers: [],
    teamName: 'INFANTIL B',
    cloudSyncedAtMs: 2_000_000,
    isCloudAuthoritative: true,
  });

  assert.equal(merged.length, 22, 'iPad/mobile must display all 22 players from desktop cloud snapshot');
  for (let i = 0; i < 22; i++) {
    assert.equal(
      merged[i].foto_url,
      `https://cdn.example.com/infb-${i + 1}.jpg`,
      `Player ${i + 1} must use authoritative desktop photo instead of stale cached photo`
    );
  }
});

test('Senior Femenino deletion tombstones purge extra/legacy players on stale iPad and suppress re-seeding', async () => {
  const keptPlayers = [
    {
      id: 'sf-1',
      nombre: 'Laura',
      apellidos: 'Navarro',
      dorsal: '1',
      posicion: 'PORTERA',
      equipo_asignado: 'SENIOR FEMENINO',
      foto_url: 'https://cdn.example.com/laura.jpg',
      _updatedAtMs: 3_000_000,
    },
  ];
  const tombstones = [
    {
      id: 'legacy-removed-1',
      fullName: 'carla martinez',
      deletedAtMs: 2_900_000,
    },
  ];

  // iPad still has an old local copy containing both Carla Martinez and an obsolete non-stamped player
  localStorage.setItem(
    'team_roster_SENIOR FEMENINO',
    JSON.stringify([
      ...keptPlayers,
      { id: 'legacy-removed-1', nombre: 'Carla', apellidos: 'Martínez', dorsal: '7' },
      { id: 'old-extra-1', nombre: 'Paula', apellidos: 'Extra Antigua', dorsal: '19' },
    ])
  );

  createDriver({
    roster_senior_femenino: {
      id: 'roster_senior_femenino',
      module: 'gestion-equipo',
      category: 'team_roster',
      team: 'SENIOR FEMENINO',
      payload: {
        items: keptPlayers,
        deletedPlayers: tombstones,
        authoritative: true,
        syncedAtMs: 3_000_000,
      },
    },
  });

  await syncAllClubDataWithFirestore({
    direction: 'pull',
    scopes: ['rosters'],
    teams: ['SENIOR FEMENINO'],
  });

  const savedAfterPull = JSON.parse(localStorage.getItem('team_roster_SENIOR FEMENINO') || '[]');
  assert.equal(savedAfterPull.length, 1);
  assert.equal(savedAfterPull[0].id, 'sf-1');

  const savedTombstones = getTeamRosterDeletedTombstones('SENIOR FEMENINO');
  assert.equal(savedTombstones.length, 1);
  assert.equal(savedTombstones[0].fullName, 'carla martinez');

  const meta = getTeamRosterCloudMeta('SENIOR FEMENINO');
  assert.equal(meta?.authoritative, true);
  await syncJugadorasToDatabaseAndLocalStorage();
  const afterSeedCall = JSON.parse(localStorage.getItem('team_roster_SENIOR FEMENINO') || '[]');
  assert.equal(afterSeedCall.length, 1, 'Legacy JUGADORAS_ADJUNTAS must not re-seed when cloud authoritative is true');
  assert.equal(localStorage.getItem('app_seeded_jugadoras_init_v2'), 'true');
});

test('Foreign leaked players without equipo_asignado in Senior Femenino are purged using cross-team reference check', async () => {
  const infantilPlayer = {
    id: 'infb-20',
    codjugador: 'COD-INFB-20',
    nombre: 'Mateo',
    apellidos: 'López',
    dorsal: '10',
    posicion: 'Delantero',
    equipo_asignado: 'INFANTIL B',
    _updatedAtMs: 4_000_000,
  };
  const seniorPlayer = {
    id: 'sf-10',
    nombre: 'Lucía',
    apellidos: 'Gómez',
    dorsal: '10',
    posicion: 'Delantera',
    equipo_asignado: 'SENIOR FEMENINO',
    _updatedAtMs: 4_000_000,
  };

  // Before the fix, Campograma wrote INFANTIL B players into Senior Femenino without `equipo_asignado`
  const leakedInfantilInSenior = {
    id: 'infb-20',
    codjugador: 'COD-INFB-20',
    nombre: 'Mateo',
    apellidos: 'López',
    dorsal: '10',
  };

  assert.equal(
    isPlayerOwnedByAnotherTeam(leakedInfantilInSenior, 'SENIOR FEMENINO', [infantilPlayer, seniorPlayer]),
    true
  );
  assert.equal(
    isPlayerOwnedByAnotherTeam(leakedInfantilInSenior, 'INFANTIL B', [infantilPlayer, seniorPlayer]),
    false
  );

  localStorage.setItem(
    'team_roster_SENIOR FEMENINO',
    JSON.stringify([seniorPlayer, leakedInfantilInSenior])
  );
  localStorage.setItem('team_roster_INFANTIL B', JSON.stringify([infantilPlayer]));

  createDriver({
    roster_senior_femenino: {
      id: 'roster_senior_femenino',
      module: 'gestion-equipo',
      category: 'team_roster',
      team: 'SENIOR FEMENINO',
      payload: {
        items: [seniorPlayer],
        deletedPlayers: [],
        authoritative: true,
        syncedAtMs: 4_000_000,
      },
    },
    roster_infantil_b: {
      id: 'roster_infantil_b',
      module: 'gestion-equipo',
      category: 'team_roster',
      team: 'INFANTIL B',
      payload: {
        items: [infantilPlayer],
        deletedPlayers: [],
        authoritative: true,
        syncedAtMs: 4_000_000,
      },
    },
  });

  await syncAllClubDataWithFirestore({
    direction: 'pull',
    scopes: ['rosters'],
  });

  const cleanSenior = JSON.parse(localStorage.getItem('team_roster_SENIOR FEMENINO') || '[]');
  const cleanInfantil = JSON.parse(localStorage.getItem('team_roster_INFANTIL B') || '[]');
  assert.equal(cleanSenior.length, 1);
  assert.equal(cleanSenior[0].id, 'sf-10');
  assert.equal(cleanInfantil.length, 1);
  assert.equal(cleanInfantil[0].id, 'infb-20');
});

test('isStrictScopedPlayerMatch prevents cross-team homonyms and single first-name photo collisions', () => {
  const infantilHugo = {
    id: 'infb-hugo',
    nombre: 'Hugo',
    apellidos: '',
    equipo_asignado: 'INFANTIL B',
    foto_url: 'https://cdn.example.com/hugo-infb.jpg',
  };
  const cadeteHugo = {
    id: 'cada-hugo',
    nombre: 'Hugo',
    apellidos: '',
    equipo_asignado: 'CADETE A',
    foto_url: 'https://cdn.example.com/hugo-cada.jpg',
  };
  const otherHugoSameTeamWithoutLastname = {
    id: 'infb-hugo-2',
    nombre: 'Hugo',
    apellidos: '',
    equipo_asignado: 'INFANTIL B',
    anio_nacimiento: 2013,
  };
  const hugoGarcia = {
    id: 'infb-hugo-garcia',
    nombre: 'Hugo',
    apellidos: 'García',
    equipo_asignado: 'INFANTIL B',
  };

  // Differing teams must NEVER match
  assert.equal(isStrictScopedPlayerMatch(infantilHugo, cadeteHugo, 'INFANTIL B'), false);
  // Single first name must NEVER match a player with an apellido
  assert.equal(isStrictScopedPlayerMatch(infantilHugo, hugoGarcia, 'INFANTIL B'), false);
  // Differing birth years on same team single-word records must not match
  assert.equal(
    isStrictScopedPlayerMatch(
      { ...infantilHugo, anio_nacimiento: 2014 },
      otherHugoSameTeamWithoutLastname,
      'INFANTIL B'
    ),
    false
  );

  // Newer cloud timestamp photo wins cleanly on reconcileSingleRosterPair
  const reconciled = reconcileSingleRosterPair({
    cloud: { ...infantilHugo, _updatedAtMs: 5_000_000 },
    local: { ...infantilHugo, foto_url: 'https://cdn.example.com/old.jpg', _updatedAtMs: 1_000_000 },
    teamName: 'INFANTIL B',
    cloudSyncedAtMs: 5_000_000,
  });
  assert.equal(reconciled.foto_url, 'https://cdn.example.com/hugo-infb.jpg');
});

test('syncAllClubDataWithFirestore preserves compact base64 photos and deletedPlayers tombstones for SCOUT_EDITOR with 0 redundant writes', async () => {
  setTeamRosterCloudMeta({
    team: 'INFANTIL B',
    authoritative: true,
    cloudSyncedAtMs: 5_000_000,
    updatedAt: new Date(5_000_000).toISOString(),
  });

  const compactBase64Photo = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w==';
  const infantilRoster = [
    {
      id: 'infb-1',
      nombre: 'Lucas',
      apellidos: 'Serrano',
      dorsal: '9',
      posicion: 'Delantero',
      equipo_asignado: 'INFANTIL B',
      foto_url: compactBase64Photo,
      _updatedAtMs: 5_000_000,
    },
  ];
  localStorage.setItem('team_roster_INFANTIL B', JSON.stringify(infantilRoster));
  localStorage.setItem(
    'team_deleted_players_INFANTIL B',
    JSON.stringify([{ id: 'infb-old', fullName: 'pedro viejo', deletedAtMs: 4_500_000 }])
  );

  const tracker = createDriver({}, 'javier.futbol@gmail.com');

  const firstPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['rosters'],
    teams: ['INFANTIL B'],
  });

  assert.equal(firstPush.pushed, 1);
  assert.equal(tracker.writes[0].docId, 'roster_infantil_b');
  const pushedDoc = tracker.cloudDocs.get('roster_infantil_b');
  assert.equal(pushedDoc?.payload?.items?.[0]?.foto_url, compactBase64Photo);
  assert.equal(pushedDoc?.payload?.authoritative, true);
  assert.equal(pushedDoc?.payload?.deletedPlayers?.length, 1);
  assert.equal(pushedDoc?.payload?.deletedPlayers?.[0]?.fullName, 'pedro viejo');

  // Repeating identical push emits 0 extra writes
  const secondPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['rosters'],
    teams: ['INFANTIL B'],
  });
  assert.equal(secondPush.pushed, 0);
  assert.equal(tracker.writes.length, 1);
});

test('Deleting from JUGADORAS creates deletedAtMs tombstones, pushes to Firestore, and blocks stale Supabase/official rows on iPad', async () => {
  const deletedSeniorPlayer = {
    id: 'sf-baja-1',
    codjugador: 'COD-SF-99',
    nombre: 'Marta',
    apellidos: 'Salazar',
    dorsal: '14',
    posicion: 'Centrocampista',
    equipo_asignado: 'SENIOR FEMENINO',
    _updatedAtMs: 2_000_000,
  };
  const keptSeniorPlayer = {
    id: 'sf-keep-1',
    codjugador: 'COD-SF-01',
    nombre: 'Andrea',
    apellidos: 'López',
    dorsal: '1',
    posicion: 'Portera',
    equipo_asignado: 'SENIOR FEMENINO',
    _updatedAtMs: 2_000_000,
  };

  localStorage.setItem('team_roster_SENIOR FEMENINO', JSON.stringify([deletedSeniorPlayer, keptSeniorPlayer]));
  localStorage.setItem('ud_lapoveda_table_players', JSON.stringify([deletedSeniorPlayer, keptSeniorPlayer]));

  const tracker = createDriver(
    {
      roster_senior_femenino: {
        id: 'roster_senior_femenino',
        module: 'gestion-equipo',
        category: 'team_roster',
        team: 'SENIOR FEMENINO',
        payload: {
          items: [deletedSeniorPlayer, keptSeniorPlayer],
          deletedPlayers: [],
          authoritative: true,
          syncedAtMs: 2_000_000,
        },
      },
    },
    'javier.futbol@gmail.com'
  );

  // Pull first so device is confirmed in sync with Firestore
  await syncAllClubDataWithFirestore({
    direction: 'pull',
    scopes: ['rosters'],
    teams: ['SENIOR FEMENINO'],
  });

  // Delete Marta from JUGADORAS
  const { affectedTeams } = applyLocalPlayerDeletionTombstones({
    playerId: deletedSeniorPlayer.id,
    target: deletedSeniorPlayer,
    deletedAtMs: 6_000_000,
  });
  assert.deepEqual(affectedTeams, ['SENIOR FEMENINO']);

  // Also remove from local scouting list as Players.tsx does
  localStorage.setItem('ud_lapoveda_table_players', JSON.stringify([keptSeniorPlayer]));

  await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['scouting', 'rosters'],
    teams: ['SENIOR FEMENINO'],
  });

  const pushedRosterDoc = tracker.cloudDocs.get('roster_senior_femenino');
  assert.equal(pushedRosterDoc?.payload?.items?.length, 1);
  assert.equal(pushedRosterDoc?.payload?.items?.[0]?.id, 'sf-keep-1');
  assert.ok(
    pushedRosterDoc?.payload?.deletedPlayers?.some(
      (d: any) => d.id === 'sf-baja-1' && d.deletedAtMs === 6_000_000
    ),
    'Cloud roster doc must carry tombstone with deletedAtMs'
  );

  // Simulate iPad (SCOUT_EDITOR with stale local storage AND stale Supabase list that couldn't DELETE on Supabase)
  const cloudSnapshot = new Map(tracker.cloudDocs.entries());
  memoryStore.clear();
  resetClubSyncRuntimeStateForTests();
  localStorage.setItem('team_roster_SENIOR FEMENINO', JSON.stringify([deletedSeniorPlayer, keptSeniorPlayer]));

  createDriver(Object.fromEntries(cloudSnapshot.entries()), 'asaguar04@gmail.com');
  await syncAllClubDataWithFirestore({
    direction: 'pull',
    scopes: ['scouting', 'rosters'],
    teams: ['SENIOR FEMENINO'],
  });

  const ipadRoster = JSON.parse(localStorage.getItem('team_roster_SENIOR FEMENINO') || '[]');
  assert.equal(ipadRoster.length, 1);
  assert.equal(ipadRoster[0].id, 'sf-keep-1');

  // Reconcile JUGADORAS directory when stale Supabase still returns deletedSeniorPlayer + official legacy list
  const directory = reconcilePlayersDirectoryList({
    supabasePlayers: [deletedSeniorPlayer, keptSeniorPlayer],
    localScoutingPlayers: [keptSeniorPlayer],
    teamRostersByTeam: [{ team: 'SENIOR FEMENINO', roster: ipadRoster }],
    scoutingDeletedList: getScoutingDeletedList(),
    teamDeletedByTeam: getAllTeamDeletedTombstonesFromStorage(),
    officialSeniorPlayers: [deletedSeniorPlayer],
    seniorFemeninoMeta: getTeamRosterCloudMeta('SENIOR FEMENINO'),
    seniorFemeninoRoster: ipadRoster,
  });

  assert.equal(directory.length, 1);
  assert.equal(directory[0].id, 'sf-keep-1');
});

test('isTeamRosterStorageKey excludes team_roster_cloud_meta_* and reconcilePlayersDirectoryList preserves cross-team homonyms', () => {
  localStorage.setItem(
    'team_roster_cloud_meta_INFANTIL B',
    JSON.stringify({ team: 'INFANTIL B', authoritative: true, cloudSyncedAtMs: 5_000_000 })
  );
  localStorage.setItem(
    'team_roster_INFANTIL B',
    JSON.stringify([{ id: 'p1', nombre: 'Hugo', apellidos: 'Pérez', equipo_asignado: 'INFANTIL B' }])
  );

  assert.equal(isTeamRosterStorageKey('team_roster_cloud_meta_INFANTIL B'), false);
  assert.equal(isTeamRosterStorageKey('team_roster_INFANTIL B'), true);

  // applyLocalPlayerDeletionTombstones must not crash on object stored under team_roster_cloud_meta_*
  const res = applyLocalPlayerDeletionTombstones({
    playerId: 'non-existent',
    target: { id: 'non-existent', nombre: 'X', apellidos: 'Y', equipo_asignado: 'CADETE A' },
  });
  assert.deepEqual(res.affectedTeams, ['CADETE A']);

  const homonyms = reconcilePlayersDirectoryList({
    supabasePlayers: [
      { id: 'h-1', codjugador: '1001', nombre: 'Hugo', apellidos: 'Pérez', equipo_asignado: 'INFANTIL B' },
      { id: 'h-2', codjugador: '2002', nombre: 'Hugo', apellidos: 'Pérez', equipo_asignado: 'CADETE A' },
    ],
    localScoutingPlayers: [],
    teamRostersByTeam: [],
    scoutingDeletedList: [],
    teamDeletedByTeam: new Map(),
    officialSeniorPlayers: [],
  });
  assert.equal(homonyms.length, 2, 'Two homonyms with distinct teams/codjugador must NEVER be collapsed');
});

test('Two devices editing distinct players in the same roster concurrently preserve BOTH edits without overwriting each other', async () => {
  const baselineP1 = {
    id: 'infb-1',
    nombre: 'Carlos',
    apellidos: 'Ruiz',
    dorsal: '4',
    posicion: 'Defensa',
    equipo_asignado: 'INFANTIL B',
    _updatedAtMs: 1_000_000,
  };
  const baselineP2 = {
    id: 'infb-2',
    nombre: 'Mateo',
    apellidos: 'Vega',
    dorsal: '8',
    posicion: 'Mediocentro',
    equipo_asignado: 'INFANTIL B',
    _updatedAtMs: 1_000_000,
  };

  const initialCloud = {
    roster_infantil_b: {
      id: 'roster_infantil_b',
      module: 'gestion-equipo',
      category: 'team_roster',
      team: 'INFANTIL B',
      payload: {
        items: [baselineP1, baselineP2],
        deletedPlayers: [],
        authoritative: true,
        syncedAtMs: 1_000_000,
      },
    },
  };

  // Device A edits only p1 (p2 stays untouched at _updatedAtMs: 1_000_000)
  const deviceATracker = createDriver(initialCloud, 'javier.futbol@gmail.com');
  await syncAllClubDataWithFirestore({ direction: 'pull', scopes: ['rosters'], teams: ['INFANTIL B'] });
  localStorage.setItem(
    'team_roster_INFANTIL B',
    JSON.stringify([
      { ...baselineP1, dorsal: '10', _updatedAtMs: 5_000_000 },
      baselineP2,
    ])
  );
  await syncAllClubDataWithFirestore({ direction: 'push', scopes: ['rosters'], teams: ['INFANTIL B'] });

  // Device B (before seeing Device A's push) edited only p2 (p1 stayed at _updatedAtMs: 1_000_000)
  const cloudAfterDeviceA = Object.fromEntries(deviceATracker.cloudDocs.entries());
  memoryStore.clear();
  resetClubSyncRuntimeStateForTests();
  localStorage.setItem(
    'team_roster_INFANTIL B',
    JSON.stringify([
      baselineP1,
      { ...baselineP2, dorsal: '7', _updatedAtMs: 6_000_000 },
    ])
  );

  const deviceBTracker = createDriver(cloudAfterDeviceA, 'asaguar04@gmail.com');
  await syncAllClubDataWithFirestore({ direction: 'bidirectional', scopes: ['rosters'], teams: ['INFANTIL B'] });

  const finalRoster = JSON.parse(localStorage.getItem('team_roster_INFANTIL B') || '[]');
  const finalP1 = finalRoster.find((p: any) => p.id === 'infb-1');
  const finalP2 = finalRoster.find((p: any) => p.id === 'infb-2');
  assert.equal(finalP1?.dorsal, '10', 'Device A edit to p1 must survive');
  assert.equal(finalP2?.dorsal, '7', 'Device B edit to p2 must survive');

  const finalCloudItems = deviceBTracker.cloudDocs.get('roster_infantil_b')?.payload?.items || [];
  assert.equal(finalCloudItems.find((p: any) => p.id === 'infb-1')?.dorsal, '10');
  assert.equal(finalCloudItems.find((p: any) => p.id === 'infb-2')?.dorsal, '7');
});

test('mergeScoutingPlayerRecords and reconcileSingleRosterPair preserve valid values over newer null unless explicitly cleared', async () => {
  const { mergePlayerRecordFieldsPreservingValidValues, mergeScoutingPlayerRecords, reconcileSingleRosterPair } =
    await import('./rosterSync');

  const direct = mergePlayerRecordFieldsPreservingValidValues(
    {
      id: 'p1',
      nombre: 'Alba',
      telefono: null,
      observaciones: null,
      potencial: null,
      _clearedFields: ['observaciones'],
    },
    {
      id: 'p1',
      nombre: 'Alba',
      telefono: '600999888',
      observaciones: 'Valor previo',
      potencial: 5,
    }
  );
  assert.equal(direct.telefono, '600999888');
  assert.equal(direct.potencial, 5);
  assert.equal(direct.observaciones, null);

  const rosterMerged = reconcileSingleRosterPair({
    teamName: 'SENIOR FEMENINO',
    cloudSyncedAtMs: 1000,
    cloud: {
      id: 'p2',
      nombre: 'Irene',
      apellidos: 'Gil',
      dorsal: '6',
      posicion: 'Mediocentro',
      telefono: '655444333',
      _updatedAtMs: 2000,
    },
    local: {
      id: 'p2',
      nombre: 'Irene',
      apellidos: 'Gil',
      dorsal: '6',
      posicion: null,
      telefono: null,
      _updatedAtMs: 5000,
    },
  });
  assert.equal(rosterMerged.posicion, 'Mediocentro');
  assert.equal(rosterMerged.telefono, '655444333');

  const scoutingMerged = mergeScoutingPlayerRecords({
    cloudSyncedAtMs: 1000,
    cloudItems: [
      {
        id: 'p3',
        nombre: 'Marta',
        apellidos: 'Soler',
        observaciones: 'Ojeada en torneo',
        _updatedAtMs: 1000,
      },
    ],
    localItems: [
      {
        id: 'p3',
        nombre: 'Marta',
        apellidos: 'Soler',
        observaciones: null,
        _updatedAtMs: 8000,
      },
    ],
  });
  assert.equal(scoutingMerged[0].observaciones, 'Ojeada en torneo');
});


