import { beforeEach, test } from 'node:test';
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

import { buildStatisticalReport } from './statisticalReportBuilder';
import { getTeamCompetitionConfig, saveTeamCompetitionConfig } from './teamCompetitions';
import { saveTeamActasData } from './actasArbitrales';
import { isSeniorCompetitionCategory } from './rffmPlayerStatsStore';
import type { TeamCompetitionConfig } from '../types/competitions';
import type { TeamPlayerStatsCache } from '../types/rffmPlayerStats';

beforeEach(() => {
  memoryStore.clear();
});

function buildSeniorThreeTeamConfig(): TeamCompetitionConfig {
  return {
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
    urlCalendario: 'https://www.rffm.es/competicion/calendario?temporada=22&competicion=27786100&grupo=27786685',
    urlClasificacion: 'https://www.rffm.es/competicion/clasificaciones?temporada=22&competicion=27786100&grupo=27786685',
    rivals: [
      {
        id: 't-rayo',
        codequipo: '101',
        name: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        shortName: 'Rayo B',
        crestUrl: '',
        isMyTeam: false,
        position: 1,
        points: 7,
        matchesPlayed: 3,
        won: 2,
        drawn: 1,
        lost: 0,
        goalsFor: 6,
        goalsAgainst: 2,
      },
      {
        id: 't-madrid',
        codequipo: '102',
        name: 'MADRID CFF C',
        shortName: 'Madrid C',
        crestUrl: '',
        isMyTeam: false,
        position: 2,
        points: 3,
        matchesPlayed: 2,
        won: 1,
        drawn: 0,
        lost: 1,
        goalsFor: 3,
        goalsAgainst: 4,
      },
      {
        id: 't-afe',
        codequipo: '103',
        name: 'FUNDACION AFE SENIOR',
        shortName: 'AFE Senior',
        crestUrl: '',
        isMyTeam: true,
        position: 3,
        points: 1,
        matchesPlayed: 3,
        won: 0,
        drawn: 1,
        lost: 2,
        goalsFor: 2,
        goalsAgainst: 5,
      },
    ],
    matches: [
      // J1: Rayo B wins 2-1 at home vs Madrid C
      {
        id: 'm-j1',
        jornada: 1,
        fecha: '2026-09-20',
        hora: '12:00',
        campo: 'Ciudad Deportiva',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'MADRID CFF C',
        golesLocal: '2',
        golesVisitante: '1',
        codacta: '5688516',
        actaUrl: 'https://www.rffm.es/acta-partido/5688516',
        disputado: true,
      },
      // J2: Madrid C vs AFE (odd 3-team league: 1 match occupies floor(3/2)=1 slot => Rayo B has confirmed descanso!)
      {
        id: 'm-j2-other',
        jornada: 2,
        fecha: '2026-09-27',
        hora: '12:00',
        campo: 'Matapiñonera',
        local: 'MADRID CFF C',
        visitante: 'FUNDACION AFE SENIOR',
        golesLocal: '2',
        golesVisitante: '1',
        codacta: '5688599',
        actaUrl: '',
        disputado: true,
      },
      // J3: AFE vs Rayo B draw 1-1
      {
        id: 'm-j3',
        jornada: 3,
        fecha: '2026-10-04',
        hora: '12:00',
        campo: 'AFE',
        local: 'FUNDACION AFE SENIOR',
        visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        golesLocal: '1',
        golesVisitante: '1',
        codacta: '5688620',
        actaUrl: 'https://www.rffm.es/acta-partido/5688620',
        disputado: true,
      },
      // J4: Rayo B vs AFE win 3-0 (scored twice in 76-90)
      {
        id: 'm-j4',
        jornada: 4,
        fecha: '2026-10-11',
        hora: '12:00',
        campo: 'Ciudad Deportiva',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'FUNDACION AFE SENIOR',
        golesLocal: '3',
        golesVisitante: '0',
        codacta: '5688804',
        actaUrl: 'https://www.rffm.es/acta-partido/5688804',
        disputado: true,
      },
      // J5: Postponed match
      {
        id: 'm-j5',
        jornada: 5,
        fecha: '2026-10-18',
        hora: '12:00',
        campo: 'Matapiñonera',
        local: 'MADRID CFF C',
        visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        golesLocal: '',
        golesVisitante: '',
        codacta: '',
        actaUrl: '',
        estado: 'APLAZADO',
        disputado: false,
      },
      // J6: Future match
      {
        id: 'm-j6',
        jornada: 6,
        fecha: '2027-05-02',
        hora: '12:00',
        campo: 'Ciudad Deportiva',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'MADRID CFF C',
        golesLocal: '',
        golesVisitante: '',
        codacta: '',
        actaUrl: '',
        disputado: false,
      },
    ],
    jornadasDisputadas: [1, 2, 3, 4],
    lastSync: '2026-10-19T12:00:00.000Z',
    updatedAt: '2026-10-19T12:00:00.000Z',
  };
}

test('Builds complete Senior Femenino report with collective, temporal, discipline, lineups, and confirmed bye/postponed/future states', () => {
  const cfg = buildSeniorThreeTeamConfig();
  saveTeamCompetitionConfig(cfg);

  saveTeamActasData({
    teamName: 'SENIOR FEMENINO',
    categoryName: cfg.categoryName,
    temporada: cfg.temporada,
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    totalPlayedWithCodacta: 3,
    updatedAt: '2026-10-19T12:00:00.000Z',
    playersSummary: {},
    rivalsSummary: {},
    actas: [
      {
        codacta: '5688516',
        jornada: 1,
        fecha: '2026-09-20',
        hora: '12:00',
        campo: 'CD',
        arbitro: 'Arb',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'MADRID CFF C',
        golesLocal: 2,
        golesVisitante: 1,
        actaCerrada: true,
        jugadoresLocal: [],
        jugadoresVisitante: [],
        goles: [
          { equipo: 'visitante', minuto: '10', nombreJugador: 'Rival 1', tipo: '100' },
          { equipo: 'local', minuto: '40', nombreJugador: 'PEREZ, LUCIA', tipo: '100' },
          { equipo: 'local', minuto: '82', nombreJugador: 'GOMEZ, CARLA', tipo: '100' },
        ],
        tarjetas: [
          { equipo: 'local', minuto: '55', nombreJugador: 'PEREZ, LUCIA', tipo: 'amarilla' },
        ],
        sustituciones: [
          { equipo: 'local', minuto: '45', minutoNum: 45, minutoValido: true, periodo: 'Descanso' },
          { equipo: 'local', minuto: '70', minutoNum: 70, minutoValido: true, periodo: '2ª Parte' },
        ],
        actaUrl: 'https://www.rffm.es/acta-partido/5688516',
      },
      {
        codacta: '5688599',
        jornada: 2,
        fecha: '2026-09-27',
        hora: '12:00',
        campo: 'Matapiñonera',
        arbitro: 'Arb',
        local: 'MADRID CFF C',
        visitante: 'FUNDACION AFE SENIOR',
        golesLocal: 2,
        golesVisitante: 1,
        actaCerrada: true,
        jugadoresLocal: [],
        jugadoresVisitante: [],
        goles: [],
        tarjetas: [],
        sustituciones: [],
        actaUrl: 'https://www.rffm.es/acta-partido/5688599',
      },
      {
        codacta: '5688620',
        jornada: 3,
        fecha: '2026-10-04',
        hora: '12:00',
        campo: 'AFE',
        arbitro: 'Arb',
        local: 'FUNDACION AFE SENIOR',
        visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        golesLocal: 1,
        golesVisitante: 1,
        actaCerrada: true,
        jugadoresLocal: [],
        jugadoresVisitante: [],
        goles: [
          { equipo: 'visitante', minuto: '20', nombreJugador: 'PEREZ, LUCIA', tipo: '100' },
          { equipo: 'local', minuto: '65', nombreJugador: 'AFE 1', tipo: '100' },
        ],
        tarjetas: [
          { equipo: 'visitante', minuto: '75', nombreJugador: 'GOMEZ, CARLA', tipo: 'roja' },
        ],
        sustituciones: [],
        actaUrl: 'https://www.rffm.es/acta-partido/5688620',
      },
      {
        codacta: '5688804',
        jornada: 4,
        fecha: '2026-10-11',
        hora: '12:00',
        campo: 'CD',
        arbitro: 'Arb',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'FUNDACION AFE SENIOR',
        golesLocal: 3,
        golesVisitante: 0,
        actaCerrada: true,
        jugadoresLocal: [],
        jugadoresVisitante: [],
        goles: [
          { equipo: 'local', minuto: '12', nombreJugador: 'PEREZ, LUCIA', tipo: '100' },
          { equipo: 'local', minuto: '78', nombreJugador: 'GOMEZ, CARLA', tipo: '100' },
          { equipo: 'local', minuto: '89', nombreJugador: 'RUIZ, ANA', tipo: '100' },
        ],
        tarjetas: [],
        sustituciones: [
          { equipo: 'local', minuto: '60', minutoNum: 60, minutoValido: true, periodo: '2ª Parte' },
        ],
        actaUrl: 'https://www.rffm.es/acta-partido/5688804',
      },
    ],
  });

  const playerCache: TeamPlayerStatsCache = {
    scopeKey: 't22::c27786100::g27786685::cod_101',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'cod_101',
    teamDisplayName: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
    matchDurationMinutes: 90,
    updatedAt: '2026-10-19T12:00:00.000Z',
    actasByCodacta: {
      '5688516': {
        codacta: '5688516',
        actaUrl: 'https://www.rffm.es/acta-partido/5688516',
        jornada: 1,
        fecha: '2026-09-20',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'MADRID CFF C',
        targetTeamSide: 'local',
        targetTeamNameInActa: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'MADRID CFF C',
        golesLocal: 2,
        golesVisitante: 1,
        golesEquipo: 2,
        golesRival: 1,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 2,
        extractedAt: '2026-10-19T12:00:00.000Z',
        players: [
          {
            playerKey: 'rffm:9001',
            codjugador: '9001',
            identitySource: 'codjugador',
            initials: 'L. P.',
            dorsal: '9',
            authorizedName: 'PEREZ, LUCIA',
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
            goles: 1,
            tarjetasAmarillas: 1,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
          {
            playerKey: 'rffm:9002',
            codjugador: '9002',
            identitySource: 'codjugador',
            initials: 'C. G.',
            dorsal: '10',
            authorizedName: 'GOMEZ, CARLA',
            esPortera: false,
            esCapitana: false,
            titular: false,
            suplente: true,
            partidoDisputado: true,
            minutosJugados: 45,
            integrityStatus: 'completo',
            intervals: [{ inMinute: 45, outMinute: 90 }],
            minutoEntrada: 45,
            minutoSalida: null,
            goles: 1,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
        ],
      },
      '5688620': {
        codacta: '5688620',
        actaUrl: 'https://www.rffm.es/acta-partido/5688620',
        jornada: 3,
        fecha: '2026-10-04',
        local: 'FUNDACION AFE SENIOR',
        visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        targetTeamSide: 'visitante',
        targetTeamNameInActa: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'FUNDACION AFE SENIOR',
        golesLocal: 1,
        golesVisitante: 1,
        golesEquipo: 1,
        golesRival: 1,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 0,
        extractedAt: '2026-10-19T12:00:00.000Z',
        players: [
          {
            playerKey: 'rffm:9001',
            codjugador: '9001',
            identitySource: 'codjugador',
            initials: 'L. P.',
            dorsal: '9',
            authorizedName: 'PEREZ, LUCIA',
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
            goles: 1,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
          {
            playerKey: 'rffm:9002',
            codjugador: '9002',
            identitySource: 'codjugador',
            initials: 'C. G.',
            dorsal: '10',
            authorizedName: 'GOMEZ, CARLA',
            esPortera: false,
            esCapitana: false,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: 'completo',
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: null,
            minutoSalida: null,
            goles: 0,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 1,
          },
        ],
      },
      '5688804': {
        codacta: '5688804',
        actaUrl: 'https://www.rffm.es/acta-partido/5688804',
        jornada: 4,
        fecha: '2026-10-11',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'FUNDACION AFE SENIOR',
        targetTeamSide: 'local',
        targetTeamNameInActa: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'FUNDACION AFE SENIOR',
        golesLocal: 3,
        golesVisitante: 0,
        golesEquipo: 3,
        golesRival: 0,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 1,
        extractedAt: '2026-10-19T12:00:00.000Z',
        players: [
          {
            playerKey: 'rffm:9001',
            codjugador: '9001',
            identitySource: 'codjugador',
            initials: 'L. P.',
            dorsal: '9',
            authorizedName: 'PEREZ, LUCIA',
            esPortera: false,
            esCapitana: true,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 60,
            integrityStatus: 'completo',
            intervals: [{ inMinute: 0, outMinute: 60 }],
            minutoEntrada: null,
            minutoSalida: 60,
            goles: 1,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
          {
            playerKey: 'rffm:9002',
            codjugador: '9002',
            identitySource: 'codjugador',
            initials: 'C. G.',
            dorsal: '10',
            authorizedName: 'GOMEZ, CARLA',
            esPortera: false,
            esCapitana: false,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: 'completo',
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: null,
            minutoSalida: null,
            goles: 1,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
        ],
      },
    },
  };

  const report = buildStatisticalReport({
    selectedClubTeam: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    selectedTeamId: 't-rayo',
    playerCache,
    showFullNames: true,
    referenceDate: new Date('2026-10-19T12:00:00.000Z'),
  });

  assert.ok(report);
  assert.equal(report.scope.teamName, "S.A.D. FUNDACION RAYO VALLECANO 'B'");
  assert.equal(report.scope.matchDurationMinutes, 90);
  assert.equal(report.cover.overallQuality, 'completo');
  assert.equal(report.cover.playedCount, 3);
  assert.equal(report.cover.byeCount, 1); // J2 confirmed odd-group bye
  assert.equal(report.cover.postponedCount, 1); // J5 APLAZADO
  assert.equal(report.cover.futureLoadedCount, 1); // J6 in 2027

  // Executive & collective
  assert.equal(report.executive.officialPosition, 1);
  assert.equal(report.executive.puntos, 7);
  assert.equal(report.executive.gf, 6);
  assert.equal(report.executive.gc, 2);
  assert.equal(report.collective.cleanSheets.count, 1);
  assert.equal(report.collective.comebacks.total, 1); // J1 trailed 0-1, won 2-1
  assert.equal(report.collective.leadsLost.total, 1); // J3 led 1-0, drew 1-1
  assert.equal(report.collective.streaks.bestUnbeatenStreak, 3);

  // Temporal
  assert.equal(report.temporal.peakProductionInterval?.franja, '76-90');
  assert.equal(report.temporal.peakProductionInterval?.gf, 3);
  assert.equal(report.temporal.subs.total, 3);
  assert.equal(report.temporal.subs.halftime, 1);
  assert.equal(report.temporal.subs.secondHalf, 2);
  assert.equal(report.temporal.subs.byInterval.find((b) => b.isHalftime)?.count, 1);
  assert.equal(report.temporal.subs.byInterval.find((b) => b.franja === '46-60')?.count, 1);
  assert.equal(report.temporal.subs.byInterval.find((b) => b.franja === '61-75')?.count, 1);

  // Discipline (per-match, non-cumulative)
  assert.equal(report.discipline.amarillas, 1);
  assert.equal(report.discipline.rojasDirectas, 1);
  assert.equal(report.discipline.byJornada.find((j) => j.jornada === 1)?.total, 1);
  assert.equal(report.discipline.byJornada.find((j) => j.jornada === 3)?.total, 1);
  assert.equal(report.discipline.byJornada.find((j) => j.jornada === 4)?.total, 0);

  // Individual & lineups
  assert.equal(report.individual.status, 'completo');
  assert.equal(report.individual.minutesStatus, 'completo');
  assert.equal(report.individual.topMinutes[0].playerKey, 'rffm:9001');
  assert.equal(report.individual.topMinutes[0].minutosTotales, 240);
  assert.equal(report.lineups.topStarterPairs[0].matchesTogether, 2); // J3 & J4
  // Senior Femenino full names used in narrative when showFullNames=true
  assert.ok(report.individual.narrative.some((line) => line.includes('Lucia Perez')));
});

test('Calendar ambiguity in even-team league is marked as Jornada sin información suficiente, never descanso', () => {
  const evenCfg: TeamCompetitionConfig = {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Preferente Femenino',
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '999001',
    grupoId: '999002',
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    federationName: 'RFFM',
    urlCalendario: '',
    urlClasificacion: '',
    rivals: [
      { id: 'e1', codequipo: '1', name: 'EQUIPO 1', shortName: 'E1', crestUrl: '', isMyTeam: true },
      { id: 'e2', codequipo: '2', name: 'EQUIPO 2', shortName: 'E2', crestUrl: '' },
      { id: 'e3', codequipo: '3', name: 'EQUIPO 3', shortName: 'E3', crestUrl: '' },
      { id: 'e4', codequipo: '4', name: 'EQUIPO 4', shortName: 'E4', crestUrl: '' },
    ],
    matches: [
      {
        id: 'm1',
        jornada: 1,
        fecha: '2026-10-04',
        hora: '12:00',
        campo: 'C1',
        local: 'EQUIPO 1',
        visitante: 'EQUIPO 2',
        golesLocal: '1',
        golesVisitante: '0',
        codacta: '111',
        actaUrl: '',
        disputado: true,
      },
      // Jornada 2 has a match for E3 vs E4 only; E1 vs E2 is missing in an EVEN 4-team league!
      {
        id: 'm2',
        jornada: 2,
        fecha: '2026-10-11',
        hora: '12:00',
        campo: 'C2',
        local: 'EQUIPO 3',
        visitante: 'EQUIPO 4',
        golesLocal: '2',
        golesVisitante: '2',
        codacta: '112',
        actaUrl: '',
        disputado: true,
      },
    ],
    jornadasDisputadas: [1, 2],
    updatedAt: '2026-10-12T10:00:00.000Z',
  };

  const report = buildStatisticalReport({
    selectedClubTeam: 'SENIOR FEMENINO',
    competitionConfig: evenCfg,
    selectedTeamId: 'e1',
    playerCache: null,
  });

  assert.ok(report);
  assert.equal(report.cover.byeCount, 0);
  assert.equal(report.cover.insufficientInfoCount, 1);
  const j2Row = report.collective.jornadaRows.find((r) => r.jornada === 2);
  assert.equal(j2Row?.status, 'sin_info');
  assert.equal(j2Row?.statusLabel, 'Jornada sin información suficiente');
});

test('Partial and missing minutes integrity never estimates averages and cleanly handles missing individual cache', () => {
  const cfg = buildSeniorThreeTeamConfig();

  // 1) No individual cache at all
  const noCacheReport = buildStatisticalReport({
    selectedClubTeam: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    selectedTeamId: 't-rayo',
    playerCache: null,
  });
  assert.ok(noCacheReport);
  assert.equal(noCacheReport.individual.status, 'no_disponible');
  assert.equal(noCacheReport.individual.minutesStatus, 'no_disponible');
  assert.equal(noCacheReport.lineups.status, 'no_disponible');
  assert.equal(noCacheReport.executive.puntos, 7); // Collective still works

  // 2) Partial minutes integrity: 1 complete + 1 incomplete_cambios_sin_minuto
  const partialCache: TeamPlayerStatsCache = {
    scopeKey: 't22::c27786100::g27786685::cod_101',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'cod_101',
    teamDisplayName: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
    matchDurationMinutes: 90,
    updatedAt: '2026-10-19T12:00:00.000Z',
    actasByCodacta: {
      '5688516': {
        codacta: '5688516',
        actaUrl: '',
        jornada: 1,
        fecha: '2026-09-20',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'MADRID CFF C',
        targetTeamSide: 'local',
        targetTeamNameInActa: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'MADRID CFF C',
        golesLocal: 2,
        golesVisitante: 1,
        golesEquipo: 2,
        golesRival: 1,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'incompleto_cambios_sin_minuto',
        substitutionsRecordedCount: 1,
        extractedAt: '2026-10-19T12:00:00.000Z',
        players: [
          {
            playerKey: 'rffm:9001',
            codjugador: '9001',
            identitySource: 'codjugador',
            initials: 'L. P.',
            dorsal: '9',
            authorizedName: 'PEREZ, LUCIA',
            esPortera: false,
            esCapitana: false,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: null,
            integrityStatus: 'incompleto_cambios_sin_minuto',
            intervals: [],
            minutoEntrada: null,
            minutoSalida: null,
            goles: 1,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
        ],
      },
      '5688620': {
        codacta: '5688620',
        actaUrl: '',
        jornada: 3,
        fecha: '2026-10-04',
        local: 'FUNDACION AFE SENIOR',
        visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        targetTeamSide: 'visitante',
        targetTeamNameInActa: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'FUNDACION AFE SENIOR',
        golesLocal: 1,
        golesVisitante: 1,
        golesEquipo: 1,
        golesRival: 1,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        substitutionsRecordedCount: 0,
        extractedAt: '2026-10-19T12:00:00.000Z',
        players: [
          {
            playerKey: 'rffm:9001',
            codjugador: '9001',
            identitySource: 'codjugador',
            initials: 'L. P.',
            dorsal: '9',
            authorizedName: 'PEREZ, LUCIA',
            esPortera: false,
            esCapitana: false,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: 'completo',
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: null,
            minutoSalida: null,
            goles: 1,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
        ],
      },
    },
  };

  const partialReport = buildStatisticalReport({
    selectedClubTeam: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    selectedTeamId: 't-rayo',
    playerCache: partialCache,
  });

  assert.ok(partialReport);
  assert.equal(partialReport.individual.status, 'parcial'); // 2 of 3 actas
  assert.equal(partialReport.individual.minutesStatus, 'parcial'); // 1 complete, 1 incomplete
  assert.equal(partialReport.individual.completeMinutesMatchesCount, 1);
  assert.equal(partialReport.individual.incompleteMinutesMatchesCount, 1);
  // Minutes sum must be strictly 90 (from the single complete match), NOT estimated to 180
  assert.equal(partialReport.individual.players[0].minutosTotales, 90);
  assert.equal(partialReport.individual.players[0].goles, 2);
});

test('Youth privacy defaults hide full names in narrative & Infantil B vs unconfigured Cadete A stay completely isolated', () => {
  assert.equal(isSeniorCompetitionCategory('SENIOR FEMENINO', 'Tercera Federación'), true);
  assert.equal(isSeniorCompetitionCategory('INFANTIL B', 'Segunda Infantil - Grupo 50'), false);
  assert.equal(isSeniorCompetitionCategory('JUVENIL A', 'Preferente Juvenil'), false);

  const infantilCfg = getTeamCompetitionConfig('INFANTIL B');
  const infantilReport = buildStatisticalReport({
    selectedClubTeam: 'INFANTIL B',
    competitionConfig: infantilCfg,
    selectedTeamId: infantilCfg.rivals.find((r) => r.isMyTeam)?.id || infantilCfg.rivals[0]?.id,
    showFullNames: false,
    playerCache: {
      scopeKey: 't22::c26738324::g27306559::cod_inf',
      temporadaId: '22',
      competicionId: '26738324',
      grupoId: '27306559',
      canonicalTeamKey: 'cod_inf',
      teamDisplayName: 'INFANTIL B',
      matchDurationMinutes: 70,
      updatedAt: '2026-10-19T12:00:00.000Z',
      actasByCodacta: {
        '999111': {
          codacta: '999111',
          actaUrl: '',
          jornada: 1,
          fecha: '2026-10-04',
          local: 'FUNDACION AFE',
          visitante: 'RIVAL INFANTIL',
          targetTeamSide: 'local',
          targetTeamNameInActa: 'FUNDACION AFE',
          rivalTeamNameInActa: 'RIVAL INFANTIL',
          golesLocal: 2,
          golesVisitante: 0,
          golesEquipo: 2,
          golesRival: 0,
          actaCerrada: true,
          matchDurationMinutes: 70,
          teamIntegrityStatus: 'completo',
          substitutionsRecordedCount: 0,
          extractedAt: '2026-10-19T12:00:00.000Z',
          players: [
            {
              playerKey: 'rffm:555',
              codjugador: '555',
              identitySource: 'codjugador',
              initials: 'M. G. L.',
              dorsal: '7',
              authorizedName: 'GARCIA LOPEZ, MARCOS',
              esPortera: false,
              esCapitana: false,
              titular: true,
              suplente: false,
              partidoDisputado: true,
              minutosJugados: 70,
              integrityStatus: 'completo',
              intervals: [{ inMinute: 0, outMinute: 70 }],
              minutoEntrada: null,
              minutoSalida: null,
              goles: 2,
              tarjetasAmarillas: 0,
              doblesAmarillas: 0,
              tarjetasRojas: 0,
            },
          ],
        },
      },
    },
  });

  assert.ok(infantilReport);
  assert.equal(infantilReport.scope.matchDurationMinutes, 70);
  // Narrative must NOT expose minor's full name when showFullNames=false
  const joinedNarrative = [
    ...infantilReport.individual.narrative,
    ...infantilReport.conclusions.individual.map((c) => c.detail),
  ].join(' ');
  assert.equal(joinedNarrative.includes('Marcos'), false);
  assert.equal(joinedNarrative.includes('GARCIA'), false);
  assert.equal(joinedNarrative.includes('M. G. L.'), true);

  // Unconfigured Cadete A returns null (never leaks Infantil B baseline!)
  const cadeteCfg = getTeamCompetitionConfig('CADETE A');
  const cadeteReport = buildStatisticalReport({
    selectedClubTeam: 'CADETE A',
    competitionConfig: cadeteCfg,
    playerCache: null,
  });
  assert.equal(cadeteReport, null);
});
