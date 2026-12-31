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
  ADMIN_EMAIL,
  clearClubSyncHashCache,
  computeSyncContentHash,
  getClubSyncSafetyStateForTests,
  measureUtf8ByteLength,
  mergeCompetitionConfigsMap,
  prepareCompetitionConfigsCloudPayload,
  resetClubSyncRuntimeStateForTests,
  setClubSyncDriverForTests,
  setControlledRecoveryLock,
  syncAllClubDataWithFirestore,
  upsertClubSyncDoc,
} from './clubAccessAndSync';
import {
  getAllTeamCompetitionConfigs,
  getTeamCompetitionConfig,
  resetCompetitionMatchesMemoryCacheForTests,
  saveTeamCompetitionConfig,
  SENIOR_FEMENINO_DEFAULT_URL,
} from './teamCompetitions';
import {
  groupStaleCompetitionConfigs,
  resetRffmPlayerStatsMemoryCacheForTests,
  runWeeklyCompetitionSyncIfNeeded,
} from './rffmPlayerStatsStore';
import { TeamCompetitionConfig } from '@/types/competitions';

const originalFetch = globalThis.fetch;

function createInMemoryFirestoreDriver(initialDocs: Record<string, any> = {}) {
  const cloudDocs = new Map<string, Record<string, any>>();
  for (const [id, data] of Object.entries(initialDocs)) {
    cloudDocs.set(id, data);
  }

  let fetchClubSyncCount = 0;
  const writes: Array<{ docId: string; record: Record<string, any> }> = [];
  const fetchedMatchTeams: string[] = [];
  const fetchedPlanTeams: string[] = [];

  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-uid-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'test-firebase-token',
    }),
    fetchClubSyncDocs: async () => {
      fetchClubSyncCount += 1;
      return Array.from(cloudDocs.entries()).map(([id, data]) => ({ id, data }));
    },
    writeClubSyncDoc: async (docId, record) => {
      writes.push({ docId, record });
      cloudDocs.set(docId, record);
    },
    fetchTeamMatchesFromFirestore: async (team) => {
      fetchedMatchTeams.push(team);
      return [];
    },
    upsertTeamMatchesToFirestore: async () => {},
    fetchMatchPlansFromFirestore: async (team) => {
      fetchedPlanTeams.push(team);
      return [];
    },
    upsertMatchPlansToFirestore: async () => {},
    fetchSupabaseTable: async () => [],
  });

  return {
    cloudDocs,
    writes,
    fetchedMatchTeams,
    fetchedPlanTeams,
    getFetchClubSyncCount: () => fetchClubSyncCount,
  };
}

beforeEach(() => {
  memoryStore.clear();
  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  resetClubSyncRuntimeStateForTests();
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  resetClubSyncRuntimeStateForTests();
  globalThis.fetch = originalFetch;
});

test('computeSyncContentHash ignores volatile timestamps while detecting real payload changes', () => {
  const h1 = computeSyncContentHash([
    { id: 'p1', nombre: 'Lucía', updatedAt: '2026-12-01T10:00:00.000Z', updated_at: '2026-12-01T10:00:00.000Z' },
  ]);
  const h2 = computeSyncContentHash([
    { updated_at: '2026-12-19T12:00:00.000Z', nombre: 'Lucía', id: 'p1', updatedAt: '2026-12-19T12:00:00.000Z' },
  ]);
  assert.equal(h1, h2);

  const h3 = computeSyncContentHash([
    { id: 'p1', nombre: 'Lucía', dorsal: '10', updatedAt: '2026-12-19T12:00:00.000Z' },
  ]);
  assert.notEqual(h1, h3);
});

test('syncAllClubDataWithFirestore executes 0 Firestore writes when data is unchanged and deduplicates StrictMode concurrent calls', async () => {
  const initialConfig = getAllTeamCompetitionConfigs();
  const initialCloudCompPayload = prepareCompetitionConfigsCloudPayload(initialConfig);

  const seededPlayers = [{ id: 'p1', nombre: 'Ana', apellidos: 'Gómez', posicion: 'Delantero' }];
  const seededRoster = [{ id: 'p1', nombre: 'Ana', apellidos: 'Gómez', dorsal: '9' }];

  localStorage.setItem('ud_lapoveda_table_players', JSON.stringify(seededPlayers));
  localStorage.setItem('team_roster_SENIOR FEMENINO', JSON.stringify(seededRoster));

  const tracker = createInMemoryFirestoreDriver({
    scouting_players_master: {
      id: 'scouting_players_master',
      module: 'scouting',
      category: 'scouting_players',
      team: 'ALL',
      payload: { items: seededPlayers, syncedAtMs: 1000 },
    },
    roster_senior_femenino: {
      id: 'roster_senior_femenino',
      module: 'gestion-equipo',
      category: 'team_roster',
      team: 'SENIOR FEMENINO',
      payload: { items: seededRoster, syncedAtMs: 1000 },
    },
    competitions_config_master: {
      id: 'competitions_config_master',
      module: 'estadisticas-rivales',
      category: 'competitions_config',
      team: 'ALL',
      payload: { items: initialCloudCompPayload, syncedAtMs: 1000 },
    },
  });

  // StrictMode concurrent double mount calls
  const [res1, res2] = await Promise.all([
    syncAllClubDataWithFirestore({ direction: 'bidirectional' }),
    syncAllClubDataWithFirestore({ direction: 'bidirectional' }),
  ]);

  assert.equal(tracker.getFetchClubSyncCount(), 1, 'StrictMode double mount must share 1 single-flight pull');
  assert.equal(tracker.writes.length, 0, 'Unchanged data must produce 0 Firestore writes');
  assert.equal(res1.pushed, 0);
  assert.equal(res2.pushed, 0);

  // Subsequent push without edits also produces 0 writes
  const res3 = await syncAllClubDataWithFirestore({ direction: 'push' });
  assert.equal(res3.pushed, 0);
  assert.equal(tracker.writes.length, 0);
});

test('scoped player push syncs only scouting and affected team without touching the other 16 teams', async () => {
  const tracker = createInMemoryFirestoreDriver();
  localStorage.setItem(
    'ud_lapoveda_table_players',
    JSON.stringify([{ id: 'p1', nombre: 'Elena', apellidos: 'Ruiz' }])
  );
  localStorage.setItem(
    'team_roster_SENIOR FEMENINO',
    JSON.stringify([{ id: 'p1', nombre: 'Elena', apellidos: 'Ruiz', dorsal: '8' }])
  );
  localStorage.setItem(
    'team_roster_INFANTIL B',
    JSON.stringify([{ id: 'p2', nombre: 'Mario', apellidos: 'Díaz', dorsal: '4' }])
  );
  localStorage.setItem(
    'team_sessions_INFANTIL B',
    JSON.stringify([{ id: 's1', fecha: '2026-11-01', descripcion: 'Sesión táctica', records: [] }])
  );

  // Initial scoped push writes only scouting_players_master and roster_senior_femenino
  const firstPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['scouting', 'rosters'],
    teams: ['SENIOR FEMENINO'],
  });

  assert.equal(firstPush.pushed, 2);
  assert.deepEqual(
    tracker.writes.map((w) => w.docId).sort(),
    ['roster_senior_femenino', 'scouting_players_master']
  );
  assert.equal(tracker.fetchedMatchTeams.length, 0);
  assert.equal(tracker.fetchedPlanTeams.length, 0);

  // Repeating same scoped push with no changes produces 0 writes
  const secondPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['scouting', 'rosters'],
    teams: ['SENIOR FEMENINO'],
  });
  assert.equal(secondPush.pushed, 0);
  assert.equal(tracker.writes.length, 2);

  // Editing only scouting player writes ONLY scouting_players_master (roster_senior_femenino is skipped by hash)
  localStorage.setItem(
    'ud_lapoveda_table_players',
    JSON.stringify([{ id: 'p1', nombre: 'Elena', apellidos: 'Ruiz', telefono: '600123123' }])
  );
  const thirdPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['scouting', 'rosters'],
    teams: ['SENIOR FEMENINO'],
  });
  assert.equal(thirdPush.pushed, 1);
  assert.equal(tracker.writes[2].docId, 'scouting_players_master');
});

test('competitions_config_master excludes heavy matches[] while preserving local matches[] on same-scope merge and clearing on scope change', () => {
  const sampleMatches = [
    {
      id: 'm1',
      jornada: 1,
      fecha: '14/09/2026',
      hora: '16:00',
      campo: 'Municipal',
      local: 'A.F.E.',
      visitante: 'RIVAL A',
      golesLocal: '2',
      golesVisitante: '1',
      codacta: '111111',
      actaUrl: '',
      disputado: true,
    },
  ];
  const sampleRivals = [
    {
      id: 'rffm-team-101',
      codequipo: '101',
      name: 'S.A.D. FUNDACION AFE',
      shortName: 'AFE',
      crestUrl: '',
      isMyTeam: true,
      position: 1,
      points: 3,
      matchesPlayed: 1,
      won: 1,
      drawn: 0,
      lost: 0,
      goalsFor: 2,
      goalsAgainst: 1,
    },
  ];

  const cfg: TeamCompetitionConfig = {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Tercera Federación Femenina - Grupo 7',
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    durationSource: 'competition_config',
    federationName: 'RFFM',
    urlCalendario: SENIOR_FEMENINO_DEFAULT_URL,
    urlClasificacion: 'https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=27786100&grupo=27786685',
    rivals: sampleRivals,
    matches: sampleMatches,
    jornadasDisputadas: [1],
    lastSync: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };

  const payload = prepareCompetitionConfigsCloudPayload({ 'SENIOR FEMENINO': cfg });
  assert.equal(payload['SENIOR FEMENINO'].competicionId, '27786100');
  assert.equal(payload['SENIOR FEMENINO'].rivals.length, 1);
  assert.equal(payload['SENIOR FEMENINO'].matches, undefined, 'Heavy matches[] must be excluded from Firestore master doc');

  // Fresh device recovers full competition metadata without matches[]
  const freshMerge = mergeCompetitionConfigsMap(payload, {}, true);
  assert.equal(freshMerge.changed, true);
  assert.equal(freshMerge.mergedMap['SENIOR FEMENINO'].competicionId, '27786100');
  assert.equal(freshMerge.mergedMap['SENIOR FEMENINO'].rivals.length, 1);

  // Existing device with newer cloud updatedAt on SAME scope preserves local matches[]
  const newerSameScopeCloud = {
    'SENIOR FEMENINO': {
      ...payload['SENIOR FEMENINO'],
      updatedAt: '2026-12-10T10:00:00.000Z',
    },
  };
  const sameScopeMerge = mergeCompetitionConfigsMap(newerSameScopeCloud, { 'SENIOR FEMENINO': cfg });
  assert.equal(sameScopeMerge.changed, true);
  assert.equal(sameScopeMerge.mergedMap['SENIOR FEMENINO'].matches.length, 1);

  // Existing device receiving a DIFFERENT competition/group drops old matches[]
  const newerDifferentScopeCloud = {
    'SENIOR FEMENINO': {
      ...payload['SENIOR FEMENINO'],
      competicionId: '99999999',
      grupoId: '88888888',
      updatedAt: '2026-12-12T10:00:00.000Z',
    },
  };
  const diffScopeMerge = mergeCompetitionConfigsMap(newerDifferentScopeCloud, { 'SENIOR FEMENINO': cfg });
  assert.equal(diffScopeMerge.changed, true);
  assert.equal(diffScopeMerge.mergedMap['SENIOR FEMENINO'].matches, undefined);
});

test('runWeeklyCompetitionSyncIfNeeded uploads competitions_config_master at most once across multiple teams and reconstructs missing matches[] with 0 writes when cloud unchanged', async () => {
  const tracker = createInMemoryFirestoreDriver();

  const makeCfg = (teamName: string, compId: string, grupoId: string, lastSync: string): TeamCompetitionConfig => ({
    teamName,
    categoryName: `Liga ${teamName}`,
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: compId,
    grupoId,
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    durationSource: 'competition_config',
    federationName: 'RFFM',
    urlCalendario: `https://www.rffm.es/competicion/calendario?temporada=22&competicion=${compId}&grupo=${grupoId}`,
    urlClasificacion: `https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=${compId}&grupo=${grupoId}`,
    rivals: [
      {
        id: 'rffm-team-10',
        codequipo: '10',
        name: 'S.A.D. FUNDACION AFE',
        shortName: 'AFE',
        crestUrl: '',
        isMyTeam: true,
        position: 1,
        points: 12,
        matchesPlayed: 4,
        won: 4,
        drawn: 0,
        lost: 0,
        goalsFor: 10,
        goalsAgainst: 2,
      },
    ],
    matches: [],
    jornadasDisputadas: [1, 2, 3, 4],
    lastSync,
    updatedAt: lastSync,
  });

  const freshTs = new Date().toISOString();
  const dummyExistingMatch = {
    id: 'existing-1',
    jornada: 1,
    fecha: '01/09/2026',
    hora: '10:00',
    campo: 'Campo',
    local: 'A',
    visitante: 'B',
    golesLocal: '1',
    golesVisitante: '0',
    codacta: '1',
    actaUrl: '',
    disputado: true,
  };
  saveTeamCompetitionConfig(
    { ...getTeamCompetitionConfig('INFANTIL B'), lastSync: freshTs, matches: [dummyExistingMatch] },
    { skipCloudPush: true }
  );
  saveTeamCompetitionConfig(
    { ...getTeamCompetitionConfig('SENIOR FEMENINO'), lastSync: freshTs, matches: [dummyExistingMatch] },
    { skipCloudPush: true }
  );

  const staleTs = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  saveTeamCompetitionConfig(makeCfg('SENIOR A', '1001', '2001', staleTs), { skipCloudPush: true });
  saveTeamCompetitionConfig(makeCfg('SENIOR B', '1002', '2002', staleTs), { skipCloudPush: true });
  saveTeamCompetitionConfig(makeCfg('JUVENIL A', '1003', '2003', staleTs), { skipCloudPush: true });

  let rffmFetchCalls = 0;
  globalThis.fetch = (async (_input: any, init?: any) => {
    rffmFetchCalls += 1;
    const body = JSON.parse(String(init?.body || '{}'));
    const is1001 = String(body.calendarUrl).includes('1001');
    const is1002 = String(body.calendarUrl).includes('1002');
    const compId = is1001 ? '1001' : is1002 ? '1002' : '1003';
    const grupoId = is1001 ? '2001' : is1002 ? '2002' : '2003';
    return new Response(
      JSON.stringify({
        ok: true,
        categoryName: `Liga ${body.teamName}`,
        temporada: '2026-2027',
        temporadaId: '22',
        competicionId: compId,
        grupoId,
        urlClasificacion: `https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=${compId}&grupo=${grupoId}`,
        rivals: [
          {
            id: 'rffm-team-10',
            codequipo: '10',
            name: 'S.A.D. FUNDACION AFE',
            shortName: 'AFE',
            position: 1,
            points: 15,
            matchesPlayed: 5,
            won: 5,
            drawn: 0,
            lost: 0,
            goalsFor: 12,
            goalsAgainst: 2,
          },
        ],
        matches: [
          {
            id: `m-${compId}-1`,
            jornada: 1,
            fecha: '14/09/2026',
            hora: '16:00',
            campo: 'Campo 1',
            local: 'S.A.D. FUNDACION AFE',
            visitante: 'RIVAL 1',
            golesLocal: 2,
            golesVisitante: 0,
            codacta: `900${compId}`,
            disputado: true,
          },
        ],
        jornadasDisputadas: [1, 2, 3, 4, 5],
        lastSync: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  const syncRes = await runWeeklyCompetitionSyncIfNeeded();
  assert.equal(syncRes.syncedGroups, 3);
  assert.equal(syncRes.updatedTeams, 3);
  assert.equal(rffmFetchCalls, 3);
  assert.equal(
    tracker.writes.length,
    1,
    'Updating 3 stale teams must upload competitions_config_master at most ONCE'
  );
  assert.equal(tracker.writes[0].docId, 'competitions_config_master');
  assert.equal(
    tracker.writes[0].record.payload.items['SENIOR A'].matches,
    undefined,
    'Uploaded master doc must exclude matches[]'
  );

  // Now simulate a fresh device pulling competitions_config_master (fresh lastSync, NO matches[])
  const cloudSnapshot = new Map(tracker.cloudDocs.entries());
  memoryStore.clear();
  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  clearClubSyncHashCache();
  tracker.writes.length = 0;

  // Re-seed in-memory Firestore with the saved cloudSnapshot
  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-uid-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'test-firebase-token',
    }),
    fetchClubSyncDocs: async () =>
      Array.from(cloudSnapshot.entries()).map(([id, data]) => ({ id, data })),
    writeClubSyncDoc: async (docId, record) => {
      tracker.writes.push({ docId, record });
      cloudSnapshot.set(docId, record);
    },
    fetchTeamMatchesFromFirestore: async () => [],
    upsertTeamMatchesToFirestore: async () => {},
    fetchMatchPlansFromFirestore: async () => [],
    upsertMatchPlansToFirestore: async () => {},
    fetchSupabaseTable: async () => [],
  });

  await syncAllClubDataWithFirestore({ direction: 'pull', scopes: ['competitions'] });

  // Keep default INFANTIL B & SENIOR FEMENINO locally populated so this step isolates hydrating SENIOR A / SENIOR B / JUVENIL A
  saveTeamCompetitionConfig(
    { ...getTeamCompetitionConfig('INFANTIL B'), matches: [dummyExistingMatch] },
    { skipCloudPush: true }
  );
  saveTeamCompetitionConfig(
    { ...getTeamCompetitionConfig('SENIOR FEMENINO'), matches: [dummyExistingMatch] },
    { skipCloudPush: true }
  );

  // Confirm pulled config lacks matches[] initially, default groupStaleCompetitionConfigs does NOT flag it,
  // and includeMissingMatches: true DOES flag it to reconstruct locally.
  const pulledAll = getAllTeamCompetitionConfigs();
  assert.equal(pulledAll['SENIOR A'].matches?.length ?? 0, 0);
  assert.equal(groupStaleCompetitionConfigs(pulledAll).length, 0);
  assert.equal(
    groupStaleCompetitionConfigs(pulledAll, Date.now(), 7 * 24 * 60 * 60 * 1000, {
      includeMissingMatches: true,
    }).length,
    3
  );

  // Default login check (includeMissingMatches: false) performs 0 RFFM fetches and 0 Firestore writes!
  const defaultLoginRes = await runWeeklyCompetitionSyncIfNeeded();
  assert.equal(defaultLoginRes.updatedTeams, 0);
  assert.equal(tracker.writes.length, 0);

  // Explicit on-demand hydration runs RFFM fetch to rebuild matches[] locally, and writes 0 Firestore docs!
  const hydrateRes = await runWeeklyCompetitionSyncIfNeeded({ includeMissingMatches: true });
  assert.equal(hydrateRes.updatedTeams, 3);
  assert.equal(
    tracker.writes.length,
    0,
    'Reconstructing missing local matches[] from RFFM must execute 0 Firestore writes'
  );
  assert.equal(getTeamCompetitionConfig('SENIOR A').matches.length, 1);
  assert.equal(getTeamCompetitionConfig('SENIOR B').matches.length, 1);
  assert.equal(getTeamCompetitionConfig('JUVENIL A').matches.length, 1);
});

test('upsertClubSyncDoc skips identical re-uploads even when called directly outside syncAllClubDataWithFirestore', async () => {
  const tracker = createInMemoryFirestoreDriver();

  const w1 = await upsertClubSyncDoc({
    id: 'test_doc',
    module: 'scouting',
    category: 'scouting_players',
    team: 'ALL',
    items: [{ id: '1', nombre: 'Test', updatedAt: '2026-01-01T00:00:00.000Z' }],
  });
  const w2 = await upsertClubSyncDoc({
    id: 'test_doc',
    module: 'scouting',
    category: 'scouting_players',
    team: 'ALL',
    items: [{ id: '1', nombre: 'Test', updatedAt: '2026-02-01T00:00:00.000Z' }],
  });

  assert.equal(w1, true);
  assert.equal(w2, false);
  assert.equal(tracker.writes.length, 1);
});

test('Pull failure blocks all subsequent pushes and never marks unconfirmed rosters authoritative', async () => {
  const writes: Array<{ docId: string; record: Record<string, any> }> = [];
  let shouldFailFetch = true;

  localStorage.setItem(
    'team_roster_INFANTIL B',
    JSON.stringify([{ id: 'infb-stale', nombre: 'Viejo', apellidos: 'Local', dorsal: '1' }])
  );

  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-uid-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'test-firebase-token',
    }),
    fetchClubSyncDocs: async () => {
      if (shouldFailFetch) {
        throw new Error('Firestore network timeout');
      }
      return [];
    },
    writeClubSyncDoc: async (docId, record) => {
      writes.push({ docId, record });
    },
    fetchTeamMatchesFromFirestore: async () => [],
    upsertTeamMatchesToFirestore: async () => {},
    fetchMatchPlansFromFirestore: async () => [],
    upsertMatchPlansToFirestore: async () => {},
    fetchSupabaseTable: async () => [],
  });

  const failedPull = await syncAllClubDataWithFirestore({ direction: 'bidirectional' });
  assert.equal(failedPull.pullFailed, true);
  assert.equal(failedPull.pushed, 0);
  assert.equal(writes.length, 0);
  assert.equal(getClubSyncSafetyStateForTests().pullFailed, true);
  assert.equal(getClubSyncSafetyStateForTests().pullVerified, false);

  // Subsequent push while fetch still fails must also be blocked (0 writes)
  const blockedPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['rosters'],
    teams: ['INFANTIL B'],
  });
  assert.equal(blockedPush.pullFailed, true);
  assert.equal(blockedPush.pushed, 0);
  assert.equal(writes.length, 0);

  // Recover network: verify pull succeeds first and now push is allowed & sets authoritative
  shouldFailFetch = false;
  const recoveredPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['rosters'],
    teams: ['INFANTIL B'],
  });
  assert.equal(Boolean(recoveredPush.pullFailed), false);
  assert.equal(recoveredPush.pushed, 1);
  assert.equal(writes[0].docId, 'roster_infantil_b');
  assert.equal(writes[0].record.payload.authoritative, true);
});

test('Large roster (>1MB UTF-8) with base64 photos & tombstones shards cleanly without stripping photos and reassembles on iPad', async () => {
  const tracker = createInMemoryFirestoreDriver();

  // ~44 KB valid JPEG-like base64 string per player -> 26 players > 1.1 MB UTF-8 total
  const base64Payload = 'A'.repeat(44_000);
  const bigRoster = Array.from({ length: 26 }, (_, i) => ({
    id: `infb-photo-${i + 1}`,
    codjugador: `COD-${i + 1}`,
    nombre: `Jugador${i + 1}`,
    apellidos: `Apellido${i + 1}`,
    dorsal: String(i + 1),
    posicion: 'Mediocentro',
    equipo_asignado: 'INFANTIL B',
    foto_url: `data:image/jpeg;base64,${base64Payload}${String(i).padStart(2, '0')}`,
    _updatedAtMs: 7_000_000,
  }));

  localStorage.setItem('team_roster_INFANTIL B', JSON.stringify(bigRoster));
  localStorage.setItem(
    'team_deleted_players_INFANTIL B',
    JSON.stringify([{ id: 'removed-1', fullName: 'baja anterior', deletedAtMs: 6_500_000 }])
  );

  const pushRes = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['rosters'],
    teams: ['INFANTIL B'],
  });

  assert.equal(pushRes.pushed, 1, `Expected 1 logical sharded roster sync, got ${pushRes.pushed}`);
  const shardWrites = tracker.writes.filter((w) => w.docId.startsWith('roster_infantil_b'));
  assert.ok(shardWrites.length >= 2, `Expected >= 2 shard docs written, got ${shardWrites.length}`);
  assert.ok(shardWrites.some((w) => w.docId === 'roster_infantil_b'));
  assert.ok(shardWrites.some((w) => w.docId === 'roster_infantil_b_part_1'));

  for (const w of shardWrites) {
    const utf8Bytes = measureUtf8ByteLength(w.record);
    assert.ok(utf8Bytes < 920_000, `Shard ${w.docId} exceeded safe Firestore limit: ${utf8Bytes} bytes`);
  }

  // Repeat push executes 0 redundant writes
  const countBefore = tracker.writes.length;
  const repeatRes = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['rosters'],
    teams: ['INFANTIL B'],
  });
  assert.equal(repeatRes.pushed, 0);
  assert.equal(tracker.writes.length, countBefore);

  // Fresh iPad pulls shards and reconstructs all 26 players with intact base64 photos
  const cloudSnapshot = new Map(tracker.cloudDocs.entries());
  memoryStore.clear();
  resetClubSyncRuntimeStateForTests();
  createInMemoryFirestoreDriver(Object.fromEntries(cloudSnapshot.entries()));

  await syncAllClubDataWithFirestore({
    direction: 'pull',
    scopes: ['rosters'],
    teams: ['INFANTIL B'],
  });

  const restoredRoster = JSON.parse(localStorage.getItem('team_roster_INFANTIL B') || '[]');
  assert.equal(restoredRoster.length, 26);
  for (let i = 0; i < 26; i++) {
    assert.equal(
      restoredRoster[i].foto_url,
      bigRoster[i].foto_url,
      `Player ${i + 1} must retain full untouched base64 photo after shard reassembly`
    );
  }
});

test('SCOUT_EDITOR fetchClubSyncDocs receives strictly filtered allowedModules matching Firestore security rules', async () => {
  const seenFilters: Array<{ isAdmin: boolean; allowedModules: string[] }> = [];
  const restrictedRecord = {
    id: 'scout_restricted',
    docId: 'scout_restricted',
    email: 'scout.limited@club.com',
    nombre: 'Scout Limitado',
    role: 'SCOUT_EDITOR' as const,
    active: true,
    uidLocked: true,
    uid: 'uid-restricted',
    allowedModules: ['gestion-equipo'] as any,
    updatedBy: ADMIN_EMAIL,
  };

  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'uid-restricted',
      email: 'scout.limited@club.com',
      emailVerified: true,
      getIdToken: async () => 'token',
    }),
    getClubUserAccessByEmail: async () => restrictedRecord,
    bindAndVerifyClubUser: async () => restrictedRecord,
    fetchClubSyncDocs: async (filter) => {
      if (filter) seenFilters.push(filter);
      return [];
    },
    writeClubSyncDoc: async () => {},
    fetchTeamMatchesFromFirestore: async () => [],
    upsertTeamMatchesToFirestore: async () => {},
    fetchMatchPlansFromFirestore: async () => [],
    upsertMatchPlansToFirestore: async () => {},
    fetchSupabaseTable: async () => [],
  });

  await syncAllClubDataWithFirestore({ direction: 'pull' });
  assert.equal(seenFilters.length, 1);
  assert.equal(seenFilters[0].isAdmin, false);
  assert.deepEqual(seenFilters[0].allowedModules, ['gestion-equipo']);
});

test('QuotaExceededError on localStorage.setItem(ud_lapoveda_table_players) does NOT abort /club_sync pull or push', async () => {
  const originalSetItem = mockLocalStorage.setItem.bind(mockLocalStorage);
  let throwOnceFullJson = true;

  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      ...mockLocalStorage,
      get length() {
        return memoryStore.size;
      },
      getItem: (k: string) => (memoryStore.has(k) ? memoryStore.get(k)! : null),
      key: (i: number) => Array.from(memoryStore.keys())[i] ?? null,
      removeItem: (k: string) => memoryStore.delete(k),
      clear: () => memoryStore.clear(),
      setItem: (k: string, v: string) => {
        if (k === 'ud_lapoveda_table_players' && throwOnceFullJson && v.includes('data:image/')) {
          throwOnceFullJson = false;
          const quotaErr = new Error('The quota has been exceeded.');
          quotaErr.name = 'QuotaExceededError';
          throw quotaErr;
        }
        originalSetItem(k, v);
      },
    },
    configurable: true,
    writable: true,
  });

  try {
    const cloudScoutingPlayers = [
      {
        id: 'quota-p1',
        nombre: 'Lucía',
        apellidos: 'Serrano',
        foto_url: 'data:image/jpeg;base64,' + 'B'.repeat(2000),
        attributes: [{ id: 'a1', player_id: 'quota-p1', atributo: 'Velocidad', valor: 4 }],
        _updatedAtMs: 5000,
      },
    ];

    createInMemoryFirestoreDriver({
      scouting_players_master: {
        id: 'scouting_players_master',
        module: 'scouting',
        category: 'scouting_players',
        team: 'ALL',
        payload: { items: cloudScoutingPlayers, syncedAtMs: 5000 },
      },
      roster_infantil_b: {
        id: 'roster_infantil_b',
        module: 'gestion-equipo',
        category: 'team_roster',
        team: 'INFANTIL B',
        payload: {
          items: [{ id: 'infb-1', nombre: 'Hugo', apellidos: 'Pérez', dorsal: '9' }],
          authoritative: true,
          syncedAtMs: 5000,
        },
      },
    });

    const res = await syncAllClubDataWithFirestore({ direction: 'pull' });
    assert.equal(Boolean(res.pullFailed), false);
    assert.equal(res.pulled >= 2, true);
    assert.equal(getClubSyncSafetyStateForTests().pullVerified, true);
    // Subsequent roster was still pulled cleanly!
    const pulledInfB = JSON.parse(localStorage.getItem('team_roster_INFANTIL B') || '[]');
    assert.equal(pulledInfB.length, 1);
    assert.equal(pulledInfB[0].nombre, 'Hugo');
    // Compacted fallback mirror exists without heavy base64 URI
    const mirrored = JSON.parse(localStorage.getItem('ud_lapoveda_table_players') || '[]');
    assert.equal(mirrored.length, 1);
    assert.equal(mirrored[0].foto_url, '');
  } finally {
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockLocalStorage,
      configurable: true,
      writable: true,
    });
  }
});

test('Incomplete sharded scouting_players_master blocks pull verification and prevents any subsequent PUSH overwrite', async () => {
  const tracker = createInMemoryFirestoreDriver({
    scouting_players_master: {
      id: 'scouting_players_master',
      module: 'scouting',
      category: 'scouting_players',
      team: 'ALL',
      payload: {
        items: [{ id: 'p-shard-1', nombre: 'Parte1', apellidos: 'Uno' }],
        syncBatchId: 'batch_abc',
        chunkIndex: 0,
        chunkCount: 2, // Missing _part_1!
        syncedAtMs: 9000,
      },
    },
  });

  localStorage.setItem(
    'ud_lapoveda_table_players',
    JSON.stringify([{ id: 'local-only', nombre: 'Local', apellidos: 'Subset' }])
  );

  const res = await syncAllClubDataWithFirestore({ direction: 'bidirectional' });
  assert.equal(res.pullFailed, true);
  assert.equal(res.pushed, 0);
  assert.equal(tracker.writes.length, 0);
  assert.equal(getClubSyncSafetyStateForTests().pullVerified, false);
  assert.equal(getClubSyncSafetyStateForTests().incompleteScoutingPull, true);
});

test('Scouting PUSH preserves all previously pulled Firestore records even when Supabase returns empty or partial rows', async () => {
  const initialCloudPlayers = Array.from({ length: 12 }, (_, idx) => ({
    id: `fs-player-${idx + 1}`,
    nombre: `Jugadora${idx + 1}`,
    apellidos: 'Cloud',
    estado: 'En seguimiento',
    es_plantilla: false,
    origen: 'scouting',
    _updatedAtMs: 8000,
  }));

  const tracker = createInMemoryFirestoreDriver({
    scouting_players_master: {
      id: 'scouting_players_master',
      module: 'scouting',
      category: 'scouting_players',
      team: 'ALL',
      payload: { items: initialCloudPlayers, syncedAtMs: 8000 },
    },
  });

  // Pull complete 12 players first
  await syncAllClubDataWithFirestore({ direction: 'pull', scopes: ['scouting'] });
  assert.equal(getClubSyncSafetyStateForTests().cachedCloudScoutingCount, 12);

  // Add 1 new local player and simulate partial/empty Supabase & truncated localStorage
  localStorage.setItem(
    'ud_lapoveda_table_players',
    JSON.stringify([
      {
        id: 'new-local-13',
        nombre: 'Nueva',
        apellidos: 'Scouting',
        estado: 'Interesa',
        _updatedAtMs: 9500,
      },
    ])
  );

  const pushRes = await syncAllClubDataWithFirestore({ direction: 'push', scopes: ['scouting'] });
  assert.equal(pushRes.pushed, 1);
  const scoutingWrite = tracker.writes.find((w) => w.docId === 'scouting_players_master');
  assert.ok(scoutingWrite);
  assert.equal(scoutingWrite.record.payload.items.length, 13);
  assert.ok(
    scoutingWrite.record.payload.items.some((p: any) => p.id === 'fs-player-1' && p.es_plantilla === false)
  );
  assert.ok(scoutingWrite.record.payload.items.some((p: any) => p.id === 'new-local-13'));
});

test('setControlledRecoveryLock pauses syncAllClubDataWithFirestore without reading or writing', async () => {
  const tracker = createInMemoryFirestoreDriver();
  setControlledRecoveryLock(true);
  try {
    assert.equal(getClubSyncSafetyStateForTests().recoveryLocked, true);
    const res = await syncAllClubDataWithFirestore({ direction: 'bidirectional' });
    assert.equal(res.pushed, 0);
    assert.equal(res.pulled, 0);
    assert.equal(tracker.getFetchClubSyncCount(), 0);
    assert.equal(tracker.writes.length, 0);
  } finally {
    setControlledRecoveryLock(false);
  }
  assert.equal(getClubSyncSafetyStateForTests().recoveryLocked, false);
});

test('Incomplete roster shard maintains PUSH lock across partial pulls of other scopes/teams until a complete global PULL succeeds', async () => {
  const cloudDocs = new Map<string, any>([
    [
      'roster_infantil_b',
      {
        id: 'roster_infantil_b',
        module: 'gestion-equipo',
        category: 'team_roster',
        team: 'INFANTIL B',
        payload: {
          items: [{ id: 'infb-1', nombre: 'Mateo', apellidos: 'Vega', dorsal: '8' }],
          syncBatchId: 'batch_infb_incomplete',
          chunkIndex: 0,
          chunkCount: 2, // Missing roster_infantil_b_part_1!
          syncedAtMs: 5000,
        },
      },
    ],
    [
      'roster_senior_femenino',
      {
        id: 'roster_senior_femenino',
        module: 'gestion-equipo',
        category: 'team_roster',
        team: 'SENIOR FEMENINO',
        payload: {
          items: [{ id: 'sf-1', nombre: 'Lucía', apellidos: 'Pérez', dorsal: '10' }],
          syncedAtMs: 5000,
        },
      },
    ],
    [
      'scouting_players_master',
      {
        id: 'scouting_players_master',
        module: 'scouting',
        category: 'scouting_players',
        team: 'ALL',
        payload: {
          items: [{ id: 'sc-1', nombre: 'Laura', apellidos: 'Sanz', estado: 'En seguimiento' }],
          syncedAtMs: 5000,
        },
      },
    ],
  ]);

  const writes: Array<{ docId: string; record: Record<string, any> }> = [];
  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-uid-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'token',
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

  localStorage.setItem(
    'team_roster_SENIOR FEMENINO',
    JSON.stringify([{ id: 'sf-1', nombre: 'Lucía', apellidos: 'Pérez', dorsal: '11', _updatedAtMs: 9000 }])
  );
  localStorage.setItem(
    'ud_lapoveda_table_players',
    JSON.stringify([{ id: 'sc-new', nombre: 'Nueva', apellidos: 'Local', _updatedAtMs: 9000 }])
  );

  // 1. Global pull fails on INFANTIL B missing shard
  const initialRes = await syncAllClubDataWithFirestore({ direction: 'bidirectional' });
  assert.equal(initialRes.pullFailed, true);
  assert.equal(initialRes.pushed, 0);
  assert.equal(writes.length, 0);
  assert.equal(getClubSyncSafetyStateForTests().incompleteShardLock, true);
  assert.deepEqual(getClubSyncSafetyStateForTests().incompleteRosterTeams, ['INFANTIL B']);

  // 2. Partial PULL on another scope (scouting) MUST NOT reset pullVerified or lift the shard lock
  const partialScoutingPull = await syncAllClubDataWithFirestore({
    direction: 'pull',
    scopes: ['scouting'],
  });
  assert.equal(partialScoutingPull.pullFailed, true);
  assert.equal(getClubSyncSafetyStateForTests().pullVerified, false);
  assert.equal(getClubSyncSafetyStateForTests().incompleteShardLock, true);

  // 3. Partial PUSH on SENIOR FEMENINO (even though SENIOR FEMENINO itself is unsharded) MUST stay blocked
  const partialRosterPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['rosters'],
    teams: ['SENIOR FEMENINO'],
  });
  assert.equal(partialRosterPush.pullFailed, true);
  assert.equal(partialRosterPush.pushed, 0);
  assert.equal(writes.length, 0);
  assert.equal(getClubSyncSafetyStateForTests().incompleteShardLock, true);

  // 4. Restore missing shard in Firestore, verify partial pull STILL keeps lock until FULL global pull completes
  cloudDocs.set('roster_infantil_b_part_1', {
    id: 'roster_infantil_b_part_1',
    module: 'gestion-equipo',
    category: 'team_roster_chunk',
    team: 'INFANTIL B',
    payload: {
      parentDocId: 'roster_infantil_b',
      syncBatchId: 'batch_infb_incomplete',
      chunkIndex: 1,
      chunkCount: 2,
      items: [{ id: 'infb-2', nombre: 'Diego', apellidos: 'Lara', dorsal: '9' }],
      syncedAtMs: 5000,
    },
  });

  const stillPartial = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['scouting'],
  });
  assert.equal(stillPartial.pullFailed, true);
  assert.equal(stillPartial.pushed, 0);
  assert.equal(writes.length, 0);

  // 5. Full global PULL (no scopes, no teams) succeeds and lifts the lock cleanly
  const globalPull = await syncAllClubDataWithFirestore({ direction: 'pull' });
  assert.equal(Boolean(globalPull.pullFailed), false);
  assert.equal(getClubSyncSafetyStateForTests().incompleteShardLock, false);
  assert.equal(getClubSyncSafetyStateForTests().pullVerified, true);
  assert.deepEqual(getClubSyncSafetyStateForTests().incompleteRosterTeams, []);

  // 6. Now PUSH is unlocked
  const unlockedPush = await syncAllClubDataWithFirestore({
    direction: 'push',
    scopes: ['scouting'],
  });
  assert.equal(Boolean(unlockedPush.pullFailed), false);
  assert.equal(unlockedPush.pushed, 1);
  assert.equal(writes[0].docId, 'scouting_players_master');
});

test('Scouting merge prevents newer null fields from Supabase from overwriting valid Firestore fields unless explicitly cleared', async () => {
  const cloudDocs = new Map<string, any>([
    [
      'scouting_players_master',
      {
        id: 'scouting_players_master',
        module: 'scouting',
        category: 'scouting_players',
        team: 'ALL',
        payload: {
          items: [
            {
              id: 'p-null-guard-1',
              nombre: 'Carla',
              apellidos: 'Méndez',
              telefono: '611222333',
              observaciones: 'Extremo rápida y muy técnica',
              potencial: 4,
              equipo_asignado: 'SENIOR FEMENINO',
              es_plantilla: false,
              origen: 'scouting',
              updated_at: '2026-12-20T10:00:00.000Z',
            },
            {
              id: 'p-explicit-clear-2',
              nombre: 'Sofía',
              apellidos: 'Nieto',
              telefono: '622333444',
              observaciones: 'Nota a borrar explícitamente',
              updated_at: '2026-12-20T10:00:00.000Z',
            },
          ],
          syncedAtMs: 10_000,
        },
      },
    ],
  ]);

  const writes: Array<{ docId: string; record: Record<string, any> }> = [];
  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-uid-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'token',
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
    fetchSupabaseTable: async (table) => {
      if (table === 'players') {
        return [
          {
            id: 'p-null-guard-1',
            nombre: 'Carla',
            apellidos: 'Méndez',
            telefono: null,
            observaciones: null,
            potencial: null,
            equipo_asignado: null,
            // Newer timestamp in Supabase with nulls must NOT wipe valid Firestore fields
            updated_at: '2026-12-30T12:00:00.000Z',
          },
          {
            id: 'p-explicit-clear-2',
            nombre: 'Sofía',
            apellidos: 'Nieto',
            telefono: null,
            observaciones: null,
            _clearedFields: ['observaciones'],
            updated_at: '2026-12-30T12:00:00.000Z',
          },
        ];
      }
      return [];
    },
  });

  await syncAllClubDataWithFirestore({ direction: 'pull', scopes: ['scouting'] });
  // Mark local change on p-null-guard-1 so PUSH writes merged master doc
  const local = JSON.parse(localStorage.getItem('ud_lapoveda_table_players') || '[]');
  local[0].dorsal = '17';
  local[0]._updatedAtMs = Date.now() + 10_000;
  localStorage.setItem('ud_lapoveda_table_players', JSON.stringify(local));

  const res = await syncAllClubDataWithFirestore({ direction: 'push', scopes: ['scouting'] });
  assert.equal(res.pushed, 1);

  const pushedItems = writes[0].record.payload.items;
  const p1 = pushedItems.find((p: any) => p.id === 'p-null-guard-1');
  assert.equal(p1.telefono, '611222333');
  assert.equal(p1.observaciones, 'Extremo rápida y muy técnica');
  assert.equal(p1.potencial, 4);
  assert.equal(p1.equipo_asignado, 'SENIOR FEMENINO');
  assert.equal(p1.es_plantilla, false);

  const p2 = pushedItems.find((p: any) => p.id === 'p-explicit-clear-2');
  assert.equal(p2.telefono, '622333444', 'Unmarked null must not wipe telefono');
  assert.equal(p2.observaciones, null, 'Explicitly cleared field in _clearedFields must honor null');
});



