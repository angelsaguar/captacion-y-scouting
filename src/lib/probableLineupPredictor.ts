import { parseCalendarMatchDateMs } from '@/lib/competitionCalendarView';
import { resolveCompetitionMatchDuration } from '@/lib/matchDuration';
import {
  getPlayerAssignedPosition,
  PlayerPositionCode,
} from '@/lib/playerPositionsStore';
import {
  doesMatchBelongToTeam,
  getScopeParamsForTeam,
  normalizeCompareStr,
} from '@/lib/rffmPlayerStatsStore';
import { isDummyRivalTeam } from '@/lib/teamCompetitions';
import { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import {
  PlayerIdentitySource,
  TeamActaPlayerExtraction,
  TeamPlayerStatsCache,
} from '@/types/rffmPlayerStats';
import { RivalTeam } from '@/types/rivals';

export type LineupConfidenceLevel = 'alta' | 'media' | 'baja';

export type PlayerRotationRole = 'fija' | 'rotacion' | 'revulsivo' | 'ocasional';

export interface NextMatchInfo {
  found: boolean;
  jornada: number | null;
  fecha: string;
  hora: string;
  campo: string;
  rivalName: string;
  esLocal: boolean | null;
  status: 'pendiente' | 'aplazado' | null;
  reasonIfMissing: string | null;
}

export interface ProbableLineupPlayer {
  playerKey: string;
  codjugador: string;
  identitySource: PlayerIdentitySource;
  initials: string;
  authorizedName: string;
  dorsalMostFrequent: string;
  esPortera: boolean;
  /** Solo se rellena cuando existe dato fiable en actas RFFM (actualmente 'POR' si portero="1"). Nunca se inventa demarcación de campo. */
  reliablePositionLabel: 'POR' | null;
  /** Posición asignada manualmente y persistida en IndexedDB por codjugador + ámbito. */
  manualPosition: PlayerPositionCode | null;
  /** Posición efectiva sobre el campo: manualPosition si existe; si no, 'POR' si esPortera en acta; null -> POSICIÓN SIN ASIGNAR. */
  assignedPosition: PlayerPositionCode | null;
  convocatoriasTotales: number;
  titularidadesTotales: number;
  titularidadesUltimos5: number;
  actasEnUltimos5: number;
  /** Minutos sumados únicamente en actas con integridad completa; null si ninguna acta de la jugadora tiene minutaje fiable. */
  minutosDisputados: number | null;
  partidosConMinutosCompletos: number;
  partidosConMinutosIncompletos: number;
  participacionTotalCount: number;
  participacionRecienteCount: number;
  participacionRecientePct: number;
  frecuenciaTitularidadPct: number;
  rachaTitularReciente: number;
  rotacionStatus: PlayerRotationRole;
  probabilidadTitularidadPct: number;
  confidenceLevel: LineupConfidenceLevel;
  roleInPrediction: 'titular' | 'alternativa';
}

export interface TacticalPitchLayout {
  goalkeepers: ProbableLineupPlayer[];
  /** Filas tácticas ordenadas de ataque (arriba) a defensa (abajo) con orden interno Izquierda -> Centro -> Derecha */
  tacticalFieldRows: Array<{
    key: 'att' | 'am' | 'mid' | 'dm' | 'def';
    label: string;
    players: ProbableLineupPlayer[];
  }>;
  unassignedPlayers: ProbableLineupPlayer[];
  assignedCount: number;
  manualAssignedCount: number;
  unassignedCount: number;
  derivedFormationLabel: string | null;
}

export function buildTacticalPitchLayout(
  starters: ProbableLineupPlayer[]
): TacticalPitchLayout {
  const goalkeepers: ProbableLineupPlayer[] = [];
  const li: ProbableLineupPlayer[] = [];
  const dfc: ProbableLineupPlayer[] = [];
  const ld: ProbableLineupPlayer[] = [];
  const mcd: ProbableLineupPlayer[] = [];
  const mc: ProbableLineupPlayer[] = [];
  const mco: ProbableLineupPlayer[] = [];
  const ei: ProbableLineupPlayer[] = [];
  const dc: ProbableLineupPlayer[] = [];
  const ed: ProbableLineupPlayer[] = [];
  const unassignedPlayers: ProbableLineupPlayer[] = [];

  for (const player of starters) {
    const pos = player.assignedPosition;
    if (!pos) {
      unassignedPlayers.push(player);
      continue;
    }
    switch (pos) {
      case 'POR':
        goalkeepers.push(player);
        break;
      case 'LI':
        li.push(player);
        break;
      case 'DFC':
        dfc.push(player);
        break;
      case 'LD':
        ld.push(player);
        break;
      case 'MCD':
        mcd.push(player);
        break;
      case 'MC':
        mc.push(player);
        break;
      case 'MCO':
        mco.push(player);
        break;
      case 'EI':
        ei.push(player);
        break;
      case 'DC':
        dc.push(player);
        break;
      case 'ED':
        ed.push(player);
        break;
    }
  }

  // Orden lateral coherente dentro de cada línea: Izquierda -> Centro -> Derecha
  const defensePlayers = [...li, ...dfc, ...ld];
  const dmPlayers = [...mcd];
  const midPlayers = [...mc];
  const amPlayers = [...mco];
  const attackPlayers = [...ei, ...dc, ...ed];

  const tacticalFieldRows: TacticalPitchLayout['tacticalFieldRows'] = [];
  if (attackPlayers.length > 0) {
    tacticalFieldRows.push({ key: 'att', label: 'Ataque', players: attackPlayers });
  }
  if (amPlayers.length > 0) {
    tacticalFieldRows.push({ key: 'am', label: 'Mediapunta', players: amPlayers });
  }
  if (midPlayers.length > 0) {
    tacticalFieldRows.push({ key: 'mid', label: 'Mediocampo', players: midPlayers });
  }
  if (dmPlayers.length > 0) {
    tacticalFieldRows.push({ key: 'dm', label: 'Contención', players: dmPlayers });
  }
  if (defensePlayers.length > 0) {
    tacticalFieldRows.push({ key: 'def', label: 'Defensa', players: defensePlayers });
  }

  const manualAssignedCount = starters.filter((p) => p.manualPosition !== null).length;
  const unassignedCount = unassignedPlayers.length;
  const assignedCount = starters.length - unassignedCount;

  let derivedFormationLabel: string | null = null;
  if (manualAssignedCount > 0 && unassignedCount === 0 && defensePlayers.length > 0) {
    const middleTotal = dmPlayers.length + midPlayers.length + amPlayers.length;
    if (dmPlayers.length > 0 && amPlayers.length > 0 && midPlayers.length === 0 && attackPlayers.length > 0) {
      derivedFormationLabel = `${defensePlayers.length}-${dmPlayers.length}-${amPlayers.length}-${attackPlayers.length}`;
    } else if (middleTotal > 0 && attackPlayers.length > 0) {
      derivedFormationLabel = `${defensePlayers.length}-${middleTotal}-${attackPlayers.length}`;
    } else {
      const parts = [defensePlayers.length, dmPlayers.length, midPlayers.length, amPlayers.length, attackPlayers.length].filter((n) => n > 0);
      if (parts.length >= 2) derivedFormationLabel = parts.join('-');
    }
  }

  return {
    goalkeepers,
    tacticalFieldRows,
    unassignedPlayers,
    assignedCount,
    manualAssignedCount,
    unassignedCount,
    derivedFormationLabel,
  };
}

export interface ProbableLineupPrediction {
  analyzedTeamName: string;
  competitionScope: {
    temporadaId: string;
    competicionId: string;
    grupoId: string;
    categoryName: string;
  };
  nextMatch: NextMatchInfo;
  lastActaJornadaUsed: number | null;
  actasAnalyzedCount: number;
  actasRecentWindowCount: number;
  actasCompleteMinutesCount: number;
  actasIncompleteMinutesCount: number;
  hasSufficientData: boolean;
  insufficiencyReason: string | null;
  /** Las actas RFFM no contienen demarcaciones de campo ni sistema táctico; permanece false salvo datos posicionales verificables. */
  formationSupported: boolean;
  formationLabel: string | null;
  formationNote: string;
  starters: ProbableLineupPlayer[];
  alternatives: ProbableLineupPlayer[];
  allEvaluatedPlayers: ProbableLineupPlayer[];
  overallConfidence: LineupConfidenceLevel;
  reliabilityNotes: string[];
}

function hasNumericMatchScore(match: MatchActaRecord): boolean {
  const glRaw = match.golesLocal;
  const gvRaw = match.golesVisitante;
  if (
    glRaw === '' ||
    glRaw === null ||
    glRaw === undefined ||
    gvRaw === '' ||
    gvRaw === null ||
    gvRaw === undefined
  ) {
    return false;
  }
  const gl = Number(glRaw);
  const gv = Number(gvRaw);
  return !Number.isNaN(gl) && !Number.isNaN(gv) && Number.isFinite(gl) && Number.isFinite(gv);
}

function isPostponedOrSuspendedEstado(rawEstado?: string): boolean {
  const norm = normalizeCompareStr(rawEstado);
  if (!norm) return false;
  return (
    norm === 'S' ||
    norm === 'SUS' ||
    norm === 'APL' ||
    norm.includes('SUSPEND') ||
    norm.includes('APLAZ') ||
    norm.includes('CANCEL') ||
    norm.includes('ANULAD') ||
    norm.includes('INCOMPAREC')
  );
}

function isLocalSideTargetTeam(match: MatchActaRecord, targetTeam: RivalTeam): boolean {
  const teamCode = String(targetTeam.codequipo || '').trim();
  const localCode = String(match.codEquipoLocal || '').trim();
  const visitCode = String(match.codEquipoVisitante || '').trim();
  if (teamCode) {
    if (localCode && localCode === teamCode) return true;
    if (visitCode && visitCode === teamCode) return false;
  }

  const localNorm = normalizeCompareStr(match.local);
  const teamNorm = normalizeCompareStr(targetTeam.name);
  const shortNorm = normalizeCompareStr(targetTeam.shortName);
  if (localNorm === teamNorm || (shortNorm && localNorm === shortNorm)) return true;

  const visitNorm = normalizeCompareStr(match.visitante);
  if (visitNorm === teamNorm || (shortNorm && visitNorm === shortNorm)) return false;

  return teamNorm.length >= 6 && (localNorm.includes(teamNorm) || teamNorm.includes(localNorm));
}

export function findNextScheduledMatch(
  targetTeam: RivalTeam | null | undefined,
  competitionConfig: TeamCompetitionConfig | null | undefined
): NextMatchInfo {
  if (!targetTeam || !competitionConfig) {
    return {
      found: false,
      jornada: null,
      fecha: '',
      hora: '',
      campo: '',
      rivalName: '',
      esLocal: null,
      status: null,
      reasonIfMissing: 'No hay equipo ni configuración de competición seleccionada.',
    };
  }

  const allMatches = Array.isArray(competitionConfig.matches) ? competitionConfig.matches : [];
  if (allMatches.length === 0) {
    return {
      found: false,
      jornada: null,
      fecha: '',
      hora: '',
      campo: '',
      rivalName: '',
      esLocal: null,
      status: null,
      reasonIfMissing:
        'No existe calendario de competición cargado en IndexedDB/caché local para identificar el próximo partido.',
    };
  }

  const teamMatches = allMatches.filter((m) => {
    if (!m) return false;
    if (isDummyRivalTeam({ name: m.local, codequipo: m.codEquipoLocal })) return false;
    if (isDummyRivalTeam({ name: m.visitante, codequipo: m.codEquipoVisitante })) return false;
    return doesMatchBelongToTeam(m, targetTeam);
  });

  if (teamMatches.length === 0) {
    return {
      found: false,
      jornada: null,
      fecha: '',
      hora: '',
      campo: '',
      rivalName: '',
      esLocal: null,
      status: null,
      reasonIfMissing:
        'No se han encontrado encuentros asociados a este equipo en el calendario almacenado de la competición.',
    };
  }

  const playedTeamMatches = teamMatches.filter(
    (m) => hasNumericMatchScore(m) || Boolean(m.disputado)
  );
  const maxPlayedJornada = playedTeamMatches.reduce(
    (max, m) => Math.max(max, Number(m.jornada) || 0),
    0
  );

  const unplayedMatches = teamMatches.filter(
    (m) => !hasNumericMatchScore(m) && !m.disputado
  );

  if (unplayedMatches.length === 0) {
    return {
      found: false,
      jornada: null,
      fecha: '',
      hora: '',
      campo: '',
      rivalName: '',
      esLocal: null,
      status: null,
      reasonIfMissing:
        'Todos los partidos del equipo registrados en el calendario local ya figuran disputados; no queda ningún próximo encuentro pendiente.',
    };
  }

  const pendingAfterPlayed = unplayedMatches.filter(
    (m) => !isPostponedOrSuspendedEstado(m.estado) && (Number(m.jornada) || 0) > maxPlayedJornada
  );

  const pool =
    pendingAfterPlayed.length > 0
      ? pendingAfterPlayed
      : unplayedMatches;

  const sortedPool = [...pool].sort((a, b) => {
    const aPost = isPostponedOrSuspendedEstado(a.estado) ? 1 : 0;
    const bPost = isPostponedOrSuspendedEstado(b.estado) ? 1 : 0;
    if (aPost !== bPost) return aPost - bPost;
    const jDiff = (Number(a.jornada) || 0) - (Number(b.jornada) || 0);
    if (jDiff !== 0) return jDiff;
    return parseCalendarMatchDateMs(a.fecha, a.hora) - parseCalendarMatchDateMs(b.fecha, b.hora);
  });

  const next = sortedPool[0];
  const esLocal = isLocalSideTargetTeam(next, targetTeam);
  const rivalName = String(esLocal ? next.visitante : next.local || '').trim();
  const isPostponed = isPostponedOrSuspendedEstado(next.estado);

  return {
    found: true,
    jornada: Number(next.jornada) || null,
    fecha: String(next.fecha || '').trim(),
    hora: String(next.hora || '').trim(),
    campo: String(next.campo || '').trim(),
    rivalName: rivalName || 'Rival pendiente de definir',
    esLocal,
    status: isPostponed ? 'aplazado' : 'pendiente',
    reasonIfMissing: null,
  };
}

function doesPlayerCacheMatchScope(
  cache: TeamPlayerStatsCache | null | undefined,
  competitionConfig: TeamCompetitionConfig,
  targetTeam: RivalTeam
): boolean {
  if (!cache) return false;

  const cfgScope = getScopeParamsForTeam(competitionConfig, targetTeam);
  const cfgComp = String(competitionConfig.competicionId || '').trim();
  const cacheComp = String(cache.competicionId || '').trim();
  if (cfgComp && cacheComp && cfgComp !== cacheComp) return false;

  const cfgGrp = String(competitionConfig.grupoId || '').trim();
  const cacheGrp = String(cache.grupoId || '').trim();
  if (cfgGrp && cacheGrp && cfgGrp !== cacheGrp) return false;

  const cfgTemp = String(competitionConfig.temporadaId || '').trim();
  const cacheTemp = String(cache.temporadaId || '').trim();
  if (cfgTemp && cacheTemp && cfgTemp !== cacheTemp) return false;

  const targetCod = String(targetTeam.codequipo || '').trim();
  const cacheKey = String(cache.canonicalTeamKey || '').trim();
  if (
    targetCod &&
    /^cod_\d+$/.test(cacheKey) &&
    cfgScope.canonicalTeamKey.startsWith('cod_') &&
    cacheKey !== cfgScope.canonicalTeamKey
  ) {
    return false;
  }

  return true;
}

function buildRecencyWeights(length: number): number[] {
  if (length <= 0) return [];
  const raw: number[] = [];
  for (let i = 0; i < length; i += 1) {
    const latestBoost = length >= 3 && i === length - 1 ? 0.5 : 0;
    raw.push(i + 1 + latestBoost);
  }
  const sum = raw.reduce((acc, v) => acc + v, 0);
  return raw.map((v) => v / sum);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function predictProbableStartingLineup(params: {
  targetTeam: RivalTeam | null | undefined;
  competitionConfig: TeamCompetitionConfig | null | undefined;
  playerCache: TeamPlayerStatsCache | null | undefined;
  matchDurationMinutes?: number;
  manualPositionsByCodjugador?: Record<string, PlayerPositionCode>;
}): ProbableLineupPrediction {
  const { targetTeam, competitionConfig, playerCache, manualPositionsByCodjugador } = params;
  const analyzedTeamName = targetTeam?.name || 'Equipo sin seleccionar';

  const competitionScope = {
    temporadaId: String(competitionConfig?.temporadaId || ''),
    competicionId: String(competitionConfig?.competicionId || ''),
    grupoId: String(competitionConfig?.grupoId || ''),
    categoryName: String(competitionConfig?.categoryName || competitionConfig?.teamName || ''),
  };

  const formationNote =
    'Las actas arbitrales RFFM únicamente identifican la demarcación de portería (campo portero="1"). No registran demarcaciones de jugadoras de campo ni sistema táctico; por rigor estadístico, el bloque de campo se representa de forma orientativa sin inventar posiciones ni dibujos tácticos.';

  const nextMatch = findNextScheduledMatch(targetTeam, competitionConfig);

  if (!targetTeam || !competitionConfig) {
    return {
      analyzedTeamName,
      competitionScope,
      nextMatch,
      lastActaJornadaUsed: null,
      actasAnalyzedCount: 0,
      actasRecentWindowCount: 0,
      actasCompleteMinutesCount: 0,
      actasIncompleteMinutesCount: 0,
      hasSufficientData: false,
      insufficiencyReason:
        'No hay un equipo y competición válidos seleccionados para calcular la probable alineación titular.',
      formationSupported: false,
      formationLabel: null,
      formationNote,
      starters: [],
      alternatives: [],
      allEvaluatedPlayers: [],
      overallConfidence: 'baja',
      reliabilityNotes: [
        'Selecciona un equipo y una competición configurada para consultar la estimación.',
      ],
    };
  }

  const scopeMatches = doesPlayerCacheMatchScope(playerCache, competitionConfig, targetTeam);
  const rawActas =
    scopeMatches && playerCache?.actasByCodacta
      ? Object.values(playerCache.actasByCodacta)
      : [];

  const orderedActas: TeamActaPlayerExtraction[] = rawActas
    .filter((a) => Array.isArray(a.players) && a.players.length > 0)
    .sort((a, b) => {
      if (a.jornada !== b.jornada) return a.jornada - b.jornada;
      const dateDiff = parseCalendarMatchDateMs(a.fecha) - parseCalendarMatchDateMs(b.fecha);
      if (dateDiff !== 0) return dateDiff;
      return String(a.codacta || '').localeCompare(String(b.codacta || ''));
    });

  const actasAnalyzedCount = orderedActas.length;
  const lastActaJornadaUsed =
    actasAnalyzedCount > 0 ? orderedActas[actasAnalyzedCount - 1].jornada : null;

  const actasCompleteMinutesCount = orderedActas.filter(
    (a) => a.teamIntegrityStatus === 'completo'
  ).length;
  const actasIncompleteMinutesCount = actasAnalyzedCount - actasCompleteMinutesCount;

  if (actasAnalyzedCount === 0) {
    const scopeMismatchNote =
      playerCache && !scopeMatches
        ? 'La caché de jugadoras proporcionada no pertenece a la competición o equipo seleccionado y ha sido aislada.'
        : null;

    return {
      analyzedTeamName,
      competitionScope,
      nextMatch,
      lastActaJornadaUsed: null,
      actasAnalyzedCount: 0,
      actasRecentWindowCount: 0,
      actasCompleteMinutesCount: 0,
      actasIncompleteMinutesCount: 0,
      hasSufficientData: false,
      insufficiencyReason:
        scopeMismatchNote ||
        'No existen actas arbitrales RFFM descargadas con alineaciones individuales para este equipo en esta competición.',
      formationSupported: false,
      formationLabel: null,
      formationNote,
      starters: [],
      alternatives: [],
      allEvaluatedPlayers: [],
      overallConfidence: 'baja',
      reliabilityNotes: [
        scopeMismatchNote ||
          'No hay actas individuales cacheadas localmente; no se inventan alineaciones ni participaciones.',
      ],
    };
  }

  const defaultDuration =
    params.matchDurationMinutes ||
    resolveCompetitionMatchDuration(competitionConfig).totalMinutes ||
    90;

  const recentWindow = orderedActas.slice(-5);
  const recentCount = recentWindow.length;
  const recentWeights = buildRecencyWeights(recentCount);

  interface PlayerAccumulator {
    playerKey: string;
    codjugador: string;
    identitySource: PlayerIdentitySource;
    initials: string;
    authorizedName: string;
    dorsalCounts: Map<string, number>;
    latestDorsal: string;
    porteroCount: number;
    outfieldCount: number;
    latestIsPortero: boolean;
    appearancesByActaIndex: Map<number, TeamActaPlayerExtraction['players'][number]>;
  }

  const byPlayer = new Map<string, PlayerAccumulator>();

  orderedActas.forEach((acta, actaIdx) => {
    for (const app of acta.players) {
      let acc = byPlayer.get(app.playerKey);
      if (!acc) {
        acc = {
          playerKey: app.playerKey,
          codjugador: app.codjugador,
          identitySource: app.identitySource,
          initials: app.initials,
          authorizedName: app.authorizedName,
          dorsalCounts: new Map<string, number>(),
          latestDorsal: app.dorsal || '',
          porteroCount: 0,
          outfieldCount: 0,
          latestIsPortero: Boolean(app.esPortera),
          appearancesByActaIndex: new Map(),
        };
        byPlayer.set(app.playerKey, acc);
      }

      if (app.authorizedName && (!acc.authorizedName || app.authorizedName.length > acc.authorizedName.length)) {
        acc.authorizedName = app.authorizedName;
      }
      if (!acc.initials && app.initials) {
        acc.initials = app.initials;
      }
      if (app.dorsal) {
        acc.dorsalCounts.set(app.dorsal, (acc.dorsalCounts.get(app.dorsal) || 0) + 1);
        acc.latestDorsal = app.dorsal;
      }
      if (app.esPortera) {
        acc.porteroCount += 1;
      } else {
        acc.outfieldCount += 1;
      }
      acc.latestIsPortero = Boolean(app.esPortera);
      acc.appearancesByActaIndex.set(actaIdx, app);
    }
  });

  const recentStartOffset = actasAnalyzedCount - recentCount;

  interface ScoredCandidate {
    player: ProbableLineupPlayer;
    rawScore: number;
  }

  const scoredCandidates: ScoredCandidate[] = Array.from(byPlayer.values()).map((acc) => {
    const dorsalesEntries = Array.from(acc.dorsalCounts.entries()).sort((a, b) => b[1] - a[1]);
    const dorsalMostFrequent = dorsalesEntries[0]?.[0] || acc.latestDorsal || '—';

    const esPortera =
      acc.porteroCount > 0 &&
      (acc.porteroCount > acc.outfieldCount ||
        (acc.porteroCount === acc.outfieldCount && acc.latestIsPortero));

    let convocatoriasTotales = 0;
    let titularidadesTotales = 0;
    let participacionTotalCount = 0;
    let completeMinutesSum = 0;
    let completeMatchesCount = 0;
    let incompleteMatchesCount = 0;

    for (let idx = 0; idx < actasAnalyzedCount; idx += 1) {
      const app = acc.appearancesByActaIndex.get(idx);
      if (!app) continue;
      convocatoriasTotales += 1;
      if (app.titular) titularidadesTotales += 1;
      if (app.partidoDisputado) participacionTotalCount += 1;
      if (app.integrityStatus === 'completo' && app.minutosJugados !== null) {
        completeMinutesSum += app.minutosJugados;
        completeMatchesCount += 1;
      } else {
        incompleteMatchesCount += 1;
      }
    }

    // Recency window metrics (last up to 5 team actas)
    let titularidadesUltimos5 = 0;
    let participacionRecienteCount = 0;
    let weightedRecentStarts = 0;
    let weightedRecentParticipation = 0;
    let recentCompleteMinutesPlayed = 0;
    let recentCompleteMinutesAvailable = 0;
    let weightedRecentProxyMinutes = 0;
    let subbedInRecentCount = 0;
    let subbedOutEarlyRecentCount = 0;
    let alternationsInRecent = 0;
    let prevRecentStarter: boolean | null = null;

    for (let rIdx = 0; rIdx < recentCount; rIdx += 1) {
      const actaIdx = recentStartOffset + rIdx;
      const acta = orderedActas[actaIdx];
      const app = acc.appearancesByActaIndex.get(actaIdx);
      const w = recentWeights[rIdx];
      const actaDuration = acta.matchDurationMinutes || defaultDuration;

      const started = Boolean(app?.titular);
      const played = Boolean(app?.partidoDisputado);

      if (started) titularidadesUltimos5 += 1;
      if (played) participacionRecienteCount += 1;

      if (prevRecentStarter !== null && prevRecentStarter !== started) {
        alternationsInRecent += 1;
      }
      prevRecentStarter = started;

      if (started) {
        weightedRecentStarts += w;
        if (
          app?.minutoSalida !== null &&
          app?.minutoSalida !== undefined &&
          app.minutoSalida <= actaDuration * 0.65
        ) {
          subbedOutEarlyRecentCount += 1;
        }
      } else if (played) {
        subbedInRecentCount += 1;
      }

      if (played) {
        weightedRecentParticipation += w;
      }

      if (acta.teamIntegrityStatus === 'completo' && actaDuration > 0) {
        recentCompleteMinutesAvailable += actaDuration;
        if (app && app.integrityStatus === 'completo' && app.minutosJugados !== null) {
          recentCompleteMinutesPlayed += app.minutosJugados;
        }
      }

      // Proxy cuando faltan minutos completos en la ventana reciente (nunca estima 0 por falta de acta)
      const proxy = started ? 0.88 : played ? 0.32 : 0;
      weightedRecentProxyMinutes += w * proxy;
    }

    // Continuity streak from latest acta backwards
    let rachaTitularReciente = 0;
    for (let idx = actasAnalyzedCount - 1; idx >= 0; idx -= 1) {
      const app = acc.appearancesByActaIndex.get(idx);
      if (app?.titular) {
        rachaTitularReciente += 1;
      } else {
        break;
      }
    }

    const startedMostRecent = Boolean(acc.appearancesByActaIndex.get(actasAnalyzedCount - 1)?.titular);
    const startedSecondMostRecent =
      actasAnalyzedCount >= 2
        ? Boolean(acc.appearancesByActaIndex.get(actasAnalyzedCount - 2)?.titular)
        : startedMostRecent;

    const continuityScore =
      actasAnalyzedCount === 1
        ? startedMostRecent
          ? 1
          : 0
        : 0.5 * (startedMostRecent ? 1 : 0) +
          0.3 * (startedSecondMostRecent ? 1 : 0) +
          0.2 * Math.min(1, rachaTitularReciente / 4);

    const recentMinutesScore =
      recentCompleteMinutesAvailable > 0
        ? clamp(recentCompleteMinutesPlayed / recentCompleteMinutesAvailable, 0, 1)
        : weightedRecentProxyMinutes;

    const seasonStartRate =
      actasAnalyzedCount > 0 ? titularidadesTotales / actasAnalyzedCount : 0;

    // Ponderación explícita: prioridad a los últimos 5 partidos y continuidad reciente
    let rawScore =
      weightedRecentStarts * 42 +
      continuityScore * 22 +
      recentMinutesScore * 14 +
      weightedRecentParticipation * 10 +
      seasonStartRate * 12;

    // Ajuste moderado por rotación frecuente o salidas tempranas reiteradas
    let rotacionStatus: PlayerRotationRole = 'ocasional';
    if (titularidadesUltimos5 >= Math.max(1, Math.ceil(recentCount * 0.8)) && rachaTitularReciente >= 2) {
      rotacionStatus = subbedOutEarlyRecentCount >= 2 ? 'rotacion' : 'fija';
    } else if (titularidadesUltimos5 > 0) {
      rotacionStatus = 'rotacion';
    } else if (subbedInRecentCount >= 2) {
      rotacionStatus = 'revulsivo';
    }

    if (alternationsInRecent >= 3) {
      rawScore -= 4;
    } else if (subbedOutEarlyRecentCount >= 2 && titularidadesUltimos5 < recentCount) {
      rawScore -= 2;
    }

    // Calibración prudente según tamaño de muestra disponible
    const maxSampleBound =
      actasAnalyzedCount === 1 ? 76 : actasAnalyzedCount === 2 ? 85 : actasAnalyzedCount === 3 ? 91 : 96;
    const probabilidadTitularidadPct = Math.round(clamp(rawScore, 4, maxSampleBound));

    let confidenceLevel: LineupConfidenceLevel = 'baja';
    if (
      actasAnalyzedCount >= 4 &&
      probabilidadTitularidadPct >= 75 &&
      titularidadesUltimos5 >= 3 &&
      rachaTitularReciente >= 2 &&
      alternationsInRecent <= 1
    ) {
      confidenceLevel = 'alta';
    } else if (
      actasAnalyzedCount >= 2 &&
      (probabilidadTitularidadPct >= 45 || titularidadesUltimos5 >= 2)
    ) {
      confidenceLevel = 'media';
    }

    // Si nunca ha habido minutos completos en la muestra y no es titular fija indiscutible, limitar confianza a media
    if (actasCompleteMinutesCount === 0 && confidenceLevel === 'alta' && titularidadesUltimos5 < recentCount) {
      confidenceLevel = 'media';
    }

    const participacionRecientePct =
      recentCount > 0 ? Math.round((participacionRecienteCount / recentCount) * 1000) / 10 : 0;
    const frecuenciaTitularidadPct =
      actasAnalyzedCount > 0
        ? Math.round((titularidadesTotales / actasAnalyzedCount) * 1000) / 10
        : 0;

    const manualPosition = getPlayerAssignedPosition(manualPositionsByCodjugador, {
      codjugador: acc.codjugador,
      playerKey: acc.playerKey,
    });
    const reliablePositionLabel: 'POR' | null = esPortera ? 'POR' : null;
    const assignedPosition: PlayerPositionCode | null =
      manualPosition ?? reliablePositionLabel;

    return {
      rawScore,
      player: {
        playerKey: acc.playerKey,
        codjugador: acc.codjugador,
        identitySource: acc.identitySource,
        initials: acc.initials,
        authorizedName: acc.authorizedName,
        dorsalMostFrequent,
        esPortera,
        reliablePositionLabel,
        manualPosition,
        assignedPosition,
        convocatoriasTotales,
        titularidadesTotales,
        titularidadesUltimos5,
        actasEnUltimos5: recentCount,
        minutosDisputados: completeMatchesCount > 0 ? completeMinutesSum : null,
        partidosConMinutosCompletos: completeMatchesCount,
        partidosConMinutosIncompletos: incompleteMatchesCount,
        participacionTotalCount,
        participacionRecienteCount,
        participacionRecientePct,
        frecuenciaTitularidadPct,
        rachaTitularReciente,
        rotacionStatus,
        probabilidadTitularidadPct,
        confidenceLevel,
        roleInPrediction: 'alternativa',
      },
    };
  });

  const compareCandidates = (a: ScoredCandidate, b: ScoredCandidate) => {
    if (Math.abs(b.rawScore - a.rawScore) > 0.001) return b.rawScore - a.rawScore;
    if (b.player.titularidadesUltimos5 !== a.player.titularidadesUltimos5) {
      return b.player.titularidadesUltimos5 - a.player.titularidadesUltimos5;
    }
    if (b.player.rachaTitularReciente !== a.player.rachaTitularReciente) {
      return b.player.rachaTitularReciente - a.player.rachaTitularReciente;
    }
    if (b.player.titularidadesTotales !== a.player.titularidadesTotales) {
      return b.player.titularidadesTotales - a.player.titularidadesTotales;
    }
    const minA = a.player.minutosDisputados ?? -1;
    const minB = b.player.minutosDisputados ?? -1;
    if (minB !== minA) return minB - minA;
    return a.player.playerKey.localeCompare(b.player.playerKey);
  };

  const gkCandidates = scoredCandidates.filter((c) => c.player.esPortera).sort(compareCandidates);
  const outfieldCandidates = scoredCandidates.filter((c) => !c.player.esPortera).sort(compareCandidates);

  const selectedStarters: ProbableLineupPlayer[] = [];
  const selectedKeys = new Set<string>();

  if (gkCandidates.length > 0) {
    const primaryGk = gkCandidates[0].player;
    selectedStarters.push({ ...primaryGk, roleInPrediction: 'titular' });
    selectedKeys.add(primaryGk.playerKey);
  }

  const remainingSlots = 11 - selectedStarters.length;
  for (const cand of outfieldCandidates.slice(0, remainingSlots)) {
    selectedStarters.push({ ...cand.player, roleInPrediction: 'titular' });
    selectedKeys.add(cand.player.playerKey);
  }

  // Fallback únicamente si no hay suficientes jugadoras de campo registradas para completar 11
  if (selectedStarters.length < 11 && gkCandidates.length > 1) {
    for (const gkCand of gkCandidates.slice(1)) {
      if (selectedStarters.length >= 11) break;
      if (!selectedKeys.has(gkCand.player.playerKey)) {
        selectedStarters.push({ ...gkCand.player, roleInPrediction: 'titular' });
        selectedKeys.add(gkCand.player.playerKey);
      }
    }
  }

  const alternatives: ProbableLineupPlayer[] = scoredCandidates
    .filter((c) => !selectedKeys.has(c.player.playerKey))
    .sort(compareCandidates)
    .map((c) => ({ ...c.player, roleInPrediction: 'alternativa' }));

  const allEvaluatedPlayers = [...selectedStarters, ...alternatives];

  const pitchLayout = buildTacticalPitchLayout(selectedStarters);
  let effectiveFormationSupported = false;
  let effectiveFormationLabel: string | null = null;
  let effectiveFormationNote = formationNote;

  if (pitchLayout.manualAssignedCount > 0 && pitchLayout.unassignedCount === 0) {
    effectiveFormationSupported = true;
    effectiveFormationLabel = pitchLayout.derivedFormationLabel;
    effectiveFormationNote =
      'Distribución táctica construida a partir de las posiciones asignadas manualmente por codjugador y guardadas en IndexedDB (las actas RFFM solo aportan portero="1").';
  } else if (pitchLayout.manualAssignedCount > 0) {
    effectiveFormationSupported = false;
    effectiveFormationLabel = null;
    effectiveFormationNote = `${pitchLayout.manualAssignedCount} de ${selectedStarters.length} jugadoras del once tienen posición asignada; ${pitchLayout.unassignedCount} figuran como POSICIÓN SIN ASIGNAR (sin inventar demarcaciones).`;
  }

  const reliabilityNotes: string[] = [];
  if (actasAnalyzedCount < 5) {
    reliabilityNotes.push(
      `Muestra reducida: predicción elaborada con ${actasAnalyzedCount} acta(s) descargada(s) (óptimo >= 5 últimas jornadas).`
    );
  }
  if (actasIncompleteMinutesCount > 0) {
    reliabilityNotes.push(
      `${actasIncompleteMinutesCount} de ${actasAnalyzedCount} actas presentan minutaje incompleto; en esas jornadas solo se valoran titularidad y participación sin inventar minutos.`
    );
  }
  if (selectedStarters.length < 11) {
    reliabilityNotes.push(
      `Solo figuran ${selectedStarters.length} participantes en las actas cacheadas (no se añaden jugadoras ficticias para completar las 11 plazas).`
    );
  }
  if (gkCandidates.length === 0 && pitchLayout.goalkeepers.length === 0) {
    reliabilityNotes.push(
      'Las actas cacheadas no marcan ninguna jugadora con el indicador oficial de portería (portero="1").'
    );
  }
  reliabilityNotes.push(effectiveFormationNote);

  let overallConfidence: LineupConfidenceLevel = 'alta';
  if (actasAnalyzedCount < 3 || selectedStarters.length < 11) {
    overallConfidence = 'baja';
  } else if (actasAnalyzedCount < 5 || actasIncompleteMinutesCount > 0) {
    overallConfidence = 'media';
  }

  return {
    analyzedTeamName,
    competitionScope,
    nextMatch,
    lastActaJornadaUsed,
    actasAnalyzedCount,
    actasRecentWindowCount: recentCount,
    actasCompleteMinutesCount,
    actasIncompleteMinutesCount,
    hasSufficientData: true,
    insufficiencyReason: null,
    formationSupported: effectiveFormationSupported,
    formationLabel: effectiveFormationLabel,
    formationNote: effectiveFormationNote,
    starters: selectedStarters,
    alternatives,
    allEvaluatedPlayers,
    overallConfidence,
    reliabilityNotes,
  };
}
