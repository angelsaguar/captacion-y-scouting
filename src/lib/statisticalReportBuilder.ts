import {
  computeAllCollectiveStats,
  getFranjaFromMinute,
  getFranjasForDuration,
  getSubstitutionFranjasForDuration,
} from '@/data/rivalStatsData';
import { getTeamActasData } from '@/lib/actasArbitrales';
import {
  getLiveCollectiveMatchesForConfig,
  getTeamActasCoverageStatus,
  TeamActasCoverageStatus,
} from '@/lib/liveRivalStats';
import { resolveCompetitionMatchDuration } from '@/lib/matchDuration';
import {
  loadScopedPlayerPositions,
  PlayerPositionCode,
} from '@/lib/playerPositionsStore';
import {
  predictProbableStartingLineup,
  ProbableLineupPrediction,
} from '@/lib/probableLineupPredictor';
import {
  aggregateTeamPlayerStats,
  doesMatchBelongToTeam,
  getScopeParamsForTeam,
  getTeamMatchesWithCodacta,
  isValidSelectableRivalTeam,
  loadTeamPlayerStatsCache,
  normalizeCompareStr,
  resolvePlayerVisibleIdentity,
  sortAggregatedPlayers,
} from '@/lib/rffmPlayerStatsStore';
import { TeamActasDatabase } from '@/types/actas';
import { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import {
  AggregatedPlayerSeasonStats,
  JornadaStretchFilter,
  TeamPlayerStatsCache,
} from '@/types/rffmPlayerStats';
import {
  RivalMatchCollective,
  RivalTeam,
  TeamCollectiveStats,
} from '@/types/rivals';

export type DataCompletenessLevel = 'completo' | 'parcial' | 'no_disponible';

export type CalendarJornadaStatus =
  | 'disputado'
  | 'pendiente'
  | 'aplazado'
  | 'futura'
  | 'descanso'
  | 'sin_info';

export interface ReportPlayerRef {
  playerKey: string;
  codjugador: string;
  initials: string;
  authorizedName: string;
  dorsalMostFrequent: string;
}

export interface ReportJornadaRow {
  jornada: number;
  status: CalendarJornadaStatus;
  statusLabel: string;
  fecha: string;
  hora: string;
  campo: string;
  esLocal: boolean | null;
  rivalName: string;
  rivalShortName: string;
  gf: number | null;
  gc: number | null;
  resultado: 'V' | 'E' | 'D' | null;
  puntosPartido: number | null;
  puntosAcumulados: number;
  gfAcumulados: number;
  gcAcumulados: number;
  actaCerrada: boolean;
  codacta: string;
  actaUrl: string;
  includedInStretch: boolean;
}

export interface ReportScorelineFrequency {
  scoreline: string;
  count: number;
  pct: number;
  outcome: 'V' | 'E' | 'D';
}

export interface ReportIntervalStat {
  franja: string;
  gf: number;
  gc: number;
  diff: number;
}

export interface ReportSubIntervalStat {
  franja: string;
  count: number;
  isHalftime: boolean;
}

export interface ReportCardJornadaStat {
  jornada: number;
  label: string;
  amarillas: number;
  doblesAmarillas: number;
  rojasDirectas: number;
  total: number;
  acumulado: number;
}

export interface ReportCardPeriodStat {
  franja: string;
  amarillas: number;
  doblesAmarillas: number;
  rojasDirectas: number;
  total: number;
}

export interface ReportStarterPairStat {
  playerKeyA: string;
  playerKeyB: string;
  matchesTogether: number;
  pctTogether: number;
}

export interface ReportPlayerSubProfile {
  playerKey: string;
  titularidades: number;
  vecesSustituida: number;
  avgExitMinute: number | null;
  suplenciasConParticipacion: number;
  avgEntryMinute: number | null;
  suplenciasSinParticipacion: number;
}

export interface ReportMatchSubDetail {
  jornada: number;
  fecha: string;
  rival: string;
  esLocal: boolean;
  codacta: string;
  cambiosCount: number;
  entries: Array<{
    playerKey: string;
    minutoEntrada: number | null;
    minutoSalida: number | null;
    titular: boolean;
  }>;
}

export interface ReportConclusionItem {
  title: string;
  detail: string;
  metricBadge: string;
}

export interface StatisticalReportData {
  scope: {
    clubTeamName: string;
    teamId: string;
    teamName: string;
    teamShortName: string;
    teamLogo: string;
    isMyTeam: boolean;
    temporada: string;
    temporadaId: string;
    competicionId: string;
    grupoId: string;
    categoryName: string;
    matchDurationMinutes: number;
    halfDurationMinutes: number;
    stretch: JornadaStretchFilter;
    stretchLabel: string;
    lastSync: string;
    generatedAtIso: string;
    generatedAtFormatted: string;
  };
  cover: {
    totalGroupRoundsLoaded: number;
    estimatedLeagueRounds: number | null;
    playedCount: number;
    pendingCount: number;
    postponedCount: number;
    futureLoadedCount: number;
    futureUnloadedRoundsCount: number;
    byeCount: number;
    insufficientInfoCount: number;
    coverage: TeamActasCoverageStatus;
    collectiveQuality: DataCompletenessLevel;
    individualQuality: DataCompletenessLevel;
    minutesQuality: DataCompletenessLevel;
    overallQuality: DataCompletenessLevel;
    qualityExplanation: string;
  };
  executive: {
    officialPosition: number | null;
    officialPositionSourceLabel: string | null;
    totalTeamsInGroup: number;
    pj: number;
    pg: number;
    pe: number;
    pp: number;
    puntos: number;
    puntosPosibles: number;
    rendimientoPct: number;
    gf: number;
    gc: number;
    dg: number;
    promedioGf: number;
    promedioGc: number;
    home: {
      pj: number;
      pg: number;
      pe: number;
      pp: number;
      puntos: number;
      rendimientoPct: number;
      gf: number;
      gc: number;
      dg: number;
      promedioGf: number;
      promedioGc: number;
    };
    away: {
      pj: number;
      pg: number;
      pe: number;
      pp: number;
      puntos: number;
      rendimientoPct: number;
      gf: number;
      gc: number;
      dg: number;
      promedioGf: number;
      promedioGc: number;
    };
    narrative: string[];
  };
  collective: {
    jornadaRows: ReportJornadaRow[];
    playedMatches: ReportJornadaRow[];
    streaks: {
      currentType: 'V' | 'E' | 'D' | null;
      currentCount: number;
      currentLabel: string;
      bestWinStreak: number;
      bestUnbeatenStreak: number;
      bestDrawStreak: number;
      bestLossStreak: number;
      bestWinlessStreak: number;
    };
    cleanSheets: { count: number; pct: number };
    failedToScore: { count: number; pct: number };
    scoredFirst: {
      sampleSize: number;
      total: number;
      wins: number;
      draws: number;
      losses: number;
      winPct: number;
    };
    comebacks: { total: number; wins: number; draws: number };
    leadsLost: { total: number; draws: number; losses: number };
    scorelineFrequencies: ReportScorelineFrequency[];
    outcomeDistribution: Array<{ name: string; value: number; pct: number; color: string }>;
    homeVsAwayComparison: Array<{
      metric: string;
      Local: number;
      Visitante: number;
    }>;
    narrative: string[];
  };
  temporal: {
    hasEventData: boolean;
    closedActasCount: number;
    goalsByInterval: ReportIntervalStat[];
    firstHalf: { gf: number; gc: number; diff: number; gfPct: number; gcPct: number };
    secondHalf: { gf: number; gc: number; diff: number; gfPct: number; gcPct: number };
    peakProductionInterval: { franja: string; gf: number } | null;
    peakVulnerabilityInterval: { franja: string; gc: number } | null;
    subs: {
      total: number;
      avgPerMatch: number;
      firstHalf: number;
      halftime: number;
      secondHalf: number;
      avgFirstSubMinute: number | null;
      avgSubMinute: number | null;
      byInterval: ReportSubIntervalStat[];
    };
    cardsByHalf: { firstHalf: number; secondHalf: number };
    cardsByInterval: ReportCardPeriodStat[];
    narrative: string[];
  };
  discipline: {
    status: DataCompletenessLevel;
    individualStatus: DataCompletenessLevel;
    amarillas: number;
    doblesAmarillas: number;
    rojasDirectas: number;
    totalTarjetas: number;
    promedioPorPartido: number;
    puntosFairPlay: number;
    byJornada: ReportCardJornadaStat[];
    topBookedPlayers: AggregatedPlayerSeasonStats[];
    narrative: string[];
  };
  individual: {
    status: DataCompletenessLevel;
    minutesStatus: DataCompletenessLevel;
    actasCachedCount: number;
    totalPlayedWithCodacta: number;
    completeMinutesMatchesCount: number;
    incompleteMinutesMatchesCount: number;
    players: AggregatedPlayerSeasonStats[];
    playersByKey: Record<string, ReportPlayerRef>;
    topMinutes: AggregatedPlayerSeasonStats[];
    topAppearances: AggregatedPlayerSeasonStats[];
    topStarters: AggregatedPlayerSeasonStats[];
    topScorers: AggregatedPlayerSeasonStats[];
    topSubs: AggregatedPlayerSeasonStats[];
    narrative: string[];
  };
  lineups: {
    status: DataCompletenessLevel;
    actasWithLineupCount: number;
    mostUsedStarters: Array<{
      playerKey: string;
      titularidades: number;
      pctTitularidad: number;
      partidosDisputados: number;
    }>;
    exactElevenRepeats: Array<{
      signature: string;
      count: number;
      jornadas: number[];
      playerKeys: string[];
    }>;
    topStarterPairs: ReportStarterPairStat[];
    playerSubProfiles: ReportPlayerSubProfile[];
    matchSubstitutionsLog: ReportMatchSubDetail[];
    narrative: string[];
  };
  probableLineup: ProbableLineupPrediction;
  conclusions: {
    strengths: ReportConclusionItem[];
    weaknesses: ReportConclusionItem[];
    trends: ReportConclusionItem[];
    temporal: ReportConclusionItem[];
    individual: ReportConclusionItem[];
    reliabilityNotes: string[];
  };
}

export interface BuildStatisticalReportInput {
  selectedClubTeam: string;
  competitionConfig: TeamCompetitionConfig;
  selectedTeamId?: string;
  allCollectiveStats?: TeamCollectiveStats[];
  liveMatches?: RivalMatchCollective[];
  actasDb?: TeamActasDatabase;
  playerCache?: TeamPlayerStatsCache | null;
  manualPositionsByCodjugador?: Record<string, PlayerPositionCode>;
  stretch?: JornadaStretchFilter;
  showFullNames?: boolean;
  referenceDate?: Date;
}

const SPANISH_MONTHS: Record<string, number> = {
  ene: 0,
  feb: 1,
  mar: 2,
  abr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  ago: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dic: 11,
};

export function parseSpanishMatchDate(raw?: string | null): Date | null {
  const s = String(raw || '').trim();
  if (!s) return null;

  const numeric = s.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (numeric) {
    const day = parseInt(numeric[1], 10);
    const month = parseInt(numeric[2], 10) - 1;
    let year = parseInt(numeric[3], 10);
    if (year < 100) year += 2000;
    const d = new Date(year, month, day, 23, 59, 59, 999);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const textMonth = s.toLowerCase().match(/(\d{1,2})[\s-]+([a-záéíóú]{3,})[\s-]+(\d{2,4})/);
  if (textMonth) {
    const day = parseInt(textMonth[1], 10);
    const monKey = textMonth[2].slice(0, 3);
    const month = SPANISH_MONTHS[monKey];
    let year = parseInt(textMonth[3], 10);
    if (year < 100) year += 2000;
    if (month !== undefined) {
      const d = new Date(year, month, day, 23, 59, 59, 999);
      return Number.isNaN(d.getTime()) ? null : d;
    }
  }

  return null;
}

function isDummyOpponentName(raw?: string | null): boolean {
  const u = normalizeCompareStr(raw);
  if (!u) return true;
  return (
    u.includes('EQUIPO FUERA') ||
    u.includes('NO ASIGNADO') ||
    u === 'DESCANSO' ||
    u.includes('DESCANSA') ||
    u === 'BYE'
  );
}

function isPostponedMarker(match: MatchActaRecord): boolean {
  const joined = `${match.estado || ''} ${match.fecha || ''} ${match.hora || ''} ${match.campo || ''}`
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return (
    joined.includes('APLAZ') ||
    joined.includes('SUSPEND') ||
    joined.includes('REPROGRAM')
  );
}

function hasValidNumericScore(match: Pick<MatchActaRecord, 'golesLocal' | 'golesVisitante'>): boolean {
  const gl = match.golesLocal;
  const gv = match.golesVisitante;
  return (
    gl !== '' &&
    gl !== null &&
    gl !== undefined &&
    gv !== '' &&
    gv !== null &&
    gv !== undefined &&
    !Number.isNaN(Number(gl)) &&
    !Number.isNaN(Number(gv))
  );
}

function resolveStretchLabel(stretch: JornadaStretchFilter): string {
  if (stretch.mode === 'last5') return 'Últimas 5 jornadas disputadas';
  if (stretch.mode === 'range') {
    const from = stretch.fromJornada ?? 1;
    const to = stretch.toJornada ?? 999;
    return `Jornadas ${Math.min(from, to)} a ${Math.max(from, to)}`;
  }
  return 'Temporada completa disponible';
}

function formatPlayerDisplay(
  ref: ReportPlayerRef | undefined,
  showFullNames: boolean,
  fallbackKey?: string
): string {
  if (!ref) return fallbackKey ? `Participante ${fallbackKey}` : 'Participante';
  const identity = resolvePlayerVisibleIdentity(
    {
      authorizedName: ref.authorizedName,
      initials: ref.initials,
      codjugador: ref.codjugador,
      dorsalMostFrequent: ref.dorsalMostFrequent,
    },
    showFullNames
  );
  const dorsalSuffix =
    ref.dorsalMostFrequent && ref.dorsalMostFrequent !== '—'
      ? ` (#${ref.dorsalMostFrequent})`
      : '';
  return `${identity.displayName}${dorsalSuffix}`;
}

function computeSplitSummary(rows: ReportJornadaRow[]) {
  const pj = rows.length;
  let pg = 0;
  let pe = 0;
  let pp = 0;
  let gf = 0;
  let gc = 0;
  for (const r of rows) {
    gf += r.gf ?? 0;
    gc += r.gc ?? 0;
    if (r.resultado === 'V') pg += 1;
    else if (r.resultado === 'E') pe += 1;
    else if (r.resultado === 'D') pp += 1;
  }
  const puntos = pg * 3 + pe;
  const puntosPosibles = pj * 3;
  const rendimientoPct = puntosPosibles > 0 ? Math.round((puntos / puntosPosibles) * 1000) / 10 : 0;
  return {
    pj,
    pg,
    pe,
    pp,
    puntos,
    rendimientoPct,
    gf,
    gc,
    dg: gf - gc,
    promedioGf: pj > 0 ? Math.round((gf / pj) * 100) / 100 : 0,
    promedioGc: pj > 0 ? Math.round((gc / pj) * 100) / 100 : 0,
  };
}

export function buildStatisticalReport(input: BuildStatisticalReportInput): StatisticalReportData | null {
  const {
    selectedClubTeam,
    competitionConfig,
    selectedTeamId,
    stretch = { mode: 'all' },
    showFullNames = false,
    referenceDate = new Date(),
  } = input;

  const validRivals = (competitionConfig.rivals || []).filter((r) => isValidSelectableRivalTeam(r));
  if (validRivals.length === 0) {
    return null;
  }

  const duration = resolveCompetitionMatchDuration(competitionConfig);
  const actasDb = input.actasDb ?? getTeamActasData(selectedClubTeam, competitionConfig);
  const liveMatches =
    input.liveMatches ?? getLiveCollectiveMatchesForConfig(selectedClubTeam, competitionConfig);

  const collectiveList =
    input.allCollectiveStats ??
    computeAllCollectiveStats(
      liveMatches,
      'all',
      Math.max(1, ...(competitionConfig.jornadasDisputadas || []), ...liveMatches.map((m) => m.jornada || 0)),
      validRivals,
      duration.totalMinutes
    );

  const targetTeamStats =
    collectiveList.find((s) => s.team.id === selectedTeamId) ||
    collectiveList.find((s) => s.team.isMyTeam) ||
    collectiveList[0];

  const targetTeam: RivalTeam | undefined =
    targetTeamStats?.team ||
    validRivals.find((r) => r.id === selectedTeamId) ||
    validRivals.find((r) => r.isMyTeam) ||
    validRivals[0];

  if (!targetTeam) return null;

  const scopeParams = getScopeParamsForTeam(competitionConfig, targetTeam);
  const playerCache =
    input.playerCache !== undefined
      ? input.playerCache
      : loadTeamPlayerStatsCache(scopeParams, targetTeam.name, duration.totalMinutes);

  const coverage = getTeamActasCoverageStatus(selectedClubTeam, competitionConfig);
  const rawMatches = Array.isArray(competitionConfig.matches) ? competitionConfig.matches : [];
  const disputedJornadaSet = new Set<number>(competitionConfig.jornadasDisputadas || []);

  // Index live matches by jornada & team involvement
  const teamLiveMatches = liveMatches
    .filter((m) => m.localTeamId === targetTeam.id || m.visitanteTeamId === targetTeam.id)
    .sort((a, b) => a.jornada - b.jornada);

  const liveByJornada = new Map<number, RivalMatchCollective[]>();
  for (const lm of teamLiveMatches) {
    const arr = liveByJornada.get(lm.jornada) || [];
    arr.push(lm);
    liveByJornada.set(lm.jornada, arr);
  }

  // Group all raw matches in the group by jornada to inspect calendar completeness before calling anything a "descanso"
  const groupRawByJornada = new Map<number, MatchActaRecord[]>();
  for (const m of rawMatches) {
    if (!m.jornada || Number.isNaN(Number(m.jornada))) continue;
    const arr = groupRawByJornada.get(m.jornada) || [];
    arr.push(m);
    groupRawByJornada.set(m.jornada, arr);
  }

  const allJornadasLoaded = Array.from(
    new Set<number>([
      ...Array.from(groupRawByJornada.keys()),
      ...Array.from(disputedJornadaSet),
      ...teamLiveMatches.map((m) => m.jornada),
    ])
  )
    .filter((j) => j > 0)
    .sort((a, b) => a - b);

  const maxDisputedJornada = Math.max(
    0,
    ...(competitionConfig.jornadasDisputadas || []),
    ...rawMatches.filter((m) => m.disputado || hasValidNumericScore(m)).map((m) => m.jornada)
  );

  // Determine stretch cutoffs over played team jornadas
  const playedJornadasNumbers = Array.from(
    new Set(
      rawMatches
        .filter((m) => doesMatchBelongToTeam(m, targetTeam) && (m.disputado || hasValidNumericScore(m)))
        .map((m) => m.jornada)
    )
  ).sort((a, b) => a - b);

  const livePlayedJornadas = Array.from(
    new Set(teamLiveMatches.filter((m) => m.jugado).map((m) => m.jornada))
  ).sort((a, b) => a - b);

  const effectivePlayedJornadas =
    playedJornadasNumbers.length > 0 ? playedJornadasNumbers : livePlayedJornadas;

  const isJornadaInStretch = (j: number): boolean => {
    if (stretch.mode === 'all') return true;
    if (stretch.mode === 'last5') {
      const cutoff = new Set(effectivePlayedJornadas.slice(-5));
      return cutoff.has(j);
    }
    const low = Math.min(stretch.fromJornada ?? 1, stretch.toJornada ?? 999);
    const high = Math.max(stretch.fromJornada ?? 1, stretch.toJornada ?? 999);
    return j >= low && j <= high;
  };

  const todayEnd = new Date(referenceDate);
  todayEnd.setHours(23, 59, 59, 999);

  const jornadaRows: ReportJornadaRow[] = [];
  let runningPts = 0;
  let runningGf = 0;
  let runningGc = 0;

  for (const jNum of allJornadasLoaded) {
    const groupMatchesInRound = groupRawByJornada.get(jNum) || [];
    const teamRawMatches = groupMatchesInRound.filter((m) => doesMatchBelongToTeam(m, targetTeam));
    const teamLiveInRound = liveByJornada.get(jNum) || [];

    if (teamRawMatches.length > 0) {
      for (const m of teamRawMatches) {
        const esLocal = normalizeCompareStr(m.local) === normalizeCompareStr(targetTeam.name) ||
          (normalizeCompareStr(targetTeam.shortName).length >= 5 &&
            normalizeCompareStr(m.local).includes(normalizeCompareStr(targetTeam.shortName)));
        const opponentName = esLocal ? m.visitante : m.local;
        const matchedRival = validRivals.find((r) => {
          const rn = normalizeCompareStr(r.name);
          const on = normalizeCompareStr(opponentName);
          return rn === on || (rn.length >= 5 && (on.includes(rn) || rn.includes(on)));
        });

        // Confirm explicit bye if RFFM calendar actually carries a dummy opponent row for this team
        if (isDummyOpponentName(opponentName)) {
          jornadaRows.push({
            jornada: jNum,
            status: 'descanso',
            statusLabel: 'Descanso confirmado',
            fecha: m.fecha || '',
            hora: '',
            campo: '',
            esLocal: null,
            rivalName: 'Descanso oficial de calendario',
            rivalShortName: 'Descanso',
            gf: null,
            gc: null,
            resultado: null,
            puntosPartido: null,
            puntosAcumulados: runningPts,
            gfAcumulados: runningGf,
            gcAcumulados: runningGc,
            actaCerrada: false,
            codacta: '',
            actaUrl: '',
            includedInStretch: isJornadaInStretch(jNum),
          });
          continue;
        }

        const matchedLive = teamLiveInRound.find(
          (lm) =>
            (m.codacta && lm.id.includes(m.codacta)) ||
            (esLocal ? lm.localTeamId === targetTeam.id : lm.visitanteTeamId === targetTeam.id)
        ) || teamLiveInRound[0];

        const hasScore = hasValidNumericScore(m);
        const matchDate = parseSpanishMatchDate(m.fecha);
        const isPastDate = matchDate !== null && matchDate.getTime() <= todayEnd.getTime();
        const isFutureDate = matchDate !== null && matchDate.getTime() > todayEnd.getTime();
        const playedInSameRound = groupMatchesInRound.some((gm) => hasValidNumericScore(gm));

        let status: CalendarJornadaStatus = 'pendiente';
        let statusLabel = 'Pendiente de disputa';

        if (hasScore) {
          status = 'disputado';
          statusLabel = matchedLive?.actaCerrada ? 'Acta cerrada' : 'Resultado registrado';
        } else if (isPostponedMarker(m)) {
          status = 'aplazado';
          statusLabel = 'Aplazado';
        } else if (isFutureDate && jNum > maxDisputedJornada) {
          status = 'futura';
          statusLabel = 'Jornada futura';
        } else if (
          (isPastDate && jNum <= maxDisputedJornada) ||
          (playedInSameRound && jNum < maxDisputedJornada)
        ) {
          status = 'aplazado';
          statusLabel = 'Aplazado / sin resultado';
        } else if (jNum > maxDisputedJornada && !playedInSameRound) {
          status = 'futura';
          statusLabel = 'Jornada futura';
        }

        const gf = hasScore ? Number(esLocal ? m.golesLocal : m.golesVisitante) : null;
        const gc = hasScore ? Number(esLocal ? m.golesVisitante : m.golesLocal) : null;
        const resultado: 'V' | 'E' | 'D' | null =
          gf !== null && gc !== null ? (gf > gc ? 'V' : gf === gc ? 'E' : 'D') : null;
        const puntosPartido =
          resultado === 'V' ? 3 : resultado === 'E' ? 1 : resultado === 'D' ? 0 : null;

        const inStretch = isJornadaInStretch(jNum);
        if (puntosPartido !== null && gf !== null && gc !== null && inStretch) {
          runningPts += puntosPartido;
          runningGf += gf;
          runningGc += gc;
        }

        jornadaRows.push({
          jornada: jNum,
          status,
          statusLabel,
          fecha: m.fecha || '',
          hora: m.hora || '',
          campo: m.campo || '',
          esLocal,
          rivalName: opponentName || matchedRival?.name || 'Rival',
          rivalShortName: matchedRival?.shortName || opponentName || 'Rival',
          gf,
          gc,
          resultado,
          puntosPartido,
          puntosAcumulados: runningPts,
          gfAcumulados: runningGf,
          gcAcumulados: runningGc,
          actaCerrada: Boolean(matchedLive?.actaCerrada),
          codacta: String(m.codacta || '').trim(),
          actaUrl: m.actaUrl || '',
          includedInStretch: inStretch,
        });
      }
      continue;
    }

    // Fallback if liveMatches contains matches without rawMatches (e.g. baseline or synthetic test)
    if (teamLiveInRound.length > 0) {
      for (const lm of teamLiveInRound) {
        const esLocal = lm.localTeamId === targetTeam.id;
        const rivalTeam = validRivals.find(
          (r) => r.id === (esLocal ? lm.visitanteTeamId : lm.localTeamId)
        );
        const gf =
          lm.jugado && typeof lm.golesLocal === 'number' && typeof lm.golesVisitante === 'number'
            ? esLocal
              ? lm.golesLocal
              : lm.golesVisitante
            : null;
        const gc =
          lm.jugado && typeof lm.golesLocal === 'number' && typeof lm.golesVisitante === 'number'
            ? esLocal
              ? lm.golesVisitante
              : lm.golesLocal
            : null;
        const resultado: 'V' | 'E' | 'D' | null =
          gf !== null && gc !== null ? (gf > gc ? 'V' : gf === gc ? 'E' : 'D') : null;
        const puntosPartido =
          resultado === 'V' ? 3 : resultado === 'E' ? 1 : resultado === 'D' ? 0 : null;
        const inStretch = isJornadaInStretch(jNum);
        if (puntosPartido !== null && gf !== null && gc !== null && inStretch) {
          runningPts += puntosPartido;
          runningGf += gf;
          runningGc += gc;
        }

        jornadaRows.push({
          jornada: jNum,
          status: lm.jugado ? 'disputado' : 'pendiente',
          statusLabel: lm.jugado ? (lm.actaCerrada ? 'Acta cerrada' : 'Resultado registrado') : 'Pendiente',
          fecha: lm.fecha || '',
          hora: lm.hora || '',
          campo: lm.campo || '',
          esLocal,
          rivalName: rivalTeam?.name || 'Rival',
          rivalShortName: rivalTeam?.shortName || rivalTeam?.name || 'Rival',
          gf,
          gc,
          resultado,
          puntosPartido,
          puntosAcumulados: runningPts,
          gfAcumulados: runningGf,
          gcAcumulados: runningGc,
          actaCerrada: lm.actaCerrada,
          codacta: '',
          actaUrl: '',
          includedInStretch: inStretch,
        });
      }
      continue;
    }

    // No match found for target team in this jornada.
    // STRICT RULE: ONLY classify as "descanso" when odd number of valid rivals AND the entire round's match slots are present in groupRawByJornada!
    const validRealMatchesInRound = groupMatchesInRound.filter(
      (gm) => !isDummyOpponentName(gm.local) && !isDummyOpponentName(gm.visitante)
    );
    const isConfirmedOddLeagueBye =
      validRivals.length >= 3 &&
      validRivals.length % 2 === 1 &&
      validRealMatchesInRound.length >= Math.floor(validRivals.length / 2);

    if (isConfirmedOddLeagueBye) {
      jornadaRows.push({
        jornada: jNum,
        status: 'descanso',
        statusLabel: 'Descanso confirmado',
        fecha: groupMatchesInRound[0]?.fecha || '',
        hora: '',
        campo: '',
        esLocal: null,
        rivalName: 'Jornada de descanso (grupo impar completo)',
        rivalShortName: 'Descanso',
        gf: null,
        gc: null,
        resultado: null,
        puntosPartido: null,
        puntosAcumulados: runningPts,
        gfAcumulados: runningGf,
        gcAcumulados: runningGc,
        actaCerrada: false,
        codacta: '',
        actaUrl: '',
        includedInStretch: isJornadaInStretch(jNum),
      });
    } else {
      jornadaRows.push({
        jornada: jNum,
        status: 'sin_info',
        statusLabel: 'Jornada sin información suficiente',
        fecha: groupMatchesInRound[0]?.fecha || '',
        hora: '',
        campo: '',
        esLocal: null,
        rivalName: 'Jornada sin información suficiente',
        rivalShortName: 'Sin información',
        gf: null,
        gc: null,
        resultado: null,
        puntosPartido: null,
        puntosAcumulados: runningPts,
        gfAcumulados: runningGf,
        gcAcumulados: runningGc,
        actaCerrada: false,
        codacta: '',
        actaUrl: '',
        includedInStretch: isJornadaInStretch(jNum),
      });
    }
  }

  const rowsInStretch = jornadaRows.filter((r) => r.includedInStretch);
  const playedMatches = rowsInStretch.filter((r) => r.status === 'disputado' && r.gf !== null && r.gc !== null);

  // Executive metrics (use official standings only when full season 'all' AND official standings match played count or exist)
  const playedHome = playedMatches.filter((r) => r.esLocal === true);
  const playedAway = playedMatches.filter((r) => r.esLocal === false);
  const homeSplit = computeSplitSummary(playedHome);
  const awaySplit = computeSplitSummary(playedAway);
  const fullSplit = computeSplitSummary(playedMatches);

  const hasOfficialStandings =
    stretch.mode === 'all' &&
    typeof targetTeam.matchesPlayed === 'number' &&
    typeof targetTeam.points === 'number' &&
    targetTeam.matchesPlayed > 0 &&
    (playedMatches.length === 0 || targetTeam.matchesPlayed >= playedMatches.length);

  const execPj = hasOfficialStandings ? (targetTeam.matchesPlayed ?? fullSplit.pj) : fullSplit.pj;
  const execPg = hasOfficialStandings ? (targetTeam.won ?? fullSplit.pg) : fullSplit.pg;
  const execPe = hasOfficialStandings ? (targetTeam.drawn ?? fullSplit.pe) : fullSplit.pe;
  const execPp = hasOfficialStandings ? (targetTeam.lost ?? fullSplit.pp) : fullSplit.pp;
  const execPuntos = hasOfficialStandings ? (targetTeam.points ?? fullSplit.puntos) : fullSplit.puntos;
  const execGf = hasOfficialStandings ? (targetTeam.goalsFor ?? fullSplit.gf) : fullSplit.gf;
  const execGc = hasOfficialStandings ? (targetTeam.goalsAgainst ?? fullSplit.gc) : fullSplit.gc;
  const execDg = execGf - execGc;
  const execPuntosPosibles = execPj * 3;
  const execRendimientoPct =
    execPuntosPosibles > 0 ? Math.round((execPuntos / execPuntosPosibles) * 1000) / 10 : 0;
  const execPromedioGf = execPj > 0 ? Math.round((execGf / execPj) * 100) / 100 : 0;
  const execPromedioGc = execPj > 0 ? Math.round((execGc / execPj) * 100) / 100 : 0;

  // Official position ONLY when available on team or collective stats with pj > 0
  const officialPosition =
    typeof targetTeam.position === 'number' && targetTeam.position > 0
      ? targetTeam.position
      : targetTeamStats && targetTeamStats.pj > 0 && targetTeamStats.pos > 0
        ? targetTeamStats.pos
        : null;

  // Streaks computed cleanly from playedMatches chronological order
  let bestWinStreak = 0;
  let bestUnbeatenStreak = 0;
  let bestDrawStreak = 0;
  let bestLossStreak = 0;
  let bestWinlessStreak = 0;
  let curW = 0;
  let curU = 0;
  let curD = 0;
  let curL = 0;
  let curWL = 0;

  for (const m of playedMatches) {
    if (m.resultado === 'V') {
      curW += 1;
      curU += 1;
      curD = 0;
      curL = 0;
      curWL = 0;
    } else if (m.resultado === 'E') {
      curW = 0;
      curU += 1;
      curD += 1;
      curL = 0;
      curWL += 1;
    } else if (m.resultado === 'D') {
      curW = 0;
      curU = 0;
      curD = 0;
      curL += 1;
      curWL += 1;
    }
    bestWinStreak = Math.max(bestWinStreak, curW);
    bestUnbeatenStreak = Math.max(bestUnbeatenStreak, curU);
    bestDrawStreak = Math.max(bestDrawStreak, curD);
    bestLossStreak = Math.max(bestLossStreak, curL);
    bestWinlessStreak = Math.max(bestWinlessStreak, curWL);
  }

  let currentType: 'V' | 'E' | 'D' | null = null;
  let currentCount = 0;
  if (playedMatches.length > 0) {
    currentType = playedMatches[playedMatches.length - 1].resultado;
    for (let i = playedMatches.length - 1; i >= 0; i--) {
      if (playedMatches[i].resultado === currentType) currentCount += 1;
      else break;
    }
  }
  const currentLabel =
    currentType === 'V'
      ? `${currentCount} ${currentCount === 1 ? 'victoria consecutiva' : 'victorias consecutivas'}`
      : currentType === 'E'
        ? `${currentCount} ${currentCount === 1 ? 'empate consecutivo' : 'empates consecutivos'}`
        : currentType === 'D'
          ? `${currentCount} ${currentCount === 1 ? 'derrota consecutiva' : 'derrotas consecutivas'}`
          : 'Sin partidos disputados';

  // Clean sheets, failed to score, scoreline frequencies
  const cleanSheetsCount = playedMatches.filter((m) => m.gc === 0).length;
  const failedToScoreCount = playedMatches.filter((m) => m.gf === 0).length;
  const scoreMap = new Map<string, { count: number; outcome: 'V' | 'E' | 'D' }>();
  for (const m of playedMatches) {
    if (m.gf === null || m.gc === null || !m.resultado) continue;
    const key = `${m.gf}-${m.gc}`;
    const prev = scoreMap.get(key);
    if (prev) prev.count += 1;
    else scoreMap.set(key, { count: 1, outcome: m.resultado });
  }
  const scorelineFrequencies: ReportScorelineFrequency[] = Array.from(scoreMap.entries())
    .map(([scoreline, info]) => ({
      scoreline,
      count: info.count,
      pct: playedMatches.length > 0 ? Math.round((info.count / playedMatches.length) * 1000) / 10 : 0,
      outcome: info.outcome,
    }))
    .sort((a, b) => b.count - a.count || a.scoreline.localeCompare(b.scoreline));

  // Match dynamics & temporal analysis from liveMatches filtered to stretch
  const liveInStretch = teamLiveMatches.filter((m) => m.jugado && isJornadaInStretch(m.jornada));
  const closedLiveMatches = liveInStretch.filter((m) => m.actaCerrada);

  let scoredFirstSample = 0;
  let scoredFirstTotal = 0;
  let scoredFirstWins = 0;
  let scoredFirstDraws = 0;
  let scoredFirstLosses = 0;
  let comebacksTotal = 0;
  let comebacksWins = 0;
  let comebacksDraws = 0;
  let leadsLostTotal = 0;
  let leadsLostDraws = 0;
  let leadsLostLosses = 0;

  const franjaDefs = getFranjasForDuration(duration.totalMinutes);
  const goalsByIntervalMap = new Map<string, { gf: number; gc: number }>();
  franjaDefs.forEach((f) => goalsByIntervalMap.set(f.franja, { gf: 0, gc: 0 }));

  let firstHalfGf = 0;
  let firstHalfGc = 0;
  let secondHalfGf = 0;
  let secondHalfGc = 0;

  const subFranjas = getSubstitutionFranjasForDuration(duration.totalMinutes);
  const subsByIntervalMap = new Map<string, { count: number; isHalftime: boolean }>();
  subFranjas.forEach((sf) =>
    subsByIntervalMap.set(sf.key, { count: 0, isHalftime: sf.periodo === 'Descanso' })
  );

  let subsTotal = 0;
  let subsFirstHalf = 0;
  let subsHalftime = 0;
  let subsSecondHalf = 0;
  const firstSubMinutes: number[] = [];
  const allSubMinutes: number[] = [];

  const cardsByIntervalMap = new Map<string, { amarillas: number; doblesAmarillas: number; rojasDirectas: number }>();
  franjaDefs.forEach((f) =>
    cardsByIntervalMap.set(f.franja, { amarillas: 0, doblesAmarillas: 0, rojasDirectas: 0 })
  );
  let cardsFirstHalf = 0;
  let cardsSecondHalf = 0;
  let liveYellow = 0;
  let liveDoubleYellow = 0;
  let liveDirectRed = 0;

  const cardJornadaMap = new Map<number, { a: number; da: number; r: number }>();

  for (const lm of liveInStretch) {
    const isLocal = lm.localTeamId === targetTeam.id;
    const teamGf = isLocal ? lm.golesLocal ?? 0 : lm.golesVisitante ?? 0;
    const teamGc = isLocal ? lm.golesVisitante ?? 0 : lm.golesLocal ?? 0;

    // Goal events for target team (both esFavor and !esFavor are stored with teamId === targetTeam.id)
    const teamGoals = lm.goalEvents.filter((g) => g.teamId === targetTeam.id);
    if (teamGoals.length > 0) {
      scoredFirstSample += 1;
      const sortedGoals = [...teamGoals].sort((a, b) => a.minuto - b.minuto);
      let runningFav = 0;
      let runningCon = 0;
      let everTrailed = false;
      let everLed = false;

      if (sortedGoals[0].esFavor) {
        scoredFirstTotal += 1;
        if (teamGf > teamGc) scoredFirstWins += 1;
        else if (teamGf === teamGc) scoredFirstDraws += 1;
        else scoredFirstLosses += 1;
      }

      for (const g of sortedGoals) {
        if (g.esFavor) {
          runningFav += 1;
          const bucket = goalsByIntervalMap.get(g.franja);
          if (bucket) bucket.gf += 1;
          if (g.minuto <= duration.halfMinutes) firstHalfGf += 1;
          else secondHalfGf += 1;
        } else {
          runningCon += 1;
          const bucket = goalsByIntervalMap.get(g.franja);
          if (bucket) bucket.gc += 1;
          if (g.minuto <= duration.halfMinutes) firstHalfGc += 1;
          else secondHalfGc += 1;
        }
        if (runningCon > runningFav) everTrailed = true;
        if (runningFav > runningCon) everLed = true;
      }

      if (everTrailed && teamGf >= teamGc) {
        comebacksTotal += 1;
        if (teamGf > teamGc) comebacksWins += 1;
        else comebacksDraws += 1;
      }
      if (everLed && teamGf <= teamGc) {
        leadsLostTotal += 1;
        if (teamGf === teamGc) leadsLostDraws += 1;
        else leadsLostLosses += 1;
      }
    }

    // Substitutions for target team
    const teamSubs = lm.substitutionEvents.filter((s) => s.teamId === targetTeam.id);
    if (teamSubs.length > 0) {
      const sortedSubs = [...teamSubs].sort((a, b) => a.minuto - b.minuto);
      firstSubMinutes.push(sortedSubs[0].minuto);
      for (const s of sortedSubs) {
        subsTotal += 1;
        allSubMinutes.push(s.minuto);
        if (s.periodo === '1ª Parte') subsFirstHalf += 1;
        else if (s.periodo === 'Descanso') subsHalftime += 1;
        else subsSecondHalf += 1;

        for (const sf of subFranjas) {
          if (sf.periodo === 'Descanso') {
            if (s.periodo === 'Descanso') {
              const b = subsByIntervalMap.get(sf.key);
              if (b) b.count += 1;
              break;
            }
          } else if (s.periodo === sf.periodo && s.minuto >= sf.minStart && s.minuto <= sf.minEnd) {
            const b = subsByIntervalMap.get(sf.key);
            if (b) b.count += 1;
            break;
          }
        }
      }
    }

    // Cards for target team
    const teamCards = lm.cardEvents.filter((c) => c.teamId === targetTeam.id);
    const jCards = cardJornadaMap.get(lm.jornada) || { a: 0, da: 0, r: 0 };
    for (const c of teamCards) {
      if (c.tipo === 'Amarilla') {
        liveYellow += 1;
        jCards.a += 1;
      } else if (c.tipo === 'Doble_Amarilla') {
        liveDoubleYellow += 1;
        jCards.da += 1;
      } else {
        liveDirectRed += 1;
        jCards.r += 1;
      }

      if (c.minuto > 0) {
        if (c.minuto <= duration.halfMinutes) cardsFirstHalf += 1;
        else cardsSecondHalf += 1;

        const fr = getFranjaFromMinute(c.minuto, duration.totalMinutes);
        const cb = cardsByIntervalMap.get(fr);
        if (cb) {
          if (c.tipo === 'Amarilla') cb.amarillas += 1;
          else if (c.tipo === 'Doble_Amarilla') cb.doblesAmarillas += 1;
          else cb.rojasDirectas += 1;
        }
      }
    }
    cardJornadaMap.set(lm.jornada, jCards);
  }

  const goalsByInterval: ReportIntervalStat[] = franjaDefs.map((f) => {
    const val = goalsByIntervalMap.get(f.franja) || { gf: 0, gc: 0 };
    return { franja: f.franja, gf: val.gf, gc: val.gc, diff: val.gf - val.gc };
  });

  const totalGoalsTimed = firstHalfGf + secondHalfGf;
  const totalConcededTimed = firstHalfGc + secondHalfGc;
  const peakProd = goalsByInterval.reduce<{ franja: string; gf: number } | null>((best, cur) => {
    if (cur.gf <= 0) return best;
    if (!best || cur.gf > best.gf) return { franja: cur.franja, gf: cur.gf };
    return best;
  }, null);
  const peakVuln = goalsByInterval.reduce<{ franja: string; gc: number } | null>((best, cur) => {
    if (cur.gc <= 0) return best;
    if (!best || cur.gc > best.gc) return { franja: cur.franja, gc: cur.gc };
    return best;
  }, null);

  const subsByInterval: ReportSubIntervalStat[] = subFranjas.map((sf) => {
    const b = subsByIntervalMap.get(sf.key);
    return {
      franja: sf.shortLabel,
      count: b?.count ?? 0,
      isHalftime: sf.periodo === 'Descanso',
    };
  });

  const cardsByInterval: ReportCardPeriodStat[] = franjaDefs.map((f) => {
    const b = cardsByIntervalMap.get(f.franja) || { amarillas: 0, doblesAmarillas: 0, rojasDirectas: 0 };
    return {
      franja: f.franja,
      amarillas: b.amarillas,
      doblesAmarillas: b.doblesAmarillas,
      rojasDirectas: b.rojasDirectas,
      total: b.amarillas + b.doblesAmarillas + b.rojasDirectas,
    };
  });

  // Discipline totals: prefer stretch live events; fallback to collective stats summary when stretch === 'all'
  const useCollectiveDiscFallback =
    stretch.mode === 'all' &&
    targetTeamStats &&
    targetTeamStats.discipline.totalTarjetas > liveYellow + liveDoubleYellow + liveDirectRed;

  const discYellow = useCollectiveDiscFallback
    ? targetTeamStats!.discipline.amarillas
    : liveYellow;
  const discDoubleYellow = useCollectiveDiscFallback
    ? targetTeamStats!.discipline.doblesAmarillas
    : liveDoubleYellow;
  const discDirectRed = useCollectiveDiscFallback
    ? targetTeamStats!.discipline.rojasDirectas
    : liveDirectRed;
  const discTotal = discYellow + discDoubleYellow + discDirectRed;
  const discAvg = execPj > 0 ? Math.round((discTotal / execPj) * 100) / 100 : 0;
  const discFairPlay = discYellow * 1 + discDoubleYellow * 3 + discDirectRed * 5;

  let runningCardCum = 0;
  const byJornadaCards: ReportCardJornadaStat[] = playedMatches.map((m) => {
    const jc = cardJornadaMap.get(m.jornada) || { a: 0, da: 0, r: 0 };
    const total = jc.a + jc.da + jc.r;
    runningCardCum += total;
    return {
      jornada: m.jornada,
      label: `J${m.jornada}`,
      amarillas: jc.a,
      doblesAmarillas: jc.da,
      rojasDirectas: jc.r,
      total,
      acumulado: runningCardCum,
    };
  });

  // Individual player aggregation from cached actas (read-only, zero downloads)
  const teamMatchesWithCodacta = getTeamMatchesWithCodacta(competitionConfig, targetTeam);
  const aggregated = playerCache
    ? aggregateTeamPlayerStats({
        cache: playerCache,
        teamMatches: teamMatchesWithCodacta,
        stretch,
        matchDurationMinutes: duration.totalMinutes,
      })
    : {
        actasInStretch: [],
        players: [],
        completeMinutesMatchesCount: 0,
        incompleteMinutesMatchesCount: 0,
      };

  const actasCachedCount = aggregated.actasInStretch.length;
  const totalPlayedWithCodacta = teamMatchesWithCodacta.filter((m) => isJornadaInStretch(m.jornada)).length;

  let individualStatus: DataCompletenessLevel = 'no_disponible';
  if (actasCachedCount > 0) {
    individualStatus =
      totalPlayedWithCodacta > 0 && actasCachedCount < totalPlayedWithCodacta
        ? 'parcial'
        : 'completo';
  }

  let minutesStatus: DataCompletenessLevel = 'no_disponible';
  if (actasCachedCount > 0) {
    if (
      aggregated.completeMinutesMatchesCount === actasCachedCount &&
      individualStatus === 'completo'
    ) {
      minutesStatus = 'completo';
    } else if (aggregated.completeMinutesMatchesCount > 0) {
      minutesStatus = 'parcial';
    } else {
      minutesStatus = 'no_disponible';
    }
  }

  const playersByKey: Record<string, ReportPlayerRef> = {};
  for (const p of aggregated.players) {
    playersByKey[p.playerKey] = {
      playerKey: p.playerKey,
      codjugador: p.codjugador,
      initials: p.initials,
      authorizedName: p.authorizedName,
      dorsalMostFrequent: p.dorsalMostFrequent,
    };
  }

  const sortedByMinutes =
    aggregated.completeMinutesMatchesCount > 0
      ? sortAggregatedPlayers(aggregated.players, 'minutos', { useFullNames: showFullNames }).filter(
          (p) => p.minutosTotales > 0
        )
      : [];
  const sortedByAppearances = sortAggregatedPlayers(aggregated.players, 'partidosDisputados', {
    useFullNames: showFullNames,
  });
  const sortedByStarters = sortAggregatedPlayers(aggregated.players, 'titularidades', {
    useFullNames: showFullNames,
  });
  const sortedByGoals = sortAggregatedPlayers(aggregated.players, 'goles', {
    useFullNames: showFullNames,
  }).filter((p) => p.goles > 0);
  const sortedByCards = sortAggregatedPlayers(aggregated.players, 'tarjetas', {
    useFullNames: showFullNames,
  }).filter((p) => p.tarjetasAmarillas + p.doblesAmarillas + p.tarjetasRojas > 0);
  const sortedSubs = [...aggregated.players]
    .filter((p) => p.suplenciasTotales > 0)
    .sort(
      (a, b) =>
        b.suplenciasConParticipacion - a.suplenciasConParticipacion ||
        b.suplenciasTotales - a.suplenciasTotales
    );

  // Lineups & starter combinations from cached individual actas
  const actasWithLineup = aggregated.actasInStretch.filter((a) =>
    a.players.some((p) => p.titular)
  );
  const exactLineupMap = new Map<string, { count: number; jornadas: number[]; playerKeys: string[] }>();
  const pairCountMap = new Map<string, { a: string; b: string; count: number }>();

  for (const acta of actasWithLineup) {
    const starterKeys = Array.from(
      new Set(acta.players.filter((p) => p.titular).map((p) => p.playerKey))
    ).sort();
    if (starterKeys.length > 0) {
      const sig = starterKeys.join('|');
      const existing = exactLineupMap.get(sig);
      if (existing) {
        existing.count += 1;
        existing.jornadas.push(acta.jornada);
      } else {
        exactLineupMap.set(sig, { count: 1, jornadas: [acta.jornada], playerKeys: starterKeys });
      }
      for (let i = 0; i < starterKeys.length; i++) {
        for (let j = i + 1; j < starterKeys.length; j++) {
          const pKey = `${starterKeys[i]}__${starterKeys[j]}`;
          const prev = pairCountMap.get(pKey);
          if (prev) prev.count += 1;
          else pairCountMap.set(pKey, { a: starterKeys[i], b: starterKeys[j], count: 1 });
        }
      }
    }
  }

  const exactElevenRepeats = Array.from(exactLineupMap.entries())
    .map(([signature, val]) => ({ signature, ...val }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  const topStarterPairs: ReportStarterPairStat[] = Array.from(pairCountMap.values())
    .map((p) => ({
      playerKeyA: p.a,
      playerKeyB: p.b,
      matchesTogether: p.count,
      pctTogether:
        actasWithLineup.length > 0
          ? Math.round((p.count / actasWithLineup.length) * 1000) / 10
          : 0,
    }))
    .sort((a, b) => b.matchesTogether - a.matchesTogether)
    .slice(0, 10);

  const mostUsedStarters = sortedByStarters
    .filter((p) => p.titularidades > 0)
    .map((p) => ({
      playerKey: p.playerKey,
      titularidades: p.titularidades,
      pctTitularidad:
        actasWithLineup.length > 0
          ? Math.round((p.titularidades / actasWithLineup.length) * 1000) / 10
          : 0,
      partidosDisputados: p.partidosDisputados,
    }))
    .slice(0, 15);

  const playerSubProfiles: ReportPlayerSubProfile[] = aggregated.players
    .map((p) => {
      const exits = p.evolucionPorJornada
        .filter((e) => e.titular && e.minutoSalida !== null)
        .map((e) => e.minutoSalida as number);
      const entries = p.evolucionPorJornada
        .filter((e) => e.suplente && e.partidoDisputado && e.minutoEntrada !== null)
        .map((e) => e.minutoEntrada as number);

      return {
        playerKey: p.playerKey,
        titularidades: p.titularidades,
        vecesSustituida: exits.length,
        avgExitMinute:
          exits.length > 0 ? Math.round((exits.reduce((a, b) => a + b, 0) / exits.length) * 10) / 10 : null,
        suplenciasConParticipacion: p.suplenciasConParticipacion,
        avgEntryMinute:
          entries.length > 0
            ? Math.round((entries.reduce((a, b) => a + b, 0) / entries.length) * 10) / 10
            : null,
        suplenciasSinParticipacion: p.suplenciasSinParticipacion,
      };
    })
    .filter((p) => p.vecesSustituida > 0 || p.suplenciasConParticipacion > 0)
    .sort((a, b) => b.suplenciasConParticipacion + b.vecesSustituida - (a.suplenciasConParticipacion + a.vecesSustituida));

  const matchSubstitutionsLog: ReportMatchSubDetail[] = aggregated.actasInStretch
    .map((acta) => {
      const subEntries = acta.players
        .filter(
          (p) =>
            (p.suplente && p.partidoDisputado) ||
            (p.titular && p.minutoSalida !== null)
        )
        .map((p) => ({
          playerKey: p.playerKey,
          minutoEntrada: p.minutoEntrada,
          minutoSalida: p.minutoSalida,
          titular: p.titular,
        }));
      return {
        jornada: acta.jornada,
        fecha: acta.fecha,
        rival: acta.rivalTeamNameInActa,
        esLocal: acta.targetTeamSide === 'local',
        codacta: acta.codacta,
        cambiosCount: acta.substitutionsRecordedCount,
        entries: subEntries,
      };
    })
    .filter((m) => m.cambiosCount > 0 || m.entries.length > 0);

  // Coverage quality summary
  const collectiveQuality: DataCompletenessLevel =
    playedMatches.length === 0 && execPj === 0
      ? 'no_disponible'
      : coverage.status === 'complete' || coverage.status === 'baseline'
        ? 'completo'
        : coverage.syncedActasCount > 0 || playedMatches.length > 0
          ? 'parcial'
          : 'no_disponible';

  const overallQuality: DataCompletenessLevel =
    collectiveQuality === 'completo' && individualStatus === 'completo' && minutesStatus === 'completo'
      ? 'completo'
      : collectiveQuality === 'no_disponible' && individualStatus === 'no_disponible'
        ? 'no_disponible'
        : 'parcial';

  const qualityParts: string[] = [];
  if (collectiveQuality === 'completo') {
    qualityParts.push(`Actas colectivas completas (${coverage.syncedActasCount}/${coverage.totalPlayedWithCodacta || execPj})`);
  } else if (collectiveQuality === 'parcial') {
    qualityParts.push(`Cobertura colectiva parcial (${coverage.syncedActasCount} actas detalladas de ${Math.max(coverage.totalPlayedWithCodacta, execPj)} partidos)`);
  } else {
    qualityParts.push('Sin actas colectivas detalladas en caché');
  }

  if (individualStatus === 'no_disponible') {
    qualityParts.push('estadísticas individuales no descargadas en caché');
  } else if (minutesStatus === 'completo') {
    qualityParts.push(`plantilla individual completa (${actasCachedCount} actas con minutaje íntegro)`);
  } else {
    qualityParts.push(
      `plantilla parcial (${actasCachedCount}/${totalPlayedWithCodacta} actas en caché; ${aggregated.completeMinutesMatchesCount} con minutaje íntegro y ${aggregated.incompleteMinutesMatchesCount} incompletas)`
    );
  }

  const pendingCount = jornadaRows.filter((r) => r.status === 'pendiente').length;
  const postponedCount = jornadaRows.filter((r) => r.status === 'aplazado').length;
  const futureLoadedCount = jornadaRows.filter((r) => r.status === 'futura').length;
  const byeCount = jornadaRows.filter((r) => r.status === 'descanso').length;
  const insufficientInfoCount = jornadaRows.filter((r) => r.status === 'sin_info').length;
  const estimatedLeagueRounds =
    validRivals.length >= 2
      ? (validRivals.length % 2 === 0 ? validRivals.length - 1 : validRivals.length) * 2
      : null;
  const futureUnloadedRoundsCount =
    estimatedLeagueRounds !== null
      ? Math.max(0, estimatedLeagueRounds - allJornadasLoaded.length)
      : 0;

  // Build data-backed narrative sentences per section
  const executiveNarrative: string[] = [];
  if (execPj > 0) {
    executiveNarrative.push(
      `${targetTeam.name} suma ${execPuntos} puntos de ${execPuntosPosibles} posibles en ${execPj} partidos analizados (${execRendimientoPct}% de eficacia), con un balance de ${execPg} victorias, ${execPe} empates y ${execPp} derrotas${officialPosition ? `, ocupando el ${officialPosition}º puesto oficial del grupo` : ''}.`
    );
    executiveNarrative.push(
      `Registra ${execGf} goles a favor (${execPromedioGf} por partido) y ${execGc} goles en contra (${execPromedioGc} por partido), para una diferencia neta de ${execDg >= 0 ? `+${execDg}` : execDg} tantos.`
    );
    if (homeSplit.pj > 0 || awaySplit.pj > 0) {
      const diffRend = Math.round((homeSplit.rendimientoPct - awaySplit.rendimientoPct) * 10) / 10;
      const compText =
        Math.abs(diffRend) < 5
          ? 'muestra un rendimiento equilibrado entre casa y fuera'
          : diffRend > 0
            ? `obtiene mejores registros como local (${homeSplit.rendimientoPct}% de puntos en ${homeSplit.pj} partidos) que como visitante (${awaySplit.rendimientoPct}% en ${awaySplit.pj})`
            : `puntúa con mayor eficacia como visitante (${awaySplit.rendimientoPct}% de puntos en ${awaySplit.pj} partidos) que en casa (${homeSplit.rendimientoPct}% en ${homeSplit.pj})`;
      executiveNarrative.push(`En la comparativa por condición de campo, el equipo ${compText}.`);
    }
  } else {
    executiveNarrative.push('No existen todavía partidos disputados registrados en el tramo seleccionado.');
  }

  const collectiveNarrative: string[] = [];
  if (playedMatches.length > 0) {
    const cleanPct = Math.round((cleanSheetsCount / playedMatches.length) * 1000) / 10;
    const failPct = Math.round((failedToScoreCount / playedMatches.length) * 1000) / 10;
    collectiveNarrative.push(
      `A lo largo de ${playedMatches.length} encuentros disputados en el tramo, dejó su portería a cero en ${cleanSheetsCount} ocasiones (${cleanPct}%) y se quedó sin marcar en ${failedToScoreCount} partidos (${failPct}%).`
    );
    collectiveNarrative.push(
      `Sus rachas máximas alcanzan ${bestWinStreak} victorias seguidas y ${bestUnbeatenStreak} jornadas consecutivas sin perder (racha actual: ${currentLabel}).`
    );
    if (scorelineFrequencies[0]) {
      collectiveNarrative.push(
        `El marcador más repetido es el ${scorelineFrequencies[0].scoreline} (${scorelineFrequencies[0].count} ${scorelineFrequencies[0].count === 1 ? 'vez' : 'veces'}, ${scorelineFrequencies[0].pct}%).`
      );
    }
    if (scoredFirstSample > 0) {
      const pctFirstWin =
        scoredFirstTotal > 0 ? Math.round((scoredFirstWins / scoredFirstTotal) * 1000) / 10 : 0;
      collectiveNarrative.push(
        `En ${scoredFirstSample} actas cerradas con minutaje de goles, se adelantó en el marcador en ${scoredFirstTotal} partidos (ganando ${scoredFirstWins}, ${pctFirstWin}%), consiguió ${comebacksTotal} remontadas tras ir por debajo y cedió ventajas en ${leadsLostTotal} ocasiones.`
      );
    }
  } else {
    collectiveNarrative.push('Sin encuentros disputados en el tramo seleccionado para evaluar rachas o marcadores.');
  }

  const temporalNarrative: string[] = [];
  if (totalGoalsTimed > 0 || totalConcededTimed > 0) {
    temporalNarrative.push(
      `Distribución temporal sobre ${closedLiveMatches.length} actas cerradas: anotó ${firstHalfGf} goles en la 1ª parte (${totalGoalsTimed > 0 ? Math.round((firstHalfGf / totalGoalsTimed) * 100) : 0}%) y ${secondHalfGf} en la 2ª (${totalGoalsTimed > 0 ? Math.round((secondHalfGf / totalGoalsTimed) * 100) : 0}%); encajó ${firstHalfGc} en la 1ª parte y ${secondHalfGc} en la 2ª.`
    );
    if (peakProd) {
      temporalNarrative.push(`Su franja de mayor producción ofensiva es ${peakProd.franja} con ${peakProd.gf} goles anotados.`);
    }
    if (peakVuln) {
      temporalNarrative.push(`Su tramo de mayor vulnerabilidad defensiva se sitúa en ${peakVuln.franja} con ${peakVuln.gc} goles recibidos.`);
    }
  } else {
    temporalNarrative.push('No hay eventos temporales de goles procedentes de actas cerradas en el tramo seleccionado.');
  }

  if (subsTotal > 0) {
    const avgFirst =
      firstSubMinutes.length > 0
        ? Math.round((firstSubMinutes.reduce((a, b) => a + b, 0) / firstSubMinutes.length) * 10) / 10
        : null;
    const avgAll =
      allSubMinutes.length > 0
        ? Math.round((allSubMinutes.reduce((a, b) => a + b, 0) / allSubMinutes.length) * 10) / 10
        : null;
    temporalNarrative.push(
      `Se registran ${subsTotal} sustituciones (${Math.round((subsTotal / Math.max(1, closedLiveMatches.length)) * 10) / 10} cambios/partido): ${subsFirstHalf} en 1ª parte, ${subsHalftime} al descanso y ${subsSecondHalf} en 2ª parte${avgFirst !== null ? `, con primer cambio medio en el min ${avgFirst}'` : ''}${avgAll !== null ? ` y minuto medio global ${avgAll}'` : ''}.`
    );
  }

  const disciplineNarrative: string[] = [];
  if (execPj > 0) {
    disciplineNarrative.push(
      `Acumula ${discTotal} tarjetas en ${execPj} partidos (${discAvg} por encuentro): ${discYellow} amarillas, ${discDoubleYellow} dobles amarillas y ${discDirectRed} rojas directas (${discFairPlay} puntos Fair Play).`
    );
    if (cardsFirstHalf + cardsSecondHalf > 0) {
      disciplineNarrative.push(
        `El ${cardsSecondHalf >= cardsFirstHalf ? 'segundo' : 'primer'} tiempo concentra mayor carga disciplinaria (${cardsFirstHalf} tarjetas en 1ª parte frente a ${cardsSecondHalf} en 2ª parte).`
      );
    }
    if (sortedByCards.length > 0) {
      const top = sortedByCards[0];
      const topName = formatPlayerDisplay(playersByKey[top.playerKey], showFullNames, top.playerKey);
      const topSum = top.tarjetasAmarillas + top.doblesAmarillas + top.tarjetasRojas;
      disciplineNarrative.push(
        `Mayor incidencia individual en caché: ${topName} con ${topSum} tarjetas (${top.tarjetasAmarillas} TA, ${top.doblesAmarillas} 2ªA, ${top.tarjetasRojas} TR).`
      );
    } else if (individualStatus === 'no_disponible') {
      disciplineNarrative.push('El desglose de tarjetas por jugador no está disponible porque no hay actas individuales cacheadas para este equipo.');
    }
  }

  const individualNarrative: string[] = [];
  if (individualStatus === 'no_disponible') {
    individualNarrative.push(
      'No hay actas individuales cacheadas en almacenamiento local para este equipo. Los apartados individuales quedan marcados como «No disponible» sin alterar el análisis colectivo.'
    );
  } else {
    individualNarrative.push(
      `Plantilla identificada por código RFFM (codjugador): ${aggregated.players.length} participantes en ${actasCachedCount} de ${Math.max(actasCachedCount, totalPlayedWithCodacta)} actas disputadas.`
    );
    if (minutesStatus === 'completo' && sortedByMinutes[0]) {
      const topM = sortedByMinutes[0];
      individualNarrative.push(
        `Integridad de minutos completa (${aggregated.completeMinutesMatchesCount}/${actasCachedCount} actas). Mayor carga acumulada: ${formatPlayerDisplay(playersByKey[topM.playerKey], showFullNames, topM.playerKey)} con ${topM.minutosTotales}' (${topM.porcentajeMinutosDisponibles ?? 0}% del total posible).`
      );
    } else if (minutesStatus === 'parcial' && sortedByMinutes[0]) {
      individualNarrative.push(
        `Integridad de minutos parcial: únicamente ${aggregated.completeMinutesMatchesCount} de ${actasCachedCount} actas permiten cálculo exacto; las ${aggregated.incompleteMinutesMatchesCount} actas restantes quedan excluidas de promedios y totales.`
      );
    } else {
      individualNarrative.push(
        'Las actas cacheadas no permiten verificar el minutaje completo de los participantes; por criterio de fiabilidad, no se estiman minutos ni promedios.'
      );
    }
    if (sortedByGoals[0]) {
      const topG = sortedByGoals[0];
      individualNarrative.push(
        `Máxima referencia realizadora: ${formatPlayerDisplay(playersByKey[topG.playerKey], showFullNames, topG.playerKey)} con ${topG.goles} goles en ${topG.partidosDisputados} partidos disputados.`
      );
    }
  }

  const lineupsNarrative: string[] = [];
  if (actasWithLineup.length === 0) {
    lineupsNarrative.push('No existen alineaciones individuales en caché para calcular frecuencias de titularidad ni combinaciones.');
  } else {
    const corePlayers = mostUsedStarters.filter((p) => p.pctTitularidad >= 75).length;
    lineupsNarrative.push(
      `Sobre ${actasWithLineup.length} actas con alineación registrada, ${corePlayers} jugadores superan el 75% de titularidades.`
    );
    if (exactElevenRepeats[0] && exactElevenRepeats[0].count > 1) {
      lineupsNarrative.push(
        `El once titular más repetido se utilizó exactamente igual en ${exactElevenRepeats[0].count} jornadas (J${exactElevenRepeats[0].jornadas.join(', J')}).`
      );
    } else if (topStarterPairs[0]) {
      const pA = formatPlayerDisplay(playersByKey[topStarterPairs[0].playerKeyA], showFullNames);
      const pB = formatPlayerDisplay(playersByKey[topStarterPairs[0].playerKeyB], showFullNames);
      lineupsNarrative.push(
        `La sociedad más habitual en el once inicial la forman ${pA} y ${pB}, coincidiendo de inicio en ${topStarterPairs[0].matchesTogether} de ${actasWithLineup.length} partidos (${topStarterPairs[0].pctTogether}%).`
      );
    }
  }

  // Section H: Automated statistical conclusions
  const strengths: ReportConclusionItem[] = [];
  const weaknesses: ReportConclusionItem[] = [];
  const trends: ReportConclusionItem[] = [];
  const temporalConclusions: ReportConclusionItem[] = [];
  const individualConclusions: ReportConclusionItem[] = [];
  const reliabilityNotes: string[] = [];

  if (execPj > 0) {
    if (execRendimientoPct >= 60) {
      strengths.push({
        title: 'Alta eficacia de puntuación',
        detail: `Consigue ${execPuntos} puntos de ${execPuntosPosibles} posibles (${execRendimientoPct}%), sosteniendo una cadencia de ${Math.round((execPuntos / execPj) * 100) / 100} puntos/partido.`,
        metricBadge: `${execRendimientoPct}% pts`,
      });
    }
    if (execPromedioGf >= 1.8) {
      strengths.push({
        title: 'Capacidad realizadora destacada',
        detail: `Anota ${execGf} goles en ${execPj} encuentros (${execPromedioGf} GF/partido).`,
        metricBadge: `${execPromedioGf} GF/p`,
      });
    }
    if (playedMatches.length > 0 && cleanSheetsCount / playedMatches.length >= 0.35) {
      const pct = Math.round((cleanSheetsCount / playedMatches.length) * 1000) / 10;
      strengths.push({
        title: 'Solidez para dejar la puerta a cero',
        detail: `Mantuvo su portería imbatida en ${cleanSheetsCount} de ${playedMatches.length} partidos (${pct}%).`,
        metricBadge: `${cleanSheetsCount}/${playedMatches.length} P0`,
      });
    }
    if (homeSplit.pj >= 2 && homeSplit.rendimientoPct - awaySplit.rendimientoPct >= 20) {
      strengths.push({
        title: 'Fortaleza en campo propio',
        detail: `Suma ${homeSplit.rendimientoPct}% de los puntos como local (${homeSplit.pg}V-${homeSplit.pe}E-${homeSplit.pp}D) frente al ${awaySplit.rendimientoPct}% fuera.`,
        metricBadge: `${homeSplit.rendimientoPct}% Local`,
      });
    }

    if (execPromedioGc >= 1.7) {
      weaknesses.push({
        title: 'Volumen elevado de goles encajados',
        detail: `Recibe ${execGc} tantos en ${execPj} partidos (${execPromedioGc} GC/partido), penalizando el balance defensivo global (${execDg >= 0 ? `+${execDg}` : execDg}).`,
        metricBadge: `${execPromedioGc} GC/p`,
      });
    }
    if (playedMatches.length > 0 && failedToScoreCount / playedMatches.length >= 0.25) {
      const pct = Math.round((failedToScoreCount / playedMatches.length) * 1000) / 10;
      weaknesses.push({
        title: 'Partidos sin anotar',
        detail: `Se quedó sin ver puerta en ${failedToScoreCount} de ${playedMatches.length} partidos (${pct}%).`,
        metricBadge: `${pct}% sin gol`,
      });
    }
    if (discAvg >= 2.5 || discDirectRed + discDoubleYellow >= 2) {
      weaknesses.push({
        title: 'Incidencia disciplinaria relevante',
        detail: `Promedia ${discAvg} tarjetas/partido con ${discDirectRed + discDoubleYellow} expulsiones (${discFairPlay} puntos Fair Play).`,
        metricBadge: `${discAvg} tarj/p`,
      });
    }
    if (leadsLostTotal >= 2) {
      weaknesses.push({
        title: 'Pérdida de ventajas en el marcador',
        detail: `Tras ir ganando en algún momento del encuentro, acabó empatando (${leadsLostDraws}) o perdiendo (${leadsLostLosses}) en ${leadsLostTotal} ocasiones.`,
        metricBadge: `${leadsLostTotal} ventajas perdidas`,
      });
    }

    // Recent trend: last 3 played matches vs season average
    const recentSlice = playedMatches.slice(-Math.min(3, playedMatches.length));
    if (recentSlice.length >= 2) {
      const recentSummary = computeSplitSummary(recentSlice);
      const gfDiff = Math.round((recentSummary.promedioGf - execPromedioGf) * 100) / 100;
      const gcDiff = Math.round((recentSummary.promedioGc - execPromedioGc) * 100) / 100;
      trends.push({
        title: `Pulso reciente (últimos ${recentSlice.length} partidos)`,
        detail: `Suma ${recentSummary.puntos} de ${recentSlice.length * 3} puntos recientes (${recentSummary.rendimientoPct}%), con ${recentSummary.promedioGf} GF/p (${gfDiff >= 0 ? `+${gfDiff}` : gfDiff} vs media) y ${recentSummary.promedioGc} GC/p (${gcDiff >= 0 ? `+${gcDiff}` : gcDiff} vs media).`,
        metricBadge: `${recentSummary.pg}V-${recentSummary.pe}E-${recentSummary.pp}D`,
      });
    }
  }

  if (peakProd) {
    temporalConclusions.push({
      title: 'Tramo de mayor pegada ofensiva',
      detail: `Entre ${peakProd.franja} concentra ${peakProd.gf} goles (${totalGoalsTimed > 0 ? Math.round((peakProd.gf / totalGoalsTimed) * 1000) / 10 : 0}% de sus goles con minuto registrado).`,
      metricBadge: peakProd.franja,
    });
  }
  if (peakVuln) {
    temporalConclusions.push({
      title: 'Tramo de mayor fragilidad defensiva',
      detail: `Entre ${peakVuln.franja} recibe ${peakVuln.gc} goles (${totalConcededTimed > 0 ? Math.round((peakVuln.gc / totalConcededTimed) * 1000) / 10 : 0}% de los encajados con minuto registrado).`,
      metricBadge: peakVuln.franja,
    });
  }

  if (individualStatus !== 'no_disponible') {
    const coreCount = mostUsedStarters.filter((p) => p.pctTitularidad >= 70).length;
    individualConclusions.push({
      title: 'Estructura del bloque titular',
      detail: `${coreCount} jugadores alcanzan al menos el 70% de titularidades sobre ${actasWithLineup.length} actas individuales analizadas.`,
      metricBadge: `${coreCount} fijos`,
    });
    if (sortedByGoals[0] && execGf > 0) {
      const share = Math.round((sortedByGoals[0].goles / execGf) * 1000) / 10;
      individualConclusions.push({
        title: 'Peso goleador principal',
        detail: `${formatPlayerDisplay(playersByKey[sortedByGoals[0].playerKey], showFullNames)} aporta ${sortedByGoals[0].goles} goles (${share}% del total anotado del equipo).`,
        metricBadge: `${share}% goles`,
      });
    }
  }

  reliabilityNotes.push(...qualityParts);
  if (insufficientInfoCount > 0) {
    reliabilityNotes.push(
      `${insufficientInfoCount} jornada(s) del grupo figuran sin partido asignado al equipo sin confirmación suficiente de descanso, por lo que se etiquetan como «Jornada sin información suficiente».`
    );
  }
  if (futureUnloadedRoundsCount > 0) {
    reliabilityNotes.push(
      `Existen ${futureUnloadedRoundsCount} jornada(s) futuras estimadas de liga regular aún no cargadas en config.matches.`
    );
  }

  const now = new Date();
  const generatedAtFormatted = now.toLocaleString('es-ES', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return {
    scope: {
      clubTeamName: selectedClubTeam,
      teamId: targetTeam.id,
      teamName: targetTeam.name,
      teamShortName: targetTeam.shortName || targetTeam.name,
      teamLogo: targetTeam.crestUrl || '',
      isMyTeam: Boolean(targetTeam.isMyTeam),
      temporada: competitionConfig.temporada || '2026-2027',
      temporadaId: String(competitionConfig.temporadaId || ''),
      competicionId: String(competitionConfig.competicionId || ''),
      grupoId: String(competitionConfig.grupoId || ''),
      categoryName: competitionConfig.categoryName || selectedClubTeam,
      matchDurationMinutes: duration.totalMinutes,
      halfDurationMinutes: duration.halfMinutes,
      stretch,
      stretchLabel: resolveStretchLabel(stretch),
      lastSync:
        competitionConfig.lastSync ||
        (actasDb.actas.length > 0 ? actasDb.updatedAt : '') ||
        '',
      generatedAtIso: now.toISOString(),
      generatedAtFormatted,
    },
    cover: {
      totalGroupRoundsLoaded: allJornadasLoaded.length,
      estimatedLeagueRounds,
      playedCount: playedMatches.length,
      pendingCount,
      postponedCount,
      futureLoadedCount,
      futureUnloadedRoundsCount,
      byeCount,
      insufficientInfoCount,
      coverage,
      collectiveQuality,
      individualQuality: individualStatus,
      minutesQuality: minutesStatus,
      overallQuality,
      qualityExplanation: qualityParts.join(' • '),
    },
    executive: {
      officialPosition,
      officialPositionSourceLabel: officialPosition
        ? `Clasificación oficial actual RFFM (${validRivals.length} equipos)`
        : null,
      totalTeamsInGroup: validRivals.length,
      pj: execPj,
      pg: execPg,
      pe: execPe,
      pp: execPp,
      puntos: execPuntos,
      puntosPosibles: execPuntosPosibles,
      rendimientoPct: execRendimientoPct,
      gf: execGf,
      gc: execGc,
      dg: execDg,
      promedioGf: execPromedioGf,
      promedioGc: execPromedioGc,
      home: homeSplit,
      away: awaySplit,
      narrative: executiveNarrative,
    },
    collective: {
      jornadaRows: rowsInStretch,
      playedMatches,
      streaks: {
        currentType,
        currentCount,
        currentLabel,
        bestWinStreak,
        bestUnbeatenStreak,
        bestDrawStreak,
        bestLossStreak,
        bestWinlessStreak,
      },
      cleanSheets: {
        count: cleanSheetsCount,
        pct:
          playedMatches.length > 0
            ? Math.round((cleanSheetsCount / playedMatches.length) * 1000) / 10
            : 0,
      },
      failedToScore: {
        count: failedToScoreCount,
        pct:
          playedMatches.length > 0
            ? Math.round((failedToScoreCount / playedMatches.length) * 1000) / 10
            : 0,
      },
      scoredFirst: {
        sampleSize: scoredFirstSample,
        total: scoredFirstTotal,
        wins: scoredFirstWins,
        draws: scoredFirstDraws,
        losses: scoredFirstLosses,
        winPct:
          scoredFirstTotal > 0
            ? Math.round((scoredFirstWins / scoredFirstTotal) * 1000) / 10
            : 0,
      },
      comebacks: {
        total: comebacksTotal,
        wins: comebacksWins,
        draws: comebacksDraws,
      },
      leadsLost: {
        total: leadsLostTotal,
        draws: leadsLostDraws,
        losses: leadsLostLosses,
      },
      scorelineFrequencies,
      outcomeDistribution: [
        {
          name: 'Victorias',
          value: execPg,
          pct: execPj > 0 ? Math.round((execPg / execPj) * 1000) / 10 : 0,
          color: '#10b981',
        },
        {
          name: 'Empates',
          value: execPe,
          pct: execPj > 0 ? Math.round((execPe / execPj) * 1000) / 10 : 0,
          color: '#f59e0b',
        },
        {
          name: 'Derrotas',
          value: execPp,
          pct: execPj > 0 ? Math.round((execPp / execPj) * 1000) / 10 : 0,
          color: '#ef4444',
        },
      ],
      homeVsAwayComparison: [
        { metric: 'Pts/partido', Local: homeSplit.pj > 0 ? Math.round((homeSplit.puntos / homeSplit.pj) * 100) / 100 : 0, Visitante: awaySplit.pj > 0 ? Math.round((awaySplit.puntos / awaySplit.pj) * 100) / 100 : 0 },
        { metric: 'GF/partido', Local: homeSplit.promedioGf, Visitante: awaySplit.promedioGf },
        { metric: 'GC/partido', Local: homeSplit.promedioGc, Visitante: awaySplit.promedioGc },
        { metric: '% Puntos (/10)', Local: Math.round((homeSplit.rendimientoPct / 10) * 100) / 100, Visitante: Math.round((awaySplit.rendimientoPct / 10) * 100) / 100 },
      ],
      narrative: collectiveNarrative,
    },
    temporal: {
      hasEventData: closedLiveMatches.length > 0 || totalGoalsTimed > 0 || subsTotal > 0,
      closedActasCount: closedLiveMatches.length,
      goalsByInterval,
      firstHalf: {
        gf: firstHalfGf,
        gc: firstHalfGc,
        diff: firstHalfGf - firstHalfGc,
        gfPct: totalGoalsTimed > 0 ? Math.round((firstHalfGf / totalGoalsTimed) * 1000) / 10 : 0,
        gcPct: totalConcededTimed > 0 ? Math.round((firstHalfGc / totalConcededTimed) * 1000) / 10 : 0,
      },
      secondHalf: {
        gf: secondHalfGf,
        gc: secondHalfGc,
        diff: secondHalfGf - secondHalfGc,
        gfPct: totalGoalsTimed > 0 ? Math.round((secondHalfGf / totalGoalsTimed) * 1000) / 10 : 0,
        gcPct: totalConcededTimed > 0 ? Math.round((secondHalfGc / totalConcededTimed) * 1000) / 10 : 0,
      },
      peakProductionInterval: peakProd,
      peakVulnerabilityInterval: peakVuln,
      subs: {
        total: subsTotal,
        avgPerMatch:
          closedLiveMatches.length > 0
            ? Math.round((subsTotal / closedLiveMatches.length) * 10) / 10
            : 0,
        firstHalf: subsFirstHalf,
        halftime: subsHalftime,
        secondHalf: subsSecondHalf,
        avgFirstSubMinute:
          firstSubMinutes.length > 0
            ? Math.round((firstSubMinutes.reduce((a, b) => a + b, 0) / firstSubMinutes.length) * 10) / 10
            : null,
        avgSubMinute:
          allSubMinutes.length > 0
            ? Math.round((allSubMinutes.reduce((a, b) => a + b, 0) / allSubMinutes.length) * 10) / 10
            : null,
        byInterval: subsByInterval,
      },
      cardsByHalf: { firstHalf: cardsFirstHalf, secondHalf: cardsSecondHalf },
      cardsByInterval,
      narrative: temporalNarrative,
    },
    discipline: {
      status: execPj > 0 ? collectiveQuality : 'no_disponible',
      individualStatus,
      amarillas: discYellow,
      doblesAmarillas: discDoubleYellow,
      rojasDirectas: discDirectRed,
      totalTarjetas: discTotal,
      promedioPorPartido: discAvg,
      puntosFairPlay: discFairPlay,
      byJornada: byJornadaCards,
      topBookedPlayers: sortedByCards.slice(0, 10),
      narrative: disciplineNarrative,
    },
    individual: {
      status: individualStatus,
      minutesStatus,
      actasCachedCount,
      totalPlayedWithCodacta,
      completeMinutesMatchesCount: aggregated.completeMinutesMatchesCount,
      incompleteMinutesMatchesCount: aggregated.incompleteMinutesMatchesCount,
      players: sortedByAppearances,
      playersByKey,
      topMinutes: sortedByMinutes.slice(0, 12),
      topAppearances: sortedByAppearances.slice(0, 12),
      topStarters: sortedByStarters.slice(0, 12),
      topScorers: sortedByGoals.slice(0, 10),
      topSubs: sortedSubs.slice(0, 12),
      narrative: individualNarrative,
    },
    lineups: {
      status: actasWithLineup.length > 0 ? individualStatus : 'no_disponible',
      actasWithLineupCount: actasWithLineup.length,
      mostUsedStarters,
      exactElevenRepeats,
      topStarterPairs,
      playerSubProfiles,
      matchSubstitutionsLog,
      narrative: lineupsNarrative,
    },
    probableLineup: predictProbableStartingLineup({
      targetTeam,
      competitionConfig,
      playerCache,
      matchDurationMinutes: duration.totalMinutes,
      manualPositionsByCodjugador:
        input.manualPositionsByCodjugador ?? loadScopedPlayerPositions(scopeParams),
    }),
    conclusions: {
      strengths,
      weaknesses,
      trends,
      temporal: temporalConclusions,
      individual: individualConclusions,
      reliabilityNotes,
    },
  };
}
