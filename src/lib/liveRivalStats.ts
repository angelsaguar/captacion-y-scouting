import {
  COLLECTIVE_MATCHES,
  computeAllCollectiveStats,
  getFranjaFromMinute
} from '@/data/rivalStatsData';
import {
  CollectiveCardEvent,
  CollectiveGoalEvent,
  CollectiveSubstitutionEvent,
  RivalMatchCollective,
  RivalTeam,
  SubstitutionPeriod,
  TeamCollectiveStats
} from '@/types/rivals';
import { TeamCompetitionConfig } from '@/types/competitions';
import { resolveCompetitionMatchDuration } from './matchDuration';
import {
  extractAndSyncFromCalendarUrl,
  getTeamCompetitionConfig,
  isInfantilGrupo50Team
} from './teamCompetitions';
import {
  getTeamActasData,
  syncTeamActasFromFederation
} from './actasArbitrales';
import { TeamActasDatabase } from '@/types/actas';

function mapMinuteToFranja(min: number, totalMinutes: number) {
  return getFranjaFromMinute(min, totalMinutes);
}

function parseValidActaMinute(rawMin: unknown, totalMinutes: number): number | null {
  const str = String(rawMin ?? '').trim().replace(/['’ºª\s]/g, '');
  if (!str) return null;
  const plusMatch = str.match(/^(\d{1,3})\+(\d{1,2})$/);
  if (plusMatch) {
    const base = parseInt(plusMatch[1], 10);
    if (isNaN(base) || base < 0 || base > totalMinutes + 20) return null;
    return Math.max(1, Math.min(base, totalMinutes));
  }
  if (!/^\d{1,3}$/.test(str)) return null;
  const num = parseInt(str, 10);
  if (isNaN(num) || num < 0 || num >= 900 || num > totalMinutes + 20) return null;
  return Math.max(1, Math.min(num, totalMinutes));
}

function normalizeName(s: string): string {
  return (s || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findRivalTeamId(name: string, rivals: RivalTeam[]): string | null {
  if (!name) return null;
  const upper = name.trim().toUpperCase();
  const exact = rivals.find(
    (r) => r.name.trim().toUpperCase() === upper || r.shortName.trim().toUpperCase() === upper
  );
  if (exact) return exact.id;

  const norm = normalizeName(name);
  const byNorm = rivals.find((r) => {
    const rn = normalizeName(r.name);
    const rs = normalizeName(r.shortName);
    return rn === norm || rs === norm || (norm.length >= 5 && (rn.includes(norm) || norm.includes(rn)));
  });
  return byNorm ? byNorm.id : null;
}

function findRivalSummaryMatch(
  team: RivalTeam,
  rivalsSummary: TeamActasDatabase['rivalsSummary']
) {
  if (!rivalsSummary) return null;
  const entries = Object.values(rivalsSummary);
  const tUpper = team.name.trim().toUpperCase();
  const tNorm = normalizeName(team.name);
  const sNorm = normalizeName(team.shortName);

  return (
    entries.find((e) => e.name.trim().toUpperCase() === tUpper) ||
    entries.find((e) => {
      const eNorm = normalizeName(e.name);
      return eNorm === tNorm || eNorm === sNorm || (sNorm.length >= 5 && eNorm.includes(sNorm));
    }) ||
    null
  );
}

export interface TeamActasCoverageStatus {
  isGrupo50Baseline: boolean;
  totalPlayedWithCodacta: number;
  syncedActasCount: number;
  pendingCount: number;
  failedCount: number;
  actasWithSubstitutionsCount: number;
  status: 'baseline' | 'unconfigured' | 'pending_download' | 'partial' | 'complete';
}

export function getTeamActasCoverageStatus(
  teamName: string,
  config?: TeamCompetitionConfig | null
): TeamActasCoverageStatus {
  if (!config || !Array.isArray(config.rivals) || config.rivals.length === 0) {
    return {
      isGrupo50Baseline: false,
      totalPlayedWithCodacta: 0,
      syncedActasCount: 0,
      pendingCount: 0,
      failedCount: 0,
      actasWithSubstitutionsCount: 0,
      status: 'unconfigured',
    };
  }

  const isGrupo50Config =
    String(config.competicionId || '').trim() === '26738324' &&
    String(config.grupoId || '').trim() === '27306559';
  const hasSyncedMatches = Array.isArray(config.matches) && config.matches.length > 0;
  const isCustomOrSynced =
    Boolean(config.lastSync) ||
    (Boolean(config.competicionId) && !isGrupo50Config) ||
    hasSyncedMatches;

  if (!isCustomOrSynced && isGrupo50Config && isInfantilGrupo50Team(teamName)) {
    return {
      isGrupo50Baseline: true,
      totalPlayedWithCodacta: COLLECTIVE_MATCHES.length,
      syncedActasCount: COLLECTIVE_MATCHES.length,
      pendingCount: 0,
      failedCount: 0,
      actasWithSubstitutionsCount: COLLECTIVE_MATCHES.filter((m) => (m.substitutionEvents?.length || 0) > 0).length,
      status: 'baseline',
    };
  }

  const maxDisputed = (config.jornadasDisputadas || []).reduce((m, j) => Math.max(m, j || 0), 0);
  const playedCodactas = new Set<string>();
  for (const m of config.matches || []) {
    const code = String(m.codacta || '').trim();
    if (!code) continue;
    const hasScore =
      m.golesLocal !== '' && m.golesLocal !== null && m.golesLocal !== undefined &&
      m.golesVisitante !== '' && m.golesVisitante !== null && m.golesVisitante !== undefined;
    if (m.disputado || hasScore || (maxDisputed > 0 && m.jornada <= maxDisputed)) {
      playedCodactas.add(code);
    }
  }

  const actasDb = getTeamActasData(teamName, config);
  const modernActas = (actasDb.actas || []).filter(
    (a) => a && a.codacta && a.sustituciones !== undefined && a.actaCerrada !== undefined
  );
  const syncedSet = new Set(modernActas.map((a) => a.codacta));
  let pendingCount = 0;
  playedCodactas.forEach((c) => {
    if (!syncedSet.has(c)) pendingCount++;
  });

  const failedCount = (actasDb.failedCodactas || []).length;
  const actasWithSubstitutionsCount = modernActas.filter(
    (a) => Array.isArray(a.sustituciones) && a.sustituciones.length > 0
  ).length;
  const totalPlayedWithCodacta = Math.max(playedCodactas.size, actasDb.totalPlayedWithCodacta || 0);

  let status: TeamActasCoverageStatus['status'] = 'complete';
  if (modernActas.length === 0 && totalPlayedWithCodacta > 0) {
    status = 'pending_download';
  } else if (pendingCount > 0 || failedCount > 0) {
    status = 'partial';
  }

  return {
    isGrupo50Baseline: false,
    totalPlayedWithCodacta,
    syncedActasCount: modernActas.length,
    pendingCount,
    failedCount,
    actasWithSubstitutionsCount,
    status,
  };
}

/**
 * Builds the RivalMatchCollective list for the active team and competition config.
 * Uses COLLECTIVE_MATCHES ONLY for un-synced INFANTIL B Grupo 50; every other team uses its own synced matches + actas.
 */
export function getLiveCollectiveMatchesForConfig(
  teamName: string,
  config?: TeamCompetitionConfig | null
): RivalMatchCollective[] {
  if (!config) return [];
  const rivals = config.rivals || [];
  const hasSyncedMatches = Array.isArray(config.matches) && config.matches.length > 0;
  const isGrupo50Config =
    String(config.competicionId || '').trim() === '26738324' &&
    String(config.grupoId || '').trim() === '27306559';
  const isCustomOrSynced =
    Boolean(config.lastSync) ||
    (Boolean(config.competicionId) && !isGrupo50Config) ||
    hasSyncedMatches;

  if (!isCustomOrSynced) {
    if (isGrupo50Config && (isInfantilGrupo50Team(teamName) || rivals.length > 0)) {
      return COLLECTIVE_MATCHES;
    }
    return [];
  }

  if (rivals.length === 0) {
    return [];
  }

  const duration = resolveCompetitionMatchDuration(config);
  const actasDb = getTeamActasData(teamName, config);
  const detailedActas = actasDb.actas || [];

  return (config.matches || [])
    .map((m, idx): RivalMatchCollective | null => {
      const localId = findRivalTeamId(m.local, rivals);
      const visitId = findRivalTeamId(m.visitante, rivals);
      if (!localId || !visitId) return null;

      const glRaw = m.golesLocal;
      const gvRaw = m.golesVisitante;
      const hasScore =
        glRaw !== '' && glRaw !== null && glRaw !== undefined &&
        gvRaw !== '' && gvRaw !== null && gvRaw !== undefined &&
        !isNaN(Number(glRaw)) && !isNaN(Number(gvRaw));

      const gl = hasScore ? Number(glRaw) : undefined;
      const gv = hasScore ? Number(gvRaw) : undefined;
      const matchId = m.id || `live-m-${m.jornada}-${idx}`;

      const matchedActa = detailedActas.find(
        (a) =>
          (m.codacta && a.codacta === m.codacta) ||
          (a.jornada === m.jornada &&
            normalizeName(a.local) === normalizeName(m.local) &&
            normalizeName(a.visitante) === normalizeName(m.visitante))
      );

      const goalEvents: CollectiveGoalEvent[] = [];
      const cardEvents: CollectiveCardEvent[] = [];
      const substitutionEvents: CollectiveSubstitutionEvent[] = [];

      if (matchedActa) {
        (matchedActa.goles || []).forEach((g, gIdx) => {
          const validMin = parseValidActaMinute(g.minuto, duration.totalMinutes);
          if (validMin === null || g.minutoValido === false) {
            return;
          }
          const franja = mapMinuteToFranja(validMin, duration.totalMinutes);
          const isOwnGoal = Boolean(g.esPropiaPuerta || String(g.tipo || '').trim() === '102');
          // Own goals (tipo_gol='102') in RFFM live in the conceding team's array:
          // flip scorer/conceder so collective GF/GC and timing intervals reflect the real beneficiary.
          const scorerTeamId = isOwnGoal
            ? (g.equipo === 'local' ? visitId : localId)
            : (g.equipo === 'local' ? localId : visitId);
          const concededTeamId = isOwnGoal
            ? (g.equipo === 'local' ? localId : visitId)
            : (g.equipo === 'local' ? visitId : localId);

          goalEvents.push({
            id: `${matchId}-gf-${gIdx}`,
            matchId,
            teamId: scorerTeamId,
            minuto: validMin,
            franja,
            esFavor: true
          });
          goalEvents.push({
            id: `${matchId}-gc-${gIdx}`,
            matchId,
            teamId: concededTeamId,
            minuto: validMin,
            franja,
            esFavor: false
          });
        });

        (matchedActa.tarjetas || []).forEach((c, cIdx) => {
          const validMin = parseValidActaMinute(c.minuto, duration.totalMinutes);
          const cardTeamId = c.equipo === 'local' ? localId : visitId;
          cardEvents.push({
            id: `${matchId}-c-${cIdx}`,
            matchId,
            teamId: cardTeamId,
            minuto: validMin ?? 0,
            tipo: c.tipo === 'roja' ? 'Roja_Directa' : c.tipo === 'doble_amarilla' ? 'Doble_Amarilla' : 'Amarilla'
          });
        });

        (matchedActa.sustituciones || []).forEach((s, sIdx) => {
          if (s.minutoValido === false) return;
          const validMin =
            typeof s.minutoNum === 'number' && s.minutoNum >= 0 && s.minutoNum < 900
              ? Math.max(1, Math.min(s.minutoNum, duration.totalMinutes))
              : parseValidActaMinute(s.minuto, duration.totalMinutes);
          if (validMin === null) return;

          const periodo: SubstitutionPeriod =
            s.periodo ||
            (validMin === duration.halfMinutes
              ? 'Descanso'
              : validMin < duration.halfMinutes
                ? '1ª Parte'
                : '2ª Parte');

          substitutionEvents.push({
            id: `${matchId}-sub-${sIdx}`,
            matchId,
            teamId: s.equipo === 'local' ? localId : visitId,
            minuto: validMin,
            periodo,
            jornada: m.jornada
          });
        });
      }

      return {
        id: matchId,
        jornada: m.jornada,
        fecha: m.fecha || '',
        hora: m.hora || '',
        campo: m.campo || '',
        localTeamId: localId,
        visitanteTeamId: visitId,
        golesLocal: gl,
        golesVisitante: gv,
        jugado: Boolean(hasScore),
        actaCerrada: Boolean(matchedActa),
        goalEvents,
        cardEvents,
        substitutionEvents
      };
    })
    .filter((m): m is RivalMatchCollective => m !== null);
}

/**
 * Computes live TeamCollectiveStats for any team's active RFFM competition config,
 * combining synced calendar matches, official RFFM standings, and detailed actas arbitrales.
 */
export function computeLiveTeamCollectiveStats(
  teamName: string,
  config: TeamCompetitionConfig
): TeamCollectiveStats[] {
  const rivals = config.rivals || [];
  const hasSyncedMatches = Array.isArray(config.matches) && config.matches.length > 0;
  const isGrupo50Config =
    String(config.competicionId || '').trim() === '26738324' &&
    String(config.grupoId || '').trim() === '27306559';
  const isCustomOrSynced =
    Boolean(config.lastSync) ||
    (Boolean(config.competicionId) && !isGrupo50Config) ||
    hasSyncedMatches;

  const duration = resolveCompetitionMatchDuration(config);

  if (!isCustomOrSynced) {
    if (isGrupo50Config && (isInfantilGrupo50Team(teamName) || rivals.length > 0)) {
      return computeAllCollectiveStats(COLLECTIVE_MATCHES, 'all', undefined, rivals, duration.totalMinutes);
    }
    return [];
  }

  if (rivals.length === 0) {
    return [];
  }

  const actasDb = getTeamActasData(teamName, config);
  const liveMatches = getLiveCollectiveMatchesForConfig(teamName, config);

  const maxJornada = Math.max(
    1,
    ...(config.jornadasDisputadas || []),
    ...liveMatches.filter((m) => m.jugado).map((m) => m.jornada || 0)
  );
  const computed = computeAllCollectiveStats(liveMatches, 'all', maxJornada, rivals, duration.totalMinutes);

  const merged = computed.map((item) => {
    const r = item.team;
    const hasOfficialStandings =
      typeof r.matchesPlayed === 'number' &&
      typeof r.points === 'number' &&
      (r.matchesPlayed > 0 || r.points > 0 || (r.position ?? 0) > 0);

    const pj = hasOfficialStandings ? (r.matchesPlayed ?? item.pj) : item.pj;
    const pg = hasOfficialStandings ? (r.won ?? item.pg) : item.pg;
    const pe = hasOfficialStandings ? (r.drawn ?? item.pe) : item.pe;
    const pp = hasOfficialStandings ? (r.lost ?? item.pp) : item.pp;
    const gf = hasOfficialStandings ? (r.goalsFor ?? item.gf) : item.gf;
    const gc = hasOfficialStandings ? (r.goalsAgainst ?? item.gc) : item.gc;
    const puntos = hasOfficialStandings ? (r.points ?? item.puntos) : item.puntos;
    const dg = gf - gc;
    const promedioGf = pj > 0 ? parseFloat((gf / pj).toFixed(2)) : 0;
    const promedioGc = pj > 0 ? parseFloat((gc / pj).toFixed(2)) : 0;

    // Only overlay rivalsSummary when cardEvents from liveMatches yielded fewer cards (e.g. legacy summary)
    const rActa = findRivalSummaryMatch(r, actasDb.rivalsSummary);
    let discipline = item.discipline;
    if (rActa) {
      const rActaDobles = rActa.doblesAmarillas || 0;
      const rActaDirectReds = Math.max(0, rActa.rojas - rActaDobles);
      const rActaTotal = rActa.amarillas + rActaDirectReds + rActaDobles;
      if (rActaTotal > discipline.totalTarjetas) {
        const amarillas = Math.max(discipline.amarillas, rActa.amarillas);
        const doblesAmarillas = Math.max(discipline.doblesAmarillas, rActaDobles);
        const rojasDirectas = Math.max(discipline.rojasDirectas, rActaDirectReds);
        const totalTarjetas = amarillas + rojasDirectas + doblesAmarillas;
        const promedioPorPartido = pj > 0 ? parseFloat((totalTarjetas / pj).toFixed(2)) : 0;
        const puntosFairPlay = amarillas * 1 + doblesAmarillas * 3 + rojasDirectas * 5;
        discipline = {
          amarillas,
          rojasDirectas,
          doblesAmarillas,
          totalTarjetas,
          promedioPorPartido,
          puntosFairPlay
        };
      }
    }

    return {
      ...item,
      pos: r.position && r.position > 0 ? r.position : item.pos,
      puntos,
      pj,
      pg,
      pe,
      pp,
      gf,
      gc,
      dg,
      promedioGf,
      promedioGc,
      discipline
    };
  });

  merged.sort((a, b) => {
    if (a.team.position && b.team.position && a.team.position !== b.team.position) {
      return a.team.position - b.team.position;
    }
    if (b.puntos !== a.puntos) return b.puntos - a.puntos;
    if (b.dg !== a.dg) return b.dg - a.dg;
    if (b.gf !== a.gf) return b.gf - a.gf;
    return a.team.name.localeCompare(b.team.name);
  });

  return merged.map((item, idx) => ({
    ...item,
    pos: idx + 1
  }));
}

/**
 * Full 2-step live RFFM sync for any club team:
 * 1) Extracts standings, rivals, calendar matches, and disputed jornadas
 * 2) Syncs all group official actas arbitrales incrementally in Vercel-safe chunks
 */
export async function syncTeamWithFederationFull(
  teamName: string,
  options?: { onProgress?: (synced: number, total: number) => void }
): Promise<{
  config: TeamCompetitionConfig;
  actas: TeamActasDatabase | null;
  latestJornada: number;
}> {
  const current = getTeamCompetitionConfig(teamName);
  const calendarUrl =
    current.urlCalendario?.trim() ||
    (isInfantilGrupo50Team(teamName)
      ? 'https://www.rffm.es/competicion/calendario?temporada=22&competicion=26738324&grupo=27306559'
      : '');

  if (!calendarUrl) {
    throw new Error(
      `El equipo ${teamName} no tiene una URL de calendario RFFM configurada. Añádela primero en "Calendario & Rivales RFFM".`
    );
  }

  const updatedConfig = await extractAndSyncFromCalendarUrl(teamName, calendarUrl);

  let updatedActas: TeamActasDatabase | null = null;
  try {
    updatedActas = await syncTeamActasFromFederation(teamName, calendarUrl, {
      competitionConfig: updatedConfig,
      onProgress: options?.onProgress,
    });
  } catch (err) {
    console.warn('Actas detailed sync partial/skipped:', err);
  }

  const jornadas = updatedConfig.jornadasDisputadas || [];
  const latestJornada =
    jornadas.length > 0
      ? Math.max(...jornadas)
      : (updatedConfig.matches || [])
          .filter((m) => m.disputado || (m.golesLocal !== '' && m.golesLocal !== null && m.golesLocal !== undefined))
          .reduce((max, m) => Math.max(max, m.jornada || 0), 0) || 1;

  return {
    config: updatedConfig,
    actas: updatedActas,
    latestJornada
  };
}
