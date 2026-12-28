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

import {
  findNextScheduledMatch,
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

beforeEach(() => {
  memoryStore.clear();
});

function makePlayer(
  idx: number,
  options: {
    titular: boolean;
    partidoDisputado?: boolean;
    esPortera?: boolean;
    minutosJugados?: number | null;
    integrityStatus?: PlayerMatchAppearance['integrityStatus'];
    minutoEntrada?: number | null;
    minutoSalida?: number | null;
  }
): PlayerMatchAppearance {
  const cod = String(1000 + idx);
  const played = options.partidoDisputado ?? options.titular;
  return {
    playerKey: `rffm:${cod}`,
    codjugador: cod,
    identitySource: 'codjugador',
    initials: `J. ${idx}.`,
    dorsal: String(idx),
    authorizedName: `APELLIDO${idx}, NOMBRE${idx}`,
    esPortera: Boolean(options.esPortera),
    esCapitana: idx === 4,
    titular: options.titular,
    suplente: !options.titular,
    partidoDisputado: played,
    minutosJugados:
      options.minutosJugados !== undefined
        ? options.minutosJugados
        : options.titular
          ? 90
          : played
            ? 20
            : 0,
    integrityStatus: options.integrityStatus ?? 'completo',
    intervals: [],
    minutoEntrada: options.minutoEntrada ?? null,
    minutoSalida: options.minutoSalida ?? null,
    goles: 0,
    tarjetasAmarillas: 0,
    doblesAmarillas: 0,
    tarjetasRojas: 0,
  };
}

function makeActa(
  jornada: number,
  players: PlayerMatchAppearance[],
  options?: {
    teamIntegrityStatus?: TeamActaPlayerExtraction['teamIntegrityStatus'];
    fecha?: string;
    rivalName?: string;
    local?: boolean;
  }
): TeamActaPlayerExtraction {
  const codacta = String(800000 + jornada);
  const isLocal = options?.local ?? jornada % 2 === 1;
  const target = 'RIVAL ANALIZADO CF';
  const rival = options?.rivalName ?? `OPONENTE J${jornada}`;
  return {
    codacta,
    actaUrl: `https://www.rffm.es/acta-partido/${codacta}`,
    jornada,
    fecha: options?.fecha ?? `2026-10-${String(jornada).padStart(2, '0')}`,
    local: isLocal ? target : rival,
    visitante: isLocal ? rival : target,
    targetTeamSide: isLocal ? 'local' : 'visitante',
    targetTeamNameInActa: target,
    rivalTeamNameInActa: rival,
    golesLocal: 1,
    golesVisitante: 0,
    golesEquipo: isLocal ? 1 : 0,
    golesRival: isLocal ? 0 : 1,
    actaCerrada: true,
    matchDurationMinutes: 90,
    teamIntegrityStatus: options?.teamIntegrityStatus ?? 'completo',
    substitutionsRecordedCount: 2,
    players,
    extractedAt: '2026-11-20T12:00:00.000Z',
  };
}

function makeBaseConfig(overrides?: Partial<TeamCompetitionConfig>): TeamCompetitionConfig {
  const targetTeam: RivalTeam = {
    id: 'team-rival-1',
    codequipo: '501',
    name: 'RIVAL ANALIZADO CF',
    shortName: 'Rival CF',
    crestUrl: '',
    isMyTeam: false,
    position: 2,
    points: 20,
    matchesPlayed: 10,
    won: 6,
    drawn: 2,
    lost: 2,
    goalsFor: 18,
    goalsAgainst: 9,
  };

  const otherTeam: RivalTeam = {
    id: 'team-afe',
    codequipo: '502',
    name: 'FUNDACION AFE SENIOR',
    shortName: 'AFE',
    crestUrl: '',
    isMyTeam: true,
    position: 1,
    points: 24,
    matchesPlayed: 10,
    won: 8,
    drawn: 0,
    lost: 2,
    goalsFor: 25,
    goalsAgainst: 7,
  };

  return {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Preferente Femenina - Grupo 1',
    temporada: '2026-2027',
    temporadaId: '22',
    competicionId: '30001',
    grupoId: '40001',
    matchDurationMinutes: 90,
    halfDurationMinutes: 45,
    federationName: 'RFFM',
    urlCalendario: '',
    urlClasificacion: '',
    rivals: [otherTeam, targetTeam],
    matches: [
      {
        id: 'm10',
        jornada: 10,
        fecha: '2026-11-08',
        hora: '12:00',
        campo: 'Municipal Norte',
        local: 'RIVAL ANALIZADO CF',
        visitante: 'ATLETICO SUR',
        codEquipoLocal: '501',
        codEquipoVisitante: '503',
        golesLocal: '2',
        golesVisitante: '1',
        codacta: '800010',
        actaUrl: '',
        disputado: true,
      },
      {
        id: 'm11',
        jornada: 11,
        fecha: '2026-11-15',
        hora: '17:30',
        campo: 'Polideportivo AFE',
        local: 'FUNDACION AFE SENIOR',
        visitante: 'RIVAL ANALIZADO CF',
        codEquipoLocal: '502',
        codEquipoVisitante: '501',
        golesLocal: '',
        golesVisitante: '',
        codacta: '',
        actaUrl: '',
        disputado: false,
      },
    ],
    jornadasDisputadas: [10],
    updatedAt: '2026-11-10T12:00:00.000Z',
    ...overrides,
  };
}

function makeCache(
  actas: TeamActaPlayerExtraction[],
  overrides?: Partial<TeamPlayerStatsCache>
): TeamPlayerStatsCache {
  const actasByCodacta: Record<string, TeamActaPlayerExtraction> = {};
  for (const a of actas) {
    actasByCodacta[a.codacta] = a;
  }
  return {
    scopeKey: 't22::c30001::g40001::cod_501',
    temporadaId: '22',
    competicionId: '30001',
    grupoId: '40001',
    canonicalTeamKey: 'cod_501',
    teamDisplayName: 'RIVAL ANALIZADO CF',
    matchDurationMinutes: 90,
    updatedAt: '2026-11-10T12:00:00.000Z',
    actasByCodacta,
    ...overrides,
  };
}

test('1. Selects 11 probable starters (1 GK + 10 outfield) and ranks alternatives correctly', () => {
  const cfg = makeBaseConfig();
  const target = cfg.rivals[1];

  // 14 squad players: #1 GK, #2-#11 regular starters, #12 backup GK, #13-#14 regular subs
  const actas: TeamActaPlayerExtraction[] = [];
  for (let j = 6; j <= 10; j += 1) {
    const players: PlayerMatchAppearance[] = [
      makePlayer(1, { titular: true, esPortera: true, minutosJugados: 90 }),
      ...Array.from({ length: 10 }, (_, k) =>
        makePlayer(k + 2, { titular: true, esPortera: false, minutosJugados: 85 })
      ),
      makePlayer(12, { titular: false, partidoDisputado: false, esPortera: true, minutosJugados: 0 }),
      makePlayer(13, { titular: false, partidoDisputado: true, esPortera: false, minutosJugados: 20, minutoEntrada: 70 }),
      makePlayer(14, { titular: false, partidoDisputado: true, esPortera: false, minutosJugados: 15, minutoEntrada: 75 }),
    ];
    actas.push(makeActa(j, players));
  }

  const prediction = predictProbableStartingLineup({
    targetTeam: target,
    competitionConfig: cfg,
    playerCache: makeCache(actas),
  });

  assert.equal(prediction.hasSufficientData, true);
  assert.equal(prediction.nextMatch.found, true);
  assert.equal(prediction.nextMatch.jornada, 11);
  assert.equal(prediction.nextMatch.rivalName, 'FUNDACION AFE SENIOR');
  assert.equal(prediction.nextMatch.esLocal, false);
  assert.equal(prediction.lastActaJornadaUsed, 10);

  assert.equal(prediction.starters.length, 11);
  assert.equal(prediction.starters.filter((p) => p.esPortera).length, 1);
  assert.equal(prediction.starters[0].codjugador, '1001');
  assert.equal(prediction.starters[0].reliablePositionLabel, 'POR');

  assert.equal(prediction.alternatives.length, 3);
  assert.ok(
    prediction.starters.every((s) => s.probabilidadTitularidadPct > prediction.alternatives[0].probabilidadTitularidadPct)
  );
  assert.equal(prediction.overallConfidence, 'alta');
});

test('2. Weights last 5 matches heavily over stale early-season accumulated minutes', () => {
  const cfg = makeBaseConfig();
  const target = cfg.rivals[1];

  const actas: TeamActaPlayerExtraction[] = [];

  // Rounds 1-10: Player 20 (veteran) starts every match (900 mins total); Player 21 barely plays (0 starts)
  for (let j = 1; j <= 10; j += 1) {
    const players: PlayerMatchAppearance[] = [
      makePlayer(1, { titular: true, esPortera: true, minutosJugados: 90 }),
      ...Array.from({ length: 9 }, (_, k) =>
        makePlayer(k + 2, { titular: true, minutosJugados: 90 })
      ),
      makePlayer(20, { titular: true, minutosJugados: 90 }),
      makePlayer(21, { titular: false, partidoDisputado: false, minutosJugados: 0 }),
    ];
    actas.push(makeActa(j, players));
  }

  // Rounds 11-15 (last 5): Player 21 takes over as 90' starter (450 mins < 900!), Player 20 drops to unused sub
  for (let j = 11; j <= 15; j += 1) {
    const players: PlayerMatchAppearance[] = [
      makePlayer(1, { titular: true, esPortera: true, minutosJugados: 90 }),
      ...Array.from({ length: 9 }, (_, k) =>
        makePlayer(k + 2, { titular: true, minutosJugados: 90 })
      ),
      makePlayer(21, { titular: true, minutosJugados: 90 }),
      makePlayer(20, { titular: false, partidoDisputado: false, minutosJugados: 0 }),
    ];
    actas.push(makeActa(j, players));
  }

  const prediction = predictProbableStartingLineup({
    targetTeam: target,
    competitionConfig: cfg,
    playerCache: makeCache(actas),
  });

  const starterKeys = new Set(prediction.starters.map((p) => p.codjugador));
  assert.equal(starterKeys.has('1021'), true);
  assert.equal(starterKeys.has('1020'), false);

  const p21 = prediction.starters.find((p) => p.codjugador === '1021')!;
  const p20 = prediction.alternatives.find((p) => p.codjugador === '1020')!;
  assert.equal(p21.titularidadesUltimos5, 5);
  assert.equal(p20.titularidadesUltimos5, 0);
  assert.ok(p21.probabilidadTitularidadPct > 75);
  assert.ok(p20.probabilidadTitularidadPct < 25);
});

test('3. Handles players with very few minutes cleanly without NaN or distorted promotion', () => {
  const cfg = makeBaseConfig();
  const target = cfg.rivals[1];

  const actas: TeamActaPlayerExtraction[] = [];
  for (let j = 1; j <= 5; j += 1) {
    const players: PlayerMatchAppearance[] = [
      makePlayer(1, { titular: true, esPortera: true, minutosJugados: 90 }),
      ...Array.from({ length: 10 }, (_, k) =>
        makePlayer(k + 2, { titular: true, minutosJugados: 80 })
      ),
      // Player 30 plays only 4 total minutes across 5 matches (came on at 89' in J5)
      makePlayer(30, {
        titular: false,
        partidoDisputado: j === 5,
        minutosJugados: j === 5 ? 4 : 0,
        minutoEntrada: j === 5 ? 86 : null,
      }),
    ];
    actas.push(makeActa(j, players));
  }

  const prediction = predictProbableStartingLineup({
    targetTeam: target,
    competitionConfig: cfg,
    playerCache: makeCache(actas),
  });

  const p30 = prediction.alternatives.find((p) => p.codjugador === '1030');
  assert.ok(p30);
  assert.equal(p30.minutosDisputados, 4);
  assert.equal(Number.isNaN(p30.probabilidadTitularidadPct), false);
  assert.equal(p30.confidenceLevel, 'baja');
  assert.ok(p30.probabilidadTitularidadPct < 20);
});

test('4. Never invents outfield positions or tactical formations when RFFM actas lack field positions', () => {
  const cfg = makeBaseConfig();
  const target = cfg.rivals[1];

  const actas = [1, 2, 3, 4, 5].map((j) =>
    makeActa(j, [
      makePlayer(1, { titular: true, esPortera: true }),
      ...Array.from({ length: 10 }, (_, k) => makePlayer(k + 2, { titular: true, esPortera: false })),
    ])
  );

  const prediction = predictProbableStartingLineup({
    targetTeam: target,
    competitionConfig: cfg,
    playerCache: makeCache(actas),
  });

  assert.equal(prediction.formationSupported, false);
  assert.equal(prediction.formationLabel, null);
  assert.ok(prediction.formationNote.includes('portero="1"'));

  const gk = prediction.starters.find((p) => p.esPortera);
  const outfield = prediction.starters.filter((p) => !p.esPortera);
  assert.equal(gk?.reliablePositionLabel, 'POR');
  assert.equal(outfield.length, 10);
  assert.ok(outfield.every((p) => p.reliablePositionLabel === null));
});

test('5. Handles teams with incomplete minutes actas, small sample (<5), and empty actas safely', () => {
  const cfg = makeBaseConfig();
  const target = cfg.rivals[1];

  // Case A: Empty actas -> insufficient data, zero fabricated players
  const emptyPrediction = predictProbableStartingLineup({
    targetTeam: target,
    competitionConfig: cfg,
    playerCache: makeCache([]),
  });
  assert.equal(emptyPrediction.hasSufficientData, false);
  assert.equal(emptyPrediction.starters.length, 0);
  assert.ok(emptyPrediction.insufficiencyReason);

  // Case B: 2 actas with incomplete minutes (minutosJugados: null) and only 9 players
  const incompleteActas = [1, 2].map((j) =>
    makeActa(
      j,
      [
        makePlayer(1, {
          titular: true,
          esPortera: true,
          minutosJugados: null,
          integrityStatus: 'incompleto_cambios_sin_minuto',
        }),
        ...Array.from({ length: 8 }, (_, k) =>
          makePlayer(k + 2, {
            titular: true,
            minutosJugados: null,
            integrityStatus: 'incompleto_cambios_sin_minuto',
          })
        ),
      ],
      { teamIntegrityStatus: 'incompleto_cambios_sin_minuto' }
    )
  );

  const partialPrediction = predictProbableStartingLineup({
    targetTeam: target,
    competitionConfig: cfg,
    playerCache: makeCache(incompleteActas),
  });

  assert.equal(partialPrediction.hasSufficientData, true);
  assert.equal(partialPrediction.actasAnalyzedCount, 2);
  assert.equal(partialPrediction.actasCompleteMinutesCount, 0);
  assert.equal(partialPrediction.actasIncompleteMinutesCount, 2);
  assert.equal(partialPrediction.starters.length, 9);
  assert.equal(partialPrediction.overallConfidence, 'baja');
  assert.ok(partialPrediction.starters.every((p) => p.minutosDisputados === null));
  assert.ok(partialPrediction.reliabilityNotes.some((n) => n.includes('minutaje incompleto')));
});

test('6. Reports clear informative state when calendar has no upcoming match', () => {
  const allPlayedCfg = makeBaseConfig({
    matches: [
      {
        id: 'm10',
        jornada: 10,
        fecha: '2026-11-08',
        hora: '12:00',
        campo: 'Municipal Norte',
        local: 'RIVAL ANALIZADO CF',
        visitante: 'ATLETICO SUR',
        codEquipoLocal: '501',
        codEquipoVisitante: '503',
        golesLocal: '2',
        golesVisitante: '1',
        codacta: '800010',
        actaUrl: '',
        disputado: true,
      },
    ],
  });

  const next = findNextScheduledMatch(allPlayedCfg.rivals[1], allPlayedCfg);
  assert.equal(next.found, false);
  assert.ok(next.reasonIfMissing?.includes('disputados'));

  const noCalCfg = makeBaseConfig({ matches: [] });
  const nextEmpty = findNextScheduledMatch(noCalCfg.rivals[1], noCalCfg);
  assert.equal(nextEmpty.found, false);
  assert.ok(nextEmpty.reasonIfMissing?.includes('calendario'));
});

test('7. Enforces strict isolation across teams and competitions and integrates cleanly into StatisticalReport', () => {
  const cfgCompA = makeBaseConfig({
    competicionId: '30001',
    grupoId: '40001',
  });
  const cfgCompB = makeBaseConfig({
    teamName: 'JUVENIL A',
    categoryName: 'Preferente Juvenil',
    competicionId: '99999',
    grupoId: '88888',
  });

  const actasCompA = [1, 2, 3, 4, 5].map((j) =>
    makeActa(j, [
      makePlayer(1, { titular: true, esPortera: true }),
      ...Array.from({ length: 10 }, (_, k) => makePlayer(k + 2, { titular: true })),
    ])
  );

  // Passing Comp A's playerCache into Comp B must be isolated and rejected!
  const crossCompPrediction = predictProbableStartingLineup({
    targetTeam: cfgCompB.rivals[1],
    competitionConfig: cfgCompB,
    playerCache: makeCache(actasCompA),
  });
  assert.equal(crossCompPrediction.hasSufficientData, false);
  assert.equal(crossCompPrediction.starters.length, 0);
  assert.ok(crossCompPrediction.insufficiencyReason?.includes('aislada'));

  // Passing Team AFE (cod 502) with Rival CF (cod 501) cache must also be isolated!
  const crossTeamPrediction = predictProbableStartingLineup({
    targetTeam: cfgCompA.rivals[0], // AFE codequipo 502
    competitionConfig: cfgCompA,
    playerCache: makeCache(actasCompA), // cod_501
  });
  assert.equal(crossTeamPrediction.hasSufficientData, false);
  assert.equal(crossTeamPrediction.starters.length, 0);

  // Full integration through buildStatisticalReport attaches probableLineup cleanly
  const report = buildStatisticalReport({
    selectedClubTeam: 'SENIOR FEMENINO',
    competitionConfig: cfgCompA,
    selectedTeamId: 'team-rival-1',
    playerCache: makeCache(actasCompA),
    showFullNames: true,
  });
  assert.ok(report);
  assert.equal(report.probableLineup.starters.length, 11);
  assert.equal(report.probableLineup.nextMatch.found, true);
  assert.equal(report.probableLineup.nextMatch.jornada, 11);
});

test('8. Detects J15 scheduled match for SENIOR FEMENINO even when future RFFM rounds carry pre-assigned codacta', () => {
  const rayo: RivalTeam = {
    id: 'rffm-team-24214439',
    codequipo: '24214439',
    name: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
    shortName: "FUNDACION RAYO VALLECA",
    crestUrl: '',
    isMyTeam: true,
    position: 3,
    matchesPlayed: 13,
  };
  const sanse: RivalTeam = {
    id: 'rffm-team-526558',
    codequipo: '526558',
    name: 'JUVENTUD SANSE',
    shortName: 'JUVENTUD SANSE',
    crestUrl: '',
    isMyTeam: false,
    position: 8,
    matchesPlayed: 14,
  };

  const cfg: TeamCompetitionConfig = {
    ...makeBaseConfig(),
    teamName: 'SENIOR FEMENINO',
    categoryName: 'TERCERA FEDERACION FEMENINA - GRUPO 7',
    competicionId: '27786100',
    grupoId: '27786685',
    rivals: [rayo, sanse],
    jornadasDisputadas: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
    matches: [
      {
        id: 'acta-5688838',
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
        codacta: '5688838',
        actaUrl: 'https://www.rffm.es/acta-partido/5688838',
        disputado: true,
      },
      {
        id: 'acta-5688845',
        jornada: 15,
        fecha: '10-01-2027',
        hora: '11:00',
        campo: 'CIUDAD DPTVA. FUND. RAYO VALLECANO 4 (HA)(HA)',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'JUVENTUD SANSE',
        codEquipoLocal: '24214439',
        codEquipoVisitante: '526558',
        golesLocal: '',
        golesVisitante: '',
        codacta: '5688845',
        actaUrl: 'https://www.rffm.es/acta-partido/5688845',
        disputado: false,
      },
      {
        id: 'acta-5688855',
        jornada: 16,
        fecha: '17-01-2027',
        hora: '12:30',
        campo: 'MUNICIPAL HORTALEZA',
        local: "A.D. SPORTING HORTALEZA 'A'",
        visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        codEquipoLocal: '999999',
        codEquipoVisitante: '24214439',
        golesLocal: '',
        golesVisitante: '',
        codacta: '5688855',
        actaUrl: 'https://www.rffm.es/acta-partido/5688855',
        disputado: false,
      },
    ],
  };

  const next = findNextScheduledMatch(rayo, cfg);
  assert.equal(next.found, true);
  assert.equal(next.jornada, 15);
  assert.equal(next.fecha, '10-01-2027');
  assert.equal(next.hora, '11:00');
  assert.equal(next.rivalName, 'JUVENTUD SANSE');
  assert.equal(next.esLocal, true);
  assert.equal(next.status, 'pendiente');
});
