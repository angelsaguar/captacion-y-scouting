import { JUGADORAS_ADJUNTAS } from '@/data/jugadorasData';
import {
  isRffmIndexedDbAvailable,
  RFFM_PLAYER_STATS_STORE,
  rffmIdbGetAll,
} from '@/lib/fileStorage';
import {
  getPlayerAssignedPosition,
  hydratePlayerPositionsFromIndexedDb,
  loadScopedPlayerPositions,
  PlayerPositionCode,
} from '@/lib/playerPositionsStore';
import {
  buildRffmPlayerScopeKey,
  getAllLoadedPlayerStatsCaches,
  getScopeParamsForTeam,
  hydrateRffmPlayerStatsFromIndexedDb,
  loadTeamPlayerStatsCache,
  normalizeCompareStr,
} from '@/lib/rffmPlayerStatsStore';
import { getTeamCompetitionConfig } from '@/lib/teamCompetitions';
import { cleanPhotoUrl, normalizePlayerNameKey } from '@/lib/utils';
import {
  getTeamRosterCloudMeta,
  hasExplicitConflictingTeam,
  isPlayerMarkedDeleted,
  isStrictScopedPlayerMatch,
  normalizeDeletedPlayerTombstones,
} from '@/lib/rosterSync';
import { TeamCompetitionConfig } from '@/types/competitions';
import {
  PlayerMatchAppearance,
  RffmPlayerScopeParams,
  TeamActaPlayerExtraction,
  TeamPlayerStatsCache,
} from '@/types/rffmPlayerStats';

export const SENIOR_FEMENINO_TARGET_TEAM = 'SENIOR FEMENINO';
export const RAYO_VALLECANO_B_TARGET_SPEC = {
  targetClubTeam: SENIOR_FEMENINO_TARGET_TEAM,
  sourceFederationName: "S.A.D. FUNDACIÓN RAYO VALLECANO 'B'",
  temporadaId: '22',
  competicionId: '27786100',
  grupoId: '27786685',
} as const;

export const RFFM_ROSTER_IMPORT_SUMMARY_KEY = `rffm_roster_import_summary_${SENIOR_FEMENINO_TARGET_TEAM}`;
const RFFM_CACHE_KEY_PREFIX = 'rffm_player_stats_v1::';
const SPANISH_NAME_CONNECTORS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'i', 'e']);

const POSITION_CODE_TO_PLANTILLA: Record<PlayerPositionCode, string> = {
  POR: 'PORTERO',
  DFC: 'CENTRAL',
  LD: 'LATERAL DERECHO',
  LI: 'LATERAL IZQUIERDO',
  MCD: 'PIVOTE',
  MC: 'INTERIOR',
  MCO: 'MEDIA PUNTA',
  ED: 'EXTREMO DERECHO',
  EI: 'EXTREMO IZQUIERDO',
  DC: 'DELANTERO',
};

export interface MissingCodjugadorActaRecord {
  codacta: string;
  jornada: number;
  fecha: string;
  authorizedName: string;
  initials: string;
  dorsal: string;
}

export interface ExtractedRayoActaPlayer {
  codjugador: string;
  nombre: string;
  apellidos: string;
  authorizedNameRaw: string;
  latestDorsal: string;
  dorsalesVistos: string[];
  esPortera: boolean;
  mappedPosicion: string;
  actasCount: number;
  latestJornada: number;
}

export interface RffmRosterImportResult {
  targetTeam: string;
  sourceTeamName: string;
  temporadaId: string;
  competicionId: string;
  grupoId: string;
  processedActasCount: number;
  processedActaCodes: string[];
  uniquePlayersFound: number;
  addedCount: number;
  updatedCount: number;
  existingRecognizedCount: number;
  skippedDeletedCount: number;
  missingCodjugadorCount: number;
  missingCodjugadorRecords: MissingCodjugadorActaRecord[];
  addedPlayers: Array<{ codjugador: string; nombre: string; apellidos: string; dorsal: string; posicion: string }>;
  matchedPlayers: Array<{ codjugador: string; nombre: string; apellidos: string; updatedFields: string[] }>;
  totalRosterAfter: number;
  changed: boolean;
  ranAt: string;
}

/**
 * Comprueba estrictamente si un nombre federativo corresponde al equipo
 * S.A.D. FUNDACIÓN RAYO VALLECANO 'B' (sin confundirlo con otros equipos del grupo ni con el A/C).
 */
export function isRayoVallecanoBTeamName(rawName?: string | null): boolean {
  const norm = normalizeCompareStr(rawName);
  if (!norm) return false;
  if (!norm.includes('RAYO VALLECANO')) return false;
  return /\bB$/.test(norm) || /\bRAYO VALLECANO B\b/.test(norm);
}

function toSpanishTitleCase(raw: string, allowLeadingConnectorLower = false): string {
  const tokens = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  return tokens
    .map((tok, idx) => {
      const lower = tok.toLocaleLowerCase('es-ES');
      if ((idx > 0 || allowLeadingConnectorLower) && SPANISH_NAME_CONNECTORS.has(lower)) {
        return lower;
      }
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
 * Convierte nombres oficiales RFFM ("APELLIDOS, NOMBRE") en { nombre, apellidos }
 * conservando tildes, ñ y conectores españoles sin inventar datos ausentes.
 */
export function parseOfficialRffmPlayerName(rawName?: string | null): {
  nombre: string;
  apellidos: string;
} {
  const cleaned = String(rawName ?? '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return { nombre: '', apellidos: '' };
  }

  if (cleaned.includes(',')) {
    const commaIdx = cleaned.indexOf(',');
    const rawSurnames = cleaned.slice(0, commaIdx).trim();
    const rawFirst = cleaned.slice(commaIdx + 1).trim();

    const nombre = toSpanishTitleCase(rawFirst, false);
    const apellidos = toSpanishTitleCase(rawSurnames, false);

    if (nombre) {
      return { nombre, apellidos };
    }
    if (apellidos) {
      const parts = apellidos.split(/\s+/).filter(Boolean);
      return {
        nombre: parts[0] || '',
        apellidos: parts.slice(1).join(' '),
      };
    }
    return { nombre: '', apellidos: '' };
  }

  const formatted = toSpanishTitleCase(cleaned, false);
  const tokens = formatted.split(/\s+/).filter(Boolean);
  if (tokens.length <= 1) {
    return { nombre: tokens[0] || '', apellidos: '' };
  }
  return {
    nombre: tokens[0],
    apellidos: tokens.slice(1).join(' '),
  };
}

/**
 * Genera un UUID RFC4122 determinista a partir del codjugador RFFM para mantener
 * identidad estable entre dispositivos, recargas y sincronizaciones Cloud/Supabase.
 */
export function buildDeterministicRffmPlayerUuid(codjugador: string): string {
  const seed = `rffm:${RAYO_VALLECANO_B_TARGET_SPEC.temporadaId}:${RAYO_VALLECANO_B_TARGET_SPEC.competicionId}:${RAYO_VALLECANO_B_TARGET_SPEC.grupoId}:${codjugador.trim()}`;
  const hashChunk = (salt: string): string => {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    const input = `${salt}:${seed}`;
    for (let i = 0; i < input.length; i++) {
      const c = input.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + (i & 0xff);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
  };

  const hex = `${hashChunk('a')}${hashChunk('b')}`.slice(0, 32).split('');
  // Force UUID v4 nibble (position 12 -> '4') and RFC4122 variant nibble (position 16 -> '8'/'9'/'a'/'b')
  hex[12] = '4';
  const variantNibble = (parseInt(hex[16] || '8', 16) & 0x3) | 0x8;
  hex[16] = variantNibble.toString(16);
  const joined = hex.join('');
  return `${joined.slice(0, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}-${joined.slice(16, 20)}-${joined.slice(20, 32)}`;
}

function parseSpanishDateMs(fecha?: string): number {
  const clean = String(fecha || '').trim();
  const match = clean.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (!match) return 0;
  const day = Number(match[1]);
  const month = Number(match[2]) - 1;
  let year = Number(match[3]);
  if (year < 100) year += 2000;
  const ts = Date.UTC(year, month, day);
  return Number.isNaN(ts) ? 0 : ts;
}

function normalizeDorsal(raw?: string | null): string {
  const clean = String(raw ?? '').trim();
  if (!clean || clean === '-' || clean === '—' || clean.toUpperCase() === 'N/D') {
    return '';
  }
  return clean;
}

function isTargetScopeCache(cache: Partial<TeamPlayerStatsCache> | null | undefined): cache is TeamPlayerStatsCache {
  if (!cache || !cache.actasByCodacta || typeof cache.actasByCodacta !== 'object') return false;
  const tempOk = String(cache.temporadaId || '').trim() === RAYO_VALLECANO_B_TARGET_SPEC.temporadaId;
  const compOk = String(cache.competicionId || '').trim() === RAYO_VALLECANO_B_TARGET_SPEC.competicionId;
  const grpOk = String(cache.grupoId || '').trim() === RAYO_VALLECANO_B_TARGET_SPEC.grupoId;
  return tempOk && compOk && grpOk;
}

function doesActaBelongToRayoB(acta: TeamActaPlayerExtraction): boolean {
  if (!acta || !Array.isArray(acta.players)) return false;
  if (acta.targetTeamNameInActa && isRayoVallecanoBTeamName(acta.targetTeamNameInActa)) {
    return true;
  }
  if (!acta.targetTeamNameInActa) {
    const sideTeam = acta.targetTeamSide === 'local' ? acta.local : acta.visitante;
    if (isRayoVallecanoBTeamName(sideTeam)) return true;
  }
  return false;
}

function getManualPositionMapForRayoB(
  config: TeamCompetitionConfig | null,
  scopeCandidates: RffmPlayerScopeParams[]
): Record<string, PlayerPositionCode> {
  const merged: Record<string, PlayerPositionCode> = {};

  for (const scope of scopeCandidates) {
    const loaded = loadScopedPlayerPositions(scope);
    Object.entries(loaded).forEach(([cod, posCode]) => {
      if (cod && posCode) {
        merged[cod] = posCode;
      }
    });
  }

  if (config) {
    const rival = (config.rivals || []).find(
      (r) => isRayoVallecanoBTeamName(r.name) || isRayoVallecanoBTeamName(r.shortName)
    );
    if (rival) {
      const cfgScope = getScopeParamsForTeam(config, rival);
      if (
        cfgScope.temporadaId === RAYO_VALLECANO_B_TARGET_SPEC.temporadaId &&
        cfgScope.competicionId === RAYO_VALLECANO_B_TARGET_SPEC.competicionId &&
        cfgScope.grupoId === RAYO_VALLECANO_B_TARGET_SPEC.grupoId
      ) {
        const loaded = loadScopedPlayerPositions(cfgScope);
        Object.entries(loaded).forEach(([cod, posCode]) => {
          if (cod && posCode) {
            merged[cod] = posCode;
          }
        });
      }
    }
  }

  return merged;
}

async function collectRayoVallecanoBCaches(options?: { skipIdb?: boolean }): Promise<{
  caches: TeamPlayerStatsCache[];
  config: TeamCompetitionConfig | null;
}> {
  if (!options?.skipIdb && isRffmIndexedDbAvailable()) {
    await hydrateRffmPlayerStatsFromIndexedDb().catch(() => ({ hydratedCount: 0, migratedCount: 0 }));
    await hydratePlayerPositionsFromIndexedDb().catch(() => ({ hydratedCount: 0 }));
  }

  let seniorConfig: TeamCompetitionConfig | null = null;
  try {
    seniorConfig = getTeamCompetitionConfig(SENIOR_FEMENINO_TARGET_TEAM);
  } catch {
    seniorConfig = null;
  }

  const rayoScopeKeysFromConfig = new Set<string>();
  const cachesByScopeKey = new Map<string, TeamPlayerStatsCache>();

  const registerIfRayoB = (candidate: TeamPlayerStatsCache | null | undefined) => {
    if (!isTargetScopeCache(candidate)) return;
    const isScopeMatch = candidate.scopeKey && rayoScopeKeysFromConfig.has(candidate.scopeKey);
    const isNameMatch = isRayoVallecanoBTeamName(candidate.teamDisplayName);
    const actas = Object.values(candidate.actasByCodacta || {});
    const hasRayoActa = actas.some((a) => doesActaBelongToRayoB(a));

    if (!isScopeMatch && !isNameMatch && !hasRayoActa) return;

    const existing = cachesByScopeKey.get(candidate.scopeKey);
    if (!existing) {
      cachesByScopeKey.set(candidate.scopeKey, candidate);
      return;
    }

    const existingCount = Object.keys(existing.actasByCodacta || {}).length;
    const nextCount = Object.keys(candidate.actasByCodacta || {}).length;
    if (nextCount > existingCount || (nextCount === existingCount && candidate.updatedAt > existing.updatedAt)) {
      cachesByScopeKey.set(candidate.scopeKey, candidate);
    }
  };

  if (
    seniorConfig &&
    String(seniorConfig.competicionId || '').trim() === RAYO_VALLECANO_B_TARGET_SPEC.competicionId &&
    String(seniorConfig.grupoId || '').trim() === RAYO_VALLECANO_B_TARGET_SPEC.grupoId
  ) {
    const matchingRivals = (seniorConfig.rivals || []).filter(
      (r) => isRayoVallecanoBTeamName(r.name) || isRayoVallecanoBTeamName(r.shortName)
    );
    for (const rival of matchingRivals) {
      const scope = getScopeParamsForTeam(seniorConfig, rival);
      const scopeKey = buildRffmPlayerScopeKey(scope);
      rayoScopeKeysFromConfig.add(scopeKey);
      const loaded = loadTeamPlayerStatsCache(
        scope,
        rival.name,
        seniorConfig.matchDurationMinutes || 90
      );
      registerIfRayoB(loaded);
    }
  }

  for (const memCache of getAllLoadedPlayerStatsCaches()) {
    registerIfRayoB(memCache);
  }

  if (!options?.skipIdb && isRffmIndexedDbAvailable()) {
    try {
      const idbRecords = await rffmIdbGetAll<TeamPlayerStatsCache>(RFFM_PLAYER_STATS_STORE);
      for (const rec of idbRecords) {
        registerIfRayoB(rec);
      }
    } catch (err) {
      console.warn('Could not read IndexedDB caches for Rayo Vallecano B import:', err);
    }
  }

  if (typeof localStorage !== 'undefined') {
    const targetPrefix = `${RFFM_CACHE_KEY_PREFIX}t${RAYO_VALLECANO_B_TARGET_SPEC.temporadaId}::c${RAYO_VALLECANO_B_TARGET_SPEC.competicionId}::g${RAYO_VALLECANO_B_TARGET_SPEC.grupoId}::`;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(targetPrefix)) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw) as TeamPlayerStatsCache;
          registerIfRayoB(parsed);
        } catch {
          // Skip malformed local cache entry
        }
      }
    } catch {
      // Ignore storage enumeration failure
    }
  }

  return {
    caches: Array.from(cachesByScopeKey.values()),
    config: seniorConfig,
  };
}

export function extractUniquePlayersFromRayoActas(
  caches: TeamPlayerStatsCache[],
  manualPositionsMap: Record<string, PlayerPositionCode> = {}
): {
  players: ExtractedRayoActaPlayer[];
  processedActas: TeamActaPlayerExtraction[];
  missingCodjugadorRecords: MissingCodjugadorActaRecord[];
} {
  const actasByCodacta = new Map<string, TeamActaPlayerExtraction>();

  for (const cache of caches) {
    if (!isTargetScopeCache(cache)) continue;
    for (const acta of Object.values(cache.actasByCodacta || {})) {
      if (!acta || !acta.codacta) continue;
      if (!doesActaBelongToRayoB(acta)) continue;

      const prev = actasByCodacta.get(acta.codacta);
      if (!prev || (acta.players?.length || 0) >= (prev.players?.length || 0)) {
        actasByCodacta.set(acta.codacta, acta);
      }
    }
  }

  // Chronological order so the latest non-empty dorsal wins reliably
  const processedActas = Array.from(actasByCodacta.values()).sort((a, b) => {
    if ((a.jornada || 0) !== (b.jornada || 0)) return (a.jornada || 0) - (b.jornada || 0);
    const da = parseSpanishDateMs(a.fecha);
    const db = parseSpanishDateMs(b.fecha);
    if (da !== db) return da - db;
    return String(a.codacta).localeCompare(String(b.codacta));
  });

  const byCodjugador = new Map<
    string,
    {
      codjugador: string;
      authorizedNameRaw: string;
      nombre: string;
      apellidos: string;
      latestDorsal: string;
      dorsalesVistos: string[];
      esPortera: boolean;
      actasSeen: Set<string>;
      latestJornada: number;
    }
  >();

  const missingCodjugadorRecords: MissingCodjugadorActaRecord[] = [];

  for (const acta of processedActas) {
    for (const p of acta.players as PlayerMatchAppearance[]) {
      const cod = String(p?.codjugador ?? '').trim();
      const cleanDorsal = normalizeDorsal(p?.dorsal);
      const rawName = String(p?.authorizedName ?? '').trim();

      if (!cod) {
        missingCodjugadorRecords.push({
          codacta: acta.codacta,
          jornada: acta.jornada || 0,
          fecha: acta.fecha || '',
          authorizedName: rawName,
          initials: String(p?.initials || '').trim(),
          dorsal: cleanDorsal,
        });
        continue;
      }

      const parsedName = parseOfficialRffmPlayerName(rawName);
      let existing = byCodjugador.get(cod);
      if (!existing) {
        existing = {
          codjugador: cod,
          authorizedNameRaw: rawName,
          nombre: parsedName.nombre,
          apellidos: parsedName.apellidos,
          latestDorsal: cleanDorsal,
          dorsalesVistos: cleanDorsal ? [cleanDorsal] : [],
          esPortera: Boolean(p.esPortera),
          actasSeen: new Set([acta.codacta]),
          latestJornada: acta.jornada || 0,
        };
        byCodjugador.set(cod, existing);
      } else {
        existing.actasSeen.add(acta.codacta);
        if ((acta.jornada || 0) >= existing.latestJornada) {
          existing.latestJornada = acta.jornada || 0;
        }
        if (cleanDorsal) {
          existing.latestDorsal = cleanDorsal;
          if (!existing.dorsalesVistos.includes(cleanDorsal)) {
            existing.dorsalesVistos.push(cleanDorsal);
          }
        }
        if (p.esPortera) {
          existing.esPortera = true;
        }
        // Prefer richer/longer non-empty official name (e.g. accented or with both apellidos)
        if (
          rawName &&
          (!existing.authorizedNameRaw || rawName.length >= existing.authorizedNameRaw.length)
        ) {
          existing.authorizedNameRaw = rawName;
          if (parsedName.nombre) existing.nombre = parsedName.nombre;
          if (parsedName.apellidos) existing.apellidos = parsedName.apellidos;
        }
      }
    }
  }

  const players: ExtractedRayoActaPlayer[] = Array.from(byCodjugador.values())
    .map((entry) => {
      const manualPosCode = getPlayerAssignedPosition(manualPositionsMap, {
        codjugador: entry.codjugador,
        playerKey: `rffm:${entry.codjugador}`,
      });
      const mappedPosicion = entry.esPortera
        ? 'PORTERO'
        : manualPosCode && POSITION_CODE_TO_PLANTILLA[manualPosCode]
          ? POSITION_CODE_TO_PLANTILLA[manualPosCode]
          : 'JUGADORA';

      return {
        codjugador: entry.codjugador,
        nombre: entry.nombre || `Jugadora ${entry.codjugador}`,
        apellidos: entry.apellidos,
        authorizedNameRaw: entry.authorizedNameRaw,
        latestDorsal: entry.latestDorsal,
        dorsalesVistos: entry.dorsalesVistos,
        esPortera: entry.esPortera,
        mappedPosicion,
        actasCount: entry.actasSeen.size,
        latestJornada: entry.latestJornada,
      };
    })
    .sort((a, b) => {
      const nameA = `${a.apellidos} ${a.nombre}`.trim();
      const nameB = `${b.apellidos} ${b.nombre}`.trim();
      return nameA.localeCompare(nameB, 'es', { sensitivity: 'base' });
    });

  return {
    players,
    processedActas,
    missingCodjugadorRecords,
  };
}

function loadDeletedPlayersForSeniorFemenino(): Array<{ id?: string; fullName: string }> {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(`team_deleted_players_${SENIOR_FEMENINO_TARGET_TEAM}`);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isDeletedInSeniorFemenino(
  deletedPlayers: Array<{ id?: string; fullName: string }>,
  candidate: { id?: string; codjugador?: string; nombre: string; apellidos: string }
): boolean {
  const normKey = normalizePlayerNameKey(candidate.nombre, candidate.apellidos);
  const simpleFullName = `${candidate.nombre.trim()} ${candidate.apellidos.trim()}`.trim().toLowerCase();
  const detId = candidate.codjugador ? buildDeterministicRffmPlayerUuid(candidate.codjugador) : '';

  return deletedPlayers.some((dp) => {
    if (!dp) return false;
    if (candidate.id && dp.id && dp.id === candidate.id) return true;
    if (detId && dp.id && dp.id === detId) return true;
    if (normKey && dp.fullName === normKey) return true;
    if (simpleFullName && dp.fullName === simpleFullName) return true;
    return false;
  });
}

function loadBaseSeniorFemeninoRoster(deletedPlayers: Array<{ id?: string; fullName: string }>): any[] {
  let savedRoster: any[] = [];
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`team_roster_${SENIOR_FEMENINO_TARGET_TEAM}`);
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        savedRoster = parsed;
      }
    } catch {
      savedRoster = [];
    }
  }

  const normalizedTombstones = normalizeDeletedPlayerTombstones(deletedPlayers);

  // Filter obvious corrupted/demo/foreign records consistently with Plantilla.tsx
  const filteredRoster = savedRoster.filter((p) => {
    if (!p || typeof p !== 'object') return false;
    const cleanN = String(p.nombre || '').trim();
    const cleanA = String(p.apellidos || '').trim();
    if (!cleanN) return false;
    if (cleanN.toUpperCase() === 'JUGADORA' && (!cleanA || cleanA.toUpperCase() === 'JUGADORA')) return false;
    if (cleanN === 'Carlos' || cleanN === 'Marcos' || (cleanN === 'Marina' && cleanA === 'Sierra Garcia')) {
      return false;
    }
    if (hasExplicitConflictingTeam(p, SENIOR_FEMENINO_TARGET_TEAM)) {
      return false;
    }
    return (
      !isDeletedInSeniorFemenino(deletedPlayers, {
        id: p.id,
        codjugador: p.codjugador,
        nombre: cleanN,
        apellidos: cleanA,
      }) && !isPlayerMarkedDeleted(p, normalizedTombstones)
    );
  });

  // Merge non-deleted official baseline players (JUGADORAS_ADJUNTAS) ONLY when no authoritative cloud roster exists
  const cloudMeta = getTeamRosterCloudMeta(SENIOR_FEMENINO_TARGET_TEAM);
  if (!cloudMeta?.authoritative) {
    for (const j of JUGADORAS_ADJUNTAS) {
      if (
        isDeletedInSeniorFemenino(deletedPlayers, {
          id: j.id,
          nombre: j.nombre,
          apellidos: j.apellidos,
        })
      ) {
        continue;
      }
      const exists = filteredRoster.some((p) =>
        isStrictScopedPlayerMatch(p, j, SENIOR_FEMENINO_TARGET_TEAM)
      );
      if (!exists) {
        filteredRoster.push({
          id: j.id,
          nombre: j.nombre,
          apellidos: j.apellidos,
          dorsal: j.dorsal,
          posicion: j.posicion,
          foto_url: cleanPhotoUrl(j.foto_url),
          anio_nacimiento: j.anio_nacimiento,
          fecha_nacimiento: j.fecha_nacimiento,
          lateralidad: j.lateralidad || 'Derecho',
          estado_fisico: 'Disponible',
          email: `${j.nombre.toLowerCase().replace(/\s+/g, '')}@fundacionafe.es`,
          origen: 'plantilla',
          es_plantilla: true,
          team: SENIOR_FEMENINO_TARGET_TEAM,
          equipo_asignado: SENIOR_FEMENINO_TARGET_TEAM,
        });
      }
    }
  }

  return filteredRoster;
}

function findUnambiguousSingleSurnameMatchIndex(
  roster: any[],
  extracted: ExtractedRayoActaPlayer,
  allExtracted: ExtractedRayoActaPlayer[],
  alreadyMatchedIndices: Set<number>
): number {
  const extFirst = normalizeCompareStr(extracted.nombre);
  const extLast = normalizeCompareStr(extracted.apellidos);
  if (!extFirst || !extLast) return -1;

  const matchingRosterIndices: number[] = [];
  roster.forEach((p, idx) => {
    if (alreadyMatchedIndices.has(idx)) return;
    if (p.codjugador && String(p.codjugador).trim() !== extracted.codjugador) return;

    const rFirst = normalizeCompareStr(p.nombre);
    const rLast = normalizeCompareStr(p.apellidos);
    if (!rFirst || !rLast || rLast.length < 4) return;
    if (rFirst === extFirst && (extLast === rLast || extLast.startsWith(`${rLast} `))) {
      matchingRosterIndices.push(idx);
    }
  });

  if (matchingRosterIndices.length !== 1) return -1;
  const targetIdx = matchingRosterIndices[0];
  const targetPlayer = roster[targetIdx];
  const rFirst = normalizeCompareStr(targetPlayer.nombre);
  const rLast = normalizeCompareStr(targetPlayer.apellidos);

  // Guard: ensure no OTHER extracted player also matches this single-surname entry
  const matchingExtractedCount = allExtracted.filter((cand) => {
    const cFirst = normalizeCompareStr(cand.nombre);
    const cLast = normalizeCompareStr(cand.apellidos);
    return cFirst === rFirst && (cLast === rLast || cLast.startsWith(`${rLast} `));
  }).length;

  return matchingExtractedCount === 1 ? targetIdx : -1;
}

function deduplicateRosterPreservingCodjugador(roster: any[]): any[] {
  const out: any[] = [];
  const seenKeys = new Set<string>();

  for (const p of roster) {
    if (!p || typeof p !== 'object') continue;
    const cleanN = String(p.nombre || '').trim();
    const cleanA = String(p.apellidos || '').trim() === 'Marta Pulido' ? 'Pulido' : String(p.apellidos || '').trim();
    if (!cleanN) continue;

    const cod = String(p.codjugador || '').trim();
    const dedupKey = cod
      ? `cod:${cod}`
      : `name:${normalizePlayerNameKey(cleanN, cleanA)}`;

    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    out.push({
      ...p,
      nombre: cleanN,
      apellidos: cleanA,
      foto_url: cleanPhotoUrl(p.foto_url),
    });
  }

  return out;
}

export function mergeExtractedPlayersIntoSeniorFemeninoRoster(params: {
  extractedPlayers: ExtractedRayoActaPlayer[];
  processedActas: TeamActaPlayerExtraction[];
  missingCodjugadorRecords: MissingCodjugadorActaRecord[];
  respectDeletedTombstones?: boolean;
  persistToStorage?: boolean;
}): RffmRosterImportResult {
  const {
    extractedPlayers,
    processedActas,
    missingCodjugadorRecords,
    respectDeletedTombstones = true,
    persistToStorage = true,
  } = params;

  const deletedPlayers = respectDeletedTombstones ? loadDeletedPlayersForSeniorFemenino() : [];
  const roster = loadBaseSeniorFemeninoRoster(deletedPlayers);
  const workingRoster = roster.map((p) => ({ ...p }));

  const matchedRosterIndices = new Set<number>();
  const addedPlayers: RffmRosterImportResult['addedPlayers'] = [];
  const matchedPlayers: RffmRosterImportResult['matchedPlayers'] = [];
  let skippedDeletedCount = 0;

  for (const ext of extractedPlayers) {
    if (
      respectDeletedTombstones &&
      isDeletedInSeniorFemenino(deletedPlayers, {
        codjugador: ext.codjugador,
        nombre: ext.nombre,
        apellidos: ext.apellidos,
      })
    ) {
      skippedDeletedCount += 1;
      continue;
    }

    // 1. Primary identity: exact RFFM codjugador
    let matchIdx = workingRoster.findIndex(
      (p) => String(p?.codjugador || '').trim() === ext.codjugador
    );

    // 2. Fallback match for existing pre-loaded fichas lacking codjugador yet: exact normalized full name
    if (matchIdx < 0) {
      const extKey = normalizePlayerNameKey(ext.nombre, ext.apellidos);
      if (extKey && ext.apellidos.trim()) {
        const candidates: number[] = [];
        workingRoster.forEach((p, idx) => {
          if (matchedRosterIndices.has(idx)) return;
          if (p.codjugador && String(p.codjugador).trim() !== ext.codjugador) return;
          const pKey = normalizePlayerNameKey(p.nombre, p.apellidos);
          if (pKey === extKey) {
            candidates.push(idx);
          }
        });
        if (candidates.length === 1) {
          matchIdx = candidates[0];
        }
      }
    }

    // 3. Fallback unambiguous 1-to-1 match when existing ficha has single surname and RFFM has 2 surnames
    if (matchIdx < 0) {
      matchIdx = findUnambiguousSingleSurnameMatchIndex(
        workingRoster,
        ext,
        extractedPlayers,
        matchedRosterIndices
      );
    }

    if (matchIdx >= 0) {
      matchedRosterIndices.add(matchIdx);
      const existing = workingRoster[matchIdx];
      const updatedFields: string[] = [];
      const next = { ...existing };

      if (String(existing.codjugador || '').trim() !== ext.codjugador) {
        next.codjugador = ext.codjugador;
        updatedFields.push('codjugador');
      }

      if (!String(existing.nombre || '').trim() && ext.nombre) {
        next.nombre = ext.nombre;
        updatedFields.push('nombre');
      }
      if (!String(existing.apellidos || '').trim() && ext.apellidos) {
        next.apellidos = ext.apellidos;
        updatedFields.push('apellidos');
      }

      // Preserve existing dorsal; complete only when empty/missing
      if (!normalizeDorsal(existing.dorsal) && ext.latestDorsal) {
        next.dorsal = ext.latestDorsal;
        updatedFields.push('dorsal');
      }

      // Preserve existing position; set PORTERO or manual RFFM position only if missing or generic
      const existingPosUpper = String(existing.posicion || '').trim().toUpperCase();
      if (!existingPosUpper || (existingPosUpper === 'JUGADORA' && ext.mappedPosicion !== 'JUGADORA')) {
        next.posicion = ext.mappedPosicion;
        updatedFields.push('posicion');
      }

      if (!existing.estado_fisico) {
        next.estado_fisico = 'Disponible';
        updatedFields.push('estado_fisico');
      }
      if (!existing.team) {
        next.team = SENIOR_FEMENINO_TARGET_TEAM;
      }
      if (!existing.equipo_asignado) {
        next.equipo_asignado = SENIOR_FEMENINO_TARGET_TEAM;
      }
      if (existing.es_plantilla === undefined) {
        next.es_plantilla = existing.origen === 'scouting' ? false : true;
      }
      if (!existing.origen) {
        next.origen = 'plantilla';
      }

      workingRoster[matchIdx] = next;
      matchedPlayers.push({
        codjugador: ext.codjugador,
        nombre: next.nombre,
        apellidos: next.apellidos,
        updatedFields,
      });
    } else {
      const deterministicId = buildDeterministicRffmPlayerUuid(ext.codjugador);
      const newFicha = {
        id: deterministicId,
        codjugador: ext.codjugador,
        nombre: ext.nombre,
        apellidos: ext.apellidos,
        dorsal: ext.latestDorsal || '',
        posicion: ext.mappedPosicion,
        foto_url: '',
        lateralidad: 'Derecho',
        estado_fisico: 'Disponible' as const,
        origen: 'plantilla' as const,
        es_plantilla: true,
        team: SENIOR_FEMENINO_TARGET_TEAM,
        equipo_asignado: SENIOR_FEMENINO_TARGET_TEAM,
        importado_acta_rffm: true,
        dorsales_actas: ext.dorsalesVistos,
      };
      workingRoster.push(newFicha);
      matchedRosterIndices.add(workingRoster.length - 1);
      addedPlayers.push({
        codjugador: ext.codjugador,
        nombre: newFicha.nombre,
        apellidos: newFicha.apellidos,
        dorsal: newFicha.dorsal,
        posicion: newFicha.posicion,
      });
    }
  }

  const finalRoster = deduplicateRosterPreservingCodjugador(workingRoster);
  const updatedCount = matchedPlayers.filter((m) => m.updatedFields.length > 0).length;
  const changed = addedPlayers.length > 0 || updatedCount > 0;

  if (persistToStorage && typeof localStorage !== 'undefined' && changed) {
    localStorage.setItem(`team_roster_${SENIOR_FEMENINO_TARGET_TEAM}`, JSON.stringify(finalRoster));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('player-updated', { detail: { team: SENIOR_FEMENINO_TARGET_TEAM } }));
      window.dispatchEvent(new Event('storage'));
    }
  }

  const summary: RffmRosterImportResult = {
    targetTeam: SENIOR_FEMENINO_TARGET_TEAM,
    sourceTeamName: RAYO_VALLECANO_B_TARGET_SPEC.sourceFederationName,
    temporadaId: RAYO_VALLECANO_B_TARGET_SPEC.temporadaId,
    competicionId: RAYO_VALLECANO_B_TARGET_SPEC.competicionId,
    grupoId: RAYO_VALLECANO_B_TARGET_SPEC.grupoId,
    processedActasCount: processedActas.length,
    processedActaCodes: processedActas.map((a) => a.codacta),
    uniquePlayersFound: extractedPlayers.length,
    addedCount: addedPlayers.length,
    updatedCount,
    existingRecognizedCount: matchedPlayers.length,
    skippedDeletedCount,
    missingCodjugadorCount: missingCodjugadorRecords.length,
    missingCodjugadorRecords,
    addedPlayers,
    matchedPlayers,
    totalRosterAfter: finalRoster.length,
    changed,
    ranAt: new Date().toISOString(),
  };

  if (persistToStorage && typeof localStorage !== 'undefined' && processedActas.length > 0) {
    try {
      localStorage.setItem(RFFM_ROSTER_IMPORT_SUMMARY_KEY, JSON.stringify(summary));
    } catch {
      // Ignore quota issues for diagnostic summary
    }
  }

  return summary;
}

export function getLastRffmRosterImportSummary(): RffmRosterImportResult | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(RFFM_ROSTER_IMPORT_SUMMARY_KEY);
    return raw ? (JSON.parse(raw) as RffmRosterImportResult) : null;
  } catch {
    return null;
  }
}

let inFlightImportPromise: Promise<RffmRosterImportResult> | null = null;

/**
 * Recopila todas las jugadoras de las actas oficiales RFFM ya cacheadas para
 * S.A.D. FUNDACIÓN RAYO VALLECANO 'B' (temporada 22, competición 27786100, grupo 27786685)
 * y las incorpora de forma idempotente y no destructiva a la plantilla de SENIOR FEMENINO.
 */
export async function importRayoVallecanoBActasToSeniorFemenino(options?: {
  respectDeletedTombstones?: boolean;
  persistToStorage?: boolean;
  skipCloudPush?: boolean;
  skipIdb?: boolean;
}): Promise<RffmRosterImportResult> {
  if (inFlightImportPromise && !options?.skipIdb) {
    return inFlightImportPromise;
  }

  const run = async (): Promise<RffmRosterImportResult> => {
    const { caches, config } = await collectRayoVallecanoBCaches({ skipIdb: options?.skipIdb });
    const scopeCandidates: RffmPlayerScopeParams[] = caches.map((c) => ({
      temporadaId: c.temporadaId,
      competicionId: c.competicionId,
      grupoId: c.grupoId,
      canonicalTeamKey: c.canonicalTeamKey,
    }));
    const manualPositionsMap = getManualPositionMapForRayoB(config, scopeCandidates);
    const { players, processedActas, missingCodjugadorRecords } = extractUniquePlayersFromRayoActas(
      caches,
      manualPositionsMap
    );

    const result = mergeExtractedPlayersIntoSeniorFemeninoRoster({
      extractedPlayers: players,
      processedActas,
      missingCodjugadorRecords,
      respectDeletedTombstones: options?.respectDeletedTombstones ?? true,
      persistToStorage: options?.persistToStorage ?? true,
    });

    // Sync only SENIOR FEMENINO roster if real additions/completions occurred
    if (result.changed && !options?.skipCloudPush && typeof window !== 'undefined') {
      import('./clubAccessAndSync')
        .then((m) =>
          m.syncAllClubDataWithFirestore({
            direction: 'push',
            scopes: ['rosters'],
            teams: [SENIOR_FEMENINO_TARGET_TEAM],
          })
        )
        .catch(() => {});
    }

    return result;
  };

  if (options?.skipIdb) {
    return run();
  }

  inFlightImportPromise = run();
  try {
    return await inFlightImportPromise;
  } finally {
    inFlightImportPromise = null;
  }
}
