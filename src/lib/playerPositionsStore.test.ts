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
  PLAYER_POSITIONS_STORE,
  resetRffmIndexedDbConnectionForTests,
  RFFM_IDB_VERSION,
  RFFM_PLAYER_STATS_STORE,
  setRffmIndexedDbDriverForTests,
} from './fileStorage';
import {
  buildPlayerPositionScopeParams,
  getPlayerAssignedPosition,
  hydratePlayerPositionsFromIndexedDb,
  loadScopedPlayerPositions,
  PLAYER_POSITION_OPTIONS,
  PLAYER_POSITIONS_UPDATED_EVENT,
  PlayerPositionCode,
  resetPlayerPositionsMemoryCacheForTests,
  savePlayerPositionAsync,
} from './playerPositionsStore';
import {
  buildTacticalPitchLayout,
  predictProbableStartingLineup,
} from './probableLineupPredictor';
import { buildStatisticalReport } from './statisticalReportBuilder';
import type { TeamCompetitionConfig } from '../types/competitions';
import type {
  PlayerMatchAppearance,
  TeamActaPlayerExtraction,
  TeamPlayerStatsCache,
} from '../types/rffmPlayerStats';
import type { RivalTeam } from '../types/rivals';

function createInMemoryClubRffmIdb() {
  const playerStatsStore = new Map<string, any>();
  const competitionMatchesStore = new Map<string, any>();
  const playerPositionsStore = new Map<string, any>();

  const getStore = (storeName: string) => {
    if (storeName === RFFM_PLAYER_STATS_STORE) return playerStatsStore;
    if (storeName === COMPETITION_MATCHES_STORE) return competitionMatchesStore;
    if (storeName === PLAYER_POSITIONS_STORE) return playerPositionsStore;
    throw new Error(`Unknown IDB store: ${storeName}`);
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
        storeName === RFFM_PLAYER_STATS_STORE
          ? record.scopeKey
          : storeName === COMPETITION_MATCHES_STORE
            ? record.calendarScopeKey
            : record.positionScopeKey;
      getStore(storeName).set(key, JSON.parse(JSON.stringify(record)));
    },
    delete: async (storeName, key) => {
      getStore(storeName).delete(key);
    },
  });

  return { playerStatsStore, competitionMatchesStore, playerPositionsStore };
}

function makeConfig(overrides?: Partial<TeamCompetitionConfig>): TeamCompetitionConfig {
  const teamA: RivalTeam = {
    id: 't-a',
    codequipo: '501',
    name: 'RIVAL UNO CF',
    shortName: 'Rival Uno',
    crestUrl: '',
    isMyTeam: false,
    position: 1,
    points: 15,
    matchesPlayed: 5,
    won: 5,
    drawn: 0,
    lost: 0,
    goalsFor: 15,
    goalsAgainst: 2,
  };
  const teamB: RivalTeam = {
    id: 't-b',
    codequipo: '502',
    name: 'FUNDACION AFE SENIOR',
    shortName: 'AFE',
    crestUrl: '',
    isMyTeam: true,
    position: 2,
    points: 10,
    matchesPlayed: 5,
    won: 3,
    drawn: 1,
    lost: 1,
    goalsFor: 10,
    goalsAgainst: 5,
  };

  return {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Tercera Federación Femenina - Grupo 7',
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    federationName: 'RFFM',
    urlCalendario: '',
    urlClasificacion: '',
    rivals: [teamA, teamB],
    matches: [
      {
        id: 'm-next',
        jornada: 6,
        fecha: '2026-11-22',
        hora: '12:00',
        campo: 'Municipal',
        local: 'RIVAL UNO CF',
        visitante: 'FUNDACION AFE SENIOR',
        codEquipoLocal: '501',
        codEquipoVisitante: '502',
        golesLocal: '',
        golesVisitante: '',
        codacta: '',
        actaUrl: '',
        disputado: false,
      },
    ],
    jornadasDisputadas: [1, 2, 3, 4, 5],
    updatedAt: '2026-11-15T12:00:00.000Z',
    ...overrides,
  };
}

function makePlayerApp(
  idx: number,
  options?: { dorsal?: string; esPortera?: boolean; titular?: boolean }
): PlayerMatchAppearance {
  const cod = String(7000 + idx);
  return {
    playerKey: `rffm:${cod}`,
    codjugador: cod,
    identitySource: 'codjugador',
    initials: `P. ${idx}.`,
    dorsal: options?.dorsal ?? String(idx),
    authorizedName: `APELLIDO${idx}, NOMBRE${idx}`,
    esPortera: Boolean(options?.esPortera),
    esCapitana: false,
    titular: options?.titular ?? true,
    suplente: !(options?.titular ?? true),
    partidoDisputado: true,
    minutosJugados: 90,
    integrityStatus: 'completo',
    intervals: [{ inMinute: 0, outMinute: 90 }],
    minutoEntrada: null,
    minutoSalida: null,
    goles: 0,
    tarjetasAmarillas: 0,
    doblesAmarillas: 0,
    tarjetasRojas: 0,
  };
}

function makeElevenActasCache(
  config: TeamCompetitionConfig,
  team: RivalTeam,
  overrideDorsalByJornada?: (jornada: number, idx: number) => string
): TeamPlayerStatsCache {
  const actasByCodacta: Record<string, TeamActaPlayerExtraction> = {};
  for (let j = 1; j <= 5; j += 1) {
    const codacta = String(910000 + j);
    const players: PlayerMatchAppearance[] = [];
    for (let idx = 1; idx <= 11; idx += 1) {
      players.push(
        makePlayerApp(idx, {
          dorsal: overrideDorsalByJornada ? overrideDorsalByJornada(j, idx) : String(idx),
          esPortera: idx === 1,
          titular: true,
        })
      );
    }
    actasByCodacta[codacta] = {
      codacta,
      actaUrl: `https://www.rffm.es/acta-partido/${codacta}`,
      jornada: j,
      fecha: `2026-10-${String(j * 5).padStart(2, '0')}`,
      local: team.name,
      visitante: `RIVAL J${j}`,
      targetTeamSide: 'local',
      targetTeamNameInActa: team.name,
      rivalTeamNameInActa: `RIVAL J${j}`,
      golesLocal: 2,
      golesVisitante: 0,
      golesEquipo: 2,
      golesRival: 0,
      actaCerrada: true,
      matchDurationMinutes: 90,
      teamIntegrityStatus: 'completo',
      substitutionsRecordedCount: 0,
      players,
      extractedAt: '2026-11-15T12:00:00.000Z',
    };
  }
  return {
    scopeKey: `t${config.temporadaId}::c${config.competicionId}::g${config.grupoId}::cod_${team.codequipo}`,
    temporadaId: config.temporadaId!,
    competicionId: config.competicionId!,
    grupoId: config.grupoId!,
    canonicalTeamKey: `cod_${team.codequipo}`,
    teamDisplayName: team.name,
    matchDurationMinutes: 90,
    updatedAt: '2026-11-15T12:00:00.000Z',
    actasByCodacta,
  };
}

let idbStores: ReturnType<typeof createInMemoryClubRffmIdb>;

beforeEach(() => {
  memoryLocalStore.clear();
  dispatchedEvents.length = 0;
  resetPlayerPositionsMemoryCacheForTests();
  idbStores = createInMemoryClubRffmIdb();
});

afterEach(() => {
  resetPlayerPositionsMemoryCacheForTests();
  resetRffmIndexedDbConnectionForTests();
});

test('1. Supports all 10 required position codes, assigns, updates, clears, and stays compatible with ClubRffmStorageDB v2', async () => {
  assert.equal(RFFM_IDB_VERSION, 2);
  assert.equal(PLAYER_POSITIONS_STORE, 'player_positions');
  assert.deepEqual(
    PLAYER_POSITION_OPTIONS.map((o) => o.code),
    ['POR', 'DFC', 'LD', 'LI', 'MCD', 'MC', 'MCO', 'ED', 'EI', 'DC']
  );

  const cfg = makeConfig();
  const team = cfg.rivals[0];
  const scope = buildPlayerPositionScopeParams(cfg, team);

  const assignRes = await savePlayerPositionAsync({
    scope,
    teamDisplayName: team.name,
    player: { codjugador: '7002', playerKey: 'rffm:7002' },
    position: 'DFC',
  });
  assert.equal(assignRes.saved, true);
  assert.equal(assignRes.persistedToIndexedDb, true);
  assert.equal(idbStores.playerPositionsStore.size, 1);

  // Modify position
  await savePlayerPositionAsync({
    scope,
    teamDisplayName: team.name,
    player: { codjugador: '7002', playerKey: 'rffm:7002' },
    position: 'MCD',
  });
  assert.equal(
    getPlayerAssignedPosition(loadScopedPlayerPositions(scope), { codjugador: '7002' }),
    'MCD'
  );
  assert.ok(
    dispatchedEvents.some((ev) => ev.type === PLAYER_POSITIONS_UPDATED_EVENT)
  );

  // Clear assignment back to unassigned
  await savePlayerPositionAsync({
    scope,
    teamDisplayName: team.name,
    player: { codjugador: '7002', playerKey: 'rffm:7002' },
    position: null,
  });
  assert.equal(
    getPlayerAssignedPosition(loadScopedPlayerPositions(scope), { codjugador: '7002' }),
    null
  );
});

test('2. Persists across full memory reload and automatically hydrates into new statistical reports', async () => {
  const cfg = makeConfig();
  const team = cfg.rivals[0];
  const scope = buildPlayerPositionScopeParams(cfg, team);
  const cache = makeElevenActasCache(cfg, team);

  await savePlayerPositionAsync({
    scope,
    teamDisplayName: team.name,
    player: { codjugador: '7004', playerKey: 'rffm:7004' },
    position: 'MC',
  });
  await savePlayerPositionAsync({
    scope,
    teamDisplayName: team.name,
    player: { codjugador: '7009', playerKey: 'rffm:7009' },
    position: 'DC',
  });

  // Simulate full browser reload: wipe in-memory cache (IndexedDB store remains intact)
  resetPlayerPositionsMemoryCacheForTests();
  assert.deepEqual(loadScopedPlayerPositions(scope), {});

  // Hydrate from ClubRffmStorageDB -> player_positions
  const hydrated = await hydratePlayerPositionsFromIndexedDb();
  assert.equal(hydrated.hydratedCount, 1);

  // Generate a new statistical report without manually passing positions
  const report = buildStatisticalReport({
    selectedClubTeam: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    selectedTeamId: team.id,
    playerCache: cache,
    showFullNames: true,
  });

  assert.ok(report);
  const p4 = report.probableLineup.starters.find((p) => p.codjugador === '7004');
  const p9 = report.probableLineup.starters.find((p) => p.codjugador === '7009');
  assert.equal(p4?.manualPosition, 'MC');
  assert.equal(p4?.assignedPosition, 'MC');
  assert.equal(p9?.manualPosition, 'DC');
  assert.equal(p9?.assignedPosition, 'DC');
});

test('3. Identifies players permanently by codjugador even when dorsals change across matches', async () => {
  const cfg = makeConfig();
  const team = cfg.rivals[0];
  const scope = buildPlayerPositionScopeParams(cfg, team);

  // Player #7 (codjugador 7007) wears dorsal 7 in J1-J3 and dorsal 22 in J4-J5
  const cache = makeElevenActasCache(cfg, team, (jornada, idx) =>
    idx === 7 ? (jornada <= 3 ? '7' : '22') : String(idx)
  );

  await savePlayerPositionAsync({
    scope,
    teamDisplayName: team.name,
    player: { codjugador: '7007', playerKey: 'rffm:7007' },
    position: 'ED',
  });

  const prediction = predictProbableStartingLineup({
    targetTeam: team,
    competitionConfig: cfg,
    playerCache: cache,
    manualPositionsByCodjugador: loadScopedPlayerPositions(scope),
  });

  const p7 = prediction.starters.find((p) => p.codjugador === '7007');
  assert.ok(p7);
  assert.equal(p7.manualPosition, 'ED');
  assert.equal(p7.assignedPosition, 'ED');
  // Dorsal #7 in 3 matches vs #22 in 2 matches -> dorsalMostFrequent is '7', yet codjugador stayed unified
  assert.equal(p7.titularidadesTotales, 5);
});

test('4. Enforces strict isolation by temporadaId, competicionId, grupoId, and team', async () => {
  const cfg1 = makeConfig({ temporadaId: '22', competicionId: '100', grupoId: '200' });
  const cfgDiffComp = makeConfig({ temporadaId: '22', competicionId: '999', grupoId: '200' });
  const cfgDiffSeason = makeConfig({ temporadaId: '21', competicionId: '100', grupoId: '200' });

  const scopeTeamA = buildPlayerPositionScopeParams(cfg1, cfg1.rivals[0]); // codequipo 501
  const scopeTeamB = buildPlayerPositionScopeParams(cfg1, cfg1.rivals[1]); // codequipo 502
  const scopeDiffComp = buildPlayerPositionScopeParams(cfgDiffComp, cfgDiffComp.rivals[0]);
  const scopeDiffSeason = buildPlayerPositionScopeParams(cfgDiffSeason, cfgDiffSeason.rivals[0]);

  await savePlayerPositionAsync({
    scope: scopeTeamA,
    teamDisplayName: cfg1.rivals[0].name,
    player: { codjugador: '7005', playerKey: 'rffm:7005' },
    position: 'LI',
  });

  assert.equal(
    getPlayerAssignedPosition(loadScopedPlayerPositions(scopeTeamA), { codjugador: '7005' }),
    'LI'
  );
  assert.equal(
    getPlayerAssignedPosition(loadScopedPlayerPositions(scopeTeamB), { codjugador: '7005' }),
    null
  );
  assert.equal(
    getPlayerAssignedPosition(loadScopedPlayerPositions(scopeDiffComp), { codjugador: '7005' }),
    null
  );
  assert.equal(
    getPlayerAssignedPosition(loadScopedPlayerPositions(scopeDiffSeason), { codjugador: '7005' }),
    null
  );
});

test('5. Keeps unassigned players explicitly unassigned and preserves exact statistical probabilities while placing assigned positions coherently on pitch', async () => {
  const cfg = makeConfig();
  const team = cfg.rivals[0];
  const scope = buildPlayerPositionScopeParams(cfg, team);
  const cache = makeElevenActasCache(cfg, team);

  // Baseline prediction WITHOUT manual positions
  const baseline = predictProbableStartingLineup({
    targetTeam: team,
    competitionConfig: cfg,
    playerCache: cache,
  });

  // Assign full tactical positions to 9 outfield players (leave 7010 & 7011 unassigned!)
  const assignments: Array<[string, PlayerPositionCode]> = [
    ['7001', 'POR'],
    ['7002', 'LI'],
    ['7003', 'DFC'],
    ['7004', 'DFC'],
    ['7005', 'LD'],
    ['7006', 'MCD'],
    ['7007', 'MC'],
    ['7008', 'MCO'],
    ['7009', 'DC'],
  ];
  for (const [cod, pos] of assignments) {
    await savePlayerPositionAsync({
      scope,
      teamDisplayName: team.name,
      player: { codjugador: cod, playerKey: `rffm:${cod}` },
      position: pos,
    });
  }

  const withManual = predictProbableStartingLineup({
    targetTeam: team,
    competitionConfig: cfg,
    playerCache: cache,
    manualPositionsByCodjugador: loadScopedPlayerPositions(scope),
  });

  // Statistical starting XI selection and probabilities MUST remain identical
  assert.deepEqual(
    withManual.starters.map((s) => ({
      cod: s.codjugador,
      pct: s.probabilidadTitularidadPct,
      conf: s.confidenceLevel,
    })),
    baseline.starters.map((s) => ({
      cod: s.codjugador,
      pct: s.probabilidadTitularidadPct,
      conf: s.confidenceLevel,
    }))
  );

  // Layout verifies tactical lines & unassigned isolation
  const layout = buildTacticalPitchLayout(withManual.starters);
  assert.equal(layout.goalkeepers.map((p) => p.codjugador).join(','), '7001');
  assert.equal(layout.unassignedPlayers.map((p) => p.codjugador).join(','), '7010,7011');
  assert.equal(layout.unassignedCount, 2);
  assert.equal(layout.assignedCount, 9);

  // Defense order: LI (7002) -> DFC (7003, 7004) -> LD (7005)
  const defRow = layout.tacticalFieldRows.find((r) => r.key === 'def');
  assert.deepEqual(
    defRow?.players.map((p) => p.codjugador),
    ['7002', '7003', '7004', '7005']
  );
  assert.equal(
    layout.tacticalFieldRows.find((r) => r.key === 'dm')?.players[0].codjugador,
    '7006'
  );
  assert.equal(
    layout.tacticalFieldRows.find((r) => r.key === 'mid')?.players[0].codjugador,
    '7007'
  );
  assert.equal(
    layout.tacticalFieldRows.find((r) => r.key === 'am')?.players[0].codjugador,
    '7008'
  );
  assert.equal(
    layout.tacticalFieldRows.find((r) => r.key === 'att')?.players[0].codjugador,
    '7009'
  );

  // Now assign remaining 2 attack wingers (EI & ED) -> full 4-3-3 derived formation
  await savePlayerPositionAsync({
    scope,
    teamDisplayName: team.name,
    player: { codjugador: '7010', playerKey: 'rffm:7010' },
    position: 'EI',
  });
  await savePlayerPositionAsync({
    scope,
    teamDisplayName: team.name,
    player: { codjugador: '7011', playerKey: 'rffm:7011' },
    position: 'ED',
  });

  const completePrediction = predictProbableStartingLineup({
    targetTeam: team,
    competitionConfig: cfg,
    playerCache: cache,
    manualPositionsByCodjugador: loadScopedPlayerPositions(scope),
  });
  const completeLayout = buildTacticalPitchLayout(completePrediction.starters);
  assert.equal(completeLayout.unassignedCount, 0);
  // Attack order: EI (7010) -> DC (7009) -> ED (7011)
  assert.deepEqual(
    completeLayout.tacticalFieldRows.find((r) => r.key === 'att')?.players.map((p) => p.codjugador),
    ['7010', '7009', '7011']
  );
  assert.equal(completePrediction.formationSupported, true);
  assert.equal(completePrediction.formationLabel, '4-3-3');
});
