import * as XLSX from 'xlsx';
import type { TeamActasDatabase, PlayerActaSummary } from '@/types/actas';
import type { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import type { RivalTeam } from '@/types/rivals';
import type {
  PlayerMatchAppearance,
  TeamActaPlayerExtraction,
  TeamPlayerStatsCache,
} from '@/types/rffmPlayerStats';
import { getCategoryMatchDuration, resolveCompetitionMatchDuration } from './matchDuration';
import {
  doesMatchBelongToTeam,
  formatOfficialPlayerName,
  getAllLoadedPlayerStatsCaches,
  getScopeParamsForTeam,
  loadTeamPlayerStatsCache,
  normalizeCompareStr,
} from './rffmPlayerStatsStore';
import {
  isOfficialSeniorFemeninoScope,
  normalizeRffmDateToIso,
  resolveAppDisplayJornada,
} from './rffmTeamMatchesImporter';

export type MinutesOrigin = 'manual' | 'rffm' | 'acta_baseline' | 'none';

export type ConflictResolutionChoice = 'keep_manual' | 'use_rffm';

export interface MinutesConflictRecord {
  matchKey: string;
  matchId?: string;
  codacta?: string;
  jornadaLabel: string;
  rival: string;
  fecha: string;
  playerId: string;
  playerName: string;
  dorsal: string;
  manualMinutes: number;
  rffmMinutes: number;
  resolvedChoice?: ConflictResolutionChoice;
  resolvedRffmMinutes?: number;
}

export interface MatchMinutesControlMeta {
  /** Tracks whether manual entry was explicitly written by MatchStatsModal or coach */
  manualMinutesEnteredAtMs?: number;
  /** Per-player conflict resolutions keyed by playerId (or normalized name key) */
  resolutions?: Record<
    string,
    {
      choice: ConflictResolutionChoice;
      rffmMinutesAtResolution: number;
      manualMinutesAtResolution: number;
      updatedAtMs: number;
    }
  >;
}

export interface RosterPlayerInput {
  id: string;
  codjugador?: string;
  nombre: string;
  apellidos: string;
  apodo?: string;
  dorsal?: string;
  posicion?: string;
  foto_url?: string;
  estado_fisico?: string;
}

export interface ClubMatchInput {
  id: string;
  team?: string;
  rival: string;
  fecha: string;
  hora?: string;
  tipo?: 'Local' | 'Visitante' | string;
  competicion?: string;
  estado: string;
  goles_favor?: number;
  goles_contra?: number;
  acta?: string;
  convocatoria?: string[];
  _updatedAtMs?: number;
  estadisticas?: Record<string, any> & {
    has_live_stats?: boolean;
    jugadoras_stats?: any[];
    totales_equipo?: Record<string, any>;
    minutos_control?: MatchMinutesControlMeta;
    rffm_meta?: {
      source?: string;
      temporadaId?: string;
      competicionId?: string;
      grupoId?: string;
      jornada?: number;
      appJornada?: number;
      codacta?: string;
      localTeamName?: string;
      visitanteTeamName?: string;
      ourRffmTeamName?: string;
    };
  };
}

export interface JornadaMatrixColumn {
  matchKey: string;
  matchId?: string;
  codacta?: string;
  /** Chronological sort index (1..N across active columns) */
  orderIndex: number;
  /** Official RFFM round number if known, else 0 for matches without an official round */
  jornadaNumber: number;
  /** True when the column corresponds to a real official League round (J1, J2, ...) */
  hasOfficialJornada: boolean;
  /** App display jornada number (e.g. 1..16 for Senior Femenino J15..J30) if distinct */
  appJornada?: number;
  /** Compact column header label (e.g., J1, J2, Amist., Copa, Sin J.) */
  shortLabel: string;
  /** Secondary tag e.g. RFFM J15 or match date dd/mm for non-jornada matches */
  subLabel?: string;
  fecha: string;
  fechaIso: string;
  rival: string;
  tipo: 'Local' | 'Visitante';
  competicion: string;
  temporada: string;
  marcador?: string;
  isPlayed: boolean;
  /** True when match has reliable minutes data (manual save, RFFM complete acta, or baseline) */
  hasMinutesData: boolean;
  /** True when RFFM acta for this match has complete minute tracking */
  hasReliableRffmMinutes: boolean;
  /** True when match has coach-entered manual stats in team_matches */
  hasManualStats: boolean;
  /** Dominant source used for this match */
  primaryOrigin: MinutesOrigin;
  /** Official regulation duration for this match */
  matchDurationMinutes: number;
  /** Underlying club match object if present in team_matches_${team} (allows opening MatchStatsModal) */
  clubMatch?: ClubMatchInput;
}

export interface PlayerJornadaCell {
  matchKey: string;
  /** Confirmed minutes for this match, or null when the played match has no minutes data recorded yet */
  minutos: number | null;
  participo: boolean;
  titular: boolean;
  suplente: boolean;
  convocado: boolean;
  goles: number;
  asistencias: number;
  amarillas: number;
  rojas: number;
  origen: MinutesOrigin;
  manualMinutes?: number;
  rffmMinutes?: number;
  hasUnresolvedConflict: boolean;
  conflict?: MinutesConflictRecord;
}

export interface PlayerMinutesMatrixRow {
  playerId: string;
  codjugador?: string;
  nombre: string;
  apellidos: string;
  fullName: string;
  displayName: string;
  dorsal: string;
  posicion: string;
  foto_url?: string;
  inRoster: boolean;
  cellsByMatchKey: Record<string, PlayerJornadaCell>;
  totalMinutos: number;
  partidosDisputados: number;
  titularidades: number;
  partidosConDatos: number;
  goles: number;
  asistencias: number;
  golesEncajados: number;
  recuperaciones: number;
  perdidas: number;
  amarillas: number;
  rojas: number;
  cornersFavor: number;
  cornersContra: number;
  faltasFavor: number;
  faltasContra: number;
  unresolvedConflictCount: number;
  estaSancionado?: boolean;
  partidosSancion?: number;
  motivoSancion?: string;
  esApercibido?: boolean;
}

export interface PlayerMinutesMatrixResult {
  teamName: string;
  temporadaOptions: string[];
  activeTemporada: string;
  matchDurationMinutes: number;
  columns: JornadaMatrixColumn[];
  allPlayedColumnsCount: number;
  unplayedMatchesCount: number;
  rows: PlayerMinutesMatrixRow[];
  unresolvedConflicts: MinutesConflictRecord[];
  allConflicts: MinutesConflictRecord[];
  hasAnyReliableRffmMinutes: boolean;
  summary: {
    playedMatchesCount: number;
    matchesWithMinutesCount: number;
    matchesMissingMinutesCount: number;
    rffmMinutesMatchesCount: number;
    manualMinutesMatchesCount: number;
    maxPossibleMinutes: number;
  };
}

function parseStrictGoal(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s || !/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 && n <= 99 ? n : null;
}

function normalizeTextTokens(raw?: string | null): string[] {
  return normalizeCompareStr(raw)
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function normalizeFechaToSortableIso(rawFecha?: string | null): string {
  const iso = normalizeRffmDateToIso(rawFecha);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  return '9999-99-99';
}

function isPendingOrFutureDate(rawFecha?: string | null, referenceDateIso?: string): boolean {
  const iso = normalizeFechaToSortableIso(rawFecha);
  if (iso === '9999-99-99') return true;
  if (!referenceDateIso) return false;
  return iso > referenceDateIso;
}

const RIVAL_STOP_WORDS = new Set([
  'CD',
  'AD',
  'CF',
  'SAD',
  'CP',
  'EF',
  'UD',
  'FC',
  'CDE',
  'SD',
  'ESC',
  'ESCUELA',
  'FUTBOL',
  'CLUB',
  'ATLETISMO',
  'SECCION',
  'DEPORTIVA',
  'ASOC',
  'ASOCIACION',
  'DE',
  'DEL',
  'LA',
  'EL',
  'LOS',
  'LAS',
  'FUNDACION',
  'Mª',
  'MA',
]);

function normalizeRivalKeyStr(raw?: string | null): string {
  return normalizeCompareStr(raw)
    .replace(/ª|º/g, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractRivalSignature(raw?: string | null): {
  tokens: string[];
  strongTokens: string[];
  suffixLetter: string;
} {
  const clean = normalizeRivalKeyStr(raw);
  const parts = clean.split(' ').filter(Boolean);
  let suffixLetter = '';
  if (parts.length > 1 && /^[A-F]$/.test(parts[parts.length - 1])) {
    suffixLetter = parts[parts.length - 1];
  }

  const meaningful = parts.filter((p) => {
    if (RIVAL_STOP_WORDS.has(p)) return false;
    if (/^[A-F]$/.test(p)) return false;
    return p.length >= 2;
  });

  return {
    tokens: meaningful,
    strongTokens: meaningful.filter((t) => t.length >= 4),
    suffixLetter,
  };
}

function buildRivalAliasLookup(rivals?: RivalTeam[] | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(rivals)) return map;
  for (const r of rivals) {
    if (!r) continue;
    const canonical = r.id || normalizeRivalKeyStr(r.name);
    if (!canonical) continue;
    for (const candidate of [r.name, r.shortName]) {
      const k1 = normalizeCompareStr(candidate);
      const k2 = normalizeRivalKeyStr(candidate);
      if (k1) map.set(k1, canonical);
      if (k2) map.set(k2, canonical);
    }
  }
  return map;
}

function doRivalsMatch(
  rivalA?: string | null,
  rivalB?: string | null,
  aliasLookup?: Map<string, string>,
  allowSingleStrongToken = false
): boolean {
  const normA = normalizeCompareStr(rivalA);
  const normB = normalizeCompareStr(rivalB);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const keyA = normalizeRivalKeyStr(rivalA);
  const keyB = normalizeRivalKeyStr(rivalB);
  if (keyA && keyB && keyA === keyB) return true;

  if (aliasLookup) {
    const idA = aliasLookup.get(normA) || aliasLookup.get(keyA);
    const idB = aliasLookup.get(normB) || aliasLookup.get(keyB);
    if (idA && idB && idA === idB) return true;
  }

  const sigA = extractRivalSignature(rivalA);
  const sigB = extractRivalSignature(rivalB);
  if (sigA.suffixLetter && sigB.suffixLetter && sigA.suffixLetter !== sigB.suffixLetter) {
    return false;
  }
  if (sigA.tokens.length === 0 || sigB.tokens.length === 0) return false;

  const setA = new Set(sigA.tokens);
  const setB = new Set(sigB.tokens);
  const sharedStrong = sigA.strongTokens.filter((t) => setB.has(t));
  if (sharedStrong.length === 0) return false;

  const aSubsetB = sigA.tokens.every((t) => setB.has(t));
  const bSubsetA = sigB.tokens.every((t) => setA.has(t));
  if (aSubsetB || bSubsetA) return true;
  if (sharedStrong.length >= 2) return true;

  if (allowSingleStrongToken && sharedStrong.length >= 1) {
    return true;
  }
  return false;
}

function diffIsoDays(isoA: string, isoB: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoA) || !/^\d{4}-\d{2}-\d{2}$/.test(isoB)) return null;
  const [y1, m1, d1] = isoA.split('-').map(Number);
  const [y2, m2, d2] = isoB.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round(Math.abs(t1 - t2) / 86_400_000);
}

function formatShortDateTag(fechaIso: string, rawFecha?: string | null): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(fechaIso) && fechaIso !== '9999-99-99') {
    const [, mm, dd] = fechaIso.split('-');
    return `${dd}/${mm}`;
  }
  const clean = String(rawFecha || '').trim();
  if (clean && clean.toLowerCase() !== 'pendiente') {
    return clean.slice(0, 10);
  }
  return '';
}

function parseManualMatchMinutesEntered(match: ClubMatchInput): boolean {
  const stats = match.estadisticas;
  if (!stats) return false;
  const arr = Array.isArray(stats.jugadoras_stats) ? stats.jugadoras_stats : [];
  if (arr.length === 0) return false;

  if (stats.minutos_control?.manualMinutesEnteredAtMs) return true;
  if (stats.has_live_stats) return true;
  return arr.some(
    (s: any) =>
      Number(s?.minutos || 0) > 0 ||
      Boolean(s?.titular) ||
      Boolean(s?.suplente) ||
      Number(s?.goles_metidos || 0) > 0 ||
      Number(s?.asistencias || 0) > 0
  );
}

function clampMinutesForDuration(rawMinutes: number, maxDuration: number): number {
  if (!Number.isFinite(rawMinutes) || rawMinutes <= 0) return 0;
  return Math.min(Math.round(rawMinutes), maxDuration);
}

function resolveTargetRivalInConfig(
  teamName: string,
  config?: TeamCompetitionConfig | null
): RivalTeam | null {
  if (!config || !Array.isArray(config.rivals)) return null;
  const byFlag = config.rivals.find((r) => r.isMyTeam);
  if (byFlag) return byFlag;

  if (isOfficialSeniorFemeninoScope(teamName, config)) {
    const byCode = config.rivals.find((r) => String(r.codequipo || '').trim() === '24214439');
    if (byCode) return byCode;
    const byName = config.rivals.find((r) => {
      const n = normalizeCompareStr(r.name);
      return n.includes('RAYO VALLECANO') && /\bB\b/.test(n);
    });
    if (byName) return byName;
  }
  return null;
}

/**
 * Resolves the RFFM TeamPlayerStatsCache (from IndexedDB/localStorage) for our club team
 * in the active competition configuration, falling back to loaded caches in memory.
 */
export function resolveTeamPlayerStatsCacheForClubTeam(
  teamName: string,
  config?: TeamCompetitionConfig | null
): TeamPlayerStatsCache | null {
  if (!config) return null;
  const duration = resolveCompetitionMatchDuration({
    matchDurationMinutes: config.matchDurationMinutes,
    categoryName: config.categoryName,
    teamName,
    competicionId: config.competicionId,
    temporadaId: config.temporadaId,
    temporada: config.temporada,
  });

  const targetRival = resolveTargetRivalInConfig(teamName, config);
  if (targetRival) {
    const scope = getScopeParamsForTeam(config, targetRival);
    const cache = loadTeamPlayerStatsCache(scope, targetRival.name, duration.totalMinutes);
    if (Object.keys(cache.actasByCodacta || {}).length > 0) {
      return cache;
    }
  }

  const compId = String(config.competicionId || '').trim();
  const grpId = String(config.grupoId || '').trim();
  if (compId && grpId) {
    const loaded = getAllLoadedPlayerStatsCaches();
    const candidates = loaded.filter(
      (c) =>
        String(c.competicionId || '').trim() === compId &&
        String(c.grupoId || '').trim() === grpId &&
        Object.keys(c.actasByCodacta || {}).length > 0
    );
    if (candidates.length === 1) {
      return candidates[0];
    }
    if (candidates.length > 1) {
      const targetNorm = normalizeCompareStr(targetRival?.name || teamName);
      const matched =
        candidates.find((c) => normalizeCompareStr(c.teamDisplayName) === targetNorm) ||
        candidates.find((c) => {
          const d = normalizeCompareStr(c.teamDisplayName);
          return d.includes('RAYO VALLECANO') && isOfficialSeniorFemeninoScope(teamName, config);
        });
      if (matched) return matched;
    }
  }

  return null;
}

function resolveMatchTemporada(
  match?: ClubMatchInput | null,
  config?: TeamCompetitionConfig | null
): string {
  const fromMatch = String(match?.estadisticas?.temporada || '').trim();
  if (fromMatch) return fromMatch;
  const fromConfig = String(config?.temporada || '').trim();
  if (fromConfig) return fromConfig;
  return '2026-2027';
}

function buildPlayerNameKey(nombre: string, apellidos: string): string {
  return normalizeCompareStr(`${nombre} ${apellidos}`);
}

/**
 * Matches a squad player against an RFFM acta extraction player accurately
 * without inventing false matches based solely on shirt numbers.
 */
function findMatchingRffmAppearance(
  player: {
    codjugador?: string;
    nombre: string;
    apellidos: string;
    dorsal?: string;
  },
  actaPlayers: PlayerMatchAppearance[]
): PlayerMatchAppearance | null {
  if (!Array.isArray(actaPlayers) || actaPlayers.length === 0) return null;

  const targetCod = String(player.codjugador || '').trim();
  if (targetCod) {
    const byCod = actaPlayers.find((ap) => String(ap.codjugador || '').trim() === targetCod);
    if (byCod) return byCod;
  }

  const pFull = normalizeCompareStr(`${player.nombre} ${player.apellidos}`);
  const pFirstTokens = normalizeTextTokens(player.nombre);
  const pLastTokens = normalizeTextTokens(player.apellidos);
  const pDorsal = String(player.dorsal || '').replace(/^0+/, '').trim();

  let bestMatch: PlayerMatchAppearance | null = null;
  let bestScore = 0;

  for (const ap of actaPlayers) {
    const formatted = formatOfficialPlayerName(ap.authorizedName || '');
    const apFull = normalizeCompareStr(formatted || ap.authorizedName || '');
    if (!apFull) continue;

    if (pFull && apFull === pFull) {
      return ap;
    }

    // Also compare "APELLIDOS, NOMBRE" raw order
    const apParts = String(ap.authorizedName || '').split(',');
    const apSurnameStr = apParts.length > 1 ? apParts[0] : apFull;
    const apFirstStr = apParts.length > 1 ? apParts.slice(1).join(' ') : apFull;
    const apFirstTokens = normalizeTextTokens(apFirstStr);
    const apLastTokens = normalizeTextTokens(apSurnameStr);
    const apAllTokens = new Set(normalizeTextTokens(apFull));

    let score = 0;
    const firstOverlap =
      pFirstTokens.length > 0 &&
      pFirstTokens.some((t) =>
        apParts.length > 1 ? apFirstTokens.includes(t) : apAllTokens.has(t)
      );
    const lastOverlapCount = pLastTokens.filter((t) =>
      apParts.length > 1 ? apLastTokens.includes(t) : apAllTokens.has(t)
    ).length;

    if (firstOverlap && lastOverlapCount > 0) {
      score += 50 + lastOverlapCount * 20;
    } else if (pLastTokens.length >= 2 && lastOverlapCount >= 2) {
      score += 45;
    } else if (firstOverlap && pLastTokens.length === 0) {
      const apDorsal = String(ap.dorsal || '').replace(/^0+/, '').trim();
      if (pDorsal && apDorsal && pDorsal === apDorsal) {
        score += 40;
      }
    }

    const apDorsal = String(ap.dorsal || '').replace(/^0+/, '').trim();
    if (score > 0 && pDorsal && apDorsal && pDorsal === apDorsal) {
      score += 10;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMatch = ap;
    }
  }

  return bestScore >= 40 ? bestMatch : null;
}

function findMatchingManualStat(
  player: {
    id: string;
    codjugador?: string;
    nombre: string;
    apellidos: string;
    dorsal?: string;
  },
  statsArr: any[]
): any | null {
  if (!Array.isArray(statsArr) || statsArr.length === 0) return null;

  const byId = statsArr.find((st) => st?.playerId && st.playerId === player.id);
  if (byId) return byId;

  const pNombre = normalizeCompareStr(player.nombre);
  const pApellidos = normalizeCompareStr(player.apellidos);
  const pFull = normalizeCompareStr(`${player.nombre} ${player.apellidos}`);

  for (const st of statsArr) {
    if (!st) continue;
    const sNombre = normalizeCompareStr(st.nombre);
    const sApellidos = normalizeCompareStr(st.apellidos);
    const sFull = normalizeCompareStr(`${st.nombre || ''} ${st.apellidos || ''}`);

    if (pFull && sFull && pFull === sFull) return st;
    if (pNombre && sNombre && pNombre === sNombre) {
      if (!pApellidos || !sApellidos || pApellidos === sApellidos) {
        return st;
      }
    }
  }

  return null;
}

function findMatchingActasSummaryEntry(
  player: { nombre: string; apellidos: string; dorsal?: string },
  actasDb?: TeamActasDatabase | null
): PlayerActaSummary | null {
  if (!actasDb?.playersSummary) return null;
  const list = Object.values(actasDb.playersSummary);
  if (list.length === 0) return null;

  const pFull = normalizeCompareStr(`${player.nombre} ${player.apellidos}`);
  const pFirst = normalizeCompareStr(player.nombre);
  const pLastTokens = normalizeTextTokens(player.apellidos);

  for (const s of list) {
    const cleanFull = normalizeCompareStr(s.nombreCompleto);
    const cleanShort = normalizeCompareStr(s.nombreCorto);
    if (pFull && (cleanFull.includes(pFull) || (cleanShort && pFull.includes(cleanShort)))) {
      return s;
    }
    if (pFirst.length >= 4 && cleanFull.includes(pFirst)) {
      if (pLastTokens.length === 0 || pLastTokens.some((t) => cleanFull.includes(t))) {
        return s;
      }
    }
  }

  if (player.dorsal) {
    const pDorsal = parseInt(player.dorsal, 10);
    if (!Number.isNaN(pDorsal)) {
      const byDorsal = list.find((s) => parseInt(s.dorsal, 10) === pDorsal);
      if (byDorsal) return byDorsal;
    }
  }

  return null;
}

function formatDisplayIdentity(nombre: string, apellidos: string, dorsal?: string): {
  fullName: string;
  displayName: string;
} {
  const cleanNombre = (nombre || '').trim();
  const cleanApellidos = (apellidos || '').trim();
  const dorsalPrefix = dorsal ? `#${dorsal} ` : '';
  const shortName = cleanApellidos ? `${cleanNombre} ${cleanApellidos.charAt(0)}.` : cleanNombre;
  return {
    fullName: `${cleanNombre} ${cleanApellidos}`.trim() || cleanNombre || 'Jugador',
    displayName: `${dorsalPrefix}${shortName || cleanNombre || 'Jugador'}`,
  };
}

function extractNameFromOfficialAuthorized(authorizedName: string): {
  nombre: string;
  apellidos: string;
} {
  const formatted = formatOfficialPlayerName(authorizedName);
  const parts = formatted.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return { nombre: parts[0] || authorizedName || 'Jugador', apellidos: '' };
  }
  return {
    nombre: parts[0],
    apellidos: parts.slice(1).join(' '),
  };
}

interface BaselineMatchEntry {
  jornada: number;
  codacta: string;
  rival: string;
  fecha: string;
  fechaIso: string;
}

interface UnifiedMatchCandidate {
  matchKey: string;
  matchId?: string;
  codacta?: string;
  clubMatch?: ClubMatchInput;
  rffmActa?: TeamActaPlayerExtraction;
  calMatch?: MatchActaRecord;
  baselineMatch?: BaselineMatchEntry;
}

/**
 * Single Source of Truth builder for player minutes across ALL jornadas and total season minutes.
 * Ensures exact equality: sum(jornadaMinutes) === player.totalMinutos.
 * Excludes unplayed/postponed/future matches without confirmed play.
 */
export function buildPlayerMinutesMatrix(params: {
  teamName: string;
  playersList: RosterPlayerInput[];
  matchesList: ClubMatchInput[];
  competitionConfig?: TeamCompetitionConfig | null;
  playerStatsCache?: TeamPlayerStatsCache | null;
  actasDb?: TeamActasDatabase | null;
  temporadaFilter?: string;
  jornadaRange?: { from?: number; to?: number } | null;
  specificJornadaKey?: string | null;
  /** Optional override date ISO YYYY-MM-DD used only for deterministic testing */
  todayIso?: string;
}): PlayerMinutesMatrixResult {
  const {
    teamName,
    playersList,
    matchesList,
    competitionConfig,
    playerStatsCache,
    actasDb,
    temporadaFilter = 'TODAS',
    jornadaRange = null,
    specificJornadaKey = null,
  } = params;

  const durationInfo = competitionConfig
    ? resolveCompetitionMatchDuration({
        matchDurationMinutes: competitionConfig.matchDurationMinutes,
        categoryName: competitionConfig.categoryName,
        teamName,
        competicionId: competitionConfig.competicionId,
        temporadaId: competitionConfig.temporadaId,
        temporada: competitionConfig.temporada,
      })
    : getCategoryMatchDuration(teamName);

  const matchDurationMinutes = durationInfo.totalMinutes;
  const targetRival = resolveTargetRivalInConfig(teamName, competitionConfig);
  const rivalAliasLookup = buildRivalAliasLookup(competitionConfig?.rivals);
  const defaultTemporada = String(competitionConfig?.temporada || '2026-2027').trim() || '2026-2027';

  // Build map of RFFM actas from IndexedDB cache
  const actasByCodacta = new Map<string, TeamActaPlayerExtraction>();
  const actasByJornada = new Map<number, TeamActaPlayerExtraction>();
  if (playerStatsCache?.actasByCodacta) {
    for (const acta of Object.values(playerStatsCache.actasByCodacta)) {
      if (!acta) continue;
      if (acta.codacta) actasByCodacta.set(String(acta.codacta).trim(), acta);
      if (acta.jornada > 0) actasByJornada.set(Number(acta.jornada), acta);
    }
  }

  // Build map of calendar matches involving our team (if configured)
  const calMatchesByCodacta = new Map<string, MatchActaRecord>();
  const calMatchesByJornada = new Map<number, MatchActaRecord>();
  if (Array.isArray(competitionConfig?.matches) && targetRival) {
    for (const cm of competitionConfig!.matches!) {
      if (!cm || !doesMatchBelongToTeam(cm, targetRival)) continue;
      const code = String(cm.codacta || '').trim();
      if (code) calMatchesByCodacta.set(code, cm);
      if (Number(cm.jornada) > 0) calMatchesByJornada.set(Number(cm.jornada), cm);
    }
  }

  // Build map of baseline/legacy actasDb matches (e.g., INFANTIL B J1..J5 baseline)
  const baselineByKey = new Map<string, BaselineMatchEntry>();
  const baselineByCodacta = new Map<string, BaselineMatchEntry>();
  const baselineByJornada = new Map<number, BaselineMatchEntry>();
  const registerBaseline = (entry: BaselineMatchEntry) => {
    const bKey = entry.codacta ? `c:${entry.codacta}` : `j:${entry.jornada}`;
    if (!baselineByKey.has(bKey)) {
      baselineByKey.set(bKey, entry);
    }
    if (entry.codacta && !baselineByCodacta.has(entry.codacta)) {
      baselineByCodacta.set(entry.codacta, entry);
    }
    if (entry.jornada > 0 && !baselineByJornada.has(entry.jornada)) {
      baselineByJornada.set(entry.jornada, entry);
    }
  };

  if (actasDb?.playersSummary) {
    for (const pSum of Object.values(actasDb.playersSummary)) {
      for (const mp of pSum.partidos || []) {
        const code = String(mp.codacta || '').trim();
        const j = Number(mp.jornada || 0);
        if (!code && j <= 0) continue;
        registerBaseline({
          jornada: j,
          codacta: code,
          rival: mp.rival || 'Rival',
          fecha: mp.fecha || '',
          fechaIso: normalizeFechaToSortableIso(mp.fecha),
        });
      }
    }
  }
  if (Array.isArray(actasDb?.actas)) {
    for (const da of actasDb!.actas) {
      const code = String(da.codacta || '').trim();
      const j = Number(da.jornada || 0);
      if (!code && j <= 0) continue;
      let rival = da.visitante || da.local || 'Rival';
      if (targetRival) {
        const isLocalTarget =
          doRivalsMatch(da.local, targetRival.name, rivalAliasLookup, true) ||
          doRivalsMatch(da.local, targetRival.shortName, rivalAliasLookup, true);
        rival = isLocalTarget ? da.visitante : da.local;
      }
      registerBaseline({
        jornada: j,
        codacta: code,
        rival,
        fecha: da.fecha || '',
        fechaIso: normalizeFechaToSortableIso(da.fecha),
      });
    }
  }

  // 1. Coalesce club matches + RFFM actas + calendar + baseline actas into unique match candidates
  const candidatesByKey = new Map<string, UnifiedMatchCandidate>();
  const keyByCodacta = new Map<string, string>();
  const keyByRffmJornada = new Map<number, string>();
  const keyByTempJornada = new Map<string, string>();

  const getCalRivalName = (cm: MatchActaRecord): string => {
    if (targetRival) {
      const isLocalTarget =
        doRivalsMatch(cm.local, targetRival.name, rivalAliasLookup, true) ||
        doRivalsMatch(cm.local, targetRival.shortName, rivalAliasLookup, true) ||
        (cm.codEquipoLocal && targetRival.codequipo && String(cm.codEquipoLocal) === String(targetRival.codequipo));
      return isLocalTarget ? cm.visitante : cm.local;
    }
    return cm.visitante || cm.local || 'Rival';
  };

  // Helper to resolve an official round / codacta for manual Liga clubMatches that lack rffm_meta
  const resolveOfficialLinkForManualLigaMatch = (
    m: ClubMatchInput
  ): { codacta: string; jornada: number } => {
    const mIso = normalizeFechaToSortableIso(m.fecha);
    const pool: Array<{ codacta: string; jornada: number; fechaIso: string; rival: string }> = [];

    for (const acta of actasByCodacta.values()) {
      pool.push({
        codacta: String(acta.codacta || '').trim(),
        jornada: Number(acta.jornada || 0),
        fechaIso: normalizeFechaToSortableIso(acta.fecha),
        rival: acta.rivalTeamNameInActa || acta.visitante || acta.local || '',
      });
    }
    for (const cm of [...calMatchesByCodacta.values(), ...calMatchesByJornada.values()]) {
      pool.push({
        codacta: String(cm.codacta || '').trim(),
        jornada: Number(cm.jornada || 0),
        fechaIso: normalizeFechaToSortableIso(cm.fecha),
        rival: getCalRivalName(cm),
      });
    }
    for (const base of baselineByKey.values()) {
      pool.push({
        codacta: base.codacta,
        jornada: base.jornada,
        fechaIso: base.fechaIso,
        rival: base.rival,
      });
    }

    const isUnbound = (item: { codacta: string; jornada: number }) =>
      (!item.codacta || !keyByCodacta.has(item.codacta)) &&
      (item.jornada <= 0 || !keyByRffmJornada.has(item.jornada));

    // Pass 1: exact same valid date + rival match
    if (mIso !== '9999-99-99') {
      for (const item of pool) {
        if (!isUnbound(item) || item.fechaIso !== mIso) continue;
        if (doRivalsMatch(m.rival, item.rival, rivalAliasLookup, true)) {
          return { codacta: item.codacta, jornada: item.jornada };
        }
      }
    }

    // Pass 2: rival matches cleanly + date difference <= 4 days
    for (const item of pool) {
      if (!isUnbound(item)) continue;
      if (!doRivalsMatch(m.rival, item.rival, rivalAliasLookup, false)) continue;
      if (mIso === '9999-99-99' || item.fechaIso === '9999-99-99') {
        return { codacta: item.codacta, jornada: item.jornada };
      }
      const diff = diffIsoDays(mIso, item.fechaIso);
      if (diff !== null && diff <= 4) {
        return { codacta: item.codacta, jornada: item.jornada };
      }
    }

    return { codacta: '', jornada: 0 };
  };

  const sortedClubMatches = [...(matchesList || [])].sort((a, b) => {
    const jA = Number(a.estadisticas?.rffm_meta?.jornada || 0);
    const jB = Number(b.estadisticas?.rffm_meta?.jornada || 0);
    if (jA && jB && jA !== jB) return jA - jB;
    return normalizeFechaToSortableIso(a.fecha).localeCompare(normalizeFechaToSortableIso(b.fecha));
  });

  for (const m of sortedClubMatches) {
    if (!m) continue;
    const isLigaMatch = !m.competicion || m.competicion === 'Liga';
    const rffmMeta = m.estadisticas?.rffm_meta;
    let rawCodacta = String(rffmMeta?.codacta || '').trim();
    let rffmJornada = Number(rffmMeta?.jornada || 0);

    if (isLigaMatch && !rawCodacta && rffmJornada <= 0) {
      const inferred = resolveOfficialLinkForManualLigaMatch(m);
      if (inferred.codacta) rawCodacta = inferred.codacta;
      if (inferred.jornada > 0) rffmJornada = inferred.jornada;
    }

    const matchedActa =
      (rawCodacta && actasByCodacta.get(rawCodacta)) ||
      (rffmJornada > 0 && isLigaMatch ? actasByJornada.get(rffmJornada) : undefined);

    const effectiveCodacta = rawCodacta || matchedActa?.codacta || '';
    const effectiveJornada = rffmJornada > 0 ? rffmJornada : Number(matchedActa?.jornada || 0);

    const matchedCal =
      (effectiveCodacta && calMatchesByCodacta.get(effectiveCodacta)) ||
      (effectiveJornada > 0 && isLigaMatch ? calMatchesByJornada.get(effectiveJornada) : undefined);

    const matchedBaseline =
      (effectiveCodacta && baselineByCodacta.get(effectiveCodacta)) ||
      (effectiveJornada > 0 && isLigaMatch ? baselineByJornada.get(effectiveJornada) : undefined);

    const finalCodacta = effectiveCodacta || matchedBaseline?.codacta || '';
    const finalJornada =
      effectiveJornada || Number(matchedCal?.jornada || matchedBaseline?.jornada || 0);
    const matchTemporada = resolveMatchTemporada(m, competitionConfig);
    const tempJornadaKey =
      isLigaMatch && finalJornada > 0 ? `${matchTemporada}::j${finalJornada}` : '';

    // Coalesce if another clubMatch or source already registered this exact League round / codacta
    const existingKey =
      (finalCodacta && keyByCodacta.get(finalCodacta)) ||
      (tempJornadaKey && keyByTempJornada.get(tempJornadaKey)) ||
      undefined;

    if (existingKey && candidatesByKey.has(existingKey)) {
      const existing = candidatesByKey.get(existingKey)!;
      const existingManual = Boolean(existing.clubMatch && parseManualMatchMinutesEntered(existing.clubMatch));
      const incomingManual = parseManualMatchMinutesEntered(m);
      if (!existing.clubMatch || (incomingManual && !existingManual)) {
        existing.clubMatch = m;
        if (m.id) existing.matchId = m.id;
      }
      if (!existing.rffmActa && matchedActa) existing.rffmActa = matchedActa;
      if (!existing.calMatch && matchedCal) existing.calMatch = matchedCal;
      if (!existing.baselineMatch && matchedBaseline) existing.baselineMatch = matchedBaseline;
      if (finalCodacta) keyByCodacta.set(finalCodacta, existingKey);
      if (finalJornada > 0 && isLigaMatch) keyByRffmJornada.set(finalJornada, existingKey);
      if (tempJornadaKey) keyByTempJornada.set(tempJornadaKey, existingKey);
      continue;
    }

    const key =
      (m.id ? `club:${m.id}` : '') ||
      (finalCodacta ? `acta:${finalCodacta}` : `j:${finalJornada}:${m.fecha}:${m.rival}`);

    candidatesByKey.set(key, {
      matchKey: key,
      matchId: m.id,
      codacta: finalCodacta || undefined,
      clubMatch: m,
      rffmActa: matchedActa,
      calMatch: matchedCal,
      baselineMatch: matchedBaseline,
    });
    if (finalCodacta) keyByCodacta.set(finalCodacta, key);
    if (finalJornada > 0 && isLigaMatch) {
      keyByRffmJornada.set(finalJornada, key);
    }
    if (tempJornadaKey) {
      keyByTempJornada.set(tempJornadaKey, key);
    }
  }

  // Add RFFM actas that are NOT yet represented in clubMatches (e.g. Senior Femenino J1..J14 or pure RFFM teams)
  for (const acta of actasByCodacta.values()) {
    const code = String(acta.codacta || '').trim();
    if (code && keyByCodacta.has(code)) continue;
    if (acta.jornada > 0 && keyByRffmJornada.has(acta.jornada)) continue;

    const key = code ? `acta:${code}` : `rffm-j${acta.jornada}`;
    const calMatch =
      (code && calMatchesByCodacta.get(code)) ||
      (acta.jornada > 0 ? calMatchesByJornada.get(acta.jornada) : undefined);
    const baseMatch =
      (code && baselineByCodacta.get(code)) ||
      (acta.jornada > 0 ? baselineByJornada.get(acta.jornada) : undefined);

    candidatesByKey.set(key, {
      matchKey: key,
      codacta: code || undefined,
      rffmActa: acta,
      calMatch,
      baselineMatch: baseMatch,
    });
    if (code) keyByCodacta.set(code, key);
    if (acta.jornada > 0) keyByRffmJornada.set(acta.jornada, key);
  }

  // Add baseline/legacy actasDb per-jornada matches if not already present (preserves INFANTIL B J1..J5 baseline!)
  for (const base of baselineByKey.values()) {
    const code = base.codacta;
    const j = base.jornada;
    if ((code && keyByCodacta.has(code)) || (j > 0 && keyByRffmJornada.has(j))) continue;
    const key = code ? `baseline:${code}` : `baseline-j${j}`;
    if (!candidatesByKey.has(key)) {
      candidatesByKey.set(key, {
        matchKey: key,
        codacta: code || undefined,
        calMatch: (code && calMatchesByCodacta.get(code)) || (j > 0 ? calMatchesByJornada.get(j) : undefined),
        baselineMatch: base,
      });
      if (code) keyByCodacta.set(code, key);
      if (j > 0) keyByRffmJornada.set(j, key);
    }
  }

  // Also check calendar played matches that might have scores but no clubMatch/acta yet
  for (const cm of [...calMatchesByCodacta.values(), ...calMatchesByJornada.values()]) {
    const code = String(cm.codacta || '').trim();
    const j = Number(cm.jornada || 0);
    if ((code && keyByCodacta.has(code)) || (j > 0 && keyByRffmJornada.has(j))) {
      continue;
    }
    const hasScore = parseStrictGoal(cm.golesLocal) !== null && parseStrictGoal(cm.golesVisitante) !== null;
    if (!cm.disputado && !hasScore) continue;
    const key = code ? `cal:${code}` : `cal-j${j}`;
    if (!candidatesByKey.has(key)) {
      candidatesByKey.set(key, {
        matchKey: key,
        codacta: code || undefined,
        calMatch: cm,
      });
      if (code) keyByCodacta.set(code, key);
      if (j > 0) keyByRffmJornada.set(j, key);
    }
  }

  // Collect all distinct seasons present
  const temporadasSet = new Set<string>([defaultTemporada]);
  for (const c of candidatesByKey.values()) {
    temporadasSet.add(resolveMatchTemporada(c.clubMatch, competitionConfig));
  }
  const temporadaOptions = Array.from(temporadasSet).sort((a, b) => b.localeCompare(a));

  // 2. Evaluate played status, filter by temporada, and sort chronologically
  let unplayedMatchesCount = 0;
  const preliminaryColumns: Array<{
    candidate: UnifiedMatchCandidate;
    jornadaNumber: number;
    hasOfficialJornada: boolean;
    appJornada?: number;
    fecha: string;
    fechaIso: string;
    rival: string;
    tipo: 'Local' | 'Visitante';
    competicion: string;
    temporada: string;
    marcador?: string;
    hasReliableRffmMinutes: boolean;
    hasManualStats: boolean;
    hasBaselineMinutes: boolean;
    timelineRank: number;
  }> = [];

  for (const cand of candidatesByKey.values()) {
    const temporada = resolveMatchTemporada(cand.clubMatch, competitionConfig);
    if (temporadaFilter !== 'TODAS' && temporada !== temporadaFilter) {
      continue;
    }

    const cm = cand.clubMatch;
    const acta = cand.rffmActa;
    const cal = cand.calMatch;
    const base = cand.baselineMatch;

    const fecha = cm?.fecha || acta?.fecha || cal?.fecha || base?.fecha || 'Pendiente';
    const fechaIso = normalizeFechaToSortableIso(fecha);
    const hasManualStats = Boolean(cm && parseManualMatchMinutesEntered(cm));

    const cmGf = parseStrictGoal(cm?.goles_favor);
    const cmGc = parseStrictGoal(cm?.goles_contra);
    const calGl = parseStrictGoal(cal?.golesLocal);
    const calGv = parseStrictGoal(cal?.golesVisitante);
    const actaGl = acta ? parseStrictGoal(acta.golesLocal) : null;
    const actaGv = acta ? parseStrictGoal(acta.golesVisitante) : null;

    const hasOfficialResult =
      (cmGf !== null && cmGc !== null) ||
      (calGl !== null && calGv !== null) ||
      (actaGl !== null && actaGv !== null);

    const hasReliableRffmMinutes = Boolean(
      acta &&
        acta.teamIntegrityStatus === 'completo' &&
        acta.players.some((p) => p.minutosJugados !== null)
    );

    const hasBaselineMinutes = Boolean(
      base &&
        actasDb?.playersSummary &&
        Object.values(actasDb.playersSummary).some((ps) =>
          (ps.partidos || []).some(
            (mp) =>
              ((base.codacta && mp.codacta === base.codacta) || mp.jornada === base.jornada) &&
              (mp.minutos > 0 || mp.titular)
          )
        )
    );

    // Postponed/pending check:
    // If explicitly Programado with no score, no manual stats, no RFFM acta, and no baseline -> unplayed!
    // If fecha === 'Pendiente' and no manual stats / no reliable acta / no baseline -> postponed/unplayed!
    const isMarkedFinalized = cm?.estado === 'Finalizado' || Boolean(cal?.disputado) || Boolean(acta) || Boolean(base);
    const isExplicitlyUnplayed =
      (!isMarkedFinalized && !hasManualStats && !hasOfficialResult) ||
      (fechaIso === '9999-99-99' && !hasManualStats && !hasReliableRffmMinutes && !hasBaselineMinutes) ||
      (params.todayIso &&
        isPendingOrFutureDate(fecha, params.todayIso) &&
        !isMarkedFinalized &&
        !hasManualStats &&
        !hasOfficialResult);

    if (isExplicitlyUnplayed) {
      unplayedMatchesCount += 1;
      continue;
    }

    const competicion = cm?.competicion || 'Liga';
    const isLeagueComp = competicion === 'Liga';
    const meta = cm?.estadisticas?.rffm_meta;
    const officialJornada = Number(meta?.jornada || acta?.jornada || cal?.jornada || base?.jornada || 0);
    const hasOfficialJornada = officialJornada > 0 && isLeagueComp;
    const computedAppJornada =
      hasOfficialJornada
        ? meta?.appJornada ??
          (meta?.source === 'rffm_calendar'
            ? resolveAppDisplayJornada(officialJornada, {
                teamName,
                temporadaId: meta?.temporadaId || competitionConfig?.temporadaId,
                competicionId: meta?.competicionId || competitionConfig?.competicionId,
                grupoId: meta?.grupoId || competitionConfig?.grupoId,
              }) ?? undefined
            : undefined)
        : undefined;

    const tipo: 'Local' | 'Visitante' =
      cm?.tipo === 'Visitante'
        ? 'Visitante'
        : cm?.tipo === 'Local'
          ? 'Local'
          : acta?.targetTeamSide === 'visitante'
            ? 'Visitante'
            : 'Local';

    const rival =
      cm?.rival ||
      acta?.rivalTeamNameInActa ||
      (cal ? getCalRivalName(cal) : undefined) ||
      base?.rival ||
      'Rival';

    let marcador: string | undefined;
    if (cmGf !== null && cmGc !== null) {
      marcador = tipo === 'Local' ? `${cmGf}-${cmGc}` : `${cmGc}-${cmGf}`;
    } else if (actaGl !== null && actaGv !== null) {
      marcador = `${actaGl}-${actaGv}`;
    } else if (calGl !== null && calGv !== null) {
      marcador = `${calGl}-${calGv}`;
    }

    preliminaryColumns.push({
      candidate: cand,
      jornadaNumber: hasOfficialJornada ? officialJornada : 0,
      hasOfficialJornada,
      appJornada: computedAppJornada,
      fecha,
      fechaIso,
      rival,
      tipo,
      competicion,
      temporada,
      marcador,
      hasReliableRffmMinutes,
      hasManualStats,
      hasBaselineMinutes,
      timelineRank: 0,
    });
  }

  // Strictly transitive chronological sort:
  // 1) Order all official League rounds chronologically by (jornadaNumber ASC, fechaIso ASC)
  // 2) Interleave non-jornada matches (Amistoso, Copa, unlinked Liga) strictly by date relative to official rounds
  const officialAnchorItems = preliminaryColumns
    .filter((item) => item.hasOfficialJornada)
    .sort((a, b) => {
      if (a.jornadaNumber !== b.jornadaNumber) return a.jornadaNumber - b.jornadaNumber;
      if (a.fechaIso !== b.fechaIso) return a.fechaIso.localeCompare(b.fechaIso);
      return a.rival.localeCompare(b.rival, 'es');
    });

  officialAnchorItems.forEach((item, idx) => {
    item.timelineRank = (idx + 1) * 1000;
  });

  const datedOfficialAnchors = officialAnchorItems.filter((item) => item.fechaIso !== '9999-99-99');
  for (const item of preliminaryColumns) {
    if (item.hasOfficialJornada) continue;
    if (item.fechaIso === '9999-99-99') {
      item.timelineRank = 999_999_000;
      continue;
    }
    let anchorRank = 100;
    for (const anchor of datedOfficialAnchors) {
      if (anchor.fechaIso <= item.fechaIso) {
        anchorRank = anchor.timelineRank + 100;
      } else {
        break;
      }
    }
    item.timelineRank = anchorRank;
  }

  preliminaryColumns.sort((a, b) => {
    if (a.timelineRank !== b.timelineRank) return a.timelineRank - b.timelineRank;
    if (a.fechaIso !== b.fechaIso) return a.fechaIso.localeCompare(b.fechaIso);
    return a.rival.localeCompare(b.rival, 'es');
  });

  // Assign display labels & detect Senior Femenino dual numbering cleanly (NEVER use internal P{orderIndex} labels!)
  const hasAppJornadaOverlap = preliminaryColumns.some(
    (c, idx) =>
      c.hasOfficialJornada &&
      c.appJornada &&
      preliminaryColumns.some(
        (other, jIdx) =>
          jIdx !== idx &&
          other.hasOfficialJornada &&
          !other.appJornada &&
          other.jornadaNumber === c.appJornada
      )
  );

  const allColumns: JornadaMatrixColumn[] = preliminaryColumns.map((item, idx) => {
    const orderIndex = idx + 1;
    let shortLabel: string;
    let subLabel: string | undefined;

    if (item.hasOfficialJornada) {
      if (item.appJornada && item.jornadaNumber && item.appJornada !== item.jornadaNumber) {
        shortLabel = hasAppJornadaOverlap ? `App J${item.appJornada}` : `J${item.appJornada}`;
        subLabel = `RFFM J${item.jornadaNumber}`;
      } else {
        shortLabel = `J${item.jornadaNumber}`;
      }
    } else if (item.competicion === 'Amistoso') {
      shortLabel = 'Amist.';
      subLabel = formatShortDateTag(item.fechaIso, item.fecha) || 'Amistoso';
    } else if (item.competicion === 'Copa') {
      const copaRound = Number(
        item.candidate.clubMatch?.estadisticas?.rffm_meta?.jornada ||
          item.candidate.calMatch?.jornada ||
          0
      );
      shortLabel = copaRound > 0 ? `Copa J${copaRound}` : 'Copa';
      subLabel = formatShortDateTag(item.fechaIso, item.fecha) || 'Copa';
    } else if (item.competicion && item.competicion !== 'Liga') {
      shortLabel =
        item.competicion.length > 8 ? `${item.competicion.slice(0, 7)}.` : item.competicion;
      subLabel = formatShortDateTag(item.fechaIso, item.fecha) || item.competicion;
    } else {
      shortLabel = 'Sin J.';
      subLabel = formatShortDateTag(item.fechaIso, item.fecha) || 'Sin acta';
    }

    const hasMinutesData = item.hasManualStats || item.hasReliableRffmMinutes || item.hasBaselineMinutes;
    const primaryOrigin: MinutesOrigin = item.hasManualStats
      ? 'manual'
      : item.hasReliableRffmMinutes
        ? 'rffm'
        : item.hasBaselineMinutes
          ? 'acta_baseline'
          : 'none';

    return {
      matchKey: item.candidate.matchKey,
      matchId: item.candidate.matchId,
      codacta: item.candidate.codacta,
      orderIndex,
      jornadaNumber: item.hasOfficialJornada ? item.jornadaNumber : 0,
      hasOfficialJornada: item.hasOfficialJornada,
      appJornada: item.appJornada,
      shortLabel,
      subLabel,
      fecha: item.fecha,
      fechaIso: item.fechaIso,
      rival: item.rival,
      tipo: item.tipo,
      competicion: item.competicion,
      temporada: item.temporada,
      marcador: item.marcador,
      isPlayed: true,
      hasMinutesData,
      hasReliableRffmMinutes: item.hasReliableRffmMinutes,
      hasManualStats: item.hasManualStats,
      primaryOrigin,
      matchDurationMinutes,
      clubMatch: item.candidate.clubMatch,
    };
  });

  // Apply jornada filters if active (using orderIndex / jornadaNumber)
  let columns = allColumns;
  if (specificJornadaKey && specificJornadaKey !== 'TODAS') {
    columns = allColumns.filter((c) => c.matchKey === specificJornadaKey);
  } else if (jornadaRange) {
    const from = jornadaRange.from ?? 1;
    const to = jornadaRange.to ?? Number.MAX_SAFE_INTEGER;
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    columns = allColumns.filter((c) => c.orderIndex >= low && c.orderIndex <= high);
  }

  // 3. Build complete player list (Roster + Manual match stats + RFFM actas + actasDb baseline)
  interface PlayerSeed {
    playerId: string;
    codjugador?: string;
    nombre: string;
    apellidos: string;
    dorsal: string;
    posicion: string;
    foto_url?: string;
    inRoster: boolean;
  }

  const playerSeeds: PlayerSeed[] = [];
  const registerSeed = (seed: PlayerSeed) => {
    playerSeeds.push(seed);
  };

  for (const p of playersList || []) {
    if (!p) continue;
    registerSeed({
      playerId: p.id,
      codjugador: p.codjugador,
      nombre: p.nombre || 'Jugador',
      apellidos: p.apellidos || '',
      dorsal: String(p.dorsal || '').trim(),
      posicion: p.posicion || 'Campo',
      foto_url: p.foto_url,
      inRoster: true,
    });
  }

  // Add players appearing in manual jugadoras_stats who aren't in roster
  for (const col of allColumns) {
    const statsArr = col.clubMatch?.estadisticas?.jugadoras_stats;
    if (!Array.isArray(statsArr)) continue;
    for (const st of statsArr) {
      if (!st) continue;
      const existing = findMatchingManualStat(
        {
          id: st.playerId,
          nombre: st.nombre || '',
          apellidos: st.apellidos || '',
          dorsal: st.dorsal,
        },
        playerSeeds.map((ps) => ({
          playerId: ps.playerId,
          nombre: ps.nombre,
          apellidos: ps.apellidos,
          dorsal: ps.dorsal,
        }))
      );
      if (!existing && (st.nombre || st.playerId)) {
        registerSeed({
          playerId: st.playerId || `manual-${buildPlayerNameKey(st.nombre || '', st.apellidos || '')}`,
          nombre: st.nombre || 'Jugador',
          apellidos: st.apellidos || '',
          dorsal: String(st.dorsal || '').trim(),
          posicion: st.posicion || 'Campo',
          inRoster: false,
        });
      }
    }
  }

  // Add players appearing in RFFM actas who aren't matched yet
  for (const col of allColumns) {
    const cand = candidatesByKey.get(col.matchKey);
    const acta = cand?.rffmActa;
    if (!acta) continue;
    for (const ap of acta.players) {
      const matched = playerSeeds.some((ps) => findMatchingRffmAppearance(ps, [ap]) !== null);
      if (!matched) {
        const extracted = extractNameFromOfficialAuthorized(ap.authorizedName || ap.initials || ap.codjugador);
        registerSeed({
          playerId: ap.codjugador ? `rffm-${ap.codjugador}` : `rffm-${ap.playerKey}`,
          codjugador: ap.codjugador || undefined,
          nombre: extracted.nombre,
          apellidos: extracted.apellidos,
          dorsal: String(ap.dorsal || '').trim(),
          posicion: ap.esPortera ? 'PORTERO' : 'Campo',
          inRoster: false,
        });
      }
    }
  }

  // Add players from legacy/baseline actasDb.playersSummary if missing
  if (actasDb?.playersSummary) {
    for (const ap of Object.values(actasDb.playersSummary)) {
      const matched = playerSeeds.some((ps) =>
        Boolean(findMatchingActasSummaryEntry(ps, { ...actasDb, playersSummary: { k: ap } }))
      );
      if (!matched) {
        const parts = (ap.nombreCompleto || '').split(',');
        const apellidos = parts.length > 1 ? parts[0].trim() : '';
        const nombre = parts.length > 1 ? parts[1].trim() : ap.nombreCorto || ap.nombreCompleto;
        registerSeed({
          playerId: `acta-${ap.dorsal || ap.nombreCompleto}`,
          nombre,
          apellidos,
          dorsal: String(ap.dorsal || '').trim(),
          posicion: 'Campo',
          inRoster: false,
        });
      }
    }
  }

  // 4. Populate per-jornada cells & totals from the exact same cell calculation (Single Source of Truth)
  const unresolvedConflicts: MinutesConflictRecord[] = [];
  const allConflicts: MinutesConflictRecord[] = [];

  const rows: PlayerMinutesMatrixRow[] = playerSeeds.map((seed) => {
    const { fullName, displayName } = formatDisplayIdentity(seed.nombre, seed.apellidos, seed.dorsal);
    const actaSummary = findMatchingActasSummaryEntry(seed, actasDb);

    const cellsByMatchKey: Record<string, PlayerJornadaCell> = {};
    let totalMinutos = 0;
    let partidosDisputados = 0;
    let titularidades = 0;
    let partidosConDatos = 0;
    let goles = 0;
    let asistencias = 0;
    let golesEncajados = 0;
    let recuperaciones = 0;
    let perdidas = 0;
    let amarillas = 0;
    let rojas = 0;
    let cornersFavor = 0;
    let cornersContra = 0;
    let faltasFavor = 0;
    let faltasContra = 0;
    let unresolvedConflictCount = 0;

    for (const col of columns) {
      const cand = candidatesByKey.get(col.matchKey);
      const clubMatch = cand?.clubMatch;
      const rffmActa = cand?.rffmActa;
      const manualStatsArr = Array.isArray(clubMatch?.estadisticas?.jugadoras_stats)
        ? clubMatch!.estadisticas!.jugadoras_stats!
        : [];
      const manualStat = findMatchingManualStat(
        {
          id: seed.playerId,
          codjugador: seed.codjugador,
          nombre: seed.nombre,
          apellidos: seed.apellidos,
          dorsal: seed.dorsal,
        },
        manualStatsArr
      );

      const rffmApp = rffmActa
        ? findMatchingRffmAppearance(
            {
              codjugador: seed.codjugador,
              nombre: seed.nombre,
              apellidos: seed.apellidos,
              dorsal: seed.dorsal,
            },
            rffmActa.players
          )
        : null;

      const baselineMatchEntry = actaSummary?.partidos?.find(
        (mp) =>
          (col.codacta && mp.codacta === col.codacta) ||
          (col.jornadaNumber > 0 && mp.jornada === col.jornadaNumber)
      );

      // Compute manual minutes (clamped safely to official category match duration)
      const hasManualDataForMatch = col.hasManualStats;
      let manualMin: number | undefined;
      if (hasManualDataForMatch) {
        if (manualStat) {
          let raw = Number(manualStat.minutos || 0);
          if (raw > matchDurationMinutes) raw = matchDurationMinutes;
          else if (
            manualStat.titular &&
            !manualStat.suplente &&
            (raw === 80 || raw === 90) &&
            matchDurationMinutes < raw
          ) {
            raw = matchDurationMinutes;
          }
          manualMin = clampMinutesForDuration(raw, matchDurationMinutes);
        } else {
          manualMin = 0;
        }
      }

      // Compute reliable RFFM minutes (only when acta integrity is 'completo')
      const hasReliableRffmForMatch = Boolean(
        rffmActa && rffmActa.teamIntegrityStatus === 'completo'
      );
      let rffmMin: number | undefined;
      if (hasReliableRffmForMatch) {
        if (rffmApp && rffmApp.minutosJugados !== null) {
          rffmMin = clampMinutesForDuration(rffmApp.minutosJugados, matchDurationMinutes);
        } else if (rffmActa && rffmActa.players.some((p) => p.minutosJugados !== null)) {
          rffmMin = 0;
        }
      }

      // Compute baseline minutes (e.g. INFANTIL B J1..J5 when no manual record overrides it)
      const baselineMin =
        !hasManualDataForMatch && !hasReliableRffmForMatch && col.primaryOrigin === 'acta_baseline'
          ? baselineMatchEntry
            ? clampMinutesForDuration(baselineMatchEntry.minutos || 0, matchDurationMinutes)
            : 0
          : undefined;

      // Conflict detection & resolution (NEVER silently overwrite manual data with RFFM)
      const resolution = clubMatch?.estadisticas?.minutos_control?.resolutions?.[seed.playerId];
      let effectiveMinutes: number | null = null;
      let origen: MinutesOrigin = 'none';
      let hasUnresolvedConflict = false;
      let conflictRecord: MinutesConflictRecord | undefined;

      if (manualMin !== undefined && rffmMin !== undefined) {
        if (manualMin !== rffmMin) {
          const isSameRffmSnapshot =
            resolution && resolution.rffmMinutesAtResolution === rffmMin;

          if (isSameRffmSnapshot && resolution.choice === 'use_rffm') {
            effectiveMinutes = rffmMin;
            origen = 'rffm';
          } else if (isSameRffmSnapshot && resolution.choice === 'keep_manual') {
            effectiveMinutes = manualMin;
            origen = 'manual';
          } else {
            // Unresolved discrepancy: preserve manual minutes safely and expose conflict
            effectiveMinutes = manualMin;
            origen = 'manual';
            hasUnresolvedConflict = true;
          }

          conflictRecord = {
            matchKey: col.matchKey,
            matchId: col.matchId,
            codacta: col.codacta,
            jornadaLabel: col.subLabel ? `${col.shortLabel} (${col.subLabel})` : col.shortLabel,
            rival: col.rival,
            fecha: col.fecha,
            playerId: seed.playerId,
            playerName: fullName,
            dorsal: seed.dorsal,
            manualMinutes: manualMin,
            rffmMinutes: rffmMin,
            resolvedChoice: isSameRffmSnapshot ? resolution?.choice : undefined,
            resolvedRffmMinutes: isSameRffmSnapshot ? resolution?.rffmMinutesAtResolution : undefined,
          };
          allConflicts.push(conflictRecord);
          if (hasUnresolvedConflict) {
            unresolvedConflicts.push(conflictRecord);
            unresolvedConflictCount += 1;
          }
        } else {
          effectiveMinutes = manualMin;
          origen = 'manual';
        }
      } else if (manualMin !== undefined) {
        effectiveMinutes = manualMin;
        origen = 'manual';
      } else if (rffmMin !== undefined) {
        effectiveMinutes = rffmMin;
        origen = 'rffm';
      } else if (baselineMin !== undefined) {
        effectiveMinutes = baselineMin;
        origen = 'acta_baseline';
      }

      // Participation & secondary stats for this cell
      const isTitular = Boolean(
        manualStat?.titular || rffmApp?.titular || baselineMatchEntry?.titular
      );
      const isSuplente = Boolean(
        manualStat?.suplente || rffmApp?.suplente || (baselineMatchEntry && !baselineMatchEntry.titular)
      );
      const isConvocado = Boolean(
        manualStat || rffmApp || baselineMatchEntry || (clubMatch?.convocatoria || []).includes(seed.playerId)
      );
      const participo = Boolean(
        (effectiveMinutes !== null && effectiveMinutes > 0) ||
          manualStat?.titular ||
          manualStat?.suplente ||
          rffmApp?.partidoDisputado ||
          baselineMatchEntry
      );

      const cellGoles = Math.max(
        Number(manualStat?.goles_metidos || 0),
        Number(rffmApp?.goles || 0),
        Number(baselineMatchEntry?.goles || 0)
      );
      const cellAsistencias = Number(manualStat?.asistencias || 0);
      const cellGolesEncajados = Number(manualStat?.goles_encajados || 0);
      const cellRecuperaciones = Number(manualStat?.recuperaciones_balon || 0);
      const cellPerdidas = Number(manualStat?.perdidas_balon || 0);
      const cellAmarillas = Math.max(
        Number(manualStat?.tarjetas_amarillas || 0),
        Number(rffmApp?.tarjetasAmarillas || 0),
        Number(baselineMatchEntry?.amarillas || 0)
      );
      const cellRojas = Math.max(
        Number(manualStat?.tarjetas_rojas || 0),
        Number((rffmApp?.tarjetasRojas || 0) + (rffmApp?.doblesAmarillas || 0)),
        Number(baselineMatchEntry?.rojas || 0)
      );

      if (effectiveMinutes !== null) {
        totalMinutos += effectiveMinutes;
        partidosConDatos += 1;
      }
      if (participo) partidosDisputados += 1;
      if (isTitular) titularidades += 1;

      goles += cellGoles;
      asistencias += cellAsistencias;
      golesEncajados += cellGolesEncajados;
      recuperaciones += cellRecuperaciones;
      perdidas += cellPerdidas;
      amarillas += cellAmarillas;
      rojas += cellRojas;
      cornersFavor += Number(manualStat?.corners_favor || 0);
      cornersContra += Number(manualStat?.corners_contra || 0);
      faltasFavor += Number(manualStat?.faltas_favor || 0);
      faltasContra += Number(manualStat?.faltas_contra || 0);

      cellsByMatchKey[col.matchKey] = {
        matchKey: col.matchKey,
        minutos: effectiveMinutes,
        participo,
        titular: isTitular,
        suplente: isSuplente,
        convocado: isConvocado,
        goles: cellGoles,
        asistencias: cellAsistencias,
        amarillas: cellAmarillas,
        rojas: cellRojas,
        origen,
        manualMinutes: manualMin,
        rffmMinutes: rffmMin,
        hasUnresolvedConflict,
        conflict: conflictRecord,
      };
    }

    return {
      playerId: seed.playerId,
      codjugador: seed.codjugador,
      nombre: seed.nombre,
      apellidos: seed.apellidos,
      fullName,
      displayName,
      dorsal: seed.dorsal,
      posicion: seed.posicion,
      foto_url: seed.foto_url,
      inRoster: seed.inRoster,
      cellsByMatchKey,
      totalMinutos,
      partidosDisputados,
      titularidades,
      partidosConDatos,
      goles,
      asistencias,
      golesEncajados,
      recuperaciones,
      perdidas,
      amarillas,
      rojas,
      cornersFavor,
      cornersContra,
      faltasFavor,
      faltasContra,
      unresolvedConflictCount,
      estaSancionado: actaSummary?.estaSancionado,
      partidosSancion: actaSummary?.partidosSancion,
      motivoSancion: actaSummary?.motivoSancion,
      esApercibido: actaSummary?.esApercibido,
    };
  });

  // Sort default rows by totalMinutos descending, then dorsal
  rows.sort(
    (a, b) =>
      b.totalMinutos - a.totalMinutos ||
      (parseInt(a.dorsal, 10) || 999) - (parseInt(b.dorsal, 10) || 999) ||
      a.fullName.localeCompare(b.fullName, 'es')
  );

  const matchesWithMinutesCount = columns.filter((c) => c.hasMinutesData).length;
  const rffmMinutesMatchesCount = columns.filter((c) => c.primaryOrigin === 'rffm').length;
  const manualMinutesMatchesCount = columns.filter(
    (c) => c.primaryOrigin === 'manual' || c.primaryOrigin === 'acta_baseline'
  ).length;

  return {
    teamName,
    temporadaOptions,
    activeTemporada: temporadaFilter,
    matchDurationMinutes,
    columns,
    allPlayedColumnsCount: allColumns.length,
    unplayedMatchesCount,
    rows,
    unresolvedConflicts,
    allConflicts,
    hasAnyReliableRffmMinutes: columns.some((c) => c.hasReliableRffmMinutes),
    summary: {
      playedMatchesCount: columns.length,
      matchesWithMinutesCount,
      matchesMissingMinutesCount: Math.max(0, columns.length - matchesWithMinutesCount),
      rffmMinutesMatchesCount,
      manualMinutesMatchesCount,
      maxPossibleMinutes: columns.length * matchDurationMinutes,
    },
  };
}

export interface MinutesExcelWorkbookData {
  resumenGeneralRows: Array<Record<string, string | number>>;
  minutosPorJornadaHeaders: string[];
  minutosPorJornadaRows: Array<Array<string | number>>;
}

/**
 * Builds the 2-sheet Excel structure (Hoja 1: Resumen general, Hoja 2: Minutos por jornada)
 * respecting whatever filtered rows & columns are currently displayed.
 */
export function buildMinutesExcelData(params: {
  rows: PlayerMinutesMatrixRow[];
  columns: JornadaMatrixColumn[];
}): MinutesExcelWorkbookData {
  const { rows, columns } = params;

  const resumenGeneralRows = rows.map((row) => ({
    Jugador: row.dorsal ? `#${row.dorsal} ${row.fullName}` : row.fullName,
    'Total de minutos': row.totalMinutos,
    'Número de partidos disputados': row.partidosDisputados,
  }));

  const jornadaHeaders = columns.map((col) =>
    col.subLabel ? `${col.shortLabel} (${col.subLabel})` : col.shortLabel
  );
  const minutosPorJornadaHeaders = ['Jugador', ...jornadaHeaders, 'Total acumulado'];

  const minutosPorJornadaRows = rows.map((row) => {
    const label = row.dorsal ? `#${row.dorsal} ${row.fullName}` : row.fullName;
    const perJornadaValues = columns.map((col) => {
      const cell = row.cellsByMatchKey[col.matchKey];
      if (!cell || cell.minutos === null) return 'Pend.';
      return cell.minutos;
    });
    return [label, ...perJornadaValues, row.totalMinutos];
  });

  return {
    resumenGeneralRows,
    minutosPorJornadaHeaders,
    minutosPorJornadaRows,
  };
}

export function createMinutesExcelWorkbook(params: {
  rows: PlayerMinutesMatrixRow[];
  columns: JornadaMatrixColumn[];
}): XLSX.WorkBook {
  const { resumenGeneralRows, minutosPorJornadaHeaders, minutosPorJornadaRows } =
    buildMinutesExcelData(params);

  const wb = XLSX.utils.book_new();

  const sheet1 = XLSX.utils.json_to_sheet(
    resumenGeneralRows.length > 0
      ? resumenGeneralRows
      : [{ Jugador: 'Sin registros', 'Total de minutos': 0, 'Número de partidos disputados': 0 }]
  );
  sheet1['!cols'] = [{ wch: 34 }, { wch: 18 }, { wch: 28 }];
  XLSX.utils.book_append_sheet(wb, sheet1, 'Resumen general');

  const sheet2Aoa = [minutosPorJornadaHeaders, ...minutosPorJornadaRows];
  const sheet2 = XLSX.utils.aoa_to_sheet(sheet2Aoa);
  sheet2['!cols'] = [
    { wch: 34 },
    ...params.columns.map(() => ({ wch: 12 })),
    { wch: 18 },
  ];
  XLSX.utils.book_append_sheet(wb, sheet2, 'Minutos por jornada');

  return wb;
}

export function exportMinutesMatrixToExcel(params: {
  teamName: string;
  temporada: string;
  rows: PlayerMinutesMatrixRow[];
  columns: JornadaMatrixColumn[];
}): string {
  const wb = createMinutesExcelWorkbook({ rows: params.rows, columns: params.columns });
  const slugTeam = params.teamName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const slugSeason = (params.temporada || 'temporada').replace(/[^a-z0-9_-]+/gi, '_');
  const filename = `minutos_${slugTeam}_${slugSeason}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}
