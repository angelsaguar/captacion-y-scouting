import { CLUB_TEAM_REGISTRY, Player } from '@/types';

export interface PlayersFilterCriteria {
  search?: string;
  status?: string;
  position?: string;
  lateralidad?: string;
  birthYear?: string;
  equipoAsignado?: string;
  equipoActual?: string;
  observador?: string;
}

export function normalizeFilterValue(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const TEAM_ALIAS_TO_CANONICAL_ID = (() => {
  const map = new Map<string, string>();
  for (const team of CLUB_TEAM_REGISTRY) {
    const canonicalId = normalizeFilterValue(team.teamId);
    map.set(canonicalId, canonicalId);
    map.set(normalizeFilterValue(team.code), canonicalId);
    map.set(normalizeFilterValue(team.displayName), canonicalId);
    for (const alias of team.aliases) {
      map.set(normalizeFilterValue(alias), canonicalId);
    }
  }
  return map;
})();

/**
 * Resuelve exclusivamente el equipo asignado del club (`equipo_asignado`).
 * Nunca mezcla `equipo_actual` ni otros campos de procedencia.
 */
export function resolveAssignedClubTeamKey(value: unknown): string {
  const norm = normalizeFilterValue(value);
  if (!norm || norm === 'none' || norm === 'sin asignar' || norm === 'sin_asignar') {
    return '';
  }
  return TEAM_ALIAS_TO_CANONICAL_ID.get(norm) ?? norm;
}

export function resolvePlayerStatusValue(player: Player): string {
  const rawStatus =
    player.estado ??
    (player as any).estado_captacion ??
    (player as any).estadoCaptacion ??
    '';
  return normalizeFilterValue(rawStatus);
}

const POSITION_GROUP_ALIASES: Record<string, string> = {
  portero: 'portero',
  portera: 'portero',
  por: 'portero',
  central: 'central',
  dfc: 'central',
  lateral: 'lateral',
  'lateral derecho': 'lateral',
  'lateral izquierdo': 'lateral',
  'lateral derecha': 'lateral',
  'lateral izquierda': 'lateral',
  ld: 'lateral',
  li: 'lateral',
  'medio centro defensivo': 'medio centro defensivo',
  'mediocentro defensivo': 'medio centro defensivo',
  'mediocentro defensiva': 'medio centro defensivo',
  pivote: 'medio centro defensivo',
  mcd: 'medio centro defensivo',
  interior: 'interior',
  mediocampista: 'interior',
  mediocentro: 'interior',
  mc: 'interior',
  'media punta': 'media punta',
  mediapunta: 'media punta',
  'mediocentro ofensivo': 'media punta',
  'mediocentro ofensiva': 'media punta',
  mco: 'media punta',
  mp: 'media punta',
  extremo: 'extremo',
  'extremo derecho': 'extremo',
  'extremo izquierdo': 'extremo',
  'extremo derecha': 'extremo',
  'extremo izquierda': 'extremo',
  'extrema derecha': 'extremo',
  'extrema izquierda': 'extremo',
  ed: 'extremo',
  ei: 'extremo',
  delantero: 'delantero',
  delantera: 'delantero',
  punta: 'delantero',
  dc: 'delantero',
};

export function resolveCanonicalPositionFilterGroup(value: unknown): string {
  const norm = normalizeFilterValue(value);
  if (!norm) return '';
  return POSITION_GROUP_ALIASES[norm] ?? norm;
}

export function resolveBirthYearValue(player: Player): string {
  const rawYear = player.anio_nacimiento;
  if (rawYear !== null && rawYear !== undefined && String(rawYear).trim() !== '') {
    const parsed = Number(rawYear);
    if (Number.isFinite(parsed) && parsed > 0) {
      return String(Math.trunc(parsed));
    }
    return normalizeFilterValue(rawYear);
  }
  const birthDate = String(player.fecha_nacimiento ?? '').trim();
  const yearMatch = birthDate.match(/(19|20)\d{2}/);
  return yearMatch ? yearMatch[0] : '';
}

export function matchesPlayerFilters(
  player: Player,
  criteria: PlayersFilterCriteria
): boolean {
  // 1. Estado de captación (coincidencia exacta normalizada)
  const targetStatus = normalizeFilterValue(criteria.status);
  if (targetStatus) {
    const playerStatus = resolvePlayerStatusValue(player);
    if (!playerStatus || playerStatus !== targetStatus) {
      return false;
    }
  }

  // 2. Equipo asignado del club (exclusivamente `equipo_asignado`, nunca `equipo_actual`)
  const rawTargetTeam = normalizeFilterValue(criteria.equipoAsignado);
  if (rawTargetTeam) {
    const playerAssignedKey = resolveAssignedClubTeamKey(player.equipo_asignado);
    if (rawTargetTeam === 'sin_asignar') {
      if (playerAssignedKey !== '') {
        return false;
      }
    } else {
      const targetAssignedKey = resolveAssignedClubTeamKey(criteria.equipoAsignado);
      if (!playerAssignedKey || !targetAssignedKey || playerAssignedKey !== targetAssignedKey) {
        return false;
      }
    }
  }

  // 3. Equipo de origen / procedencia (exclusivamente `equipo_actual`)
  const targetOriginTeam = normalizeFilterValue(criteria.equipoActual);
  if (targetOriginTeam) {
    const playerOriginTeam = normalizeFilterValue(player.equipo_actual);
    if (!playerOriginTeam.includes(targetOriginTeam)) {
      return false;
    }
  }

  // 4. Demarcación / posición
  const targetPosition = resolveCanonicalPositionFilterGroup(criteria.position);
  if (targetPosition) {
    const playerPosition = resolveCanonicalPositionFilterGroup(player.posicion);
    if (!playerPosition || playerPosition !== targetPosition) {
      return false;
    }
  }

  // 5. Lateralidad
  const targetLaterality = normalizeFilterValue(criteria.lateralidad);
  if (targetLaterality) {
    const playerLaterality = normalizeFilterValue(player.lateralidad);
    if (!playerLaterality || playerLaterality !== targetLaterality) {
      return false;
    }
  }

  // 6. Año de nacimiento
  const targetBirthYear = normalizeFilterValue(criteria.birthYear);
  if (targetBirthYear) {
    const playerBirthYear = resolveBirthYearValue(player);
    if (!playerBirthYear || playerBirthYear !== targetBirthYear) {
      return false;
    }
  }

  // 7. Observador / Scout
  const rawTargetObserver = normalizeFilterValue(criteria.observador);
  if (rawTargetObserver) {
    const playerObserver = normalizeFilterValue(player.observador);
    if (rawTargetObserver === 'sin_asignar') {
      if (playerObserver !== '') {
        return false;
      }
    } else if (!playerObserver || playerObserver !== rawTargetObserver) {
      return false;
    }
  }

  // 8. Búsqueda textual libre (nombre, apellidos, apodo, equipo de origen, posición)
  const searchClean = normalizeFilterValue(criteria.search);
  if (searchClean) {
    const searchWords = searchClean.split(/\s+/).filter(Boolean);
    if (searchWords.length > 0) {
      const playerSearchableText = normalizeFilterValue(
        `${player.nombre || ''} ${player.apellidos || ''} ${player.apodo || ''} ${player.equipo_actual || ''} ${player.posicion || ''}`
      );
      if (!searchWords.every((word) => playerSearchableText.includes(word))) {
        return false;
      }
    }
  }

  return true;
}

export function filterScoutingPlayers(
  players: Player[],
  criteria: PlayersFilterCriteria
): Player[] {
  return players.filter((player) => matchesPlayerFilters(player, criteria));
}
