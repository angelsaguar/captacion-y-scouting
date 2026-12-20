import {
  isRffmIndexedDbAvailable,
  PLAYER_POSITIONS_STORE,
  rffmIdbGetAll,
  rffmIdbPutAndVerify,
} from '@/lib/fileStorage';
import { getScopeParamsForTeam } from '@/lib/rffmPlayerStatsStore';
import { TeamCompetitionConfig } from '@/types/competitions';
import { RffmPlayerScopeParams } from '@/types/rffmPlayerStats';
import { RivalTeam } from '@/types/rivals';

export type PlayerPositionCode =
  | 'POR'
  | 'DFC'
  | 'LD'
  | 'LI'
  | 'MCD'
  | 'MC'
  | 'MCO'
  | 'ED'
  | 'EI'
  | 'DC';

export interface PlayerPositionOption {
  code: PlayerPositionCode;
  label: string;
  shortLabel: string;
  line: 'gk' | 'def' | 'dm' | 'mid' | 'att';
}

export const PLAYER_POSITION_OPTIONS: readonly PlayerPositionOption[] = [
  { code: 'POR', label: 'Portera (POR)', shortLabel: 'Portera', line: 'gk' },
  { code: 'DFC', label: 'Central (DFC)', shortLabel: 'Central', line: 'def' },
  { code: 'LD', label: 'Lateral derecha (LD)', shortLabel: 'Lat. Dcha', line: 'def' },
  { code: 'LI', label: 'Lateral izquierda (LI)', shortLabel: 'Lat. Izda', line: 'def' },
  { code: 'MCD', label: 'Mediocentro defensiva (MCD)', shortLabel: 'MC Def.', line: 'dm' },
  { code: 'MC', label: 'Mediocentro (MC)', shortLabel: 'Mediocentro', line: 'mid' },
  { code: 'MCO', label: 'Mediocentro ofensiva (MCO)', shortLabel: 'MC Of.', line: 'mid' },
  { code: 'ED', label: 'Extremo derecha (ED)', shortLabel: 'Ext. Dcha', line: 'att' },
  { code: 'EI', label: 'Extremo izquierda (EI)', shortLabel: 'Ext. Izda', line: 'att' },
  { code: 'DC', label: 'Delantera (DC)', shortLabel: 'Delantera', line: 'att' },
] as const;

const VALID_POSITION_CODES = new Set<string>(PLAYER_POSITION_OPTIONS.map((o) => o.code));

export function isValidPlayerPositionCode(value: unknown): value is PlayerPositionCode {
  return typeof value === 'string' && VALID_POSITION_CODES.has(value);
}

export function getPlayerPositionOption(code: PlayerPositionCode | null | undefined): PlayerPositionOption | null {
  if (!code) return null;
  return PLAYER_POSITION_OPTIONS.find((o) => o.code === code) ?? null;
}

export interface StoredPlayerPositionEntry {
  codjugador: string;
  position: PlayerPositionCode;
  updatedAt: string;
}

export interface ScopedPlayerPositionsDoc {
  positionScopeKey: string;
  temporadaId: string;
  competicionId: string;
  grupoId: string;
  canonicalTeamKey: string;
  teamDisplayName: string;
  positionsByCodjugador: Record<string, StoredPlayerPositionEntry>;
  updatedAt: string;
}

export const PLAYER_POSITIONS_UPDATED_EVENT = 'afe:player-positions-updated';

const positionsMemoryCache = new Map<string, ScopedPlayerPositionsDoc>();
let positionsHydrated = false;
let positionsHydratePromise: Promise<{ hydratedCount: number }> | null = null;

export function buildPlayerPositionScopeKey(scope: RffmPlayerScopeParams): string {
  const temp = String(scope.temporadaId || '').trim() || 'default';
  const comp = String(scope.competicionId || '').trim() || 'default';
  const grp = String(scope.grupoId || '').trim() || 'default';
  const team = String(scope.canonicalTeamKey || '').trim() || 'team';
  return `pos::t${temp}::c${comp}::g${grp}::${team}`;
}

export function buildPlayerPositionScopeParams(
  competitionConfig: TeamCompetitionConfig,
  targetTeam: RivalTeam
): RffmPlayerScopeParams {
  return getScopeParamsForTeam(competitionConfig, targetTeam);
}

/**
 * Identificador persistente basado exclusivamente en `codjugador` de actas RFFM.
 * Nunca utiliza el dorsal (los dorsales cambian entre jornadas).
 * Si un registro legado careciera de `codjugador`, utiliza `playerKey` como último recurso.
 */
export function resolvePlayerPositionIdentifier(player: {
  codjugador?: string | null;
  playerKey?: string | null;
}): string {
  const cod = String(player.codjugador || '').trim();
  if (cod) return cod;
  const pKey = String(player.playerKey || '').trim();
  if (pKey.startsWith('rffm:')) {
    const stripped = pKey.slice(5).trim();
    if (stripped) return stripped;
  }
  return pKey;
}

function dispatchPositionsUpdatedEvent(detail: {
  positionScopeKey?: string;
  hydrated?: boolean;
}): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(PLAYER_POSITIONS_UPDATED_EVENT, { detail }));
    } catch {
      // Ignore event errors in non-DOM runtimes
    }
  }
}

export function isPlayerPositionsHydrated(): boolean {
  return positionsHydrated;
}

export async function hydratePlayerPositionsFromIndexedDb(): Promise<{
  hydratedCount: number;
}> {
  if (positionsHydratePromise) {
    return positionsHydratePromise;
  }

  positionsHydratePromise = (async () => {
    try {
      if (!isRffmIndexedDbAvailable()) {
        positionsHydrated = true;
        return { hydratedCount: 0 };
      }

      const docs = await rffmIdbGetAll<ScopedPlayerPositionsDoc>(PLAYER_POSITIONS_STORE);
      let hydratedCount = 0;

      for (const doc of docs) {
        if (!doc || !doc.positionScopeKey || typeof doc.positionsByCodjugador !== 'object') {
          continue;
        }
        const existing = positionsMemoryCache.get(doc.positionScopeKey);
        if (!existing) {
          positionsMemoryCache.set(doc.positionScopeKey, doc);
          hydratedCount += 1;
        } else {
          // Mezcla segura conservando siempre la edición más reciente por jugadora
          const mergedEntries: Record<string, StoredPlayerPositionEntry> = {
            ...doc.positionsByCodjugador,
          };
          for (const [key, localEntry] of Object.entries(existing.positionsByCodjugador || {})) {
            const remoteEntry = mergedEntries[key];
            if (!remoteEntry || localEntry.updatedAt >= remoteEntry.updatedAt) {
              mergedEntries[key] = localEntry;
            }
          }
          positionsMemoryCache.set(doc.positionScopeKey, {
            ...doc,
            ...existing,
            positionsByCodjugador: mergedEntries,
            updatedAt:
              existing.updatedAt >= doc.updatedAt ? existing.updatedAt : doc.updatedAt,
          });
          hydratedCount += 1;
        }
      }

      positionsHydrated = true;
      if (hydratedCount > 0) {
        dispatchPositionsUpdatedEvent({ hydrated: true });
      }
      return { hydratedCount };
    } catch {
      positionsHydrated = true;
      return { hydratedCount: 0 };
    } finally {
      positionsHydratePromise = null;
    }
  })();

  return positionsHydratePromise;
}

export function loadScopedPlayerPositions(
  scope: RffmPlayerScopeParams | null | undefined
): Record<string, PlayerPositionCode> {
  if (!scope) return {};
  const scopeKey = buildPlayerPositionScopeKey(scope);
  const doc = positionsMemoryCache.get(scopeKey);
  if (!doc || !doc.positionsByCodjugador) return {};

  const result: Record<string, PlayerPositionCode> = {};
  for (const [codKey, entry] of Object.entries(doc.positionsByCodjugador)) {
    if (entry && isValidPlayerPositionCode(entry.position)) {
      result[codKey] = entry.position;
    }
  }
  return result;
}

export function getPlayerAssignedPosition(
  positionsMap: Record<string, PlayerPositionCode> | null | undefined,
  player: { codjugador?: string | null; playerKey?: string | null }
): PlayerPositionCode | null {
  if (!positionsMap) return null;
  const id = resolvePlayerPositionIdentifier(player);
  if (!id) return null;
  const direct = positionsMap[id];
  if (isValidPlayerPositionCode(direct)) return direct;
  if (player.playerKey && isValidPlayerPositionCode(positionsMap[player.playerKey])) {
    return positionsMap[player.playerKey];
  }
  return null;
}

export async function savePlayerPositionAsync(params: {
  scope: RffmPlayerScopeParams;
  teamDisplayName: string;
  player: { codjugador?: string | null; playerKey?: string | null };
  position: PlayerPositionCode | null;
}): Promise<{
  saved: boolean;
  persistedToIndexedDb: boolean;
  codjugador: string;
  position: PlayerPositionCode | null;
  updatedAt: string;
}> {
  const { scope, teamDisplayName, player, position } = params;
  const codjugador = resolvePlayerPositionIdentifier(player);
  const nowIso = new Date().toISOString();

  if (!codjugador) {
    return {
      saved: false,
      persistedToIndexedDb: false,
      codjugador: '',
      position: null,
      updatedAt: nowIso,
    };
  }

  if (position !== null && !isValidPlayerPositionCode(position)) {
    return {
      saved: false,
      persistedToIndexedDb: false,
      codjugador,
      position: null,
      updatedAt: nowIso,
    };
  }

  const positionScopeKey = buildPlayerPositionScopeKey(scope);
  const prevDoc = positionsMemoryCache.get(positionScopeKey);
  const nextEntries: Record<string, StoredPlayerPositionEntry> = {
    ...(prevDoc?.positionsByCodjugador || {}),
  };

  if (position === null) {
    delete nextEntries[codjugador];
    if (player.playerKey && player.playerKey !== codjugador) {
      delete nextEntries[player.playerKey];
    }
  } else {
    nextEntries[codjugador] = {
      codjugador,
      position,
      updatedAt: nowIso,
    };
  }

  const nextDoc: ScopedPlayerPositionsDoc = {
    positionScopeKey,
    temporadaId: String(scope.temporadaId || '').trim(),
    competicionId: String(scope.competicionId || '').trim(),
    grupoId: String(scope.grupoId || '').trim(),
    canonicalTeamKey: String(scope.canonicalTeamKey || '').trim(),
    teamDisplayName: String(teamDisplayName || '').trim(),
    positionsByCodjugador: nextEntries,
    updatedAt: nowIso,
  };

  positionsMemoryCache.set(positionScopeKey, nextDoc);
  dispatchPositionsUpdatedEvent({ positionScopeKey });

  let persistedToIndexedDb = false;
  if (isRffmIndexedDbAvailable()) {
    try {
      await rffmIdbPutAndVerify<ScopedPlayerPositionsDoc>(
        PLAYER_POSITIONS_STORE,
        positionScopeKey,
        nextDoc,
        (stored) => {
          if (!stored || stored.positionScopeKey !== positionScopeKey) return false;
          if (position === null) {
            return !stored.positionsByCodjugador?.[codjugador];
          }
          return stored.positionsByCodjugador?.[codjugador]?.position === position;
        }
      );
      persistedToIndexedDb = true;
    } catch {
      persistedToIndexedDb = false;
    }
  }

  return {
    saved: true,
    persistedToIndexedDb,
    codjugador,
    position,
    updatedAt: nowIso,
  };
}

export function resetPlayerPositionsMemoryCacheForTests(): void {
  positionsMemoryCache.clear();
  positionsHydrated = false;
  positionsHydratePromise = null;
}
