import { test, beforeEach } from 'node:test';
import * as assert from 'node:assert/strict';

// Install in-memory localStorage mock before importing modules that touch localStorage on demand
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
  getAllTeamCompetitionConfigs,
  getLegacyGrupo50ReportKey,
  getScopedMatchPlanId,
  getTeamCompetitionConfig,
  getTeamRivals,
  hasConfiguredCompetition,
  isDummyRivalTeam,
  readScopedTacticalSimulation,
  readScopedTechnicalReport,
  saveTeamCompetitionConfig,
  SENIOR_FEMENINO_DEFAULT_URL,
  writeScopedTacticalSimulation,
  writeScopedTechnicalReport,
} from './teamCompetitions';
import {
  mergeCompetitionConfigsMap,
  prepareCompetitionConfigsCloudPayload,
} from './clubAccessAndSync';
import { resolveCompetitionMatchDuration } from './matchDuration';
import {
  computeLiveTeamCollectiveStats,
  getLiveCollectiveMatchesForConfig,
  getTeamActasCoverageStatus,
} from './liveRivalStats';
import {
  getTeamActasData,
  saveTeamActasData,
} from './actasArbitrales';
import {
  buildDetailedActaFromRffmGame,
  buildRivalsSummaryFromDetailedActas,
  syncActasDetailedData,
} from '../server/rffmCollectiveEngine';
import {
  getFranjaFromMinute,
  getFranjasForDuration,
  getSubstitutionFranjasForDuration,
  RIVAL_TEAMS,
} from '../data/rivalStatsData';
import type { TeamCompetitionConfig } from '../types/competitions';

beforeEach(() => {
  memoryStore.clear();
});

test('INFANTIL B defaults to Grupo 50 (70 min), SENIOR FEMENINO defaults to Tercera Fed Fem G7 (90 min), and all other teams stay isolated and unconfigured', () => {
  const infantilCfg = getTeamCompetitionConfig('INFANTIL B');
  const seniorCfg = getTeamCompetitionConfig('SENIOR FEMENINO');
  const cadeteCfg = getTeamCompetitionConfig('CADETE A');

  assert.equal(infantilCfg.competicionId, '26738324');
  assert.equal(infantilCfg.grupoId, '27306559');
  assert.equal(infantilCfg.matchDurationMinutes, 70);
  assert.equal(infantilCfg.halfDurationMinutes, 35);
  assert.equal(hasConfiguredCompetition(infantilCfg), true);
  assert.ok(getTeamRivals('INFANTIL B').length > 0);

  assert.equal(seniorCfg.teamName, 'SENIOR FEMENINO');
  assert.equal(seniorCfg.temporadaId, '22');
  assert.equal(seniorCfg.competicionId, '27786100');
  assert.equal(seniorCfg.grupoId, '27786685');
  assert.equal(seniorCfg.matchDurationMinutes, 90);
  assert.equal(seniorCfg.halfDurationMinutes, 45);
  assert.equal(seniorCfg.urlCalendario, SENIOR_FEMENINO_DEFAULT_URL);
  assert.equal(hasConfiguredCompetition(seniorCfg), true);
  assert.deepEqual(getTeamRivals('SENIOR FEMENINO'), []);

  assert.equal(cadeteCfg.competicionId, '');
  assert.equal(cadeteCfg.matchDurationMinutes, 80);
  assert.equal(cadeteCfg.halfDurationMinutes, 40);
  assert.equal(hasConfiguredCompetition(cadeteCfg), false);
  assert.deepEqual(getTeamRivals('CADETE A'), []);
});

test('Legacy Grupo 50 placeholders saved under non-Infantil-B teams are purged and replaced by their own isolated defaults', () => {
  localStorage.setItem(
    'club_teams_competition_configs_v2',
    JSON.stringify({
      'SENIOR FEMENINO': {
        teamName: 'SENIOR FEMENINO',
        categoryName: 'Segunda Infantil - Grupo 50',
        competicionId: '26738324',
        grupoId: '27306559',
        rivals: RIVAL_TEAMS,
        notes: 'Configuración inicial cargada con el Grupo 50 de Segunda Infantil.',
      },
      'CADETE A': {
        teamName: 'CADETE A',
        categoryName: 'Segunda Infantil - Grupo 50',
        competicionId: '26738324',
        grupoId: '27306559',
        rivals: RIVAL_TEAMS,
      },
    })
  );

  const all = getAllTeamCompetitionConfigs();
  assert.equal(all['SENIOR FEMENINO'].competicionId, '27786100');
  assert.equal(all['SENIOR FEMENINO'].grupoId, '27786685');
  assert.equal(all['SENIOR FEMENINO'].rivals.length, 0);
  assert.equal(all['SENIOR FEMENINO'].matchDurationMinutes, 90);

  assert.equal(all['CADETE A'].competicionId, '');
  assert.equal(all['CADETE A'].rivals.length, 0);
  assert.equal(all['CADETE A'].matchDurationMinutes, 80);
});

test('isDummyRivalTeam excludes EQUIPO FUERA (NO ASIGNADO) and codequipo=-1', () => {
  assert.equal(isDummyRivalTeam({ codequipo: '-1', name: 'EQUIPO CUALQUIERA' }), true);
  assert.equal(isDummyRivalTeam({ codequipo: '999', name: 'EQUIPO FUERA (NO ASIGNADO)' }), true);
  assert.equal(isDummyRivalTeam({ codequipo: '277861', name: 'CD LEGANES FEMENINO' }), false);
});

test('Side-by-side Senior Femenino (90 min) vs Infantil B (70 min) maintain completely independent rivals, matches, intervals, and substitutions', () => {
  const seniorConfig: TeamCompetitionConfig = {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Tercera Federación Femenina - Grupo 7',
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    durationSource: 'competition_config',
    federationName: 'Real Federación de Fútbol de Madrid (RFFM)',
    urlCalendario: 'https://www.rffm.es/competicion/calendario?temporada=22&competicion=27786100&grupo=27786685',
    urlClasificacion: 'https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=27786100&grupo=27786685',
    rivals: [
      {
        id: 'sf-afe',
        codequipo: '5001',
        name: 'FUNDACION AFE SENIOR FEMENINO',
        shortName: 'AFE Senior Fem',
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
      {
        id: 'sf-rival-a',
        codequipo: '5002',
        name: 'MADRID CFF C',
        shortName: 'Madrid CFF C',
        crestUrl: '',
        isMyTeam: false,
        position: 2,
        points: 0,
        matchesPlayed: 1,
        won: 0,
        drawn: 0,
        lost: 1,
        goalsFor: 1,
        goalsAgainst: 2,
      },
      {
        id: 'sf-dummy',
        codequipo: '-1',
        name: 'EQUIPO FUERA (NO ASIGNADO)',
        shortName: 'EQUIPO FUERA',
        crestUrl: '',
      },
    ],
    matches: [
      {
        id: 'sf-m1',
        jornada: 1,
        fecha: '2026-10-04',
        hora: '12:00',
        campo: 'Instalaciones AFE',
        local: 'FUNDACION AFE SENIOR FEMENINO',
        visitante: 'MADRID CFF C',
        golesLocal: '2',
        golesVisitante: '1',
        codacta: '88001',
        actaUrl: '',
      },
    ],
    jornadasDisputadas: [1],
    lastSync: '2026-10-05T10:00:00.000Z',
    updatedAt: '2026-10-05T10:00:00.000Z',
  };

  // Seed a real 90-min acta for Senior Femenino with an 88' late goal via saveTeamActasData
  saveTeamActasData({
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Tercera Federación Femenina - Grupo 7',
    temporada: '2026-2027',
    updatedAt: '2026-10-05T10:00:00.000Z',
    playersSummary: {},
    rivalsSummary: {},
    actas: [
      {
        codacta: '88001',
        jornada: 1,
        fecha: '2026-10-04',
        hora: '12:00',
        campo: 'Instalaciones AFE',
        arbitro: 'Árbitro RFFM',
        local: 'FUNDACION AFE SENIOR FEMENINO',
        visitante: 'MADRID CFF C',
        golesLocal: 2,
        golesVisitante: 1,
        jugadoresLocal: [],
        jugadoresVisitante: [],
        goles: [
          { equipo: 'local', minuto: '14', nombreJugador: 'Jugadora 1', tipo: 'normal' },
          { equipo: 'visitante', minuto: '44', nombreJugador: 'Rival 1', tipo: 'normal' },
          { equipo: 'local', minuto: '88', nombreJugador: 'Jugadora 2', tipo: 'normal' },
        ],
        tarjetas: [
          { equipo: 'visitante', tipo: 'amarilla', minuto: '79', nombreJugador: 'Rival 2' },
        ],
        actaUrl: '',
      },
    ],
  });

  // Unconfigured Cadete A does NOT inherit Infantil B actas
  assert.equal(getTeamActasData('CADETE A').actas.length, 0);
  assert.equal(getTeamActasData('SENIOR FEMENINO').actas.length, 1);

  saveTeamCompetitionConfig(seniorConfig);
  const reloadedSenior = getTeamCompetitionConfig('SENIOR FEMENINO');
  const infantilCfg = getTeamCompetitionConfig('INFANTIL B');

  // Dummy team was filtered out on save
  assert.equal(reloadedSenior.rivals.length, 2);
  assert.equal(reloadedSenior.rivals.some(r => r.codequipo === '-1'), false);

  // Duration & interval checks: 90 min vs 70 min
  const seniorDuration = resolveCompetitionMatchDuration(reloadedSenior);
  const infantilDuration = resolveCompetitionMatchDuration(infantilCfg);
  assert.equal(seniorDuration.totalMinutes, 90);
  assert.equal(seniorDuration.halfMinutes, 45);
  assert.equal(infantilDuration.totalMinutes, 70);
  assert.equal(infantilDuration.halfMinutes, 35);

  const franjas90 = getFranjasForDuration(90);
  const franjas70 = getFranjasForDuration(70);
  assert.deepEqual(franjas90.map(f => f.franja), ['0-15', '16-30', '31-45', '46-60', '61-75', '76-90']);
  assert.deepEqual(franjas70.map(f => f.franja), ['0-15', '16-30', '31-35', '36-50', '51-65', '66-70']);
  assert.equal(getFranjaFromMinute(88, 90), '76-90');
  assert.equal(getFranjaFromMinute(68, 70), '66-70');

  const subFranjas90 = getSubstitutionFranjasForDuration(90);
  const subFranjas70 = getSubstitutionFranjasForDuration(70);
  assert.ok(subFranjas90.some(f => f.key === '45 (Descanso)' && f.periodo === 'Descanso'));
  assert.ok(subFranjas90.some(f => f.key === '76-90' && f.periodo === '2ª Parte'));
  assert.ok(subFranjas70.some(f => f.key === '35 (Descanso)' && f.periodo === 'Descanso'));
  assert.ok(subFranjas70.some(f => f.key === '66-70' && f.periodo === '2ª Parte'));

  // Collective matches & stats for Senior Femenino contain ONLY Senior Femenino data
  const seniorMatches = getLiveCollectiveMatchesForConfig('SENIOR FEMENINO', reloadedSenior);
  assert.equal(seniorMatches.length, 1);
  assert.equal(seniorMatches[0].goalEvents.length, 6); // 3 goals x (gf + gc)
  assert.equal(
    seniorMatches[0].goalEvents.some(e => e.franja === '76-90' && e.minuto === 88),
    true
  );

  const seniorStats = computeLiveTeamCollectiveStats('SENIOR FEMENINO', reloadedSenior);
  assert.equal(seniorStats.length, 2);
  assert.equal(seniorStats.some(s => s.team.name.includes('RAYO VALLECANO')), false);
  const seniorAfe = seniorStats.find(s => s.team.id === 'sf-afe')!;
  assert.equal(seniorAfe.intervals.length, 6);
  assert.equal(seniorAfe.intervals.find(i => i.franja === '76-90')?.golesFavor, 1);
  assert.equal(seniorAfe.goalTiming.masTardioMarcado?.minuto, 88);

  // Infantil B continues to produce its full Grupo 50 70-min collective stats without contamination
  const infantilStats = computeLiveTeamCollectiveStats('INFANTIL B', infantilCfg);
  assert.equal(infantilStats.length, RIVAL_TEAMS.length);
  assert.equal(infantilStats[0].intervals.length, 6);
  assert.deepEqual(
    infantilStats[0].intervals.map(i => i.franja),
    ['0-15', '16-30', '31-35', '36-50', '51-65', '66-70']
  );
  assert.equal(infantilStats.some(s => s.team.id === 'sf-afe'), false);

  // Unconfigured Cadete A stays empty
  const cadeteCfg = getTeamCompetitionConfig('CADETE A');
  assert.deepEqual(computeLiveTeamCollectiveStats('CADETE A', cadeteCfg), []);
});

test('Technical reports, tactical simulations, and plan IDs stay strictly isolated per club team, competition, and group', () => {
  // Legacy Grupo 50 report exists for INFANTIL B
  localStorage.setItem(
    getLegacyGrupo50ReportKey('rival-shared'),
    JSON.stringify({ teamId: 'rival-shared', sistemaRival: '1-4-4-2', notasEntrenador: 'Legacy Infantil B G50' })
  );

  // Write a different report for SENIOR FEMENINO using the same rival ID
  writeScopedTechnicalReport('SENIOR FEMENINO', '27786100', '27786685', 'rival-shared', {
    teamId: 'rival-shared',
    sistemaRival: '1-4-2-3-1',
    notasEntrenador: 'Senior Femenino Tercera Fed',
  });

  // Write simulation states independently
  writeScopedTechnicalReport('INFANTIL B', '26738324', '27306559', 'rival-inf', {
    teamId: 'rival-inf',
    notasEntrenador: 'Infantil B scoped',
  });
  writeScopedTacticalSimulation('SENIOR FEMENINO', '27786100', '27786685', 'rival-shared', {
    team: 'SENIOR FEMENINO',
    currentMinute: 78,
  });

  const readSenior = readScopedTechnicalReport('SENIOR FEMENINO', '27786100', '27786685', 'rival-shared');
  const readInfantilLegacy = readScopedTechnicalReport('INFANTIL B', '26738324', '27306559', 'rival-shared');
  const readCadete = readScopedTechnicalReport('CADETE A', '', '', 'rival-shared');
  const readSeniorSim = readScopedTacticalSimulation('SENIOR FEMENINO', '27786100', '27786685', 'rival-shared');
  const readInfantilSim = readScopedTacticalSimulation('INFANTIL B', '26738324', '27306559', 'rival-shared');

  assert.equal(readSenior?.notasEntrenador, 'Senior Femenino Tercera Fed');
  assert.equal(readInfantilLegacy?.notasEntrenador, 'Legacy Infantil B G50');
  assert.equal(readCadete, null); // Never leaks Grupo 50 report to other teams
  assert.equal(readSeniorSim?.currentMinute, 78);
  assert.equal(readInfantilSim, null);

  // Match plan IDs keep Infantil B legacy format while scoping every other team/competition
  assert.equal(
    getScopedMatchPlanId('plan', 'INFANTIL B', '26738324', '27306559', 'rayo-vallecano'),
    'plan-infantil-b-rayo-vallecano'
  );
  assert.equal(
    getScopedMatchPlanId('plan', 'SENIOR FEMENINO', '27786100', '27786685', 'rayo-vallecano'),
    'plan-senior_femenino-27786100-27786685-rayo-vallecano'
  );
  assert.equal(
    getScopedMatchPlanId('sim', 'SENIOR FEMENINO', '27786100', '27786685', 'rayo-vallecano'),
    'sim-senior_femenino-27786100-27786685-rayo-vallecano'
  );
});

test('Preferente G2 (26738262) resolves to 90 min, processes own goals (102), substitutions, 999 cards, and coverage status accurately', async () => {
  const prefDur = resolveCompetitionMatchDuration({
    temporadaId: '22',
    competicionId: '26738262',
    categoryName: 'PREFERENTE FEMENINO GRUPO 2',
  });
  assert.equal(prefDur.totalMinutes, 90);
  assert.equal(prefDur.halfMinutes, 45);
  assert.equal(prefDur.source, 'season_catalog');

  const rawGame: any = {
    codacta: '5688513',
    jornada: '3',
    fecha: '2026-10-18',
    hora: '12:00',
    campo: 'Polideportivo Municipal',
    arbitro: 'Árbitro Test',
    equipo_local: 'UNION DEPORTIVA LA POVEDA',
    equipo_visitante: 'RIVAL FEMENINO B',
    goles_local: '2',
    goles_visitante: '1',
    acta_cerrada: '1',
    jugadores_equipo_local: [
      { codjugador: '101', nombre_jugador: 'GARCIA, LAURA', dorsal: '9', titular: '1', suplente: '0' },
      { codjugador: '102', nombre_jugador: 'LOPEZ, MARTA', dorsal: '14', titular: '0', suplente: '1' },
    ],
    jugadores_equipo_visitante: [
      { codjugador: '201', nombre_jugador: 'RIVAL, ANA', dorsal: '4', titular: '1', suplente: '0' },
      { codjugador: '202', nombre_jugador: 'RIVAL, LUCIA', dorsal: '15', titular: '0', suplente: '1' },
    ],
    goles_equipo_local: [
      { minuto: '22', nombre_jugador: 'GARCIA, LAURA', tipo_gol: '100' },
      // Own goal scored by La Poveda player into La Poveda's net (lives in RFFM goles_equipo_local with tipo_gol='102')
      { minuto: '70', nombre_jugador: 'GARCIA, LAURA', tipo_gol: '102' },
    ],
    goles_equipo_visitante: [
      // Own goal by Rival Ana -> benefits La Poveda!
      { minuto: '81', nombre_jugador: 'RIVAL, ANA', tipo_gol: '102' },
      // Invalid 999 minute goal -> excluded from interval/timing
      { minuto: '999', nombre_jugador: 'RIVAL, ANA', tipo_gol: '100' },
    ],
    tarjetas_equipo_local: [
      { minuto: '30', nombre_jugador: 'GARCIA, LAURA', codigo_tipo_amonestacion: '100', segunda_amarilla: '0' },
      { minuto: '65', nombre_jugador: 'GARCIA, LAURA', codigo_tipo_amonestacion: '100', segunda_amarilla: '1' },
    ],
    tarjetas_equipo_visitante: [
      { minuto: '999', nombre_jugador: 'RIVAL, ANA', codigo_tipo_amonestacion: '100', segunda_amarilla: '0' },
    ],
    sustituciones_equipo_local: [
      { minuto: '45', nombre_jugador_entra: 'LOPEZ, MARTA', nombre_jugador_sale: 'GARCIA, LAURA' },
    ],
    sustituciones_equipo_visitante: [
      { minuto: '62', nombre_jugador_entra: 'RIVAL, LUCIA', nombre_jugador_sale: 'RIVAL, ANA' },
    ],
  };

  const singleActa = buildDetailedActaFromRffmGame(rawGame, 3, 90);
  assert.equal(singleActa.actaCerrada, true);
  assert.equal(singleActa.sustituciones?.length, 2);
  assert.equal(singleActa.sustituciones?.[0].periodo, 'Descanso');
  assert.equal(singleActa.sustituciones?.[1].periodo, '2ª Parte');
  assert.equal(singleActa.goles.filter((g) => g.esPropiaPuerta).length, 2);
  assert.equal(singleActa.goles.find((g) => g.minuto === '999')?.minutoValido, false);

  const syncedDb = await syncActasDetailedData({
    temporada: '22',
    competicion: '26738262',
    grupo: '26738264',
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Preferente Fútbol Femenino - Grupo 2',
    matchDurationMinutes: 90,
    matches: [{ codacta: '5688513', jornada: 3, fecha: '2026-10-18' }],
    fetchGameByCodacta: async () => rawGame,
  });

  const garciaSummary = Object.values(syncedDb.playersSummary).find((p) => p.nombreCompleto.includes('GARCIA'));
  assert.equal(garciaSummary?.goles, 1);

  const rivalsSummary = buildRivalsSummaryFromDetailedActas(syncedDb.actas);
  const laPovedaSummary = Object.values(rivalsSummary).find((r) => r.name === 'UNION DEPORTIVA LA POVEDA');
  const rivalSummary = Object.values(rivalsSummary).find((r) => r.name === 'RIVAL FEMENINO B');
  assert.equal(laPovedaSummary?.doblesAmarillas, 1);
  assert.equal(rivalSummary?.amarillas, 1); // 999 card still counted in discipline

  const seniorPrefConfig: TeamCompetitionConfig = {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Preferente Fútbol Femenino - Grupo 2',
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '26738262',
    grupoId: '26738264',
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    durationSource: 'competition_config',
    federationName: 'Real Federación de Fútbol de Madrid (RFFM)',
    urlCalendario: 'https://www.rffm.es/competicion/calendario?temporada=22&competicion=26738262&grupo=26738264',
    urlClasificacion: 'https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=26738262&grupo=26738264',
    rivals: [
      { id: 'lp', codequipo: '9001', name: 'UNION DEPORTIVA LA POVEDA', shortName: 'U.D. La Poveda', crestUrl: '', isMyTeam: true, position: 4, points: 3, matchesPlayed: 1, won: 1, drawn: 0, lost: 0, goalsFor: 2, goalsAgainst: 1 },
      { id: 'rv', codequipo: '9002', name: 'RIVAL FEMENINO B', shortName: 'Rival B', crestUrl: '', isMyTeam: false, position: 8, points: 0, matchesPlayed: 1, won: 0, drawn: 0, lost: 1, goalsFor: 1, goalsAgainst: 2 },
    ],
    matches: [
      { id: 'm1', jornada: 3, fecha: '2026-10-18', hora: '12:00', campo: 'Poli', local: 'UNION DEPORTIVA LA POVEDA', visitante: 'RIVAL FEMENINO B', golesLocal: '2', golesVisitante: '1', codacta: '5688513', actaUrl: 'https://www.rffm.es/acta-partido/5688513', disputado: true },
    ],
    jornadasDisputadas: [3],
    lastSync: '2026-10-19T10:00:00.000Z',
    updatedAt: '2026-10-19T10:00:00.000Z',
  };

  // Before downloading actas: coverage must explicitly say pending_download (never disguise as complete 0)
  const pendingCov = getTeamActasCoverageStatus('SENIOR FEMENINO', seniorPrefConfig);
  assert.equal(pendingCov.status, 'pending_download');
  assert.equal(pendingCov.totalPlayedWithCodacta, 1);

  saveTeamActasData({
    teamName: 'SENIOR FEMENINO',
    categoryName: seniorPrefConfig.categoryName,
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '26738262',
    grupoId: '26738264',
    updatedAt: new Date().toISOString(),
    playersSummary: syncedDb.playersSummary,
    rivalsSummary,
    actas: syncedDb.actas,
    totalPlayedWithCodacta: 1,
    pendingCodactas: [],
    failedCodactas: [],
  });

  const completeCov = getTeamActasCoverageStatus('SENIOR FEMENINO', seniorPrefConfig);
  assert.equal(completeCov.status, 'complete');
  assert.equal(completeCov.actasWithSubstitutionsCount, 1);

  const collectiveMatches = getLiveCollectiveMatchesForConfig('SENIOR FEMENINO', seniorPrefConfig);
  assert.equal(collectiveMatches[0].actaCerrada, true);
  assert.equal(collectiveMatches[0].substitutionEvents?.length, 2);
  // Own goal at 70' in local array must count as Rival's goal (esFavor=true for rv) & La Poveda conceded (esFavor=false for lp)
  const ownGoal70ForRival = collectiveMatches[0].goalEvents.find((e) => e.minuto === 70 && e.esFavor === true);
  assert.equal(ownGoal70ForRival?.teamId, 'rv');

  const computedStats = computeLiveTeamCollectiveStats('SENIOR FEMENINO', seniorPrefConfig);
  const lpStats = computedStats.find((s) => s.team.id === 'lp')!;
  const rvStats = computedStats.find((s) => s.team.id === 'rv')!;
  assert.equal(lpStats.substitutions.cambiosDescanso, 1);
  assert.equal(rvStats.substitutions.cambiosSegundaParte, 1);
  assert.equal(lpStats.discipline.doblesAmarillas, 1);
  assert.equal(rvStats.discipline.amarillas, 1);
  // Goal timing must NOT show minute 999
  assert.ok((lpStats.goalTiming.masTardioEncajado?.minuto ?? 0) <= 90);
  assert.equal(lpStats.goalTiming.masTardioMarcado?.minuto, 81);

  // Switching competition ID must invalidate previous competition's cached actas
  const switchedConfig: TeamCompetitionConfig = {
    ...seniorPrefConfig,
    competicionId: '27786100',
    grupoId: '27786685',
    categoryName: 'Tercera Federación Femenina - Grupo 7',
  };
  assert.equal(getTeamActasData('SENIOR FEMENINO', switchedConfig).actas.length, 0);
});

test('SENIOR FEMENINO (27786100/27786685, 15 rivals without isMyTeam) stays linked across reload & Firestore merge without altering INFANTIL B', () => {
  const rivals15 = Array.from({ length: 15 }, (_, idx) => ({
    id: `rffm-team-${1000 + idx}`,
    codequipo: String(1000 + idx),
    name: `EQUIPO RIVAL G7 ${idx + 1}`,
    shortName: `Rival G7 ${idx + 1}`,
    crestUrl: '',
    isMyTeam: false, // Mirrors real Tercera Federación Femenina G7 where none matches AFE/La Poveda
    position: idx + 1,
    points: Math.max(0, 30 - idx * 2),
    matchesPlayed: 11,
    won: 5,
    drawn: 2,
    lost: 4,
    goalsFor: 18,
    goalsAgainst: 14,
  }));

  const savedSenior: TeamCompetitionConfig = {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'TERCERA FEDERACIÓN DE FÚTBOL FEMENINO - GRUPO 7',
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    durationSource: 'competition_config',
    federationName: 'Real Federación de Fútbol de Madrid (RFFM)',
    urlCalendario: SENIOR_FEMENINO_DEFAULT_URL,
    urlClasificacion: 'https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=27786100&grupo=27786685&tipojuego=1',
    rivals: rivals15,
    matches: [],
    jornadasDisputadas: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    lastSync: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
  };

  saveTeamCompetitionConfig(savedSenior);

  // Even when all 15 teams have isMyTeam=false, hasConfiguredCompetition must be true and stats must list all 15 teams
  const reloaded = getTeamCompetitionConfig('SENIOR FEMENINO');
  assert.equal(hasConfiguredCompetition(reloaded), true);
  assert.equal(reloaded.competicionId, '27786100');
  assert.equal(reloaded.grupoId, '27786685');
  assert.equal(reloaded.matchDurationMinutes, 90);
  assert.equal(reloaded.halfDurationMinutes, 45);
  assert.equal(reloaded.rivals.length, 15);
  assert.equal(reloaded.rivals.some((r) => r.isMyTeam), false);
  const liveStats = computeLiveTeamCollectiveStats('SENIOR FEMENINO', reloaded);
  assert.equal(liveStats.length, 15);

  // Firestore pull merge: an empty local placeholder with a newer timestamp must NEVER override cloud's configured SENIOR FEMENINO
  const emptyNewerLocal = {
    'SENIOR FEMENINO': {
      teamName: 'SENIOR FEMENINO',
      categoryName: 'SENIOR FEMENINO • Sin competición RFFM vinculada',
      competicionId: '',
      grupoId: '',
      rivals: [],
      updatedAt: '2026-12-13T12:00:00.000Z',
    },
  };
  const pullResult = mergeCompetitionConfigsMap({ 'SENIOR FEMENINO': savedSenior }, emptyNewerLocal);
  assert.equal(pullResult.changed, true);
  assert.equal(pullResult.mergedMap['SENIOR FEMENINO'].competicionId, '27786100');
  assert.equal(pullResult.mergedMap['SENIOR FEMENINO'].rivals.length, 15);

  // Firestore pull merge: an empty cloud placeholder must NEVER overwrite local's configured SENIOR FEMENINO
  const reversePull = mergeCompetitionConfigsMap(emptyNewerLocal, { 'SENIOR FEMENINO': savedSenior });
  assert.equal(reversePull.changed, false);
  assert.equal(reversePull.mergedMap['SENIOR FEMENINO'].competicionId, '27786100');
  assert.equal(reversePull.mergedMap['SENIOR FEMENINO'].rivals.length, 15);

  // Cloud payload builder keeps configured SENIOR FEMENINO & INFANTIL B while excluding unconfigured teams
  const allConfigs = getAllTeamCompetitionConfigs();
  const cloudPayload = prepareCompetitionConfigsCloudPayload(allConfigs);
  assert.equal(cloudPayload['SENIOR FEMENINO'].competicionId, '27786100');
  assert.equal(cloudPayload['SENIOR FEMENINO'].rivals.length, 15);
  assert.equal(cloudPayload['INFANTIL B'].competicionId, '26738324');
  assert.equal(cloudPayload['INFANTIL B'].matchDurationMinutes, 70);
  assert.equal(cloudPayload['CADETE A'], undefined);
});
