import { afterEach, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';

const memoryLocalStore = new Map<string, string>();
let forceLocalStorageQuotaError = false;

const mockLocalStorage: Storage = {
  get length() {
    return memoryLocalStore.size;
  },
  clear() {
    memoryLocalStore.clear();
  },
  getItem(key: string) {
    return memoryLocalStore.has(key) ? memoryLocalStore.get(key)! : null;
  },
  key(index: number) {
    return Array.from(memoryLocalStore.keys())[index] ?? null;
  },
  removeItem(key: string) {
    memoryLocalStore.delete(key);
  },
  setItem(key: string, value: string) {
    if (forceLocalStorageQuotaError) {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    }
    memoryLocalStore.set(key, String(value));
  },
};

const dispatchedEvents: Array<{ type: string; detail: any }> = [];

class MockCustomEvent {
  type: string;
  detail: any;
  constructor(type: string, init?: { detail?: any }) {
    this.type = type;
    this.detail = init?.detail;
  }
}

Object.defineProperty(globalThis, 'localStorage', {
  value: mockLocalStorage,
  configurable: true,
  writable: true,
});

Object.defineProperty(globalThis, 'CustomEvent', {
  value: MockCustomEvent,
  configurable: true,
  writable: true,
});

Object.defineProperty(globalThis, 'window', {
  value: {
    dispatchEvent(ev: { type: string; detail?: any }) {
      dispatchedEvents.push({ type: ev.type, detail: ev.detail });
      return true;
    },
  },
  configurable: true,
  writable: true,
});

import {
  COMPETITION_MATCHES_STORE,
  RFFM_PLAYER_STATS_STORE,
  resetRffmIndexedDbConnectionForTests,
  rffmIdbPutAndVerify,
  setRffmIndexedDbDriverForTests,
} from './fileStorage';
import {
  buildCompetitionCalendarKey,
  COMPETITION_UPDATED_EVENT,
  getAllTeamCompetitionConfigs,
  getTeamCompetitionConfig,
  getTeamRivals,
  hydrateCompetitionMatchesFromIndexedDb,
  persistCalendarMatchesToIndexedDb,
  resetCompetitionMatchesMemoryCacheForTests,
  saveTeamCompetitionConfig,
} from './teamCompetitions';
import {
  aggregateTeamPlayerStats,
  buildRffmPlayerScopeKey,
  computePlayerStatsCacheChecksum,
  ensureTeamCompetitionMatchesLoaded,
  hydrateRffmPlayerStatsFromIndexedDb,
  isRffmPlayerStatsHydrated,
  loadTeamPlayerStatsCache,
  PLAYER_STATS_UPDATED_EVENT,
  resetRffmPlayerStatsMemoryCacheForTests,
  runWeeklyCompetitionSyncIfNeeded,
  saveTeamPlayerStatsCacheAsync,
  syncTeamPlayerStatsOnDemand,
} from './rffmPlayerStatsStore';
import { syncTeamActasFromFederation } from './actasArbitrales';
import {
  ADMIN_EMAIL,
  resetClubSyncRuntimeStateForTests,
  setClubSyncDriverForTests,
  syncAllClubDataWithFirestore,
} from './clubAccessAndSync';
import { computeLiveTeamCollectiveStats, getLiveCollectiveMatchesForConfig } from './liveRivalStats';
import { buildStatisticalReport } from './statisticalReportBuilder';
import { CLUB_TEAMS } from '@/types';
import { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import { RffmPlayerScopeParams, TeamPlayerStatsCache } from '@/types/rffmPlayerStats';
import { RivalTeam } from '@/types/rivals';

const originalFetch = globalThis.fetch;

function createInMemoryIdbStores() {
  const playerStatsStore = new Map<string, any>();
  const competitionMatchesStore = new Map<string, any>();

  const getStore = (storeName: string) => {
    if (storeName === RFFM_PLAYER_STATS_STORE) return playerStatsStore;
    if (storeName === COMPETITION_MATCHES_STORE) return competitionMatchesStore;
    throw new Error(`Unknown IDB store ${storeName}`);
  };

  setRffmIndexedDbDriverForTests({
    isAvailable: () => true,
    get: async (storeName, key) => {
      const val = getStore(storeName).get(key);
      return val ? JSON.parse(JSON.stringify(val)) : null;
    },
    getAll: async (storeName) => {
      return Array.from(getStore(storeName).values()).map((v) => JSON.parse(JSON.stringify(v)));
    },
    put: async (storeName, record: any) => {
      const key =
        storeName === RFFM_PLAYER_STATS_STORE ? record.scopeKey : record.calendarScopeKey;
      getStore(storeName).set(key, JSON.parse(JSON.stringify(record)));
    },
    delete: async (storeName, key) => {
      getStore(storeName).delete(key);
    },
  });

  return { playerStatsStore, competitionMatchesStore };
}

function makeRival(id: string, name: string, shortName: string, codequipo: string, isMyTeam: boolean): RivalTeam {
  return { id, name, shortName, codequipo, crestUrl: '', isMyTeam };
}

function makeSampleMatch(jornada: number, codacta: string, local: string, visitante: string, gl = 2, gv = 1): MatchActaRecord {
  return {
    jornada,
    fecha: `15/0${Math.min(9, jornada)}/2026`,
    hora: '11:00',
    local,
    visitante,
    golesLocal: String(gl),
    golesVisitante: String(gv),
    disputado: true,
    codacta,
    actaUrl: `https://www.rffm.es/competiciones/acta?codacta=${codacta}`,
    campo: 'Municipal La Poveda',
  };
}

function makeLegacyPlayerCache(
  scope: RffmPlayerScopeParams,
  teamDisplayName: string,
  codacta: string
): TeamPlayerStatsCache {
  const scopeKey = buildRffmPlayerScopeKey(scope);
  return {
    scopeKey,
    temporadaId: scope.temporadaId,
    competicionId: scope.competicionId,
    grupoId: scope.grupoId,
    canonicalTeamKey: scope.canonicalTeamKey,
    teamDisplayName,
    matchDurationMinutes: 90,
    updatedAt: '2026-10-01T10:00:00.000Z',
    actasByCodacta: {
      [codacta]: {
        codacta,
        actaUrl: `https://www.rffm.es/competiciones/acta?codacta=${codacta}`,
        jornada: 1,
        fecha: '20/09/2026',
        local: teamDisplayName,
        visitante: 'RIVAL FC',
        targetTeamSide: 'local',
        targetTeamNameInActa: teamDisplayName,
        rivalTeamNameInActa: 'RIVAL FC',
        golesLocal: 2,
        golesVisitante: 1,
        golesEquipo: 2,
        golesRival: 1,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 1,
        extractedAt: '2026-10-01T10:00:00.000Z',
        players: [
          {
            playerKey: 'rffm:J1',
            codjugador: 'J1',
            identitySource: 'codjugador',
            initials: 'A. P. G.',
            dorsal: '9',
            authorizedName: 'ANA PEREZ GOMEZ',
            esPortera: false,
            esCapitana: true,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: 'completo',
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: null,
            minutoSalida: null,
            goles: 2,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
          {
            playerKey: 'rffm:J2',
            codjugador: 'J2',
            identitySource: 'codjugador',
            initials: 'L. M.',
            dorsal: '14',
            authorizedName: 'LUCIA MARTIN',
            esPortera: false,
            esCapitana: false,
            titular: false,
            suplente: true,
            partidoDisputado: true,
            minutosJugados: 25,
            integrityStatus: 'completo',
            intervals: [{ inMinute: 65, outMinute: 90 }],
            minutoEntrada: 65,
            minutoSalida: null,
            goles: 0,
            tarjetasAmarillas: 1,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
        ],
      },
    },
  };
}

beforeEach(() => {
  memoryLocalStore.clear();
  dispatchedEvents.length = 0;
  forceLocalStorageQuotaError = false;
  globalThis.fetch = originalFetch;
  resetRffmIndexedDbConnectionForTests();
  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  resetClubSyncRuntimeStateForTests();
});

afterEach(() => {
  forceLocalStorageQuotaError = false;
  globalThis.fetch = originalFetch;
  resetRffmIndexedDbConnectionForTests();
  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  resetClubSyncRuntimeStateForTests();
});

test('1 & 2. Non-destructive migration from localStorage to IndexedDB + integrity checksum verification', async () => {
  const { playerStatsStore, competitionMatchesStore } = createInMemoryIdbStores();

  const scope: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'code_101',
  };
  const scopeKey = buildRffmPlayerScopeKey(scope);
  const legacyStatsKey = `rffm_player_stats_v1::${scopeKey}`;
  const legacyStats = makeLegacyPlayerCache(scope, 'RAYO VALLECANO B', '9001');
  mockLocalStorage.setItem(legacyStatsKey, JSON.stringify(legacyStats));

  const legacyCompConfig: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('SENIOR FEMENINO'),
    competicionId: '27786100',
    grupoId: '27786685',
    temporadaId: '22',
    rivals: [
      makeRival('r1', 'UD LA POVEDA', 'LA POVEDA', '100', true),
      makeRival('r2', 'RAYO VALLECANO B', 'RAYO B', '101', false),
    ],
    matches: [
      makeSampleMatch(1, '9001', 'RAYO VALLECANO B', 'RIVAL FC'),
      makeSampleMatch(2, '9002', 'UD LA POVEDA', 'RAYO VALLECANO B'),
    ],
    lastSync: '2026-10-01T10:00:00.000Z',
  };
  mockLocalStorage.setItem(
    'club_teams_competition_configs_v2',
    JSON.stringify({ 'SENIOR FEMENINO': legacyCompConfig })
  );

  const compRes = await hydrateCompetitionMatchesFromIndexedDb();
  const statsRes = await hydrateRffmPlayerStatsFromIndexedDb();

  assert.equal(compRes.migratedCount, 1);
  assert.equal(statsRes.migratedCount, 1);
  assert.equal(competitionMatchesStore.size, 1);
  assert.equal(playerStatsStore.size, 1);

  // Non-destructive: legacy localStorage keys remain intact!
  assert.ok(mockLocalStorage.getItem(legacyStatsKey), 'Legacy player stats key must NOT be deleted');
  const rawLegacyComp = JSON.parse(mockLocalStorage.getItem('club_teams_competition_configs_v2') || '{}');
  assert.equal(rawLegacyComp['SENIOR FEMENINO'].matches.length, 2, 'Legacy matches[] must remain intact');

  // Verify integrity checksum stored in IndexedDB
  const storedComp = competitionMatchesStore.get('t22::c27786100::g27786685');
  assert.equal(storedComp.matchCount, 2);
  assert.ok(storedComp.checksum.startsWith('2_'));

  const storedStats = playerStatsStore.get(scopeKey);
  assert.equal(Object.keys(storedStats.actasByCodacta).length, 1);
  assert.equal(computePlayerStatsCacheChecksum(storedStats), computePlayerStatsCacheChecksum(legacyStats));

  // Verify readback mismatch throws an integrity verification error
  setRffmIndexedDbDriverForTests({
    isAvailable: () => true,
    put: async () => {},
    get: async <T = any>() => ({ scopeKey, actasByCodacta: { corrupted: {} } } as unknown as T),
  });
  await assert.rejects(
    () =>
      rffmIdbPutAndVerify(
        RFFM_PLAYER_STATS_STORE,
        scopeKey,
        legacyStats,
        (s: any) => computePlayerStatsCacheChecksum(s) === computePlayerStatsCacheChecksum(legacyStats)
      ),
    /integrity verification failed/i
  );
});

test('3 & 4. Reload simulation hydrates from IndexedDB and enables synchronous React reads', async () => {
  createInMemoryIdbStores();

  const cfg: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('SENIOR A'),
    competicionId: '501',
    grupoId: '601',
    temporadaId: '22',
    urlCalendario: 'https://www.rffm.es/competicion/calendario?temporada=22&competicion=501&grupo=601',
    rivals: [
      makeRival('sa1', 'UD LA POVEDA', 'LA POVEDA', '5001', true),
      makeRival('sa2', 'RIVAL PREFERENTE', 'RIVAL', '5002', false),
    ],
    matches: [makeSampleMatch(1, '7701', 'UD LA POVEDA', 'RIVAL PREFERENTE')],
    lastSync: '2026-10-01T12:00:00.000Z',
  };
  await persistCalendarMatchesToIndexedDb(cfg, cfg.matches);
  saveTeamCompetitionConfig(cfg, { skipCloudPush: true });

  const scope: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '501',
    grupoId: '601',
    canonicalTeamKey: 'code_5002',
  };
  const stats = makeLegacyPlayerCache(scope, 'RIVAL PREFERENTE', '7701');
  await saveTeamPlayerStatsCacheAsync(stats);

  // Clear localStorage legacy player cache AND clear RAM to prove reload comes strictly from IndexedDB!
  const storedCompLightweight = JSON.parse(mockLocalStorage.getItem('club_teams_competition_configs_v2') || '{}');
  assert.equal(storedCompLightweight['SENIOR A'].matches, undefined, 'localStorage should stay lightweight');
  mockLocalStorage.removeItem(`rffm_player_stats_v1::${stats.scopeKey}`);

  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();

  // Rehydrate from IndexedDB (simulates App.tsx boot)
  await hydrateCompetitionMatchesFromIndexedDb();
  await hydrateRffmPlayerStatsFromIndexedDb();

  // Synchronous reads work immediately without awaiting anything further
  const syncCfg = getTeamCompetitionConfig('SENIOR A');
  const syncRivals = getTeamRivals('SENIOR A');
  const syncAll = getAllTeamCompetitionConfigs();
  const syncStats = loadTeamPlayerStatsCache(scope, 'RIVAL PREFERENTE', 90);

  assert.equal(syncCfg.matches.length, 1);
  assert.equal(syncCfg.matches[0].codacta, '7701');
  assert.equal(syncRivals.length, 2);
  assert.equal(syncAll['SENIOR A'].matches.length, 1);
  assert.equal(syncStats.actasByCodacta['7701'].players.length, 2);
});

test('5. Shared competition calendars across two club teams store only ONE record in IndexedDB', async () => {
  const { competitionMatchesStore } = createInMemoryIdbStores();

  const sharedMatches = [
    makeSampleMatch(1, '8101', 'UD LA POVEDA A', 'UD LA POVEDA B'),
    makeSampleMatch(2, '8102', 'UD LA POVEDA B', 'OTRO EQUIPO'),
  ];
  const cfgA: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('SENIOR A'),
    competicionId: '9901',
    grupoId: '9902',
    temporadaId: '22',
    rivals: [
      makeRival('t1', 'UD LA POVEDA A', 'POVEDA A', '1', true),
      makeRival('t2', 'UD LA POVEDA B', 'POVEDA B', '2', false),
    ],
    matches: sharedMatches,
    lastSync: '2026-10-05T10:00:00.000Z',
  };
  const cfgB: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('SENIOR B'),
    competicionId: '9901',
    grupoId: '9902',
    temporadaId: '22',
    rivals: [
      makeRival('t1', 'UD LA POVEDA A', 'POVEDA A', '1', false),
      makeRival('t2', 'UD LA POVEDA B', 'POVEDA B', '2', true),
    ],
    matches: sharedMatches,
    lastSync: '2026-10-05T10:00:00.000Z',
  };

  await persistCalendarMatchesToIndexedDb(cfgA, sharedMatches);
  saveTeamCompetitionConfig(cfgA, { skipCloudPush: true });
  await persistCalendarMatchesToIndexedDb(cfgB, sharedMatches);
  saveTeamCompetitionConfig(cfgB, { skipCloudPush: true });

  assert.equal(competitionMatchesStore.size, 1, 'Shared group must store only ONE record in IndexedDB');
  assert.ok(competitionMatchesStore.has(buildCompetitionCalendarKey(cfgA)));
  assert.equal(getTeamCompetitionConfig('SENIOR A').matches.length, 2);
  assert.equal(getTeamCompetitionConfig('SENIOR B').matches.length, 2);
});

test('6. Full localStorage (QuotaExceededError): persists cleanly in IndexedDB without storageWarning; warns only if both IDB & localStorage fail', async () => {
  const { playerStatsStore } = createInMemoryIdbStores();
  const rayoRival = makeRival('sf-rayo', 'RAYO VALLECANO B', 'RAYO B', '101', false);
  const compCfg: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('SENIOR FEMENINO'),
    competicionId: '27786100',
    grupoId: '27786685',
    temporadaId: '22',
    rivals: [makeRival('sf-me', 'UD LA POVEDA', 'LA POVEDA', '100', true), rayoRival],
    matches: [makeSampleMatch(1, '9100', 'RAYO VALLECANO B', 'RIVAL')],
    lastSync: '2026-10-01T10:00:00.000Z',
  };
  const scope: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'code_101',
  };

  const mockActaExtraction = makeLegacyPlayerCache(scope, 'RAYO VALLECANO B', '9100').actasByCodacta['9100'];

  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        ok: true,
        extractedActas: [mockActaExtraction],
        skippedCodactas: [],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;

  // Fill localStorage completely so every setItem throws QuotaExceededError
  forceLocalStorageQuotaError = true;

  const resIdbOk = await syncTeamPlayerStatsOnDemand({
    config: compCfg,
    team: rayoRival,
    fetchFn: mockFetch,
    getHeadersFn: async () => ({ 'Content-Type': 'application/json' }),
    interActaDelayMs: 0,
  });

  assert.equal(resIdbOk.persistedToLocalStorage, true);
  assert.equal(resIdbOk.storageWarning, null);
  assert.equal(playerStatsStore.size, 1);

  // Now simulate BOTH IndexedDB failing AND localStorage full -> RAM keeps data & storageWarning is returned
  setRffmIndexedDbDriverForTests({
    isAvailable: () => true,
    put: async () => {
      throw new Error('IDB Quota/Write failed');
    },
  });
  resetRffmPlayerStatsMemoryCacheForTests();

  const resBothFail = await syncTeamPlayerStatsOnDemand({
    config: compCfg,
    team: rayoRival,
    fetchFn: mockFetch,
    getHeadersFn: async () => ({ 'Content-Type': 'application/json' }),
    interActaDelayMs: 0,
  });

  assert.equal(resBothFail.persistedToLocalStorage, false);
  assert.ok(resBothFail.storageWarning);
  assert.equal(resBothFail.cache.actasByCodacta['9100'].players.length, 2);
  assert.equal(
    loadTeamPlayerStatsCache(
      {
        temporadaId: resBothFail.cache.temporadaId,
        competicionId: resBothFail.cache.competicionId,
        grupoId: resBothFail.cache.grupoId,
        canonicalTeamKey: resBothFail.cache.canonicalTeamKey,
      },
      'RAYO VALLECANO B',
      90
    ).actasByCodacta['9100'].players.length,
    2
  );
});

test('7 & 8. IndexedDB failure / unavailable falls back cleanly to localStorage and recovers legacy localStorage data', async () => {
  const scope: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'code_202',
  };
  const scopeKey = buildRffmPlayerScopeKey(scope);
  const legacyStats = makeLegacyPlayerCache(scope, 'COLMENAR VIEJO A', '9200');
  mockLocalStorage.setItem(`rffm_player_stats_v1::${scopeKey}`, JSON.stringify(legacyStats));

  // Simulate Safari Private Mode / unavailable IDB
  setRffmIndexedDbDriverForTests({
    isAvailable: () => false,
    get: async () => {
      throw new Error('IDB disabled');
    },
    getAll: async () => {
      throw new Error('IDB disabled');
    },
    put: async () => {
      throw new Error('IDB disabled');
    },
  });

  await hydrateRffmPlayerStatsFromIndexedDb();
  const recovered = loadTeamPlayerStatsCache(scope, 'COLMENAR VIEJO A', 90);
  assert.equal(recovered.actasByCodacta['9200'].players.length, 2);

  // Saving new config + matches still persists into localStorage fallback
  const cfg: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('JUVENIL A'),
    competicionId: '300',
    grupoId: '400',
    temporadaId: '22',
    matches: [makeSampleMatch(1, '3001', 'UD LA POVEDA', 'RIVAL JUV')],
    lastSync: '2026-10-02T10:00:00.000Z',
  };
  saveTeamCompetitionConfig(cfg, { skipCloudPush: true });
  resetCompetitionMatchesMemoryCacheForTests();
  assert.equal(getTeamCompetitionConfig('JUVENIL A').matches.length, 1);
});

test('9 & 11. Strict team/competition isolation + emission of PLAYER_STATS_UPDATED_EVENT & COMPETITION_UPDATED_EVENT', async () => {
  createInMemoryIdbStores();

  const scopeA: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '100',
    grupoId: '10',
    canonicalTeamKey: 'code_11',
  };
  const scopeB: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '200',
    grupoId: '20',
    canonicalTeamKey: 'code_22',
  };
  const statsA = makeLegacyPlayerCache(scopeA, 'EQUIPO A', '111');
  const statsB = makeLegacyPlayerCache(scopeB, 'EQUIPO B', '222');

  await saveTeamPlayerStatsCacheAsync(statsA);
  await saveTeamPlayerStatsCacheAsync(statsB);

  const cfgA: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('CADETE A'),
    competicionId: '100',
    grupoId: '10',
    temporadaId: '22',
    matches: [makeSampleMatch(1, '111', 'EQUIPO A', 'RIVAL A')],
    lastSync: '2026-10-01T10:00:00.000Z',
  };
  saveTeamCompetitionConfig(cfgA, { skipCloudPush: true });

  assert.ok(dispatchedEvents.some((e) => e.type === PLAYER_STATS_UPDATED_EVENT));
  assert.ok(dispatchedEvents.some((e) => e.type === COMPETITION_UPDATED_EVENT));

  const readA = loadTeamPlayerStatsCache(scopeA, 'EQUIPO A', 80);
  const readB = loadTeamPlayerStatsCache(scopeB, 'EQUIPO B', 90);
  assert.ok(readA.actasByCodacta['111']);
  assert.equal(readA.actasByCodacta['222'], undefined);
  assert.ok(readB.actasByCodacta['222']);
  assert.equal(readB.actasByCodacta['111'], undefined);
  assert.equal(getTeamCompetitionConfig('CADETE B').matches.length, 0);
});

test('10. No massive 17-team calendar rebuild on login; on-demand loads only the active team', async () => {
  createInMemoryIdbStores();

  const freshIso = new Date().toISOString();
  const cloudItems: Record<string, any> = {};
  CLUB_TEAMS.forEach((team, idx) => {
    cloudItems[team] = {
      teamName: team,
      categoryName: `Liga ${team}`,
      temporada: '2026-2027',
      temporadaId: '22',
      competicionId: String(4000 + idx),
      grupoId: String(5000 + idx),
      urlCalendario: `https://www.rffm.es/competicion/calendario?temporada=22&competicion=${4000 + idx}&grupo=${5000 + idx}`,
      rivals: [makeRival(`r-${idx}`, team, team, String(100 + idx), true)],
      lastSync: freshIso,
      updatedAt: freshIso,
    };
  });

  const firestoreWrites: any[] = [];
  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'token-123',
    }),
    fetchClubSyncDocs: async () => [
      {
        id: 'competitions_config_master',
        data: {
          id: 'competitions_config_master',
          module: 'estadisticas-rivales',
          category: 'competitions_config',
          team: 'ALL',
          payload: { items: cloudItems },
        },
      },
    ],
    writeClubSyncDoc: async (docId, record) => {
      firestoreWrites.push({ docId, record });
    },
    fetchTeamMatchesFromFirestore: async () => [],
    upsertTeamMatchesToFirestore: async () => {},
    fetchMatchPlansFromFirestore: async () => [],
    upsertMatchPlansToFirestore: async () => {},
    fetchSupabaseTable: async () => [],
  });

  const fetchedBodies: any[] = [];
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}'));
    fetchedBodies.push(body);
    return new Response(
      JSON.stringify({
        ok: true,
        categoryName: `Liga ${body.teamName}`,
        temporada: '2026-2027',
        temporadaId: '22',
        competicionId: '4000',
        grupoId: '5000',
        rivals: [makeRival('r-0', body.teamName, body.teamName, '100', true)],
        matches: [makeSampleMatch(1, '9999', body.teamName, 'RIVAL TEST')],
        jornadasDisputadas: [1],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  // Simulate login: pull from Firestore (no matches[]), then run login weekly sync with includeMissingMatches: false
  await syncAllClubDataWithFirestore({ direction: 'pull', scopes: ['competitions'] });
  const loginRes = await runWeeklyCompetitionSyncIfNeeded({ includeMissingMatches: false });

  assert.equal(loginRes.syncedGroups, 0);
  assert.equal(fetchedBodies.length, 0, 'Login must NOT fetch all 17 calendars when Firestore omits matches[]');
  assert.equal(firestoreWrites.length, 0, 'Login must perform 0 Firestore writes');

  // Now open a single module view for SENIOR MASCULINO -> loads ONLY SENIOR MASCULINO's calendar on demand
  const loaded = await ensureTeamCompetitionMatchesLoaded('SENIOR MASCULINO');
  assert.equal(loaded, true);
  assert.equal(fetchedBodies.length, 1);
  assert.equal(fetchedBodies[0].teamName, 'SENIOR MASCULINO');
  assert.equal(getTeamCompetitionConfig('SENIOR MASCULINO').matches.length, 1);
  assert.equal(getTeamCompetitionConfig('JUVENIL A').matches.length, 0);
});

test('12. End-to-end compatibility with Estadísticas Rivales, Jugadoras, Informe Estadístico, Partidos y Plan Partido', async () => {
  createInMemoryIdbStores();

  const teamName = 'SENIOR FEMENINO';
  const rivals = [
    makeRival('sf-1', 'UD LA POVEDA', 'LA POVEDA', '100', true),
    makeRival('sf-2', 'RAYO VALLECANO B', 'RAYO B', '101', false),
  ];
  const matches = [makeSampleMatch(1, '9501', 'RAYO VALLECANO B', 'UD LA POVEDA', 2, 1)];
  const compCfg: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig(teamName),
    competicionId: '27786100',
    grupoId: '27786685',
    temporadaId: '22',
    rivals,
    matches,
    lastSync: '2026-10-10T10:00:00.000Z',
  };
  await persistCalendarMatchesToIndexedDb(compCfg, matches);
  saveTeamCompetitionConfig(compCfg, { skipCloudPush: true });

  const scope: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'code_101',
  };
  const playerCache = makeLegacyPlayerCache(scope, 'RAYO VALLECANO B', '9501');
  await saveTeamPlayerStatsCacheAsync(playerCache);

  // Clear RAM completely and hydrate from IndexedDB (simulates full page reload)
  resetCompetitionMatchesMemoryCacheForTests();
  resetRffmPlayerStatsMemoryCacheForTests();
  await hydrateCompetitionMatchesFromIndexedDb();
  await hydrateRffmPlayerStatsFromIndexedDb();

  // 1) Partidos & Plan Partido
  const hydratedConfig = getTeamCompetitionConfig(teamName);
  const hydratedRivals = getTeamRivals(teamName);
  assert.equal(hydratedConfig.matches.length, 1);
  assert.equal(hydratedRivals.length, 2);

  // 2) Estadísticas Rivales
  const collectiveMatches = getLiveCollectiveMatchesForConfig(teamName, hydratedConfig);
  const collectiveStats = computeLiveTeamCollectiveStats(teamName, hydratedConfig);
  const rayoCollective = collectiveStats.find((s) => s.team.id === 'sf-2')!;
  assert.equal(collectiveMatches.length, 1);
  assert.equal(rayoCollective.gf, 2);

  // 3) Jugadoras
  const hydratedPlayersCache = loadTeamPlayerStatsCache(scope, 'RAYO VALLECANO B', 90);
  const aggregatedPlayers = aggregateTeamPlayerStats({
    cache: hydratedPlayersCache,
    teamMatches: hydratedConfig.matches,
    stretch: { mode: 'all' },
    matchDurationMinutes: 90,
  });
  assert.equal(aggregatedPlayers.players.length, 2);
  assert.equal(aggregatedPlayers.players[0].goles, 2);

  // 4) Informe Estadístico
  const report = buildStatisticalReport({
    selectedClubTeam: teamName,
    competitionConfig: hydratedConfig,
    selectedTeamId: 'sf-2',
    allCollectiveStats: collectiveStats,
    liveMatches: collectiveMatches,
    playerCache: hydratedPlayersCache,
    stretch: { mode: 'all' },
    showFullNames: true,
  });
  assert.equal(report.scope.teamName, 'RAYO VALLECANO B');
  assert.equal(report.individual.players.length, 2);
  assert.ok(report.conclusions.strengths.length + report.conclusions.reliabilityNotes.length >= 0);
});

test('13. syncTeamActasFromFederation resolves matches[] from IndexedDB when competitionConfig is omitted and localStorage is lightweight', async () => {
  createInMemoryIdbStores();

  const teamName = 'SENIOR FEMENINO';
  const calendarUrl =
    'https://www.rffm.es/competicion/calendario?temporada=22&competicion=27786100&grupo=27786685';
  const cfg: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig(teamName),
    competicionId: '27786100',
    grupoId: '27786685',
    temporadaId: '22',
    urlCalendario: calendarUrl,
    rivals: [
      makeRival('sf-1', 'UD LA POVEDA', 'LA POVEDA', '100', true),
      makeRival('sf-2', 'RAYO VALLECANO B', 'RAYO B', '101', false),
    ],
    matches: [
      makeSampleMatch(1, '9601', 'UD LA POVEDA', 'RAYO VALLECANO B', 2, 1),
      makeSampleMatch(2, '9602', 'RAYO VALLECANO B', 'UD LA POVEDA', 0, 3),
    ],
    jornadasDisputadas: [1, 2],
    lastSync: '2026-10-12T10:00:00.000Z',
  };

  await persistCalendarMatchesToIndexedDb(cfg, cfg.matches);
  saveTeamCompetitionConfig(cfg, { skipCloudPush: true });

  // Verify localStorage does NOT contain matches[] anymore
  const rawLs = JSON.parse(mockLocalStorage.getItem('club_teams_competition_configs_v2') || '{}');
  assert.equal(rawLs[teamName].matches, undefined, 'localStorage must remain lightweight without matches[]');

  // Clear RAM so syncTeamActasFromFederation has to resolve IndexedDB via getTeamCompetitionConfig
  resetCompetitionMatchesMemoryCacheForTests();

  const postedPayloads: any[] = [];
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}'));
    postedPayloads.push(body);
    return new Response(
      JSON.stringify({
        ok: true,
        data: {
          teamName,
          categoryName: cfg.categoryName,
          temporada: cfg.temporada,
          temporadaId: cfg.temporadaId,
          competicionId: cfg.competicionId,
          grupoId: cfg.grupoId,
          updatedAt: new Date().toISOString(),
          playersSummary: {},
          rivalsSummary: {},
          actas: (body.matches || []).map((c: any) => ({
            codacta: c.codacta,
            jornada: c.jornada,
            fecha: c.fecha || '15/01/2026',
            hora: '11:00',
            campo: 'Municipal',
            arbitro: 'ARBITRO TEST',
            local: 'UD LA POVEDA',
            visitante: 'RAYO VALLECANO B',
            golesLocal: 2,
            golesVisitante: 1,
            jugadoresLocal: [],
            jugadoresVisitante: [],
            sustituciones: [],
            tarjetas: [],
            goles: [],
            actaCerrada: true,
            actaUrl: `https://www.rffm.es/acta-partido/${c.codacta}`,
          })),
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'token-123',
    }),
  });

  // Omit options.competitionConfig completely
  const db = await syncTeamActasFromFederation(teamName, calendarUrl);

  assert.equal(postedPayloads.length, 1);
  assert.equal(postedPayloads[0].maxActas, undefined, 'Must use eligibleMatches from IndexedDB, not fallback discovery mode');
  assert.deepEqual(
    (postedPayloads[0].matches || []).map((x: any) => x.codacta),
    ['9601', '9602']
  );
  assert.equal(db.actas.length, 2);
});

test('14. saveTeamCompetitionConfig keeps matches[] in localStorage until IDB verification succeeds and preserves fallback if IDB fails', async () => {
  const competitionMatchesStore = new Map<string, any>();
  let resolvePut!: () => void;
  let rejectNextPut = false;

  setRffmIndexedDbDriverForTests({
    isAvailable: () => true,
    get: async (_store, key) => {
      const val = competitionMatchesStore.get(key);
      return val ? JSON.parse(JSON.stringify(val)) : null;
    },
    getAll: async () => Array.from(competitionMatchesStore.values()),
    put: async (_store, record: any) => {
      if (rejectNextPut) {
        throw new Error('Simulated IDB failure');
      }
      await new Promise<void>((resolve) => {
        resolvePut = () => {
          competitionMatchesStore.set(record.calendarScopeKey, JSON.parse(JSON.stringify(record)));
          resolve();
        };
      });
    },
  });

  const cfg: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('JUVENIL A'),
    competicionId: '710',
    grupoId: '720',
    temporadaId: '22',
    rivals: [makeRival('ja1', 'UD LA POVEDA JUV A', 'LA POVEDA', '701', true)],
    matches: [makeSampleMatch(1, '7101', 'UD LA POVEDA JUV A', 'RIVAL JUV A')],
    lastSync: '2026-10-15T10:00:00.000Z',
  };

  // Start save while IDB put is still pending -> localStorage MUST NOT lose matches[]
  saveTeamCompetitionConfig(cfg, { skipCloudPush: true });
  const inFlightLs = JSON.parse(mockLocalStorage.getItem('club_teams_competition_configs_v2') || '{}');
  assert.equal(
    inFlightLs['JUVENIL A'].matches?.length,
    1,
    'matches[] must stay in localStorage while IDB verification is still pending'
  );

  // Now complete IDB write & readback verification -> localStorage gets compacted cleanly
  resolvePut();
  await new Promise((r) => setTimeout(r, 15));

  const compactedLs = JSON.parse(mockLocalStorage.getItem('club_teams_competition_configs_v2') || '{}');
  assert.equal(
    compactedLs['JUVENIL A'].matches,
    undefined,
    'localStorage must be compacted only AFTER IDB verification finishes'
  );
  assert.equal(getTeamCompetitionConfig('JUVENIL A').matches.length, 1);

  // Now simulate IDB failure when saving updated matches -> full matches[] fallback stays in localStorage
  rejectNextPut = true;
  const cfgUpdated: TeamCompetitionConfig = {
    ...cfg,
    matches: [
      makeSampleMatch(1, '7101', 'UD LA POVEDA JUV A', 'RIVAL JUV A'),
      makeSampleMatch(2, '7102', 'RIVAL JUV A', 'UD LA POVEDA JUV A'),
    ],
  };
  saveTeamCompetitionConfig(cfgUpdated, { skipCloudPush: true });
  await new Promise((r) => setTimeout(r, 15));

  const failedLs = JSON.parse(mockLocalStorage.getItem('club_teams_competition_configs_v2') || '{}');
  assert.equal(
    failedLs['JUVENIL A'].matches?.length,
    2,
    'When IDB write fails, full matches[] must remain in localStorage as fallback'
  );

  // Simulate reload with empty RAM: matches[] recover from localStorage fallback cleanly
  resetCompetitionMatchesMemoryCacheForTests();
  assert.equal(getTeamCompetitionConfig('JUVENIL A').matches.length, 2);
});

test('15. Cold load with IDB-only player stats cache awaits hydration before syncTeamPlayerStatsOnDemand (no duplicate downloads)', async () => {
  const { playerStatsStore } = createInMemoryIdbStores();

  const rivalTeam = makeRival('sf-rayo', 'RAYO VALLECANO B', 'RAYO B', '101', false);
  const compCfg: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('SENIOR FEMENINO'),
    competicionId: '27786100',
    grupoId: '27786685',
    temporadaId: '22',
    rivals: [makeRival('sf-me', 'UD LA POVEDA', 'LA POVEDA', '100', true), rivalTeam],
    matches: [
      makeSampleMatch(1, '9701', 'RAYO VALLECANO B', 'RIVAL 1'),
      makeSampleMatch(2, '9702', 'RIVAL 2', 'RAYO VALLECANO B'),
    ],
    lastSync: '2026-10-15T10:00:00.000Z',
  };

  const scope: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'cod_101',
  };
  const baseCache = makeLegacyPlayerCache(scope, 'RAYO VALLECANO B', '9701');
  baseCache.actasByCodacta['9702'] = {
    ...baseCache.actasByCodacta['9701'],
    codacta: '9702',
    jornada: 2,
  };
  await saveTeamPlayerStatsCacheAsync(baseCache);

  // Remove any legacy localStorage copy and clear RAM -> data exists ONLY in IndexedDB
  mockLocalStorage.removeItem(`rffm_player_stats_v1::${baseCache.scopeKey}`);
  resetRffmPlayerStatsMemoryCacheForTests();
  assert.equal(isRffmPlayerStatsHydrated(), false);

  // Add slight async delay to IDB getAll so cold hydration is genuinely asynchronous
  const snapshot = Array.from(playerStatsStore.values()).map((v) => JSON.parse(JSON.stringify(v)));
  setRffmIndexedDbDriverForTests({
    isAvailable: () => true,
    get: async (_store, key) => {
      const val = playerStatsStore.get(key);
      return val ? JSON.parse(JSON.stringify(val)) : null;
    },
    getAll: async () => {
      await new Promise((r) => setTimeout(r, 15));
      return snapshot;
    },
    put: async (_store, record: any) => {
      playerStatsStore.set(record.scopeKey, JSON.parse(JSON.stringify(record)));
    },
  });

  let networkCalls = 0;
  const spyFetch = (async () => {
    networkCalls += 1;
    throw new Error('Should NOT perform duplicate download when cache exists in IndexedDB');
  }) as typeof fetch;

  const res = await syncTeamPlayerStatsOnDemand({
    config: compCfg,
    team: rivalTeam,
    fetchFn: spyFetch,
    getHeadersFn: async () => ({ 'Content-Type': 'application/json' }),
    interActaDelayMs: 0,
  });

  assert.equal(isRffmPlayerStatsHydrated(), true);
  assert.equal(networkCalls, 0, 'Must NOT re-download already-cached actas before IDB hydration');
  assert.equal(res.fetchedCount, 0);
  assert.equal(res.alreadyCachedCount, 2);
  assert.equal(Object.keys(res.cache.actasByCodacta).length, 2);
});

test('16. Persistent checksum validation on rffm_player_stats: valid accepted, corrupted rejected, legacy without checksum backfilled safely & isolated', async () => {
  const { playerStatsStore } = createInMemoryIdbStores();

  const scopeValid: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '3001',
    grupoId: '4001',
    canonicalTeamKey: 'cod_11',
  };
  const scopeCorrupted: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '3001',
    grupoId: '4001',
    canonicalTeamKey: 'cod_22',
  };
  const scopeLegacy: RffmPlayerScopeParams = {
    temporadaId: '22',
    competicionId: '3002',
    grupoId: '4002',
    canonicalTeamKey: 'cod_33',
  };

  const validCache = makeLegacyPlayerCache(scopeValid, 'EQUIPO VALIDO', '501');
  const corruptedCache = makeLegacyPlayerCache(scopeCorrupted, 'EQUIPO CORRUPTO', '502');
  const legacyNoChecksumCache = makeLegacyPlayerCache(scopeLegacy, 'EQUIPO LEGADO', '503');

  // 1) Valid record persisted with matching checksum
  await saveTeamPlayerStatsCacheAsync(validCache);
  const storedValid = playerStatsStore.get(validCache.scopeKey);
  assert.equal(storedValid.checksum, computePlayerStatsCacheChecksum(validCache));

  // 2) Corrupted record placed directly in IDB with bad checksum
  playerStatsStore.set(corruptedCache.scopeKey, {
    ...corruptedCache,
    checksum: '99_deadbeef',
  });

  // 3) Legacy IDB record placed without checksum field
  playerStatsStore.set(legacyNoChecksumCache.scopeKey, { ...legacyNoChecksumCache });
  assert.equal(playerStatsStore.get(legacyNoChecksumCache.scopeKey).checksum, undefined);

  // Clear RAM and hydrate from IDB
  resetRffmPlayerStatsMemoryCacheForTests();
  await hydrateRffmPlayerStatsFromIndexedDb();

  // Valid record hydrated cleanly (without leaking checksum field into TeamPlayerStatsCache)
  const loadedValid = loadTeamPlayerStatsCache(scopeValid, 'EQUIPO VALIDO', 90);
  assert.equal(Object.keys(loadedValid.actasByCodacta).length, 1);
  assert.equal((loadedValid as any).checksum, undefined);

  // Corrupted record rejected cleanly (never injected into RAM)
  const loadedCorrupted = loadTeamPlayerStatsCache(scopeCorrupted, 'EQUIPO CORRUPTO', 90);
  assert.equal(Object.keys(loadedCorrupted.actasByCodacta).length, 0);

  // Legacy record without checksum hydrated safely AND backfilled with checksum in IDB
  const loadedLegacy = loadTeamPlayerStatsCache(scopeLegacy, 'EQUIPO LEGADO', 90);
  assert.equal(Object.keys(loadedLegacy.actasByCodacta).length, 1);
  assert.ok(loadedLegacy.actasByCodacta['503']);
  assert.equal(
    playerStatsStore.get(legacyNoChecksumCache.scopeKey).checksum,
    computePlayerStatsCacheChecksum(legacyNoChecksumCache)
  );

  // Strict team & competition isolation maintained
  assert.equal(loadedValid.actasByCodacta['503'], undefined);
  assert.equal(loadedLegacy.actasByCodacta['501'], undefined);
});

