import type {
  MinuteIntegrityStatus,
  PlayerIdentitySource,
  PlayerMatchAppearance,
  PlayerSubstitutionInterval,
  TeamActaPlayerExtraction,
} from "../types/rffmPlayerStats";

const RFFM_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
};

export interface RffmRawPlayerRow {
  codjugador?: string;
  dorsal?: string | number;
  nombre_jugador?: string;
  titular?: string;
  suplente?: string;
  capitan?: string;
  portero?: string;
  participacion?: string;
}

export interface RffmRawSubstitutionRow {
  minuto?: string | number;
  codjugador_entra?: string;
  entradorsal?: string | number;
  nombre_jugador_entra?: string;
  codjugador_sale?: string;
  saledorsal?: string | number;
  nombre_jugador_sale?: string;
}

export interface RffmRawGoalRow {
  codjugador?: string;
  nombre_jugador?: string;
  minuto?: string | number;
  tipo_gol?: string;
}

export interface RffmRawCardRow {
  codigo_tipo_amonestacion?: string;
  codjugador?: string;
  segunda_amarilla?: string;
  minuto?: string | number;
  nombre_jugador?: string;
}

export interface RffmRawActaGame {
  codacta?: string;
  jornada?: string | number;
  fecha?: string;
  acta_cerrada?: string;
  codigo_equipo_local?: string;
  equipo_local?: string;
  goles_local?: string | number;
  codigo_equipo_visitante?: string;
  equipo_visitante?: string;
  goles_visitante?: string | number;
  jugadores_equipo_local?: RffmRawPlayerRow[];
  jugadores_equipo_visitante?: RffmRawPlayerRow[];
  sustituciones_equipo_local?: RffmRawSubstitutionRow[];
  sustituciones_equipo_visitante?: RffmRawSubstitutionRow[];
  goles_equipo_local?: RffmRawGoalRow[];
  goles_equipo_visitante?: RffmRawGoalRow[];
  tarjetas_equipo_local?: RffmRawCardRow[];
  tarjetas_equipo_visitante?: RffmRawCardRow[];
}

export interface RffmTeamActaRequestItem {
  codacta: string;
  jornada?: number;
  fecha?: string;
  local?: string;
  visitante?: string;
}

export function normalizeTextToken(raw?: string | number | null): string {
  return String(raw ?? "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9,\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeCanonicalPersonName(raw?: string | null): string {
  const clean = normalizeTextToken(raw);
  if (!clean) return "";
  if (clean.includes(",")) {
    const [surnamesPart, firstPart] = clean.split(",", 2).map((s) => s.trim());
    const reordered = `${firstPart || ""} ${surnamesPart || ""}`.replace(/\s+/g, " ").trim();
    return reordered || clean.replace(/,/g, " ").replace(/\s+/g, " ").trim();
  }
  return clean;
}

export function normalizeTeamCompareKey(raw?: string | null): string {
  return normalizeTextToken(raw).replace(/,/g, " ").replace(/\s+/g, " ").trim();
}

export function formatProtectedInitials(rawName?: string | null): string {
  const clean = normalizeTextToken(rawName);
  if (!clean) return "J. N/D";

  let orderedWords: string[] = [];
  if (clean.includes(",")) {
    const [surnamesPart, firstPart] = clean.split(",", 2);
    const firstTokens = (firstPart || "").split(/\s+/).filter(Boolean);
    const surnameTokens = (surnamesPart || "").split(/\s+/).filter(Boolean);
    orderedWords = [...firstTokens, ...surnameTokens];
  } else {
    orderedWords = clean.split(/\s+/).filter(Boolean);
  }

  if (orderedWords.length === 0) return "J. N/D";
  return orderedWords.map((w) => `${w.charAt(0)}.`).join(" ");
}

export function resolvePlayerIdentity(row: RffmRawPlayerRow): {
  playerKey: string;
  codjugador: string;
  identitySource: PlayerIdentitySource;
} {
  const cod = String(row.codjugador || "").trim();
  if (cod) {
    return {
      playerKey: `rffm:${cod}`,
      codjugador: cod,
      identitySource: "codjugador",
    };
  }
  const canonical = normalizeCanonicalPersonName(row.nombre_jugador) || "DESCONOCIDA";
  return {
    playerKey: `name:${canonical}`,
    codjugador: "",
    identitySource: "nombre_dorsal_fallback",
  };
}

export function identifyTargetTeamSide(
  game: RffmRawActaGame,
  target: { teamCodequipo?: string; teamName?: string }
): "local" | "visitante" | null {
  const code = String(target.teamCodequipo || "").trim();
  if (code) {
    if (String(game.codigo_equipo_local || "").trim() === code) return "local";
    if (String(game.codigo_equipo_visitante || "").trim() === code) return "visitante";
  }

  const targetNorm = normalizeTeamCompareKey(target.teamName);
  if (!targetNorm) return null;

  const localNorm = normalizeTeamCompareKey(game.equipo_local);
  const visitNorm = normalizeTeamCompareKey(game.equipo_visitante);

  if (localNorm && localNorm === targetNorm) return "local";
  if (visitNorm && visitNorm === targetNorm) return "visitante";

  if (targetNorm.length >= 5) {
    const localContains = localNorm && (localNorm.includes(targetNorm) || targetNorm.includes(localNorm));
    const visitContains = visitNorm && (visitNorm.includes(targetNorm) || targetNorm.includes(visitNorm));
    if (localContains && !visitContains) return "local";
    if (visitContains && !localContains) return "visitante";
  }

  return null;
}

export function parseMinuteStrict(
  rawMin: unknown,
  matchDurationMinutes: number
): { valid: boolean; clamped: number | null; raw: string } {
  const raw = String(rawMin ?? "").trim();
  if (!raw) return { valid: false, clamped: null, raw: "" };

  // Handles strings like "35", "35'", "70+2"
  const clean = raw.replace(/['’ºª\s]/g, "");
  const plusMatch = clean.match(/^(\d{1,3})\+(\d{1,2})$/);
  if (plusMatch) {
    const base = parseInt(plusMatch[1], 10);
    if (isNaN(base) || base < 0 || base > matchDurationMinutes + 20) {
      return { valid: false, clamped: null, raw };
    }
    return {
      valid: true,
      clamped: Math.min(Math.max(base, 0), matchDurationMinutes),
      raw,
    };
  }

  if (!/^\d{1,3}$/.test(clean)) {
    return { valid: false, clamped: null, raw };
  }

  const num = parseInt(clean, 10);
  // RFFM emits "999" for unrecorded/post-match minutes
  if (isNaN(num) || num < 0 || num >= 900 || num > matchDurationMinutes + 20) {
    return { valid: false, clamped: null, raw };
  }

  return {
    valid: true,
    clamped: Math.min(Math.max(num, 0), matchDurationMinutes),
    raw,
  };
}

function parseSafeScore(value: unknown): number | null {
  if (value === "" || value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function computeTeamMatchPlayerAppearances(params: {
  game: RffmRawActaGame;
  side: "local" | "visitante";
  matchDurationMinutes: number;
  jornadaHint?: number;
  fechaHint?: string;
}): TeamActaPlayerExtraction {
  const { game, side, matchDurationMinutes, jornadaHint, fechaHint } = params;
  const codacta = String(game.codacta || "").trim();
  const isLocal = side === "local";
  const rawPlayers = Array.isArray(isLocal ? game.jugadores_equipo_local : game.jugadores_equipo_visitante)
    ? (isLocal ? game.jugadores_equipo_local : game.jugadores_equipo_visitante) || []
    : [];
  const rawSubs = Array.isArray(isLocal ? game.sustituciones_equipo_local : game.sustituciones_equipo_visitante)
    ? (isLocal ? game.sustituciones_equipo_local : game.sustituciones_equipo_visitante) || []
    : [];
  const rawGoals = Array.isArray(isLocal ? game.goles_equipo_local : game.goles_equipo_visitante)
    ? (isLocal ? game.goles_equipo_local : game.goles_equipo_visitante) || []
    : [];
  const rawCards = Array.isArray(isLocal ? game.tarjetas_equipo_local : game.tarjetas_equipo_visitante)
    ? (isLocal ? game.tarjetas_equipo_local : game.tarjetas_equipo_visitante) || []
    : [];

  const parsedJornada = parseInt(String(game.jornada ?? ""), 10);
  const jornada = Number.isFinite(parsedJornada) && parsedJornada > 0 ? parsedJornada : jornadaHint || 0;
  const fecha = String(game.fecha || fechaHint || "").trim();
  const golesLocal = parseSafeScore(game.goles_local);
  const golesVisitante = parseSafeScore(game.goles_visitante);
  const targetTeamNameInActa = String((isLocal ? game.equipo_local : game.equipo_visitante) || "").trim();
  const rivalTeamNameInActa = String((isLocal ? game.equipo_visitante : game.equipo_local) || "").trim();
  const extractedAt = new Date().toISOString();

  if (rawPlayers.length === 0) {
    return {
      codacta,
      actaUrl: codacta ? `https://www.rffm.es/acta-partido/${codacta}` : "",
      jornada,
      fecha,
      local: String(game.equipo_local || "").trim(),
      visitante: String(game.equipo_visitante || "").trim(),
      targetTeamSide: side,
      targetTeamNameInActa,
      rivalTeamNameInActa,
      golesLocal,
      golesVisitante,
      golesEquipo: isLocal ? golesLocal : golesVisitante,
      golesRival: isLocal ? golesVisitante : golesLocal,
      actaCerrada: String(game.acta_cerrada || "") === "1",
      matchDurationMinutes,
      teamIntegrityStatus: "incompleto_sin_alineacion",
      teamIntegrityReason: "El acta oficial no incluye alineación de jugadoras para este equipo.",
      substitutionsRecordedCount: rawSubs.length,
      players: [],
      extractedAt,
    };
  }

  // Deduplicate/map lineup players with stable identity key
  interface WorkingPlayer {
    playerKey: string;
    codjugador: string;
    identitySource: PlayerIdentitySource;
    initials: string;
    dorsal: string;
    authorizedName: string;
    canonicalName: string;
    esPortera: boolean;
    esCapitana: boolean;
    titular: boolean;
    suplente: boolean;
    participacionFlag: boolean;
    goles: number;
    ownGoals: number;
    tarjetasAmarillas: number;
    doblesAmarillas: number;
    tarjetasRojas: number;
    intervals: PlayerSubstitutionInterval[];
    onPitchFrom: number | null;
    expelledAt: number | null;
    inconsistentSub: boolean;
    invalidMinute: boolean;
    touchedBySub: boolean;
  }

  const workingMap = new Map<string, WorkingPlayer>();
  const playersByCod = new Map<string, WorkingPlayer>();
  const playersByCanonicalName = new Map<string, WorkingPlayer[]>();
  const playersByDorsal = new Map<string, WorkingPlayer[]>();

  for (const row of rawPlayers) {
    const id = resolvePlayerIdentity(row);
    const dorsal = String(row.dorsal ?? "").trim();
    const authorizedName = String(row.nombre_jugador || "").trim();
    const canonicalName = normalizeCanonicalPersonName(authorizedName);

    let wp = workingMap.get(id.playerKey);
    if (!wp) {
      wp = {
        playerKey: id.playerKey,
        codjugador: id.codjugador,
        identitySource: id.identitySource,
        initials: formatProtectedInitials(authorizedName),
        dorsal,
        authorizedName,
        canonicalName,
        esPortera: String(row.portero || "") === "1",
        esCapitana: String(row.capitan || "") === "1",
        titular: String(row.titular || "") === "1",
        suplente: String(row.suplente || "") === "1",
        participacionFlag: String(row.participacion || "") === "1",
        goles: 0,
        ownGoals: 0,
        tarjetasAmarillas: 0,
        doblesAmarillas: 0,
        tarjetasRojas: 0,
        intervals: [],
        onPitchFrom: String(row.titular || "") === "1" ? 0 : null,
        expelledAt: null,
        inconsistentSub: false,
        invalidMinute: false,
        touchedBySub: false,
      };
      workingMap.set(id.playerKey, wp);
      if (wp.codjugador) playersByCod.set(wp.codjugador, wp);
      if (wp.canonicalName) {
        const list = playersByCanonicalName.get(wp.canonicalName) || [];
        list.push(wp);
        playersByCanonicalName.set(wp.canonicalName, list);
      }
      if (wp.dorsal) {
        const dList = playersByDorsal.get(wp.dorsal) || [];
        dList.push(wp);
        playersByDorsal.set(wp.dorsal, dList);
      }
    }
  }

  const workingList = Array.from(workingMap.values());

  const findMatchingPlayer = (lookup: {
    codjugador?: string;
    name?: string | null;
    dorsal?: string | number | null;
  }): WorkingPlayer | null => {
    const cod = String(lookup.codjugador || "").trim();
    if (cod && playersByCod.has(cod)) {
      return playersByCod.get(cod)!;
    }

    const canon = normalizeCanonicalPersonName(lookup.name);
    const dorsal = String(lookup.dorsal ?? "").trim();

    if (canon) {
      const nameMatches = playersByCanonicalName.get(canon) || [];
      if (nameMatches.length === 1) return nameMatches[0];
      if (nameMatches.length > 1 && dorsal) {
        const byNameAndDorsal = nameMatches.find((p) => p.dorsal === dorsal);
        if (byNameAndDorsal) return byNameAndDorsal;
      }
    }

    if (dorsal) {
      const dMatches = playersByDorsal.get(dorsal) || [];
      if (dMatches.length === 1) return dMatches[0];
    }

    return null;
  };

  // Attribute goals (tipo_gol = "102" is own goal into own net: never credit to player's goals scored)
  for (const goal of rawGoals) {
    const tipoGol = String(goal.tipo_gol || "").trim();
    const wp = findMatchingPlayer({
      codjugador: goal.codjugador,
      name: goal.nombre_jugador,
    });
    if (!wp) continue;
    if (tipoGol === "102") {
      wp.ownGoals += 1;
      continue;
    }
    wp.goles += 1;
  }

  // Attribute cards (yellow = "100", double yellow / red != "100") and collect expulsion events
  interface ParsedExpulsion {
    originalIndex: number;
    min: number;
    validMinute: boolean;
    player: WorkingPlayer;
  }
  const parsedExpulsions: ParsedExpulsion[] = [];

  for (let cardIdx = 0; cardIdx < rawCards.length; cardIdx++) {
    const card = rawCards[cardIdx];
    const wp = findMatchingPlayer({
      codjugador: card.codjugador,
      name: card.nombre_jugador,
    });
    if (!wp) continue;
    const tipo = String(card.codigo_tipo_amonestacion || "").trim();
    const isSecondYellow = String(card.segunda_amarilla || "") === "1";
    const isExpulsion = (tipo !== "" && tipo !== "100") || isSecondYellow;

    if (!isExpulsion) {
      wp.tarjetasAmarillas += 1;
    } else {
      if (isSecondYellow) {
        wp.doblesAmarillas += 1;
      }
      wp.tarjetasRojas += 1;

      const parsedExpMin = parseMinuteStrict(card.minuto, matchDurationMinutes);
      parsedExpulsions.push({
        originalIndex: cardIdx,
        min: parsedExpMin.clamped ?? 0,
        validMinute: parsedExpMin.valid,
        player: wp,
      });
    }
  }

  // Process substitution & expulsion timeline
  const anyParticipationTrue = workingList.some((p) => p.participacionFlag);
  const anySubParticipatedFlag = workingList.some((p) => p.suplente && !p.titular && p.participacionFlag);
  const anySubHasEvent = workingList.some(
    (p) => p.suplente && !p.titular && (p.goles > 0 || p.ownGoals > 0 || p.tarjetasAmarillas > 0 || p.tarjetasRojas > 0)
  );

  let teamIntegrityStatus: MinuteIntegrityStatus = "completo";
  let teamIntegrityReason: string | undefined;

  if (rawSubs.length > 0) {
    interface ParsedSub {
      kind: "sub";
      originalIndex: number;
      min: number;
      outPlayer: WorkingPlayer | null;
      inPlayer: WorkingPlayer | null;
      hasOutRef: boolean;
      hasInRef: boolean;
      validMinute: boolean;
    }

    let hasInvalidSubMinute = false;
    let hasUnresolvedSubRef = false;

    const parsedSubs: ParsedSub[] = rawSubs.map((s, originalIndex) => {
      const parsedMin = parseMinuteStrict(s.minuto, matchDurationMinutes);
      if (!parsedMin.valid) hasInvalidSubMinute = true;

      const hasOutRef = Boolean(
        String(s.codjugador_sale || "").trim() ||
        String(s.nombre_jugador_sale || "").trim() ||
        String(s.saledorsal ?? "").trim()
      );
      const hasInRef = Boolean(
        String(s.codjugador_entra || "").trim() ||
        String(s.nombre_jugador_entra || "").trim() ||
        String(s.entradorsal ?? "").trim()
      );

      const outPlayer = hasOutRef
        ? findMatchingPlayer({
            codjugador: s.codjugador_sale,
            name: s.nombre_jugador_sale,
            dorsal: s.saledorsal,
          })
        : null;
      const inPlayer = hasInRef
        ? findMatchingPlayer({
            codjugador: s.codjugador_entra,
            name: s.nombre_jugador_entra,
            dorsal: s.entradorsal,
          })
        : null;

      if ((hasOutRef && !outPlayer) || (hasInRef && !inPlayer)) {
        hasUnresolvedSubRef = true;
      }

      return {
        kind: "sub" as const,
        originalIndex,
        min: parsedMin.clamped ?? 0,
        outPlayer,
        inPlayer,
        hasOutRef,
        hasInRef,
        validMinute: parsedMin.valid,
      };
    });

    if (hasInvalidSubMinute) {
      teamIntegrityStatus = "incompleto_minuto_invalido";
      teamIntegrityReason = "El acta incluye alguna sustitución con minuto no válido (ej. 999 o vacío).";
      workingList.forEach((p) => {
        if (p.titular || p.participacionFlag || p.goles > 0 || p.ownGoals > 0 || p.tarjetasAmarillas > 0 || p.tarjetasRojas > 0) {
          p.invalidMinute = true;
        }
      });
    } else {
      type TimelineEvent =
        | ParsedSub
        | {
            kind: "expulsion";
            originalIndex: number;
            min: number;
            player: WorkingPlayer;
          };

      const timeline: TimelineEvent[] = [...parsedSubs];

      for (const exp of parsedExpulsions) {
        if (!exp.validMinute) {
          exp.player.invalidMinute = true;
          exp.player.onPitchFrom = null;
        } else {
          timeline.push({
            kind: "expulsion",
            originalIndex: exp.originalIndex,
            min: exp.min,
            player: exp.player,
          });
        }
      }

      // If a sub and expulsion occur at the exact same minute, process sub before expulsion
      timeline.sort((a, b) => {
        if (a.min !== b.min) return a.min - b.min;
        if (a.kind !== b.kind) return a.kind === "sub" ? -1 : 1;
        return a.originalIndex - b.originalIndex;
      });

      for (const ev of timeline) {
        if (ev.kind === "sub") {
          if (ev.outPlayer) {
            ev.outPlayer.touchedBySub = true;
            if (ev.outPlayer.onPitchFrom !== null) {
              const startMin = ev.outPlayer.onPitchFrom;
              const endMin = Math.max(startMin, ev.min);
              ev.outPlayer.intervals.push({ inMinute: startMin, outMinute: endMin });
              ev.outPlayer.onPitchFrom = null;
            } else if (!ev.outPlayer.invalidMinute) {
              ev.outPlayer.inconsistentSub = true;
            }
          }
          if (ev.inPlayer) {
            ev.inPlayer.touchedBySub = true;
            if (ev.inPlayer.onPitchFrom === null && ev.inPlayer.expelledAt === null) {
              ev.inPlayer.onPitchFrom = ev.min;
            } else if (!ev.inPlayer.invalidMinute) {
              ev.inPlayer.inconsistentSub = true;
            }
          }
        } else {
          // Close pitch interval at expulsion minute (if still on pitch; ignore bench expulsions after sub-out)
          if (ev.player.onPitchFrom !== null && !ev.player.invalidMinute) {
            const startMin = ev.player.onPitchFrom;
            const endMin = Math.max(startMin, ev.min);
            ev.player.intervals.push({ inMinute: startMin, outMinute: endMin });
            ev.player.onPitchFrom = null;
            ev.player.expelledAt = endMin;
          }
        }
      }

      // Close remaining open stints at regulation full time
      for (const wp of workingList) {
        if (wp.onPitchFrom !== null && !wp.inconsistentSub && !wp.invalidMinute) {
          wp.intervals.push({ inMinute: wp.onPitchFrom, outMinute: matchDurationMinutes });
          wp.onPitchFrom = null;
        }
      }

      if (hasUnresolvedSubRef) {
        teamIntegrityStatus = "incompleto_sustitucion_inconsistente";
        teamIntegrityReason = "Alguna sustitución del acta no pudo emparejarse inequívocamente con una jugadora convocada.";
      }
    }
  } else {
    // 0 substitution events recorded in acta
    if (!anyParticipationTrue) {
      teamIntegrityStatus = "incompleto_sin_participacion_ni_sustituciones";
      teamIntegrityReason =
        "El acta no registra marcas de participación ni minutos de sustitución; los minutos no se estiman.";
    } else if (anySubParticipatedFlag || anySubHasEvent) {
      teamIntegrityStatus = "incompleto_cambios_sin_minuto";
      teamIntegrityReason =
        "El acta indica participación de suplentes sin minutos de sustitución (cambios volantes/sin cronometrar).";
    } else {
      // Confirmed: 0 substitutions, participation tracked, no bench players entered
      teamIntegrityStatus = "completo";
      for (const exp of parsedExpulsions) {
        if (!exp.validMinute) {
          exp.player.invalidMinute = true;
          exp.player.onPitchFrom = null;
        } else if (exp.player.onPitchFrom !== null) {
          const endMin = Math.max(exp.player.onPitchFrom, exp.min);
          exp.player.intervals.push({ inMinute: exp.player.onPitchFrom, outMinute: endMin });
          exp.player.onPitchFrom = null;
          exp.player.expelledAt = endMin;
        }
      }
      for (const wp of workingList) {
        if (wp.titular && wp.onPitchFrom !== null && !wp.invalidMinute) {
          wp.intervals.push({ inMinute: 0, outMinute: matchDurationMinutes });
          wp.onPitchFrom = null;
        }
      }
    }
  }

  let hasAnyIncompletePlayer = teamIntegrityStatus !== "completo";

  const players: PlayerMatchAppearance[] = workingList.map((wp) => {
    const hasEvent = wp.goles > 0 || wp.ownGoals > 0 || wp.tarjetasAmarillas > 0 || wp.tarjetasRojas > 0;
    const partidoDisputado =
      wp.titular || wp.participacionFlag || wp.touchedBySub || wp.intervals.length > 0 || hasEvent;

    let integrityStatus: MinuteIntegrityStatus = "completo";
    let integrityReason: string | undefined;
    let minutosJugados: number | null = null;

    if (wp.invalidMinute) {
      integrityStatus = "incompleto_minuto_invalido";
      integrityReason = "Minuto de sustitución no válido en el acta.";
      minutosJugados = null;
    } else if (wp.inconsistentSub) {
      integrityStatus = "incompleto_sustitucion_inconsistente";
      integrityReason = "Secuencia de entrada/salida inconsistente en el acta.";
      minutosJugados = null;
    } else if (teamIntegrityStatus === "incompleto_sin_participacion_ni_sustituciones") {
      integrityStatus = "incompleto_sin_participacion_ni_sustituciones";
      integrityReason = teamIntegrityReason;
      minutosJugados = null;
    } else if (teamIntegrityStatus === "incompleto_cambios_sin_minuto") {
      if (partidoDisputado) {
        integrityStatus = "incompleto_cambios_sin_minuto";
        integrityReason = teamIntegrityReason;
        minutosJugados = null;
      } else {
        integrityStatus = "completo";
        minutosJugados = 0;
      }
    } else if (rawSubs.length > 0 && partidoDisputado && !wp.titular && !wp.touchedBySub) {
      // Bench player flagged as played or scored/booked yet missing in substitution list
      integrityStatus = "incompleto_participacion_sin_minuto";
      integrityReason = "Participación registrada en acta sin evento de entrada en sustituciones.";
      minutosJugados = null;
    } else if (
      teamIntegrityStatus === "incompleto_sustitucion_inconsistente" &&
      partidoDisputado &&
      !wp.touchedBySub &&
      wp.titular
    ) {
      // An unresolved substitution could belong to a starter who finished on pitch
      integrityStatus = "incompleto_sustitucion_inconsistente";
      integrityReason = teamIntegrityReason;
      minutosJugados = null;
    } else if (!partidoDisputado) {
      integrityStatus = "completo";
      minutosJugados = 0;
    } else {
      const sum = wp.intervals.reduce(
        (acc, iv) => acc + Math.max(0, iv.outMinute - iv.inMinute),
        0
      );
      minutosJugados = Math.min(matchDurationMinutes, Math.max(0, sum));
    }

    if (integrityStatus !== "completo") {
      hasAnyIncompletePlayer = true;
    }

    const firstInterval = wp.intervals[0];
    const lastInterval = wp.intervals[wp.intervals.length - 1];
    const minutoEntrada =
      wp.intervals.length > 0
        ? firstInterval.inMinute
        : wp.titular
          ? 0
          : null;
    const minutoSalida =
      wp.intervals.length > 0 && (lastInterval.outMinute < matchDurationMinutes || wp.expelledAt !== null)
        ? lastInterval.outMinute
        : null;

    return {
      playerKey: wp.playerKey,
      codjugador: wp.codjugador,
      identitySource: wp.identitySource,
      initials: wp.initials,
      dorsal: wp.dorsal,
      authorizedName: wp.authorizedName,
      esPortera: wp.esPortera,
      esCapitana: wp.esCapitana,
      titular: wp.titular,
      suplente: wp.suplente,
      partidoDisputado,
      minutosJugados,
      integrityStatus,
      integrityReason,
      intervals: wp.intervals,
      minutoEntrada,
      minutoSalida,
      goles: wp.goles,
      tarjetasAmarillas: wp.tarjetasAmarillas,
      doblesAmarillas: wp.doblesAmarillas,
      tarjetasRojas: wp.tarjetasRojas,
    };
  });

  if (teamIntegrityStatus === "completo" && hasAnyIncompletePlayer) {
    const firstIncomplete = players.find((p) => p.integrityStatus !== "completo");
    if (firstIncomplete) {
      teamIntegrityStatus = firstIncomplete.integrityStatus;
      teamIntegrityReason = firstIncomplete.integrityReason;
    }
  }

  return {
    codacta,
    actaUrl: codacta ? `https://www.rffm.es/acta-partido/${codacta}` : "",
    jornada,
    fecha,
    local: String(game.equipo_local || "").trim(),
    visitante: String(game.equipo_visitante || "").trim(),
    targetTeamSide: side,
    targetTeamNameInActa,
    rivalTeamNameInActa,
    golesLocal,
    golesVisitante,
    golesEquipo: isLocal ? golesLocal : golesVisitante,
    golesRival: isLocal ? golesVisitante : golesLocal,
    actaCerrada: String(game.acta_cerrada || "") === "1",
    matchDurationMinutes,
    teamIntegrityStatus,
    teamIntegrityReason,
    substitutionsRecordedCount: rawSubs.length,
    players,
    extractedAt,
  };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const DEFAULT_SINGLE_ACTA_BUDGET_MS = 22_000;
export const DEFAULT_BATCH_ACTA_BUDGET_MS = 25_000;

export interface RffmCompetitionContext {
  temporadaId?: string;
  competicionId?: string;
  grupoId?: string;
}

export interface RffmAttemptTrace {
  source: "build_id" | "next_data" | "html";
  url: string;
  httpStatus: number | null;
  elapsedMs: number;
  hasGame: boolean;
  error?: string;
}

export interface RffmFetchGameOutcome {
  game: RffmRawActaGame | null;
  buildId: string | null;
  retriable: boolean;
  failureReason: string | null;
  traces?: RffmAttemptTrace[];
}

const BUILD_ID_TTL_MS = 15 * 60 * 1000;
let cachedRffmBuildId: { value: string; fetchedAt: number } | null = null;

function sanitizeContextParam(val: unknown): string {
  const s = String(val ?? "").trim();
  return /^\d{1,12}$/.test(s) ? s : "";
}

export function buildRffmContextSearchParams(context?: RffmCompetitionContext): URLSearchParams {
  const qs = new URLSearchParams();
  const temporada = sanitizeContextParam(context?.temporadaId);
  const competicion = sanitizeContextParam(context?.competicionId);
  const grupo = sanitizeContextParam(context?.grupoId);
  if (temporada) qs.set("temporada", temporada);
  if (competicion) qs.set("competicion", competicion);
  if (grupo) qs.set("grupo", grupo);
  return qs;
}

export function buildRffmActaHtmlUrl(codacta: string, context?: RffmCompetitionContext): string {
  const base = `https://www.rffm.es/acta-partido/${encodeURIComponent(codacta)}`;
  const qs = buildRffmContextSearchParams(context).toString();
  return qs ? `${base}?${qs}` : base;
}

export function buildRffmActaNextDataUrl(
  buildId: string,
  codacta: string,
  context?: RffmCompetitionContext
): string {
  const qs = buildRffmContextSearchParams(context);
  qs.set("codacta", codacta);
  return `https://www.rffm.es/_next/data/${encodeURIComponent(buildId)}/acta-partido/${encodeURIComponent(codacta)}.json?${qs.toString()}`;
}

async function resolveRffmBuildId(
  deadlineMs: number,
  context?: RffmCompetitionContext,
  traces?: RffmAttemptTrace[]
): Promise<string | null> {
  if (cachedRffmBuildId && Date.now() - cachedRffmBuildId.fetchedAt < BUILD_ID_TTL_MS) {
    return cachedRffmBuildId.value;
  }

  const remaining = deadlineMs - Date.now();
  if (remaining <= 2_500) return null;

  const qs = buildRffmContextSearchParams(context).toString();
  const url = qs
    ? `https://www.rffm.es/competicion/calendario?${qs}`
    : "https://www.rffm.es/";
  const timeoutMs = Math.min(3_500, Math.max(500, remaining - 1_500));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = Date.now();

  try {
    const resp = await fetch(url, { headers: RFFM_HEADERS, signal: ctrl.signal });
    if (!resp.ok) {
      traces?.push({
        source: "build_id",
        url,
        httpStatus: resp.status,
        elapsedMs: Date.now() - t0,
        hasGame: false,
      });
      return null;
    }
    const html = await resp.text();
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) {
      traces?.push({
        source: "build_id",
        url,
        httpStatus: resp.status,
        elapsedMs: Date.now() - t0,
        hasGame: false,
        error: "Sin __NEXT_DATA__",
      });
      return null;
    }
    const json = JSON.parse(match[1]);
    const buildId = typeof json?.buildId === "string" && json.buildId ? json.buildId : null;
    traces?.push({
      source: "build_id",
      url,
      httpStatus: resp.status,
      elapsedMs: Date.now() - t0,
      hasGame: false,
    });
    if (buildId) {
      cachedRffmBuildId = { value: buildId, fetchedAt: Date.now() };
    }
    return buildId;
  } catch (err: any) {
    traces?.push({
      source: "build_id",
      url,
      httpStatus: null,
      elapsedMs: Date.now() - t0,
      hasGame: false,
      error: err?.name === "AbortError" ? "Timeout" : err?.message || "Error",
    });
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRffmGameSingleAttempt(
  codacta: string,
  deadlineMs: number,
  htmlCapMs = 8_500,
  nextDataCapMs = 8_000,
  context?: RffmCompetitionContext
): Promise<RffmFetchGameOutcome> {
  const traces: RffmAttemptTrace[] = [];
  const remainingInitial = deadlineMs - Date.now();
  if (remainingInitial <= 300) {
    return {
      game: null,
      buildId: null,
      retriable: false,
      failureReason: "Presupuesto de tiempo del servidor agotado antes de consultar RFFM.",
      traces,
    };
  }

  let buildId = await resolveRffmBuildId(deadlineMs, context, traces);
  let lastReason = "RFFM devolvió el acta vacía (game: null).";
  let lastRetriable = true;

  // 1) JSON-first: _next/data con parámetro correcto codacta + contexto de competición
  const remainingForNext = deadlineMs - Date.now();
  if (buildId && remainingForNext >= 800) {
    const nextTimeoutMs = Math.min(nextDataCapMs, Math.max(400, remainingForNext));
    const nextUrl = buildRffmActaNextDataUrl(buildId, codacta, context);
    const nextController = new AbortController();
    const nextTimer = setTimeout(() => nextController.abort(), nextTimeoutMs);
    const tNext = Date.now();

    try {
      const nextResp = await fetch(nextUrl, {
        headers: RFFM_HEADERS,
        signal: nextController.signal,
      });
      if (nextResp.ok) {
        const nextJson = await nextResp.json();
        const nextGame = (nextJson?.pageProps?.game as RffmRawActaGame) || null;
        traces.push({
          source: "next_data",
          url: nextUrl,
          httpStatus: nextResp.status,
          elapsedMs: Date.now() - tNext,
          hasGame: Boolean(nextGame),
        });
        if (nextGame) {
          return { game: nextGame, buildId, retriable: false, failureReason: null, traces };
        }
        // Si _next/data devuelve game: null, invalidar buildId cacheado por si RFFM rotó despliegue
        cachedRffmBuildId = null;
        lastReason = "RFFM devolvió game: null en _next/data.";
      } else {
        traces.push({
          source: "next_data",
          url: nextUrl,
          httpStatus: nextResp.status,
          elapsedMs: Date.now() - tNext,
          hasGame: false,
        });
        if (nextResp.status === 404) {
          // El buildId pudo caducar en un despliegue de RFFM; forzar refresco vía HTML
          cachedRffmBuildId = null;
          buildId = null;
        }
        lastReason = `RFFM devolvió HTTP ${nextResp.status} en _next/data.`;
      }
    } catch (err: any) {
      const isTimeout = err?.name === "AbortError";
      traces.push({
        source: "next_data",
        url: nextUrl,
        httpStatus: null,
        elapsedMs: Date.now() - tNext,
        hasGame: false,
        error: isTimeout ? "AbortError" : err?.message || "NetworkError",
      });
      lastReason = isTimeout
        ? `Timeout (${Math.round(nextTimeoutMs / 1000)} s) esperando _next/data de RFFM.`
        : `Error de conexión en _next/data: ${err?.message || "fallo de red"}.`;
    } finally {
      clearTimeout(nextTimer);
    }
  }

  // 2) Fallback HTML con los parámetros de contexto oficiales (?temporada=&competicion=&grupo=)
  const remainingForHtml = deadlineMs - Date.now();
  if (remainingForHtml <= 600) {
    return {
      game: null,
      buildId,
      retriable: lastRetriable,
      failureReason: lastReason,
      traces,
    };
  }

  const htmlTimeoutMs = Math.min(htmlCapMs, Math.max(400, remainingForHtml));
  const htmlUrl = buildRffmActaHtmlUrl(codacta, context);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), htmlTimeoutMs);
  const tHtml = Date.now();

  try {
    const response = await fetch(htmlUrl, {
      headers: RFFM_HEADERS,
      signal: controller.signal,
    });
    if (!response.ok) {
      traces.push({
        source: "html",
        url: htmlUrl,
        httpStatus: response.status,
        elapsedMs: Date.now() - tHtml,
        hasGame: false,
      });
      const retriable =
        response.status >= 500 || response.status === 429 || response.status === 408 || response.status === 404;
      return {
        game: null,
        buildId,
        retriable,
        failureReason: `RFFM devolvió HTTP ${response.status} al cargar HTML del acta.`,
        traces,
      };
    }

    const html = await response.text();
    const match = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) {
      traces.push({
        source: "html",
        url: htmlUrl,
        httpStatus: response.status,
        elapsedMs: Date.now() - tHtml,
        hasGame: false,
        error: "Sin __NEXT_DATA__",
      });
      return {
        game: null,
        buildId,
        retriable: true,
        failureReason: "La página HTML de RFFM no incluyó __NEXT_DATA__.",
        traces,
      };
    }

    const json = JSON.parse(match[1]);
    const game = (json?.props?.pageProps?.game as RffmRawActaGame) || null;
    const htmlBuildId = typeof json?.buildId === "string" && json.buildId ? json.buildId : buildId;
    if (htmlBuildId) {
      cachedRffmBuildId = { value: htmlBuildId, fetchedAt: Date.now() };
    }

    traces.push({
      source: "html",
      url: htmlUrl,
      httpStatus: response.status,
      elapsedMs: Date.now() - tHtml,
      hasGame: Boolean(game),
    });

    if (game) {
      return { game, buildId: htmlBuildId, retriable: false, failureReason: null, traces };
    }

    return {
      game: null,
      buildId: htmlBuildId,
      retriable: true,
      failureReason: "RFFM devolvió game: null tanto en _next/data como en HTML.",
      traces,
    };
  } catch (err: any) {
    const isTimeout = err?.name === "AbortError";
    traces.push({
      source: "html",
      url: htmlUrl,
      httpStatus: null,
      elapsedMs: Date.now() - tHtml,
      hasGame: false,
      error: isTimeout ? "AbortError" : err?.message || "NetworkError",
    });
    return {
      game: null,
      buildId,
      retriable: true,
      failureReason: isTimeout
        ? `Timeout (${Math.round(htmlTimeoutMs / 1000)} s) esperando HTML de RFFM (tras intento _next/data).`
        : `Error de conexión HTML con RFFM: ${err?.message || "fallo de red"}.`,
      traces,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchRffmGameWithBudget(
  codacta: string,
  deadlineMs: number,
  attemptFn?: (
    codacta: string,
    deadlineMs: number,
    htmlCapMs?: number,
    nextDataCapMs?: number,
    context?: RffmCompetitionContext
  ) => Promise<RffmFetchGameOutcome>,
  context?: RffmCompetitionContext
): Promise<{ game: RffmRawActaGame | null; failureReason: string | null; traces: RffmAttemptTrace[] }> {
  const runAttempt = attemptFn || fetchRffmGameSingleAttempt;
  const first = await runAttempt(codacta, deadlineMs, 8_500, 8_000, context);
  const allTraces: RffmAttemptTrace[] = [...(first.traces || [])];

  if (first.game) {
    return { game: first.game, failureReason: null, traces: allTraces };
  }
  if (!first.retriable) {
    return {
      game: null,
      failureReason: first.failureReason || "Acta no disponible en RFFM.",
      traces: allTraces,
    };
  }

  const remainingBeforePause = deadlineMs - Date.now();
  if (remainingBeforePause <= 2_500) {
    return {
      game: null,
      failureReason: first.failureReason || "Presupuesto de tiempo insuficiente para reintentar.",
      traces: allTraces,
    };
  }

  const pauseMs = Math.min(400, Math.max(0, remainingBeforePause - 2_000));
  if (pauseMs > 0) {
    await sleep(pauseMs);
  }

  if (deadlineMs - Date.now() <= 500) {
    return {
      game: null,
      failureReason: first.failureReason || "Presupuesto de tiempo agotado antes del reintento.",
      traces: allTraces,
    };
  }

  const second = await runAttempt(codacta, deadlineMs, 5_500, 5_500, context);
  allTraces.push(...(second.traces || []));

  if (second.game) {
    return { game: second.game, failureReason: null, traces: allTraces };
  }

  if (second.retriable && deadlineMs - Date.now() > 4_000) {
    const pause2Ms = Math.min(850, Math.max(0, deadlineMs - Date.now() - 3_000));
    if (pause2Ms > 0) {
      await sleep(pause2Ms);
    }
    if (deadlineMs - Date.now() > 1_200) {
      const third = await runAttempt(codacta, deadlineMs, 4_500, 4_500, context);
      allTraces.push(...(third.traces || []));
      if (third.game) {
        return { game: third.game, failureReason: null, traces: allTraces };
      }
      const finalThirdReason =
        third.failureReason && first.failureReason && third.failureReason.startsWith("Timeout") && first.failureReason.startsWith("Timeout")
          ? "Timeout esperando respuesta de RFFM en _next/data y HTML tras reintentos (límite estricto de 22 s)."
          : third.failureReason || second.failureReason || first.failureReason || "No se pudo descargar el acta desde RFFM tras reintentos.";
      return {
        game: null,
        failureReason: finalThirdReason,
        traces: allTraces,
      };
    }
  }

  const finalReason =
    second.failureReason && first.failureReason && second.failureReason.startsWith("Timeout") && first.failureReason.startsWith("Timeout")
      ? "Timeout esperando respuesta de RFFM en _next/data y HTML tras reintento (límite estricto de 22 s)."
      : second.failureReason || first.failureReason || "No se pudo descargar el acta desde RFFM tras reintento.";

  return {
    game: null,
    failureReason: finalReason,
    traces: allTraces,
  };
}

export async function defaultFetchRffmGameByCodacta(
  codacta: string,
  budgetMs = DEFAULT_SINGLE_ACTA_BUDGET_MS,
  context?: RffmCompetitionContext
): Promise<RffmRawActaGame | null> {
  const res = await fetchRffmGameWithBudget(codacta, Date.now() + budgetMs, undefined, context);
  return res.game;
}

export async function fetchAndExtractTeamActas(params: {
  matches: RffmTeamActaRequestItem[];
  teamCodequipo?: string;
  teamName?: string;
  matchDurationMinutes: number;
  temporadaId?: string;
  competicionId?: string;
  grupoId?: string;
  totalBudgetMs?: number;
  fetchGameByCodacta?: (codacta: string) => Promise<RffmRawActaGame | null>;
  fetchGameOutcome?: (codacta: string, deadlineMs: number) => Promise<{ game: RffmRawActaGame | null; failureReason: string | null; traces?: RffmAttemptTrace[] }>;
  concurrency?: number;
  interBatchDelayMs?: number;
  recoveryDelayMs?: number;
}): Promise<{
  extractedActas: TeamActaPlayerExtraction[];
  skippedCodactas: Array<{ codacta: string; reason: string }>;
  tracesByCodacta?: Record<string, RffmAttemptTrace[]>;
}> {
  const isCustomSimpleFetcher = Boolean(params.fetchGameByCodacta);
  const context: RffmCompetitionContext = {
    temporadaId: params.temporadaId,
    competicionId: params.competicionId,
    grupoId: params.grupoId,
  };
  const deduped = new Map<string, RffmTeamActaRequestItem>();
  for (const m of params.matches) {
    const code = String(m.codacta || "").trim();
    if (code && !deduped.has(code)) {
      deduped.set(code, { ...m, codacta: code });
    }
  }

  const queue = Array.from(deduped.values());
  const defaultBudget = queue.length <= 1 ? DEFAULT_SINGLE_ACTA_BUDGET_MS : DEFAULT_BATCH_ACTA_BUDGET_MS;
  const totalBudgetMs = Math.max(500, params.totalBudgetMs ?? defaultBudget);
  const deadlineMs = Date.now() + totalBudgetMs;

  const extractedActas: TeamActaPlayerExtraction[] = [];
  const skippedCodactas: Array<{ codacta: string; reason: string }> = [];
  const tracesByCodacta: Record<string, RffmAttemptTrace[]> = {};

  const extractMatchedItem = (item: RffmTeamActaRequestItem, game: RffmRawActaGame) => {
    const side = identifyTargetTeamSide(game, {
      teamCodequipo: params.teamCodequipo,
      teamName: params.teamName,
    });

    if (!side) {
      return {
        status: "permanent_skip" as const,
        codacta: item.codacta,
        reason: "El equipo seleccionado no coincide con el local ni visitante del acta.",
      };
    }

    const extracted = computeTeamMatchPlayerAppearances({
      game,
      side,
      matchDurationMinutes: params.matchDurationMinutes,
      jornadaHint: item.jornada,
      fechaHint: item.fecha,
    });

    return { status: "ok" as const, extracted };
  };

  // Ruta estándar optimizada por presupuesto (JSON-first _next/data + contexto + fallback HTML)
  if (!isCustomSimpleFetcher) {
    const fetchWithBudget =
      params.fetchGameOutcome ||
      ((c: string, dl: number) => fetchRffmGameWithBudget(c, dl, undefined, context));
    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (Date.now() >= deadlineMs - 200) {
        skippedCodactas.push({
          codacta: item.codacta,
          reason: "Presupuesto de tiempo máximo alcanzado en el servidor.",
        });
        continue;
      }

      if (i > 0 && (params.interBatchDelayMs ?? 150) > 0) {
        const pause = Math.min(params.interBatchDelayMs ?? 150, Math.max(0, deadlineMs - Date.now() - 500));
        if (pause > 0) await sleep(pause);
      }

      let outcome: { game: RffmRawActaGame | null; failureReason: string | null; traces?: RffmAttemptTrace[] };
      try {
        outcome = await fetchWithBudget(item.codacta, deadlineMs);
      } catch (err: any) {
        outcome = {
          game: null,
          failureReason: err?.message || "Error inesperado descargando el acta desde RFFM.",
        };
      }

      if (outcome.traces) {
        tracesByCodacta[item.codacta] = outcome.traces;
      }

      if (!outcome.game) {
        skippedCodactas.push({
          codacta: item.codacta,
          reason: outcome.failureReason || "No se pudo descargar el acta desde RFFM.",
        });
        continue;
      }

      const processed = extractMatchedItem(item, outcome.game);
      if (processed.status === "ok") {
        extractedActas.push(processed.extracted);
      } else {
        skippedCodactas.push({ codacta: processed.codacta, reason: processed.reason });
      }
    }

    extractedActas.sort((a, b) => a.jornada - b.jornada || a.codacta.localeCompare(b.codacta));
    return { extractedActas, skippedCodactas, tracesByCodacta };
  }

  // Ruta inyectada para tests unitarios con fetchGameByCodacta mockeado
  const fetchGame = params.fetchGameByCodacta!;
  const concurrency = Math.max(1, Math.min(3, params.concurrency ?? 2));
  const interBatchDelayMs = params.interBatchDelayMs ?? 0;
  const recoveryDelayMs = params.recoveryDelayMs ?? 0;
  const retryQueue: RffmTeamActaRequestItem[] = [];

  const processSimpleItem = async (item: RffmTeamActaRequestItem) => {
    let game: RffmRawActaGame | null = null;
    try {
      game = await fetchGame(item.codacta);
    } catch {
      game = null;
    }
    if (!game) {
      return { status: "retry" as const, item };
    }
    return extractMatchedItem(item, game);
  };

  for (let i = 0; i < queue.length; i += concurrency) {
    if (i > 0 && interBatchDelayMs > 0) {
      await sleep(interBatchDelayMs);
    }
    const batch = queue.slice(i, i + concurrency);
    const results = await Promise.all(batch.map((item) => processSimpleItem(item)));

    for (const r of results) {
      if (r.status === "ok") {
        extractedActas.push(r.extracted);
      } else if (r.status === "permanent_skip") {
        skippedCodactas.push({ codacta: r.codacta, reason: r.reason });
      } else {
        retryQueue.push(r.item);
      }
    }
  }

  if (retryQueue.length > 0) {
    if (recoveryDelayMs > 0) await sleep(recoveryDelayMs);
    for (let idx = 0; idx < retryQueue.length; idx++) {
      if (idx > 0 && recoveryDelayMs > 0) await sleep(Math.min(350, recoveryDelayMs));
      const item = retryQueue[idx];
      const res = await processSimpleItem(item);
      if (res.status === "ok") {
        extractedActas.push(res.extracted);
      } else if (res.status === "permanent_skip") {
        skippedCodactas.push({ codacta: res.codacta, reason: res.reason });
      } else {
        skippedCodactas.push({
          codacta: item.codacta,
          reason: "No se pudo descargar el acta desde RFFM tras reintentos (respuesta vacía).",
        });
      }
    }
  }

  extractedActas.sort((a, b) => a.jornada - b.jornada || a.codacta.localeCompare(b.codacta));
  return { extractedActas, skippedCodactas, tracesByCodacta };
}
