import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  PLAYER_STATS_UPDATED_EVENT,
  aggregateTeamPlayerStats,
  clearAllRffmPlayerStatsLocalCache,
  createAutoSyncLifecycle,
  findMissingTeamMatches,
  getScopeParamsForTeam,
  getTeamMatchesWithCodacta,
  loadTeamPlayerStatsCache,
  resetRffmPlayerStatsMemoryCacheForTests,
  saveTeamPlayerStatsCache,
  syncTeamPlayerStatsOnDemand,
} from './rffmPlayerStatsStore';
import type { MatchActaRecord, TeamCompetitionConfig } from '../types/competitions';
import type { RivalTeam } from '../types/rivals';
import type { TeamActaPlayerExtraction } from '../types/rffmPlayerStats';

const RAYO_B: RivalTeam = {
  id: 'rffm-team-24214439',
  codequipo: '24214439',
  name: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
  shortName: 'FUNDACION RAYO VALLECA',
  crestUrl: '',
};

const COLMENAR_A: RivalTeam = {
  id: 'rffm-team-225',
  codequipo: '225',
  name: "A.D. COLMENAR VIEJO 'A'",
  shortName: "COLMENAR VIEJO 'A'",
  crestUrl: '',
};

function buildRayoAndColmenarConfig(): TeamCompetitionConfig {
  const rayoMatches: MatchActaRecord[] = Array.from({ length: 12 }, (_, idx) => {
    const j = idx + 1;
    const isLocal = j % 2 === 1;
    const codacta = String(5688510 + j);
    return {
      jornada: j,
      fecha: `2025-10-${String(j).padStart(2, '0')}`,
      hora: '12:00',
      campo: 'Ciudad Deportiva Rayo',
      local: isLocal ? RAYO_B.name : `RIVAL ${j}`,
      visitante: isLocal ? `RIVAL ${j}` : RAYO_B.name,
      codEquipoLocal: isLocal ? RAYO_B.codequipo : String(9000 + j),
      codEquipoVisitante: isLocal ? String(9000 + j) : RAYO_B.codequipo,
      golesLocal: isLocal ? '2' : '1',
      golesVisitante: isLocal ? '1' : '2',
      disputado: true,
      codacta,
      actaUrl: `https://www.rffm.es/acta-partido/${codacta}`,
    };
  });

  const colmenarMatches: MatchActaRecord[] = Array.from({ length: 2 }, (_, idx) => {
    const j = idx + 1;
    const codacta = String(5689100 + j);
    return {
      jornada: j,
      fecha: `2025-10-${String(j).padStart(2, '0')}`,
      hora: '11:00',
      campo: 'Alberto Ruiz',
      local: COLMENAR_A.name,
      visitante: `OTRO RIVAL ${j}`,
      codEquipoLocal: COLMENAR_A.codequipo,
      codEquipoVisitante: String(8000 + j),
      golesLocal: '3',
      golesVisitante: '0',
      disputado: true,
      codacta,
      actaUrl: `https://www.rffm.es/acta-partido/${codacta}`,
    };
  });

  return {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'TERCERA FEDERACION FEMENINA - GRUPO 7',
    temporada: '2025-2026',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    durationSource: 'competition_config',
    federationName: 'RFFM',
    urlCalendario: 'https://www.rffm.es/competiciones/calendario?temporada=22&competicion=27786100&grupo=27786685',
    urlClasificacion: '',
    urlActas: '',
    rivals: [COLMENAR_A, RAYO_B],
    matches: [...rayoMatches, ...colmenarMatches],
    jornadasDisputadas: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    lastSync: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function buildExtractedActa(params: {
  codacta: string;
  jornada: number;
  teamName: string;
  playerPrefix: string;
}): TeamActaPlayerExtraction {
  const { codacta, jornada, teamName, playerPrefix } = params;
  return {
    codacta,
    actaUrl: `https://www.rffm.es/acta-partido/${codacta}`,
    jornada,
    fecha: `2025-10-${String(jornada).padStart(2, '0')}`,
    local: teamName,
    visitante: `RIVAL ${jornada}`,
    targetTeamSide: 'local',
    targetTeamNameInActa: teamName,
    rivalTeamNameInActa: `RIVAL ${jornada}`,
    golesLocal: 2,
    golesVisitante: 1,
    golesEquipo: 2,
    golesRival: 1,
    actaCerrada: true,
    matchDurationMinutes: 90,
    teamIntegrityStatus: 'completo',
    substitutionsRecordedCount: 1,
    players: [
      {
        playerKey: `rffm:${playerPrefix}01`,
        codjugador: `${playerPrefix}01`,
        identitySource: 'codjugador',
        initials: 'L. G.',
        dorsal: '9',
        authorizedName: `GOMEZ, LUCIA ${playerPrefix}`,
        esPortera: false,
        esCapitana: true,
        titular: true,
        suplente: false,
        partidoDisputado: true,
        minutosJugados: 90,
        integrityStatus: 'completo',
        intervals: [{ inMinute: 0, outMinute: 90 }],
        minutoEntrada: 0,
        minutoSalida: null,
        goles: jornada % 2 === 0 ? 1 : 0,
        tarjetasAmarillas: jornada === 3 ? 1 : 0,
        doblesAmarillas: 0,
        tarjetasRojas: 0,
      },
      {
        playerKey: `rffm:${playerPrefix}02`,
        codjugador: `${playerPrefix}02`,
        identitySource: 'codjugador',
        initials: 'M. R.',
        dorsal: '14',
        authorizedName: `RUIZ, MARTA ${playerPrefix}`,
        esPortera: false,
        esCapitana: false,
        titular: false,
        suplente: true,
        partidoDisputado: true,
        minutosJugados: 30,
        integrityStatus: 'completo',
        intervals: [{ inMinute: 60, outMinute: 90 }],
        minutoEntrada: 60,
        minutoSalida: 90,
        goles: 1,
        tarjetasAmarillas: 0,
        doblesAmarillas: 0,
        tarjetasRojas: 0,
      },
    ],
    extractedAt: '2026-01-10T10:00:00.000Z',
  };
}

function createQuotaAwareLocalStorage(options?: {
  maxBytes?: number;
  alwaysThrowQuotaOnKeysPrefix?: string;
}) {
  const store = new Map<string, string>();
  const maxBytes = options?.maxBytes ?? Infinity;
  const alwaysThrowPrefix = options?.alwaysThrowQuotaOnKeysPrefix;

  const totalBytes = () => {
    let sum = 0;
    for (const [k, v] of store.entries()) sum += k.length + v.length;
    return sum;
  };

  return {
    store,
    storage: {
      get length() {
        return store.size;
      },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (alwaysThrowPrefix && k.startsWith(alwaysThrowPrefix)) {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        }
        const prevSize = store.has(k) ? k.length + (store.get(k)?.length || 0) : 0;
        const nextTotal = totalBytes() - prevSize + k.length + v.length;
        if (nextTotal > maxBytes) {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        }
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => {
        store.clear();
      },
    },
  };
}

test('Rayo Vallecano B: 12 actas sync cleanly, persist across reload, avoid duplicates on repeat, and isolate by team', async () => {
  const { storage } = createQuotaAwareLocalStorage();
  const prevStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = storage;
  resetRffmPlayerStatsMemoryCacheForTests();

  try {
    const config = buildRayoAndColmenarConfig();
    let fetchCount = 0;

    const mockFetch = (async (_url: any, init: any) => {
      fetchCount += 1;
      const body = JSON.parse(String(init?.body || '{}'));
      const m = body.matches[0];
      const prefix = body.teamCodequipo === RAYO_B.codequipo ? 'RAYO' : 'COLM';
      const extracted = buildExtractedActa({
        codacta: m.codacta,
        jornada: m.jornada,
        teamName: body.teamName,
        playerPrefix: prefix,
      });
      return new Response(
        JSON.stringify({ ok: true, extractedActas: [extracted], skippedCodactas: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    // 1. Carga de las 12 actas de Rayo Vallecano B
    const rayoSync = await syncTeamPlayerStatsOnDemand({
      config,
      team: RAYO_B,
      interActaDelayMs: 0,
      fetchFn: mockFetch,
      getHeadersFn: async () => ({ Authorization: 'Bearer test', 'Content-Type': 'application/json' }),
    });

    assert.equal(fetchCount, 12);
    assert.equal(rayoSync.fetchedCount, 12);
    assert.equal(rayoSync.pendingCount, 0);
    assert.equal(rayoSync.skippedCodactas.length, 0);
    assert.equal(rayoSync.persistedToLocalStorage, true);
    assert.equal(rayoSync.storageWarning, null);

    // 2. Comprobación de contadores y estadísticas agregadas
    const rayoScope = getScopeParamsForTeam(config, RAYO_B);
    const rayoMatches = getTeamMatchesWithCodacta(config, RAYO_B);
    const rayoCacheLoaded = loadTeamPlayerStatsCache(rayoScope, RAYO_B.name, 90);
    assert.equal(findMissingTeamMatches(rayoCacheLoaded, rayoMatches, 90, false).length, 0);

    const rayoAgg = aggregateTeamPlayerStats({
      cache: rayoCacheLoaded,
      teamMatches: rayoMatches,
      stretch: { mode: 'all' },
      matchDurationMinutes: 90,
    });
    assert.equal(rayoAgg.actasInStretch.length, 12);
    assert.equal(rayoAgg.completeMinutesMatchesCount, 12);
    assert.equal(rayoAgg.players.length, 2);
    const lucia = rayoAgg.players.find((p) => p.codjugador === 'RAYO01')!;
    const marta = rayoAgg.players.find((p) => p.codjugador === 'RAYO02')!;
    assert.equal(lucia.partidosDisputados, 12);
    assert.equal(lucia.titularidades, 12);
    assert.equal(lucia.minutosTotales, 1080);
    assert.equal(lucia.goles, 6);
    assert.equal(lucia.tarjetasAmarillas, 1);
    assert.equal(marta.minutosTotales, 360);
    assert.equal(marta.goles, 12);

    // 3. Repetir sincronización normal y forceAll no duplica datos
    fetchCount = 0;
    const repeatNormal = await syncTeamPlayerStatsOnDemand({
      config,
      team: RAYO_B,
      interActaDelayMs: 0,
      fetchFn: mockFetch,
      getHeadersFn: async () => ({ Authorization: 'Bearer test', 'Content-Type': 'application/json' }),
    });
    assert.equal(fetchCount, 0);
    assert.equal(repeatNormal.fetchedCount, 0);
    assert.equal(repeatNormal.alreadyCachedCount, 12);

    const repeatForce = await syncTeamPlayerStatsOnDemand({
      config,
      team: RAYO_B,
      forceAll: true,
      interActaDelayMs: 0,
      fetchFn: mockFetch,
      getHeadersFn: async () => ({ Authorization: 'Bearer test', 'Content-Type': 'application/json' }),
    });
    assert.equal(fetchCount, 12);
    assert.equal(Object.keys(repeatForce.cache.actasByCodacta).length, 12);
    const aggAfterForce = aggregateTeamPlayerStats({
      cache: repeatForce.cache,
      teamMatches: rayoMatches,
      stretch: { mode: 'all' },
      matchDurationMinutes: 90,
    });
    assert.equal(aggAfterForce.players.find((p) => p.codjugador === 'RAYO01')!.partidosConvocado, 12);

    // 4. Cambiar a otro equipo (Colmenar Viejo A) mantiene cachés independientes
    fetchCount = 0;
    const colmenarSync = await syncTeamPlayerStatsOnDemand({
      config,
      team: COLMENAR_A,
      interActaDelayMs: 0,
      fetchFn: mockFetch,
      getHeadersFn: async () => ({ Authorization: 'Bearer test', 'Content-Type': 'application/json' }),
    });
    assert.equal(colmenarSync.fetchedCount, 2);
    const colmenarScope = getScopeParamsForTeam(config, COLMENAR_A);
    assert.notEqual(colmenarSync.cache.scopeKey, rayoSync.cache.scopeKey);

    // 5. Simular recarga completa de página (limpiar memoria JS preservando localStorage)
    resetRffmPlayerStatsMemoryCacheForTests();
    const rayoAfterReload = loadTeamPlayerStatsCache(rayoScope, RAYO_B.name, 90);
    const colmenarAfterReload = loadTeamPlayerStatsCache(colmenarScope, COLMENAR_A.name, 90);
    assert.equal(Object.keys(rayoAfterReload.actasByCodacta).length, 12);
    assert.equal(Object.keys(colmenarAfterReload.actasByCodacta).length, 2);
  } finally {
    clearAllRffmPlayerStatsLocalCache();
    (globalThis as any).localStorage = prevStorage;
  }
});

test('QuotaExceededError: evicts ONLY oldest rffm_player_stats_v1::* caches without touching active team or other modules', () => {
  const sampleOneActa = buildExtractedActa({
    codacta: '5688511',
    jornada: 1,
    teamName: RAYO_B.name,
    playerPrefix: 'RAYO',
  });
  const approxOneCacheSize = JSON.stringify({
    scopeKey: 't22::c27786100::g27786685::cod_24214439',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'cod_24214439',
    teamDisplayName: RAYO_B.name,
    matchDurationMinutes: 90,
    updatedAt: '2026-01-10T10:00:00.000Z',
    actasByCodacta: { '5688511': sampleOneActa },
  }).length;

  // Espacio suficiente para otras claves críticas + 2 cachés de jugadoras, no para 3
  const { storage, store } = createQuotaAwareLocalStorage({
    maxBytes: approxOneCacheSize * 2 + 500,
  });
  const prevStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = storage;
  resetRffmPlayerStatsMemoryCacheForTests();

  try {
    // Claves de otros módulos que NUNCA deben borrarse
    storage.setItem('team_actas_database_v1_SENIOR FEMENINO', '{"actas":[1]}');
    storage.setItem('club_teams_competition_configs_v2', '{"SENIOR FEMENINO":{}}');
    storage.setItem('team-photo', 'data:image/png;base64,AAA');

    // Dos cachés antiguas del módulo individual (una más antigua que otra)
    const oldestKey = 'rffm_player_stats_v1::t22::c27786100::g27786685::cod_101';
    const newerOtherKey = 'rffm_player_stats_v1::t22::c27786100::g27786685::cod_102';
    saveTeamPlayerStatsCache({
      scopeKey: 't22::c27786100::g27786685::cod_101',
      temporadaId: '22',
      competicionId: '27786100',
      grupoId: '27786685',
      canonicalTeamKey: 'cod_101',
      teamDisplayName: 'EQUIPO ANTIGUO 101',
      matchDurationMinutes: 90,
      updatedAt: '2026-01-01T10:00:00.000Z',
      actasByCodacta: { '5688511': sampleOneActa },
    });
    saveTeamPlayerStatsCache({
      scopeKey: 't22::c27786100::g27786685::cod_102',
      temporadaId: '22',
      competicionId: '27786100',
      grupoId: '27786685',
      canonicalTeamKey: 'cod_102',
      teamDisplayName: 'EQUIPO RECIENTE 102',
      matchDurationMinutes: 90,
      updatedAt: '2026-01-09T10:00:00.000Z',
      actasByCodacta: { '5688511': sampleOneActa },
    });

    // Guardar Rayo B dispara QuotaExceededError y debe evictar SOLO oldestKey
    const saveRayo = saveTeamPlayerStatsCache({
      scopeKey: 't22::c27786100::g27786685::cod_24214439',
      temporadaId: '22',
      competicionId: '27786100',
      grupoId: '27786685',
      canonicalTeamKey: 'cod_24214439',
      teamDisplayName: RAYO_B.name,
      matchDurationMinutes: 90,
      updatedAt: '2026-01-10T10:00:00.000Z',
      actasByCodacta: { '5688511': sampleOneActa },
    });

    assert.equal(saveRayo.persisted, true);
    assert.deepEqual(saveRayo.evictedKeys, [oldestKey]);
    assert.equal(store.has(oldestKey), false);
    assert.equal(store.has(newerOtherKey), true);
    assert.equal(store.has('rffm_player_stats_v1::t22::c27786100::g27786685::cod_24214439'), true);

    // Otros módulos intactos
    assert.equal(storage.getItem('team_actas_database_v1_SENIOR FEMENINO'), '{"actas":[1]}');
    assert.equal(storage.getItem('club_teams_competition_configs_v2'), '{"SENIOR FEMENINO":{}}');
    assert.equal(storage.getItem('team-photo'), 'data:image/png;base64,AAA');
  } finally {
    clearAllRffmPlayerStatsLocalCache();
    (globalThis as any).localStorage = prevStorage;
  }
});

test('Full localStorage (persistent QuotaExceededError): keeps all 12 Rayo B actas in memory by scopeKey, notifies UI, and reports storageWarning', async () => {
  const { storage } = createQuotaAwareLocalStorage({
    alwaysThrowQuotaOnKeysPrefix: 'rffm_player_stats_v1::',
  });
  const prevStorage = (globalThis as any).localStorage;
  const prevWindow = (globalThis as any).window;

  const dispatchedEvents: Array<{ type: string; detail: any }> = [];
  (globalThis as any).localStorage = storage;
  (globalThis as any).window = {
    dispatchEvent: (ev: any) => {
      dispatchedEvents.push({ type: ev?.type, detail: ev?.detail });
      return true;
    },
  };
  resetRffmPlayerStatsMemoryCacheForTests();

  try {
    const config = buildRayoAndColmenarConfig();
    const mockFetch = (async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const m = body.matches[0];
      const extracted = buildExtractedActa({
        codacta: m.codacta,
        jornada: m.jornada,
        teamName: body.teamName,
        playerPrefix: 'RAYO',
      });
      return new Response(
        JSON.stringify({ ok: true, extractedActas: [extracted], skippedCodactas: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await syncTeamPlayerStatsOnDemand({
      config,
      team: RAYO_B,
      interActaDelayMs: 0,
      fetchFn: mockFetch,
      getHeadersFn: async () => ({ Authorization: 'Bearer test', 'Content-Type': 'application/json' }),
    });

    assert.equal(result.fetchedCount, 12);
    assert.equal(result.pendingCount, 0);
    assert.equal(result.skippedCodactas.length, 0);
    assert.equal(result.persistedToLocalStorage, false);
    assert.ok(result.storageWarning && result.storageWarning.length > 15);

    // El evento de actualización DEBE dispararse igualmente aunque no haya persistido en disco
    const updateEvents = dispatchedEvents.filter((e) => e.type === PLAYER_STATS_UPDATED_EVENT);
    assert.equal(updateEvents.length, 12);
    assert.equal(updateEvents[11].detail?.persisted, false);

    // Lectura desde UI (loadTeamPlayerStatsCache) recupera las 12 actas desde memoria por scopeKey
    const rayoScope = getScopeParamsForTeam(config, RAYO_B);
    const rayoMatches = getTeamMatchesWithCodacta(config, RAYO_B);
    const loadedRayo = loadTeamPlayerStatsCache(rayoScope, RAYO_B.name, 90);
    assert.equal(Object.keys(loadedRayo.actasByCodacta).length, 12);
    assert.equal(findMissingTeamMatches(loadedRayo, rayoMatches, 90, false).length, 0);

    const aggRayo = aggregateTeamPlayerStats({
      cache: loadedRayo,
      teamMatches: rayoMatches,
      stretch: { mode: 'all' },
      matchDurationMinutes: 90,
    });
    assert.equal(aggRayo.actasInStretch.length, 12);
    assert.equal(aggRayo.completeMinutesMatchesCount, 12);
    assert.equal(aggRayo.players.length, 2);
    assert.equal(aggRayo.players.find((p) => p.codjugador === 'RAYO01')!.minutosTotales, 1080);

    // Aislamiento: otro equipo sigue vacío en memoria si no se ha sincronizado
    const colmScope = getScopeParamsForTeam(config, COLMENAR_A);
    const loadedColm = loadTeamPlayerStatsCache(colmScope, COLMENAR_A.name, 90);
    assert.equal(Object.keys(loadedColm.actasByCodacta).length, 0);
  } finally {
    clearAllRffmPlayerStatsLocalCache();
    (globalThis as any).localStorage = prevStorage;
    (globalThis as any).window = prevWindow;
  }
});

test('StrictMode auto-sync lifecycle: prevents abort/lockout on mount->unmount->remount and avoids duplicate syncs', async () => {
  const coordinator = createAutoSyncLifecycle();
  const rayoScopeKey = 't22::c27786100::g27786685::cod_24214439';
  let currentScopeKey = rayoScopeKey;
  let syncing = false;
  let startedCount = 0;

  // 1. Mount inicial en React StrictMode
  const cancelMount1 = coordinator.schedule({
    scopeKey: rayoScopeKey,
    hasMissingMatches: true,
    isSyncing: () => syncing,
    getCurrentScopeKey: () => currentScopeKey,
    onStartAutoSync: () => {
      startedCount += 1;
      syncing = true;
    },
  });

  // 2. Desmontaje simulado síncrono de StrictMode antes de que dispare el efecto diferido
  cancelMount1();
  coordinator.abortOnUnmount();
  assert.equal(startedCount, 0);
  assert.equal(coordinator.hasAttempted(rayoScopeKey), false);

  // 3. Remontaje de StrictMode: debe programar exactamente 1 descarga automática
  coordinator.schedule({
    scopeKey: rayoScopeKey,
    hasMissingMatches: true,
    isSyncing: () => syncing,
    getCurrentScopeKey: () => currentScopeKey,
    onStartAutoSync: () => {
      startedCount += 1;
      syncing = true;
    },
  });

  await new Promise((r) => setTimeout(r, 25));
  assert.equal(startedCount, 1);
  assert.equal(coordinator.hasAttempted(rayoScopeKey), true);

  // 4. Re-render con el mismo scopeKey NO debe duplicar la sincronización
  coordinator.schedule({
    scopeKey: rayoScopeKey,
    hasMissingMatches: true,
    isSyncing: () => syncing,
    getCurrentScopeKey: () => currentScopeKey,
    onStartAutoSync: () => {
      startedCount += 1;
    },
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(startedCount, 1);

  // 5. Si el usuario cambia de pestaña con autocarga en curso (abortOnUnmount), al volver puede reanudar
  coordinator.abortOnUnmount();
  syncing = false;
  assert.equal(coordinator.hasAttempted(rayoScopeKey), false);

  coordinator.schedule({
    scopeKey: rayoScopeKey,
    hasMissingMatches: true,
    isSyncing: () => syncing,
    getCurrentScopeKey: () => currentScopeKey,
    onStartAutoSync: () => {
      startedCount += 1;
      syncing = true;
    },
  });
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(startedCount, 2);

  // 6. Al completar normalmente, se mantiene attemptedScopes para no reintentar en bucle si faltase algún acta
  coordinator.clearActiveAutoScope(rayoScopeKey);
  syncing = false;
  assert.equal(coordinator.hasAttempted(rayoScopeKey), true);
  currentScopeKey = rayoScopeKey;
});
