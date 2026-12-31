import { cleanPhotoUrl, normalizePlayerNameKey } from './utils';

export interface DeletedPlayerTombstone {
  id?: string;
  codjugador?: string;
  fullName: string;
  deletedAtMs?: number;
}

export interface TeamRosterCloudMeta {
  team: string;
  authoritative: boolean;
  cloudSyncedAtMs: number;
  updatedAt: string;
}

const ROSTER_CLOUD_META_PREFIX = 'team_roster_cloud_meta_';
const TEAM_DELETED_PLAYERS_PREFIX = 'team_deleted_players_';
const SCOUTING_DELETED_PLAYERS_KEY = 'scouting_deleted_players';

export function isTeamRosterStorageKey(key: string | null | undefined): boolean {
  return Boolean(key && key.startsWith('team_roster_') && !key.startsWith(ROSTER_CLOUD_META_PREFIX));
}

export function normalizeTeamCompareKey(teamName?: string | null): string {
  return String(teamName || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

export function getPlayerExplicitTeam(player: any): string {
  if (!player || typeof player !== 'object') return '';
  const candidate = player.equipo_asignado || player.team || '';
  return String(candidate || '').trim();
}

export function hasExplicitConflictingTeam(candidate: any, targetTeam?: string | null): boolean {
  const targetNorm = normalizeTeamCompareKey(targetTeam);
  if (!targetNorm) return false;
  const candidateTeam = getPlayerExplicitTeam(candidate);
  if (!candidateTeam) return false;
  return normalizeTeamCompareKey(candidateTeam) !== targetNorm;
}

export function isDemoOrCorruptedRosterPlayer(player: any, teamName?: string | null): boolean {
  if (!player || typeof player !== 'object') return true;
  const cleanN = String(player.nombre || '').trim();
  const cleanA = String(player.apellidos || '').trim();
  if (!cleanN) return true;
  if (
    cleanN.toUpperCase() === 'JUGADORA' &&
    (!cleanA || cleanA.toUpperCase() === 'JUGADORA')
  ) {
    return true;
  }
  const normTeam = normalizeTeamCompareKey(teamName);
  if (
    normTeam.includes('FEMENINO') &&
    (cleanN === 'Carlos' ||
      cleanN === 'Marcos' ||
      cleanN === 'Sofía' ||
      (cleanN === 'Marina' && cleanA === 'Sierra Garcia'))
  ) {
    return true;
  }
  return false;
}

export function getPlayerUpdatedAtMs(player: any, fallbackMs = 0): number {
  if (!player || typeof player !== 'object') return fallbackMs;
  const explicitMs = Number(player._updatedAtMs);
  if (Number.isFinite(explicitMs) && explicitMs > 0) {
    return explicitMs;
  }
  const isoCandidate = player.updated_at || player.updatedAt || player.created_at || player.createdAt;
  if (typeof isoCandidate === 'string' && isoCandidate.trim()) {
    const parsed = Date.parse(isoCandidate);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return fallbackMs;
}

const STRICT_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeBirthDateKey(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.slice(0, 10);
}

/**
 * Strict player matcher scoped to a team to prevent cross-team and homonym photo corruption:
 * 1. If both have non-empty differing codjugador -> NEVER match.
 * 2. If either explicitly belongs to a different team from `scopeTeam` (or in unscoped mode, explicit teams differ including set vs unset) -> NEVER match by name.
 * 3. Match exact `id` or exact `codjugador`.
 * 4. If both have differing valid `anio_nacimiento` or differing `fecha_nacimiento`, or both carry distinct valid UUIDs (without matching `codjugador`) -> NEVER collapse by name.
 * 5. Match normalized full name ONLY when surnames/team constraints align cleanly.
 */
export function isStrictScopedPlayerMatch(
  p1?: any | null,
  p2?: any | null,
  scopeTeam?: string | null
): boolean {
  if (!p1 || !p2 || typeof p1 !== 'object' || typeof p2 !== 'object') return false;

  const cod1 = String(p1.codjugador || '').trim();
  const cod2 = String(p2.codjugador || '').trim();
  if (cod1 && cod2 && cod1 !== cod2) {
    return false;
  }

  const scopeNorm = normalizeTeamCompareKey(scopeTeam);
  const t1 = normalizeTeamCompareKey(getPlayerExplicitTeam(p1));
  const t2 = normalizeTeamCompareKey(getPlayerExplicitTeam(p2));

  if (scopeNorm) {
    if ((t1 && t1 !== scopeNorm) || (t2 && t2 !== scopeNorm)) {
      return false;
    }
  } else if (t1 && t2 && t1 !== t2) {
    return false;
  }

  const id1 = String(p1.id || '').trim();
  const id2 = String(p2.id || '').trim();
  if (id1 && id2 && id1.toLowerCase() === id2.toLowerCase()) {
    return true;
  }

  if (cod1 && cod2 && cod1 === cod2) {
    return true;
  }

  // Never collapse two distinct UUID entities solely by name
  if (
    id1 &&
    id2 &&
    STRICT_UUID_REGEX.test(id1) &&
    STRICT_UUID_REGEX.test(id2) &&
    id1.toLowerCase() !== id2.toLowerCase()
  ) {
    return false;
  }

  // In global unscoped directory matching, an unassigned player must not collapse with a team-assigned homonym
  if (!scopeNorm && t1 !== t2) {
    return false;
  }

  const y1 = Number(p1.anio_nacimiento || 0);
  const y2 = Number(p2.anio_nacimiento || 0);
  if (y1 > 0 && y2 > 0 && y1 !== y2) {
    return false;
  }

  const dob1 = normalizeBirthDateKey(p1.fecha_nacimiento);
  const dob2 = normalizeBirthDateKey(p2.fecha_nacimiento);
  if (dob1 && dob2 && dob1 !== dob2) {
    return false;
  }

  const n1 = String(p1.nombre || '').trim();
  const a1 = String(p1.apellidos || '').trim();
  const n2 = String(p2.nombre || '').trim();
  const a2 = String(p2.apellidos || '').trim();

  if (!n1 || !n2) return false;

  // Guard against matching single-word first names across records unless unambiguously same player
  if (!a1 || !a2) {
    if (a1 || a2) return false;
    const norm1 = normalizePlayerNameKey(n1, '');
    const norm2 = normalizePlayerNameKey(n2, '');
    if (!norm1 || norm1 !== norm2) return false;
    if (y1 > 0 && y2 > 0) return y1 === y2;
    return Boolean((t1 && t2 && t1 === t2) || (scopeNorm && (t1 === scopeNorm || t2 === scopeNorm)));
  }

  const k1 = normalizePlayerNameKey(n1, a1);
  const k2 = normalizePlayerNameKey(n2, a2);
  return Boolean(k1 && k2 && k1 === k2);
}

export function normalizeDeletedPlayerTombstones(raw: unknown): DeletedPlayerTombstone[] {
  if (!Array.isArray(raw)) return [];
  const dedup = new Map<string, DeletedPlayerTombstone>();

  for (const item of raw) {
    if (!item) continue;
    if (typeof item === 'string') {
      const val = item.trim();
      if (!val) continue;
      const isUuidLike = /^[0-9a-f-]{12,}$/i.test(val);
      const key = val.toLowerCase();
      if (!dedup.has(key)) {
        dedup.set(key, {
          ...(isUuidLike ? { id: val } : {}),
          fullName: val.toLowerCase(),
        });
      }
      continue;
    }
    if (typeof item === 'object') {
      const obj = item as Record<string, any>;
      const id = obj.id ? String(obj.id).trim() : undefined;
      const codjugador = obj.codjugador ? String(obj.codjugador).trim() : undefined;
      const fullName = String(obj.fullName || '').trim().toLowerCase();
      const deletedAtMs = Number(obj.deletedAtMs);
      if (!id && !codjugador && !fullName) continue;
      const key = `${id || ''}|${codjugador || ''}|${fullName}`;
      const prev = dedup.get(key);
      const nextTs =
        Number.isFinite(deletedAtMs) && deletedAtMs > 0
          ? Math.max(prev?.deletedAtMs || 0, deletedAtMs)
          : prev?.deletedAtMs;
      dedup.set(key, {
        ...(id ? { id } : {}),
        ...(codjugador ? { codjugador } : {}),
        fullName,
        ...(nextTs ? { deletedAtMs: nextTs } : {}),
      });
    }
  }

  return Array.from(dedup.values());
}

export function mergeDeletedPlayerTombstones(
  a: DeletedPlayerTombstone[],
  b: DeletedPlayerTombstone[]
): DeletedPlayerTombstone[] {
  return normalizeDeletedPlayerTombstones([...(a || []), ...(b || [])]);
}

export function getTeamRosterDeletedTombstones(teamName: string): DeletedPlayerTombstone[] {
  if (typeof localStorage === 'undefined' || !teamName) return [];
  try {
    const raw = localStorage.getItem(`${TEAM_DELETED_PLAYERS_PREFIX}${teamName}`);
    return raw ? normalizeDeletedPlayerTombstones(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function saveTeamRosterDeletedTombstones(
  teamName: string,
  list: DeletedPlayerTombstone[]
): void {
  if (typeof localStorage === 'undefined' || !teamName) return;
  try {
    const normalized = normalizeDeletedPlayerTombstones(list);
    localStorage.setItem(`${TEAM_DELETED_PLAYERS_PREFIX}${teamName}`, JSON.stringify(normalized));
  } catch {}
}

export function getScoutingDeletedList(): string[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SCOUTING_DELETED_PLAYERS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? Array.from(new Set(parsed.map((v) => String(v || '').trim()).filter(Boolean)))
      : [];
  } catch {
    return [];
  }
}

export function saveScoutingDeletedList(items: string[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const clean = Array.from(new Set((items || []).map((v) => String(v || '').trim()).filter(Boolean)));
    localStorage.setItem(SCOUTING_DELETED_PLAYERS_KEY, JSON.stringify(clean));
  } catch {}
}

export function getTeamRosterCloudMeta(teamName: string): TeamRosterCloudMeta | null {
  if (typeof localStorage === 'undefined' || !teamName) return null;
  try {
    const raw = localStorage.getItem(`${ROSTER_CLOUD_META_PREFIX}${teamName}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as TeamRosterCloudMeta;
  } catch {
    return null;
  }
}

export function setTeamRosterCloudMeta(meta: TeamRosterCloudMeta): void {
  if (typeof localStorage === 'undefined' || !meta?.team) return;
  try {
    localStorage.setItem(`${ROSTER_CLOUD_META_PREFIX}${meta.team}`, JSON.stringify(meta));
  } catch {}
}

export function isPlayerMarkedDeleted(
  player: { id?: string; codjugador?: string; nombre?: string; apellidos?: string },
  deletedList: DeletedPlayerTombstone[],
  playerUpdatedAtMs = 0
): boolean {
  if (!Array.isArray(deletedList) || deletedList.length === 0) return false;
  const pId = String(player.id || '').trim();
  const pCod = String(player.codjugador || '').trim();
  const cleanN = String(player.nombre || '').trim();
  const cleanA = String(player.apellidos || '').trim();
  const normKey = normalizePlayerNameKey(cleanN, cleanA);
  const simpleFullName = `${cleanN} ${cleanA}`.trim().toLowerCase();

  return deletedList.some((dp) => {
    const matched =
      (dp.id && pId && dp.id === pId) ||
      (dp.codjugador && pCod && dp.codjugador === pCod) ||
      (dp.fullName && normKey && dp.fullName === normKey) ||
      (dp.fullName && simpleFullName && dp.fullName === simpleFullName);
    if (!matched) return false;
    // If player was explicitly re-added/updated AFTER the deletion timestamp, allow revival
    const delTs = Number(dp.deletedAtMs || 0);
    if (delTs > 0 && playerUpdatedAtMs > delTs) {
      return false;
    }
    return true;
  });
}

function chooseWinnerField<T>(winnerVal: T, fallbackVal: T): T {
  if (winnerVal !== undefined && winnerVal !== null && winnerVal !== '') {
    return winnerVal;
  }
  return fallbackVal;
}

function getExplicitClearedFieldsSet(record: Record<string, any> | null | undefined): Set<string> {
  const cleared = new Set<string>();
  if (!record || typeof record !== 'object') return cleared;
  const candidates = [record._clearedFields, record._explicitClearFields, record._deletedFields];
  for (const list of candidates) {
    if (Array.isArray(list)) {
      for (const field of list) {
        const clean = String(field || '').trim();
        if (clean) cleared.add(clean);
      }
    }
  }
  return cleared;
}

/**
 * Merges two versions of the same player record (`primary` newer, `secondary` older)
 * preventing an incoming `null` or `undefined` from wiping a valid non-null field
 * unless `primary` carries an explicit deletion instruction (`_clearedFields` /
 * `_explicitClearFields` / `_deletedFields`) for that field.
 */
export function mergePlayerRecordFieldsPreservingValidValues(
  primary: Record<string, any>,
  secondary: Record<string, any>
): Record<string, any> {
  const safePrimary = primary && typeof primary === 'object' ? primary : {};
  const safeSecondary = secondary && typeof secondary === 'object' ? secondary : {};
  const clearedSet = getExplicitClearedFieldsSet(safePrimary);
  const merged: Record<string, any> = { ...safeSecondary };

  for (const [key, val] of Object.entries(safePrimary)) {
    if (val === undefined) {
      continue;
    }
    if (val === null) {
      const hasFallbackValue = safeSecondary[key] !== undefined && safeSecondary[key] !== null;
      if (hasFallbackValue && !clearedSet.has(key)) {
        continue;
      }
      merged[key] = null;
      continue;
    }
    merged[key] = val;
  }

  return merged;
}

export function reconcileSingleRosterPair(params: {
  cloud?: any;
  local?: any;
  teamName: string;
  cloudSyncedAtMs?: number;
}): any {
  const { cloud, local, teamName: _teamName, cloudSyncedAtMs = 0 } = params;
  if (!cloud && !local) return null;
  if (cloud && !local) {
    if (cloud.foto_url === undefined) return { ...cloud };
    return {
      ...cloud,
      foto_url: cleanPhotoUrl(cloud.foto_url),
    };
  }
  if (local && !cloud) {
    if (local.foto_url === undefined) return { ...local };
    return {
      ...local,
      foto_url: cleanPhotoUrl(local.foto_url),
    };
  }

  const cloudTs = getPlayerUpdatedAtMs(cloud, cloudSyncedAtMs);
  const localTs = getPlayerUpdatedAtMs(local, 0);
  const localWins = localTs > cloudTs;

  const primary = localWins ? local : cloud;
  const secondary = localWins ? cloud : local;

  const primaryCleared = getExplicitClearedFieldsSet(primary);
  const primaryFoto = cleanPhotoUrl(primary.foto_url);
  const secondaryFoto = cleanPhotoUrl(secondary.foto_url);
  const hadFotoProp = primary.foto_url !== undefined || secondary.foto_url !== undefined;
  const explicitPhotoDelete =
    primaryCleared.has('foto_url') ||
    (localWins && primary.foto_url === '' && localTs > cloudSyncedAtMs);
  const resolvedFoto = primaryFoto || (explicitPhotoDelete ? '' : secondaryFoto);

  const baseMerged = mergePlayerRecordFieldsPreservingValidValues(primary, secondary);
  const merged: Record<string, any> = {
    ...baseMerged,
    id: primary.id || secondary.id,
    nombre: chooseWinnerField(primary.nombre, secondary.nombre),
    apellidos:
      primary.apellidos !== undefined && primary.apellidos !== null
        ? primary.apellidos
        : secondary.apellidos,
    ...(primary.dorsal !== undefined || secondary.dorsal !== undefined
      ? {
          dorsal: primaryCleared.has('dorsal')
            ? primary.dorsal ?? ''
            : chooseWinnerField(primary.dorsal, secondary.dorsal) ?? '',
        }
      : {}),
    ...(primary.posicion !== undefined || secondary.posicion !== undefined
      ? {
          posicion: primaryCleared.has('posicion')
            ? primary.posicion
            : chooseWinnerField(primary.posicion, secondary.posicion),
        }
      : {}),
    ...(hadFotoProp || resolvedFoto ? { foto_url: resolvedFoto } : {}),
  };

  if (primary._updatedAtMs || secondary._updatedAtMs) {
    merged._updatedAtMs = Math.max(Number(primary._updatedAtMs || 0), Number(secondary._updatedAtMs || 0));
  }

  return merged;
}

export function isPlayerOwnedByAnotherTeam(
  player: any,
  targetTeam: string,
  knownReferencePlayers: any[] = []
): boolean {
  if (hasExplicitConflictingTeam(player, targetTeam)) {
    return true;
  }
  const targetNorm = normalizeTeamCompareKey(targetTeam);
  const explicitSelf = normalizeTeamCompareKey(getPlayerExplicitTeam(player));
  if (explicitSelf === targetNorm) {
    return false;
  }

  // Player lacks explicit `equipo_asignado` (e.g., old Campograma bug wrote them without `equipo_asignado`):
  // check known reference players from Supabase / scouting / other explicit rosters
  const pId = String(player?.id || '').trim();
  const pCod = String(player?.codjugador || '').trim();
  if (!pId && !pCod) return false;

  let foundForTarget = false;
  let foundForOther = false;
  for (const ref of knownReferencePlayers) {
    if (!ref || typeof ref !== 'object') continue;
    const refTeam = normalizeTeamCompareKey(getPlayerExplicitTeam(ref));
    if (!refTeam) continue;
    const sameId = pId && ref.id && String(ref.id).trim() === pId;
    const sameCod = pCod && ref.codjugador && String(ref.codjugador).trim() === pCod;
    if (!sameId && !sameCod) continue;

    if (refTeam === targetNorm) {
      foundForTarget = true;
    } else {
      foundForOther = true;
    }
  }

  return foundForOther && !foundForTarget;
}

export function mergeTeamRosterRecords(params: {
  cloudItems: any[];
  localItems: any[];
  deletedPlayers?: DeletedPlayerTombstone[];
  teamName: string;
  cloudSyncedAtMs?: number;
  isCloudAuthoritative?: boolean;
  knownForeignReferencePlayers?: any[];
}): any[] {
  const {
    cloudItems = [],
    localItems = [],
    deletedPlayers = [],
    teamName,
    cloudSyncedAtMs = 0,
    isCloudAuthoritative = false,
    knownForeignReferencePlayers = [],
  } = params;

  const cleanCloud = (Array.isArray(cloudItems) ? cloudItems : []).filter((p) => {
    if (isDemoOrCorruptedRosterPlayer(p, teamName)) return false;
    if (hasExplicitConflictingTeam(p, teamName)) return false;
    const ts = getPlayerUpdatedAtMs(p, cloudSyncedAtMs);
    return !isPlayerMarkedDeleted(p, deletedPlayers, ts);
  });

  const cleanLocal = (Array.isArray(localItems) ? localItems : []).filter((p) => {
    if (isDemoOrCorruptedRosterPlayer(p, teamName)) return false;
    if (hasExplicitConflictingTeam(p, teamName)) return false;
    if (isPlayerOwnedByAnotherTeam(p, teamName, knownForeignReferencePlayers)) return false;
    const ts = getPlayerUpdatedAtMs(p, 0);
    return !isPlayerMarkedDeleted(p, deletedPlayers, ts);
  });

  const result: any[] = [];
  const usedLocalIndices = new Set<number>();

  // 1. Walk cloud roster as canonical baseline, pairing with matching local items
  for (const cp of cleanCloud) {
    let matchedLocalIdx = -1;
    for (let i = 0; i < cleanLocal.length; i++) {
      if (usedLocalIndices.has(i)) continue;
      if (isStrictScopedPlayerMatch(cp, cleanLocal[i], teamName)) {
        matchedLocalIdx = i;
        break;
      }
    }

    if (matchedLocalIdx >= 0) {
      usedLocalIndices.add(matchedLocalIdx);
      const merged = reconcileSingleRosterPair({
        cloud: cp,
        local: cleanLocal[matchedLocalIdx],
        teamName,
        cloudSyncedAtMs,
      });
      if (merged) result.push(merged);
    } else {
      const solo = reconcileSingleRosterPair({
        cloud: cp,
        teamName,
        cloudSyncedAtMs,
      });
      if (solo) result.push(solo);
    }
  }

  // 2. Include remaining local-only players ONLY when NOT superseded by an authoritative cloud snapshot
  for (let i = 0; i < cleanLocal.length; i++) {
    if (usedLocalIndices.has(i)) continue;
    const lp = cleanLocal[i];
    const localTs = getPlayerUpdatedAtMs(lp, 0);

    // Stale pre-fix local entries on iPad/mobile (localTs === 0) or entries older than cloud snapshot
    // should NOT survive when the cloud roster is already marked authoritative.
    if (isCloudAuthoritative && (localTs === 0 || (cloudSyncedAtMs > 0 && localTs <= cloudSyncedAtMs))) {
      continue;
    }

    const existsAlready = result.some((r) => isStrictScopedPlayerMatch(r, lp, teamName));
    if (!existsAlready) {
      const solo = reconcileSingleRosterPair({ local: lp, teamName, cloudSyncedAtMs });
      if (solo) result.push(solo);
    }
  }

  // 3. Final deterministic deduplication
  const deduped: any[] = [];
  const seen = new Set<string>();
  for (const p of result) {
    const cleanN = String(p.nombre || '').trim();
    const cleanA = String(p.apellidos || '').trim() === 'Marta Pulido' ? 'Pulido' : String(p.apellidos || '').trim();
    const cod = String(p.codjugador || '').trim();
    const nameKey = normalizePlayerNameKey(cleanN, cleanA);
    const dedupKey = cod ? `cod:${cod}` : cleanA ? `name:${nameKey}` : `id:${p.id || nameKey}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    deduped.push({
      ...p,
      nombre: cleanN,
      apellidos: cleanA,
      ...(p.foto_url !== undefined ? { foto_url: cleanPhotoUrl(p.foto_url) } : {}),
    });
  }

  return deduped;
}

export function mergeScoutingPlayerRecords(params: {
  cloudItems: any[];
  localItems: any[];
  deletedIds?: string[];
  cloudSyncedAtMs?: number;
}): any[] {
  const { cloudItems = [], localItems = [], deletedIds = [], cloudSyncedAtMs = 0 } = params;
  const deletedSet = new Set((deletedIds || []).map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));

  const isScoutingDeleted = (p: any, ts: number): boolean => {
    if (!p || deletedSet.size === 0) return false;
    const pId = String(p.id || '').trim().toLowerCase();
    const cleanN = String(p.nombre || '').trim();
    const cleanA = String(p.apellidos || '').trim();
    const norm = normalizePlayerNameKey(cleanN, cleanA);
    const simple = `${cleanN} ${cleanA}`.trim().toLowerCase();
    const matched =
      (pId && deletedSet.has(pId)) ||
      (norm && deletedSet.has(norm)) ||
      (simple && deletedSet.has(simple));
    if (!matched) return false;
    return ts <= cloudSyncedAtMs;
  };

  const byId = new Map<string, any>();

  for (const cp of Array.isArray(cloudItems) ? cloudItems : []) {
    if (!cp || !cp.id) continue;
    const ts = getPlayerUpdatedAtMs(cp, cloudSyncedAtMs);
    if (isScoutingDeleted(cp, ts)) continue;
    byId.set(String(cp.id), cp.foto_url !== undefined ? { ...cp, foto_url: cleanPhotoUrl(cp.foto_url) } : { ...cp });
  }

  for (const lp of Array.isArray(localItems) ? localItems : []) {
    if (!lp || !lp.id) continue;
    const id = String(lp.id);
    const localTs = getPlayerUpdatedAtMs(lp, 0);
    if (isScoutingDeleted(lp, localTs)) {
      byId.delete(id);
      continue;
    }

    const cloudP = byId.get(id);
    if (!cloudP) {
      byId.set(id, lp.foto_url !== undefined ? { ...lp, foto_url: cleanPhotoUrl(lp.foto_url) } : { ...lp });
      continue;
    }

    const cloudTs = getPlayerUpdatedAtMs(cloudP, cloudSyncedAtMs);
    const localWins = localTs > cloudTs;
    const primary = localWins ? lp : cloudP;
    const secondary = localWins ? cloudP : lp;

    const mergedAttributes =
      Array.isArray(primary.attributes) && primary.attributes.length > 0
        ? primary.attributes
        : secondary.attributes;

    const primaryCleared = getExplicitClearedFieldsSet(primary);
    const primaryFoto = cleanPhotoUrl(primary.foto_url);
    const secondaryFoto = cleanPhotoUrl(secondary.foto_url);
    const hadFotoProp = primary.foto_url !== undefined || secondary.foto_url !== undefined;
    const explicitPhotoDelete =
      primaryCleared.has('foto_url') ||
      (localWins && primary.foto_url === '' && localTs > cloudSyncedAtMs);
    const resolvedFoto = primaryFoto || (explicitPhotoDelete ? '' : secondaryFoto);

    const baseMerged = mergePlayerRecordFieldsPreservingValidValues(primary, secondary);
    byId.set(id, {
      ...baseMerged,
      ...(hadFotoProp || resolvedFoto ? { foto_url: resolvedFoto } : {}),
      ...(mergedAttributes !== undefined ? { attributes: mergedAttributes } : {}),
    });
  }

  return Array.from(byId.values());
}

export function getAllTeamDeletedTombstonesFromStorage(): Map<string, DeletedPlayerTombstone[]> {
  const map = new Map<string, DeletedPlayerTombstone[]>();
  if (typeof localStorage === 'undefined') return map;
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(TEAM_DELETED_PLAYERS_PREFIX)) {
      const teamName = k.slice(TEAM_DELETED_PLAYERS_PREFIX.length).trim();
      if (!teamName) continue;
      try {
        const raw = localStorage.getItem(k);
        const list = raw ? normalizeDeletedPlayerTombstones(JSON.parse(raw)) : [];
        if (list.length > 0) {
          map.set(normalizeTeamCompareKey(teamName), list);
        }
      } catch {}
    }
  }
  return map;
}

export function isPlayerDeletedInScoutingOrTeams(
  player: {
    id?: string;
    codjugador?: string;
    nombre?: string;
    apellidos?: string;
    equipo_asignado?: string;
    _updatedAtMs?: number;
    updated_at?: string;
    updatedAt?: string;
  },
  scoutingDeletedList: string[],
  teamDeletedByTeam: Map<string, DeletedPlayerTombstone[]>
): boolean {
  const cleanId = String(player?.id || '').trim();
  const cleanN = String(player?.nombre || '').trim();
  const cleanA = String(player?.apellidos || '').trim();
  const normKey = normalizePlayerNameKey(cleanN, cleanA);
  const simpleName = `${cleanN} ${cleanA}`.trim().toLowerCase();

  if (Array.isArray(scoutingDeletedList) && scoutingDeletedList.length > 0) {
    const scoutingSet = new Set(scoutingDeletedList.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean));
    if (
      (cleanId && scoutingSet.has(cleanId.toLowerCase())) ||
      (normKey && scoutingSet.has(normKey.toLowerCase())) ||
      (simpleName && scoutingSet.has(simpleName))
    ) {
      return true;
    }
  }

  const updatedAtMs = getPlayerUpdatedAtMs(player, 0);
  const assignedNorm = normalizeTeamCompareKey(player?.equipo_asignado);
  if (assignedNorm) {
    const teamList = teamDeletedByTeam.get(assignedNorm);
    if (teamList && isPlayerMarkedDeleted(player, teamList, updatedAtMs)) {
      return true;
    }
  }

  // Also honor exact ID/codjugador deletion tombstones across team lists
  const cleanCod = String(player?.codjugador || '').trim();
  if (cleanId || cleanCod) {
    for (const tombstones of teamDeletedByTeam.values()) {
      for (const dp of tombstones) {
        const idMatch = Boolean(dp.id && cleanId && dp.id === cleanId);
        const codMatch = Boolean(dp.codjugador && cleanCod && dp.codjugador === cleanCod);
        if (idMatch || codMatch) {
          const delTs = Number(dp.deletedAtMs || 0);
          if (!(delTs > 0 && updatedAtMs > delTs)) {
            return true;
          }
        }
      }
    }
  }

  return false;
}

export function reconcilePlayersDirectoryList<T extends Record<string, any>>(params: {
  supabasePlayers: T[];
  localScoutingPlayers: T[];
  teamRostersByTeam: Array<{ team: string; roster: any[] }>;
  scoutingDeletedList: string[];
  teamDeletedByTeam: Map<string, DeletedPlayerTombstone[]>;
  officialSeniorPlayers: T[];
  seniorFemeninoMeta?: TeamRosterCloudMeta | null;
  seniorFemeninoRoster?: any[];
}): T[] {
  const rawList: any[] = Array.isArray(params.supabasePlayers)
    ? params.supabasePlayers.map((p) => ({ ...p }))
    : [];

  // 1. Merge IndexedDB / local scouting store players
  for (const lp of Array.isArray(params.localScoutingPlayers) ? params.localScoutingPlayers : []) {
    if (!lp || typeof lp !== 'object') continue;
    const idx = rawList.findIndex((r) => isStrictScopedPlayerMatch(r, lp));
    if (idx >= 0) {
      const existingTs = getPlayerUpdatedAtMs(rawList[idx], 0);
      const localTs = getPlayerUpdatedAtMs(lp, 0);
      const localFoto = cleanPhotoUrl(lp.foto_url);
      const existingFoto = cleanPhotoUrl(rawList[idx].foto_url);
      const mergedAttributes =
        Array.isArray(lp.attributes) && lp.attributes.length > 0
          ? lp.attributes
          : rawList[idx].attributes;
      const primary = localTs >= existingTs ? lp : rawList[idx];
      const secondary = localTs >= existingTs ? rawList[idx] : lp;
      const baseMerged = mergePlayerRecordFieldsPreservingValidValues(primary, secondary);
      rawList[idx] = {
        ...baseMerged,
        attributes: mergedAttributes,
        foto_url:
          localFoto && (!existingFoto || localTs >= existingTs)
            ? localFoto
            : existingFoto || localFoto,
      };
    } else {
      rawList.push({ ...lp });
    }
  }

  // 2. Enrich missing photo/attributes from team_roster_* caches (strictly team-scoped)
  for (const { team, roster } of params.teamRostersByTeam || []) {
    if (!Array.isArray(roster)) continue;
    for (const rp of roster) {
      if (!rp || typeof rp !== 'object') continue;
      const idx = rawList.findIndex((r) => isStrictScopedPlayerMatch(r, rp, team));
      if (idx >= 0) {
        if (rp.foto_url && !cleanPhotoUrl(rawList[idx].foto_url)) {
          rawList[idx].foto_url = cleanPhotoUrl(rp.foto_url);
        }
        if (
          (!Array.isArray(rawList[idx].attributes) || rawList[idx].attributes.length === 0) &&
          Array.isArray(rp.attributes) &&
          rp.attributes.length > 0
        ) {
          rawList[idx].attributes = rp.attributes;
        }
      }
    }
  }

  const seniorMeta = params.seniorFemeninoMeta || null;
  const seniorRoster = Array.isArray(params.seniorFemeninoRoster) ? params.seniorFemeninoRoster : [];
  const officialBaselineIds = new Set(
    (params.officialSeniorPlayers || []).map((oj) => String(oj.id || '').trim()).filter(Boolean)
  );

  const shouldSuppressObsoleteOfficialPlayer = (p: any): boolean => {
    if (!seniorMeta?.authoritative) return false;
    const normTeam = normalizeTeamCompareKey(p?.equipo_asignado);
    const pId = String(p?.id || '').trim();
    const isBaselineId = Boolean(pId && officialBaselineIds.has(pId));
    if (normTeam !== 'SENIOR FEMENINO' && !isBaselineId) return false;
    if (!isBaselineId && !params.officialSeniorPlayers.some((oj) => isStrictScopedPlayerMatch(p, oj, 'SENIOR FEMENINO'))) {
      return false;
    }
    const stillInAuthoritativeRoster = seniorRoster.some((rp) =>
      isStrictScopedPlayerMatch(rp, p, 'SENIOR FEMENINO')
    );
    if (stillInAuthoritativeRoster) return false;
    const pTs = getPlayerUpdatedAtMs(p, 0);
    return pTs === 0 || (seniorMeta.cloudSyncedAtMs > 0 && pTs <= seniorMeta.cloudSyncedAtMs);
  };

  // 3. Filter deleted players & obsolete official baseline players
  const filtered = rawList.filter((p) => {
    if (!p || typeof p !== 'object' || !String(p.nombre || '').trim()) return false;
    if (isPlayerDeletedInScoutingOrTeams(p, params.scoutingDeletedList, params.teamDeletedByTeam)) {
      return false;
    }
    if (shouldSuppressObsoleteOfficialPlayer(p)) {
      return false;
    }
    return true;
  });

  // 4. Scoped deduplication (never collapse differing codjugador or differing teams)
  const deduped: any[] = [];
  for (const rawP of filtered) {
    const cleanNombre = String(rawP.nombre || '').trim();
    const rawApellidos = String(rawP.apellidos || '').trim();
    const cleanApellidos = rawApellidos === 'Marta Pulido' ? 'Pulido' : rawApellidos;
    const candidate = {
      ...rawP,
      nombre: cleanNombre,
      apellidos: cleanApellidos,
      foto_url: cleanPhotoUrl(rawP.foto_url),
    };
    const existingIdx = deduped.findIndex((existing) => isStrictScopedPlayerMatch(existing, candidate));
    if (existingIdx === -1) {
      deduped.push(candidate);
    } else {
      const existing = deduped[existingIdx];
      const existingTs = getPlayerUpdatedAtMs(existing, 0);
      const candidateTs = getPlayerUpdatedAtMs(candidate, 0);
      const candidateWins = candidateTs > existingTs;
      const primary = candidateWins ? candidate : existing;
      const secondary = candidateWins ? existing : candidate;
      const baseMerged = mergePlayerRecordFieldsPreservingValidValues(primary, secondary);
      deduped[existingIdx] = {
        ...baseMerged,
        foto_url: cleanPhotoUrl(primary.foto_url) || cleanPhotoUrl(secondary.foto_url),
        attributes:
          Array.isArray(primary.attributes) && primary.attributes.length > 0
            ? primary.attributes
            : secondary.attributes,
      };
    }
  }

  // 5. Merge official Senior Femenino players ONLY when non-deleted AND allowed by authoritative cloud meta
  for (const oj of params.officialSeniorPlayers || []) {
    if (isPlayerDeletedInScoutingOrTeams(oj, params.scoutingDeletedList, params.teamDeletedByTeam)) {
      continue;
    }
    if (seniorMeta?.authoritative) {
      const stillInAuthoritativeRoster = seniorRoster.some((rp) =>
        isStrictScopedPlayerMatch(rp, oj, 'SENIOR FEMENINO')
      );
      if (!stillInAuthoritativeRoster) continue;
    }
    const existingIdx = deduped.findIndex((p) => isStrictScopedPlayerMatch(p, oj, 'SENIOR FEMENINO'));
    if (existingIdx === -1) {
      deduped.push({ ...oj, foto_url: cleanPhotoUrl(oj.foto_url) });
    } else if (!cleanPhotoUrl(deduped[existingIdx].foto_url) && oj.foto_url) {
      deduped[existingIdx].foto_url = cleanPhotoUrl(oj.foto_url);
    }
  }

  return deduped as T[];
}

export function applyLocalPlayerDeletionTombstones(params: {
  playerId: string;
  target?: {
    id?: string;
    codjugador?: string;
    nombre?: string;
    apellidos?: string;
    equipo_asignado?: string;
  } | null;
  deletedAtMs?: number;
}): { affectedTeams: string[] } {
  const { playerId, target } = params;
  const deletedAtMs = params.deletedAtMs || Date.now();
  const affectedTeamsSet = new Set<string>();
  const targetTeam = String(target?.equipo_asignado || '').trim();
  const targetNormKey = target ? normalizePlayerNameKey(target.nombre, target.apellidos) : '';

  if (typeof localStorage === 'undefined') {
    return { affectedTeams: targetTeam ? [targetTeam] : [] };
  }

  // 1. Update scouting_deleted_players with ID (and normalized name when available)
  const scoutingDel = getScoutingDeletedList();
  if (!scoutingDel.includes(playerId)) scoutingDel.push(playerId);
  saveScoutingDeletedList(scoutingDel);

  // 2. Scan all team_roster_* keys (excluding team_roster_cloud_meta_*) for strict ID/team matches
  const rosterKeysToProcess: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (isTeamRosterStorageKey(k)) {
      rosterKeysToProcess.push(k!);
    }
  }

  for (const rosterKey of rosterKeysToProcess) {
    const rosterTeam = rosterKey.replace('team_roster_', '').trim();
    if (!rosterTeam) continue;
    try {
      const raw = localStorage.getItem(rosterKey);
      const rosterArr: any[] = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(rosterArr)) continue;

      const isSameTargetTeam =
        Boolean(targetTeam) && normalizeTeamCompareKey(rosterTeam) === normalizeTeamCompareKey(targetTeam);

      let removedFromThisRoster = false;
      const matchedTombstones: DeletedPlayerTombstone[] = [];
      const filteredRoster = rosterArr.filter((p: any) => {
        if (!p || typeof p !== 'object') return false;
        const exactIdMatch = Boolean(p.id && String(p.id) === String(playerId));
        const scopedMatch =
          Boolean(isSameTargetTeam && target) && isStrictScopedPlayerMatch(p, target, rosterTeam);
        if (exactIdMatch || scopedMatch) {
          removedFromThisRoster = true;
          const pNorm = normalizePlayerNameKey(p.nombre, p.apellidos);
          matchedTombstones.push({
            id: p.id ? String(p.id) : playerId,
            ...(p.codjugador ? { codjugador: String(p.codjugador) } : {}),
            fullName: pNorm || targetNormKey,
            deletedAtMs,
          });
          return false;
        }
        return true;
      });

      if (removedFromThisRoster) {
        localStorage.setItem(rosterKey, JSON.stringify(filteredRoster));
        const existingTombstones = getTeamRosterDeletedTombstones(rosterTeam);
        saveTeamRosterDeletedTombstones(
          rosterTeam,
          mergeDeletedPlayerTombstones(existingTombstones, matchedTombstones)
        );
        affectedTeamsSet.add(rosterTeam);
      }
    } catch {}
  }

  // Always record tombstone with deletedAtMs for targetTeam even if roster was not cached yet locally
  if (targetTeam) {
    const existingTombstones = getTeamRosterDeletedTombstones(targetTeam);
    const simpleFullName = target
      ? `${String(target.nombre || '').trim()} ${String(target.apellidos || '').trim()}`.trim().toLowerCase()
      : '';
    const extraTombstones: DeletedPlayerTombstone[] = [
      {
        id: playerId,
        ...(target?.codjugador ? { codjugador: String(target.codjugador) } : {}),
        fullName: targetNormKey || simpleFullName,
        deletedAtMs,
      },
    ];
    if (simpleFullName && simpleFullName !== targetNormKey) {
      extraTombstones.push({
        id: playerId,
        ...(target?.codjugador ? { codjugador: String(target.codjugador) } : {}),
        fullName: simpleFullName,
        deletedAtMs,
      });
    }
    saveTeamRosterDeletedTombstones(
      targetTeam,
      mergeDeletedPlayerTombstones(existingTombstones, extraTombstones)
    );
    affectedTeamsSet.add(targetTeam);
  }

  return { affectedTeams: Array.from(affectedTeamsSet) };
}

