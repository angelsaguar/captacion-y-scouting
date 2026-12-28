import { test } from "node:test";
import * as assert from "node:assert/strict";
import {
  buildRffmActaHtmlUrl,
  buildRffmActaNextDataUrl,
  computeTeamMatchPlayerAppearances,
  fetchAndExtractTeamActas,
  fetchRffmGameWithBudget,
  formatProtectedInitials,
  identifyTargetTeamSide,
  parseMinuteStrict,
  resolvePlayerIdentity,
} from "./rffmPlayerStats";
import {
  validateRffmCodactasBatch,
  validateRffmMatchDuration,
  validateRffmTeamCode,
} from "./rffmValidation";
import { extractCalendarData } from "./rffmCollectiveEngine";
import {
  aggregateTeamPlayerStats,
  buildRffmPlayerScopeKey,
  doesMatchBelongToTeam,
  formatOfficialPlayerName,
  getScopeParamsForTeam,
  getTeamMatchesWithCodacta,
  groupStaleCompetitionConfigs,
  isSeniorCompetitionCategory,
  isValidSelectableRivalTeam,
  loadTeamPlayerStatsCache,
  matchesPlayerSearchQuery,
  resolvePlayerVisibleIdentity,
  sortAggregatedPlayers,
  syncTeamPlayerStatsOnDemand,
  type SyncActaProgressState,
} from "../lib/rffmPlayerStatsStore";
import { resolveCompetitionMatchDuration } from "../lib/matchDuration";
import type { TeamCompetitionConfig } from "../types/competitions";
import type { TeamPlayerStatsCache } from "../types/rffmPlayerStats";

test("formatProtectedInitials handles RFFM surname-first comma format and standard spacing", () => {
  assert.equal(formatProtectedInitials("GARCIA LOPEZ, MARTA"), "M. G. L.");
  assert.equal(formatProtectedInitials("PEREZ RUIZ, ANA MARIA"), "A. M. P. R.");
  assert.equal(formatProtectedInitials("LUCIA FERNANDEZ"), "L. F.");
  assert.equal(formatProtectedInitials(""), "J. N/D");
});

test("resolvePlayerIdentity prioritizes codjugador and falls back cleanly only when missing", () => {
  const byCod = resolvePlayerIdentity({
    codjugador: "21004512",
    dorsal: "10",
    nombre_jugador: "GARCIA LOPEZ, MARTA",
  });
  assert.equal(byCod.playerKey, "rffm:21004512");
  assert.equal(byCod.identitySource, "codjugador");
  assert.equal(byCod.codjugador, "21004512");

  const byFallback = resolvePlayerIdentity({
    dorsal: "7",
    nombre_jugador: "RUIZ DIAZ, PAULA",
  });
  assert.equal(byFallback.playerKey, "name:PAULA RUIZ DIAZ");
  assert.equal(byFallback.identitySource, "nombre_dorsal_fallback");
});

test("parseMinuteStrict validates regulation/stoppage minutes and rejects sentinel 999", () => {
  assert.deepEqual(parseMinuteStrict("35", 70), { valid: true, clamped: 35, raw: "35" });
  assert.deepEqual(parseMinuteStrict("80'", 80), { valid: true, clamped: 80, raw: "80'" });
  assert.deepEqual(parseMinuteStrict("70+2", 70), { valid: true, clamped: 70, raw: "70+2" });
  assert.equal(parseMinuteStrict("999", 70).valid, false);
  assert.equal(parseMinuteStrict("", 70).valid, false);
  assert.equal(parseMinuteStrict("abc", 70).valid, false);
});

test("computeTeamMatchPlayerAppearances computes exact timed substitution minutes (70m / 80m / 90m) including multi-stint", () => {
  const game = {
    codacta: "9001001",
    jornada: "3",
    fecha: "2026-10-18",
    acta_cerrada: "1",
    codigo_equipo_local: "101",
    equipo_local: "FUNDACION AFE B",
    goles_local: "3",
    codigo_equipo_visitante: "202",
    equipo_visitante: "RIVAL FC",
    goles_visitante: "1",
    jugadores_equipo_local: [
      { codjugador: "C1", dorsal: "1", nombre_jugador: "PORTERA UNO, SOFIA", titular: "1", suplente: "0", portero: "1", participacion: "1" },
      { codjugador: "C2", dorsal: "9", nombre_jugador: "DELANTERA DOS, LUCIA", titular: "1", suplente: "0", participacion: "1" },
      { codjugador: "C3", dorsal: "11", nombre_jugador: "EXTREMO TRES, ALBA", titular: "0", suplente: "1", participacion: "1" },
      { codjugador: "C4", dorsal: "14", nombre_jugador: "BANQUILLO CUATRO, NORA", titular: "0", suplente: "1", participacion: "0" },
    ],
    sustituciones_equipo_local: [
      // C2 sale en el 35' y entra C3; C2 vuelve a entrar en el 55' por C1 (prueba de reentrada permitida en futbol base)
      { minuto: "35", codjugador_sale: "C2", saledorsal: "9", codjugador_entra: "C3", entradorsal: "11" },
      { minuto: "55", codjugador_sale: "C1", saledorsal: "1", codjugador_entra: "C2", entradorsal: "9" },
    ],
    goles_equipo_local: [
      { codjugador: "C2", minuto: "12" },
      { codjugador: "C3", minuto: "48" },
      { codjugador: "C2", minuto: "67" },
    ],
    tarjetas_equipo_local: [
      { codjugador: "C3", codigo_tipo_amonestacion: "100", minuto: "50" },
      // C1 fue sustituida en el 55' y amonestada en el banquillo en el 56': su tramo [0..55] debe mantenerse intacto
      { codjugador: "C1", codigo_tipo_amonestacion: "101", segunda_amarilla: "0", minuto: "56" },
    ],
  };

  const res70 = computeTeamMatchPlayerAppearances({
    game,
    side: "local",
    matchDurationMinutes: 70,
  });

  assert.equal(res70.teamIntegrityStatus, "completo");
  const c1 = res70.players.find((p) => p.codjugador === "C1")!;
  const c2 = res70.players.find((p) => p.codjugador === "C2")!;
  const c3 = res70.players.find((p) => p.codjugador === "C3")!;
  const c4 = res70.players.find((p) => p.codjugador === "C4")!;

  assert.equal(c1.minutosJugados, 55);
  assert.equal(c1.tarjetasRojas, 1);
  assert.equal(c2.minutosJugados, 50); // [0..35] + [55..70]
  assert.equal(c2.goles, 2);
  assert.equal(c3.minutosJugados, 35); // [35..70]
  assert.equal(c3.goles, 1);
  assert.equal(c3.tarjetasAmarillas, 1);
  assert.equal(c4.partidoDisputado, false);
  assert.equal(c4.minutosJugados, 0);

  // Check 90m regulation duration scales end minute faithfully without mutating raw game
  const res90 = computeTeamMatchPlayerAppearances({
    game,
    side: "local",
    matchDurationMinutes: 90,
  });
  assert.equal(res90.players.find((p) => p.codjugador === "C2")!.minutosJugados, 70); // [0..35] + [55..90]
  assert.equal(res90.players.find((p) => p.codjugador === "C3")!.minutosJugados, 55); // [35..90]
});

test("computeTeamMatchPlayerAppearances handles real RFFM infantil pattern without timed substitutions without inventing minutes", () => {
  // Patron real verificado en actas RFFM Infantil:
  // A) Cambios volantes con participacion="1" en suplentes y sustituciones_equipo = []
  const flyingSubsGame = {
    codacta: "5649867",
    jornada: "1",
    codigo_equipo_local: "100",
    equipo_local: "EQUIPO A",
    equipo_visitante: "EQUIPO B",
    jugadores_equipo_local: [
      { codjugador: "P1", dorsal: "1", nombre_jugador: "UNO, A", titular: "1", suplente: "0", participacion: "1" },
      { codjugador: "P2", dorsal: "12", nombre_jugador: "DOS, B", titular: "0", suplente: "1", participacion: "1" },
      { codjugador: "P3", dorsal: "15", nombre_jugador: "TRES, C", titular: "0", suplente: "1", participacion: "0" },
    ],
    sustituciones_equipo_local: [],
  };
  const rFlying = computeTeamMatchPlayerAppearances({
    game: flyingSubsGame,
    side: "local",
    matchDurationMinutes: 70,
  });
  assert.equal(rFlying.teamIntegrityStatus, "incompleto_cambios_sin_minuto");
  assert.equal(rFlying.players.find((p) => p.codjugador === "P1")!.minutosJugados, null);
  assert.equal(rFlying.players.find((p) => p.codjugador === "P2")!.partidoDisputado, true);
  assert.equal(rFlying.players.find((p) => p.codjugador === "P2")!.minutosJugados, null);
  assert.equal(rFlying.players.find((p) => p.codjugador === "P3")!.partidoDisputado, false);
  assert.equal(rFlying.players.find((p) => p.codjugador === "P3")!.minutosJugados, 0);

  // B) Patron real 5649871: titular participacion=1, suplente participacion=0 pero marca gol -> detecta participacion real sin estimar minutos
  const unflaggedScorerGame = {
    codacta: "5649871",
    jornada: "1",
    equipo_local: "EQUIPO A",
    equipo_visitante: "EQUIPO B",
    jugadores_equipo_local: [
      { codjugador: "P10", dorsal: "4", nombre_jugador: "CUATRO, D", titular: "1", suplente: "0", participacion: "1" },
      { codjugador: "P11", dorsal: "17", nombre_jugador: "CINCO, E", titular: "0", suplente: "1", participacion: "0" },
    ],
    sustituciones_equipo_local: [],
    goles_equipo_local: [{ codjugador: "P11", minuto: "52" }],
  };
  const rScorer = computeTeamMatchPlayerAppearances({
    game: unflaggedScorerGame,
    side: "local",
    matchDurationMinutes: 70,
  });
  assert.equal(rScorer.teamIntegrityStatus, "incompleto_cambios_sin_minuto");
  const scorer = rScorer.players.find((p) => p.codjugador === "P11")!;
  assert.equal(scorer.partidoDisputado, true);
  assert.equal(scorer.goles, 1);
  assert.equal(scorer.minutosJugados, null);

  // C) Patron real 5649869: todas con participacion="0", sustituciones=[], tarjeta roja codigo "101" con minuto "999"
  const zeroFlagsGame = {
    codacta: "5649869",
    jornada: "1",
    equipo_local: "EQUIPO A",
    equipo_visitante: "EQUIPO B",
    jugadores_equipo_local: [
      { codjugador: "P20", dorsal: "6", nombre_jugador: "SEIS, F", titular: "1", suplente: "0", participacion: "0" },
      { codjugador: "P21", dorsal: "8", nombre_jugador: "SIETE, G", titular: "0", suplente: "1", participacion: "0" },
    ],
    sustituciones_equipo_local: [],
    tarjetas_equipo_local: [{ codjugador: "P20", codigo_tipo_amonestacion: "101", minuto: "999" }],
  };
  const rZero = computeTeamMatchPlayerAppearances({
    game: zeroFlagsGame,
    side: "local",
    matchDurationMinutes: 70,
  });
  assert.equal(rZero.teamIntegrityStatus, "incompleto_sin_participacion_ni_sustituciones");
  assert.equal(rZero.players.find((p) => p.codjugador === "P20")!.tarjetasRojas, 1);
  assert.equal(rZero.players.find((p) => p.codjugador === "P20")!.minutosJugados, null);
});

test("aggregation maintains stable codjugador identity across dorsal changes, avoids duplicate players, and filters stretches properly", async () => {
  const mockGames: Record<string, any> = {
    "8001": {
      codacta: "8001",
      jornada: "1",
      fecha: "2026-10-04",
      codigo_equipo_visitante: "555",
      equipo_local: "OTRO CLUB",
      equipo_visitante: "MI RIVAL FC",
      goles_local: "0",
      goles_visitante: "2",
      jugadores_equipo_visitante: [
        { codjugador: "9001", dorsal: "7", nombre_jugador: "SOLER DIAZ, CLARA", titular: "1", suplente: "0", participacion: "1" },
        { codjugador: "9002", dorsal: "9", nombre_jugador: "RUIZ PAZ, ELENA", titular: "1", suplente: "0", participacion: "1" },
      ],
      sustituciones_equipo_visitante: [
        { minuto: "50", codjugador_sale: "9001", codjugador_entra: "" },
      ],
      goles_equipo_visitante: [{ codjugador: "9002", minuto: "20" }, { codjugador: "9002", minuto: "60" }],
    },
    "8002": {
      codacta: "8002",
      jornada: "2",
      fecha: "2026-10-11",
      codigo_equipo_local: "555",
      equipo_local: "MI RIVAL FC",
      equipo_visitante: "OTRO DOS",
      goles_local: "1",
      goles_visitante: "1",
      jugadores_equipo_local: [
        // 9001 cambia de dorsal 7 -> 17; otra jugadora 9003 lleva el dorsal 7 en J2! No deben fusionarse.
        { codjugador: "9001", dorsal: "17", nombre_jugador: "SOLER DIAZ, CLARA", titular: "1", suplente: "0", participacion: "1" },
        { codjugador: "9003", dorsal: "7", nombre_jugador: "MORAL VEGA, SARA", titular: "0", suplente: "1", participacion: "1" },
      ],
      sustituciones_equipo_local: [
        { minuto: "40", codjugador_sale: "9001", codjugador_entra: "9003" },
      ],
      goles_equipo_local: [{ codjugador: "9001", minuto: "15" }],
    },
  };

  // Incluye codacta duplicada 8001 en la peticion para verificar idempotencia
  const extracted = await fetchAndExtractTeamActas({
    matches: [
      { codacta: "8001", jornada: 1 },
      { codacta: "8001", jornada: 1 },
      { codacta: "8002", jornada: 2 },
    ],
    teamCodequipo: "555",
    teamName: "MI RIVAL FC",
    matchDurationMinutes: 80,
    fetchGameByCodacta: async (c) => mockGames[c] || null,
  });

  assert.equal(extracted.extractedActas.length, 2);
  assert.equal(extracted.skippedCodactas.length, 0);

  const cache: TeamPlayerStatsCache = {
    scopeKey: buildRffmPlayerScopeKey({
      temporadaId: "22",
      competicionId: "100",
      grupoId: "200",
      canonicalTeamKey: "cod_555",
    }),
    temporadaId: "22",
    competicionId: "100",
    grupoId: "200",
    canonicalTeamKey: "cod_555",
    teamDisplayName: "MI RIVAL FC",
    matchDurationMinutes: 80,
    updatedAt: new Date().toISOString(),
    actasByCodacta: Object.fromEntries(extracted.extractedActas.map((a) => [a.codacta, a])),
  };

  const aggAll = aggregateTeamPlayerStats({
    cache,
    teamMatches: [],
    stretch: { mode: "all" },
    matchDurationMinutes: 80,
  });

  // Debe haber 3 jugadoras distintas (9001, 9002, 9003) sin fusion por compartir dorsal #7
  assert.equal(aggAll.players.length, 3);
  const p9001 = aggAll.players.find((p) => p.codjugador === "9001")!;
  const p9003 = aggAll.players.find((p) => p.codjugador === "9003")!;
  assert.deepEqual(p9001.dorsalesUsados.sort(), ["17", "7"]);
  assert.equal(p9001.minutosTotales, 50 + 40);
  assert.equal(p9001.promedioMinutosPorPartido, 45);
  assert.equal(p9001.goles, 1);
  assert.equal(p9003.minutosTotales, 40); // [40..80]
  assert.equal(p9003.partidosDisputados, 1);

  const byGoals = sortAggregatedPlayers(aggAll.players, "goles");
  assert.equal(byGoals[0].codjugador, "9002");

  // Filtrado por tramo de jornada J2 solamente
  const aggJ2 = aggregateTeamPlayerStats({
    cache,
    teamMatches: [],
    stretch: { mode: "range", fromJornada: 2, toJornada: 2 },
    matchDurationMinutes: 80,
  });
  assert.equal(aggJ2.actasInStretch.length, 1);
  assert.equal(aggJ2.players.find((p) => p.codjugador === "9001")!.minutosTotales, 40);
});

test("match duration resolution, validation rules, and weekly deduplication work reliably", () => {
  // Duracion explicita en competicion tiene prioridad sobre categoria
  const explicit = resolveCompetitionMatchDuration({
    matchDurationMinutes: 90,
    categoryName: "SEGUNDA INFANTIL FEMENINA",
    teamName: "INFANTIL A",
    temporadaId: "22",
    competicionId: "999",
  });
  assert.equal(explicit.totalMinutes, 90);
  assert.equal(explicit.source, "competition_config");

  const infantilFallback = resolveCompetitionMatchDuration({
    categoryName: "PRIMERA DIVISION AUTONOMICA INFANTIL",
    teamName: "INFANTIL B",
  });
  assert.equal(infantilFallback.totalMinutes, 70);

  assert.equal(validateRffmMatchDuration(70), null);
  assert.notEqual(validateRffmMatchDuration(25), null);
  assert.equal(validateRffmTeamCode("12345"), null);
  assert.notEqual(validateRffmTeamCode("../etc"), null);
  assert.equal(validateRffmCodactasBatch(["5649867", "5649869"]), null);
  assert.notEqual(validateRffmCodactasBatch([]), null);

  // Weekly sync grouping deduplicates two teams sharing same competicion+grupo
  const baseCfg: TeamCompetitionConfig = {
    teamName: "INFANTIL A",
    categoryName: "INFANTIL",
    temporada: "2025/2026",
    temporadaId: "22",
    competicionId: "26738324",
    grupoId: "27306559",
    federationName: "RFFM",
    urlCalendario: "https://www.rffm.es/competicion/calendario?temporada=22&competicion=26738324&grupo=27306559",
    urlClasificacion: "",
    urlActas: "",
    rivals: [],
    matches: [],
    jornadasDisputadas: [],
    lastSync: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const freshCfg: TeamCompetitionConfig = {
    ...baseCfg,
    teamName: "CADETE A",
    competicionId: "7777",
    grupoId: "8888",
    lastSync: new Date().toISOString(),
  };

  const groups = groupStaleCompetitionConfigs({
    "INFANTIL A": baseCfg,
    "INFANTIL B": { ...baseCfg, teamName: "INFANTIL B" },
    "CADETE A": freshCfg,
  });
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].teamNames.sort(), ["INFANTIL A", "INFANTIL B"]);

  // Side identification handles exact teamCodequipo even when name differs slightly
  assert.equal(
    identifyTargetTeamSide(
      {
        codigo_equipo_local: "881",
        equipo_local: "A.F.E. FEMENINO B",
        codigo_equipo_visitante: "992",
        equipo_visitante: "RIVAL CLUB",
      },
      { teamCodequipo: "881", teamName: "FUNDACION AFE B" }
    ),
    "local"
  );

  // Explicit 90-min catalog rule for Tercera Federacion Femenina Grupo 7 (temp 22, comp 27786100)
  const fem90 = resolveCompetitionMatchDuration({
    temporadaId: "22",
    competicionId: "27786100",
    categoryName: "TERCERA FEDERACIÓN FEMENINA - GRUPO 7",
  });
  assert.equal(fem90.totalMinutes, 90);
  assert.equal(fem90.source, "season_catalog");

  // Dummy team EQUIPO FUERA (NO ASIGNADO) (-1) must be excluded
  assert.equal(
    isValidSelectableRivalTeam({ id: "rffm-team--1", codequipo: "-1", name: "EQUIPO FUERA (NO ASIGNADO)" }),
    false
  );
  assert.equal(
    isValidSelectableRivalTeam({ id: "rffm-team-771", codequipo: "771", name: "MADRID C.F. FEMENINO C" }),
    true
  );
});

test("own goal (tipo_gol=102) is not credited as goal scored and red/double-yellow expulsions close minutes accurately", () => {
  // Own goal pattern (5688715) + starter direct red card at 77' (5688753) + sub entered 65' red card at 67' (5688704)
  const game = {
    codacta: "9009999",
    jornada: "11",
    codigo_equipo_local: "300",
    equipo_local: "EQUIPO TEST FEMENINO",
    goles_local: "1",
    codigo_equipo_visitante: "301",
    equipo_visitante: "RIVAL FEMENINO",
    goles_visitante: "2",
    jugadores_equipo_local: [
      { codjugador: "S1", dorsal: "21", nombre_jugador: "TITULAR EXPULSADA, ANA", titular: "1", suplente: "0", participacion: "0" },
      { codjugador: "S2", dorsal: "22", nombre_jugador: "AUTOGOL PROPIA, EVA", titular: "1", suplente: "0", participacion: "0" },
      { codjugador: "S3", dorsal: "8", nombre_jugador: "GOLEADORA NORMAL, MAR", titular: "1", suplente: "0", participacion: "0" },
      { codjugador: "B1", dorsal: "19", nombre_jugador: "SUPLENTE EXPULSADA, LEO", titular: "0", suplente: "1", participacion: "0" },
    ],
    sustituciones_equipo_local: [
      { minuto: "65", codjugador_sale: "S3", saledorsal: "8", codjugador_entra: "B1", entradorsal: "19" },
    ],
    goles_equipo_local: [
      { codjugador: "S2", minuto: "18", tipo_gol: "102" },
      { codjugador: "S3", minuto: "44", tipo_gol: "100" },
    ],
    tarjetas_equipo_local: [
      { codjugador: "S1", codigo_tipo_amonestacion: "101", segunda_amarilla: "0", minuto: "77" },
      { codjugador: "B1", codigo_tipo_amonestacion: "101", segunda_amarilla: "0", minuto: "67" },
    ],
  };

  const res = computeTeamMatchPlayerAppearances({
    game,
    side: "local",
    matchDurationMinutes: 90,
  });

  assert.equal(res.teamIntegrityStatus, "completo");
  const s1 = res.players.find((p) => p.codjugador === "S1")!;
  const s2 = res.players.find((p) => p.codjugador === "S2")!;
  const s3 = res.players.find((p) => p.codjugador === "S3")!;
  const b1 = res.players.find((p) => p.codjugador === "B1")!;

  assert.equal(s1.minutosJugados, 77);
  assert.equal(s1.minutoSalida, 77);
  assert.equal(s1.tarjetasRojas, 1);

  assert.equal(s2.goles, 0); // Own goal excluded!
  assert.equal(s2.minutosJugados, 90);

  assert.equal(s3.goles, 1);
  assert.equal(s3.minutosJugados, 65);

  assert.equal(b1.minutosJugados, 2); // Entered 65', sent off 67' -> 2'
  assert.equal(b1.minutoEntrada, 65);
  assert.equal(b1.minutoSalida, 67);
  assert.equal(b1.tarjetasRojas, 1);

  // Double-yellow in 0-sub match + invalid expulsion minute leaves only invalid player N/D
  const zeroSubExpGame = {
    codacta: "9009998",
    jornada: "12",
    codigo_equipo_local: "300",
    equipo_local: "EQUIPO TEST FEMENINO",
    equipo_visitante: "RIVAL FEMENINO",
    jugadores_equipo_local: [
      { codjugador: "Z1", dorsal: "4", nombre_jugador: "DOBLE AMARILLA, NOA", titular: "1", suplente: "0", participacion: "1" },
      { codjugador: "Z2", dorsal: "5", nombre_jugador: "SIN MINUTO ROJA, PAU", titular: "1", suplente: "0", participacion: "1" },
      { codjugador: "Z3", dorsal: "6", nombre_jugador: "COMPLETA, LUZ", titular: "1", suplente: "0", participacion: "1" },
    ],
    sustituciones_equipo_local: [],
    tarjetas_equipo_local: [
      { codjugador: "Z1", codigo_tipo_amonestacion: "100", segunda_amarilla: "1", minuto: "61" },
      { codjugador: "Z2", codigo_tipo_amonestacion: "101", segunda_amarilla: "0", minuto: "999" },
    ],
  };

  const resZeroSub = computeTeamMatchPlayerAppearances({
    game: zeroSubExpGame,
    side: "local",
    matchDurationMinutes: 90,
  });
  assert.equal(resZeroSub.players.find((p) => p.codjugador === "Z1")!.minutosJugados, 61);
  assert.equal(resZeroSub.players.find((p) => p.codjugador === "Z2")!.minutosJugados, null);
  assert.equal(resZeroSub.players.find((p) => p.codjugador === "Z3")!.minutosJugados, 90);
});

test("fetchAndExtractTeamActas recovers transient null game responses on sequential retry pass", async () => {
  const attempts = new Map<string, number>();
  const mockGame = {
    codacta: "777001",
    jornada: "1",
    codigo_equipo_local: "50",
    equipo_local: "CLUB PRUEBA",
    equipo_visitante: "RIVAL PRUEBA",
    jugadores_equipo_local: [
      { codjugador: "A1", dorsal: "1", nombre_jugador: "UNO, A", titular: "1", suplente: "0", participacion: "1" },
    ],
    sustituciones_equipo_local: [],
  };

  const out = await fetchAndExtractTeamActas({
    matches: [{ codacta: "777001", jornada: 1 }],
    teamCodequipo: "50",
    teamName: "CLUB PRUEBA",
    matchDurationMinutes: 90,
    concurrency: 2,
    interBatchDelayMs: 0,
    recoveryDelayMs: 0,
    fetchGameByCodacta: async (codacta) => {
      const count = (attempts.get(codacta) || 0) + 1;
      attempts.set(codacta, count);
      // Fails first pass with null (RFFM burst throttling), succeeds on Pass 2 recovery
      if (count === 1) return null;
      return mockGame;
    },
  });

  assert.equal(attempts.get("777001"), 2);
  assert.equal(out.extractedActas.length, 1);
  assert.equal(out.skippedCodactas.length, 0);
});

test("fetchRffmGameWithBudget respects strict deadline budget without cumulative overrun", async () => {
  const budgetMs = 120;
  const deadlineMs = Date.now() + budgetMs;
  let calls = 0;

  const t0 = Date.now();
  const res = await fetchRffmGameWithBudget("999001", deadlineMs, async (_codacta, dl) => {
    calls += 1;
    const rem = dl - Date.now();
    await new Promise((r) => setTimeout(r, Math.max(0, Math.min(70, rem))));
    return {
      game: null,
      buildId: null,
      retriable: true,
      failureReason: "Timeout simulado esperando respuesta HTML de RFFM.",
    };
  });
  const elapsed = Date.now() - t0;

  assert.equal(res.game, null);
  assert.ok(calls >= 1 && calls <= 2, `Expected at most 2 attempts, got ${calls}`);
  assert.ok(elapsed <= budgetMs + 45, `Expected strict budget <= ${budgetMs}ms (+margin), got ${elapsed}ms`);
  assert.ok((res.failureReason || "").includes("Timeout"));
});

test("syncTeamPlayerStatsOnDemand downloads 1-by-1, saves incrementally if acta 7 fails, cancels cleanly, and retries only pending", async () => {
  const store = new Map<string, string>();
  const prevStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    get length() { return store.size; },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  };

  try {
    const matches = Array.from({ length: 8 }, (_, idx) => ({
      jornada: idx + 1,
      fecha: "2026-10-01",
      hora: "12:00",
      campo: "Municipal",
      local: "EQUIPO PRUEBA",
      visitante: `RIVAL ${idx + 1}`,
      golesLocal: "1",
      golesVisitante: "0",
      disputado: true,
      codacta: `60000${idx + 1}`,
      actaUrl: `https://www.rffm.es/acta-partido/60000${idx + 1}`,
    }));

    const config: TeamCompetitionConfig = {
      teamName: "SENIOR FEMENINO",
      categoryName: "TERCERA FEDERACION FEMENINA",
      temporada: "2025/2026",
      temporadaId: "22",
      competicionId: "27786100",
      grupoId: "27786685",
      matchDurationMinutes: 90,
      halfDurationMinutes: 45,
      durationSource: "competition_config",
      federationName: "RFFM",
      urlCalendario: "https://www.rffm.es/competicion/calendario?temporada=22&competicion=27786100&grupo=27786685",
      urlClasificacion: "",
      urlActas: "",
      rivals: [],
      matches,
      jornadasDisputadas: [1, 2, 3, 4, 5, 6, 7, 8],
      lastSync: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const team = {
      id: "rffm-team-999",
      codequipo: "999",
      name: "EQUIPO PRUEBA",
      shortName: "EQUIPO PRUEBA",
      crestUrl: "",
    };

    const requestedBatches: string[][] = [];
    const progressEvents: SyncActaProgressState[] = [];
    let failActa7 = true;

    const mockFetch = (async (_url: any, init: any) => {
      const body = JSON.parse(String(init?.body || "{}"));
      const batchCodes = (body.matches || []).map((m: any) => m.codacta);
      requestedBatches.push(batchCodes);
      const code = batchCodes[0];

      if (code === "600007" && failActa7) {
        return new Response(JSON.stringify({ error: "Timeout en pasarela (504)" }), {
          status: 504,
          headers: { "Content-Type": "application/json" },
        });
      }

      const jNum = Number(code.slice(-1));
      const extractedActa = {
        codacta: code,
        actaUrl: `https://www.rffm.es/acta-partido/${code}`,
        jornada: jNum,
        fecha: "2026-10-01",
        local: "EQUIPO PRUEBA",
        visitante: `RIVAL ${jNum}`,
        targetTeamSide: "local" as const,
        targetTeamNameInActa: "EQUIPO PRUEBA",
        rivalTeamNameInActa: `RIVAL ${jNum}`,
        golesLocal: 1,
        golesVisitante: 0,
        golesEquipo: 1,
        golesRival: 0,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: "completo" as const,
        substitutionsRecordedCount: 0,
        players: [
          {
            playerKey: "rffm:1001",
            codjugador: "1001",
            identitySource: "codjugador" as const,
            initials: "A. P.",
            dorsal: "10",
            authorizedName: "PRUEBA, ANA",
            esPortera: false,
            esCapitana: true,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: "completo" as const,
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: 0,
            minutoSalida: null,
            goles: 1,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
        ],
        extractedAt: new Date().toISOString(),
      };

      return new Response(
        JSON.stringify({ ok: true, extractedActas: [extractedActa], skippedCodactas: [] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch;

    // 1) Run all 8: acta 7 fails, 1..6 and 8 succeed & must remain saved
    const run1 = await syncTeamPlayerStatsOnDemand({
      config,
      team,
      interActaDelayMs: 0,
      fetchFn: mockFetch,
      getHeadersFn: async () => ({ Authorization: "Bearer test", "Content-Type": "application/json" }),
      onProgress: (p) => progressEvents.push(p),
    });

    assert.equal(requestedBatches.length, 8);
    assert.ok(requestedBatches.every((b) => b.length === 1), "Every request must carry exactly 1 acta");
    assert.equal(run1.fetchedCount, 7);
    assert.equal(run1.skippedCodactas.length, 1);
    assert.equal(run1.skippedCodactas[0].codacta, "600007");
    assert.equal(run1.pendingCount, 1);
    assert.ok(progressEvents.some((e) => e.currentIndex === 7 && e.completedCount === 6));

    // Verify actas 1..6 & 8 are persisted incrementally even with failure on 7
    const cacheAfterFail = loadTeamPlayerStatsCache(
      { temporadaId: "22", competicionId: "27786100", grupoId: "27786685", canonicalTeamKey: "cod_999" },
      "EQUIPO PRUEBA",
      90
    );
    assert.equal(Object.keys(cacheAfterFail.actasByCodacta).length, 7);
    assert.equal(Boolean(cacheAfterFail.actasByCodacta["600006"]), true);
    assert.equal(Boolean(cacheAfterFail.actasByCodacta["600007"]), false);

    // 2) Retry pending: must ONLY request 600007 and never re-download the 7 cached actas
    requestedBatches.length = 0;
    failActa7 = false;
    const run2 = await syncTeamPlayerStatsOnDemand({
      config,
      team,
      codactasFilter: ["600007"],
      interActaDelayMs: 0,
      fetchFn: mockFetch,
      getHeadersFn: async () => ({ Authorization: "Bearer test", "Content-Type": "application/json" }),
    });
    assert.deepEqual(requestedBatches, [["600007"]]);
    assert.equal(run2.fetchedCount, 1);
    assert.equal(run2.pendingCount, 0);
    assert.equal(Object.keys(run2.cache.actasByCodacta).length, 8);

    // 3) Cancellation on forceAll preserves prior valid cache & stops after abort
    requestedBatches.length = 0;
    const ac = new AbortController();
    const runCancelled = await syncTeamPlayerStatsOnDemand({
      config,
      team,
      forceAll: true,
      signal: ac.signal,
      interActaDelayMs: 0,
      fetchFn: (async (url: any, init: any) => {
        const res = await mockFetch(url, init);
        if (requestedBatches.length === 2) {
          ac.abort();
        }
        return res;
      }) as typeof fetch,
      getHeadersFn: async () => ({ Authorization: "Bearer test", "Content-Type": "application/json" }),
    });
    assert.equal(runCancelled.cancelled, true);
    assert.equal(requestedBatches.length, 2);
    assert.equal(Object.keys(runCancelled.cache.actasByCodacta).length, 8);
  } finally {
    (globalThis as any).localStorage = prevStorage;
  }
});

test("buildRffmActaNextDataUrl uses codacta param (not id) and includes competition context", () => {
  const ctx = { temporadaId: "22", competicionId: "27786100", grupoId: "27786685" };
  const nextUrl = buildRffmActaNextDataUrl("GeSl2ExNN2IQEoKiY8Zvc", "5688516", ctx);
  assert.equal(
    nextUrl,
    "https://www.rffm.es/_next/data/GeSl2ExNN2IQEoKiY8Zvc/acta-partido/5688516.json?temporada=22&competicion=27786100&grupo=27786685&codacta=5688516"
  );
  assert.equal(nextUrl.includes("id="), false);

  const htmlUrl = buildRffmActaHtmlUrl("5688516", ctx);
  assert.equal(
    htmlUrl,
    "https://www.rffm.es/acta-partido/5688516?temporada=22&competicion=27786100&grupo=27786685"
  );
});

test("formatOfficialPlayerName preserves tildes, surnames, connectors and never invents missing names", () => {
  assert.equal(formatOfficialPlayerName("GARCÍA MIRALLES, BELÉN"), "Belén García Miralles");
  assert.equal(formatOfficialPlayerName("DE LA TORRE PÉREZ, MARÍA DEL MAR"), "María del Mar de la Torre Pérez");
  assert.equal(formatOfficialPlayerName("FERNÁNDEZ-VALDÉS, LUCÍA"), "Lucía Fernández-Valdés");
  assert.equal(formatOfficialPlayerName("   "), "");
  assert.equal(formatOfficialPlayerName(null), "");
});

test("isSeniorCompetitionCategory enables full names by default only for Senior categories and protects Juvenil/minors", () => {
  assert.equal(isSeniorCompetitionCategory("SENIOR FEMENINO", "Tercera Federación Femenina - Grupo 7"), true);
  assert.equal(isSeniorCompetitionCategory("SENIOR MASCULINO", "Preferente Aficionados"), true);
  assert.equal(isSeniorCompetitionCategory("JUVENIL A", "Primera Juvenil"), false);
  assert.equal(isSeniorCompetitionCategory("JUVENIL B", "Segunda Juvenil"), false);
  assert.equal(isSeniorCompetitionCategory("CADETE A", "Primera Cadete"), false);
  assert.equal(isSeniorCompetitionCategory("INFANTIL B", "Segunda Infantil - Grupo 50"), false);
  assert.equal(isSeniorCompetitionCategory("ALEVIN A F11", "Primera Alevín"), false);
  assert.equal(isSeniorCompetitionCategory("BENJAMIN A", "Preferente Benjamín"), false);
  assert.equal(isSeniorCompetitionCategory("PRE BENJAMIN A", "Prebenjamín"), false);
});

test("resolvePlayerVisibleIdentity handles full names, minor masking, missing name fallback and codjugador separation", () => {
  const withName = {
    authorizedName: "LÓPEZ FERNÁNDEZ, MARÍA",
    initials: "M. L. F.",
    codjugador: "2476263",
    dorsalMostFrequent: "12",
  };

  const seniorView = resolvePlayerVisibleIdentity(withName, true);
  assert.equal(seniorView.displayName, "María López Fernández");
  assert.equal(seniorView.isFullNameShown, true);
  assert.equal(seniorView.fallbackNotice, null);

  const minorDefaultView = resolvePlayerVisibleIdentity(withName, false);
  assert.equal(minorDefaultView.displayName, "M. L. F.");
  assert.equal(minorDefaultView.isFullNameShown, false);
  assert.equal(minorDefaultView.fallbackNotice, null);

  const missingName = {
    authorizedName: "",
    initials: "J. N/D",
    codjugador: "998877",
    dorsalMostFrequent: "7",
  };
  const missingView = resolvePlayerVisibleIdentity(missingName, true);
  assert.equal(missingView.displayName, "Jugadora RFFM 998877");
  assert.equal(missingView.hasOfficialName, false);
  assert.equal(missingView.fallbackNotice, "Nombre completo no disponible en acta RFFM");

  // Same name/dorsal across different codjugador must never merge
  const fakeCache: TeamPlayerStatsCache = {
    scopeKey: "t22::c1::g1::cod_1",
    temporadaId: "22",
    competicionId: "1",
    grupoId: "1",
    canonicalTeamKey: "cod_1",
    teamDisplayName: "PRUEBA",
    matchDurationMinutes: 90,
    updatedAt: "",
    actasByCodacta: {
      "100": {
        codacta: "100",
        actaUrl: "",
        jornada: 1,
        fecha: "2026-10-01",
        local: "PRUEBA",
        visitante: "RIVAL",
        targetTeamSide: "local",
        targetTeamNameInActa: "PRUEBA",
        rivalTeamNameInActa: "RIVAL",
        golesLocal: 1,
        golesVisitante: 0,
        golesEquipo: 1,
        golesRival: 0,
        actaCerrada: true,
        matchDurationMinutes: 90,
        teamIntegrityStatus: "completo",
        substitutionsRecordedCount: 0,
        extractedAt: "",
        players: [
          {
            playerKey: "rffm:111",
            codjugador: "111",
            identitySource: "codjugador",
            initials: "M. G.",
            dorsal: "10",
            authorizedName: "GARCÍA, MARÍA",
            esPortera: false,
            esCapitana: false,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: "completo",
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: 0,
            minutoSalida: null,
            goles: 0,
            tarjetasAmarillas: 0,
            doblesAmarillas: 0,
            tarjetasRojas: 0,
          },
          {
            playerKey: "rffm:222",
            codjugador: "222",
            identitySource: "codjugador",
            initials: "M. G.",
            dorsal: "10",
            authorizedName: "GARCÍA, MARÍA",
            esPortera: false,
            esCapitana: false,
            titular: true,
            suplente: false,
            partidoDisputado: true,
            minutosJugados: 90,
            integrityStatus: "completo",
            intervals: [{ inMinute: 0, outMinute: 90 }],
            minutoEntrada: 0,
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
  const agg = aggregateTeamPlayerStats({
    cache: fakeCache,
    teamMatches: [{ jornada: 1, fecha: "2026-10-01", hora: "", campo: "", local: "PRUEBA", visitante: "RIVAL", golesLocal: "1", golesVisitante: "0", disputado: true, codacta: "100", actaUrl: "" }],
    stretch: { mode: "all" },
    matchDurationMinutes: 90,
  });
  assert.equal(agg.players.length, 2);
});

test("matchesPlayerSearchQuery and sortAggregatedPlayers support full names, accents, dorsal and codjugador", () => {
  const player = {
    authorizedName: "GARCÍA MIRALLES, BELÉN",
    initials: "B. G. M.",
    codjugador: "555111",
    dorsalMostFrequent: "14",
    dorsalesUsados: ["14"],
  };

  // Full name search works accent-insensitively when full names are enabled
  assert.equal(matchesPlayerSearchQuery(player, "belen garcia", true), true);
  assert.equal(matchesPlayerSearchQuery(player, "Miralles", true), true);
  assert.equal(matchesPlayerSearchQuery(player, "14", true), true);
  assert.equal(matchesPlayerSearchQuery(player, "555111", true), true);
  assert.equal(matchesPlayerSearchQuery(player, "B. G. M.", true), true);

  // When minor minimization is active (allowFullNameSearch = false), full name does not leak via search guesses
  assert.equal(matchesPlayerSearchQuery(player, "Miralles", false), false);
  assert.equal(matchesPlayerSearchQuery(player, "14", false), true);
  assert.equal(matchesPlayerSearchQuery(player, "555111", false), true);

  const pA: any = { playerKey: "rffm:1", codjugador: "1", initials: "Z. A.", authorizedName: "ALONSO, ZOE", minutosTotales: 90, partidosDisputados: 1, partidosConvocado: 1, goles: 0, titularidades: 1, tarjetasAmarillas: 0, tarjetasRojas: 0 };
  const pB: any = { playerKey: "rffm:2", codjugador: "2", initials: "A. Z.", authorizedName: "ZAPATA, ANA", minutosTotales: 90, partidosDisputados: 1, partidosConvocado: 1, goles: 0, titularidades: 1, tarjetasAmarillas: 0, tarjetasRojas: 0 };
  const sortedByName = sortAggregatedPlayers([pA, pB], "nombre", { useFullNames: true });
  assert.equal(sortedByName[0].codjugador, "2"); // "Ana Zapata" before "Zoe Alonso"
});

test("doesMatchBelongToTeam prioritizes codEquipoLocal/Visitante, avoids truncated shortName collisions, and recovers numeric scope from urlCalendario", async () => {
  const madridC = {
    id: "rffm-team-10698749",
    codequipo: "10698749",
    name: "MADRID C.F. FEMENINO 'C'",
    shortName: "MADRID C.F. FEMENINO '",
    crestUrl: "",
  };
  const madridB = {
    id: "rffm-team-10698748",
    codequipo: "10698748",
    name: "MADRID C.F. FEMENINO 'B'",
    shortName: "MADRID C.F. FEMENINO '",
    crestUrl: "",
  };
  const colmenar = {
    id: "rffm-team-225",
    codequipo: "225",
    name: "A.D. COLMENAR VIEJO 'A'",
    shortName: "COLMENAR VIEJO 'A'",
    crestUrl: "",
  };

  // Match belonging to Madrid CFF B must NOT match Madrid CFF C even with identical 22-char truncated shortName
  const matchMadridB = {
    jornada: 1,
    fecha: "2026-09-14",
    hora: "12:00",
    campo: "Matapiñonera",
    local: "MADRID C.F. FEMENINO 'B'",
    visitante: "OTRO CLUB",
    golesLocal: "2",
    golesVisitante: "1",
    disputado: true,
    codacta: "5688001",
    actaUrl: "",
    codEquipoLocal: "10698748",
    codEquipoVisitante: "99901",
  };
  assert.equal(doesMatchBelongToTeam(matchMadridB, madridB), true);
  assert.equal(doesMatchBelongToTeam(matchMadridB, madridC), false);

  // Even without codEquipoLocal/Visitante, tFull exists so truncated tShort must NOT cause false substring match
  const matchMadridBNoCodes = { ...matchMadridB, codEquipoLocal: undefined, codEquipoVisitante: undefined };
  assert.equal(doesMatchBelongToTeam(matchMadridBNoCodes, madridB), true);
  assert.equal(doesMatchBelongToTeam(matchMadridBNoCodes, madridC), false);

  // Match for Colmenar Viejo A matches cleanly by code and by stripped prefix shortName
  const matchColmenar = {
    jornada: 1,
    fecha: "2026-09-14",
    hora: "11:00",
    campo: "Alberto Ruiz",
    local: "A.D. COLMENAR VIEJO 'A'",
    visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
    golesLocal: "1",
    golesVisitante: "2",
    disputado: true,
    codacta: "5688002",
    actaUrl: "",
    codEquipoLocal: "225",
    codEquipoVisitante: "24214439",
  };
  assert.equal(doesMatchBelongToTeam(matchColmenar, colmenar), true);

  // Recover numeric temporadaId / competicionId / grupoId from urlCalendario when missing or non-numeric
  const incompleteConfig: TeamCompetitionConfig = {
    teamName: "SENIOR FEMENINO",
    categoryName: "TERCERA FEDERACION FEMENINA - GRUPO 7",
    temporada: "2026-2027",
    temporadaId: "",
    competicionId: "",
    grupoId: "",
    federationName: "RFFM",
    urlCalendario: "https://www.rffm.es/competicion/calendario?temporada=22&competicion=27786100&grupo=27786685",
    urlClasificacion: "",
    urlActas: "",
    rivals: [colmenar],
    matches: [matchColmenar],
    jornadasDisputadas: [1],
    lastSync: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const scope = getScopeParamsForTeam(incompleteConfig, colmenar);
  assert.equal(scope.temporadaId, "22");
  assert.equal(scope.competicionId, "27786100");
  assert.equal(scope.grupoId, "27786685");
  assert.equal(scope.canonicalTeamKey, "cod_225");

  const matched = getTeamMatchesWithCodacta(incompleteConfig, colmenar);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].codacta, "5688002");

  // Also test when urlCalendario has no query params and temporada="2026-2027": payload must omit non-numeric IDs instead of sending "2026-2027"/"default"
  const store = new Map<string, string>();
  const prevStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    get length() { return store.size; },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  try {
    const bareConfig: TeamCompetitionConfig = {
      ...incompleteConfig,
      urlCalendario: "",
    };
    let capturedPayload: any = null;
    await syncTeamPlayerStatsOnDemand({
      config: bareConfig,
      team: colmenar,
      interActaDelayMs: 0,
      getHeadersFn: async () => ({ Authorization: "Bearer test", "Content-Type": "application/json" }),
      fetchFn: (async (_url: any, init: any) => {
        capturedPayload = JSON.parse(String(init?.body || "{}"));
        return new Response(JSON.stringify({ ok: true, extractedActas: [], skippedCodactas: [] }), { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(capturedPayload.temporadaId, "");
    assert.equal(capturedPayload.competicionId, "");
    assert.equal(capturedPayload.grupoId, "");
    assert.equal(capturedPayload.teamCodequipo, "225");
  } finally {
    (globalThis as any).localStorage = prevStorage;
  }
});

test("extractCalendarData includes all future scheduled RFFM rounds (J15-J30) without marking pre-assigned codactas as disputed and deduplicates matches", async () => {
  const prevFetch = globalThis.fetch;
  const wrapNext = (pageProps: any) =>
    `<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script></html>`;

  const standingsPayload = {
    standings: {
      competicion: "TERCERA FEDERACION FEMENINA",
      grupo: "GRUPO 7",
      clasificacion: [
        { codequipo: "24214439", nombre: "S.A.D. FUNDACION RAYO VALLECANO 'B'", posicion: "3", puntos: "28", jugados: "14", ganados: "9", empatados: "1", perdidos: "4", goles_a_favor: "30", goles_en_contra: "14" },
        { codequipo: "526558", nombre: "JUVENTUD SANSE", posicion: "8", puntos: "19", jugados: "14", ganados: "5", empatados: "4", perdidos: "5", goles_a_favor: "20", goles_en_contra: "21" },
      ],
    },
  };

  const calendarPayload = {
    calendar: {
      competicion: "TERCERA FEDERACION FEMENINA",
      grupo: "GRUPO 7",
      temporada: "2026-2027",
      rounds: [
        {
          codjornada: "14",
          jornada: "14 (20-12-2026)",
          equipos: [
            {
              codacta: "5688838",
              codigo_equipo_local: "526558",
              equipo_local: "JUVENTUD SANSE",
              codigo_equipo_visitante: "24214439",
              equipo_visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
              goles_casa: "1",
              goles_visitante: "3",
              fecha: "20-12-2026",
              hora: "12:00",
              campo: "DEHESA VIEJA",
            },
          ],
        },
        {
          codjornada: "15",
          jornada: "15 (10-01-2027)",
          equipos: [
            {
              codacta: "5688845",
              codigo_equipo_local: "24214439",
              equipo_local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
              codigo_equipo_visitante: "526558",
              equipo_visitante: "JUVENTUD SANSE",
              goles_casa: "",
              goles_visitante: "",
              fecha: "10-01-2027",
              hora: "11:00",
              campo: "CIUDAD DPTVA. FUND. RAYO VALLECANO 4 (HA)(HA)",
            },
            {
              // Duplicate slot & BYE slot must be filtered/deduped cleanly
              codacta: "5688845",
              codigo_equipo_local: "24214439",
              equipo_local: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
              codigo_equipo_visitante: "526558",
              equipo_visitante: "JUVENTUD SANSE",
              goles_casa: "",
              goles_visitante: "",
              fecha: "10-01-2027",
              hora: "11:00",
            },
            {
              codacta: "5688846",
              codigo_equipo_local: "-1",
              equipo_local: "Equipo Fuera (No asignado)",
              codigo_equipo_visitante: "999",
              equipo_visitante: "RIVAL DESCANSA",
              goles_casa: "",
              goles_visitante: "",
            },
          ],
        },
        {
          codjornada: "30",
          jornada: "30 (09-05-2027)",
          equipos: [
            {
              codacta: "5688999",
              codigo_equipo_local: "526558",
              equipo_local: "JUVENTUD SANSE",
              codigo_equipo_visitante: "24214439",
              equipo_visitante: "S.A.D. FUNDACION RAYO VALLECANO 'B'",
              goles_casa: "",
              goles_visitante: "",
              fecha: "",
              hora: "",
            },
          ],
        },
      ],
    },
  };

  const resultsPayload = {
    results: {
      jornada: "14",
      partidos: [],
      listado_jornadas: [{ jornadas: [{ codjornada: "14" }, { codjornada: "15" }, { codjornada: "30" }] }],
    },
  };

  globalThis.fetch = (async (url: any) => {
    const u = String(url);
    if (u.includes("/clasificaciones")) return new Response(wrapNext(standingsPayload), { status: 200 });
    if (u.includes("/calendario")) return new Response(wrapNext(calendarPayload), { status: 200 });
    return new Response(wrapNext(resultsPayload), { status: 200 });
  }) as typeof fetch;

  try {
    const res = await extractCalendarData({
      calendarUrl: "https://www.rffm.es/competicion/calendario?temporada=22&competicion=27786100&grupo=27786685&tipojuego=1",
      teamName: "SENIOR FEMENINO",
    });

    assert.equal(res.ok, true);
    assert.deepEqual(res.jornadasDisputadas, [14]);
    assert.equal(res.matches.length, 3);

    const j14 = res.matches.find((m: any) => m.jornada === 14)!;
    const j15 = res.matches.find((m: any) => m.jornada === 15)!;
    const j30 = res.matches.find((m: any) => m.jornada === 30)!;

    assert.equal(j14.disputado, true);
    assert.equal(j14.golesLocal, "1");
    assert.equal(j14.golesVisitante, "3");

    assert.equal(j15.disputado, false);
    assert.equal(j15.codacta, "5688845");
    assert.equal(j15.golesLocal, "");
    assert.equal(j15.golesVisitante, "");
    assert.equal(j15.fecha, "10-01-2027");
    assert.equal(j15.hora, "11:00");

    assert.equal(j30.disputado, false);
    assert.equal(j30.fecha, "09-05-2027");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

