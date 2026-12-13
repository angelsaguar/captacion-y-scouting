export interface MatchDurationConfig {
  totalMinutes: number;
  halfMinutes: number;
  categoryName: string;
  partsLabel: string;
  source?: 'competition_config' | 'season_catalog' | 'category_default';
}

export const OFFICIAL_MATCH_DURATION_OPTIONS = [
  { totalMinutes: 50, halfMinutes: 25, label: '50 min (2 × 25 min) · Benjamín / Fútbol 7' },
  { totalMinutes: 60, halfMinutes: 30, label: '60 min (2 × 30 min) · Alevín / Fútbol 7-8' },
  { totalMinutes: 70, halfMinutes: 35, label: '70 min (2 × 35 min) · Infantil' },
  { totalMinutes: 80, halfMinutes: 40, label: '80 min (2 × 40 min) · Cadete' },
  { totalMinutes: 90, halfMinutes: 45, label: '90 min (2 × 45 min) · Juvenil / Senior' },
] as const;

export interface CompetitionDurationRule {
  temporadaId?: string;
  competicionId: string;
  totalMinutes: number;
  label: string;
}

/**
 * Catálogo explícito de reglas reglamentarias por competición y temporada (RFFM)
 * antes de recurrir a heurísticas sobre el nombre de categoría.
 */
export const COMPETITION_SEASON_DURATION_CATALOG: CompetitionDurationRule[] = [
  {
    temporadaId: '22',
    competicionId: '26738324',
    totalMinutes: 70,
    label: 'Segunda Infantil (Temp. 2026-2027)'
  },
  {
    temporadaId: '22',
    competicionId: '27786100',
    totalMinutes: 90,
    label: 'Tercera Federación Femenina - Grupo 7 (Temp. 2026-2027)'
  },
  {
    temporadaId: '22',
    competicionId: '26738262',
    totalMinutes: 90,
    label: 'Preferente Fútbol Femenino - Grupo 2 (Temp. 2026-2027)'
  }
];

export function isValidRegulationMatchDuration(minutes: unknown): minutes is number {
  return typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 30 && minutes <= 120;
}

export function buildMatchDurationConfig(
  totalMinutes: number,
  categoryLabel = 'Competición',
  source: MatchDurationConfig['source'] = 'competition_config'
): MatchDurationConfig {
  const safeTotal = isValidRegulationMatchDuration(totalMinutes) ? totalMinutes : 90;
  const halfMinutes = Math.round(safeTotal / 2);
  return {
    totalMinutes: safeTotal,
    halfMinutes,
    categoryName: categoryLabel,
    partsLabel: `2 partes de ${halfMinutes} min (${safeTotal} min)`,
    source
  };
}

/**
 * Resolves the official regulation match duration prioritizing:
 * 1) Explicit `matchDurationMinutes` stored on the competition+season config
 * 2) Known competition+season catalog entry `(competicionId, temporadaId)`
 * 3) Category/team name heuristic fallback
 */
export function resolveCompetitionMatchDuration(config?: {
  matchDurationMinutes?: number;
  categoryName?: string;
  teamName?: string;
  competicionId?: string;
  temporadaId?: string;
  temporada?: string;
} | null): MatchDurationConfig {
  if (config && isValidRegulationMatchDuration(config.matchDurationMinutes)) {
    return buildMatchDurationConfig(
      config.matchDurationMinutes,
      config.categoryName || config.teamName || 'Competición configurada',
      'competition_config'
    );
  }

  const compId = String(config?.competicionId || '').trim();
  const tempId = String(config?.temporadaId || '').trim();
  if (compId) {
    const exactMatch = COMPETITION_SEASON_DURATION_CATALOG.find(
      (rule) => rule.competicionId === compId && (!rule.temporadaId || !tempId || rule.temporadaId === tempId)
    );
    if (exactMatch) {
      return buildMatchDurationConfig(
        exactMatch.totalMinutes,
        config?.categoryName || exactMatch.label,
        'season_catalog'
      );
    }
  }

  const fallback = getCategoryMatchDuration(config?.categoryName || config?.teamName);
  return {
    ...fallback,
    source: 'category_default'
  };
}

/**
 * Returns the official match duration in minutes based on category/team:
 * - Infantil (Infantil A, B, C): 70 minutos (2 partes de 35 minutos)
 * - Cadete (Cadete A, B): 80 minutos (2 partes de 40 minutos)
 * - Juvenil y Senior (Juvenil A, B, Senior Femenino, Senior Masculino): 90 minutos (2 partes de 45 minutos)
 * - Default / Fallback: 90 minutos (2 partes de 45 minutos)
 */
export function getCategoryMatchDuration(teamOrCategory?: string): MatchDurationConfig {
  const normalized = (teamOrCategory || '').toUpperCase().trim();

  // Infantil: 70 min (2 x 35 min)
  if (normalized.includes('INFANTIL')) {
    return {
      totalMinutes: 70,
      halfMinutes: 35,
      categoryName: 'Infantil',
      partsLabel: '2 partes de 35 min (70 min)',
      source: 'category_default'
    };
  }

  // Cadete: 80 min (2 x 40 min)
  if (normalized.includes('CADETE')) {
    return {
      totalMinutes: 80,
      halfMinutes: 40,
      categoryName: 'Cadete',
      partsLabel: '2 partes de 40 min (80 min)',
      source: 'category_default'
    };
  }

  // Alevín: 60 min (2 x 30 min)
  if (normalized.includes('ALEVIN') || normalized.includes('ALEVÍN')) {
    return {
      totalMinutes: 60,
      halfMinutes: 30,
      categoryName: 'Alevín',
      partsLabel: '2 partes de 30 min (60 min)',
      source: 'category_default'
    };
  }

  // Benjamín / Prebenjamín: 50 min (2 x 25 min)
  if (
    normalized.includes('BENJAMIN') || 
    normalized.includes('BENJAMÍN') || 
    normalized.includes('PREBENJAMIN') || 
    normalized.includes('PREBENJAMÍN') || 
    normalized.includes('PRE BENJAMIN')
  ) {
    return {
      totalMinutes: 50,
      halfMinutes: 25,
      categoryName: 'Benjamín',
      partsLabel: '2 partes de 25 min (50 min)',
      source: 'category_default'
    };
  }

  // Juvenil y Senior (y fútbol 11 estándar): 90 min (2 x 45 min)
  const isJuvenil = normalized.includes('JUVENIL');
  const isSenior = normalized.includes('SENIOR');
  const catName = isJuvenil ? 'Juvenil' : isSenior ? 'Senior' : 'Fútbol 11';

  return {
    totalMinutes: 90,
    halfMinutes: 45,
    categoryName: catName,
    partsLabel: '2 partes de 45 min (90 min)',
    source: 'category_default'
  };
}

/**
 * Normalizes match player minutes based on the team's official category duration.
 * For example, in Infantil teams (where regulation matches are 70 minutes),
 * if older records or templates saved starters with 80 or 90 minutes,
 * this function converts them to the regulation 70 minutes (or scales proportionally).
 */
export function normalizeMatchMinutesForTeam(match: any, teamName?: string): any {
  if (!match || !match.estadisticas) return match;
  const targetTeam = teamName || match.team_id || match.team_name;
  const config = getCategoryMatchDuration(targetTeam);
  const targetTotal = config.totalMinutes;

  const currentStats = match.estadisticas?.jugadoras_stats;
  if (!Array.isArray(currentStats) || currentStats.length === 0) return match;

  let changed = false;
  const updatedStats = currentStats.map((st: any) => {
    let mins = st.minutos;
    if (mins === undefined || mins === null) return st;

    let targetMins = mins;
    // If a starter was recorded with 80 or 90 min in an Infantil team (70 min regulation):
    if (targetTotal === 70) {
      if (mins === 80 || mins === 90 || mins > 70) {
        targetMins = 70;
      } else if (mins === 40 && st.suplente) {
        // Half-game substitution: 40 min -> 35 min
        targetMins = 35;
      }
    } else if (targetTotal === 80) {
      if (mins > 80 || (st.titular && !st.suplente && mins === 90)) {
        targetMins = 80;
      }
    } else if (targetTotal === 90) {
      if (mins > 90) {
        targetMins = 90;
      }
    }

    if (targetMins !== mins) {
      changed = true;
      const updatedPos = { ...(st.stats_por_posicion || {}) };
      Object.keys(updatedPos).forEach(pos => {
        if (updatedPos[pos]?.minutos && updatedPos[pos].minutos > targetTotal) {
          updatedPos[pos] = { ...updatedPos[pos], minutos: targetTotal };
        } else if (targetTotal === 70 && (updatedPos[pos]?.minutos === 80 || updatedPos[pos]?.minutos === 90)) {
          updatedPos[pos] = { ...updatedPos[pos], minutos: 70 };
        }
      });
      return {
        ...st,
        minutos: targetMins,
        stats_por_posicion: Object.keys(updatedPos).length > 0 ? updatedPos : st.stats_por_posicion
      };
    }
    return st;
  });

  if (!changed) return match;

  return {
    ...match,
    estadisticas: {
      ...match.estadisticas,
      jugadoras_stats: updatedStats
    }
  };
}

/**
 * Migrates all stored matches in localStorage to respect official category durations:
 * - Infantil: max 70 min
 * - Cadetes: max 80 min
 * - Juvenil/Senior: max 90 min
 */
export function migrateAllStoredMatches(): void {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('team_matches_')) {
        const team = key.replace('team_matches_', '');
        const raw = localStorage.getItem(key);
        if (raw) {
          const list = JSON.parse(raw);
          if (Array.isArray(list)) {
            let listChanged = false;
            const updated = list.map(m => {
              const norm = normalizeMatchMinutesForTeam(m, team);
              if (norm !== m) listChanged = true;
              return norm;
            });
            if (listChanged) {
              localStorage.setItem(key, JSON.stringify(updated));
            }
          }
        }
      }
    }
  } catch (e) {
    console.warn('Error migrating stored match minutes:', e);
  }
}
