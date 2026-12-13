export interface ServerMatchDurationConfig {
  totalMinutes: number;
  halfMinutes: number;
  categoryName: string;
  source: 'competition_config' | 'season_catalog' | 'category_default';
}

export interface ServerCompetitionDurationRule {
  temporadaId?: string;
  competicionId: string;
  totalMinutes: number;
  label: string;
}

export const SERVER_COMPETITION_DURATION_CATALOG: ServerCompetitionDurationRule[] = [
  {
    temporadaId: '22',
    competicionId: '26738324',
    totalMinutes: 70,
    label: 'Segunda Infantil (Temp. 2026-2027)',
  },
  {
    temporadaId: '22',
    competicionId: '27786100',
    totalMinutes: 90,
    label: 'Tercera Federación Femenina - Grupo 7 (Temp. 2026-2027)',
  },
  {
    temporadaId: '22',
    competicionId: '26738262',
    totalMinutes: 90,
    label: 'Preferente Fútbol Femenino - Grupo 2 (Temp. 2026-2027)',
  },
];

export function isValidServerMatchDuration(minutes: unknown): minutes is number {
  return (
    typeof minutes === 'number' &&
    Number.isInteger(minutes) &&
    minutes >= 30 &&
    minutes <= 120
  );
}

export function resolveServerMatchDuration(input?: {
  matchDurationMinutes?: number;
  competicionId?: string;
  temporadaId?: string;
  categoryName?: string;
  teamName?: string;
}): ServerMatchDurationConfig {
  if (input && isValidServerMatchDuration(input.matchDurationMinutes)) {
    const safeTotal = input.matchDurationMinutes;
    return {
      totalMinutes: safeTotal,
      halfMinutes: Math.round(safeTotal / 2),
      categoryName: input.categoryName || input.teamName || 'Competición configurada',
      source: 'competition_config',
    };
  }

  const compId = String(input?.competicionId || '').trim();
  const tempId = String(input?.temporadaId || '').trim();
  if (compId) {
    const catalogHit = SERVER_COMPETITION_DURATION_CATALOG.find(
      (rule) =>
        rule.competicionId === compId &&
        (!rule.temporadaId || !tempId || rule.temporadaId === tempId)
    );
    if (catalogHit) {
      return {
        totalMinutes: catalogHit.totalMinutes,
        halfMinutes: Math.round(catalogHit.totalMinutes / 2),
        categoryName: input?.categoryName || catalogHit.label,
        source: 'season_catalog',
      };
    }
  }

  const text = `${input?.categoryName || ''} ${input?.teamName || ''}`.toUpperCase().trim();
  if (text.includes('INFANTIL')) {
    return { totalMinutes: 70, halfMinutes: 35, categoryName: 'Infantil', source: 'category_default' };
  }
  if (text.includes('CADETE')) {
    return { totalMinutes: 80, halfMinutes: 40, categoryName: 'Cadete', source: 'category_default' };
  }
  if (text.includes('ALEVIN') || text.includes('ALEVÍN')) {
    return { totalMinutes: 60, halfMinutes: 30, categoryName: 'Alevín', source: 'category_default' };
  }
  if (
    text.includes('BENJAMIN') ||
    text.includes('BENJAMÍN') ||
    text.includes('PREBENJAMIN') ||
    text.includes('PREBENJAMÍN')
  ) {
    return { totalMinutes: 50, halfMinutes: 25, categoryName: 'Benjamín', source: 'category_default' };
  }

  return {
    totalMinutes: 90,
    halfMinutes: 45,
    categoryName: text.includes('JUVENIL') ? 'Juvenil' : text.includes('SENIOR') ? 'Senior' : 'Fútbol 11',
    source: 'category_default',
  };
}
