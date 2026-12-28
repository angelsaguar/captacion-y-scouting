import { CLUB_TEAMS } from '@/types';
import { RivalTeam } from '@/types/rivals';
import { MatchActaRecord, TeamCompetitionConfig } from '@/types/competitions';
import {
  AggregatedPlayerSeasonStats,
  JornadaStretchFilter,
  PlayerJornadaEvolutionPoint,
  PlayerMatchAppearance,
  PlayerSortField,
  RffmPlayerScopeParams,
  TeamActaPlayerExtraction,
  TeamPlayerStatsCache,
} from '@/types/rffmPlayerStats';
import {
  getAllTeamCompetitionConfigs,
  hydrateCompetitionMatchesFromIndexedDb,
  isDummyRivalTeam,
  persistCalendarMatchesToIndexedDb,
  saveTeamCompetitionConfig,
  COMPETITION_UPDATED_EVENT,
} from './teamCompetitions';
import { resolveCompetitionMatchDuration } from './matchDuration';
import { getAuthBearerHeaders, pushTeamCompetitionsToCloudBestEffort } from './clubAccessAndSync';
import {
  isRffmIndexedDbAvailable,
  RFFM_PLAYER_STATS_STORE,
  rffmIdbDelete,
  rffmIdbGetAll,
  rffmIdbPutAndVerify,
} from './fileStorage';

export function isValidSelectableRivalTeam(team: Partial<RivalTeam> | null | undefined): boolean {
  return !isDummyRivalTeam(team);
}

const CACHE_KEY_PREFIX = 'rffm_player_stats_v1::';
const CACHE_INDEX_KEY = 'rffm_player_stats_index_v1';
const WEEKLY_CHECK_TS_KEY = 'rffm_weekly_sync_last_check_ms_v1';
const FULL_CALENDAR_CHECKED_KEY = 'rffm_full_calendar_checked_v1';
export const WEEKLY_SYNC_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const AUTO_CHECK_THROTTLE_MS = 15 * 60 * 1000;

export const PLAYER_STATS_UPDATED_EVENT = 'rffm_player_stats_updated';

const memoryCacheByScope = new Map<string, TeamPlayerStatsCache>();
const verifiedPlayerStatsInIdb = new Set<string>();
let lastSeenStorageRef: unknown = undefined;
let playerStatsHydrationPromise: Promise<{ hydratedCount: number; migratedCount: number }> | null = null;
let playerStatsHydrationAttempted = false;
let playerStatsHydrationCompleted = false;
const inFlightCalendarOnDemand = new Map<string, Promise<boolean>>();

function syncMemorySessionWithStorage(): void {
  const currentStorage = typeof localStorage !== 'undefined' ? localStorage : null;
  if (lastSeenStorageRef !== currentStorage) {
    memoryCacheByScope.clear();
    verifiedPlayerStatsInIdb.clear();
    playerStatsHydrationPromise = null;
    playerStatsHydrationAttempted = false;
    playerStatsHydrationCompleted = false;
    inFlightCalendarOnDemand.clear();
    lastSeenStorageRef = currentStorage;
  }
}

export function isRffmPlayerStatsHydrated(): boolean {
  syncMemorySessionWithStorage();
  if (!isRffmIndexedDbAvailable()) return true;
  return playerStatsHydrationCompleted;
}

export function getAllLoadedPlayerStatsCaches(): TeamPlayerStatsCache[] {
  syncMemorySessionWithStorage();
  return Array.from(memoryCacheByScope.values());
}

export function resetRffmPlayerStatsMemoryCacheForTests(): void {
  memoryCacheByScope.clear();
  verifiedPlayerStatsInIdb.clear();
  playerStatsHydrationPromise = null;
  playerStatsHydrationAttempted = false;
  playerStatsHydrationCompleted = false;
  inFlightCalendarOnDemand.clear();
  lastSeenStorageRef = typeof localStorage !== 'undefined' ? localStorage : null;
}

export interface SaveTeamPlayerStatsCacheResult {
  persisted: boolean;
  evictedKeys: string[];
  error: string | null;
}

export interface AutoSyncLifecycleCoordinator {
  hasAttempted: (scopeKey: string) => boolean;
  markManualAttempt: (scopeKey: string) => void;
  clearActiveAutoScope: (scopeKey?: string) => void;
  abortOnScopeChange: (nextScopeKey: string) => void;
  abortOnUnmount: () => void;
  schedule: (params: {
    scopeKey: string;
    hasMissingMatches: boolean;
    isSyncing: () => boolean;
    getCurrentScopeKey: () => string;
    onStartAutoSync: (scopeKey: string) => void;
    delayMs?: number;
  }) => () => void;
}

export function createAutoSyncLifecycle(): AutoSyncLifecycleCoordinator {
  const attemptedScopes = new Set<string>();
  let activeAutoScope = '';

  return {
    hasAttempted: (scopeKey: string) => attemptedScopes.has(scopeKey),
    markManualAttempt: (scopeKey: string) => {
      if (scopeKey) attemptedScopes.add(scopeKey);
      if (activeAutoScope === scopeKey) activeAutoScope = '';
    },
    clearActiveAutoScope: (scopeKey?: string) => {
      if (!scopeKey || activeAutoScope === scopeKey) {
        activeAutoScope = '';
      }
    },
    abortOnScopeChange: (nextScopeKey: string) => {
      if (activeAutoScope && activeAutoScope !== nextScopeKey) {
        attemptedScopes.delete(activeAutoScope);
      }
      activeAutoScope = '';
    },
    abortOnUnmount: () => {
      if (activeAutoScope) {
        attemptedScopes.delete(activeAutoScope);
        activeAutoScope = '';
      }
    },
    schedule: ({
      scopeKey,
      hasMissingMatches,
      isSyncing,
      getCurrentScopeKey,
      onStartAutoSync,
      delayMs = 0,
    }) => {
      if (!scopeKey || !hasMissingMatches || isSyncing() || attemptedScopes.has(scopeKey)) {
        return () => {};
      }
      const timerId = setTimeout(() => {
        if (getCurrentScopeKey() !== scopeKey) return;
        if (isSyncing() || attemptedScopes.has(scopeKey)) return;
        attemptedScopes.add(scopeKey);
        activeAutoScope = scopeKey;
        onStartAutoSync(scopeKey);
      }, delayMs);

      return () => {
        clearTimeout(timerId);
      };
    },
  };
}

let inFlightWeeklySync: Promise<{ syncedGroups: number; updatedTeams: number; errors: string[] }> | null = null;

export function normalizeCompareStr(raw?: string | null): string {
  return String(raw || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const MINOR_OR_YOUTH_KEYWORDS = [
  'JUVENIL',
  'CADETE',
  'INFANTIL',
  'ALEVIN',
  'BENJAMIN',
  'PREBENJAMIN',
  'PRE BENJAMIN',
  'SUB 19',
  'SUB 18',
  'SUB 17',
  'SUB 16',
  'SUB 15',
  'SUB 14',
  'SUB 13',
  'SUB 12',
  'SUB 11',
  'SUB 10',
  'SUB 9',
  'SUB 8',
];

const SPANISH_NAME_CONNECTORS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'i', 'e']);

function toReadableSpanishTitleCase(raw: string): string {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  return tokens
    .map((tok, idx) => {
      const lower = tok.toLocaleLowerCase('es-ES');
      if (idx > 0 && SPANISH_NAME_CONNECTORS.has(lower)) {
        return lower;
      }
      // Preserve hyphenated and apostrophe compounds (e.g. García-López, D'Alessandro)
      return lower
        .split(/([-'])/)
        .map((part) => {
          if (part === '-' || part === "'" || !part) return part;
          return part.charAt(0).toLocaleUpperCase('es-ES') + part.slice(1);
        })
        .join('');
    })
    .join(' ');
}

/**
 * Formatea el nombre y apellidos oficiales procedentes de RFFM preservando tildes, ñ y apellidos
 * sin inventar ni deducir partes ausentes. Convierte "APELLIDOS, NOMBRE" a "Nombre Apellidos".
 */
export function formatOfficialPlayerName(rawName?: string | null): string {
  const cleaned = String(rawName ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';

  if (cleaned.includes(',')) {
    const commaIdx = cleaned.indexOf(',');
    const surnames = cleaned.slice(0, commaIdx).trim();
    const firstNames = cleaned.slice(commaIdx + 1).trim();
    const reordered = `${firstNames} ${surnames}`.replace(/\s+/g, ' ').trim();
    if (!reordered) return '';
    return toReadableSpanishTitleCase(reordered);
  }

  return toReadableSpanishTitleCase(cleaned);
}

/**
 * Determina si la categoría activa corresponde a Senior (donde usuarios autorizados ven
 * nombres y apellidos completos por defecto) frente a Juvenil o categorías de menores
 * (que mantienen minimización por defecto con iniciales y dorsal).
 */
export function isSeniorCompetitionCategory(
  selectedClubTeam?: string | null,
  categoryName?: string | null
): boolean {
  const teamNorm = normalizeCompareStr(selectedClubTeam);
  const catNorm = normalizeCompareStr(categoryName);

  const hasYouthKeyword = (value: string) =>
    Boolean(value) && MINOR_OR_YOUTH_KEYWORDS.some((kw) => value.includes(kw));

  if (hasYouthKeyword(teamNorm) || hasYouthKeyword(catNorm)) {
    return false;
  }

  if (teamNorm === 'SENIOR FEMENINO' || teamNorm === 'SENIOR MASCULINO' || teamNorm.startsWith('SENIOR ')) {
    return true;
  }

  if (!teamNorm && catNorm) {
    if (
      catNorm.includes('SENIOR') ||
      catNorm.includes('TERCERA FEDERACION') ||
      catNorm.includes('SEGUNDA FEDERACION') ||
      catNorm.includes('PRIMERA FEDERACION') ||
      catNorm.includes('PREFERENTE') ||
      catNorm.includes('AFICIONADO')
    ) {
      return true;
    }
  }

  return false;
}

export interface PlayerVisibleIdentity {
  displayName: string;
  officialName: string;
  isFullNameShown: boolean;
  hasOfficialName: boolean;
  fallbackNotice: string | null;
}

export function resolvePlayerVisibleIdentity(
  player: {
    authorizedName?: string | null;
    initials?: string | null;
    codjugador?: string | null;
    dorsal?: string | null;
    dorsalMostFrequent?: string | null;
  },
  showFullNames: boolean
): PlayerVisibleIdentity {
  const officialName = formatOfficialPlayerName(player.authorizedName);
  const hasOfficialName = Boolean(officialName);
  const rawInitials = String(player.initials || '').trim();
  const hasRealInitials = Boolean(rawInitials && rawInitials !== 'J. N/D');
  const cod = String(player.codjugador || '').trim();
  const dorsal = String(player.dorsalMostFrequent ?? player.dorsal ?? '').trim();

  const alternativeLabel = hasRealInitials
    ? rawInitials
    : cod
      ? `Jugadora RFFM ${cod}`
      : dorsal && dorsal !== '—'
        ? `Participante #${dorsal}`
        : 'Participante sin nombre';

  if (!hasOfficialName) {
    return {
      displayName: alternativeLabel,
      officialName: '',
      isFullNameShown: false,
      hasOfficialName: false,
      fallbackNotice: 'Nombre completo no disponible en acta RFFM',
    };
  }

  if (showFullNames) {
    return {
      displayName: officialName,
      officialName,
      isFullNameShown: true,
      hasOfficialName: true,
      fallbackNotice: null,
    };
  }

  return {
    displayName: alternativeLabel,
    officialName,
    isFullNameShown: false,
    hasOfficialName: true,
    fallbackNotice: null,
  };
}

export function matchesPlayerSearchQuery(
  player: {
    authorizedName?: string | null;
    initials?: string | null;
    codjugador?: string | null;
    dorsalMostFrequent?: string | null;
    dorsalesUsados?: string[];
  },
  query: string,
  allowFullNameSearch: boolean
): boolean {
  const trimmed = query.trim();
  if (!trimmed) return true;

  const qLower = trimmed.toLocaleLowerCase('es-ES');
  const qNorm = normalizeCompareStr(trimmed);

  const dorsalMatch =
    String(player.dorsalMostFrequent || '').toLowerCase().includes(qLower) ||
    (player.dorsalesUsados || []).some((d) => d.toLowerCase().includes(qLower));
  const initialsMatch =
    String(player.initials || '').toLowerCase().includes(qLower) ||
    (Boolean(qNorm) && normalizeCompareStr(player.initials).includes(qNorm));
  const codMatch = String(player.codjugador || '').toLowerCase().includes(qLower);

  if (dorsalMatch || initialsMatch || codMatch) return true;

  if (allowFullNameSearch && player.authorizedName) {
    const formatted = formatOfficialPlayerName(player.authorizedName);
    if (
      player.authorizedName.toLocaleLowerCase('es-ES').includes(qLower) ||
      formatted.toLocaleLowerCase('es-ES').includes(qLower)
    ) {
      return true;
    }
    if (
      qNorm &&
      (normalizeCompareStr(player.authorizedName).includes(qNorm) ||
        normalizeCompareStr(formatted).includes(qNorm))
    ) {
      return true;
    }
  }

  return false;
}

function extractNumericParamFromCalendarUrl(
  calendarUrl: string | undefined,
  param: 'temporada' | 'competicion' | 'grupo'
): string {
  const raw = String(calendarUrl || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const val = String(parsed.searchParams.get(param) || '').trim();
    return /^\d{1,12}$/.test(val) ? val : '';
  } catch {
    const match = raw.match(new RegExp(`[?&]${param}=(\\d{1,12})(?:&|$)`, 'i'));
    return match?.[1] || '';
  }
}

function toSafeOptionalNumericId(val: string | undefined): string {
  const s = String(val || '').trim();
  return /^\d{1,12}$/.test(s) ? s : '';
}

export function resolveCanonicalRivalTeamKey(team: Pick<RivalTeam, 'id' | 'codequipo' | 'name' | 'shortName'>): string {
  const code = String(team.codequipo ?? '').trim();
  if (code) return `cod_${code.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const norm = normalizeCompareStr(team.name || team.shortName || team.id).replace(/\s+/g, '_');
  return `name_${norm.slice(0, 60) || team.id}`;
}

export function buildRffmPlayerScopeKey(params: RffmPlayerScopeParams): string {
  const t = String(params.temporadaId || 'default').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const c = String(params.competicionId || 'default').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const g = String(params.grupoId || 'default').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const k = String(params.canonicalTeamKey || 'team').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `t${t}::c${c}::g${g}::${k}`;
}

export function getScopeParamsForTeam(
  config: TeamCompetitionConfig,
  team: RivalTeam
): RffmPlayerScopeParams {
  const tempId =
    toSafeOptionalNumericId(config.temporadaId) ||
    extractNumericParamFromCalendarUrl(config.urlCalendario, 'temporada') ||
    toSafeOptionalNumericId(config.temporada) ||
    String(config.temporada || '22').trim();
  const compId =
    toSafeOptionalNumericId(config.competicionId) ||
    extractNumericParamFromCalendarUrl(config.urlCalendario, 'competicion') ||
    String(config.competicionId || 'default').trim();
  const grpId =
    toSafeOptionalNumericId(config.grupoId) ||
    extractNumericParamFromCalendarUrl(config.urlCalendario, 'grupo') ||
    String(config.grupoId || 'default').trim();

  return {
    temporadaId: tempId,
    competicionId: compId,
    grupoId: grpId,
    canonicalTeamKey: resolveCanonicalRivalTeamKey(team),
  };
}

function registerCacheKeyInIndex(storageKey: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(CACHE_INDEX_KEY);
    const list: string[] = raw ? JSON.parse(raw) : [];
    if (!list.includes(storageKey)) {
      list.push(storageKey);
      localStorage.setItem(CACHE_INDEX_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function unregisterCacheKeysFromIndex(removedKeys: string[]): void {
  if (typeof localStorage === 'undefined' || removedKeys.length === 0) return;
  try {
    const raw = localStorage.getItem(CACHE_INDEX_KEY);
    if (!raw) return;
    const list: string[] = JSON.parse(raw);
    const removedSet = new Set(removedKeys);
    const next = list.filter((k) => !removedSet.has(k));
    if (next.length !== list.length) {
      localStorage.setItem(CACHE_INDEX_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage index update errors
  }
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { name?: string; code?: number; message?: string };
  return (
    anyErr.name === 'QuotaExceededError' ||
    anyErr.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    anyErr.code === 22 ||
    anyErr.code === 1014 ||
    /quota/i.test(String(anyErr.message || ''))
  );
}

function collectOtherPlayerStatsKeys(activeStorageKey: string): Array<{ key: string; updatedAtMs: number }> {
  if (typeof localStorage === 'undefined') return [];
  const candidateKeys = new Set<string>();

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CACHE_KEY_PREFIX) && k !== activeStorageKey) {
        candidateKeys.add(k);
      }
    }
  } catch {
    // Fallback to index if storage enumeration fails
  }

  try {
    const rawIdx = localStorage.getItem(CACHE_INDEX_KEY);
    if (rawIdx) {
      const indexed: unknown = JSON.parse(rawIdx);
      if (Array.isArray(indexed)) {
        for (const k of indexed) {
          if (typeof k === 'string' && k.startsWith(CACHE_KEY_PREFIX) && k !== activeStorageKey) {
            candidateKeys.add(k);
          }
        }
      }
    }
  } catch {
    // Ignore index parse errors
  }

  const entries: Array<{ key: string; updatedAtMs: number }> = [];
  for (const key of candidateKeys) {
    let updatedAtMs = 0;
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) continue;
      const parsed = JSON.parse(raw) as Partial<TeamPlayerStatsCache>;
      const ts = parsed?.updatedAt ? Date.parse(parsed.updatedAt) : NaN;
      updatedAtMs = Number.isNaN(ts) ? 0 : ts;
    } catch {
      updatedAtMs = -1;
    }
    entries.push({ key, updatedAtMs });
  }

  return entries.sort((a, b) => a.updatedAtMs - b.updatedAtMs || a.key.localeCompare(b.key));
}

export function computePlayerStatsCacheChecksum(cache: TeamPlayerStatsCache): string {
  const actas = cache?.actasByCodacta || {};
  const keys = Object.keys(actas).sort();
  let h = 0x811c9dc5;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const a = actas[k];
    const sig = `${k}|${a?.jornada ?? ''}|${a?.players?.length ?? 0}|${a?.teamIntegrityStatus ?? ''}`;
    for (let j = 0; j < sig.length; j++) {
      h ^= sig.charCodeAt(j);
      h = Math.imul(h, 0x01000193);
    }
  }
  return `${keys.length}_${(h >>> 0).toString(16)}`;
}

function isCacheFresher(candidate: TeamPlayerStatsCache, existing: TeamPlayerStatsCache | undefined): boolean {
  if (!existing || !existing.actasByCodacta) return true;
  const candCount = Object.keys(candidate.actasByCodacta || {}).length;
  const exCount = Object.keys(existing.actasByCodacta || {}).length;
  if (candCount > exCount) return true;
  if (candCount < exCount) return false;
  return (candidate.updatedAt || '') > (existing.updatedAt || '');
}

type StoredRffmPlayerStatsRecord = TeamPlayerStatsCache & { checksum?: string };

function stripStoredChecksum(rec: StoredRffmPlayerStatsRecord): TeamPlayerStatsCache {
  const { checksum: _omitted, ...clean } = rec;
  return clean;
}

async function writeVerifiedPlayerStatsToIdb(cache: TeamPlayerStatsCache): Promise<boolean> {
  if (!isRffmIndexedDbAvailable()) return false;
  const expectedCount = Object.keys(cache.actasByCodacta || {}).length;
  const expectedChecksum = computePlayerStatsCacheChecksum(cache);
  const recordToStore: StoredRffmPlayerStatsRecord = {
    ...stripStoredChecksum(cache as StoredRffmPlayerStatsRecord),
    checksum: expectedChecksum,
  };
  await rffmIdbPutAndVerify<StoredRffmPlayerStatsRecord>(
    RFFM_PLAYER_STATS_STORE,
    cache.scopeKey,
    recordToStore,
    (stored) => {
      if (!stored || stored.scopeKey !== cache.scopeKey || !stored.actasByCodacta) return false;
      const storedCount = Object.keys(stored.actasByCodacta).length;
      if (storedCount !== expectedCount) return false;
      if (stored.checksum !== expectedChecksum) return false;
      return computePlayerStatsCacheChecksum(stored) === expectedChecksum;
    }
  );
  verifiedPlayerStatsInIdb.add(cache.scopeKey);
  return true;
}

export async function hydrateRffmPlayerStatsFromIndexedDb(): Promise<{
  hydratedCount: number;
  migratedCount: number;
}> {
  syncMemorySessionWithStorage();
  if (playerStatsHydrationPromise) return playerStatsHydrationPromise;
  if (playerStatsHydrationCompleted) {
    return { hydratedCount: 0, migratedCount: 0 };
  }
  playerStatsHydrationAttempted = true;

  playerStatsHydrationPromise = (async () => {
    let hydratedCount = 0;
    let migratedCount = 0;
    const idbRecords = new Map<string, TeamPlayerStatsCache>();

    try {
      if (isRffmIndexedDbAvailable()) {
        try {
          const storedList = await rffmIdbGetAll<StoredRffmPlayerStatsRecord>(RFFM_PLAYER_STATS_STORE);
          for (const rec of storedList) {
            if (
              !rec ||
              !rec.scopeKey ||
              !rec.actasByCodacta ||
              typeof rec.actasByCodacta !== 'object' ||
              Array.isArray(rec.actasByCodacta)
            ) {
              continue;
            }
            const computedChecksum = computePlayerStatsCacheChecksum(rec);
            const storedChecksum = typeof rec.checksum === 'string' ? rec.checksum.trim() : '';
            if (storedChecksum && storedChecksum !== computedChecksum) {
              console.warn(
                `IndexedDB rffm_player_stats checksum mismatch for ${rec.scopeKey}. Skipping corrupted record.`
              );
              continue;
            }

            const cleanRec = stripStoredChecksum(rec);
            idbRecords.set(cleanRec.scopeKey, cleanRec);
            const inMem = memoryCacheByScope.get(cleanRec.scopeKey);
            if (isCacheFresher(cleanRec, inMem)) {
              memoryCacheByScope.set(cleanRec.scopeKey, cleanRec);
              hydratedCount += 1;
            }

            if (storedChecksum) {
              verifiedPlayerStatsInIdb.add(cleanRec.scopeKey);
            } else {
              // Legacy IDB record without checksum: preserve data and backfill checksum non-destructively
              try {
                await writeVerifiedPlayerStatsToIdb(cleanRec);
              } catch (backfillErr) {
                console.warn(
                  `Could not backfill checksum for legacy rffm_player_stats ${cleanRec.scopeKey}:`,
                  backfillErr
                );
              }
            }
          }
        } catch (err) {
          console.warn('IndexedDB rffm_player_stats hydration skipped:', err);
        }
      }

      // Non-destructive migration of legacy localStorage entries without deleting old keys
      if (typeof localStorage !== 'undefined') {
        try {
          const legacyKeys: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith(CACHE_KEY_PREFIX)) {
              legacyKeys.push(k);
            }
          }
          for (const key of legacyKeys) {
            try {
              const raw = localStorage.getItem(key);
              if (!raw) continue;
              const parsed = JSON.parse(raw) as StoredRffmPlayerStatsRecord;
              if (!parsed || !parsed.scopeKey || !parsed.actasByCodacta || typeof parsed.actasByCodacta !== 'object') {
                continue;
              }
              const cleanParsed = stripStoredChecksum(parsed);

              const inMem = memoryCacheByScope.get(cleanParsed.scopeKey);
              if (isCacheFresher(cleanParsed, inMem)) {
                memoryCacheByScope.set(cleanParsed.scopeKey, cleanParsed);
                hydratedCount += 1;
              }

              if (isRffmIndexedDbAvailable()) {
                const idbEntry = idbRecords.get(cleanParsed.scopeKey);
                if (isCacheFresher(cleanParsed, idbEntry)) {
                  try {
                    const ok = await writeVerifiedPlayerStatsToIdb(cleanParsed);
                    if (ok) {
                      idbRecords.set(cleanParsed.scopeKey, cleanParsed);
                      migratedCount += 1;
                    }
                  } catch (migErr) {
                    console.warn(`Non-destructive RFFM stats migration skipped for ${cleanParsed.scopeKey}:`, migErr);
                  }
                }
              }
            } catch {
              // Skip malformed legacy entry
            }
          }
        } catch {
          // Ignore storage enumeration errors
        }
      }

      if (hydratedCount > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(PLAYER_STATS_UPDATED_EVENT, {
            detail: { hydrated: true, hydratedCount, migratedCount },
          })
        );
      }

      return { hydratedCount, migratedCount };
    } finally {
      playerStatsHydrationCompleted = true;
    }
  })();

  try {
    return await playerStatsHydrationPromise;
  } finally {
    playerStatsHydrationPromise = null;
  }
}

export function clearAllRffmPlayerStatsLocalCache(): void {
  const knownScopes = Array.from(memoryCacheByScope.keys());
  memoryCacheByScope.clear();
  verifiedPlayerStatsInIdb.clear();
  playerStatsHydrationPromise = null;
  playerStatsHydrationAttempted = false;
  playerStatsHydrationCompleted = false;
  inFlightCalendarOnDemand.clear();

  if (isRffmIndexedDbAvailable() && knownScopes.length > 0) {
    knownScopes.forEach((scopeKey) => {
      void rffmIdbDelete(RFFM_PLAYER_STATS_STORE, scopeKey).catch(() => {});
    });
  }

  if (typeof localStorage === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(CACHE_KEY_PREFIX) || k === CACHE_INDEX_KEY || k === WEEKLY_CHECK_TS_KEY)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => localStorage.removeItem(k));
  } catch {
    // Ignore cleanup errors
  }
}

export function loadTeamPlayerStatsCache(
  scopeParams: RffmPlayerScopeParams,
  teamDisplayName: string,
  matchDurationMinutes: number
): TeamPlayerStatsCache {
  syncMemorySessionWithStorage();
  if (isRffmIndexedDbAvailable() && !playerStatsHydrationAttempted) {
    void hydrateRffmPlayerStatsFromIndexedDb();
  }

  const scopeKey = buildRffmPlayerScopeKey(scopeParams);
  const storageKey = `${CACHE_KEY_PREFIX}${scopeKey}`;
  const mem = memoryCacheByScope.get(scopeKey);

  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as TeamPlayerStatsCache;
        if (parsed && parsed.scopeKey === scopeKey && parsed.actasByCodacta) {
          if (mem && mem.scopeKey === scopeKey && mem.actasByCodacta) {
            const memCount = Object.keys(mem.actasByCodacta).length;
            const parsedCount = Object.keys(parsed.actasByCodacta).length;
            if (memCount > parsedCount || (memCount === parsedCount && mem.updatedAt > parsed.updatedAt)) {
              return {
                ...mem,
                teamDisplayName: teamDisplayName || mem.teamDisplayName,
              };
            }
          }
          const hydrated: TeamPlayerStatsCache = {
            ...parsed,
            teamDisplayName: teamDisplayName || parsed.teamDisplayName,
          };
          memoryCacheByScope.set(scopeKey, hydrated);
          if (isRffmIndexedDbAvailable() && !verifiedPlayerStatsInIdb.has(scopeKey)) {
            void writeVerifiedPlayerStatsToIdb(hydrated).catch(() => {});
          }
          return hydrated;
        }
      }
    } catch {
      // Corrupted cache in localStorage: fallback to in-memory cache if available
    }
  }

  if (mem && mem.scopeKey === scopeKey && mem.actasByCodacta) {
    return {
      ...mem,
      teamDisplayName: teamDisplayName || mem.teamDisplayName,
    };
  }

  return {
    scopeKey,
    ...scopeParams,
    teamDisplayName,
    matchDurationMinutes,
    updatedAt: '',
    actasByCodacta: {},
  };
}

function emitPlayerStatsUpdated(scopeKey: string, persisted: boolean, evictedKeys: string[]): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(PLAYER_STATS_UPDATED_EVENT, {
        detail: { scopeKey, persisted, evictedKeys },
      })
    );
  }
}

function savePlayerStatsToLocalStorageWithEviction(cache: TeamPlayerStatsCache): SaveTeamPlayerStatsCacheResult {
  const storageKey = `${CACHE_KEY_PREFIX}${cache.scopeKey}`;
  if (typeof localStorage === 'undefined') {
    return {
      persisted: false,
      evictedKeys: [],
      error: 'El almacenamiento local (localStorage) no está disponible en este entorno.',
    };
  }

  const serialized = JSON.stringify(cache);
  const evictedKeys: string[] = [];

  try {
    localStorage.setItem(storageKey, serialized);
    registerCacheKeyInIndex(storageKey);
    return { persisted: true, evictedKeys, error: null };
  } catch (err) {
    if (isQuotaExceededError(err)) {
      const candidates = collectOtherPlayerStatsKeys(storageKey);
      for (const candidate of candidates) {
        try {
          localStorage.removeItem(candidate.key);
          evictedKeys.push(candidate.key);
          unregisterCacheKeysFromIndex([candidate.key]);
          localStorage.setItem(storageKey, serialized);
          registerCacheKeyInIndex(storageKey);
          return { persisted: true, evictedKeys, error: null };
        } catch (retryErr) {
          if (!isQuotaExceededError(retryErr)) {
            console.warn('Error saving RFFM player stats cache after eviction:', retryErr);
            break;
          }
        }
      }
    }

    console.warn('Error saving RFFM player stats cache:', err);
    const reason = isQuotaExceededError(err)
      ? 'El almacenamiento local del navegador está lleno: los datos se mantienen en memoria durante esta sesión, pero no pudieron guardarse en disco.'
      : (err as Error)?.message || 'No se pudo persistir la caché en el almacenamiento local.';
    return { persisted: false, evictedKeys, error: reason };
  }
}

export function saveTeamPlayerStatsCache(cache: TeamPlayerStatsCache): SaveTeamPlayerStatsCacheResult {
  syncMemorySessionWithStorage();
  memoryCacheByScope.set(cache.scopeKey, cache);

  if (isRffmIndexedDbAvailable()) {
    emitPlayerStatsUpdated(cache.scopeKey, true, []);
    writeVerifiedPlayerStatsToIdb(cache).catch((idbErr) => {
      console.warn('IndexedDB rffm_player_stats write failed, trying localStorage fallback:', idbErr);
      const fallbackRes = savePlayerStatsToLocalStorageWithEviction(cache);
      if (!fallbackRes.persisted) {
        emitPlayerStatsUpdated(cache.scopeKey, false, fallbackRes.evictedKeys);
      }
    });
    return { persisted: true, evictedKeys: [], error: null };
  }

  const res = savePlayerStatsToLocalStorageWithEviction(cache);
  emitPlayerStatsUpdated(cache.scopeKey, res.persisted, res.evictedKeys);
  return res;
}

export async function saveTeamPlayerStatsCacheAsync(
  cache: TeamPlayerStatsCache
): Promise<SaveTeamPlayerStatsCacheResult> {
  syncMemorySessionWithStorage();
  memoryCacheByScope.set(cache.scopeKey, cache);

  if (isRffmIndexedDbAvailable()) {
    try {
      await writeVerifiedPlayerStatsToIdb(cache);
      emitPlayerStatsUpdated(cache.scopeKey, true, []);
      return { persisted: true, evictedKeys: [], error: null };
    } catch (idbErr) {
      console.warn('IndexedDB rffm_player_stats async write failed, falling back to localStorage:', idbErr);
    }
  }

  const res = savePlayerStatsToLocalStorageWithEviction(cache);
  emitPlayerStatsUpdated(cache.scopeKey, res.persisted, res.evictedKeys);
  return res;
}

function stripCommonTeamPrefixes(normName: string): string {
  return normName
    .replace(/^(?:C D E|C D B|C D|S A D|A D|E F|C F|U D|R C D|CLUB|ASOCIACION)\s+/i, '')
    .trim();
}

export function doesMatchBelongToTeam(match: MatchActaRecord, team: RivalTeam): boolean {
  const teamCode = String(team.codequipo ?? '').trim();
  const localCode = String(match.codEquipoLocal ?? '').trim();
  const visitCode = String(match.codEquipoVisitante ?? '').trim();

  if (teamCode && (localCode || visitCode)) {
    return localCode === teamCode || visitCode === teamCode;
  }

  const tFull = normalizeCompareStr(team.name);
  const tShort = normalizeCompareStr(team.shortName);
  const local = normalizeCompareStr(match.local);
  const visit = normalizeCompareStr(match.visitante);

  const isTarget = (sideName: string) => {
    if (!sideName) return false;
    if (tFull) {
      if (sideName === tFull) return true;
      if (tFull.length >= 6 && (sideName.includes(tFull) || tFull.includes(sideName))) {
        return true;
      }
    }
    if (tShort && tShort.length >= 5) {
      if (sideName === tShort || stripCommonTeamPrefixes(sideName) === tShort) {
        return true;
      }
      if (!tFull && sideName.includes(tShort)) {
        return true;
      }
    }
    return false;
  };

  return isTarget(local) || isTarget(visit);
}

export function getTeamMatchesWithCodacta(
  config: TeamCompetitionConfig,
  team: RivalTeam
): MatchActaRecord[] {
  if (!isValidSelectableRivalTeam(team)) return [];
  const seen = new Set<string>();
  const matches = Array.isArray(config.matches) ? config.matches : [];
  const filtered: MatchActaRecord[] = [];

  for (const m of matches) {
    const codacta = String(m.codacta || '').trim();
    if (!codacta || seen.has(codacta)) continue;
    const localUpper = String(m.local || '').trim().toUpperCase();
    const visitUpper = String(m.visitante || '').trim().toUpperCase();
    if (
      localUpper.includes('EQUIPO FUERA') ||
      localUpper.includes('NO ASIGNADO') ||
      visitUpper.includes('EQUIPO FUERA') ||
      visitUpper.includes('NO ASIGNADO')
    ) {
      continue;
    }
    if (!doesMatchBelongToTeam(m, team)) continue;
    const hasScore =
      m.golesLocal !== '' && m.golesLocal !== null && m.golesLocal !== undefined &&
      m.golesVisitante !== '' && m.golesVisitante !== null && m.golesVisitante !== undefined;
    if (!m.disputado && !hasScore) continue;
    seen.add(codacta);
    filtered.push({ ...m, codacta });
  }

  return filtered.sort((a, b) => a.jornada - b.jornada);
}

export function findMissingTeamMatches(
  cache: TeamPlayerStatsCache,
  teamMatches: MatchActaRecord[],
  expectedDurationMinutes: number,
  forceAll = false
): MatchActaRecord[] {
  return teamMatches.filter((m) => {
    if (forceAll) return true;
    const existing = cache.actasByCodacta[m.codacta];
    if (!existing) return true;
    // Re-extract automatically if competition regulation duration changed
    if (existing.matchDurationMinutes !== expectedDurationMinutes) return true;
    return false;
  });
}

export function mergeExtractedActasIntoCache(
  cache: TeamPlayerStatsCache,
  extractedActas: TeamActaPlayerExtraction[],
  matchDurationMinutes: number
): TeamPlayerStatsCache {
  const nextActas: Record<string, TeamActaPlayerExtraction> = { ...cache.actasByCodacta };
  for (const acta of extractedActas) {
    if (!acta.codacta) continue;
    nextActas[acta.codacta] = acta;
  }
  return {
    ...cache,
    matchDurationMinutes,
    updatedAt: new Date().toISOString(),
    actasByCodacta: nextActas,
  };
}

export const CLIENT_SINGLE_ACTA_TIMEOUT_MS = 27_000;
export const CLIENT_INTER_ACTA_DELAY_MS = 250;
export const CLIENT_AUTH_TOKEN_TIMEOUT_MS = 10_000;

export interface SyncActaProgressState {
  phase: 'downloading' | 'completed' | 'cancelled' | 'error';
  currentIndex: number;
  totalCount: number;
  completedCount: number;
  failedCount: number;
  pendingCount: number;
  currentActa?: {
    codacta: string;
    jornada: number;
    local: string;
    visitante: string;
  };
  lastError?: string | null;
  elapsedMs: number;
}

export interface SyncActaAttemptLog {
  codacta: string;
  jornada: number;
  status: 'ok' | 'failed' | 'cancelled';
  elapsedMs: number;
  reason?: string;
}

export interface SyncTeamPlayerStatsResult {
  cache: TeamPlayerStatsCache;
  fetchedCount: number;
  alreadyCachedCount: number;
  skippedCodactas: Array<{ codacta: string; reason: string }>;
  pendingCount: number;
  cancelled: boolean;
  persistedToLocalStorage: boolean;
  storageWarning: string | null;
  attemptLogs: SyncActaAttemptLog[];
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function withTimeoutGuard<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function syncTeamPlayerStatsOnDemand(params: {
  config: TeamCompetitionConfig;
  team: RivalTeam;
  forceAll?: boolean;
  codactasFilter?: string[];
  signal?: AbortSignal;
  onProgress?: (progress: SyncActaProgressState) => void;
  requestTimeoutMs?: number;
  interActaDelayMs?: number;
  fetchFn?: typeof fetch;
  getHeadersFn?: () => Promise<Record<string, string>>;
}): Promise<SyncTeamPlayerStatsResult> {
  const {
    config,
    team,
    forceAll = false,
    codactasFilter,
    signal,
    onProgress,
    requestTimeoutMs = CLIENT_SINGLE_ACTA_TIMEOUT_MS,
    interActaDelayMs = CLIENT_INTER_ACTA_DELAY_MS,
    fetchFn = fetch,
    getHeadersFn,
  } = params;

  const startedAllAt = Date.now();
  await hydrateRffmPlayerStatsFromIndexedDb().catch(() => ({ hydratedCount: 0, migratedCount: 0 }));
  const duration = resolveCompetitionMatchDuration(config);
  const scopeParams = getScopeParamsForTeam(config, team);
  let workingCache = loadTeamPlayerStatsCache(scopeParams, team.name, duration.totalMinutes);
  const teamMatches = getTeamMatchesWithCodacta(config, team);

  if (teamMatches.length === 0) {
    return {
      cache: workingCache,
      fetchedCount: 0,
      alreadyCachedCount: Object.keys(workingCache.actasByCodacta).length,
      skippedCodactas: [],
      pendingCount: 0,
      cancelled: false,
      persistedToLocalStorage: true,
      storageWarning: null,
      attemptLogs: [],
    };
  }

  let targetMatches = findMissingTeamMatches(
    workingCache,
    teamMatches,
    duration.totalMinutes,
    forceAll
  );

  if (Array.isArray(codactasFilter) && codactasFilter.length > 0) {
    const targetSet = new Set(codactasFilter.map((c) => String(c).trim()).filter(Boolean));
    // Reintentar exclusivamente las pendientes/fallidas (o todas si forceAll=true)
    targetMatches = targetMatches.filter((m) => targetSet.has(m.codacta));
  }

  const alreadyCachedCount = teamMatches.length - findMissingTeamMatches(
    workingCache,
    teamMatches,
    duration.totalMinutes,
    false
  ).length;

  if (targetMatches.length === 0) {
    onProgress?.({
      phase: 'completed',
      currentIndex: 0,
      totalCount: 0,
      completedCount: 0,
      failedCount: 0,
      pendingCount: 0,
      lastError: null,
      elapsedMs: Date.now() - startedAllAt,
    });
    return {
      cache: workingCache,
      fetchedCount: 0,
      alreadyCachedCount,
      skippedCodactas: [],
      pendingCount: 0,
      cancelled: false,
      persistedToLocalStorage: true,
      storageWarning: null,
      attemptLogs: [],
    };
  }

  const headers = await withTimeoutGuard(
    getHeadersFn
      ? getHeadersFn()
      : getAuthBearerHeaders({ 'Content-Type': 'application/json' }),
    CLIENT_AUTH_TOKEN_TIMEOUT_MS,
    'Tiempo agotado comprobando la sesión de Firebase antes de descargar actas.'
  );

  const extractedAll: TeamActaPlayerExtraction[] = [];
  const skippedAll: Array<{ codacta: string; reason: string }> = [];
  const attemptLogs: SyncActaAttemptLog[] = [];
  let lastError: string | null = null;
  let cancelled = false;
  let persistedToLocalStorage = true;
  let storageWarning: string | null = null;

  for (let idx = 0; idx < targetMatches.length; idx++) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }

    if (idx > 0 && interActaDelayMs > 0) {
      const okPause = await sleepAbortable(interActaDelayMs, signal);
      if (!okPause) {
        cancelled = true;
        break;
      }
    }

    const matchItem = targetMatches[idx];
    const actaStartAt = Date.now();

    onProgress?.({
      phase: 'downloading',
      currentIndex: idx + 1,
      totalCount: targetMatches.length,
      completedCount: extractedAll.length,
      failedCount: skippedAll.length,
      pendingCount: targetMatches.length - idx,
      currentActa: {
        codacta: matchItem.codacta,
        jornada: matchItem.jornada,
        local: matchItem.local,
        visitante: matchItem.visitante,
      },
      lastError,
      elapsedMs: Date.now() - startedAllAt,
    });

    const actaController = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => actaController.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timeoutId = setTimeout(() => {
      timedOut = true;
      actaController.abort();
    }, requestTimeoutMs);

    try {
      const resp = await fetchFn('/api/rffm/team-player-stats', {
        method: 'POST',
        headers,
        signal: actaController.signal,
        body: JSON.stringify({
          teamName: String(team.name || '').trim(),
          teamCodequipo: String(team.codequipo ?? '').trim(),
          temporadaId: toSafeOptionalNumericId(scopeParams.temporadaId),
          competicionId: toSafeOptionalNumericId(scopeParams.competicionId),
          grupoId: toSafeOptionalNumericId(scopeParams.grupoId),
          matchDurationMinutes: duration.totalMinutes,
          matches: [
            {
              codacta: matchItem.codacta,
              jornada: matchItem.jornada,
              fecha: matchItem.fecha,
              local: matchItem.local,
              visitante: matchItem.visitante,
            },
          ],
        }),
      });

      const elapsedMs = Date.now() - actaStartAt;

      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        const reason =
          errData?.error ||
          (resp.status === 504 || resp.status === 408
            ? `Timeout en servidor/pasarela (HTTP ${resp.status}).`
            : `Error descargando acta (HTTP ${resp.status}).`);

        if (resp.status === 401 || resp.status === 403) {
          throw Object.assign(new Error(reason), { fatalAuth: true });
        }

        lastError = `J.${matchItem.jornada} (${matchItem.codacta}): ${reason}`;
        skippedAll.push({ codacta: matchItem.codacta, reason });
        attemptLogs.push({
          codacta: matchItem.codacta,
          jornada: matchItem.jornada,
          status: 'failed',
          elapsedMs,
          reason,
        });
      } else {
        const data = await resp.json();
        const itemExtracted: TeamActaPlayerExtraction[] = Array.isArray(data?.extractedActas)
          ? data.extractedActas
          : [];
        const itemSkipped: Array<{ codacta: string; reason: string }> = Array.isArray(data?.skippedCodactas)
          ? data.skippedCodactas
          : [];

        if (itemExtracted.length > 0) {
          // Guardado incremental inmediato para que el fallo posterior de otra acta nunca pierda esta
          workingCache = mergeExtractedActasIntoCache(
            workingCache,
            itemExtracted,
            duration.totalMinutes
          );
          const saveResult = await saveTeamPlayerStatsCacheAsync(workingCache);
          if (!saveResult.persisted) {
            persistedToLocalStorage = false;
            storageWarning =
              saveResult.error ||
              'Almacenamiento local lleno: las actas quedan disponibles en memoria durante esta sesión, pero no persistirán al recargar.';
          } else if (persistedToLocalStorage) {
            storageWarning = null;
          }
          extractedAll.push(...itemExtracted);
          attemptLogs.push({
            codacta: matchItem.codacta,
            jornada: matchItem.jornada,
            status: 'ok',
            elapsedMs,
          });
        }

        if (itemSkipped.length > 0) {
          for (const sk of itemSkipped) {
            const reason = sk.reason || 'Acta omitida por el servidor.';
            lastError = `J.${matchItem.jornada} (${sk.codacta}): ${reason}`;
            skippedAll.push({ codacta: sk.codacta, reason });
            attemptLogs.push({
              codacta: sk.codacta,
              jornada: matchItem.jornada,
              status: 'failed',
              elapsedMs,
              reason,
            });
          }
        } else if (itemExtracted.length === 0) {
          const reason = 'El servidor respondió sin datos ni detalle para este acta.';
          lastError = `J.${matchItem.jornada} (${matchItem.codacta}): ${reason}`;
          skippedAll.push({ codacta: matchItem.codacta, reason });
          attemptLogs.push({
            codacta: matchItem.codacta,
            jornada: matchItem.jornada,
            status: 'failed',
            elapsedMs,
            reason,
          });
        }
      }
    } catch (err: any) {
      const elapsedMs = Date.now() - actaStartAt;
      if (err?.fatalAuth) {
        throw err;
      }
      if (signal?.aborted && !timedOut) {
        cancelled = true;
        attemptLogs.push({
          codacta: matchItem.codacta,
          jornada: matchItem.jornada,
          status: 'cancelled',
          elapsedMs,
          reason: 'Descarga cancelada por el usuario.',
        });
        break;
      }
      const reason = timedOut
        ? `Timeout del navegador (>${Math.round(requestTimeoutMs / 1000)} s) esperando respuesta de RFFM/servidor.`
        : err?.message || 'Error de red al descargar el acta.';
      lastError = `J.${matchItem.jornada} (${matchItem.codacta}): ${reason}`;
      skippedAll.push({ codacta: matchItem.codacta, reason });
      attemptLogs.push({
        codacta: matchItem.codacta,
        jornada: matchItem.jornada,
        status: 'failed',
        elapsedMs,
        reason,
      });
    } finally {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onExternalAbort);
    }

    onProgress?.({
      phase: 'downloading',
      currentIndex: idx + 1,
      totalCount: targetMatches.length,
      completedCount: extractedAll.length,
      failedCount: skippedAll.length,
      pendingCount: Math.max(0, targetMatches.length - (idx + 1)),
      currentActa: {
        codacta: matchItem.codacta,
        jornada: matchItem.jornada,
        local: matchItem.local,
        visitante: matchItem.visitante,
      },
      lastError,
      elapsedMs: Date.now() - startedAllAt,
    });
  }

  const remainingMissing = findMissingTeamMatches(
    workingCache,
    teamMatches,
    duration.totalMinutes,
    false
  );

  onProgress?.({
    phase: cancelled ? 'cancelled' : skippedAll.length > 0 ? 'error' : 'completed',
    currentIndex: targetMatches.length,
    totalCount: targetMatches.length,
    completedCount: extractedAll.length,
    failedCount: skippedAll.length,
    pendingCount: remainingMissing.length,
    lastError,
    elapsedMs: Date.now() - startedAllAt,
  });

  return {
    cache: workingCache,
    fetchedCount: extractedAll.length,
    alreadyCachedCount,
    skippedCodactas: skippedAll,
    pendingCount: remainingMissing.length,
    cancelled,
    persistedToLocalStorage,
    storageWarning,
    attemptLogs,
  };
}

export function getActasForStretch(
  cache: TeamPlayerStatsCache,
  teamMatches: MatchActaRecord[],
  stretch: JornadaStretchFilter
): TeamActaPlayerExtraction[] {
  const knownCodactas = teamMatches.length > 0
    ? new Set(teamMatches.map((m) => m.codacta))
    : null;

  let actas = Object.values(cache.actasByCodacta).filter((a) => {
    if (!knownCodactas) return true;
    return knownCodactas.has(a.codacta);
  });

  actas.sort((a, b) => a.jornada - b.jornada || a.codacta.localeCompare(b.codacta));
  if (actas.length === 0) return [];

  if (stretch.mode === 'last5') {
    const jornadas = Array.from(new Set(actas.map((a) => a.jornada))).sort((a, b) => a - b);
    const cutoff = new Set(jornadas.slice(-5));
    actas = actas.filter((a) => cutoff.has(a.jornada));
  } else if (stretch.mode === 'range') {
    const from = stretch.fromJornada ?? 1;
    const to = stretch.toJornada ?? 999;
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    actas = actas.filter((a) => a.jornada >= low && a.jornada <= high);
  }

  return actas;
}

export function aggregateTeamPlayerStats(params: {
  cache: TeamPlayerStatsCache;
  teamMatches: MatchActaRecord[];
  stretch: JornadaStretchFilter;
  matchDurationMinutes: number;
}): {
  actasInStretch: TeamActaPlayerExtraction[];
  players: AggregatedPlayerSeasonStats[];
  completeMinutesMatchesCount: number;
  incompleteMinutesMatchesCount: number;
} {
  const actas = getActasForStretch(params.cache, params.teamMatches, params.stretch);
  const totalActasCount = actas.length;

  let completeMinutesMatchesCount = 0;
  let incompleteMinutesMatchesCount = 0;

  interface Acc {
    playerKey: string;
    codjugador: string;
    identitySource: PlayerMatchAppearance['identitySource'];
    initials: string;
    authorizedName: string;
    dorsalCounts: Map<string, number>;
    latestDorsal: string;
    esPortera: boolean;
    partidosConvocado: number;
    partidosDisputados: number;
    titularidades: number;
    suplenciasTotales: number;
    suplenciasConParticipacion: number;
    suplenciasSinParticipacion: number;
    minutosTotales: number;
    partidosDisputadosConMinutosCompletos: number;
    partidosConMinutosCompletos: number;
    partidosConMinutosIncompletos: number;
    minutosDisponiblesBase: number;
    goles: number;
    tarjetasAmarillas: number;
    doblesAmarillas: number;
    tarjetasRojas: number;
    evolucionPorJornada: PlayerJornadaEvolutionPoint[];
  }

  const byPlayer = new Map<string, Acc>();

  for (const acta of actas) {
    if (acta.teamIntegrityStatus === 'completo') {
      completeMinutesMatchesCount += 1;
    } else {
      incompleteMinutesMatchesCount += 1;
    }

    const resStr =
      acta.golesLocal !== null && acta.golesVisitante !== null
        ? `${acta.golesLocal}-${acta.golesVisitante}`
        : 'S/D';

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
          esPortera: app.esPortera,
          partidosConvocado: 0,
          partidosDisputados: 0,
          titularidades: 0,
          suplenciasTotales: 0,
          suplenciasConParticipacion: 0,
          suplenciasSinParticipacion: 0,
          minutosTotales: 0,
          partidosDisputadosConMinutosCompletos: 0,
          partidosConMinutosCompletos: 0,
          partidosConMinutosIncompletos: 0,
          minutosDisponiblesBase: 0,
          goles: 0,
          tarjetasAmarillas: 0,
          doblesAmarillas: 0,
          tarjetasRojas: 0,
          evolucionPorJornada: [],
        };
        byPlayer.set(app.playerKey, acc);
      }

      if (app.authorizedName && (!acc.authorizedName || app.authorizedName.length > acc.authorizedName.length)) {
        acc.authorizedName = app.authorizedName;
      }
      if (app.esPortera) acc.esPortera = true;
      if (app.dorsal) {
        acc.dorsalCounts.set(app.dorsal, (acc.dorsalCounts.get(app.dorsal) || 0) + 1);
        acc.latestDorsal = app.dorsal;
      }

      acc.partidosConvocado += 1;
      if (app.partidoDisputado) acc.partidosDisputados += 1;
      if (app.titular) {
        acc.titularidades += 1;
      } else {
        acc.suplenciasTotales += 1;
        if (app.partidoDisputado) {
          acc.suplenciasConParticipacion += 1;
        } else {
          acc.suplenciasSinParticipacion += 1;
        }
      }

      if (app.minutosJugados !== null && app.integrityStatus === 'completo') {
        acc.minutosTotales += app.minutosJugados;
        acc.partidosConMinutosCompletos += 1;
        acc.minutosDisponiblesBase += acta.matchDurationMinutes || params.matchDurationMinutes;
        if (app.partidoDisputado) {
          acc.partidosDisputadosConMinutosCompletos += 1;
        }
      } else {
        acc.partidosConMinutosIncompletos += 1;
      }

      acc.goles += app.goles;
      acc.tarjetasAmarillas += app.tarjetasAmarillas;
      acc.doblesAmarillas += app.doblesAmarillas;
      acc.tarjetasRojas += app.tarjetasRojas;

      acc.evolucionPorJornada.push({
        jornada: acta.jornada,
        codacta: acta.codacta,
        fecha: acta.fecha,
        rival: acta.rivalTeamNameInActa,
        esLocal: acta.targetTeamSide === 'local',
        resultado: resStr,
        actaUrl: acta.actaUrl,
        convocado: true,
        titular: app.titular,
        suplente: app.suplente,
        partidoDisputado: app.partidoDisputado,
        minutosJugados: app.minutosJugados,
        integrityStatus: app.integrityStatus,
        integrityReason: app.integrityReason,
        minutoEntrada: app.minutoEntrada,
        minutoSalida: app.minutoSalida,
        goles: app.goles,
        tarjetasAmarillas: app.tarjetasAmarillas,
        doblesAmarillas: app.doblesAmarillas,
        tarjetasRojas: app.tarjetasRojas,
      });
    }
  }

  const players: AggregatedPlayerSeasonStats[] = Array.from(byPlayer.values()).map((acc) => {
    const dorsalesEntries = Array.from(acc.dorsalCounts.entries()).sort((a, b) => b[1] - a[1]);
    const dorsalMostFrequent = dorsalesEntries[0]?.[0] || acc.latestDorsal || '—';
    const dorsalesUsados = Array.from(acc.dorsalCounts.keys());

    const promedioMinutosPorPartido =
      acc.partidosDisputadosConMinutosCompletos > 0
        ? Math.round((acc.minutosTotales / acc.partidosDisputadosConMinutosCompletos) * 10) / 10
        : null;

    const porcentajeParticipacion =
      totalActasCount > 0
        ? Math.round((acc.partidosDisputados / totalActasCount) * 1000) / 10
        : 0;

    const porcentajeMinutosDisponibles =
      acc.minutosDisponiblesBase > 0
        ? Math.round((acc.minutosTotales / acc.minutosDisponiblesBase) * 1000) / 10
        : null;

    acc.evolucionPorJornada.sort((a, b) => a.jornada - b.jornada || a.codacta.localeCompare(b.codacta));

    return {
      playerKey: acc.playerKey,
      codjugador: acc.codjugador,
      identitySource: acc.identitySource,
      initials: acc.initials,
      dorsalMostFrequent,
      dorsalesUsados,
      authorizedName: acc.authorizedName,
      esPortera: acc.esPortera,
      partidosConvocado: acc.partidosConvocado,
      partidosDisputados: acc.partidosDisputados,
      titularidades: acc.titularidades,
      suplenciasTotales: acc.suplenciasTotales,
      suplenciasConParticipacion: acc.suplenciasConParticipacion,
      suplenciasSinParticipacion: acc.suplenciasSinParticipacion,
      minutosTotales: acc.minutosTotales,
      promedioMinutosPorPartido,
      partidosConMinutosCompletos: acc.partidosConMinutosCompletos,
      partidosConMinutosIncompletos: acc.partidosConMinutosIncompletos,
      porcentajeParticipacion,
      porcentajeMinutosDisponibles,
      goles: acc.goles,
      tarjetasAmarillas: acc.tarjetasAmarillas,
      doblesAmarillas: acc.doblesAmarillas,
      tarjetasRojas: acc.tarjetasRojas,
      evolucionPorJornada: acc.evolucionPorJornada,
    };
  });

  return {
    actasInStretch: actas,
    players,
    completeMinutesMatchesCount,
    incompleteMinutesMatchesCount,
  };
}

export function sortAggregatedPlayers(
  players: AggregatedPlayerSeasonStats[],
  sortBy: PlayerSortField,
  options?: { useFullNames?: boolean }
): AggregatedPlayerSeasonStats[] {
  const useFullNames = Boolean(options?.useFullNames);
  const getSortName = (p: AggregatedPlayerSeasonStats) => {
    if (useFullNames) {
      const formatted = formatOfficialPlayerName(p.authorizedName);
      if (formatted) return formatted;
    }
    return p.initials || p.codjugador || '';
  };

  return [...players].sort((a, b) => {
    if (sortBy === 'nombre') {
      const cmp = getSortName(a).localeCompare(getSortName(b), 'es', { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
      return (a.codjugador || a.playerKey).localeCompare(b.codjugador || b.playerKey);
    }
    if (sortBy === 'minutos') {
      if (b.minutosTotales !== a.minutosTotales) return b.minutosTotales - a.minutosTotales;
      if (b.partidosDisputados !== a.partidosDisputados) return b.partidosDisputados - a.partidosDisputados;
    } else if (sortBy === 'goles') {
      if (b.goles !== a.goles) return b.goles - a.goles;
      if (b.minutosTotales !== a.minutosTotales) return b.minutosTotales - a.minutosTotales;
    } else if (sortBy === 'partidosDisputados') {
      if (b.partidosDisputados !== a.partidosDisputados) return b.partidosDisputados - a.partidosDisputados;
      if (b.minutosTotales !== a.minutosTotales) return b.minutosTotales - a.minutosTotales;
    } else if (sortBy === 'titularidades') {
      if (b.titularidades !== a.titularidades) return b.titularidades - a.titularidades;
      if (b.partidosDisputados !== a.partidosDisputados) return b.partidosDisputados - a.partidosDisputados;
    } else if (sortBy === 'tarjetas') {
      const aCards = a.tarjetasAmarillas + a.tarjetasRojas * 2;
      const bCards = b.tarjetasAmarillas + b.tarjetasRojas * 2;
      if (bCards !== aCards) return bCards - aCards;
    }
    if (b.partidosConvocado !== a.partidosConvocado) return b.partidosConvocado - a.partidosConvocado;
    const nameCmp = getSortName(a).localeCompare(getSortName(b), 'es', { sensitivity: 'base' });
    if (nameCmp !== 0) return nameCmp;
    return (a.codjugador || a.playerKey).localeCompare(b.codjugador || b.playerKey);
  });
}

export interface StaleCompetitionGroup {
  competitionGroupKey: string;
  calendarUrl: string;
  representativeTeamName: string;
  teamNames: string[];
  lastSync: string | null;
}

export function groupStaleCompetitionConfigs(
  configs: Record<string, TeamCompetitionConfig>,
  nowMs = Date.now(),
  maxAgeMs = WEEKLY_SYNC_MAX_AGE_MS,
  options?: { includeMissingMatches?: boolean }
): StaleCompetitionGroup[] {
  const byGroup = new Map<string, StaleCompetitionGroup>();

  for (const [teamName, cfg] of Object.entries(configs)) {
    if (!cfg || !cfg.urlCalendario) continue;
    const compKey =
      cfg.competicionId && cfg.grupoId
        ? `${cfg.temporadaId || '22'}::${cfg.competicionId}::${cfg.grupoId}`
        : cfg.urlCalendario.trim();

    const lastSyncMs = cfg.lastSync ? Date.parse(cfg.lastSync) : NaN;
    const isAgeStale = !cfg.lastSync || Number.isNaN(lastSyncMs) || nowMs - lastSyncMs >= maxAgeMs;
    const isMissingMatches =
      Boolean(options?.includeMissingMatches) &&
      (!Array.isArray(cfg.matches) || cfg.matches.length === 0);
    if (!isAgeStale && !isMissingMatches) continue;

    const existing = byGroup.get(compKey);
    if (!existing) {
      byGroup.set(compKey, {
        competitionGroupKey: compKey,
        calendarUrl: cfg.urlCalendario.trim(),
        representativeTeamName: teamName,
        teamNames: [teamName],
        lastSync: cfg.lastSync || null,
      });
    } else {
      existing.teamNames.push(teamName);
    }
  }

  return Array.from(byGroup.values());
}

function isTeamOurClub(rawName: string, clubTeamName: string): boolean {
  const upper = (rawName || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (!upper) return false;
  if (/\bAFE\b/.test(upper)) return true;
  if (upper.includes('FUNDACION ESCUELA DE FUTBOL AFE') || upper.includes('FUNDACION AFE')) return true;
  if (/\bLA POVEDA\b/.test(upper) || upper.includes('UNION DEPORTIVA LA POVEDA')) return true;
  const cleanTarget = clubTeamName.toUpperCase().trim();
  return cleanTarget.length >= 4 && !['SENIOR FEMENINO', 'INFANTIL B'].includes(cleanTarget) && upper.includes(cleanTarget);
}

function hasCloudRelevantCompetitionChanges(
  prev: TeamCompetitionConfig,
  next: TeamCompetitionConfig
): boolean {
  if (!prev.lastSync) return true;
  if (prev.categoryName !== next.categoryName) return true;
  if (prev.temporada !== next.temporada) return true;
  if ((prev.temporadaId || '') !== (next.temporadaId || '')) return true;
  if ((prev.competicionId || '') !== (next.competicionId || '')) return true;
  if ((prev.grupoId || '') !== (next.grupoId || '')) return true;
  if (prev.matchDurationMinutes !== next.matchDurationMinutes) return true;
  if (prev.halfDurationMinutes !== next.halfDurationMinutes) return true;
  if ((prev.durationSource || '') !== (next.durationSource || '')) return true;
  if ((prev.urlClasificacion || '') !== (next.urlClasificacion || '')) return true;
  if ((prev.urlActas || '') !== (next.urlActas || '')) return true;
  if (JSON.stringify(prev.rivals || []) !== JSON.stringify(next.rivals || [])) return true;
  if (JSON.stringify(prev.jornadasDisputadas || []) !== JSON.stringify(next.jornadasDisputadas || [])) {
    return true;
  }
  return false;
}

/**
 * Sincroniza semanalmente (>7 días desde lastSync) calendario, resultados, clasificación y nuevas jornadas
 * de todas las competiciones configuradas al entrar en la app o bajo demanda manual.
 * También reconstruye localmente `matches[]` cuando la configuración viene de Firestore sin calendario.
 * Agrupa equipos que comparten competición/grupo para no duplicar peticiones a la RFFM ni escrituras en Firestore.
 */
export async function runWeeklyCompetitionSyncIfNeeded(options?: {
  force?: boolean;
  includeMissingMatches?: boolean;
  teamNames?: string[];
  maxMissingGroups?: number;
}): Promise<{ syncedGroups: number; updatedTeams: number; errors: string[] }> {
  const force = Boolean(options?.force);
  const explicitTeams = Array.isArray(options?.teamNames) && options!.teamNames.length > 0
    ? new Set(options!.teamNames)
    : null;
  const includeMissingMatches = Boolean(options?.includeMissingMatches);
  const maxMissingGroups =
    typeof options?.maxMissingGroups === 'number' ? Math.max(0, options.maxMissingGroups) : Infinity;

  if (inFlightWeeklySync && !explicitTeams) return inFlightWeeklySync;

  // Hydrate IndexedDB calendars into RAM first so local calendars are never misclassified as missing
  await hydrateCompetitionMatchesFromIndexedDb().catch(() => {});

  const preloadedConfigs = getAllTeamCompetitionConfigs();
  const scopedConfigs: Record<string, TeamCompetitionConfig> = explicitTeams
    ? Object.fromEntries(Object.entries(preloadedConfigs).filter(([t]) => explicitTeams.has(t)))
    : preloadedConfigs;

  const hasConfiguredUnpopulatedTeam = Object.values(scopedConfigs).some(
    (cfg) =>
      Boolean(cfg?.urlCalendario && cfg?.competicionId && cfg?.grupoId) &&
      (!Array.isArray(cfg.rivals) || cfg.rivals.length === 0)
  );
  const hasExplicitMissingMatchTarget =
    includeMissingMatches &&
    Object.values(scopedConfigs).some(
      (cfg) =>
        Boolean(cfg?.urlCalendario && cfg?.competicionId && cfg?.grupoId) &&
        (!Array.isArray(cfg.matches) || cfg.matches.length === 0)
    );

  if (
    !force &&
    !explicitTeams &&
    !hasConfiguredUnpopulatedTeam &&
    !hasExplicitMissingMatchTarget &&
    typeof localStorage !== 'undefined'
  ) {
    const lastAttemptStr = localStorage.getItem(WEEKLY_CHECK_TS_KEY);
    const lastAttempt = lastAttemptStr ? Number(lastAttemptStr) : 0;
    if (lastAttempt && Date.now() - lastAttempt < AUTO_CHECK_THROTTLE_MS) {
      return { syncedGroups: 0, updatedTeams: 0, errors: [] };
    }
  }

  const runTask = async (): Promise<{ syncedGroups: number; updatedTeams: number; errors: string[] }> => {
    if (!explicitTeams && typeof localStorage !== 'undefined') {
      localStorage.setItem(WEEKLY_CHECK_TS_KEY, String(Date.now()));
    }

    const nowMs = Date.now();
    const allConfigs = getAllTeamCompetitionConfigs();
    const targetConfigs: Record<string, TeamCompetitionConfig> = explicitTeams
      ? Object.fromEntries(Object.entries(allConfigs).filter(([t]) => explicitTeams.has(t)))
      : allConfigs;

    let groups = force
      ? groupStaleCompetitionConfigs(targetConfigs, nowMs, -1)
      : groupStaleCompetitionConfigs(targetConfigs, nowMs, WEEKLY_SYNC_MAX_AGE_MS, {
          includeMissingMatches,
        });

    if (!force && includeMissingMatches && Number.isFinite(maxMissingGroups)) {
      let missingOnlyCount = 0;
      groups = groups.filter((grp) => {
        const isAgeStale =
          !grp.lastSync ||
          Number.isNaN(Date.parse(grp.lastSync)) ||
          nowMs - Date.parse(grp.lastSync) >= WEEKLY_SYNC_MAX_AGE_MS;
        if (isAgeStale) return true;
        if (missingOnlyCount < maxMissingGroups) {
          missingOnlyCount += 1;
          return true;
        }
        return false;
      });
    }

    if (groups.length === 0) {
      return { syncedGroups: 0, updatedTeams: 0, errors: [] };
    }

    const headers = await getAuthBearerHeaders({ 'Content-Type': 'application/json' });
    if (!headers.Authorization) {
      return { syncedGroups: 0, updatedTeams: 0, errors: [] };
    }

    let syncedGroups = 0;
    let updatedTeams = 0;
    let shouldPushCloud = false;
    const errors: string[] = [];

    for (const grp of groups) {
      try {
        const resp = await fetch('/api/rffm/extract-calendar', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            calendarUrl: grp.calendarUrl,
            teamName: grp.representativeTeamName,
          }),
        });

        if (!resp.ok) {
          const errJson = await resp.json().catch(() => ({}));
          errors.push(errJson?.error || `Error sincronizando ${grp.representativeTeamName} (${resp.status})`);
          continue;
        }

        const data = await resp.json();
        if (!data?.ok || !Array.isArray(data.rivals)) {
          errors.push(`Respuesta incompleta RFFM para ${grp.representativeTeamName}.`);
          continue;
        }

        const nowIso = new Date().toISOString();
        const latestAll = getAllTeamCompetitionConfigs();
        const teamTargets = grp.teamNames.filter((t) => CLUB_TEAMS.includes(t) || Boolean(latestAll[t]));

        for (const tName of teamTargets) {
          const prev = latestAll[tName];
          if (!prev) continue;
          const prevLastSyncMs = prev.lastSync ? Date.parse(prev.lastSync) : NaN;
          const wasAgeStale =
            force ||
            !prev.lastSync ||
            Number.isNaN(prevLastSyncMs) ||
            nowMs - prevLastSyncMs >= WEEKLY_SYNC_MAX_AGE_MS;

          const resolvedDuration = resolveCompetitionMatchDuration({
            matchDurationMinutes:
              prev.durationSource === 'competition_config' ? prev.matchDurationMinutes : undefined,
            categoryName: data.categoryName || prev.categoryName,
            teamName: tName,
            temporadaId: data.temporadaId || prev.temporadaId,
            competicionId: data.competicionId || prev.competicionId,
            temporada: data.temporada || prev.temporada,
          });

          const mappedRivals: RivalTeam[] = (data.rivals as RivalTeam[])
            .filter((r) => isValidSelectableRivalTeam(r))
            .map((r) => {
              const wasManual = (prev.rivals || []).some(
                (pr) => pr.isMyTeam && ((r.codequipo && pr.codequipo === r.codequipo) || pr.id === r.id)
              );
              return {
                ...r,
                isMyTeam: isTeamOurClub(r.name, tName) || wasManual,
              };
            });

          const candidateConfig: TeamCompetitionConfig = {
            ...prev,
            categoryName: data.categoryName || prev.categoryName,
            temporada: data.temporada || prev.temporada,
            temporadaId: data.temporadaId || prev.temporadaId,
            competicionId: data.competicionId || prev.competicionId,
            grupoId: data.grupoId || prev.grupoId,
            matchDurationMinutes: resolvedDuration.totalMinutes,
            halfDurationMinutes: resolvedDuration.halfMinutes,
            durationSource:
              prev.durationSource === 'competition_config'
                ? 'competition_config'
                : 'category_default',
            urlClasificacion: data.urlClasificacion || prev.urlClasificacion,
            urlActas: data.urlActas || prev.urlActas,
            rivals: mappedRivals,
            matches: Array.isArray(data.matches) ? data.matches : prev.matches,
            jornadasDisputadas: Array.isArray(data.jornadasDisputadas)
              ? data.jornadasDisputadas
              : prev.jornadasDisputadas,
            lastSync: wasAgeStale ? data.lastSync || nowIso : prev.lastSync,
            updatedAt: wasAgeStale ? nowIso : prev.updatedAt,
          };

          if (hasCloudRelevantCompetitionChanges(prev, candidateConfig)) {
            shouldPushCloud = true;
            candidateConfig.lastSync = data.lastSync || nowIso;
            candidateConfig.updatedAt = nowIso;
          }

          if (isRffmIndexedDbAvailable()) {
            await persistCalendarMatchesToIndexedDb(
              candidateConfig,
              candidateConfig.matches || []
            ).catch(() => {});
          }
          saveTeamCompetitionConfig(candidateConfig, { skipCloudPush: true });
          updatedTeams += 1;
        }

        syncedGroups += 1;
      } catch (err: any) {
        errors.push(err?.message || `Error sincronizando grupo ${grp.competitionGroupKey}`);
      }
    }

    if (updatedTeams > 0) {
      if (shouldPushCloud) {
        try {
          await pushTeamCompetitionsToCloudBestEffort();
        } catch (syncErr) {
          console.warn('Weekly competition sync cloud push skipped:', syncErr);
        }
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(COMPETITION_UPDATED_EVENT, { detail: { weeklySync: true } }));
      }
    }

    return { syncedGroups, updatedTeams, errors };
  };

  if (explicitTeams) {
    return runTask();
  }

  inFlightWeeklySync = runTask();
  try {
    return await inFlightWeeklySync;
  } finally {
    inFlightWeeklySync = null;
  }
}

function hasValidMatchScore(m: Partial<MatchActaRecord> | null | undefined): boolean {
  if (!m) return false;
  const g1 = m.golesLocal === null || m.golesLocal === undefined ? '' : String(m.golesLocal).trim();
  const g2 = m.golesVisitante === null || m.golesVisitante === undefined ? '' : String(m.golesVisitante).trim();
  return g1 !== '' && g2 !== '' && Number.isFinite(Number(g1)) && Number.isFinite(Number(g2));
}

function readFullCalendarCheckedSet(): Set<string> {
  if (typeof localStorage === 'undefined') return new Set();
  try {
    const raw = localStorage.getItem(FULL_CALENDAR_CHECKED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function isFullCalendarAlreadyChecked(markerKey: string): boolean {
  return readFullCalendarCheckedSet().has(markerKey);
}

function markFullCalendarChecked(markerKey: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const set = readFullCalendarCheckedSet();
    set.add(markerKey);
    localStorage.setItem(FULL_CALENDAR_CHECKED_KEY, JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage write errors
  }
}

/**
 * Carga bajo demanda el calendario (matches[]) de un único equipo si está configurado
 * pero aún no existe ni en RAM ni en IndexedDB ni en localStorage.
 * Si detecta un calendario legado truncado (sin ninguna jornada futura programada),
 * realiza una única actualización controlada para incorporar las jornadas futuras publicadas.
 */
export async function ensureTeamCompetitionMatchesLoaded(teamName: string): Promise<boolean> {
  syncMemorySessionWithStorage();
  if (!teamName) return false;

  await hydrateCompetitionMatchesFromIndexedDb().catch(() => {});
  const cfg = getAllTeamCompetitionConfigs()[teamName];
  if (!cfg || !cfg.urlCalendario || !cfg.competicionId || !cfg.grupoId) {
    return false;
  }

  const scopeKey = `${cfg.temporadaId || '22'}::${cfg.competicionId}::${cfg.grupoId}`;
  const matchesList = Array.isArray(cfg.matches) ? cfg.matches : [];
  if (matchesList.length > 0) {
    const validRivalsCount = Array.isArray(cfg.rivals)
      ? cfg.rivals.filter((r) => isValidSelectableRivalTeam(r)).length
      : 0;
    const maxDisputedJornada = (cfg.jornadasDisputadas || []).reduce(
      (max, j) => Math.max(max, Number(j) || 0),
      0
    );
    const hasFutureScheduledMatch = matchesList.some((m) => {
      if (!m) return false;
      const j = Number(m.jornada) || 0;
      return !m.disputado && !hasValidMatchScore(m) && (maxDisputedJornada === 0 || j > maxDisputedJornada);
    });

    const markerKey = `${scopeKey}::${matchesList.length}`;
    if (
      hasFutureScheduledMatch ||
      validRivalsCount < 4 ||
      isFullCalendarAlreadyChecked(markerKey)
    ) {
      return true;
    }

    const existingUpgrade = inFlightCalendarOnDemand.get(scopeKey);
    if (existingUpgrade) return existingUpgrade;

    const upgradeTask = (async () => {
      try {
        const res = await runWeeklyCompetitionSyncIfNeeded({
          force: true,
          teamNames: [teamName],
          maxMissingGroups: 1,
        });
        if (res.syncedGroups > 0) {
          markFullCalendarChecked(markerKey);
          const refreshed = getAllTeamCompetitionConfigs()[teamName];
          const refreshedLen = Array.isArray(refreshed?.matches) ? refreshed.matches.length : 0;
          if (refreshedLen > 0) {
            markFullCalendarChecked(`${scopeKey}::${refreshedLen}`);
          }
        }
        return true;
      } catch {
        return true;
      } finally {
        inFlightCalendarOnDemand.delete(scopeKey);
      }
    })();

    inFlightCalendarOnDemand.set(scopeKey, upgradeTask);
    return upgradeTask;
  }

  const existing = inFlightCalendarOnDemand.get(scopeKey);
  if (existing) return existing;

  const task = (async () => {
    try {
      const res = await runWeeklyCompetitionSyncIfNeeded({
        teamNames: [teamName],
        includeMissingMatches: true,
        maxMissingGroups: 1,
      });
      const refreshed = getAllTeamCompetitionConfigs()[teamName];
      return Boolean(refreshed && Array.isArray(refreshed.matches) && refreshed.matches.length > 0) || res.updatedTeams > 0;
    } catch {
      return false;
    } finally {
      inFlightCalendarOnDemand.delete(scopeKey);
    }
  })();

  inFlightCalendarOnDemand.set(scopeKey, task);
  return task;
}
