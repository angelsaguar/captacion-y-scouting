import assert from 'node:assert/strict';
import test from 'node:test';
import type { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import { findMatchesNeedingCloudSync, mergeMatchRecords } from './firestoreMatches';
import {
  buildRffmStableMatchIdentifiers,
  extractOfficialLeagueMatchesForTeam,
  formatMatchDateDisplay,
  isOfficialSeniorFemeninoScope,
  normalizeRffmDateToIso,
  reconcileOfficialLeagueMatchesFromCalendar,
  resolveAppDisplayJornada,
  resolveOfficialMatchScore,
  SENIOR_FEMENINO_RFFM_TARGET,
} from './rffmTeamMatchesImporter';

function buildSample30JornadaConfig(): TeamCompetitionConfig {
  const matches: MatchActaRecord[] = [];
  const ourCode = SENIOR_FEMENINO_RFFM_TARGET.codequipo;
  const ourName = SENIOR_FEMENINO_RFFM_TARGET.rffmTeamName;
  const rayoCrest = 'https://rffm.example.com/crests/rayo-b.png';

  for (let j = 1; j <= 30; j++) {
    // Round 10 is a BYE round (-1 / EQUIPO FUERA)
    if (j === 10) {
      matches.push({
        jornada: j,
        codacta: '',
        fecha: '01-12-2026',
        hora: '',
        campo: '',
        local: ourName,
        visitante: 'EQUIPO FUERA',
        codEquipoLocal: ourCode,
        codEquipoVisitante: '-1',
        golesLocal: '',
        golesVisitante: '',
        disputado: false,
        actaUrl: '',
        escudoLocal: rayoCrest,
        escudoVisitante: '',
      });
    } else {
      const isHome = j % 2 === 1;
      const day = String(((j - 1) % 28) + 1).padStart(2, '0');
      const month = j <= 14 ? '11' : '02';
      const year = j <= 14 ? '2026' : '2027';
      const rivalName = `C.D. RIVAL ${((j - 1) % 15) + 1}`;
      const rivalCode = `900${String((j - 1) % 15).padStart(2, '0')}`;

      matches.push({
        jornada: j,
        codacta: j <= 20 ? `ACTA_${1000 + j}` : '',
        fecha: j === 30 ? '' : `${day}-${month}-${year}`,
        hora: j === 25 ? '' : '11:30',
        campo: isHome ? 'CIUDAD DEPORTIVA RAYO' : `CAMPO MUNICIPAL ${j}`,
        local: isHome ? ourName : rivalName,
        visitante: isHome ? rivalName : ourName,
        codEquipoLocal: isHome ? ourCode : rivalCode,
        codEquipoVisitante: isHome ? rivalCode : ourCode,
        golesLocal: j <= 14 ? '2' : '',
        golesVisitante: j <= 14 ? '1' : '',
        disputado: j <= 14,
        actaUrl: '',
        escudoLocal: isHome ? rayoCrest : `https://rffm.example.com/crests/rival-${(j - 1) % 15}.png`,
        escudoVisitante: isHome ? '' : rayoCrest,
      });
    }

    // Add unrelated match in the same group that must be ignored
    matches.push({
      jornada: j,
      codacta: `OTHER_${j}`,
      fecha: '10-01-2027',
      hora: '12:00',
      campo: 'CAMPO LEGANES',
      local: 'C.D. LEGANES',
      visitante: 'ATLETICO DE MADRID C',
      codEquipoLocal: '7771',
      codEquipoVisitante: '7772',
      golesLocal: '',
      golesVisitante: '',
      disputado: false,
      actaUrl: '',
    });
  }

  return {
    teamName: 'SENIOR FEMENINO',
    categoryName: 'Preferente Femenina - Grupo 1',
    temporada: '2026-2027',
    temporadaId: SENIOR_FEMENINO_RFFM_TARGET.temporadaId,
    competicionId: SENIOR_FEMENINO_RFFM_TARGET.competicionId,
    grupoId: SENIOR_FEMENINO_RFFM_TARGET.grupoId,
    federationName: 'RFFM (Real Federación de Fútbol de Madrid)',
    urlCalendario: 'https://www.rffm.es/competicion/calendario?temporada=22&competicion=27786100&grupo=27786685',
    urlClasificacion: '',
    updatedAt: '2026-12-28T00:00:00.000Z',
    rivals: [
      {
        id: 'riv-rayo',
        name: ourName,
        shortName: 'RAYO B',
        codequipo: ourCode,
        crestUrl: rayoCrest,
        isMyTeam: true,
      },
      {
        id: 'riv-1',
        name: 'C.D. RIVAL 1',
        shortName: 'RIVAL 1',
        codequipo: '90000',
        crestUrl: 'https://rffm.example.com/crests/fallback-rival-1.png',
      },
    ],
    matches,
  };
}

test('date normalization and display formatting preserve ISO storage and Spanish UI display', () => {
  assert.equal(normalizeRffmDateToIso('10-01-2027'), '2027-01-10');
  assert.equal(normalizeRffmDateToIso('2027-01-10'), '2027-01-10');
  assert.equal(normalizeRffmDateToIso(''), 'Pendiente');
  assert.equal(formatMatchDateDisplay('2027-01-10'), '10/01/2027');
  assert.equal(formatMatchDateDisplay('Pendiente'), 'Fecha pendiente');
});

test('maps RFFM J15..J30 to App J1..J16 only for SENIOR FEMENINO while leaving J1..J14 null and other teams unchanged', () => {
  const scope = {
    teamName: 'SENIOR FEMENINO',
    temporadaId: SENIOR_FEMENINO_RFFM_TARGET.temporadaId,
    competicionId: SENIOR_FEMENINO_RFFM_TARGET.competicionId,
    grupoId: SENIOR_FEMENINO_RFFM_TARGET.grupoId,
  };

  assert.equal(resolveAppDisplayJornada(1, scope), null);
  assert.equal(resolveAppDisplayJornada(14, scope), null);
  assert.equal(resolveAppDisplayJornada(15, scope), 1);
  assert.equal(resolveAppDisplayJornada(16, scope), 2);
  assert.equal(resolveAppDisplayJornada(17, scope), 3);
  assert.equal(resolveAppDisplayJornada(30, scope), 16);

  // Other teams or competitions keep original round numbering untouched
  assert.equal(resolveAppDisplayJornada(15, { ...scope, teamName: 'INFANTIL B' }), 15);
  assert.equal(resolveAppDisplayJornada(15, { ...scope, competicionId: '99999999' }), 15);
});

test('strictly scopes automatic generation to SENIOR FEMENINO + target RFFM competition/group', () => {
  const cfg = buildSample30JornadaConfig();
  assert.equal(isOfficialSeniorFemeninoScope('SENIOR FEMENINO', cfg), true);
  assert.equal(isOfficialSeniorFemeninoScope('INFANTIL B', cfg), false);
  assert.equal(isOfficialSeniorFemeninoScope('CADETE A', cfg), false);

  assert.deepEqual(extractOfficialLeagueMatchesForTeam('INFANTIL B', cfg), []);
  assert.deepEqual(
    extractOfficialLeagueMatchesForTeam('SENIOR FEMENINO', {
      ...cfg,
      competicionId: '99999999',
    }),
    []
  );
  assert.deepEqual(
    extractOfficialLeagueMatchesForTeam('SENIOR FEMENINO', {
      ...cfg,
      grupoId: '88888888',
    }),
    []
  );
});

test('extracts all 30-jornada matches with official jornada preserved and appJornada mapped 1..16 from RFFM 15..30', () => {
  const cfg = buildSample30JornadaConfig();
  const extracted = extractOfficialLeagueMatchesForTeam('SENIOR FEMENINO', cfg);

  // 30 rounds minus 1 BYE (J10) = 29 official league matches
  assert.equal(extracted.length, 29);
  assert.equal(extracted[0].estadisticas?.rffm_meta?.jornada, 1);
  assert.equal(extracted[0].estadisticas?.rffm_meta?.appJornada, undefined);
  assert.equal(extracted[extracted.length - 1].estadisticas?.rffm_meta?.jornada, 30);
  assert.equal(extracted[extracted.length - 1].estadisticas?.rffm_meta?.appJornada, 16);

  const j15 = extracted.find((m) => m.estadisticas?.rffm_meta?.jornada === 15);
  assert.ok(j15);
  assert.equal(j15.estadisticas?.rffm_meta?.appJornada, 1);
  assert.equal(j15.id, 'rffm-22-27786100-27786685-acta-ACTA_1015');

  const j16 = extracted.find((m) => m.estadisticas?.rffm_meta?.jornada === 16);
  assert.ok(j16);
  assert.equal(j16.estadisticas?.rffm_meta?.appJornada, 2);

  // J1 is Local with crest fallback resolved from rivals[] for C.D. RIVAL 1
  const j1 = extracted[0];
  assert.equal(j1.tipo, 'Local');
  assert.equal(j1.rival, 'C.D. RIVAL 1');
  assert.equal(j1.fecha, '2026-11-01');
  assert.equal(j1.hora, '11:30');
  assert.equal(j1.estadisticas?.rffm_meta?.escudoLocal, 'https://rffm.example.com/crests/rayo-b.png');
  assert.equal(
    j1.estadisticas?.rffm_meta?.escudoVisitante,
    'https://rffm.example.com/crests/fallback-rival-1.png'
  );

  // J2 is Visitante
  const j2 = extracted[1];
  assert.equal(j2.tipo, 'Visitante');
  assert.equal(j2.rival, 'C.D. RIVAL 2');
  assert.equal(j2.estadisticas?.rffm_meta?.visitanteTeamName, SENIOR_FEMENINO_RFFM_TARGET.rffmTeamName);

  // J25 preserves empty hora without inventing one and gets appJornada = 11
  const j25 = extracted.find((m) => m.estadisticas?.rffm_meta?.jornada === 25);
  assert.ok(j25);
  assert.equal(j25.hora, '');
  assert.equal(j25.estadisticas?.rffm_meta?.appJornada, 11);

  // J30 preserves missing date as 'Pendiente' and gets appJornada = 16
  const j30 = extracted.find((m) => m.estadisticas?.rffm_meta?.jornada === 30);
  assert.ok(j30);
  assert.equal(j30.fecha, 'Pendiente');
  assert.equal(j30.estadisticas?.rffm_meta?.appJornada, 16);
});

test('reconciliation is strictly idempotent, migrates appJornada in-place without duplicating, and preserves equivalence on RFFM updates', () => {
  const cfg = buildSample30JornadaConfig();
  const manualMatch: Record<string, any> = {
    id: 'manual-amistoso-1',
    team: 'SENIOR FEMENINO',
    rival: 'A.D. ARGANDA',
    fecha: '2026-09-12',
    hora: '10:00',
    tipo: 'Local',
    competicion: 'Amistoso',
    estado: 'Programado',
    convocatoria: ['p1', 'p2'],
    estadisticas: { lugar: 'Polideportivo La Poveda' },
  };

  // First import
  const firstRun = reconcileOfficialLeagueMatchesFromCalendar({
    teamName: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    existingMatches: [manualMatch],
    nowMs: 1000,
  });

  assert.equal(firstRun.hasChanges, true);
  assert.equal(firstRun.addedCount, 29);
  assert.equal(firstRun.updatedCount, 0);
  assert.equal(firstRun.nextMatches.length, 30); // 1 manual + 29 RFFM
  assert.ok(firstRun.nextMatches.some((m) => m.id === 'manual-amistoso-1'));

  // Re-running with identical calendar must produce ZERO changes and ZERO cloud syncs
  const secondRun = reconcileOfficialLeagueMatchesFromCalendar({
    teamName: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    existingMatches: firstRun.nextMatches,
    nowMs: 2000,
  });
  assert.equal(secondRun.hasChanges, false);
  assert.equal(secondRun.addedCount, 0);
  assert.equal(secondRun.updatedCount, 0);
  assert.deepEqual(secondRun.changedMatches, []);
  assert.deepEqual(findMatchesNeedingCloudSync(secondRun.nextMatches, firstRun.nextMatches), []);

  // Simulate upgrading legacy stored matches that lack appJornada (must update in place, 0 duplicates)
  const legacyStored = firstRun.nextMatches.map((m) => {
    if (m.estadisticas?.rffm_meta) {
      const { appJornada: _removed, ...restMeta } = m.estadisticas.rffm_meta;
      return { ...m, estadisticas: { ...m.estadisticas, rffm_meta: restMeta } };
    }
    return m;
  });
  const migratedRun = reconcileOfficialLeagueMatchesFromCalendar({
    teamName: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    existingMatches: legacyStored,
    nowMs: 2500,
  });
  assert.equal(migratedRun.addedCount, 0);
  assert.equal(migratedRun.nextMatches.length, 30);
  assert.equal(
    migratedRun.nextMatches.find((m) => m.estadisticas?.rffm_meta?.jornada === 15)?.estadisticas?.rffm_meta?.appJornada,
    1
  );

  // Simulate coach having saved technical data on RFFM J18 (App J4), then RFFM updates fecha & hora
  const updatedList = migratedRun.nextMatches.map((m): Record<string, any> => {
    if (m.estadisticas?.rffm_meta?.jornada === 18) {
      return {
        ...m,
        estado: 'Finalizado',
        goles_favor: 3,
        goles_contra: 0,
        convocatoria: ['jug-1', 'jug-2', 'jug-3'],
        observaciones: 'Gran partido defensivo',
        feedback_post_partido: { valoracion_general: 'Excelente', puntuacion_general: 5 },
        estadisticas: {
          ...m.estadisticas,
          jugadoras_stats: [{ playerId: 'jug-1', goles_metidos: 2 }],
        },
      };
    }
    return m;
  });

  const updatedCfg: TeamCompetitionConfig = {
    ...cfg,
    matches: (cfg.matches || []).map((cm) =>
      cm.jornada === 18 && (cm.codEquipoLocal === SENIOR_FEMENINO_RFFM_TARGET.codequipo || cm.codEquipoVisitante === SENIOR_FEMENINO_RFFM_TARGET.codequipo)
        ? { ...cm, fecha: '29-03-2027', hora: '17:45' }
        : cm
    ),
  };

  const thirdRun = reconcileOfficialLeagueMatchesFromCalendar({
    teamName: 'SENIOR FEMENINO',
    competitionConfig: updatedCfg,
    existingMatches: updatedList,
    nowMs: 3000,
  });

  assert.equal(thirdRun.hasChanges, true);
  assert.equal(thirdRun.addedCount, 0);
  assert.equal(thirdRun.updatedCount, 1);
  assert.equal(thirdRun.changedMatches.length, 1);
  assert.equal(thirdRun.nextMatches.length, 30);

  const j18Updated = thirdRun.nextMatches.find((m) => m.estadisticas?.rffm_meta?.jornada === 18);
  assert.ok(j18Updated);
  assert.equal(j18Updated.estadisticas?.rffm_meta?.jornada, 18);
  assert.equal(j18Updated.estadisticas?.rffm_meta?.appJornada, 4);
  assert.equal(j18Updated.fecha, '2027-03-29');
  assert.equal(j18Updated.hora, '17:45');
  assert.equal(j18Updated.estado, 'Finalizado');
  assert.equal(j18Updated.goles_favor, 3);
  assert.equal(j18Updated.goles_contra, 0);
  assert.deepEqual(j18Updated.convocatoria, ['jug-1', 'jug-2', 'jug-3']);
  assert.equal(j18Updated.observaciones, 'Gran partido defensivo');
  assert.equal(j18Updated.feedback_post_partido?.puntuacion_general, 5);
  assert.equal(j18Updated.estadisticas?.jugadoras_stats?.[0]?.goles_metidos, 2);

  // Only the 1 updated match should require Firestore sync
  const cloudToSync = findMatchesNeedingCloudSync(thirdRun.nextMatches, updatedList);
  assert.equal(cloudToSync.length, 1);
  assert.equal(cloudToSync[0].id, j18Updated.id);
});

test('preserves rffm_meta across mergeMatchRecords and distinguishes multiple Pendiente rounds against same rival', () => {
  const scope = {
    temporadaId: SENIOR_FEMENINO_RFFM_TARGET.temporadaId,
    competicionId: SENIOR_FEMENINO_RFFM_TARGET.competicionId,
    grupoId: SENIOR_FEMENINO_RFFM_TARGET.grupoId,
  };

  const j15Id = buildRffmStableMatchIdentifiers(
    {
      jornada: 15,
      codacta: '',
      fecha: '',
      hora: '',
      campo: '',
      local: SENIOR_FEMENINO_RFFM_TARGET.rffmTeamName,
      visitante: 'C.D. RIVAL',
      codEquipoLocal: SENIOR_FEMENINO_RFFM_TARGET.codequipo,
      codEquipoVisitante: '991',
      golesLocal: '',
      golesVisitante: '',
      disputado: false,
      actaUrl: '',
    },
    scope
  ).id;

  const j30Id = buildRffmStableMatchIdentifiers(
    {
      jornada: 30,
      codacta: '',
      fecha: '',
      hora: '',
      campo: '',
      local: SENIOR_FEMENINO_RFFM_TARGET.rffmTeamName,
      visitante: 'C.D. RIVAL',
      codEquipoLocal: SENIOR_FEMENINO_RFFM_TARGET.codequipo,
      codEquipoVisitante: '991',
      golesLocal: '',
      golesVisitante: '',
      disputado: false,
      actaUrl: '',
    },
    scope
  ).id;

  assert.notEqual(j15Id, j30Id);

  const m15 = {
    id: j15Id,
    team: 'SENIOR FEMENINO',
    rival: 'C.D. RIVAL',
    fecha: 'Pendiente',
    hora: '',
    tipo: 'Local',
    competicion: 'Liga',
    estado: 'Programado',
    _updatedAtMs: 100,
    estadisticas: { rffm_meta: { source: 'rffm_calendar', jornada: 15, appJornada: 1, updatedFromRffmMs: 100 } },
  };
  const m30 = {
    id: j30Id,
    team: 'SENIOR FEMENINO',
    rival: 'C.D. RIVAL',
    fecha: 'Pendiente',
    hora: '',
    tipo: 'Local',
    competicion: 'Liga',
    estado: 'Programado',
    _updatedAtMs: 100,
    estadisticas: { rffm_meta: { source: 'rffm_calendar', jornada: 30, appJornada: 16, updatedFromRffmMs: 100 } },
  };

  const merged = mergeMatchRecords([m15], [m30]);
  assert.equal(merged.length, 2);
});

test('respects deleted match tombstones and avoids re-creating deleted imported matches', () => {
  const cfg = buildSample30JornadaConfig();
  const extracted = extractOfficialLeagueMatchesForTeam('SENIOR FEMENINO', cfg);
  const deletedIds = new Set<string>([extracted[0].id]);

  const run = reconcileOfficialLeagueMatchesFromCalendar({
    teamName: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    existingMatches: [],
    deletedIds,
  });

  assert.equal(run.nextMatches.length, 28);
  assert.equal(run.nextMatches.some((m) => m.id === extracted[0].id), false);
});

test('resolveOfficialMatchScore reads real RFFM scores including 0-X without inventing 0-0 on unplayed rounds', () => {
  const cfg = buildSample30JornadaConfig();
  // Customize J4 to 0 - 4 (Local loss) and J18 to unplayed empty score
  const customMatches = (cfg.matches || []).map((m) => {
    if (
      m.jornada === 4 &&
      (m.codEquipoLocal === SENIOR_FEMENINO_RFFM_TARGET.codequipo ||
        m.codEquipoVisitante === SENIOR_FEMENINO_RFFM_TARGET.codequipo)
    ) {
      return { ...m, golesLocal: '0', golesVisitante: '4', disputado: true };
    }
    return m;
  });

  const extracted = extractOfficialLeagueMatchesForTeam('SENIOR FEMENINO', {
    ...cfg,
    matches: customMatches,
  });

  // J1 is Local 2-1
  const j1 = extracted.find((m) => m.estadisticas?.rffm_meta?.jornada === 1);
  assert.deepEqual(resolveOfficialMatchScore(j1, customMatches), {
    homeGoals: 2,
    awayGoals: 1,
    source: 'rffm_calendar',
  });

  // J2 is Visitante (home 2, away 1)
  const j2 = extracted.find((m) => m.estadisticas?.rffm_meta?.jornada === 2);
  assert.deepEqual(resolveOfficialMatchScore(j2, customMatches), {
    homeGoals: 2,
    awayGoals: 1,
    source: 'rffm_calendar',
  });

  // J4 has valid 0 goals (must NOT be skipped as falsy)
  const j4 = extracted.find((m) => m.estadisticas?.rffm_meta?.jornada === 4);
  assert.deepEqual(resolveOfficialMatchScore(j4, customMatches), {
    homeGoals: 0,
    awayGoals: 4,
    source: 'rffm_calendar',
  });

  // J18 is future unplayed -> null (never 0-0)
  const j18 = extracted.find((m) => m.estadisticas?.rffm_meta?.jornada === 18);
  assert.equal(resolveOfficialMatchScore(j18, customMatches), null);

  // If match record itself has explicit stored goals (e.g. Visitante 1 - 3 -> home 3, away 1)
  assert.deepEqual(
    resolveOfficialMatchScore(
      {
        tipo: 'Visitante',
        estado: 'Finalizado',
        goles_favor: 1,
        goles_contra: 3,
      },
      customMatches
    ),
    { homeGoals: 3, awayGoals: 1, source: 'match_record' }
  );
});

test('preserves manually edited fields across RFFM calendar updates and keeps estadisticas within Firestore 20-key limit', () => {
  const cfg = buildSample30JornadaConfig();
  const initialRun = reconcileOfficialLeagueMatchesFromCalendar({
    teamName: 'SENIOR FEMENINO',
    competitionConfig: cfg,
    existingMatches: [],
    nowMs: 1000,
  });

  // Simulate coach editing fecha, hora, and lugar on RFFM J20 (App J6) plus saving stats & convocatoria
  const withManualEdits = initialRun.nextMatches.map((m): Record<string, any> => {
    if (m.estadisticas?.rffm_meta?.jornada === 20) {
      return {
        ...m,
        fecha: '2027-04-04',
        hora: '18:30',
        convocatoria: ['p-10', 'p-11'],
        hora_citacion: '17:15 h (1h 15m antes)',
        equipacion: '2ª Equipación Blanca',
        observaciones: 'Campo cambiado por club local',
        estado: 'Finalizado',
        goles_favor: 2,
        goles_contra: 1,
        acta: 'Victoria sufrida en los minutos finales.',
        feedback_post_partido: { valoracion_general: 'Muy buena', puntuacion_general: 5 },
        estadisticas: {
          ...m.estadisticas,
          lugar: 'Campo Anexo Principal',
          jugadoras_stats: [{ playerId: 'p-10', goles_metidos: 2 }],
          cambios: [{ outId: 'p-11', inId: 'p-12', minute: 60 }],
          totales_equipo: { tiros: 12 },
          cronometro: { elapsed: 5400 },
          rffm_meta: {
            ...m.estadisticas.rffm_meta,
            manualEditedFields: ['fecha', 'hora', 'lugar'],
          },
        },
      };
    }
    return m;
  });

  // Verify Firestore security rules compliance: estadisticas.keys().size() <= 20
  const editedJ20 = withManualEdits.find((m) => m.estadisticas?.rffm_meta?.jornada === 20);
  assert.ok(editedJ20);
  assert.ok(Object.keys(editedJ20.estadisticas).length <= 20);

  // RFFM updates J20 calendar date/time/field AND rival name/crest, plus J21 date/time
  const refreshedCfg: TeamCompetitionConfig = {
    ...cfg,
    matches: (cfg.matches || []).map((cm) => {
      if (
        cm.jornada === 20 &&
        (cm.codEquipoLocal === SENIOR_FEMENINO_RFFM_TARGET.codequipo ||
          cm.codEquipoVisitante === SENIOR_FEMENINO_RFFM_TARGET.codequipo)
      ) {
        return {
          ...cm,
          fecha: '10-04-2027',
          hora: '12:00',
          campo: 'CAMPO RFFM ACTUALIZADO',
        };
      }
      if (
        cm.jornada === 21 &&
        (cm.codEquipoLocal === SENIOR_FEMENINO_RFFM_TARGET.codequipo ||
          cm.codEquipoVisitante === SENIOR_FEMENINO_RFFM_TARGET.codequipo)
      ) {
        return {
          ...cm,
          fecha: '17-04-2027',
          hora: '16:00',
        };
      }
      return cm;
    }),
  };

  const afterRefresh = reconcileOfficialLeagueMatchesFromCalendar({
    teamName: 'SENIOR FEMENINO',
    competitionConfig: refreshedCfg,
    existingMatches: withManualEdits,
    nowMs: 2000,
  });

  const j20After = afterRefresh.nextMatches.find((m) => m.estadisticas?.rffm_meta?.jornada === 20);
  assert.ok(j20After);
  // Manually edited fields must NOT be overwritten by RFFM calendar refresh
  assert.equal(j20After.fecha, '2027-04-04');
  assert.equal(j20After.hora, '18:30');
  assert.equal(j20After.estadisticas?.lugar, 'Campo Anexo Principal');
  assert.deepEqual(j20After.estadisticas?.rffm_meta?.manualEditedFields, ['fecha', 'hora', 'lugar']);
  // Technical coach data must stay intact
  assert.deepEqual(j20After.convocatoria, ['p-10', 'p-11']);
  assert.equal(j20After.estado, 'Finalizado');
  assert.equal(j20After.goles_favor, 2);
  assert.equal(j20After.goles_contra, 1);
  assert.equal(j20After.feedback_post_partido?.puntuacion_general, 5);
  assert.equal(j20After.estadisticas?.jugadoras_stats?.[0]?.goles_metidos, 2);
  assert.ok(Object.keys(j20After.estadisticas).length <= 20);

  // Non-edited round (J21) still syncs cleanly from RFFM
  const j21After = afterRefresh.nextMatches.find((m) => m.estadisticas?.rffm_meta?.jornada === 21);
  assert.ok(j21After);
  assert.equal(j21After.fecha, '2027-04-17');
  assert.equal(j21After.hora, '16:00');
});


