import { Player, PlayerStatus } from '@/types';
import { generateUUID, normalizePlayerNameKey } from '@/lib/utils';
import {
  isRffmIndexedDbAvailable,
  RffmIdbTxBatchOp,
  rffmIdbGet,
  rffmIdbGetAll,
  rffmIdbRunBatchTransaction,
  SCOUTING_PLAYERS_META_STORE,
  SCOUTING_PLAYERS_STORE,
} from '@/lib/fileStorage';
import { assertCanDeleteIfActorActive } from '@/lib/permissions';
import { isStrictScopedPlayerMatch } from '@/lib/rosterSync';

export const SCOUTING_LOCAL_PLAYERS_LEGACY_KEY = 'scouting_local_players';
export const SCOUTING_META_KEY = 'scouting_local_players_v1';
export const SCOUTING_PLAYERS_UPDATED_EVENT = 'scouting_local_players_updated';

export interface ScoutingPlayersMeta {
  metaKey: string;
  count: number;
  checksum: string;
  migratedFromLocalStorage: boolean;
  migratedAt?: string;
  updatedAt: string;
}

export interface ScoutingMigrationResult {
  hydratedCount: number;
  migratedCount: number;
  verified: boolean;
  legacyRemoved: boolean;
  checksum: string;
}

export interface ScoutingWriteResult {
  ok: boolean;
  player?: Player;
  playersCount: number;
  persistedToIdb: boolean;
  error: string | null;
}

let memoryPlayers: Player[] | null = null;
let lastMeta: ScoutingPlayersMeta | null = null;
let lastSeenStorageRef: unknown = undefined;
let hydrationPromise: Promise<ScoutingMigrationResult> | null = null;
let hydrationCompleted = false;
let writeQueue: Promise<void> = Promise.resolve();

function enqueueScoutingWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(
    () => task(),
    () => task()
  );
  writeQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function getSafeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function syncMemorySessionWithStorage(): void {
  const currentStorage = getSafeLocalStorage();
  if (lastSeenStorageRef !== currentStorage) {
    memoryPlayers = null;
    lastMeta = null;
    hydrationPromise = null;
    hydrationCompleted = false;
    writeQueue = Promise.resolve();
    lastSeenStorageRef = currentStorage;
  }
}

export function resetScoutingPlayersMemoryCacheForTests(): void {
  memoryPlayers = null;
  lastMeta = null;
  hydrationPromise = null;
  hydrationCompleted = false;
  writeQueue = Promise.resolve();
  lastSeenStorageRef = getSafeLocalStorage();
}

export function resetScoutingPlayersMemoryCacheOnLogout(): void {
  memoryPlayers = null;
  lastMeta = null;
  hydrationPromise = null;
  hydrationCompleted = false;
  writeQueue = Promise.resolve();
}

export function isScoutingPlayersHydrated(): boolean {
  syncMemorySessionWithStorage();
  if (!isRffmIndexedDbAvailable()) return true;
  return hydrationCompleted;
}

function clonePlayerRecord(p: Player): Player {
  return {
    ...p,
    attributes: Array.isArray(p.attributes)
      ? p.attributes.map((a) => ({ ...a }))
      : p.attributes,
    tags: Array.isArray(p.tags) ? [...p.tags] : p.tags,
  };
}

function stableSortValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(stableSortValue);
  }
  if (val && typeof val === 'object') {
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(val as Record<string, unknown>).sort();
    for (const k of keys) {
      const v = (val as Record<string, unknown>)[k];
      if (v !== undefined) {
        sorted[k] = stableSortValue(v);
      }
    }
    return sorted;
  }
  return val;
}

export function computeScoutingPlayersChecksum(players: Player[]): string {
  const sorted = [...(players || [])].sort((a, b) => {
    const idCmp = String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
    if (idCmp !== 0) return idCmp;
    return normalizePlayerNameKey(a?.nombre, a?.apellidos).localeCompare(
      normalizePlayerNameKey(b?.nombre, b?.apellidos)
    );
  });

  const payload = JSON.stringify(sorted.map((p) => stableSortValue(p)));
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < payload.length; i++) {
    const code = payload.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ ((i & 0xff) + 17);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `fnv1a_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0)
    .toString(16)
    .padStart(8, '0')}_${sorted.length}`;
}

function readLegacyLocalStoragePlayers(): {
  present: boolean;
  valid: boolean;
  players: Player[];
} {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return { present: false, valid: true, players: [] };
  }
  try {
    const raw = storage.getItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY);
    if (raw === null) {
      return { present: false, valid: true, players: [] };
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { present: true, valid: false, players: [] };
    }
    const normalized = parsed
      .filter((item) => item && typeof item === 'object')
      .map((item) => ensureValidPlayerId(item as Player));
    return { present: true, valid: true, players: normalized };
  } catch {
    return { present: true, valid: false, players: [] };
  }
}

function ensureValidPlayerId(player: Partial<Player> & Record<string, any>): Player {
  const rawId = String(player.id ?? '').trim();
  const id = rawId || generateUUID();
  return {
    ...(player as Player),
    id,
  };
}

function getRecordTimestampMs(player: any): number {
  const updated = player?.updated_at ? Date.parse(String(player.updated_at)) : NaN;
  if (Number.isFinite(updated)) return updated;
  const created = player?.created_at ? Date.parse(String(player.created_at)) : NaN;
  if (Number.isFinite(created)) return created;
  return 0;
}

function mergeTwoPlayerRecords(existing: Player, incoming: Player): Player {
  const existingTs = getRecordTimestampMs(existing);
  const incomingTs = getRecordTimestampMs(incoming);
  const preferIncoming = incomingTs > existingTs;

  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;

  const mergedAttrs =
    Array.isArray(primary.attributes) && primary.attributes.length > 0
      ? primary.attributes
      : Array.isArray(secondary.attributes) && secondary.attributes.length > 0
        ? secondary.attributes
        : primary.attributes ?? secondary.attributes;

  const primaryFoto = typeof primary.foto_url === 'string' ? primary.foto_url.trim() : '';
  const secondaryFoto = typeof secondary.foto_url === 'string' ? secondary.foto_url.trim() : '';

  const primaryObs = typeof primary.observaciones === 'string' ? primary.observaciones.trim() : '';
  const secondaryObs = typeof secondary.observaciones === 'string' ? secondary.observaciones.trim() : '';

  const primaryTeam = typeof primary.equipo_asignado === 'string' ? primary.equipo_asignado.trim() : '';
  const secondaryTeam = typeof secondary.equipo_asignado === 'string' ? secondary.equipo_asignado.trim() : '';

  return clonePlayerRecord({
    ...secondary,
    ...primary,
    id: primary.id || secondary.id,
    foto_url: primaryFoto || secondaryFoto || '',
    observaciones: primaryObs || secondaryObs || primary.observaciones || secondary.observaciones,
    equipo_asignado: primaryTeam || secondaryTeam || primary.equipo_asignado || secondary.equipo_asignado,
    attributes: mergedAttrs,
  });
}

function findPlayerIndex(list: Player[], target: Partial<Player>): number {
  const targetId = String(target.id ?? '').trim();
  if (targetId) {
    const byExactId = list.findIndex((p) => String(p?.id ?? '').trim() === targetId);
    if (byExactId >= 0) return byExactId;
    const lowerId = targetId.toLowerCase();
    const byLowerId = list.findIndex(
      (p) => String(p?.id ?? '').trim().toLowerCase() === lowerId
    );
    if (byLowerId >= 0) return byLowerId;
  }
  const targetTeam = String((target as any)?.equipo_asignado ?? '').trim();
  const hasSurname = Boolean(String(target.apellidos ?? '').trim());
  if (hasSurname) {
    const scopedIdx = list.findIndex((p) =>
      isStrictScopedPlayerMatch(p, target, targetTeam || undefined)
    );
    if (scopedIdx >= 0) return scopedIdx;
  }
  const targetKey = normalizePlayerNameKey(target.nombre, target.apellidos);
  if (targetKey && hasSurname) {
    return list.findIndex((p) => {
      const pTeam = String((p as any)?.equipo_asignado ?? '').trim();
      if (targetTeam && pTeam && targetTeam.toUpperCase() !== pTeam.toUpperCase()) return false;
      return Boolean(String(p?.apellidos ?? '').trim()) && normalizePlayerNameKey(p?.nombre, p?.apellidos) === targetKey;
    });
  }
  return -1;
}

function mergeIdbAndLegacyPlayers(idbPlayers: Player[], legacyPlayers: Player[]): Player[] {
  const result: Player[] = idbPlayers.map((p) => clonePlayerRecord(ensureValidPlayerId(p)));
  for (const legacyPlayer of legacyPlayers) {
    const normalizedLegacy = ensureValidPlayerId(legacyPlayer);
    const idx = findPlayerIndex(result, normalizedLegacy);
    if (idx >= 0) {
      result[idx] = mergeTwoPlayerRecords(result[idx], normalizedLegacy);
    } else {
      result.push(clonePlayerRecord(normalizedLegacy));
    }
  }
  return result;
}

function verifyMigrationIntegrity(
  expectedPlayers: Player[],
  expectedChecksum: string,
  readBackPlayers: Player[],
  readBackMeta: ScoutingPlayersMeta | null
): boolean {
  if (!Array.isArray(readBackPlayers)) return false;
  if (readBackPlayers.length !== expectedPlayers.length) return false;
  const actualChecksum = computeScoutingPlayersChecksum(readBackPlayers);
  if (actualChecksum !== expectedChecksum) return false;
  if (
    !readBackMeta ||
    readBackMeta.count !== expectedPlayers.length ||
    readBackMeta.checksum !== expectedChecksum
  ) {
    return false;
  }

  const byId = new Map<string, Player>();
  for (const p of readBackPlayers) {
    if (p?.id) byId.set(String(p.id), p);
  }
  for (const expected of expectedPlayers) {
    const stored = byId.get(String(expected.id));
    if (!stored) return false;
    if ((stored.estado ?? '') !== (expected.estado ?? '')) return false;
    if ((stored.equipo_asignado ?? '') !== (expected.equipo_asignado ?? '')) return false;
    if ((stored.foto_url ?? '') !== (expected.foto_url ?? '')) return false;
    if ((stored.observaciones ?? '') !== (expected.observaciones ?? '')) return false;
    const expectedAttrsLen = Array.isArray(expected.attributes) ? expected.attributes.length : 0;
    const storedAttrsLen = Array.isArray(stored.attributes) ? stored.attributes.length : 0;
    if (storedAttrsLen !== expectedAttrsLen) return false;
  }
  return true;
}

function dispatchScoutingUpdated(detail?: any): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(SCOUTING_PLAYERS_UPDATED_EVENT, { detail }));
  } catch {
    // Ignore event errors in non-browser tests
  }
}

/**
 * Lectura síncrona compatible con los componentes actuales.
 * Usa caché en memoria y hace bootstrap síncrono desde localStorage si la hidratación IDB aún no terminó.
 */
export function getScoutingLocalPlayers(): Player[] {
  syncMemorySessionWithStorage();
  if (memoryPlayers !== null) {
    return memoryPlayers.map(clonePlayerRecord);
  }
  const legacy = readLegacyLocalStoragePlayers();
  if (legacy.valid && legacy.players.length > 0) {
    return legacy.players.map(clonePlayerRecord);
  }
  return [];
}

export async function hydrateScoutingLocalPlayersFromIndexedDb(): Promise<ScoutingMigrationResult> {
  syncMemorySessionWithStorage();
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async (): Promise<ScoutingMigrationResult> => {
    const storage = getSafeLocalStorage();
    const legacy = readLegacyLocalStoragePlayers();

    if (!isRffmIndexedDbAvailable()) {
      const fallbackList = legacy.valid ? legacy.players.map(clonePlayerRecord) : [];
      memoryPlayers = fallbackList;
      hydrationCompleted = true;
      return {
        hydratedCount: fallbackList.length,
        migratedCount: 0,
        verified: false,
        legacyRemoved: false,
        checksum: computeScoutingPlayersChecksum(fallbackList),
      };
    }

    try {
      const [idbRawPlayers, idbMeta] = await Promise.all([
        rffmIdbGetAll<Player>(SCOUTING_PLAYERS_STORE),
        rffmIdbGet<ScoutingPlayersMeta>(SCOUTING_PLAYERS_META_STORE, SCOUTING_META_KEY),
      ]);

      const idbPlayers = (Array.isArray(idbRawPlayers) ? idbRawPlayers : [])
        .filter((p) => p && typeof p === 'object')
        .map((p) => clonePlayerRecord(ensureValidPlayerId(p)));

      // Case 1: Legacy localStorage still has records to migrate/merge
      if (legacy.present && legacy.valid && legacy.players.length > 0) {
        const merged = mergeIdbAndLegacyPlayers(idbPlayers, legacy.players);
        const expectedChecksum = computeScoutingPlayersChecksum(merged);
        const nowIso = new Date().toISOString();
        const nextMeta: ScoutingPlayersMeta = {
          metaKey: SCOUTING_META_KEY,
          count: merged.length,
          checksum: expectedChecksum,
          migratedFromLocalStorage: true,
          migratedAt: idbMeta?.migratedAt || nowIso,
          updatedAt: nowIso,
        };

        const ops: RffmIdbTxBatchOp[] = merged.map((player) => ({
          storeName: SCOUTING_PLAYERS_STORE,
          type: 'put',
          record: player,
        }));
        ops.push({
          storeName: SCOUTING_PLAYERS_META_STORE,
          type: 'put',
          record: nextMeta,
        });

        await rffmIdbRunBatchTransaction(
          [SCOUTING_PLAYERS_STORE, SCOUTING_PLAYERS_META_STORE],
          ops
        );

        const [readBackPlayers, readBackMeta] = await Promise.all([
          rffmIdbGetAll<Player>(SCOUTING_PLAYERS_STORE),
          rffmIdbGet<ScoutingPlayersMeta>(SCOUTING_PLAYERS_META_STORE, SCOUTING_META_KEY),
        ]);

        const verified = verifyMigrationIntegrity(
          merged,
          expectedChecksum,
          readBackPlayers,
          readBackMeta
        );

        if (!verified) {
          // Keep legacy localStorage intact and allow retry when verification fails
          if (memoryPlayers === null) {
            memoryPlayers = merged.map(clonePlayerRecord);
          }
          hydrationCompleted = false;
          return {
            hydratedCount: merged.length,
            migratedCount: 0,
            verified: false,
            legacyRemoved: false,
            checksum: expectedChecksum,
          };
        }

        // Migration verified by count + checksum + field checks -> safe to clear heavy legacy localStorage key
        let legacyRemoved = false;
        if (storage) {
          try {
            storage.removeItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY);
            legacyRemoved = storage.getItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY) === null;
          } catch {
            legacyRemoved = false;
          }
        }

        memoryPlayers = readBackPlayers.map(clonePlayerRecord);
        lastMeta = readBackMeta;
        hydrationCompleted = true;
        dispatchScoutingUpdated({
          reason: 'migrated',
          count: memoryPlayers.length,
          checksum: expectedChecksum,
        });

        return {
          hydratedCount: memoryPlayers.length,
          migratedCount: legacy.players.length,
          verified: true,
          legacyRemoved,
          checksum: expectedChecksum,
        };
      }

      // Case 2: No legacy records (or empty legacy array), load directly from IndexedDB
      const idbChecksum = computeScoutingPlayersChecksum(idbPlayers);
      let legacyRemoved = false;
      if (legacy.present && legacy.valid && legacy.players.length === 0 && storage) {
        try {
          storage.removeItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY);
          legacyRemoved = true;
        } catch {
          legacyRemoved = false;
        }
      }

      const prevChecksum = memoryPlayers
        ? computeScoutingPlayersChecksum(memoryPlayers)
        : '';
      memoryPlayers = idbPlayers.map(clonePlayerRecord);
      lastMeta = idbMeta;
      hydrationCompleted = true;

      if (memoryPlayers.length > 0 && prevChecksum !== idbChecksum) {
        dispatchScoutingUpdated({
          reason: 'hydrated',
          count: memoryPlayers.length,
          checksum: idbChecksum,
        });
      }

      return {
        hydratedCount: memoryPlayers.length,
        migratedCount: 0,
        verified: true,
        legacyRemoved,
        checksum: idbChecksum,
      };
    } catch (err) {
      console.warn(
        'Scouting players IndexedDB hydration/migration failed; preserving legacy localStorage and allowing retry:',
        err
      );
      const fallbackList = legacy.valid ? legacy.players.map(clonePlayerRecord) : [];
      if (memoryPlayers === null) {
        memoryPlayers = fallbackList;
      }
      // Keep hydrationCompleted = false so .finally() clears hydrationPromise and allows retry
      hydrationCompleted = false;
      return {
        hydratedCount: memoryPlayers.length,
        migratedCount: 0,
        verified: false,
        legacyRemoved: false,
        checksum: computeScoutingPlayersChecksum(memoryPlayers),
      };
    }
  })().finally(() => {
    // Allow re-attempt if hydration failed before verifying, otherwise keep resolved
    if (!hydrationCompleted) {
      hydrationPromise = null;
    }
  });

  return hydrationPromise;
}

export async function ensureScoutingPlayersHydrated(): Promise<Player[]> {
  await hydrateScoutingLocalPlayersFromIndexedDb();
  return getScoutingLocalPlayers();
}

async function commitSinglePlayerTransaction(
  previousList: Player[],
  nextList: Player[],
  updatedPlayer: Player
): Promise<ScoutingWriteResult> {
  const checksum = computeScoutingPlayersChecksum(nextList);
  const nowIso = new Date().toISOString();
  const nextMeta: ScoutingPlayersMeta = {
    metaKey: SCOUTING_META_KEY,
    count: nextList.length,
    checksum,
    migratedFromLocalStorage: lastMeta?.migratedFromLocalStorage ?? true,
    migratedAt: lastMeta?.migratedAt ?? nowIso,
    updatedAt: nowIso,
  };

  if (isRffmIndexedDbAvailable()) {
    try {
      await rffmIdbRunBatchTransaction(
        [SCOUTING_PLAYERS_STORE, SCOUTING_PLAYERS_META_STORE],
        [
          {
            storeName: SCOUTING_PLAYERS_STORE,
            type: 'put',
            record: updatedPlayer,
          },
          {
            storeName: SCOUTING_PLAYERS_META_STORE,
            type: 'put',
            record: nextMeta,
          },
        ]
      );

      // Commit memory cache ONLY after IndexedDB transaction completes
      memoryPlayers = nextList.map(clonePlayerRecord);
      lastMeta = nextMeta;
      hydrationCompleted = true;
      dispatchScoutingUpdated({
        reason: 'single-update',
        playerId: updatedPlayer.id,
        count: nextList.length,
      });

      return {
        ok: true,
        player: clonePlayerRecord(updatedPlayer),
        playersCount: nextList.length,
        persistedToIdb: true,
        error: null,
      };
    } catch (err: any) {
      // Transactional rollback: preserve previousList untouched in memory & IDB
      memoryPlayers = previousList.map(clonePlayerRecord);
      const message =
        err?.message ||
        'No se pudo escribir en IndexedDB. Se conservaron los datos anteriores.';
      return {
        ok: false,
        playersCount: previousList.length,
        persistedToIdb: false,
        error: message,
      };
    }
  }

  // Fallback only when IndexedDB is unavailable in the environment
  const storage = getSafeLocalStorage();
  if (!storage) {
    memoryPlayers = nextList.map(clonePlayerRecord);
    return {
      ok: true,
      player: clonePlayerRecord(updatedPlayer),
      playersCount: nextList.length,
      persistedToIdb: false,
      error: null,
    };
  }

  try {
    storage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(nextList));
    memoryPlayers = nextList.map(clonePlayerRecord);
    dispatchScoutingUpdated({
      reason: 'single-update-fallback',
      playerId: updatedPlayer.id,
      count: nextList.length,
    });
    return {
      ok: true,
      player: clonePlayerRecord(updatedPlayer),
      playersCount: nextList.length,
      persistedToIdb: false,
      error: null,
    };
  } catch (err: any) {
    memoryPlayers = previousList.map(clonePlayerRecord);
    return {
      ok: false,
      playersCount: previousList.length,
      persistedToIdb: false,
      error: err?.message || 'Error al guardar en el almacenamiento local.',
    };
  }
}

/**
 * Actualiza exclusivamente el registro de la jugadora modificada al cambiar estado,
 * evitando reescribir las fotografías Base64 y atributos del resto de jugadoras.
 * Serializado mediante writeQueue para evitar condiciones de carrera.
 */
export async function updateScoutingPlayerStatus(
  player: Player,
  newStatus: PlayerStatus
): Promise<ScoutingWriteResult> {
  return enqueueScoutingWrite(async () => {
    await ensureScoutingPlayersHydrated();
    const previousList = (memoryPlayers ?? getScoutingLocalPlayers()).map(clonePlayerRecord);
    const nextList = previousList.map(clonePlayerRecord);
    const idx = findPlayerIndex(nextList, player);
    const nowIso = new Date().toISOString();

    let updatedRecord: Player;
    if (idx >= 0) {
      const existing = nextList[idx];
      const nextAttrs =
        Array.isArray(player.attributes) && player.attributes.length > 0
          ? player.attributes
          : existing.attributes;
      updatedRecord = clonePlayerRecord({
        ...existing,
        estado: newStatus,
        attributes: nextAttrs,
        updated_at: nowIso,
      } as Player & { updated_at: string });
      nextList[idx] = updatedRecord;
    } else {
      updatedRecord = clonePlayerRecord({
        ...ensureValidPlayerId(player),
        estado: newStatus,
        updated_at: nowIso,
      } as Player & { updated_at: string });
      nextList.push(updatedRecord);
    }

    return commitSinglePlayerTransaction(previousList, nextList, updatedRecord);
  });
}

/**
 * Inserta o actualiza una única jugadora en una transacción atómica sin reescribir el resto de registros.
 * Serializado mediante writeQueue para evitar sobrescribir cambios concurrentes de otras jugadoras.
 */
export async function upsertScoutingLocalPlayer(
  incoming: Partial<Omit<Player, 'estado' | 'lateralidad' | 'contacto_tipo'>> & Record<string, any>,
  options?: { prependIfNew?: boolean }
): Promise<ScoutingWriteResult> {
  return enqueueScoutingWrite(async () => {
    await ensureScoutingPlayersHydrated();
    const previousList = (memoryPlayers ?? getScoutingLocalPlayers()).map(clonePlayerRecord);
    const nextList = previousList.map(clonePlayerRecord);
    const idx = findPlayerIndex(nextList, incoming);
    const nowIso = new Date().toISOString();

    let updatedRecord: Player;
    if (idx >= 0) {
      const existing = nextList[idx];
      const nextAttrs =
        Array.isArray(incoming.attributes) && incoming.attributes.length > 0
          ? incoming.attributes
          : existing.attributes;
      const nextFoto =
        incoming.foto_url !== undefined
          ? incoming.foto_url || ''
          : existing.foto_url || '';

      updatedRecord = clonePlayerRecord({
        ...existing,
        ...incoming,
        id: existing.id || ensureValidPlayerId(incoming).id,
        foto_url: nextFoto,
        attributes: nextAttrs,
        updated_at: nowIso,
      } as Player & { updated_at: string });
      nextList[idx] = updatedRecord;
    } else {
      updatedRecord = clonePlayerRecord({
        ...ensureValidPlayerId(incoming),
        updated_at: nowIso,
      } as Player & { updated_at: string });
      if (options?.prependIfNew) {
        nextList.unshift(updatedRecord);
      } else {
        nextList.push(updatedRecord);
      }
    }

    return commitSinglePlayerTransaction(previousList, nextList, updatedRecord);
  });
}

/**
 * Elimina una jugadora del almacén activo `scouting_players` y de `memoryPlayers`,
 * manteniendo metadatos coherentes (count/checksum) sin afectar a otras jugadoras ni borrar tombstones.
 * Serializado mediante writeQueue.
 */
export async function deleteScoutingLocalPlayer(target: {
  id?: string;
  nombre?: string;
  apellidos?: string;
  equipo_asignado?: string;
}): Promise<ScoutingWriteResult> {
  assertCanDeleteIfActorActive('eliminar jugadores de scouting');
  return enqueueScoutingWrite(async () => {
    await ensureScoutingPlayersHydrated();
    const previousList = (memoryPlayers ?? getScoutingLocalPlayers()).map(clonePlayerRecord);
    const targetId = String(target?.id ?? '').trim();
    const targetLowerId = targetId.toLowerCase();
    const targetNameKey = normalizePlayerNameKey(target?.nombre, target?.apellidos);
    const targetTeamNorm = String(target?.equipo_asignado ?? '').trim().toUpperCase();

    const idsToDelete = new Set<string>();
    const nextList: Player[] = [];

    for (const p of previousList) {
      const pId = String(p?.id ?? '').trim();
      const matchesId = Boolean(targetId && pId && pId.toLowerCase() === targetLowerId);
      const pNameKey = normalizePlayerNameKey(p?.nombre, p?.apellidos);
      const pTeamNorm = String(p?.equipo_asignado ?? '').trim().toUpperCase();
      const teamCompatible = !targetTeamNorm || !pTeamNorm || pTeamNorm === targetTeamNorm;
      const matchesName = Boolean(targetNameKey && pNameKey === targetNameKey && teamCompatible);

      if (matchesId || matchesName) {
        if (pId) idsToDelete.add(pId);
      } else {
        nextList.push(clonePlayerRecord(p));
      }
    }

    if (idsToDelete.size === 0) {
      memoryPlayers = previousList.map(clonePlayerRecord);
      return {
        ok: true,
        playersCount: previousList.length,
        persistedToIdb: isRffmIndexedDbAvailable(),
        error: null,
      };
    }

    const checksum = computeScoutingPlayersChecksum(nextList);
    const nowIso = new Date().toISOString();
    const nextMeta: ScoutingPlayersMeta = {
      metaKey: SCOUTING_META_KEY,
      count: nextList.length,
      checksum,
      migratedFromLocalStorage: lastMeta?.migratedFromLocalStorage ?? true,
      migratedAt: lastMeta?.migratedAt ?? nowIso,
      updatedAt: nowIso,
    };

    if (isRffmIndexedDbAvailable()) {
      try {
        const ops: RffmIdbTxBatchOp[] = Array.from(idsToDelete).map((id) => ({
          storeName: SCOUTING_PLAYERS_STORE,
          type: 'delete',
          key: id,
        }));
        ops.push({
          storeName: SCOUTING_PLAYERS_META_STORE,
          type: 'put',
          record: nextMeta,
        });

        await rffmIdbRunBatchTransaction(
          [SCOUTING_PLAYERS_STORE, SCOUTING_PLAYERS_META_STORE],
          ops
        );

        memoryPlayers = nextList.map(clonePlayerRecord);
        lastMeta = nextMeta;
        hydrationCompleted = true;
        dispatchScoutingUpdated({
          reason: 'delete',
          playerId: targetId || targetNameKey,
          count: nextList.length,
          checksum,
        });

        return {
          ok: true,
          playersCount: nextList.length,
          persistedToIdb: true,
          error: null,
        };
      } catch (err: any) {
        memoryPlayers = previousList.map(clonePlayerRecord);
        return {
          ok: false,
          playersCount: previousList.length,
          persistedToIdb: false,
          error:
            err?.message ||
            'No se pudo eliminar la jugadora de IndexedDB. Se conservaron los datos anteriores.',
        };
      }
    }

    const storage = getSafeLocalStorage();
    if (!storage) {
      memoryPlayers = nextList.map(clonePlayerRecord);
      dispatchScoutingUpdated({
        reason: 'delete-memory',
        playerId: targetId || targetNameKey,
        count: nextList.length,
      });
      return {
        ok: true,
        playersCount: nextList.length,
        persistedToIdb: false,
        error: null,
      };
    }

    try {
      storage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(nextList));
      memoryPlayers = nextList.map(clonePlayerRecord);
      dispatchScoutingUpdated({
        reason: 'delete-fallback',
        playerId: targetId || targetNameKey,
        count: nextList.length,
      });
      return {
        ok: true,
        playersCount: nextList.length,
        persistedToIdb: false,
        error: null,
      };
    } catch (err: any) {
      memoryPlayers = previousList.map(clonePlayerRecord);
      return {
        ok: false,
        playersCount: previousList.length,
        persistedToIdb: false,
        error: err?.message || 'Error al eliminar la jugadora en el almacenamiento local.',
      };
    }
  });
}

/**
 * Reemplazo masivo transaccional (p. ej. saneamiento inicial en seedJugadoras.ts).
 * Serializado mediante writeQueue.
 */
export async function saveScoutingLocalPlayers(
  players: Player[]
): Promise<ScoutingWriteResult> {
  return enqueueScoutingWrite(async () => {
    await ensureScoutingPlayersHydrated();
    const previousList = (memoryPlayers ?? getScoutingLocalPlayers()).map(clonePlayerRecord);
    const nextList = (players || []).map((p) => clonePlayerRecord(ensureValidPlayerId(p)));
    const checksum = computeScoutingPlayersChecksum(nextList);
    const nowIso = new Date().toISOString();
    const nextMeta: ScoutingPlayersMeta = {
      metaKey: SCOUTING_META_KEY,
      count: nextList.length,
      checksum,
      migratedFromLocalStorage: lastMeta?.migratedFromLocalStorage ?? true,
      migratedAt: lastMeta?.migratedAt ?? nowIso,
      updatedAt: nowIso,
    };

    if (isRffmIndexedDbAvailable()) {
      try {
        const nextIds = new Set(nextList.map((p) => String(p.id)));
        const ops: RffmIdbTxBatchOp[] = [];
        for (const prev of previousList) {
          if (prev.id && !nextIds.has(String(prev.id))) {
            ops.push({
              storeName: SCOUTING_PLAYERS_STORE,
              type: 'delete',
              key: String(prev.id),
            });
          }
        }
        for (const p of nextList) {
          ops.push({
            storeName: SCOUTING_PLAYERS_STORE,
            type: 'put',
            record: p,
          });
        }
        ops.push({
          storeName: SCOUTING_PLAYERS_META_STORE,
          type: 'put',
          record: nextMeta,
        });

        await rffmIdbRunBatchTransaction(
          [SCOUTING_PLAYERS_STORE, SCOUTING_PLAYERS_META_STORE],
          ops
        );

        memoryPlayers = nextList.map(clonePlayerRecord);
        lastMeta = nextMeta;
        hydrationCompleted = true;
        dispatchScoutingUpdated({
          reason: 'bulk-save',
          count: nextList.length,
          checksum,
        });

        return {
          ok: true,
          playersCount: nextList.length,
          persistedToIdb: true,
          error: null,
        };
      } catch (err: any) {
        memoryPlayers = previousList.map(clonePlayerRecord);
        return {
          ok: false,
          playersCount: previousList.length,
          persistedToIdb: false,
          error: err?.message || 'Error al guardar jugadoras en IndexedDB.',
        };
      }
    }

    const storage = getSafeLocalStorage();
    if (!storage) {
      memoryPlayers = nextList.map(clonePlayerRecord);
      return {
        ok: true,
        playersCount: nextList.length,
        persistedToIdb: false,
        error: null,
      };
    }
    try {
      storage.setItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY, JSON.stringify(nextList));
      memoryPlayers = nextList.map(clonePlayerRecord);
      return {
        ok: true,
        playersCount: nextList.length,
        persistedToIdb: false,
        error: null,
      };
    } catch (err: any) {
      memoryPlayers = previousList.map(clonePlayerRecord);
      return {
        ok: false,
        playersCount: previousList.length,
        persistedToIdb: false,
        error: err?.message || 'Error al guardar jugadoras en localStorage.',
      };
    }
  });
}

export async function getScoutingPlayersStorageDiagnostics(): Promise<{
  idbAvailable: boolean;
  hydrated: boolean;
  memoryCount: number;
  idbCount: number;
  checksum: string;
  meta: ScoutingPlayersMeta | null;
  legacyStillPresent: boolean;
}> {
  syncMemorySessionWithStorage();
  const storage = getSafeLocalStorage();
  const legacyStillPresent = Boolean(
    storage && storage.getItem(SCOUTING_LOCAL_PLAYERS_LEGACY_KEY) !== null
  );
  if (!isRffmIndexedDbAvailable()) {
    const list = getScoutingLocalPlayers();
    return {
      idbAvailable: false,
      hydrated: hydrationCompleted,
      memoryCount: list.length,
      idbCount: 0,
      checksum: computeScoutingPlayersChecksum(list),
      meta: lastMeta,
      legacyStillPresent,
    };
  }
  const [idbList, meta] = await Promise.all([
    rffmIdbGetAll<Player>(SCOUTING_PLAYERS_STORE),
    rffmIdbGet<ScoutingPlayersMeta>(SCOUTING_PLAYERS_META_STORE, SCOUTING_META_KEY),
  ]);
  return {
    idbAvailable: true,
    hydrated: hydrationCompleted,
    memoryCount: memoryPlayers ? memoryPlayers.length : 0,
    idbCount: idbList.length,
    checksum: computeScoutingPlayersChecksum(idbList),
    meta,
    legacyStillPresent,
  };
}
