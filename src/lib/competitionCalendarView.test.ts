import { afterEach, beforeEach, test } from 'node:test';
import * as assert from 'node:assert/strict';

const memoryLocalStore = new Map<string, string>();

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
    memoryLocalStore.set(key, String(value));
  },
};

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
    dispatchEvent() {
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
  setRffmIndexedDbDriverForTests,
} from './fileStorage';
import {
  getTeamCompetitionConfig,
  hydrateCompetitionMatchesFromIndexedDb,
  persistCalendarMatchesToIndexedDb,
  resetCompetitionMatchesMemoryCacheForTests,
  saveTeamCompetitionConfig,
} from './teamCompetitions';
import { ensureTeamCompetitionMatchesLoaded } from './rffmPlayerStatsStore';
import {
  ADMIN_EMAIL,
  resetClubSyncRuntimeStateForTests,
  setClubSyncDriverForTests,
} from './clubAccessAndSync';
import {
  computeLiveTeamCollectiveStats,
  getLiveCollectiveMatchesForConfig,
} from './liveRivalStats';
import { buildCompetitionCalendarViewModel } from './competitionCalendarView';
import { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import { RivalTeam } from '@/types/rivals';

const originalFetch = globalThis.fetch;

function setupInMemoryIdb() {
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

function makeRival(
  id: string,
  name: string,
  shortName: string,
  codequipo: string,
  isMyTeam: boolean
): RivalTeam {
  return { id, name, shortName, codequipo, crestUrl: '', isMyTeam };
}

beforeEach(() => {
  memoryLocalStore.clear();
  globalThis.fetch = originalFetch;
  resetRffmIndexedDbConnectionForTests();
  resetCompetitionMatchesMemoryCacheForTests();
  resetClubSyncRuntimeStateForTests();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetRffmIndexedDbConnectionForTests();
  resetCompetitionMatchesMemoryCacheForTests();
  resetClubSyncRuntimeStateForTests();
});

test('SENIOR FEMENINO (22 / 27786100 / 27786685) reads calendar strictly from IndexedDB competition_matches with 0 downloads and 0 Firestore writes', async () => {
  const { competitionMatchesStore } = setupInMemoryIdb();

  const rivals: RivalTeam[] = [
    makeRival('sf-afe', 'S.A.D. FUNDACION ESCUELA DE FUTBOL AFE', 'Fundación AFE', '100', false),
    makeRival('sf-rayo', "RAYO VALLECANO DE MADRID 'B'", 'Rayo Vallecano B', '101', false),
    makeRival('sf-getafe', "GETAFE C.F. 'B'", 'Getafe B', '102', false),
    makeRival('sf-leganes', "C.D. LEGANES 'B'", 'Leganés B', '103', false),
  ];

  // Deliberately unsorted input order to validate chronological sorting
  const matches: MatchActaRecord[] = [
    {
      jornada: 3,
      fecha: '20/12/2026',
      hora: '12:00',
      campo: 'Anexo Santo Domingo',
      local: "GETAFE C.F. 'B'",
      visitante: 'S.A.D. FUNDACION ESCUELA DE FUTBOL AFE',
      golesLocal: '',
      golesVisitante: '',
      disputado: false,
      codacta: '',
      actaUrl: '',
      estado: '1',
    },
    {
      jornada: 1,
      fecha: '06/12/2026',
      hora: '11:30',
      campo: 'Instalaciones AFE',
      local: 'S.A.D. FUNDACION ESCUELA DE FUTBOL AFE',
      visitante: "RAYO VALLECANO DE MADRID 'B'",
      golesLocal: '3',
      golesVisitante: '1',
      disputado: true,
      codacta: '5688511',
      actaUrl: 'https://www.rffm.es/acta-partido/5688511',
      estado: '1',
    },
    {
      jornada: 1,
      fecha: '06/12/2026',
      hora: '10:00',
      campo: 'Ciudad Deportiva',
      local: "GETAFE C.F. 'B'",
      visitante: "C.D. LEGANES 'B'",
      golesLocal: '2',
      golesVisitante: '2',
      disputado: true,
      codacta: '5688512',
      actaUrl: 'https://www.rffm.es/acta-partido/5688512',
      estado: '1',
    },
    {
      jornada: 2,
      fecha: '13/12/2026',
      hora: '16:00',
      campo: 'Butarque Anexo',
      local: "C.D. LEGANES 'B'",
      visitante: 'S.A.D. FUNDACION ESCUELA DE FUTBOL AFE',
      golesLocal: '',
      golesVisitante: '',
      disputado: false,
      codacta: '',
      actaUrl: '',
      estado: 'Suspendido',
    },
    {
      jornada: 2,
      fecha: '13/12/2026',
      hora: '11:00',
      campo: 'Ciudad Deportiva Rayo',
      local: "RAYO VALLECANO DE MADRID 'B'",
      visitante: "GETAFE C.F. 'B'",
      golesLocal: '',
      golesVisitante: '',
      disputado: true,
      codacta: '',
      actaUrl: '',
      estado: '1',
    },
  ];

  const seniorConfig: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('SENIOR FEMENINO'),
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    rivals,
    matches,
    jornadasDisputadas: [1, 2],
    lastSync: '2026-12-14T10:00:00.000Z',
  };

  await persistCalendarMatchesToIndexedDb(seniorConfig, matches);
  saveTeamCompetitionConfig(seniorConfig, { skipCloudPush: true });

  assert.ok(competitionMatchesStore.has('t22::c27786100::g27786685'));

  let networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls += 1;
    throw new Error('Must NOT download calendar when already stored in IndexedDB competition_matches');
  }) as typeof fetch;

  let firestoreWrites = 0;
  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'token',
    }),
    writeClubSyncDoc: async () => {
      firestoreWrites += 1;
    },
  });

  // Simulate cold reload
  resetCompetitionMatchesMemoryCacheForTests();
  await hydrateCompetitionMatchesFromIndexedDb();
  const loadedFromCache = await ensureTeamCompetitionMatchesLoaded('SENIOR FEMENINO');

  assert.equal(loadedFromCache, true);
  assert.equal(networkCalls, 0);
  assert.equal(firestoreWrites, 0);

  const hydratedSeniorCfg = getTeamCompetitionConfig('SENIOR FEMENINO');
  const view = buildCompetitionCalendarViewModel(
    'SENIOR FEMENINO',
    hydratedSeniorCfg,
    new Date(2026, 11, 15, 12, 0, 0)
  );

  assert.equal(view.temporadaId, '22');
  assert.equal(view.competicionId, '27786100');
  assert.equal(view.grupoId, '27786685');
  assert.equal(view.hasCalendarData, true);
  assert.equal(view.matches.length, 5);
  assert.deepEqual(
    view.jornadas.map((j) => j.jornada),
    [1, 2, 3]
  );

  // Chronological order: J1 10:00 -> J1 11:30 -> J2 11:00 -> J2 16:00 -> J3 12:00
  assert.equal(view.matches[0].jornada, 1);
  assert.equal(view.matches[0].hora, '10:00');
  assert.equal(view.matches[1].jornada, 1);
  assert.equal(view.matches[1].hora, '11:30');
  assert.equal(view.matches[2].jornada, 2);
  assert.equal(view.matches[3].jornada, 2);
  assert.equal(view.matches[4].jornada, 3);

  // Statuses
  assert.equal(view.matches[0].status, 'disputado');
  assert.equal(view.matches[0].resultadoLabel, '2 - 2');
  assert.equal(view.matches[1].status, 'disputado');
  assert.equal(view.matches[1].resultadoLabel, '3 - 1');
  assert.equal(view.matches[2].status, 'sin_acta');
  assert.equal(view.matches[2].statusLabel, 'Sin acta disponible');
  assert.equal(view.matches[3].status, 'suspendido');
  assert.equal(view.matches[3].statusLabel, 'Suspendido');
  assert.equal(view.matches[4].status, 'pendiente');
  assert.equal(view.matches[4].statusLabel, 'Pendiente');

  // Visual identification of SENIOR FEMENINO (even when rivals[].isMyTeam was false)
  assert.equal(view.ourClubMatchesCount, 3);
  assert.equal(view.matches[1].isOurClubMatch, true);
  assert.equal(view.matches[1].isLocalOurClub, true);
  assert.equal(view.matches[1].isVisitanteOurClub, false);
  assert.equal(view.matches[0].isOurClubMatch, false);
  assert.equal(view.matches[3].isOurClubMatch, true);
  assert.equal(view.matches[3].isVisitanteOurClub, true);

  // Consistency with collective standings source
  const liveMatches = getLiveCollectiveMatchesForConfig('SENIOR FEMENINO', hydratedSeniorCfg);
  const collectiveStats = computeLiveTeamCollectiveStats('SENIOR FEMENINO', hydratedSeniorCfg);
  const playedCalendarMatches = view.matches.filter((m) => m.status === 'disputado');
  const playedLiveMatches = liveMatches.filter((m) => m.jugado);

  assert.equal(playedCalendarMatches.length, playedLiveMatches.length);
  for (const calMatch of playedCalendarMatches) {
    const matchedLive = playedLiveMatches.find(
      (lm) =>
        lm.jornada === calMatch.jornada &&
        lm.golesLocal === calMatch.golesLocal &&
        lm.golesVisitante === calMatch.golesVisitante
    );
    assert.ok(matchedLive, `Expected live collective match for J.${calMatch.jornada} (${calMatch.local} vs ${calMatch.visitante})`);
    assert.equal(calMatch.golesLocal, matchedLive.golesLocal);
    assert.equal(calMatch.golesVisitante, matchedLive.golesVisitante);
  }
  const afeRow = collectiveStats.find((s) => s.team.id === 'sf-afe')!;
  assert.equal(afeRow.gf, 3);
  assert.equal(afeRow.gc, 1);
  assert.equal(afeRow.puntos, 3);
});

test('Team/competition isolation and empty-state when a team has no calendar matches stored', async () => {
  setupInMemoryIdb();

  const cadeteCfg = getTeamCompetitionConfig('CADETE A');
  const emptyView = buildCompetitionCalendarViewModel('CADETE A', cadeteCfg);

  assert.equal(emptyView.hasCalendarData, false);
  assert.equal(emptyView.matches.length, 0);
  assert.equal(emptyView.jornadas.length, 0);
});

test('Legacy J14-truncated IndexedDB cache upgrades once to include J15-J30 without Firestore writes or repeat fetches', async () => {
  setupInMemoryIdb();

  const rivals: RivalTeam[] = [
    makeRival('sf-rayo', "S.A.D. FUNDACION RAYO VALLECANO 'B'", 'RAYO B', '24214439', true),
    makeRival('sf-sanse', 'JUVENTUD SANSE', 'SANSE', '526558', false),
    makeRival('sf-hort', "A.D. SPORTING HORTALEZA 'A'", 'HORTALEZA', '301', false),
    makeRival('sf-col', "A.D. COLMENAR VIEJO 'A'", 'COLMENAR', '302', false),
  ];

  const legacyMatches: MatchActaRecord[] = [
    {
      jornada: 14,
      fecha: '20-12-2026',
      hora: '12:00',
      campo: 'DEHESA VIEJA',
      local: 'JUVENTUD SANSE',
      visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
      codEquipoLocal: '526558',
      codEquipoVisitante: '24214439',
      golesLocal: '1',
      golesVisitante: '3',
      disputado: true,
      codacta: '5688838',
      actaUrl: 'https://www.rffm.es/acta-partido/5688838',
      estado: '1',
    },
  ];

  const seniorConfig: TeamCompetitionConfig = {
    ...getTeamCompetitionConfig('SENIOR FEMENINO'),
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    rivals,
    matches: legacyMatches,
    jornadasDisputadas: [14],
    lastSync: new Date().toISOString(),
  };

  await persistCalendarMatchesToIndexedDb(seniorConfig, legacyMatches);
  saveTeamCompetitionConfig(seniorConfig, { skipCloudPush: true });

  const upgradedMatches: MatchActaRecord[] = [
    ...legacyMatches,
    {
      jornada: 15,
      fecha: '10-01-2027',
      hora: '11:00',
      campo: 'CIUDAD DPTVA. FUND. RAYO VALLECANO 4',
      local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
      visitante: 'JUVENTUD SANSE',
      codEquipoLocal: '24214439',
      codEquipoVisitante: '526558',
      golesLocal: '',
      golesVisitante: '',
      disputado: false,
      codacta: '5688845',
      actaUrl: 'https://www.rffm.es/acta-partido/5688845',
      estado: '1',
    },
  ];

  let fetchCount = 0;
  globalThis.fetch = (async () => {
    fetchCount += 1;
    return new Response(
      JSON.stringify({
        ok: true,
        categoryName: seniorConfig.categoryName,
        temporada: seniorConfig.temporada,
        temporadaId: '22',
        competicionId: '27786100',
        grupoId: '27786685',
        rivals,
        matches: upgradedMatches,
        jornadasDisputadas: [14],
        lastSync: seniorConfig.lastSync,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  let firestoreWrites = 0;
  setClubSyncDriverForTests({
    getCurrentUser: () => ({
      uid: 'admin-1',
      email: ADMIN_EMAIL,
      emailVerified: true,
      getIdToken: async () => 'token',
    }),
    writeClubSyncDoc: async () => {
      firestoreWrites += 1;
    },
  });

  resetCompetitionMatchesMemoryCacheForTests();
  await hydrateCompetitionMatchesFromIndexedDb();

  // First call upgrades the truncated cache once
  await ensureTeamCompetitionMatchesLoaded('SENIOR FEMENINO');
  assert.equal(fetchCount, 1);
  assert.equal(firestoreWrites, 0);
  assert.equal(getTeamCompetitionConfig('SENIOR FEMENINO').matches.length, 2);

  // Subsequent calls (even across cold reload) see future match and make 0 requests
  resetCompetitionMatchesMemoryCacheForTests();
  await hydrateCompetitionMatchesFromIndexedDb();
  await ensureTeamCompetitionMatchesLoaded('SENIOR FEMENINO');
  assert.equal(fetchCount, 1);
  assert.equal(firestoreWrites, 0);
});
