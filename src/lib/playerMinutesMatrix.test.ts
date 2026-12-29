import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  buildMinutesExcelData,
  buildPlayerMinutesMatrix,
  createMinutesExcelWorkbook,
  type ClubMatchInput,
  type RosterPlayerInput,
} from './playerMinutesMatrix';
import type { TeamPlayerStatsCache } from '@/types/rffmPlayerStats';

const SENIOR_ROSTER: RosterPlayerInput[] = [
  {
    id: 'p1',
    codjugador: '1001',
    nombre: 'Lucía',
    apellidos: 'Martín Pérez',
    dorsal: '10',
    posicion: 'MEDIOCAMPISTA',
  },
  {
    id: 'p2',
    codjugador: '1002',
    nombre: 'Carla',
    apellidos: 'Gómez Ruiz',
    dorsal: '1',
    posicion: 'PORTERO',
  },
  {
    id: 'p3',
    codjugador: '1003',
    nombre: 'Elena',
    apellidos: 'Sánchez Díaz',
    dorsal: '7',
    posicion: 'DELANTERO',
  },
];

function makeRffmCache(): TeamPlayerStatsCache {
  return {
    scopeKey: 't22::c27786100::g27786685::eq24214439',
    temporadaId: '22',
    competicionId: '27786100',
    grupoId: '27786685',
    canonicalTeamKey: 'code_24214439',
    teamDisplayName: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
    matchDurationMinutes: 90,
    updatedAt: '2026-12-20T18:00:00.000Z',
    actasByCodacta: {
      '9001': {
        codacta: '9001',
        actaUrl: 'https://www.rffm.es/competiciones/acta?cod_acta=9001',
        jornada: 15,
        fecha: '13/12/2026',
        local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        visitante: 'CD GETAFE FEMENINO',
        golesLocal: 2,
        golesVisitante: 1,
        golesEquipo: 2,
        golesRival: 1,
        actaCerrada: true,
        substitutionsRecordedCount: 2,
        targetTeamSide: 'local',
        targetTeamNameInActa: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'CD GETAFE FEMENINO',
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        teamIntegrityReason: 'OK',
        extractedAt: '2026-12-20T18:00:00.000Z',
        players: [
          {
            playerKey: 'cod:1001',
            codjugador: '1001',
            identitySource: 'codjugador',
            initials: 'L.M.',
            authorizedName: 'MARTIN PEREZ, LUCIA',
            dorsal: '10',
            esPortera: false,
            esCapitana: false,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: 'completo',
            integrityReason: 'OK',
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: 0,
            minutoSalida: 90,
            goles: 1,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
          {
            playerKey: 'cod:1002',
            codjugador: '1002',
            identitySource: 'codjugador',
            initials: 'C.G.',
            authorizedName: 'GOMEZ RUIZ, CARLA',
            dorsal: '1',
            esPortera: true,
            esCapitana: true,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: 'completo',
            integrityReason: 'OK',
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: 0,
            minutoSalida: 90,
            goles: 0,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
          {
            playerKey: 'cod:1003',
            codjugador: '1003',
            identitySource: 'codjugador',
            initials: 'E.S.',
            authorizedName: 'SANCHEZ DIAZ, ELENA',
            dorsal: '7',
            esPortera: false,
            esCapitana: false,
            titular: false,
            suplente: true,
            partidoDisputado: false,
            minutosJugados: 0,
            integrityStatus: 'completo',
            integrityReason: 'Suplente sin entrar',
            intervals: [],
            minutoEntrada: null,
            minutoSalida: null,
            goles: 0,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
        ],
      },
      '9002': {
        codacta: '9002',
        actaUrl: 'https://www.rffm.es/competiciones/acta?cod_acta=9002',
        jornada: 16,
        fecha: '20/12/2026',
        local: 'OLIMPIA LAS ROZAS',
        visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        golesLocal: 0,
        golesVisitante: 0,
        golesEquipo: 0,
        golesRival: 0,
        actaCerrada: true,
        substitutionsRecordedCount: 1,
        targetTeamSide: 'visitante',
        targetTeamNameInActa: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
        rivalTeamNameInActa: 'OLIMPIA LAS ROZAS',
        matchDurationMinutes: 90,
        teamIntegrityStatus: 'completo',
        teamIntegrityReason: 'OK',
        extractedAt: '2026-12-20T18:00:00.000Z',
        players: [
          {
            playerKey: 'cod:1001',
            codjugador: '1001',
            identitySource: 'codjugador',
            initials: 'L.M.',
            authorizedName: 'MARTIN PEREZ, LUCIA',
            dorsal: '10',
            esPortera: false,
            esCapitana: false,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 72,
            integrityStatus: 'completo',
            integrityReason: 'OK',
            intervals: [{ inMinute: 0, outMinute: 72 }],
            minutoEntrada: 0,
            minutoSalida: 72,
            goles: 0,
            tarjetasAmarillas: 1,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
          {
            playerKey: 'cod:1002',
            codjugador: '1002',
            identitySource: 'codjugador',
            initials: 'C.G.',
            authorizedName: 'GOMEZ RUIZ, CARLA',
            dorsal: '1',
            esPortera: true,
            esCapitana: true,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: 'completo',
            integrityReason: 'OK',
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: 0,
            minutoSalida: 90,
            goles: 0,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
        ],
      },
    },
  };
}

test('Single source of truth guarantees sum(jornadaMinutes) === totalMinutos and excludes unplayed/postponed matches', () => {
  const matches: ClubMatchInput[] = [
    {
      id: 'm15',
      rival: 'CD GETAFE FEMENINO',
      fecha: '2026-12-13',
      estado: 'Finalizado',
      goles_favor: 2,
      goles_contra: 1,
      estadisticas: {
        rffm_meta: {
          source: 'rffm_calendar',
          temporadaId: '22',
          competicionId: '27786100',
          grupoId: '27786685',
          jornada: 15,
          appJornada: 1,
          codacta: '9001',
        },
      },
    },
    {
      id: 'm16',
      rival: 'OLIMPIA LAS ROZAS',
      fecha: '2026-12-20',
      estado: 'Finalizado',
      goles_favor: 0,
      goles_contra: 0,
      estadisticas: {
        rffm_meta: {
          source: 'rffm_calendar',
          temporadaId: '22',
          competicionId: '27786100',
          grupoId: '27786685',
          jornada: 16,
          appJornada: 2,
          codacta: '9002',
        },
      },
    },
    {
      id: 'm17-pending',
      rival: 'MADRID CFF C',
      fecha: 'Pendiente',
      estado: 'Programado',
      estadisticas: {
        rffm_meta: {
          source: 'rffm_calendar',
          temporadaId: '22',
          competicionId: '27786100',
          grupoId: '27786685',
          jornada: 17,
          appJornada: 3,
        },
      },
    },
  ];

  const matrix = buildPlayerMinutesMatrix({
    teamName: 'SENIOR FEMENINO',
    playersList: SENIOR_ROSTER,
    matchesList: matches,
    playerStatsCache: makeRffmCache(),
    todayIso: '2026-12-21',
  });

  // m17-pending must NOT appear as a confirmed 0-minute played column
  assert.equal(matrix.columns.length, 2);
  assert.equal(matrix.unplayedMatchesCount, 1);
  assert.deepEqual(
    matrix.columns.map((c) => c.shortLabel),
    ['J1', 'J2']
  );

  const lucia = matrix.rows.find((r) => r.playerId === 'p1')!;
  const carla = matrix.rows.find((r) => r.playerId === 'p2')!;
  const elena = matrix.rows.find((r) => r.playerId === 'p3')!;

  assert.equal(lucia.totalMinutos, 162);
  assert.equal(carla.totalMinutos, 180);
  // Elena stayed on bench in J15 (0') and not in J16 (0') -> must remain visible with 0 total minutes
  assert.equal(elena.totalMinutos, 0);

  // Strict single-source-of-truth invariant for every player row
  for (const row of matrix.rows) {
    const sumCells = matrix.columns.reduce(
      (acc, col) => acc + (row.cellsByMatchKey[col.matchKey]?.minutos ?? 0),
      0
    );
    assert.equal(sumCells, row.totalMinutos);
  }
});

test('Manual INFANTIL B minutes respect 70-minute regulation duration and keep missing actas null (not 0)', () => {
  const infantilRoster: RosterPlayerInput[] = [
    { id: 'ib1', nombre: 'Hugo', apellidos: 'López', dorsal: '9', posicion: 'DELANTERO' },
    { id: 'ib2', nombre: 'Mateo', apellidos: 'Vega', dorsal: '4', posicion: 'CENTRAL' },
  ];

  const infantilMatches: ClubMatchInput[] = [
    {
      id: 'ib-j1',
      rival: 'Vallecas CF',
      fecha: '2026-10-10',
      estado: 'Finalizado',
      goles_favor: 3,
      goles_contra: 1,
      estadisticas: {
        has_live_stats: true,
        minutos_control: { manualMinutesEnteredAtMs: 1700000000000 },
        jugadoras_stats: [
          { playerId: 'ib1', nombre: 'Hugo', apellidos: 'López', dorsal: '9', titular: true, minutos: 90 }, // Legacy 90 clamped to 70'
          { playerId: 'ib2', nombre: 'Mateo', apellidos: 'Vega', dorsal: '4', titular: false, suplente: true, minutos: 25 },
        ],
      },
    },
    {
      id: 'ib-j2-no-stats',
      rival: 'Retiro Sur',
      fecha: '2026-10-17',
      estado: 'Finalizado',
      goles_favor: 1,
      goles_contra: 0,
    },
  ];

  const matrix = buildPlayerMinutesMatrix({
    teamName: 'INFANTIL B',
    playersList: infantilRoster,
    matchesList: infantilMatches,
  });

  assert.equal(matrix.matchDurationMinutes, 70);
  assert.equal(matrix.columns.length, 2);

  const col1 = matrix.columns[0];
  const col2 = matrix.columns[1];
  assert.equal(col1.hasMinutesData, true);
  assert.equal(col1.primaryOrigin, 'manual');
  assert.equal(col2.hasMinutesData, false);
  assert.equal(col2.primaryOrigin, 'none');

  const hugo = matrix.rows.find((r) => r.playerId === 'ib1')!;
  const mateo = matrix.rows.find((r) => r.playerId === 'ib2')!;

  assert.equal(hugo.cellsByMatchKey[col1.matchKey].minutos, 70);
  assert.equal(hugo.cellsByMatchKey[col2.matchKey].minutos, null);
  assert.equal(hugo.totalMinutos, 70);

  assert.equal(mateo.cellsByMatchKey[col1.matchKey].minutos, 25);
  assert.equal(mateo.cellsByMatchKey[col2.matchKey].minutos, null);
  assert.equal(mateo.totalMinutos, 25);
});

test('Manual vs RFFM conflict never overwrites manual data and supports explicit resolution', () => {
  const manualEditedMatch: ClubMatchInput = {
    id: 'm15',
    rival: 'CD GETAFE FEMENINO',
    fecha: '2026-12-13',
    estado: 'Finalizado',
    goles_favor: 2,
    goles_contra: 1,
    estadisticas: {
      has_live_stats: true,
      minutos_control: { manualMinutesEnteredAtMs: 1700000000000 },
      jugadoras_stats: [
        { playerId: 'p1', nombre: 'Lucía', apellidos: 'Martín Pérez', dorsal: '10', titular: true, minutos: 85 },
        { playerId: 'p2', nombre: 'Carla', apellidos: 'Gómez Ruiz', dorsal: '1', titular: true, minutos: 90 },
      ],
      rffm_meta: {
        source: 'rffm_calendar',
        temporadaId: '22',
        competicionId: '27786100',
        grupoId: '27786685',
        jornada: 15,
        appJornada: 1,
        codacta: '9001',
      },
    },
  };

  const singleActaCache: TeamPlayerStatsCache = {
    ...makeRffmCache(),
    actasByCodacta: { '9001': makeRffmCache().actasByCodacta['9001'] },
  };

  // Before resolution: manual 85' is preserved, RFFM 90' is flagged as unresolved conflict
  const matrixWithConflict = buildPlayerMinutesMatrix({
    teamName: 'SENIOR FEMENINO',
    playersList: SENIOR_ROSTER,
    matchesList: [manualEditedMatch],
    playerStatsCache: singleActaCache,
  });

  assert.equal(matrixWithConflict.unresolvedConflicts.length, 1);
  assert.equal(matrixWithConflict.unresolvedConflicts[0].manualMinutes, 85);
  assert.equal(matrixWithConflict.unresolvedConflicts[0].rffmMinutes, 90);

  const luciaBefore = matrixWithConflict.rows.find((r) => r.playerId === 'p1')!;
  assert.equal(luciaBefore.totalMinutos, 85);
  assert.equal(luciaBefore.unresolvedConflictCount, 1);

  // Resolve choosing 'use_rffm'
  const resolvedMatch: ClubMatchInput = {
    ...manualEditedMatch,
    estadisticas: {
      ...manualEditedMatch.estadisticas,
      minutos_control: {
        ...manualEditedMatch.estadisticas?.minutos_control,
        resolutions: {
          p1: {
            choice: 'use_rffm',
            rffmMinutesAtResolution: 90,
            manualMinutesAtResolution: 85,
            updatedAtMs: Date.now(),
          },
        },
      },
    },
  };

  const matrixAfterResolution = buildPlayerMinutesMatrix({
    teamName: 'SENIOR FEMENINO',
    playersList: SENIOR_ROSTER,
    matchesList: [resolvedMatch],
    playerStatsCache: singleActaCache,
  });

  assert.equal(matrixAfterResolution.unresolvedConflicts.length, 0);
  const luciaAfter = matrixAfterResolution.rows.find((r) => r.playerId === 'p1')!;
  assert.equal(luciaAfter.totalMinutos, 90);
});

test('Excel workbook export generates Resumen general and Minutos por jornada sheets respecting active filters', () => {
  const matrix = buildPlayerMinutesMatrix({
    teamName: 'SENIOR FEMENINO',
    playersList: SENIOR_ROSTER,
    matchesList: [],
    playerStatsCache: makeRffmCache(),
  });

  const excelData = buildMinutesExcelData({
    rows: matrix.rows,
    columns: matrix.columns,
  });

  assert.equal(excelData.resumenGeneralRows.length, 3);
  assert.deepEqual(Object.keys(excelData.resumenGeneralRows[0]), [
    'Jugador',
    'Total de minutos',
    'Número de partidos disputados',
  ]);
  assert.deepEqual(excelData.minutosPorJornadaHeaders, [
    'Jugador',
    'J15',
    'J16',
    'Total acumulado',
  ]);

  const wb = createMinutesExcelWorkbook({
    rows: matrix.rows,
    columns: matrix.columns,
  });
  assert.deepEqual(wb.SheetNames, ['Resumen general', 'Minutos por jornada']);

  const sheet2Json = XLSX.utils.sheet_to_json<Record<string, any>>(wb.Sheets['Minutos por jornada']);
  const luciaRow = sheet2Json.find((r) => String(r.Jugador).includes('Lucía'))!;
  assert.equal(luciaRow['J15'], 90);
  assert.equal(luciaRow['J16'], 72);
  assert.equal(luciaRow['Total acumulado'], 162);
});

test('Manual INFANTIL B matches without rffm_meta coalesce with baseline/RFFM rounds (no J1/P2 duplicates or P-labels) and differentiate Amist./Copa/Sin J.', () => {
  const roster: RosterPlayerInput[] = [
    { id: 'ib1', nombre: 'Mario', apellidos: 'Montes Díaz', dorsal: '18', posicion: 'DELANTERO' },
    { id: 'ib2', nombre: 'Diego', apellidos: 'Muñoz Sánchez', dorsal: '8', posicion: 'MEDIO' },
  ];

  // Manual clubMatches added in Partidos.tsx WITHOUT rffm_meta using short rival names
  const manualMatches: ClubMatchInput[] = [
    {
      id: 'manual-1',
      rival: "Santa Mª Pilar 'C'",
      fecha: '2026-10-10',
      competicion: 'Liga',
      estado: 'Finalizado',
      goles_favor: 2,
      goles_contra: 1,
      estadisticas: {
        has_live_stats: true,
        minutos_control: { manualMinutesEnteredAtMs: 1700000000001 },
        jugadoras_stats: [
          { playerId: 'ib1', nombre: 'Mario', apellidos: 'Montes Díaz', dorsal: '18', titular: true, minutos: 65 },
          { playerId: 'ib2', nombre: 'Diego', apellidos: 'Muñoz Sánchez', dorsal: '8', titular: true, minutos: 70 },
        ],
      },
    },
    {
      id: 'manual-2',
      rival: "E.F. Carabanchel 'C'",
      fecha: '2026-10-17',
      competicion: 'Liga',
      estado: 'Finalizado',
      goles_favor: 0,
      goles_contra: 0,
      // Intentionally no manual player stats yet -> should inherit baseline J2 minutes inside ONE J2 column
    },
    {
      id: 'manual-3',
      rival: "Unión Elipa 'A'",
      fecha: '2026-10-24',
      competicion: 'Liga',
      estado: 'Finalizado',
      goles_favor: 0,
      goles_contra: 4,
    },
    {
      id: 'manual-4',
      rival: "Vallecas 'D'",
      fecha: '2026-10-31',
      competicion: 'Liga',
      estado: 'Finalizado',
      goles_favor: 1,
      goles_contra: 1,
    },
    {
      id: 'manual-amistoso',
      rival: 'CD Rival Amistoso',
      fecha: '2026-10-21', // Chronologically between J2 (17/10) and J3 (24/10)
      competicion: 'Amistoso',
      estado: 'Finalizado',
      estadisticas: {
        has_live_stats: true,
        minutos_control: { manualMinutesEnteredAtMs: 1700000000002 },
        jugadoras_stats: [
          { playerId: 'ib1', nombre: 'Mario', apellidos: 'Montes Díaz', dorsal: '18', titular: true, minutos: 35 },
        ],
      },
    },
    {
      id: 'manual-copa',
      rival: 'Torneo Madrid',
      fecha: '2026-11-04', // Between J4 (31/10) and J5 (07/11)
      competicion: 'Copa',
      estado: 'Finalizado',
    },
    {
      id: 'manual-sin-acta',
      rival: 'Rival Desconocido',
      fecha: '2026-11-14', // After J5 without matching any official RFFM jornada
      competicion: 'Liga',
      estado: 'Finalizado',
    },
  ];

  // Baseline J1..J5 actasDb using official RFFM team names & DD/MM/YYYY dates
  const actasDb: any = {
    teamName: 'INFANTIL B',
    categoryName: 'Infantil',
    temporada: '2026-2027',
    updatedAt: '2026-11-10T00:00:00Z',
    rivalsSummary: {},
    actas: [],
    playersSummary: {
      '18': {
        nombreCompleto: 'MONTES DIAZ, MARIO',
        nombreCorto: 'Mario M.',
        dorsal: '18',
        convocatorias: 5,
        titularidades: 5,
        suplencias: 0,
        minutos: 350,
        goles: 1,
        amarillas: 0,
        rojas: 0,
        estaSancionado: false,
        partidosSancion: 0,
        motivoSancion: '',
        esApercibido: false,
        partidos: [
          { jornada: 1, rival: "C.P. SANTA MARIA DEL PILAR 'C'", fecha: '10/10/2026', titular: true, minutos: 70, goles: 1, amarillas: 0, rojas: 0, codacta: '5649869' },
          { jornada: 2, rival: "A.D. ESCUELA DE FUTBOL DE CARABANCHEL 'C'", fecha: '17/10/2026', titular: true, minutos: 50, goles: 0, amarillas: 0, rojas: 0, codacta: '5649876' },
          { jornada: 3, rival: "C.D. UNION ELIPA 'A'", fecha: '24/10/2026', titular: true, minutos: 70, goles: 0, amarillas: 0, rojas: 0, codacta: '5649882' },
          { jornada: 4, rival: "VALLECAS C.F. 'D'", fecha: '31/10/2026', titular: true, minutos: 70, goles: 0, amarillas: 0, rojas: 0, codacta: '5649889' },
          { jornada: 5, rival: "C.D. ASOC RETIRO SUR 'C'", fecha: '07/11/2026', titular: true, minutos: 70, goles: 0, amarillas: 0, rojas: 0, codacta: '5649895' },
        ],
      },
      '8': {
        nombreCompleto: 'MUÑOZ SANCHEZ, DIEGO',
        nombreCorto: 'Diego M.',
        dorsal: '8',
        convocatorias: 5,
        titularidades: 5,
        suplencias: 0,
        minutos: 350,
        goles: 0,
        amarillas: 1,
        rojas: 0,
        estaSancionado: false,
        partidosSancion: 0,
        motivoSancion: '',
        esApercibido: false,
        partidos: [
          { jornada: 1, rival: "C.P. SANTA MARIA DEL PILAR 'C'", fecha: '10/10/2026', titular: true, minutos: 70, goles: 0, amarillas: 0, rojas: 0, codacta: '5649869' },
          { jornada: 2, rival: "A.D. ESCUELA DE FUTBOL DE CARABANCHEL 'C'", fecha: '17/10/2026', titular: true, minutos: 70, goles: 0, amarillas: 1, rojas: 0, codacta: '5649876' },
          { jornada: 3, rival: "C.D. UNION ELIPA 'A'", fecha: '24/10/2026', titular: true, minutos: 70, goles: 0, amarillas: 0, rojas: 0, codacta: '5649882' },
          { jornada: 4, rival: "VALLECAS C.F. 'D'", fecha: '31/10/2026', titular: true, minutos: 70, goles: 0, amarillas: 0, rojas: 0, codacta: '5649889' },
          { jornada: 5, rival: "C.D. ASOC RETIRO SUR 'C'", fecha: '07/11/2026', titular: true, minutos: 70, goles: 0, amarillas: 0, rojas: 0, codacta: '5649895' },
        ],
      },
    },
  };

  const matrix = buildPlayerMinutesMatrix({
    teamName: 'INFANTIL B',
    playersList: roster,
    matchesList: manualMatches,
    actasDb,
  });

  // Must produce 8 unified chronological columns (J1..J5 + Amist. + Copa + Sin J.), ZERO duplicates & ZERO P-labels
  assert.deepEqual(
    matrix.columns.map((c) => c.shortLabel),
    ['J1', 'J2', 'Amist.', 'J3', 'J4', 'Copa', 'J5', 'Sin J.']
  );
  for (const col of matrix.columns) {
    assert.ok(!/^P\d+$/.test(col.shortLabel), `Unexpected internal P label: ${col.shortLabel}`);
  }

  const officialCols = matrix.columns.filter((c) => c.hasOfficialJornada);
  assert.deepEqual(
    officialCols.map((c) => c.jornadaNumber),
    [1, 2, 3, 4, 5]
  );

  const nonOfficialCols = matrix.columns.filter((c) => !c.hasOfficialJornada);
  assert.deepEqual(
    nonOfficialCols.map((c) => ({ shortLabel: c.shortLabel, subLabel: c.subLabel, jornadaNumber: c.jornadaNumber })),
    [
      { shortLabel: 'Amist.', subLabel: '21/10', jornadaNumber: 0 },
      { shortLabel: 'Copa', subLabel: '04/11', jornadaNumber: 0 },
      { shortLabel: 'Sin J.', subLabel: '14/11', jornadaNumber: 0 },
    ]
  );

  const mario = matrix.rows.find((r) => r.playerId === 'ib1')!;
  // J1 manual (65') + J2 baseline (50') + Amistoso (35') + J3..J5 baseline (70+70+70) = 360 (NOT double-counted!)
  assert.equal(mario.totalMinutos, 360);
  for (const row of matrix.rows) {
    const sum = matrix.columns.reduce(
      (acc, col) => acc + (row.cellsByMatchKey[col.matchKey]?.minutos ?? 0),
      0
    );
    assert.equal(sum, row.totalMinutos);
  }
});

